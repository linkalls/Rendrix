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
    codec = config.get("codec", "h264")
    runs: dict[str, list[float]] = {"rendrix": [], "remotion": []}
    if any(entry["name"] == "rendrix-rgba" for entry in data["results"]):
        runs["rendrix-rgba"] = []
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
        expected = dict(codec_name=codec, width=config["width"], height=config["height"],
                        nb_read_frames=str(frames), r_frame_rate=f"{fps}/1")
        if any(video.get(key) != value for key, value in expected.items()):
            raise ValueError(f"{path}: unexpected probe output: {video}")
        if abs(float(video["duration"]) - frames / fps) >= 0.001:
            raise ValueError(f"{path}: unexpected duration")
        runs[name].append(entry["wall_ms"])
    if any(len(values) != 3 for values in runs.values()):
        raise ValueError("Expected three verified runs per renderer")

    rnd, rem = (statistics.median(runs[name]) for name in ("rendrix", "remotion"))
    png_comparison = "rendrix-rgba" in runs
    rendrix_label = "Rendrix CPU (legacy PNG)" if png_comparison else "Rendrix CPU"
    summary = [
        f"### {codec.upper()} · {config['width']}×{config['height']} @ {fps} fps, {frames} frames",
        f"- Commit: `{os.environ.get('GITHUB_SHA', 'local')}`",
        f"- CPU: {data['hardware']['cpu']}; Bun {data['bun']}; Remotion {data['remotion']}",
        "- Median of three exports per renderer; one warmup each, rotating order.",
        f"- {rendrix_label}: **{rnd / 1000:.3f} s**; Remotion: **{rem / 1000:.3f} s**.",
        f"- Remotion / {rendrix_label} elapsed ratio: **{rem / rnd:.2f}×**.",
        "- All timed videos passed ffprobe. Build, setup and warmup excluded.",
        "- Compare within this run; independent sizes can land on different machines.",
    ]
    if "rendrix-rgba" in runs:
        raw = statistics.median(runs["rendrix-rgba"])
        summary.append(f"- Rendrix CPU (direct RGBA): **{raw / 1000:.3f} s**; PNG / raw **{rnd / raw:.2f}×**; Remotion / raw **{rem / raw:.2f}×**.")
        for variant in runs:
            rss = [entry["process_tree_memory"]["peak_rss_bytes"] for entry in data["results"] if entry["name"] == variant]
            if all(value is not None for value in rss):
                summary.append(f"- {variant} sampled process-tree peak RSS: {statistics.median(rss) / (2 ** 20):.0f} MiB (median).")
    if config.get("common_ffmpeg"):
        for variant, label in (("rendrix", "Rendrix"), ("remotion", "Remotion")):
            group = [entry for entry in data["results"] if entry["name"] == variant]
            size = statistics.median(entry["output_bytes"] for entry in group)
            rss = [entry["process_tree_memory"]["peak_rss_bytes"] for entry in group]
            wall = ", ".join(f"{entry['wall_ms'] / 1000:.3f}" for entry in group)
            summary.append(f"- {label} elapsed samples (s): {wall}; median file {size / 1024:.1f} KiB.")
            if all(value is not None for value in rss):
                summary.append(f"- {label} sampled process-tree RSS: {statistics.median(rss) / (2 ** 20):.0f} MiB median.")
        phases = ("js_ms", "layout_ms", "raster_ms", "encode_write_ms", "encode_drain_ms")
        native = [entry["metrics"] for entry in data["results"] if entry["name"] == "rendrix"]
        summary.append("- Native phase medians (ms, can overlap): " + "; ".join(
            f"{phase}: {statistics.median(entry[phase] for entry in native):.1f}" for phase in phases) + ".")
    if config.get("workload") == "media":
        for variant in (name for name in runs if name.startswith("rendrix")):
            names = ("source_index", "decoder_start", "frame_read", "png_encode")
            phases = {name: [] for name in names}
            hits, starts, retained = [], [], []
            transports = set()
            for entry in data["results"]:
                if entry["name"] != variant:
                    continue
                media = entry["metrics"]["media"]
                hits.append(media["cache_hits"])
                starts.append(media["decoder_starts"])
                retained.append(media["cached_png_bytes"] + media.get("cached_rgba_bytes", 0))
                transport = media["frame_transport"]
                transports.add(transport)
                expected_mode = ("rgba" if variant == "rendrix-rgba" else "png") if png_comparison else transport
                cache_bytes = media["cached_rgba_bytes"] + media["cached_png_bytes"]
                if transport not in ("rgba", "png") or transport != expected_mode or not 0 < cache_bytes <= media["limit_bytes"]:
                    raise ValueError(f"Unexpected transport or cache size: {media}")
                repeat = config.get("media_repeat", False)
                if media["sources"] != 2 or media["decoder_starts"] < 2 or media["decoded_frames"] < frames:
                    raise ValueError(f"Unexpected video decoder counters: {media}")
                if repeat and (media["cache_hits"] <= 0 or media["decoder_starts"] <= 2):
                    raise ValueError(f"Repeat workload did not exercise cache reuse and seeking: {media}")
                if not repeat and media["decoder_starts"] != 2:
                    raise ValueError(f"Unexpected seek in sequential workload: {media}")
                for name in names:
                    elapsed = float(media["timings_ms"][name])
                    expected_zero = transport == "rgba" and name == "png_encode"
                    if not math.isfinite(elapsed) or (elapsed != 0 if expected_zero else elapsed <= 0):
                        raise ValueError(f"Invalid video decoder timing for {name}: {elapsed}")
                    phases[name].append(elapsed)
            if len(transports) != 1:
                raise ValueError(f"{variant}: frame transport changed between runs: {transports}")
            summary.append(f"- {variant} ({next(iter(transports))}) media phases (median elapsed, not additive to wall time): " +
                           "; ".join(f"{name}: {statistics.median(samples):.1f} ms"
                                     for name, samples in phases.items()) + ".")
            summary.append(f"- {variant} median cache hits: {statistics.median(hits):g}; "
                           f"decoder starts: {statistics.median(starts):g}; "
                           f"retained cache: {statistics.median(retained) / (2 ** 20):.1f} MiB.")
    return "\n".join(summary)


if __name__ == "__main__":
    print(summarize(Path(sys.argv[1])))
