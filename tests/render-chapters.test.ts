import { expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { render, renderMedia } from "../packages/rendrix/src/render";

const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
const engine = process.env.RENDRIX_ENGINE;
const cli = "packages/rendrix/src/cli.ts";
const input = "examples/intro.tsx";
const chapters = [{ startFrame: 0, title: "第一章 #1; A=B \\ 本文" },
  { startFrame: 7, title: "次の章" }] as const;
const fps = 29;

function run(binary: string, args: string[]) {
  const p = Bun.spawnSync([binary, "-v", "error", ...args]);
  if (p.exitCode !== 0) throw new Error(p.stderr.toString());
  return p.stdout;
}
function packets(file: string, stream: string) {
  return JSON.parse(run(ffprobe, ["-select_streams", stream, "-show_packets", "-show_data_hash", "sha256",
    "-show_entries", "packet=pts,dts,duration,data_hash", "-of", "json", file]).toString()).packets;
}
function verify(file: string, frames: number) {
  const probe = JSON.parse(run(ffprobe, ["-show_chapters", "-show_format", "-of", "json", file]).toString());
  expect(probe.chapters).toHaveLength(chapters.length);
  expect(probe.format.tags.title).toBe("合成テスト");
  for (const [index, chapter] of chapters.entries()) {
    const found = probe.chapters[index];
    expect(found.tags.title).toBe(chapter.title);
    expect(Math.abs(Number(found.start_time) - chapter.startFrame / fps)).toBeLessThan(0.001001);
    expect(Math.abs(Number(found.end_time) - (chapters[index + 1]?.startFrame ?? frames) / fps)).toBeLessThan(0.001001);
  }
}

test("render validates chapter shape, count, container and output-frame bounds before starting the worker", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-invalid-chapters-"));
  try {
    const out = join(dir, "old.mp4");
    await Bun.write(out, "old");
    const options = { input, out, frames: 9, engine: join(dir, "not-an-engine") };
    for (const entries of [
      [{ startFrame: 1, title: "First" }],
      [{ startFrame: 0, title: "First" }, { startFrame: 9, title: "end" }],
      [{ startFrame: 0, title: "First" }, { startFrame: 0, title: "same" }],
      [{ startFrame: 0, title: "Invalid\nheader" }],
      [{ startFrame: 0, title: "Invalid\\" }],
      [{ startFrame: 0, title: "章".repeat(86) }],
      Array.from({ length: 65 }, (_, startFrame) => ({ startFrame, title: "chapter" })),
    ]) await expect(render({ ...options, chapters: entries })).rejects.toThrow(/chapter/i);
    await expect(render({ ...options, out: join(dir, "picture.gif"), chapters })).rejects.toThrow("Chapters require MP4");
    expect(await readFile(out, "utf8")).toBe("old");
    expect(await readdir(dir)).toEqual(["old.mp4"]);
    for (const args of [
      ["render", input, "--out", out, "--chapters", "a.json", "--chapters", "b.json"],
      ["render", input, "--out", out, "--sequence", "--chapters", "missing.json"],
      ["render", input, "--out", out, "--chapters", "https://example.invalid/chapters.json"],
      ["still", input, "--out", out, "--chapters", "missing.json"],
    ]) {
      const p = Bun.spawnSync([process.execPath, cli, ...args]);
      expect(p.exitCode).not.toBe(0);
      expect(p.stderr.toString()).toContain("--chapters");
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test.skipIf(!engine)("ordinary chaptered MP4 CLI keeps every video and audio packet on the dense output clock", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-render-chapters-"));
  try {
    const wav = join(dir, "音声.wav"), file = join(dir, "章の一覧.json"), plain = join(dir, "plain.mp4"),
      output = join(dir, "章付き.mp4");
    run(ffmpeg, ["-f", "lavfi", "-i", "sine=frequency=540:sample_rate=24000:duration=2", "-c:a", "pcm_s16le", wav]);
    await Bun.write(file, JSON.stringify(chapters));
    const flags = [process.execPath, cli, "render", input, "--renderer", "cpu", "--engine", engine!,
      "--fps", String(fps), "--frames", "3-12,22-34", "--audio-wav", wav, "--metadata", "title=合成テスト"];
    for (const args of [["--out", plain], ["--out", output, "--chapters", file]]) {
      const p = Bun.spawnSync([...flags, ...args]);
      if (p.exitCode !== 0) throw new Error(p.stderr.toString());
      expect(JSON.parse(p.stdout.toString()).probe.streams[0].nb_read_frames).toBe("23");
    }
    verify(output, 23);
    expect(packets(output, "v:0")).toHaveLength(23);
    expect(packets(output, "v:0")).toEqual(packets(plain, "v:0"));
    expect(packets(output, "a:0").length).toBeGreaterThan(20);
    expect(packets(output, "a:0")).toEqual(packets(plain, "a:0"));
    expect((await readdir(dir)).sort()).toEqual(["plain.mp4", "章の一覧.json", "章付き.mp4", "音声.wav"].sort());
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 45_000);

test.skipIf(!engine)("renderMedia exposes silent chapters with a buffer and abort leaves no chapter stage", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-chapters-buffer-"));
  try {
    const project = join(dir, "小さな素材.jsx"), out = join(dir, "result.mp4");
    await Bun.write(project, `import { Composition, registerRoot } from "remotion";
      const Scene = () => <div style={{position: "absolute", inset: 0, background: "blue"}} />;
      registerRoot(() => <Composition id="Sample" component={Scene} width={128} height={80} fps={29} durationInFrames={25} />);`);
    const options = { input: project, composition: { id: "Sample" }, codec: "h264" as const, engine,
      renderer: "cpu" as const, frameRange: [6, 14] as const, metadata: { title: "合成テスト" }, muted: true };
    const base = await renderMedia(options);
    const encoded = await renderMedia({ ...options, chapters });
    expect(encoded.contentType).toBe("video/mp4");
    await Bun.write(out, encoded.buffer);
    verify(out, 9);
    const bare = join(dir, "original.mp4");
    await Bun.write(bare, base.buffer);
    expect(packets(out, "v:0")).toEqual(packets(bare, "v:0"));
    expect(packets(out, "a:0")).toEqual([]);
    const signal = new AbortController();
    await expect(render({ input, out, engine, renderer: "cpu", frames: 10, chapters,
      signal: signal.signal, onProgress: ({ completedFrames }) => {
        if (completedFrames === 1) signal.abort(new Error("chapter cancellation test"));
      } })).rejects.toThrow("chapter cancellation test");
    expect((await readFile(out)).equals(encoded.buffer)).toBe(true);
    expect((await readdir(dir)).sort()).toEqual(["original.mp4", "result.mp4", "小さな素材.jsx"].sort());
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 45_000);

const hasCodec = (name: string) => Bun.spawnSync([ffmpeg, "-hide_banner", "-encoders"]).stdout.toString()
  .split(/\r?\n/).some(line => line.trim().split(/\s+/)[1] === name);
for (const [encoder, codec] of [["libx265", "hevc"], ["libaom-av1", "av1"]] as const) {
  test.skipIf(!engine || !hasCodec(encoder))(`ordinary ${codec} MP4 retains chapter and video timestamps`, async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-chapters-codec-"));
    try {
      const out = join(dir, "chapter.mp4"), plain = join(dir, "plain.mp4");
      const settings = { input, engine, renderer: "cpu", encoder, frames: 9,
        configOverrides: { fps, width: 128, height: 80 }, metadata: { title: "合成テスト" } } as const;
      await render({ ...settings, out: plain });
      const result = await render({ ...settings, out, chapters });
      expect(result.probe.streams[0].codec_name).toBe(codec);
      verify(out, 9);
      expect(packets(out, "v:0")).toEqual(packets(plain, "v:0"));
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 45_000);
}
