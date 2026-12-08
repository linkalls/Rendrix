"""Compare the actual native CLI with the same release engine in two checkouts."""
import hashlib
import json
import os
from pathlib import Path
import statistics
import subprocess
import sys
import time

before, after, output = map(lambda arg: Path(arg).resolve(), sys.argv[1:])
output.mkdir(parents=True, exist_ok=True)
engine = (after / "target/release/rendrix-engine").resolve()
environment = {**os.environ, "RENDRIX_ENGINE": str(engine), "VK_DRIVER_FILES": "/nonexistent/no-gpu.json"}
fixture = """
import {Composition, interpolate, registerRoot, useCurrentFrame} from "remotion";
const points = [0, 12, 30, 50], stops = [-0.25, 1.75, 0.25, 5];
const square = (t: number) => t*t;
const options = {easing: [square,square,square], extrapolateLeft:"clamp", extrapolateRight:"clamp"} as const;
const bars = Array.from({length: 240}, (_, i) => i);
function Scene() {
  const frame = useCurrentFrame();
  return <div style={{position:"relative",width:1280,height:720,background:"#091427"}}>
    {bars.map(i => {
      const value = interpolate((frame + i % 50) % 70 - 10, points, stops, options);
      return <div key={i} style={{position:"absolute",width:18,height:20+value*8,
        left:16+(i%24)*52,top:16+Math.floor(i/24)*70,background:i%2 ? "#70ecb4" : "#7a94ef"}}/>;
    })}
  </div>;
}
registerRoot(() => <Composition id="Numeric" component={Scene} width={1280} height={720} fps={30}
  durationInFrames={150}/>);
"""
worktrees = {"baseline": before, "current": after}
entries = {}
for label, tree in worktrees.items():
    entry = tree / "artifacts" / "numeric-ci-scene.tsx"
    entry.parent.mkdir(parents=True, exist_ok=True)
    entry.write_text(fixture)
    entries[label] = entry
values = {"baseline": [], "current": []}
digest = None
for pair in range(-1, 7):
    for label in ("baseline", "current") if pair % 2 == 0 else ("current", "baseline"):
        path = output / f"{pair}-{label}.mp4"
        cmd = ["bun", "packages/rendrix/src/cli.ts", "render", str(entries[label]), "Numeric", str(path),
               "--remotion-entry", "--renderer", "cpu", "--codec", "h264", "--crf", "18", "--x264-preset", "veryfast"]
        start = time.perf_counter()
        proc = subprocess.run(cmd, cwd=worktrees[label], env=environment, text=True, capture_output=True, timeout=45)
        elapsed = time.perf_counter() - start
        if proc.returncode:
            raise RuntimeError(proc.stderr + proc.stdout)
        stream = json.loads(subprocess.check_output(["ffprobe", "-v", "error", "-select_streams", "v:0",
            "-count_frames", "-show_entries", "stream=codec_name,width,height,r_frame_rate,nb_read_frames",
            "-of", "json", str(path)], text=True))["streams"][0]
        for key, expected in {"codec_name": "h264", "width": 1280, "height": 720,
                              "r_frame_rate": "30/1", "nb_read_frames": "150"}.items():
            if stream.get(key) != expected:
                raise RuntimeError(f"{path.name}: {key}={stream.get(key)} instead of {expected}")
        decoded = subprocess.check_output(["ffmpeg", "-v", "error", "-i", str(path), "-map", "0:v:0",
                                          "-f", "hash", "-hash", "sha256", "pipe:1"], text=True).strip()
        if digest is None:
            digest = decoded
        elif digest != decoded:
            raise RuntimeError(f"Decoded output differs for {path.name}: {decoded} vs {digest}")
        if pair >= 0:
            values[label].append(elapsed)
        print(label, pair, round(elapsed, 4), decoded, flush=True)
        path.unlink()
report = {"resolution": "1280x720", "fps": 30, "frames": 150, "pairs": 7, "warmup_pairs": 1,
          "engine_sha256": hashlib.file_digest(engine.open("rb"), "sha256").hexdigest(),
          "decoded_hash": digest, "trials_s": values,
          "median_s": {key: statistics.median(trials) for key, trials in values.items()},
          "median_paired_saving_s": statistics.median(a - b for a, b in zip(values["baseline"], values["current"]))}
(output / "paired-numeric-export.json").write_text(json.dumps(report, indent=2) + "\n")
print(json.dumps(report, indent=2))
