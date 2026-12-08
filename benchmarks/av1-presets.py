"""Compare libaom effort settings on one rendered video, using native pre-encode pixels."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import statistics
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
FFMPEG = os.environ.get("RENDRIX_FFMPEG", "ffmpeg")
FFPROBE = os.environ.get("RENDRIX_FFPROBE", "ffprobe")
WIDTH, HEIGHT, FPS, FRAMES = 1280, 720, 30, 180
PRESETS = ("balanced", "quality", "draft")


def run(args: list[str]) -> subprocess.CompletedProcess:
    result = subprocess.run(args, cwd=ROOT, capture_output=True, text=True, timeout=180, check=False)
    if result.returncode:
        raise RuntimeError(f"{args[0]} failed ({result.returncode}): {result.stderr[-3000:]}")
    return result


def decoded_hash(path: Path) -> str:
    return run([FFMPEG, "-v", "error", "-i", str(path), "-map", "0:v:0", "-c:v", "rawvideo",
                "-threads", "1", "-f", "hash", "-hash", "sha256", "pipe:1"]).stdout.strip()


def measure(out: Path):
    verification_spec = importlib.util.spec_from_file_location(
        "verify_media", ROOT / "benchmarks" / "verify-media-workload.py")
    assert verification_spec is not None and verification_spec.loader is not None
    media = importlib.util.module_from_spec(verification_spec)
    verification_spec.loader.exec_module(media)
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="av1-speed-", dir=out) as path:
        area = Path(path)
        assets = area / "public"
        run(["bun", "-e", 'import {generateMediaWorkload} from "./benchmarks/generate-media-workload"; '
             f'await generateMediaWorkload({json.dumps(str(assets))}, {WIDTH}, {HEIGHT}, 4);'])
        entry = area / "entry.tsx"
        module = (ROOT / "benchmarks" / "media-workload.tsx").as_posix()
        config = {"width": WIDTH, "height": HEIGHT, "fps": FPS, "durationInFrames": FRAMES, "repeat": False}
        entry.write_text('import {registerRoot} from "remotion";\n'
                         f'import {{createMediaBenchmark}} from {json.dumps(module)};\n'
                         f'registerRoot(createMediaBenchmark({json.dumps(config)}));\n')

        def render(name: str, preset: str | None, raw: Path | None = None):
            target = area / f"{name}.mp4"
            cmd = ["bun", "packages/rendrix/src/cli.ts", "render", str(entry), str(target),
                   "--remotion-entry", "--composition", "media", "--public-dir", str(assets),
                   "--renderer", "cpu", "--codec", "av1", "--crf", "30", "--audio-bitrate", "192k"]
            if preset is not None:
                cmd += ["--av1-preset", preset]
            if raw is not None:
                cmd += ["--raw-frames", str(raw)]
            start = time.perf_counter()
            result = run(cmd)
            seconds = time.perf_counter() - start
            if f"AV1 preset: {preset or 'balanced'}" not in result.stderr:
                raise ValueError(f"{name}: expected encoder setting not selected")
            metrics = json.loads(result.stdout)
            if metrics["backend"] != "cpu" or metrics["encoder"] != "libaom-av1":
                raise ValueError(f"{name}: wrong renderer or encoder")
            return target, seconds, metrics

        raw = area / "before-encode.rgba"
        default, _, _ = render("warmup-default", None, raw)
        if raw.stat().st_size != WIDTH * HEIGHT * FRAMES * 4:
            raise ValueError("Expected one full pre-encode RGBA raster per frame")
        ref = area / "before-encode.yuv"
        raw_flags = ["-f", "rawvideo", "-video_size", f"{WIDTH}x{HEIGHT}", "-framerate", str(FPS)]
        run([FFMPEG, "-v", "error", *raw_flags, "-pixel_format", "rgba", "-i", str(raw),
             "-vf", "format=yuv420p", "-c:v", "rawvideo", "-threads", "1", "-f", "rawvideo", str(ref)])
        raw.unlink()
        for preset in ("quality", "draft"):
            warmup, _, _ = render(f"warmup-{preset}", preset)
            warmup.unlink()

        results = []
        paths: list[tuple[Path, dict]] = []
        # All timing is done before any file decoding or quality measurement.
        for round_num in range(3):
            for preset in PRESETS[round_num:] + PRESETS[:round_num]:
                video, elapsed, metrics = render(f"round-{round_num}-{preset}", preset)
                sample = {"preset": preset, "round": round_num, "seconds": elapsed, "bytes": video.stat().st_size,
                          "encoder_write_ms": metrics["encode_write_ms"], "encoder_drain_ms": metrics["encode_drain_ms"]}
                results.append(sample)
                paths.append((video, sample))

        baseline = next(video for video, sample in paths if sample["preset"] == "balanced")
        if decoded_hash(default) != decoded_hash(baseline):
            raise ValueError("Omitting preset != explicit balanced preset after video decode")
        for video, sample in paths:
            probe = json.loads(run([FFPROBE, "-v", "error", "-count_frames", "-select_streams", "v:0",
                "-show_entries", "stream=codec_name,codec_tag_string,width,height,r_frame_rate,nb_read_frames,start_time,duration",
                "-of", "json", str(video)]).stdout)["streams"][0]
            expected = {"codec_name": "av1", "codec_tag_string": "av01", "width": WIDTH, "height": HEIGHT,
                        "r_frame_rate": f"{FPS}/1", "nb_read_frames": str(FRAMES), "start_time": "0.000000"}
            if any(probe.get(key) != value for key, value in expected.items()) or abs(float(probe["duration"]) - FRAMES / FPS) >= 0.001:
                raise ValueError(f"{video.name}: unexpected frame count, codec, timing or dimensions: {probe}")
            sample["av_verification"] = media.verify(video, FRAMES / FPS, 2, None)
            ssim = run([FFMPEG, "-hide_banner", "-nostats", "-filter_complex_threads", "1",
                        "-threads", "2", "-i", str(video), *raw_flags, "-pixel_format", "yuv420p", "-i", str(ref),
                        "-filter_complex", "[0:v]settb=AVTB,setpts=PTS-STARTPTS[a];"
                        "[1:v]settb=AVTB,setpts=PTS-STARTPTS[b];[a][b]ssim", "-an", "-f", "null", "-"]).stderr
            found = re.search(r"\bAll:(\d+\.\d+)", ssim)
            if not found:
                raise ValueError(f"No full-stream SSIM for {video.name}")
            sample["ssim"] = float(found.group(1))

        def hash_source(name: str) -> str:
            with (assets / name).open("rb") as stream:
                return hashlib.file_digest(stream, "sha256").hexdigest()

        result = {"config": config | {"crf": 30, "codec": "av1", "presets": PRESETS, "threads": 2},
                  "commit": run(["git", "rev-parse", "HEAD"]).stdout.strip(),
                  "ffmpeg": run([FFMPEG, "-version"]).stdout.splitlines()[0],
                  "source_hashes": {name: hash_source(name) for name in ("clip-a.mp4", "clip-b.mp4")},
                  "default_equals_balanced_decoded_video": True, "results": results}
        (out / "results.json").write_text(json.dumps(result, indent=2))
        print("720p/30, 180 frames, CRF 30, same release renderer; median of 3 alternating exports per setting.")
        for preset in PRESETS:
            samples = [sample for sample in results if sample["preset"] == preset]
            median = lambda k: statistics.median(sample[k] for sample in samples)
            print(f"AV1 {preset}: {median('seconds'):.3f} s, {median('bytes') / 1024:.1f} KiB, "
                  f"SSIM {median('ssim'):.6f}, encoder write/drain "
                  f"{median('encoder_write_ms'):.1f}/{median('encoder_drain_ms'):.1f} ms; "
                  f"elapsed samples {', '.join(format(s['seconds'], '.3f') for s in samples)}")
        print("Default and explicit balanced: identical decoded video hash. All nine videos passed video and audio checks.")


if __name__ == "__main__":
    measure(Path(sys.argv[1]).resolve())
