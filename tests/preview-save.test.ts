import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { withPreviewServer } from "rendrix/player";
import { extractMp4Captions, extractMp4Chapters } from "rendrix/render";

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
    ["render", ["--embed-captions", "jpn"], "Render --embed-captions requires --captions"],
    ["still", ["--embed-captions", "jpn"], "only applies to rendrix preview or MP4 render"],
    ["preview", ["--audio", "--embed-captions", "jpn"], "requires --save-mp4 and --captions"],
    ["preview", ["--audio", "--embed-captions", "JA"], "expects an ISO 639-2 language"],
    ["preview", ["--audio", "--embed-captions", "jpn", "--embed-captions", "eng"], "Pass --embed-captions only once"],
    ["preview", ["--source-chapters", "unused.json"], "requires audio preview mode"],
    ["preview", ["--audio", "--chapters", "a.json", "--source-chapters", "b.json"], "Choose either --chapters or --source-chapters"],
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
    await expect(withPreviewServer({ input: "not-read.tsx", audio: true, embedCaptionsLanguage: "jpn" }, async () => {}))
      .rejects.toThrow("require audio preview, saveMp4 and captionsFile");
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

test.skipIf(!process.env.RENDRIX_ENGINE || process.platform === "win32")(
  "preview saves verified selectable Japanese captions on the same MP4 and packed clock",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-preview-embed-test-"));
    try {
      const plain = join(dir, "plain.mp4"), saved = join(dir, "字幕付き.mp4"), tone = join(dir, "tone.wav"),
        captionsFile = join(dir, "original.srt"), chaptersFile = join(dir, "chapters.json");
      const wav = Bun.spawnSync([ffmpeg, "-v", "error", "-f", "lavfi",
        "-i", "sine=frequency=440:sample_rate=48000:duration=2", "-ac", "2", "-c:a", "pcm_s16le", tone]);
      expect(wav.exitCode).toBe(0);
      await Bun.write(captionsFile, [
        "1", "00:00:00,080 --> 00:00:00,244", "飛鳥文化", "",
        "2", "00:00:00,390 --> 00:00:00,900", "カット区間", "",
        "3", "00:00:01,128 --> 00:00:01,285", "白鳳文化", "",
      ].join("\n"));
      const chapters = [{ startFrame: 0, title: "問題" }, { startFrame: 2, title: "解答" }];
      await Bun.write(chaptersFile, JSON.stringify([
        { startFrame: 0, title: "問題" }, { startFrame: 3, title: "切り落とし" }, { startFrame: 11, title: "解答" },
      ]));
      const ranges = [{ startFrame: 1, endFrame: 3 }, { startFrame: 11, endFrame: 13 }];
      await withPreviewServer({ input, renderer: "cpu", audio: true, audioWav: tone, frameRanges: ranges,
        saveMp4: plain, chapters }, async () => {});
      const p = Bun.spawn([process.execPath, cli, "preview", input, "--renderer", "cpu", "--audio",
        "--frames", "1-2,11-12", "--source-chapters", chaptersFile, "--captions", captionsFile, "--audio-wav", tone,
        "--save-mp4", saved, "--embed-captions", "jpn"], {
        stdout: "pipe", stderr: "inherit", signal: AbortSignal.timeout(25_000),
      });
      try {
        const url = await initialUrl(p.stdout);
        expect((await readFile(saved)).equals(new Uint8Array(await (await fetch(new URL("preview.mp4", url))).arrayBuffer()))).toBe(true);
        const html = await (await fetch(url)).text();
        expect(html).toContain('<option value="1">問題</option>');
        expect(html).toContain('<option value="11">解答</option>');
        expect(html).not.toContain("切り落とし");
        const expected = [{ startMs: 0, endMs: 144, text: "飛鳥文化" }, { startMs: 228, endMs: 385, text: "白鳳文化" }];
        expect(await (await fetch(new URL("caption-cues.json", url))).json()).toEqual(expected);
        expect(await (await fetch(new URL("captions.vtt", url))).text()).toContain("00:00:00.228 --> 00:00:00.385\n白鳳文化");
        const embedded = await extractMp4Captions({ input: saved });
        expect(embedded.track).toMatchObject({ track: 0, codec: "mov_text", language: "jpn" });
        expect(embedded.cues).toEqual(expected);
      } finally {
        p.kill("SIGTERM");
        expect(await p.exited).toBe(0);
      }
      expect(await extractMp4Chapters({ input: saved })).toEqual([
        { startMs: 0, title: "問題" }, { startMs: 200, title: "解答" },
      ]);
      for (const select of ["v:0", "a:0"]) {
        const packets = (path: string) => {
          const r = Bun.spawnSync([ffprobe, "-v", "error", "-select_streams", select, "-show_packets",
            "-show_data_hash", "sha256", "-show_entries",
            "packet=pts,dts,duration,data_hash:packet_side_data=skip_samples,discard_padding", "-of", "compact=p=0", path]);
          expect(r.exitCode).toBe(0);
          return r.stdout.toString();
        };
        expect(packets(saved)).toBe(packets(plain));
      }
      const none = join(dir, "empty.srt"), missing = join(dir, "not-saved.mp4");
      await Bun.write(none, "1\n00:00:00,390 --> 00:00:00,900\nカット区間\n");
      await expect(withPreviewServer({ input, renderer: "cpu", audio: true, frameRanges: ranges, captionsFile: none,
        saveMp4: missing, embedCaptionsLanguage: "jpn" }, async () => {})).rejects.toThrow("No captions are inside");
      expect(await Bun.file(missing).exists()).toBe(false);
      console.log("Saved preview embeds clipped Japanese cues and source-frame chapters with exact H.264/AAC packets, matching preview bytes");
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 35_000,
);

test.skipIf(!process.env.RENDRIX_ENGINE)("preview without caption input omits the VTT download", async () => {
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
