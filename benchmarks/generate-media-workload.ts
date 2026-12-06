import {mkdir} from "node:fs/promises";
import {join} from "node:path";

export async function generateMediaWorkload(directory: string, width: number, height: number, seconds: number) {
  await mkdir(directory, {recursive: true});
  for (const [name, source, color, hz] of [
    ["clip-a", "testsrc2", "red", 440],
    ["clip-b", "smptebars", "blue", 660],
  ] as const) {
    const child = Bun.spawn([process.env.RENDRIX_FFMPEG ?? "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
      "-f", "lavfi", "-i", `${source}=size=${width}x${height}:rate=30`,
      "-f", "lavfi", "-i", "sine=frequency=" + hz + ":sample_rate=48000",
      "-t", String(seconds), "-vf", "drawbox=x=0:y=0:w=80:h=80:color=" + color + ":t=fill",
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-threads", "2",
      "-c:a", "aac", "-b:a", "128k", join(directory, name + ".mp4")], {stderr: "inherit", stdout: "ignore"});
    if (await child.exited !== 0) throw new Error("Failed to generate " + name);
  }
}
