"""Verify the media cut and audio content, not just the presence of streams."""
import array
import json
import math
from pathlib import Path
import subprocess
import sys


def capture(*args: str) -> bytes:
    return subprocess.check_output(args)


def verify(path: Path) -> dict:
    name = str(path)
    probe = json.loads(capture("ffprobe", "-v", "error", "-show_streams", "-of", "json", name))
    streams = probe["streams"]
    audio = [stream for stream in streams if stream["codec_type"] == "audio"]
    if len(audio) != 1 or audio[0]["codec_name"] != "aac" or audio[0]["sample_rate"] != "48000":
        raise ValueError(f"{path}: expected one 48 kHz AAC track")
    if abs(float(audio[0]["duration"]) - 6) > 0.05:
        raise ValueError(f"{path}: audio duration is not approximately 6 s")

    pairs = []
    for time, expected in ((1, 0), (4, 2)):
        pixel = capture("ffmpeg", "-v", "error", "-ss", str(time), "-i", name,
                        "-vf", "crop=2:2:20:20", "-frames:v", "1", "-threads", "1",
                        "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1")[:3]
        if len(pixel) != 3 or pixel[expected] < 180 or max(x for i, x in enumerate(pixel) if i != expected) > 70:
            raise ValueError(f"{path}: expected clip marker at {time}s, got {list(pixel)}")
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
        pairs.append(dict(second=time, marker_rgb=list(pixel), tone_440_660=amplitudes))
    return dict(file=path.name, audio_duration=float(audio[0]["duration"]), samples=pairs)


if __name__ == "__main__":
    output = Path(sys.argv[1])
    data = json.loads((output / "results.json").read_text())
    results = data["results"]
    comparison = any(e["name"] == "rendrix-rgba" for e in results)
    if len(results) != (9 if comparison else 6):
        raise ValueError("Wrong number of timed outputs")
    baseline = None
    verified = []
    for idx, entry in enumerate(results):
        path = output / f"{entry['name']}-{idx}.mp4"
        item = verify(path)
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
