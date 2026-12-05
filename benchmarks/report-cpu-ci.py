"""Check timed outputs and summarize elapsed export time for a single runner."""
import json
import math
import os
from pathlib import Path
import statistics
import subprocess
import sys


def summarize(root: Path) -> str:
    data = json.loads((root / "results.json").read_text())
    config = data["config"]
    fps, frames = config["fps"], config["frames"]
    runs: dict[str, list[float]] = {"rendrix": [], "remotion": []}
    for index, entry in enumerate(data["results"]):
        name = entry["name"]
        path = root / f"{name}-{index}.mp4"
        probe = subprocess.check_output([
            "ffprobe", "-v", "error", "-count_frames", "-select_streams", "v:0",
            "-show_entries", "stream=codec_name,width,height,nb_read_frames,r_frame_rate,duration",
            "-of", "json", str(path),
        ])
        streams = json.loads(probe)["streams"]
        if len(streams) != 1:
            raise ValueError(f"{path}: expected one probed video stream")
        video = streams[0]
        expected = dict(codec_name="h264", width=config["width"], height=config["height"],
                        nb_read_frames=str(frames), r_frame_rate=f"{fps}/1")
        if any(video.get(key) != value for key, value in expected.items()):
            raise ValueError(f"{path}: unexpected probe output: {video}")
        if abs(float(video["duration"]) - frames / fps) >= 0.001:
            raise ValueError(f"{path}: unexpected duration")
        runs[name].append(entry["wall_ms"])
    if any(len(values) != 3 for values in runs.values()):
        raise ValueError("Expected three verified runs per renderer")

    rnd, rem = (statistics.median(values) for values in runs.values())
    summary = [
        f"### {config['width']}×{config['height']} @ {fps} fps, {frames} frames",
        f"- Commit: `{os.environ.get('GITHUB_SHA', 'local')}`",
        f"- CPU: {data['hardware']['cpu']}; Bun {data['bun']}; Remotion {data['remotion']}",
        "- Median of three exports per renderer; one warmup each, alternating order.",
        f"- Rendrix CPU: **{rnd / 1000:.3f} s**; Remotion: **{rem / 1000:.3f} s**.",
        f"- Remotion / Rendrix elapsed ratio: **{rem / rnd:.2f}×**.",
        "- All six timed videos passed ffprobe. Build, setup and warmup excluded.",
        "- Compare within this run; independent sizes can land on different machines.",
    ]
    if config.get("workload") == "media":
        names = ("source_index", "decoder_start", "frame_read", "png_encode")
        phases = {name: [] for name in names}
        for entry in data["results"]:
            if entry["name"] != "rendrix":
                continue
            media = entry["metrics"]["media"]
            if media["sources"] != 2 or media["decoder_starts"] != 2 or media["decoded_frames"] < frames:
                raise ValueError(f"Unexpected video decoder counters: {media}")
            for name in names:
                elapsed = float(media["timings_ms"][name])
                if not math.isfinite(elapsed) or elapsed <= 0:
                    raise ValueError(f"Invalid video decoder timing for {name}: {elapsed}")
                phases[name].append(elapsed)
        summary.append("- Rendrix media phases (median elapsed, not additive to wall time): " +
                       "; ".join(f"{name}: {statistics.median(samples):.1f} ms"
                                 for name, samples in phases.items()) + ".")
    return "\n".join(summary)


if __name__ == "__main__":
    print(summarize(Path(sys.argv[1])))
