import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { withPreviewServer } from "rendrix/player";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const input = "tests/preview-range-fixture.tsx";
const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";

test("preview save validates the CLI before opening project files", async () => {
  for (const [command, flags, diagnostic] of [
    ["render", ["--save-mp4", "unused.mp4"], "only applies to rendrix preview"],
    ["preview", ["--save-mp4", "unused.mp4"], "requires audio preview mode"],
    ["preview", ["--audio", "--save-mp4", "unsupported.mkv"], "must be a local .mp4 filename"],
    ["preview", ["--audio", "--save-mp4", "one.mp4", "--save-mp4", "two.mp4"], "Pass --save-mp4 only once"],
  ] as const) {
    const p = Bun.spawnSync([process.execPath, cli, command, "not-read.tsx", ...flags]);
    expect(p.exitCode).toBe(1);
    expect(p.stdout.toString()).toBe("");
    expect(p.stderr.toString()).toContain(diagnostic);
  }
  const dir = await mkdtemp(join(tmpdir(), "rendrix-preview-save-existing-"));
  try {
    const existing = join(dir, "existing.mp4");
    const directory = join(dir, "directory.mp4");
    await Bun.write(existing, "untouched");
    await mkdir(directory);
    for (const saveMp4 of [existing, directory]) {
      await expect(withPreviewServer({ input: "not-read.tsx", audio: true, saveMp4 }, async () => {}))
        .rejects.toThrow("Preview MP4 output already exists");
    }
    expect(await Bun.file(existing).text()).toBe("untouched");
    for (const parent of ["missing", "existing.mp4"]) {
      await expect(withPreviewServer({ input: "not-read.tsx", audio: true, saveMp4: join(dir, parent, "x.mp4") },
        async () => {})).rejects.toThrow("needs an existing output directory");
    }
    expect((await readdir(dir)).sort()).toEqual(["directory.mp4", "existing.mp4"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

async function initialUrl(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (!text.includes("\n")) {
      const { value, done } = await reader.read();
      if (done) throw new Error("Preview CLI did not announce its URL");
      text += decoder.decode(value, { stream: true });
    }
    return new URL(text.split("\n")[0]!.trim());
  } finally {
    reader.releaseLock();
  }
}

test.skipIf(!process.env.RENDRIX_ENGINE || process.platform === "win32")(
  "audio preview CLI persists exact downloaded MP4 and exposes retimed VTT separately",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-preview-save-test-"));
    try {
      const saved = join(dir, "確認版.mp4");
      const vtt = join(dir, "original.vtt");
      const tone = join(dir, "narration.wav");
      await Bun.write(vtt, "WEBVTT\n\n00:00:00.000 --> 00:00:01.800\n確認\n\n");
      const wave = Bun.spawnSync([ffmpeg, "-v", "error", "-f", "lavfi",
        "-i", "sine=frequency=440:sample_rate=48000:duration=2", "-ac", "2", "-c:a", "pcm_s16le", tone]);
      expect(wave.exitCode).toBe(0);
      const p = Bun.spawn([process.execPath, cli, "preview", input, "--renderer", "cpu", "--audio",
        "--frames", "1-2,11-12", "--captions", vtt, "--audio-wav", tone, "--save-mp4", saved], {
        stdout: "pipe", stderr: "inherit", signal: AbortSignal.timeout(25_000),
      });
      let preview: Uint8Array | undefined;
      try {
        const url = await initialUrl(p.stdout);
        const page = await (await fetch(url)).text();
        const mp4 = page.match(/download="rendrix-preview\.mp4" href="([^"]+)"/u)?.[1];
        const captions = page.match(/download="rendrix-preview\.vtt" href="([^"]+)"/u)?.[1];
        expect(mp4).toBe("./preview.mp4");
        expect(captions).toBe("./captions.vtt");
        const bytes = await fetch(new URL(mp4!, url));
        expect(bytes.status).toBe(200);
        expect(bytes.headers.get("content-type")).toBe("video/mp4");
        preview = new Uint8Array(await bytes.arrayBuffer());
        expect(preview.length).toBeGreaterThan(0);
        expect((await readFile(saved)).equals(preview)).toBe(true);
        expect(await (await fetch(new URL(captions!, url))).text()).toBe(
          "WEBVTT\n\n00:00:00.000 --> 00:00:00.200\n確認\n\n00:00:00.200 --> 00:00:00.400\n確認\n\n");
      } finally {
        p.kill("SIGTERM");
        expect(await p.exited).toBe(0);
      }
      expect((await readFile(saved)).equals(preview!)).toBe(true);
      const probe = Bun.spawnSync([ffprobe, "-v", "error", "-show_entries",
        "stream=codec_name,nb_frames,duration", "-of", "json", saved]);
      expect(probe.exitCode).toBe(0);
      const { streams } = JSON.parse(probe.stdout.toString());
      expect(streams[0]).toMatchObject({codec_name: "h264", nb_frames: "4", duration: "0.400000"});
      expect(streams[1]).toMatchObject({codec_name: "aac", duration: "0.400000"});
      expect((await readdir(dir)).sort()).toEqual(["narration.wav", "original.vtt", "確認版.mp4"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 35_000,
);

test.skipIf(!process.env.RENDRIX_ENGINE)("preview without caption input offers only the MP4 download", async () => {
  await withPreviewServer({ input, audio: true, renderer: "cpu", startFrame: 1, endFrame: 3 }, async ({ url }) => {
    const page = await (await fetch(url)).text();
    expect(page).toContain('download="rendrix-preview.mp4"');
    expect(page).not.toContain('download="rendrix-preview.vtt"');
    expect((await fetch(new URL("captions.vtt", url))).status).toBe(404);
  });
}, 15_000);


test.skipIf(!process.env.RENDRIX_ENGINE)("two preview runs cannot replace a concurrently saved snapshot", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-preview-save-race-"));
  try {
    const saveMp4 = join(dir, "one.mp4");
    const outcomes = await Promise.allSettled([1, 13].map(startFrame =>
      withPreviewServer({ input, audio: true, renderer: "cpu", startFrame, endFrame: startFrame + 2, saveMp4 },
        async ({ url }) => Buffer.from(await (await fetch(new URL("preview.mp4", url))).arrayBuffer()))));
    const success = outcomes.filter(r => r.status === "fulfilled");
    const failure = outcomes.filter(r => r.status === "rejected");
    expect(success).toHaveLength(1);
    expect(failure).toHaveLength(1);
    expect(String(failure[0]!.reason)).toContain("output already exists");
    expect((await readFile(saveMp4)).equals(success[0]!.value)).toBe(true);
    expect(await readdir(dir)).toEqual(["one.mp4"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 20_000);
