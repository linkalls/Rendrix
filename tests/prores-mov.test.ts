import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { render, renderMedia } from "../packages/rendrix/src/render";

const engine = process.env.RENDRIX_ENGINE;
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const input = fileURLToPath(new URL("./fixtures/remotion-scope/transparent.tsx", import.meta.url));

async function invoke(...args: string[]) {
  const child = Bun.spawn([process.execPath, cli, ...args], { stdout: "pipe", stderr: "pipe" });
  const [text, error, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { text, error, code };
}

async function decode(file: string, ...args: string[]) {
  const child = Bun.spawn([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", file,
    "-threads", "1", ...args, "pipe:1"], { stdout: "pipe", stderr: "pipe" });
  const [data, error, code] = await Promise.all([new Response(child.stdout).arrayBuffer(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(error);
  return data;
}

function soundtrack() {
  const sampleCount = 4000;
  const wav = Buffer.alloc(44 + sampleCount * 4);
  wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(192000, 28);
  wav.writeUInt16LE(4, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(sampleCount * 4, 40);
  for (let i = 0; i < sampleCount; i++) {
    wav.writeInt16LE(i % 2 === 0 ? 12000 : -12000, 44 + i * 4);
    wav.writeInt16LE(4000, 46 + i * 4);
  }
  return wav;
}

test.skipIf(!engine)("ProRes 4444 MOV preserves moving straight alpha and exact stereo PCM", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-prores-alpha-"));
  try {
    const audio = join(root, "sound.wav");
    const out = join(root, "overlay.MOV");
    await Bun.write(audio, soundtrack());
    const result = await invoke("render", input, out, "--codec", "prores", "--prores-profile", "4444",
      "--pixel-format", "yuva444p10le", "--remotion-entry", "--composition", "Overlay",
      "--renderer", "cpu", "--audio-wav", audio, "--fps", "29", "--width", "49", "--height", "25");
    if (result.code !== 0) throw new Error(result.error);
    const meta = JSON.parse(result.text);
    expect(meta.encoder).toBe("prores_ks");
    const [video, sound] = meta.probe.streams;
    expect(meta.probe.format.tags.major_brand).toBe("qt  ");
    expect(video.codec_tag_string).toBe("ap4h");
    expect(video.pix_fmt).toMatch(/^yuva444p/);
    expect(video.nb_read_frames).toBe("2");
    expect(sound.codec_name).toBe("pcm_s16le");
    expect(sound.sample_rate).toBe("48000");
    expect(sound.channels).toBe(2);

    const data = new Uint8Array(await decode(out, "-an", "-f", "rawvideo", "-pix_fmt", "rgba"));
    expect(data).toHaveLength(2 * 49 * 25 * 4);
    const pixel = (f: number, x: number, y: number) => Array.from(data.slice(((f * 25 + y) * 49 + x) * 4).subarray(0, 4));
    const [r, g, b, a] = pixel(0, 6, 6);
    const [r2, g2, b2, a2] = pixel(1, 22, 6);
    expect(r).toBeGreaterThan(220);
    expect(g + b).toBeLessThan(45);
    expect(b2).toBeGreaterThan(220);
    expect(r2 + g2).toBeLessThan(45);
    expect(Math.abs(a - 128)).toBeLessThanOrEqual(4);
    expect(Math.abs(a2 - 128)).toBeLessThanOrEqual(4);
    expect(pixel(0, 22, 6)[3]).toBeLessThanOrEqual(3);
    expect(pixel(1, 6, 6)[3]).toBeLessThanOrEqual(3);
    expect(pixel(0, 40, 6)[3]).toBeGreaterThanOrEqual(252);

    const pcm = new Int16Array(await decode(out, "-map", "0:a:0", "-f", "s16le"));
    expect(pcm).toHaveLength(Math.floor(2 * 48000 / 29) * 2);
    expect(Array.from(pcm.subarray(0, 6))).toEqual([12000, 4000, -12000, 4000, 12000, 4000]);
    expect((await readdir(root)).sort()).toEqual(["overlay.MOV", "sound.wav"]);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30000);

test.skipIf(!engine)("all ProRes profiles select the right tags; muted alpha XQ works", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-prores-profiles-"));
  try {
    for (const [profile, tag] of [[undefined, "apch"], ["proxy", "apco"], ["light", "apcs"], ["standard", "apcn"],
      ["4444", "ap4h"], ["4444-xq", "ap4x"]] as const) {
      const result = await render({ input, out: join(root, `${tag}.mov`), proResProfile: profile,
        renderer: "cpu", remotionEntry: true, composition: "Overlay", frames: 1, muted: true,
        audioWav: join(root, "must-not-open.wav"), transparent: profile === "4444-xq" });
      expect(result.probe.streams).toHaveLength(1);
      const [video] = result.probe.streams;
      expect(video.codec_name).toBe("prores");
      expect(video.codec_tag_string).toBe(tag);
      expect(video.pix_fmt.startsWith("yuva")).toBe(profile === "4444-xq");
    }
    const implicitAlpha = await render({ input, out: join(root, "implicit.mov"), renderer: "cpu",
      remotionEntry: true, composition: "Overlay", frames: 1, transparent: true });
    expect(implicitAlpha.probe.streams[0].codec_tag_string).toBe("ap4h");
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30000);

test("ProRes validates options before starting the native engine", async () => {
  for (const [args, error] of [
    [["render", input, "bad.mp4", "--codec", "prores"], "requires a .mov"],
    [["render", input, "bad.mp4", "--prores-profile", "hq"], "requires a .mov"],
    [["render", input, "bad.mov", "--prores-profile", "unknown"], "profile must be"],
    [["render", input, "bad.mov", "--prores-profile", "hq", "--transparent"], "needs the 4444"],
    [["render", input, "bad.mov", "--prores-profile", "4444", "--pixel-format", "yuv422p10le"], "requires --pixel-format"],
    [["render", input, "bad.mov", "--encoder", "libx264"], "requires the prores_ks"],
    [["render", input, "bad.mp4", "--prores-bits-per-macroblock", "500"], "requires a ProRes .mov"],
    [["render", input, "bad.mov", "--prores-bits-per-macroblock", "127"], "integer from 128 to 8192"],
    [["render", input, "bad.mov", "--prores-bits-per-macroblock", "8193"], "integer from 128 to 8192"],
    [["render", input, "bad.mov", "--prores-bits-per-macroblock", "512.5"], "integer from 128 to 8192"],
    [["render", input, "bad.mov", "--crf", "17"], "does not accept CRF"],
    [["render", input, "bad.webm", "--pixel-format", "yuva444p10le"], "requires a ProRes .mov"],
    [["render", input, "bad.mov", "--remotion-entry", "--composition", "Overlay", "--width", "49"], "requires even width"],
  ] as const) {
    const r = await invoke(...args);
    expect(r.code).toBe(1);
    expect(r.error).toContain(error);
  }
});

test("renderMedia rejects a ProRes budget on other codecs or outside the range", async () => {
  const base = { input, composition: { id: "Overlay" } };
  await expect(renderMedia({ ...base, codec: "h264", ...({ proResBitsPerMacroblock: 512 } as object) }))
    .rejects.toThrow("ProRes-only");
  for (const bits of [127, 8193, 512.5, NaN]) {
    await expect(renderMedia({ ...base, codec: "prores", proResBitsPerMacroblock: bits }))
      .rejects.toThrow("integer from 128 to 8192");
  }
});

test.skipIf(!engine)("ProRes budgets change encoded size through CLI and renderMedia, with profile and frames intact", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-prores-budget-"));
  const texture = fileURLToPath(new URL("./fixtures/remotion-scope/prores-budget.tsx", import.meta.url));
  try {
    const low = join(root, "low.mov");
    const high = join(root, "high.mov");
    const run = await invoke("render", texture, low, "--renderer", "cpu", "--remotion-entry",
      "--composition", "Texture", "--codec", "prores", "--prores-profile", "hq", "--prores-bits-per-macroblock", "256");
    if (run.code !== 0) throw new Error(run.error);
    const source = { input: texture, composition: { id: "Texture" }, codec: "prores", renderer: "cpu", proResProfile: "hq" } as const;
    const upper = await renderMedia({ ...source, outputLocation: high, proResBitsPerMacroblock: 2400 });
    for (const video of [JSON.parse(run.text).probe.streams[0], upper.probe.streams[0]]) {
      expect(video.codec_tag_string).toBe("apch");
      expect(video.pix_fmt).toBe("yuv422p10le");
      expect(video.nb_read_frames).toBe("1");
    }
    expect(Bun.file(low).size).toBeLessThan(Bun.file(high).size);
    expect((await decode(high, "-an", "-f", "rawvideo", "-pix_fmt", "rgba")).byteLength).toBe(192 * 128 * 4);
    const auto = await renderMedia(source);
    const explicit = await renderMedia({ ...source, proResBitsPerMacroblock: null });
    expect(explicit.buffer.equals(auto.buffer)).toBe(true);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30000);
