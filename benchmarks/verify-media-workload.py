"""Verify the media cut and audio content, not just the presence of streams."""
import array
import json
import math
from pathlib import Path
import subprocess
import sys


def capture(*args: str) -> bytes:
    return subprocess.check_output(args)


def verify(path: Path, seconds: float, segments: int, inset_x: int | None) -> dict:
    name = str(path)
    probe = json.loads(capture("ffprobe", "-v", "error", "-show_streams", "-of", "json", name))
    streams = probe["streams"]
    audio = [stream for stream in streams if stream["codec_type"] == "audio"]
    if len(audio) != 1 or audio[0]["codec_name"] != "aac" or audio[0]["sample_rate"] != "48000":
        raise ValueError(f"{path}: expected one 48 kHz AAC track")
    if abs(float(audio[0]["duration"]) - seconds) > 0.05:
        raise ValueError(f"{path}: audio duration is not approximately {seconds:g} s")

    pairs = []
    for segment in range(segments):
        time, expected = 1 + 3 * segment, 0 if segment % 2 == 0 else 2
        def marker(x: int, y: int) -> list[int]:
            pixel = capture("ffmpeg", "-v", "error", "-ss", str(time), "-i", name,
                            "-vf", f"crop=2:2:{x}:{y}", "-frames:v", "1", "-threads", "1",
                            "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1")[:3]
            if len(pixel) != 3 or pixel[expected] < 180 or max(v for i, v in enumerate(pixel) if i != expected) > 70:
                raise ValueError(f"{path}: expected clip marker at {time}s ({x}, {y}), got {list(pixel)}")
            return list(pixel)
        pixel = marker(20, 20)
        inset = marker(inset_x, 4) if inset_x is not None else None
        pcm = array.array("f")
        pcm.frombytes(capture("ffmpeg", "-v", "error", "-ss", str(time), "-i", name,
                              "-map", "0:a:0", "-t", "0.25", "-ac", "1", "-ar", "48000", "-f", "f32le", "pipe:1"))
        if sys.byteorder != "little":
            pcm.byteswap()
        if len(pcm) != 12000:
            raise ValueError(f"{path}: missing audio at {time}s")
        def amplitude(hz: int) -> float:
            phase = math.tau * hz / 48000
            real = sum(sample * math.cos(i * phase) for i, sample in enumerate(pcm))
            imag = sum(sample * math.sin(i * phase) for i, sample in enumerate(pcm))
            return 2 * math.hypot(real, imag) / len(pcm)
        amplitudes = [amplitude(hz) for hz in (440, 660)]
        expected_tone = 0 if expected == 0 else 1
        if amplitudes[expected_tone] < 0.025 or amplitudes[expected_tone] < 8 * amplitudes[1 - expected_tone]:
            raise ValueError(f"{path}: wrong tone at {time}s, got {amplitudes}")
        pairs.append(dict(second=time, marker_rgb=pixel, inset_rgb=inset, tone_440_660=amplitudes))
    return dict(file=path.name, audio_duration=float(audio[0]["duration"]), samples=pairs)


if __name__ == "__main__":
    output = Path(sys.argv[1])
    data = json.loads((output / "results.json").read_text())
    results = data["results"]
    config = data["config"]
    seconds = config["frames"] / config["fps"]
    segments = config.get("media_segments", 2)
    inset_x = config["width"] * 3 // 4 + 4 if config.get("media_repeat") else None
    comparison = any(e["name"] == "rendrix-rgba" for e in results)
    runs = config.get("runs", 3)
    if not isinstance(runs, int) or not 1 <= runs <= 20:
        raise ValueError("Invalid benchmark run count")
    if len(results) != runs * (3 if comparison else 2):
        raise ValueError("Wrong number of timed outputs")
    baseline = None
    verified = []
    for idx, entry in enumerate(results):
        path = output / f"{entry['name']}-{idx}.mp4"
        item = verify(path, seconds, segments, inset_x)
        if comparison and entry["name"] in ("rendrix", "rendrix-rgba"):
            decoded_hashes = {
                stream: capture("ffmpeg", "-v", "error", "-threads", "1", "-i", str(path),
                                "-map", f"0:{stream}:0", "-c:v", "rawvideo", "-threads", "1",
                                "-f", "hash", "-hash", "sha256", "pipe:1").decode().strip()
                for stream in ("v", "a")
            }
            if baseline is None:
                baseline = decoded_hashes
            if baseline != decoded_hashes:
                raise ValueError(f"{path}: decoded A/V differs from PNG baseline: {decoded_hashes}")
            item["decoded_hashes"] = decoded_hashes
        verified.append(item)
    print(json.dumps(verified, indent=2))
