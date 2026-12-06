import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { render } from "../packages/rendrix/src/render";

const engine = process.env.RENDRIX_ENGINE;
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const input = fileURLToPath(new URL("./fixtures/remotion-scope/transparent.tsx", import.meta.url));
const source = ["--remotion-entry", "--composition", "Overlay", "--renderer", "cpu", "--width", "64", "--height", "64"];

async function run(command: string[]) {
  const child = Bun.spawn(command, { stdout: "pipe", stderr: "pipe" });
  const [stdout, error, code] = await Promise.all([new Response(child.stdout).arrayBuffer(), new Response(child.stderr).text(), child.exited]);
  return { stdout, error, code };
}

test.skipIf(!engine)("CLI H.265 produces a decodable 10-bit hvc1 MP4 with AAC", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-hevc-"));
  try {
    const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
    const sound = join(root, "tone.wav");
    const generated = await run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=900:sample_rate=48000", "-t", "0.1", "-ac", "2", sound]);
    if (generated.code) throw new Error(generated.error);
    const out = join(root, "ten.MP4");
    const result = await run([process.execPath, cli, "render", input, out, ...source,
      "--codec", "h265", "--pixel-format", "yuv420p10le", "--crf", "18", "--audio-wav", sound]);
    if (result.code) throw new Error(result.error);
    const meta = JSON.parse(new TextDecoder().decode(result.stdout));
    expect(meta.encoder).toBe("libx265");
    const [video, audio] = meta.probe.streams;
    expect(video.codec_name).toBe("hevc");
    expect(video.codec_tag_string).toBe("hvc1");
    expect(video.pix_fmt).toBe("yuv420p10le");
    expect(video.nb_read_frames).toBe("2");
    expect(audio.codec_name).toBe("aac");
    expect(audio.sample_rate).toBe("48000");
    expect(audio.channels).toBe(2);
    const decoded = await run([ffmpeg, "-v", "error", "-i", out, "-an", "-threads", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"]);
    if (decoded.code) throw new Error(decoded.error);
    const pixels = new Uint8Array(decoded.stdout);
    expect(pixels.length).toBe(2 * video.width * video.height * 4);
    const rgb = (f: number, x: number, y: number) => pixels.slice(((f * video.height + y) * video.width + x) * 4, ((f * video.height + y) * video.width + x) * 4 + 3);
    const [r, g, b] = rgb(0, 6, 6);
    const [r2, g2, b2] = rgb(1, 22, 6);
    expect(r).toBeGreaterThan(Math.max(g, b) + 70);
    expect(b2).toBeGreaterThan(Math.max(r2, g2) + 70);

    const api = await render({ input, out: join(root, "eight.mp4"), encoder: "libx265", renderer: "cpu",
      remotionEntry: true, composition: "Overlay", frames: 1, configOverrides: { width: 64, height: 64 },
      muted: true, audioWav: join(root, "must-not-open.wav") });
    expect(api.probe.streams).toHaveLength(1);
    expect(api.probe.streams[0].pix_fmt).toBe("yuv420p");
    expect(api.probe.streams[0].codec_tag_string).toBe("hvc1");
    expect((await readdir(root)).sort()).toEqual(["eight.mp4", "ten.MP4", "tone.wav"]);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30000);

test("HEVC validates container, alpha, bit depth and encoder options", async () => {
  for (const [out, args, message] of [
    ["bad.webm", ["--codec", "h265"], "requires a .mp4"],
    ["bad.mp4", ["--codec", "h265", "--encoder", "libx264"], "conflicts"],
    ["bad.mp4", ["--codec", "h265", "--transparent"], "does not support transparency"],
    ["bad.mp4", ["--codec", "h265", "--pixel-format", "yuva420p"], "no alpha"],
    ["bad.mp4", ["--pixel-format", "yuv420p10le"], "requires --codec h265"],
    ["bad.mp4", ["--codec", "h265", "--x264-preset", "slow"], "does not accept an x264 preset"],
    ["bad.mp4", ["--codec", "h265", "--crf", "52"], "integer from 0 to 51"],
    ["bad.mp4", ["--codec", "h265", "--width", "49"], "requires even width and height"],
    ["bad.mp4", ["--codec", "h265", "--height", "48"], "requires at least 64×64"],
  ] as const) {
    const r = await run([process.execPath, cli, "render", input, out, ...source, ...args]);
    expect(r.code).toBe(1);
    expect(r.error).toContain(message);
  }
});
