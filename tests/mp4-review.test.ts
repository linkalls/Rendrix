import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { withMp4Review } from "rendrix/player";

test("MP4 review serves only the original local bytes and untampered sidecar clock", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-review-test-"));
  try {
    const input = join(dir, "読み上げ.mp4"), captionsFile = join(dir, "字幕.srt");
    // Byte fixture for the HTTP contract; real decoding is covered in Chrome.
    const bytes = Uint8Array.from({ length: 4000 }, (_, i) => i * 13 % 256);
    await Bun.write(input, bytes);
    await Bun.write(captionsFile, "1\n00:00:00,437 --> 00:00:00,700\n推古朝 <確認>\n");
    await expect(withMp4Review({ input: "https://example.test/movie.mp4" }, async () => {}))
      .rejects.toThrow("local MP4");
    await expect(withMp4Review({ input: captionsFile }, async () => {})).rejects.toThrow("local MP4");
    let closed!: URL;
    await withMp4Review({ input, captionsFile }, async ({ url }) => {
      closed = url;
      expect(url.hostname).toBe("127.0.0.1");
      expect((await fetch(new URL("/", url))).status).toBe(404);
      expect((await fetch(new URL("other.mp4", url))).status).toBe(404);
      const page = await (await fetch(url)).text();
      expect(page).toContain("Copy preview time");
      expect(page).toContain('id="mp4-loop"><fieldset disabled>');
      expect(page).toContain("Mark current time as start");
      expect(page).toContain("Stop repeating");
      expect(page).toContain("Find a caption");
      expect(page).toContain("Copy retake times");
      expect(page).toContain("Download section subtitles (SRT)");
      expect(page).toContain("Download section audio (WAV)");
      expect(page).toContain('aria-label="Audio replacement flags"');
      expect(page).not.toContain("Jump to source frame");
      expect(page).not.toContain(input);
      const mp4 = new URL("preview.mp4", url);
      const metadata = await fetch(mp4, { method: "HEAD" });
      expect(metadata.headers.get("Content-Length")).toBe("4000");
      expect(metadata.headers.get("Accept-Ranges")).toBe("bytes");
      expect(metadata.headers.get("Cache-Control")).toBe("no-store");
      const slice = await fetch(mp4, { headers: { Range: "bytes=193-222" } });
      expect(slice.status).toBe(206);
      expect(slice.headers.get("Content-Range")).toBe("bytes 193-222/4000");
      expect(new Uint8Array(await slice.arrayBuffer())).toEqual(bytes.slice(193, 223));
      const full = await fetch(mp4);
      expect(new Uint8Array(await full.arrayBuffer())).toEqual(bytes);
      const cues = await (await fetch(new URL("caption-cues.json", url))).json();
      expect(cues).toEqual([{ startMs: 437, endMs: 700, text: "推古朝 <確認>" }]);
      expect(await Bun.file(input).bytes()).toEqual(bytes);
      const retake = new URL("captions.srt?startMs=500&endMs=650", url);
      const download = await fetch(retake);
      expect(download.headers.get("Content-Disposition")).toBe('attachment; filename="retake.srt"');
      expect(await download.text()).toBe("1\n00:00:00,000 --> 00:00:00,150\n推古朝 <確認>\n\n");
      expect(await (await fetch(new URL("captions.srt?startMs=700&endMs=900", url))).text()).toBe("");
      for (const query of ["", "?startMs=400", "?startMs=4&startMs=5&endMs=6", "?startMs=1.2&endMs=8",
        "?startMs=8&endMs=6", "?startMs=8&endMs=8", "?startMs=-1&endMs=8"]) {
        expect((await fetch(new URL("captions.srt" + query, url))).status).toBe(400);
      }
      await Bun.write(input, bytes.slice(0, 2));
      expect((await fetch(mp4)).status).toBe(409);
      expect((await fetch(retake)).status).toBe(409);
    });
    await withMp4Review({ input }, async ({ url }) => {
      expect(await (await fetch(url)).text()).not.toContain("Download section subtitles");
      expect((await fetch(new URL("captions.srt?startMs=0&endMs=100", url))).status).toBe(404);
    });
    await expect(fetch(closed)).rejects.toThrow();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const encoders = Bun.spawnSync([ffmpeg, "-v", "error", "-encoders"], { stdout: "pipe", stderr: "pipe" });
const canEmbed = encoders.success && /\bmov_text\b/u.test(encoders.stdout.toString()) && Bun.spawnSync([ffprobe, "-version"]).success;

test("MP4 review rejects conflicting or invalid caption-track flags before reading the file", () => {
  const run = (...args: string[]) => Bun.spawnSync([process.execPath, cli, "review-mp4", "absent.mp4", ...args]);
  for (const value of ["-1", "64", "0.5", "1e1"]) {
    const result = run("--caption-track=" + value);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain("zero-based integer");
  }
  expect(run("--caption-track", "0", "--caption-track", "1").stderr.toString()).toContain("Usage:");
  for (const tag of ["", "ja", "ja-JP", "j1n", " eng"]) {
    const result = run("--caption-language=" + tag);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain("three-letter MP4 tag");
  }
  expect(run("--caption-language", "jpn", "--caption-language", "eng").stderr.toString()).toContain("Usage:");
  expect(run("--caption-track", "0", "--caption-language", "jpn").stderr.toString()).toContain("not both");
  expect(run("--captions", "a.srt", "--caption-language", "jpn").stderr.toString()).toContain("not both");
  expect(run("--caption-track", "0", "--captions", "a.srt").stderr.toString()).toContain("not both");
  expect(run("--embedded-captions", "--captions", "a.srt").stderr.toString()).toContain("not both");
  expect(run("--embedded-captions", "--embedded-captions").stderr.toString()).toContain("Usage:");
  expect(run("--embedded-chapters", "--embedded-chapters").stderr.toString()).toContain("Usage:");
});

test("MP4 review rejects malformed or duplicate start times before reading the file", () => {
  const run = (...args: string[]) => Bun.spawnSync([process.execPath, cli, "review-mp4", "absent.mp4", ...args]);
  for (const value of ["", "-1", "0.0001", "Infinity", "1e2", "1&bad=2", " 1", "1000000000"]) {
    const result = run("--start-time=" + value);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain("nonnegative decimal seconds");
  }
  expect(run("--start-time", "0", "--start-time", "1").stderr.toString()).toContain("Usage:");
});

test.skipIf(!canEmbed)("MP4 review serves fixed or selectable embedded subtitles on the saved media clock", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-review-embedded-"));
  try {
    const input = join(dir, "既存動画.mp4"), silent = join(dir, "no-subtitles.mp4");
    const ja = join(dir, "ja.srt"), en = join(dir, "en.srt");
    await Bun.write(ja, "1\n00:00:00,437 --> 00:00:00,690\n推古朝と飛鳥文化\n");
    await Bun.write(en, "1\n00:00:00,109 --> 00:00:00,490\nDifferent caption\n");
    function encode(...args: string[]) {
      const ret = Bun.spawnSync([ffmpeg, "-nostdin", "-v", "error", ...args], { stdout: "pipe", stderr: "pipe" });
      if (!ret.success) throw new Error(ret.stderr.toString());
    }
    encode("-f", "lavfi", "-i", "color=s=64x64:r=10:d=1", "-c:v", "mpeg4", silent);
    encode("-i", silent, "-i", en, "-i", ja, "-map", "0:v", "-map", "1:s", "-map", "2:s",
      "-c:v", "copy", "-c:s", "mov_text", "-metadata:s:s:0", "language=eng", "-metadata:s:s:1", "language=jpn",
      "-disposition:s:0", "0", "-disposition:s:1", "default", input);
    const original = await Bun.file(input).bytes();
    const ambiguous = join(dir, "ambiguous.mp4");
    encode("-i", input, "-map", "0", "-c", "copy", "-metadata:s:s:0", "language=jpn",
      "-metadata:s:s:0", "handler_name=全文 <em> & 補足",
      "-metadata:s:s:1", "handler_name=要点だけ", "-disposition:s:1", "default+forced", ambiguous);
    const beforeNamedReview = await Bun.file(ambiguous).bytes();
    await withMp4Review({ input: ambiguous, embeddedCaptions: true }, async ({ url }) => {
      const html = await (await fetch(url)).text();
      expect(html).toContain('<option value="0">jpn (#0) · 全文 &lt;em&gt; &amp; 補足</option>');
      expect(html).toContain('<option value="1" selected>jpn (#1) · 要点だけ (forced)</option>');
      expect(await (await fetch(new URL("subtitle/1.json", url))).json()).toEqual([
        { startMs: 437, endMs: 690, text: "推古朝と飛鳥文化" },
      ]);
    });
    expect(await Bun.file(ambiguous).bytes()).toEqual(beforeNamedReview);
    for (const embeddedCaptions of [false, true]) {
      await expect(withMp4Review({ input: ambiguous, embeddedCaptionLanguage: "jpn", embeddedCaptions }, async () => {}))
        .rejects.toThrow("multiple mov_text subtitle tracks tagged jpn (0, 1)");
      await expect(withMp4Review({ input, embeddedCaptionLanguage: "deu", embeddedCaptions }, async () => {}))
        .rejects.toThrow("no selectable mov_text subtitle track tagged deu");
    }
    await withMp4Review({ input, embeddedCaptionLanguage: "JPN" }, async ({ url }) => {
      expect(await (await fetch(new URL("caption-cues.json", url))).json()).toEqual([
        { startMs: 437, endMs: 690, text: "推古朝と飛鳥文化" },
      ]);
      expect((await fetch(new URL("subtitle/1.json", url))).status).toBe(404);
    });
    const child = Bun.spawn([process.execPath, cli, "review-mp4", input, "--embedded-captions",
      "--caption-language", "eng"], { stdout: "pipe", stderr: "inherit" });
    const stdout = child.stdout.getReader();
    try {
      const decoder = new TextDecoder();
      let line = "";
      while (!line.includes("\n")) {
        const chunk = await stdout.read();
        if (chunk.done) throw new Error("Review CLI exited before publishing its URL");
        line += decoder.decode(chunk.value, { stream: true });
      }
      const url = new URL(line.split("\n", 1)[0]!);
      const html = await (await fetch(url)).text();
      expect(html).toContain('<option value="0" selected>eng (#0)</option>');
      expect(html).toContain('<option value="1">jpn (#1)</option>');
      expect(await (await fetch(new URL("subtitle/0.json", url))).json()).toEqual([
        { startMs: 109, endMs: 490, text: "Different caption" },
      ]);
    } finally {
      child.kill();
      await stdout.cancel();
      await child.exited;
    }
    await expect(withMp4Review({ input: silent, embeddedCaptionTrack: 0 }, async () => {})).rejects.toThrow("no selectable subtitle tracks");
    await expect(withMp4Review({ input, embeddedCaptionTrack: 2 }, async () => {})).rejects.toThrow("no subtitle track 2");
    await expect(withMp4Review({ input: silent, embeddedCaptions: true }, async () => {})).rejects.toThrow("no selectable mov_text");
    await expect(withMp4Review({ input, embeddedCaptions: true, embeddedCaptionTrack: 2 }, async () => {}))
      .rejects.toThrow("no selectable mov_text subtitle track 2");
    await withMp4Review({ input, embeddedCaptions: true }, async ({ url }) => {
      const page = await (await fetch(url)).text();
      expect(page).toContain('<option value="0">eng (#0)</option>');
      expect(page).toContain('<option value="1" selected>jpn (#1)</option>');
      const enCues = new URL("subtitle/0.json", url), enVtt = new URL("subtitle/0.vtt", url);
      const [json, vtt] = await Promise.all([fetch(enCues), fetch(enVtt)]);
      expect(await json.json()).toEqual([{ startMs: 109, endMs: 490, text: "Different caption" }]);
      expect(await vtt.text()).toContain("00:00:00.109 --> 00:00:00.490\nDifferent caption");
      expect(await (await fetch(new URL("subtitle/1.json", url))).json()).toEqual([
        { startMs: 437, endMs: 690, text: "推古朝と飛鳥文化" },
      ]);
      const section = "?startMs=400&endMs=600";
      const srt = (track: number) => fetch(new URL("subtitle/" + track + ".srt" + section, url));
      expect(await (await srt(0)).text()).toBe("1\n00:00:00,000 --> 00:00:00,090\nDifferent caption\n\n");
      expect(await (await srt(1)).text()).toBe("1\n00:00:00,037 --> 00:00:00,200\n推古朝と飛鳥文化\n\n");
      expect((await srt(2)).status).toBe(404);
      expect((await fetch(enVtt, { method: "HEAD" })).headers.get("Content-Type")).toContain("text/vtt");
      expect((await fetch(enCues, { method: "POST" })).status).toBe(404);
      expect((await fetch(new URL("subtitle/2.json", url))).status).toBe(404);
      expect((await fetch(new URL("caption-cues.json", url))).status).toBe(404);
    });
    await withMp4Review({ input, embeddedCaptionTrack: 0 }, async ({ url }) => {
      expect(await (await fetch(new URL("caption-cues.json", url))).json()).toEqual([
        { startMs: 109, endMs: 490, text: "Different caption" },
      ]);
    });
    await withMp4Review({ input, embeddedCaptionTrack: 1 }, async ({ url }) => {
      const cues = new URL("caption-cues.json", url), vtt = new URL("captions.vtt", url), media = new URL("preview.mp4", url);
      expect(await (await fetch(cues)).json()).toEqual([{ startMs: 437, endMs: 690, text: "推古朝と飛鳥文化" }]);
      expect(await (await fetch(vtt)).text()).toContain("00:00:00.437 --> 00:00:00.690\n推古朝と飛鳥文化");
      const range = await fetch(media, { headers: { Range: "bytes=127-210" } });
      expect(range.status).toBe(206);
      expect(new Uint8Array(await range.arrayBuffer())).toEqual(original.slice(127, 211));
      expect(await Bun.file(input).bytes()).toEqual(original);
    });
    await withMp4Review({ input, embeddedCaptions: true, embeddedCaptionTrack: 0 }, async ({ url }) => {
      const page = await (await fetch(url)).text();
      expect(page).toContain('<option value="0" selected>eng (#0)</option>');
      expect(await Bun.file(input).bytes()).toEqual(original);
      await Bun.write(input, original.slice(0, 128));
      for (const route of ["", "subtitle/0.json", "subtitle/1.vtt", "preview.mp4"]) {
        expect((await fetch(new URL(route, url))).status).toBe(409);
      }
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!canEmbed)("MP4 review exposes embedded chapter titles only on request and escapes them", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-review-chapters-"));
  try {
    const input = join(dir, "chaptered.mp4"), plain = join(dir, "plain.mp4"), metadata = join(dir, "metadata.txt");
    await Bun.write(metadata, [
      ";FFMETADATA1", "[CHAPTER]", "TIMEBASE=1/1000", "START=0", "END=311", "title=導入",
      "[CHAPTER]", "TIMEBASE=1/1000", "START=311", "END=1000", 'title=飛鳥 <史料> & "確認"', "",
    ].join("\n"));
    function encode(...args: string[]) {
      const result = Bun.spawnSync([ffmpeg, "-nostdin", "-v", "error", ...args], { stderr: "pipe" });
      if (!result.success) throw new Error(result.stderr.toString());
    }
    encode("-f", "lavfi", "-i", "color=s=64x64:r=10:d=1", "-c:v", "mpeg4", plain);
    encode("-i", plain, "-f", "ffmetadata", "-i", metadata, "-map", "0:v", "-map_chapters", "1", "-c:v", "copy", input);
    const bytes = await Bun.file(input).bytes();
    await expect(withMp4Review({ input: plain, embeddedChapters: true }, async () => {})).rejects.toThrow("no embedded chapters");
    await withMp4Review({ input }, async ({ url }) => {
      expect(await (await fetch(url)).text()).not.toContain('<form id="chapter-jump">');
    });
    await withMp4Review({ input, embeddedChapters: true }, async ({ url }) => {
      const page = await (await fetch(url)).text();
      expect(page).toContain('<form id="chapter-jump">');
      expect(page).toContain('<option value="0">導入</option>');
      expect(page).toContain('<option value="311">飛鳥 &lt;史料&gt; &amp; "確認"</option>');
      expect(page).not.toContain("<史料>");
      const media = new URL("preview.mp4", url);
      expect(new Uint8Array(await (await fetch(media)).arrayBuffer())).toEqual(bytes);
      expect(await Bun.file(input).bytes()).toEqual(bytes);
      await Bun.write(input, bytes.slice(0, 100));
      expect((await fetch(url)).status).toBe(409);
      expect((await fetch(media)).status).toBe(409);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!Bun.spawnSync([ffprobe, "-version"]).success || !/\baac\b/u.test(encoders.stdout.toString()))(
  "MP4 review downloads the exact selected-track section WAV and refuses invalid or stale requests", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-review-audio-"));
    try {
      const input = join(dir, "読み上げ.mp4"), expected = join(dir, "expected.wav"), second = join(dir, "second.wav");
      const made = Bun.spawnSync([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "color=c=red:s=32x32:r=10:d=1.4",
        "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=1.4",
        "-f", "lavfi", "-i", "sine=frequency=660:sample_rate=48000:duration=1.4",
        "-map", "0:v", "-map", "1:a", "-map", "2:a", "-c:v", "mpeg4", "-c:a", "aac",
        "-metadata:s:a:0", "language=eng", "-metadata:s:a:1", "language=jpn",
        "-metadata:s:a:1", "handler_name=日本語 & 副音声", input]);
      if (!made.success) throw new Error(made.stderr.toString());
      const before = await Bun.file(input).bytes();
      const reference = Bun.spawnSync([process.execPath, cli, "extract-audio", input, "--at", "0.437", "--until", "0.450", "--out", expected]);
      if (!reference.success) throw new Error(reference.stderr.toString());
      const secondReference = Bun.spawnSync([process.execPath, cli, "extract-audio", input,
        "--language", "jpn", "--at", "0.437", "--until", "0.450", "--out", second]);
      if (!secondReference.success) throw new Error(secondReference.stderr.toString());
      await withMp4Review({ input }, async ({ url }) => {
        const page = await (await fetch(url)).text();
        expect(page).toContain('id="mp4-wav-track"');
        expect(page).toContain('<option value="1">Track 2 · jpn · 日本語 &amp; 副音声</option>');
        const section = new URL("section.wav?startMs=437&endMs=450", url);
        expect((await fetch(section, { method: "HEAD" })).status).toBe(404);
        for (const suffix of ["", "?startMs=0&endMs=120001", "?startMs=5&endMs=5", "?startMs=2&startMs=3&endMs=8",
          "?startMs=-1&endMs=7", "?startMs=43200000&endMs=43200001"]) {
          expect((await fetch(new URL("section.wav" + suffix, url))).status).toBe(400);
        }
        expect((await fetch(new URL("section.wav?startMs=1500&endMs=1600", url))).status).toBe(422);
        const result = await fetch(section);
        expect(result.status).toBe(200);
        expect(result.headers.get("Content-Type")).toBe("audio/wav");
        expect(result.headers.get("Content-Disposition")).toBe('attachment; filename="retake.wav"');
        expect(result.headers.get("Cache-Control")).toBe("no-store");
        expect(new Uint8Array(await result.arrayBuffer())).toEqual(await Bun.file(expected).bytes());
        const choose = (suffix: string) => fetch(section.href + "&audioTrack=" + suffix);
        const japanese = await choose("1");
        expect(japanese.status).toBe(200);
        expect(new Uint8Array(await japanese.arrayBuffer())).toEqual(await Bun.file(second).bytes());
        expect((await choose("2")).status).toBe(404);
        for (const invalid of ["", "01", "-1", "1024", "0&audioTrack=1"]) expect((await choose(invalid)).status).toBe(400);
        expect(await Bun.file(input).bytes()).toEqual(before);
        await Bun.write(input, before.slice(0, 20));
        expect((await fetch(section)).status).toBe(409);
      });
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 30_000,
);
