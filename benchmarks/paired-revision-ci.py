"""Compare two complete CLI revisions on the same host, in alternating order."""
import hashlib
import json
import math
import os
from pathlib import Path
import re
import statistics
import subprocess
import sys
import tempfile
import time

VARIANTS = ("october", "current")


def checked_output(*args: str, cwd: Path | None = None) -> str:
    return subprocess.check_output(args, cwd=cwd, text=True).strip()


def file_hash(path: Path) -> str:
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def probe(path: Path, width: int, height: int, fps: int) -> dict:
    data = json.loads(checked_output(
        "ffprobe", "-v", "error", "-count_frames", "-select_streams", "v:0",
        "-show_entries", "stream=codec_name,pix_fmt,width,height,r_frame_rate,nb_read_frames,duration",
        "-of", "json", str(path),
    ))
    video, = data["streams"]
    expected = dict(codec_name="h264", pix_fmt="yuv420p", width=width, height=height,
                    nb_read_frames=str(fps * 5), r_frame_rate=f"{fps}/1")
    if any(video.get(key) != value for key, value in expected.items()):
        raise ValueError(f"{path}: unexpected probe output {video}")
    if not math.isclose(float(video["duration"]), 5.0, abs_tol=0.001, rel_tol=0):
        raise ValueError(f"{path}: expected 5 seconds")
    return video


def benchmark(case: str, engine_dir: Path, report_path: Path) -> None:
    width, height, fps = map(int, re.fullmatch(r"(\d+)x(\d+)@(\d+)", case).groups())
    roots = {variant: Path(variant).resolve() for variant in VARIANTS}
    for rel in ("examples/intro.tsx", "examples/mark.png", "assets/Roboto.ttf"):
        if len({file_hash(root / rel) for root in roots.values()}) != 1:
            raise ValueError(f"Expected identical fixture in both revisions: {rel}")

    entry = f"""import Intro from "../examples/intro.tsx";
export const config = {{width:{width},height:{height},fps:{fps},durationInFrames:{fps * 5}}};
export default function Video() {{
  return <div style={{{{transform:"scale({width / 1280})",transformOrigin:"top left",
    width:1280,height:720}}}}><Intro markSrc="../examples/mark.png"/></div>;
}}
"""
    cpu = next((line.split(":", 1)[1].strip() for line in Path("/proc/cpuinfo").read_text().splitlines()
                if line.startswith("model name")), "unknown")
    report = dict(case=case, cpu=cpu, bun=checked_output("bun", "--version"),
                  ffmpeg=checked_output("ffmpeg", "-version").splitlines()[0],
                  rust=checked_output("rustc", "--version"), runner_image=os.getenv("ImageVersion"),
                  commits={v: checked_output("git", "rev-parse", "HEAD", cwd=p) for v,p in roots.items()},
                  engines={v: file_hash(engine_dir / f"rendrix-{v}") for v in VARIANTS},
                  warmups=1, samples=[])
    for root in roots.values():
        path = root / "artifacts" / "same-intro.tsx"
        path.parent.mkdir(exist_ok=True)
        path.write_text(entry)
    with tempfile.TemporaryDirectory() as directory:
        out = Path(directory) / "timed.mp4"
        for pair in range(-1, 5):
            for variant in VARIANTS if pair % 2 == 0 else VARIANTS[::-1]:
                engine = str(engine_dir / f"rendrix-{variant}")
                start = time.perf_counter()
                result = checked_output(
                    "bun", "packages/rendrix/src/cli.ts", "render", "artifacts/same-intro.tsx",
                    "--engine", engine, "--renderer", "cpu", "--encoder", "libx264",
                    "--font", "assets/Roboto.ttf", "--out", str(out), cwd=roots[variant],
                )
                elapsed = (time.perf_counter() - start) * 1000
                metadata = probe(out, width, height, fps)
                out.unlink()
                report["samples"].append(dict(pair=pair, variant=variant, wall_ms=elapsed,
                                             metrics=json.loads(result), ffprobe=metadata))
                report_path.write_text(json.dumps(report, indent=2) + "\n")

    paired = [{s["variant"]: s["wall_ms"] for s in report["samples"] if s["pair"] == index}
              for index in range(5)]
    med = {v: statistics.median(p[v] for p in paired) for v in VARIANTS}
    ratios = [(p["current"] / p["october"] - 1) * 100 for p in paired]
    report["medians_ms"] = med
    report["paired_change_percent"] = statistics.median(ratios)
    report_path.write_text(json.dumps(report, indent=2) + "\n")
    print(f"### {case} | {cpu}")
    print(f"- October: **{med['october'] / 1000:.3f} s**; current: **{med['current'] / 1000:.3f} s**")
    print(f"- Median paired time change: **{statistics.median(ratios):+.2f}%** "
          f"(pair range: {min(ratios):+.2f}% to {max(ratios):+.2f}%)")
    print("- One warmup per revision, five timed pairs, verified H.264 major metadata for every output.")
    print("- Complete CLI path; build and external ffprobe excluded. This is not a new Remotion run.")


if __name__ == "__main__":
    benchmark(sys.argv[1], Path(sys.argv[2]).resolve(), Path(sys.argv[3]))
