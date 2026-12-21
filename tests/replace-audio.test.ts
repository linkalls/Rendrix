import { expect, test } from "bun:test";
import { link, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { extractMp4Captions, extractMp4Chapters, replaceAudio } from "rendrix/render";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";

function command(args: string[]) {
  const p = Bun.spawnSync(args, { stderr: "pipe", stdout: "pipe", timeout: 15_000 });
  if (!p.success) throw new Error(`${args[0]}: ${p.stderr.toString()}`);
  return p.stdout;
}

function videoPackets(path: string) {
  return command([ffprobe, "-v", "error", "-select_streams", "v:0", "-show_packets", "-show_data_hash", "sha256",
    "-show_entries", "packet=pts,dts,duration,data_hash", "-of", "csv=p=0", path]).toString();
}

function subtitlePackets(path: string, track: number) {
  return command([ffprobe, "-v", "error", "-select_streams", `s:${track}`, "-show_packets", "-show_data_hash", "sha256",
    "-show_entries", "packet=pts,dts,duration,flags,data_hash", "-of", "csv=p=0", path]).toString();
}

function audioRate(path: string) {
  const pcm = command([ffmpeg, "-v", "error", "-ss", "0.3", "-i", path, "-map", "0:a:0", "-t", "1",
    "-ar", "24000", "-ac", "1", "-f", "s16le", "pipe:1"]);
  let peaks = 0, previous = 0;
  for (let i = 0; i < 24000; i++) {
    const v = pcm.readInt16LE(i * 2);
    if (v >= 0 && previous < 0) peaks++;
    previous = v;
  }
  return peaks;
}

function audioPeak(path: string, start: string) {
  const pcm = command([ffmpeg, "-v", "error", "-ss", start, "-i", path, "-map", "0:a:0",
    "-t", "0.1", "-f", "s16le", "pipe:1"]);
  expect(pcm.length).toBe(4800);
  let peak = 0;
  for (let i = 0; i < pcm.length; i += 2) peak = Math.max(peak, Math.abs(pcm.readInt16LE(i)));
  return peak;
}

const toolsAvailable = Bun.spawnSync([ffmpeg, "-version"]).success && Bun.spawnSync([ffprobe, "-version"]).success;
const encoderList = toolsAvailable ? command([ffmpeg, "-v", "error", "-encoders"]).toString() : "";
const hasEncoder = (name: string) => new RegExp(`\\b${name}\\b`, "u").test(encoderList);

test.skipIf(!toolsAvailable || !hasEncoder("libx264") || !hasEncoder("mov_text"))(
  "replace-audio keeps PCM16/24 WAV rates for whole tracks and preserves the AAC clock for phrase edits", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-narration-rates-"));
    try {
      const source = join(dir, "原本.mp4"), captions = join(dir, "字幕.srt"), meta = join(dir, "章.txt");
      await Bun.write(captions, "1\n00:00:00,135 --> 00:00:01,855\n読み上げの字幕\n");
      await Bun.write(meta, ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=2000\ntitle=復習\n");
      command([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=96x64:r=20:d=2",
        "-f", "lavfi", "-i", "sine=f=440:r=48000:d=2", "-i", captions, "-f", "ffmetadata", "-i", meta,
        "-map", "0:v", "-map", "1:a", "-map", "2:s", "-map_chapters", "3",
        "-c:v", "libx264", "-threads:v", "1", "-c:a", "aac", "-c:s", "mov_text", source]);
      const picture = videoPackets(source), text = subtitlePackets(source, 0);
      const chapterList = await extractMp4Chapters({ input: source });
      const fixture = (file: string, sampleRate: number, frequency: number, duration: number, encoding = "pcm_s16le") =>
        command([ffmpeg, "-v", "error", "-f", "lavfi", "-i",
          "sine=f=" + frequency + ":r=" + sampleRate + ":d=" + duration, "-c:a", encoding, file]);
      const edits: Array<{ atSeconds: number; audioWav: string; frequency: number }> = [];
      const verify = async (file: string, rate: number) => {
        expect(videoPackets(file)).toBe(picture);
        expect(subtitlePackets(file, 0)).toBe(text);
        expect(await extractMp4Chapters({ input: file })).toEqual(chapterList);
        const actual = JSON.parse(command([ffprobe, "-v", "error", "-select_streams", "a:0", "-show_entries",
          "stream=codec_name,sample_rate,channels,start_pts,duration_ts", "-of", "json", file]).toString()).streams;
        expect(actual).toEqual([{ codec_name: "aac", sample_rate: String(rate), channels: 1, start_pts: 0, duration_ts: 2 * rate }]);
      };
      let highRate = "";
      for (const [i, rate] of [16000, 22050, 32000, 96000].entries()) {
        const wav = join(dir, "通し" + rate + ".wav"), phrase = join(dir, "部分" + rate + ".wav");
        const output = join(dir, "全体" + rate + ".mp4");
        const frequency = 510 + i * 110;
        const encoding = rate === 22050 || rate === 96000 ? "pcm_s24le" : "pcm_s16le";
        fixture(wav, rate, frequency, 2, encoding);
        fixture(phrase, rate, frequency, 0.3, encoding);
        if (rate === 22050) {
          command([process.execPath, cli, "replace-audio", source, "--audio-wav", wav, "--out", output]);
        } else {
          expect(await replaceAudio({ videoSource: source, audioWav: wav, outputLocation: output }))
            .toMatchObject({ audioSampleRate: rate, audioChannels: 1, durationSeconds: 2 });
        }
        await verify(output, rate);
        expect(audioRate(output)).toBeWithin(frequency - 2, frequency + 3);
        if (rate === 96000) highRate = output;
        edits.push({ atSeconds: [0.16, 0.56, 0.96, 1.36][i]!, audioWav: phrase, frequency });
      }
      const edited = join(dir, "部分修正.mp4");
      const actual = await replaceAudio({ videoSource: source, outputLocation: edited,
        edits: edits.map(({ atSeconds, audioWav }) => ({ atSeconds, audioWav })) });
      await verify(edited, 48000);
      expect(actual.replacedRanges).toHaveLength(edits.length);
      for (const [i, edit] of edits.entries()) {
        const range = actual.replacedRanges![i]!;
        expect(range.startSeconds).toBe(edit.atSeconds);
        expect(range.endSeconds).toBeCloseTo(edit.atSeconds + 0.3, 5);
      }
      const pitchAt = (file: string, start: number) => {
        const pcm = command([ffmpeg, "-v", "error", "-ss", start.toFixed(3), "-i", file, "-map", "0:a:0",
          "-t", "0.1", "-ar", "24000", "-ac", "1", "-f", "s16le", "pipe:1"]);
        expect(pcm.length).toBe(4800);
        let count = 0;
        for (let i = 2; i < pcm.length; i += 2) if (pcm.readInt16LE(i - 2) < 0 && pcm.readInt16LE(i) >= 0) count++;
        return count * 10;
      };
      for (const edit of edits) expect(pitchAt(edited, edit.atSeconds + 0.08)).toBeWithin(edit.frequency - 12, edit.frequency + 13);
      expect(pitchAt(edited, 0.02)).toBeWithin(427, 453);
      expect(pitchAt(edited, 1.78)).toBeWithin(427, 453);

      const fixedHigh = join(dir, "高レート修正.mp4");
      const highInfo = await replaceAudio({ videoSource: highRate, audioWav: edits[0]!.audioWav, atSeconds: 0.8, outputLocation: fixedHigh });
      expect(highInfo).toMatchObject({ audioSampleRate: 96000, replacedRange: { startSeconds: 0.8, endSeconds: 1.1 } });
      await verify(fixedHigh, 96000);
      expect(pitchAt(fixedHigh, 0.88)).toBeWithin(498, 523);
      expect(pitchAt(fixedHigh, 1.36)).toBeWithin(828, 853);
      const rejected = join(dir, "非対応.wav"), previous = await Bun.file(edited).bytes();
      fixture(rejected, 88200, 610, 2);
      await expect(replaceAudio({ videoSource: source, outputLocation: edited,
        audioWav: rejected, force: true })).rejects.toThrow("PCM16 or PCM24 WAV");
      expect(await Bun.file(edited).bytes()).toEqual(previous);
      const float = join(dir, "浮動小数.wav");
      fixture(float, 48000, 610, 2, "pcm_f32le");
      await expect(replaceAudio({ videoSource: source, outputLocation: edited,
        audioWav: float, force: true })).rejects.toThrow("PCM16 or PCM24 WAV");
      expect(await Bun.file(edited).bytes()).toEqual(previous);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 45_000,
);

test.skipIf(!toolsAvailable || !hasEncoder("libx264") || !hasEncoder("mov_text"))(
  "replace-audio changes the soundtrack without changing two selectable subtitle tracks and chapters", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-captioned-voice-"));
    try {
      const input = join(dir, "復習前.mp4"), wav = join(dir, "録り直し.wav"), output = join(dir, "復習後.mp4");
      const meta = join(dir, "chapters.txt"), ja = join(dir, "ja.srt"), en = join(dir, "en.srt");
      await Bun.write(meta, ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1073\ntitle=質問\n" +
        "[CHAPTER]\nTIMEBASE=1/1000\nSTART=1073\nEND=2000\ntitle=解答\n");
      await Bun.write(ja, "1\n00:00:00,193 --> 00:00:00,907\n問題：推古朝\n答えを思い出す\n\n2\n00:00:01,170 --> 00:00:01,956\n解答\n");
      await Bun.write(en, "1\n00:00:00,361 --> 00:00:01,435\nThink of the answer\n");
      command([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=96x64:r=20:d=2",
        "-f", "lavfi", "-i", "sine=f=440:r=48000:d=2", "-i", ja, "-i", en, "-f", "ffmetadata", "-i", meta,
        "-map", "0:v", "-map", "1:a", "-map", "2:s", "-map", "3:s", "-map_chapters", "4",
        "-c:v", "libx264", "-threads:v", "1", "-c:a", "aac", "-c:s", "mov_text",
        "-metadata:s:s:0", "language=jpn", "-metadata:s:s:1", "language=eng", "-metadata:s:s:1", "handler_name=English",
        "-disposition:s:0", "0", "-disposition:s:1", "default+forced", input]);
      command([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=f=660:r=24000:d=2", "-c:a", "pcm_s16le", wav]);
      const originalInputs = await Promise.all([input, wav].map(p => Bun.file(p).bytes()));
      const readTracks = (path: string) => JSON.parse(command([ffprobe, "-v", "error", "-select_streams", "s",
        "-show_entries", "stream=time_base:stream_tags=language,handler_name:stream_disposition=default,forced",
        "-of", "json", path]).toString()).streams;
      const before = readTracks(input);
      expect(before.map((r: { disposition: unknown }) => r.disposition)).toEqual([{default:0,forced:0},{default:1,forced:1}]);
      command([process.execPath, cli, "replace-audio", input, "--audio-wav", wav, "--out", output]);
      expect(videoPackets(output)).toBe(videoPackets(input));
      expect(audioRate(input)).toBeWithin(438, 443);
      expect(audioRate(output)).toBeWithin(658, 663);
      expect(readTracks(output)).toEqual(before);
      expect(await extractMp4Chapters({ input: output })).toEqual([{ startMs: 0, title: "質問" }, { startMs: 1073, title: "解答" }]);
      for (const track of [0, 1]) {
        expect(subtitlePackets(output, track)).toBe(subtitlePackets(input, track));
        expect(await extractMp4Captions({ input: output, track })).toEqual(await extractMp4Captions({ input, track }));
      }
      const short = join(dir, "短い読み上げ.wav"), padded = join(dir, "余白つき.mp4");
      command([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=f=660:r=24000:d=1.5", "-c:a", "pcm_s16le", short]);
      await expect(replaceAudio({ videoSource: input, audioWav: short, outputLocation: padded })).rejects.toThrow("duration must match");
      const paddedInfo = JSON.parse(command([process.execPath, cli, "replace-audio", input, "--audio-wav", short,
        "--out", padded, "--pad-shorter"]).toString());
      expect(paddedInfo.durationSeconds).toBe(2);
      expect(audioRate(padded)).toBeWithin(658, 663);
      expect(audioPeak(padded, "1.30")).toBeGreaterThan(250);
      expect(audioPeak(padded, "1.80")).toBeLessThanOrEqual(1);
      expect(videoPackets(padded)).toBe(videoPackets(input));
      expect(readTracks(padded)).toEqual(before);
      for (const track of [0, 1]) expect(subtitlePackets(padded, track)).toBe(subtitlePackets(input, track));
      expect(await extractMp4Chapters({ input: padded })).toEqual(await extractMp4Chapters({ input }));
      const long = join(dir, "長い読み上げ.wav");
      command([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=f=660:r=24000:d=2.01", "-c:a", "pcm_s16le", long]);
      const paddedBytes = await Bun.file(padded).bytes();
      await expect(replaceAudio({ videoSource: input, audioWav: long, outputLocation: padded,
        padShorter: true, force: true })).rejects.toThrow("does not trim audio");
      expect(await Bun.file(padded).bytes()).toEqual(paddedBytes);
      expect(await Promise.all([input, wav].map(p => Bun.file(p).bytes()))).toEqual(originalInputs);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 30_000,
);

test.skipIf(!toolsAvailable || !hasEncoder("libx264"))(
  "replace-audio CLI preserves VFR H.264 packets, B-frame timing and Unicode chapters", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-audio-replace-"));
    try {
      const videoSource = join(dir, "source.mp4"), audioWav = join(dir, "voice.wav"), outputLocation = join(dir, "out.mp4");
      const meta = join(dir, "labels.txt");
      await Bun.write(meta, ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1000\ntitle=問い\n" +
        "[CHAPTER]\nTIMEBASE=1/1000\nSTART=1000\nEND=2000\ntitle=答え \\# 2\n");
      command([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=160x96:r=30:d=2",
        "-f", "lavfi", "-i", "sine=f=440:r=48000:d=2", "-f", "ffmetadata", "-i", meta, "-map", "0:v", "-map", "1:a",
        "-map_chapters", "2", "-vf", "select='not(eq(mod(n,7),3))'", "-fps_mode", "vfr", "-c:v", "libx264", "-threads:v", "2",
        "-c:a", "aac", videoSource]);
      command([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=f=660:r=24000:d=2", "-c:a", "pcm_s16le", audioWav]);
      const before = videoPackets(videoSource);
      const frames = before.trim().split("\n");
      expect(frames.length).toBe(51);
      const presentation = frames.map(row => Number(row.split(",")[0])).sort((a, b) => a - b);
      expect(new Set(presentation.slice(1).map((n, i) => n - presentation[i]!)).size).toBeGreaterThan(1);
      expect(frames.some(row => Number(row.split(",")[1]) < 0)).toBe(true);
      const options = [process.execPath, cli, "replace-audio", videoSource, "--audio-wav", audioWav, "--out", outputLocation];
      expect(JSON.parse(command(options).toString())).toEqual({
        outputLocation, videoPackets: 51, durationSeconds: 2, audioSampleRate: 24000, audioChannels: 1, chapterCount: 2,
      });
      expect(videoPackets(outputLocation)).toEqual(before);
      expect(audioRate(videoSource)).toBeWithin(438, 443);
      expect(audioRate(outputLocation)).toBeWithin(658, 663);
      const inspect = (path: string) => JSON.parse(command([ffprobe, "-v", "error", "-show_chapters", "-of", "json", path]).toString());
      // FFmpeg versions may store the same times with a different chapter time base.
      const clock = (path: string) => inspect(path).chapters.map((x: { start_time: string; end_time: string; tags: { title: string } }) =>
        [x.start_time, x.end_time, x.tags.title]);
      expect(clock(outputLocation)).toEqual(clock(videoSource));
      expect(inspect(outputLocation).chapters.map((x: { tags: { title: string } }) => x.tags.title)).toEqual(["問い", "答え # 2"]);
      const saved = await Bun.file(outputLocation).bytes();
      expect(Bun.spawnSync(options).stderr.toString()).toContain("Output already exists");
      const short = join(dir, "short.wav");
      command([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=f=660:r=24000:d=1", "-c:a", "pcm_s16le", short]);
      await expect(replaceAudio({ videoSource, audioWav: short, outputLocation, force: true })).rejects.toThrow("duration must match");
      expect(await Bun.file(outputLocation).bytes()).toEqual(saved);
      const alias = join(dir, "alias.mp4");
      await link(videoSource, alias);
      await expect(replaceAudio({ videoSource, audioWav, outputLocation: alias, force: true })).rejects.toThrow("differ from both");
      expect(videoPackets(alias)).toEqual(before);
      expect((await readdir(dir)).some(name => name.startsWith(".rendrix-replace-audio-"))).toBe(false);
      console.log("Soundtrack replacement: 51 VFR H.264 packets identical, 440→660 Hz, Unicode chapters preserved");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000,
);

for (const { codec, encoder, extra } of [
  { codec: "HEVC", encoder: "libx265", extra: ["-tag:v", "hvc1", "-x265-params", "pools=none:frame-threads=1:log-level=error"] },
  { codec: "AV1", encoder: "libaom-av1", extra: ["-cpu-used", "8"] },
]) {
  test.skipIf(!toolsAvailable || !hasEncoder(encoder))(`replaceAudio copies silent ${codec} video and adds stereo 44.1 kHz AAC`, async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-audio-replace-codec-"));
    try {
      const videoSource = join(dir, "silent.mp4"), audioWav = join(dir, "voice.wav"), outputLocation = join(dir, "out.mp4");
      command([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=96x64:r=10:d=1",
        "-an", "-c:v", encoder, "-threads:v", "2", ...extra, videoSource]);
      command([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=f=510:r=44100:d=1", "-ac", "2", "-c:a", "pcm_s16le", audioWav]);
      expect(await replaceAudio({ videoSource, audioWav, outputLocation })).toMatchObject({
        videoPackets: 10, audioChannels: 2, audioSampleRate: 44100, chapterCount: 0,
      });
      expect(videoPackets(outputLocation)).toEqual(videoPackets(videoSource));
      console.log("Soundtrack replacement: " + codec + " packet timing and bytes preserved");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);
}

test("replaceAudio rejects a pre-aborted request and ambiguous CLI flags before opening input", async () => {
  const root = tmpdir();
  const signal = AbortSignal.abort(new Error("cancelled before opening"));
  await expect(replaceAudio({ videoSource: join(root, "absent.mp4"), audioWav: join(root, "absent.wav"),
    outputLocation: join(root, "unused.mp4"), signal })).rejects.toThrow("cancelled before opening");
  const r = Bun.spawnSync([process.execPath, cli, "replace-audio", "input.mp4", "--audio-wav", "a.wav", "--out", "a.mp4", "--out", "b.mp4"]);
  expect(r.exitCode).toBe(1);
  expect(r.stderr.toString()).toContain("Pass --out only once");
});

test.skipIf(!toolsAvailable || !hasEncoder("libx264") || !hasEncoder("libmp3lame") || !hasEncoder("mov_text"))(
  "replace-audio accepts gapless CBR/VBR MP3, keeps the zero audio clock and preserves video, captions and chapters", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-mp3-replace-"));
    try {
      const video = join(dir, "元.mp4"), captions = join(dir, "ja.srt"), meta = join(dir, "chapters.txt");
      await Bun.write(captions, "1\n00:00:00,193 --> 00:00:00,907\n問題：推古朝\n");
      await Bun.write(meta, ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=812\ntitle=問い\n" +
        "[CHAPTER]\nTIMEBASE=1/1000\nSTART=812\nEND=2000\ntitle=答え\n");
      command([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=96x64:r=20:d=2",
        "-i", captions, "-f", "ffmetadata", "-i", meta, "-map", "0:v", "-map", "1:s", "-map_chapters", "2",
        "-c:v", "libx264", "-threads:v", "1", "-c:s", "mov_text", "-metadata:s:s:0", "language=jpn", video]);
      const packets = videoPackets(video), subtitle = subtitlePackets(video, 0);
      for (const [name, duration, rate] of [
        ["同じ長さCBR", 2, 22050],
        ["短いVBR", 1.5, 24000],
      ] as const) {
        const out = join(dir, name + ".mp4");
        // This 2-second CBR file has known-good gapless metadata. Generating
        // it at test time is not portable: some newer encoders leave 529 extra
        // decoded samples at MPEG-2 rates even with a Xing header.
        const mp3 = duration === 2 ? fileURLToPath(new URL("./fixtures/gapless-tone-22050.mp3", import.meta.url))
          : join(dir, name + ".mp3");
        if (duration < 2) {
          command([ffmpeg, "-v", "error", "-f", "lavfi", "-i",
            `aevalsrc='0.25*sin(2*PI*620*t)*between(t,0.05,1.48)':s=${rate}:d=${duration}`,
            "-c:a", "libmp3lame", "-q:a", "4", "-write_xing", "1", mp3]);
        }
        const demux = JSON.parse(command([ffprobe, "-v", "error", "-show_entries", "stream=start_time", "-of", "json", mp3]).toString()).streams[0];
        expect(+demux.start_time).toBeGreaterThan(0.01);
        if (duration < 2) await expect(replaceAudio({ videoSource: video, audioMp3: mp3, outputLocation: out }))
          .rejects.toThrow("Replacement MP3 duration must match");
        const argv = [process.execPath, cli, "replace-audio", video, "--audio-mp3", mp3, "--out", out];
        if (duration < 2) argv.push("--pad-shorter");
        const result = JSON.parse(command(argv).toString());
        expect(result.audioSampleRate).toBe(rate);
        expect(result.durationSeconds).toBe(2);
        const stream = JSON.parse(command([ffprobe, "-v", "error", "-select_streams", "a:0",
          "-show_entries", "stream=codec_name,start_time,sample_rate,channels,duration", "-of", "json", out]).toString()).streams[0];
        expect(stream).toMatchObject({ codec_name: "aac", start_time: "0.000000", sample_rate: String(rate), channels: 1 });
        expect(+stream.duration).toBeCloseTo(2, 3);
        const pcm = (path: string) => command([ffmpeg, "-v", "error", "-i", path, "-map", "0:a:0", "-f", "s16le", "pipe:1"]);
        const firstAudible = (samples: Buffer) => {
          for (let i = 0; i < samples.length; i += 2) if (Math.abs(samples.readInt16LE(i)) > 1000) return i / 2;
          throw new Error("Missing test tone");
        };
        const inputPcm = pcm(mp3);
        if (duration === 2) expect(inputPcm.length).toBe(rate * 2 * 2);
        else expect(inputPcm.length / (rate * 2)).toBeWithin(1.45, 1.55);
        expect(Math.abs(firstAudible(pcm(out)) - firstAudible(inputPcm))).toBeLessThan(Math.ceil(.004 * rate));
        if (duration < 2) expect(audioPeak(out, "1.80")).toBeLessThanOrEqual(1);
        expect(videoPackets(out)).toBe(packets);
        expect(subtitlePackets(out, 0)).toBe(subtitle);
        expect(await extractMp4Chapters({ input: out })).toEqual(await extractMp4Chapters({ input: video }));
      }
      const long = join(dir, "長い.mp3"), existing = join(dir, "短いVBR.mp4");
      command([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=f=620:r=24000:d=2.02",
        "-c:a", "libmp3lame", long]);
      const before = await Bun.file(existing).bytes();
      await expect(replaceAudio({ videoSource: video, audioMp3: long, outputLocation: existing, padShorter: true, force: true }))
        .rejects.toThrow("--pad-shorter does not trim audio");
      expect(await Bun.file(existing).bytes()).toEqual(before);
      await expect(replaceAudio({ videoSource: video, audioMp3: long, audioWav: long as never, outputLocation: existing } as Parameters<typeof replaceAudio>[0]))
        .rejects.toThrow("exactly one of audioWav or audioMp3");
      expect((await readdir(dir)).every(name => !name.startsWith(".rendrix-replace-audio-"))).toBe(true);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 40_000,
);

test.skipIf(!toolsAvailable || !hasEncoder("libx264") || !hasEncoder("aac") || !hasEncoder("mov_text"))(
  "replace-audio takes whole M4A narration without moving video, subtitles or chapters", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-m4a-replace-"));
    try {
      const source = join(dir, "原本.mp4"), srt = join(dir, "字幕.srt"), meta = join(dir, "chapters.txt");
      await Bun.write(srt, "1\n00:00:00,193 --> 00:00:01,607\n文化史の復習\n");
      await Bun.write(meta, ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=812\ntitle=問題\n" +
        "[CHAPTER]\nTIMEBASE=1/1000\nSTART=812\nEND=2000\ntitle=答え\n");
      command([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=96x64:r=20:d=2",
        "-i", srt, "-f", "ffmetadata", "-i", meta, "-map", "0:v", "-map", "1:s", "-map_chapters", "2",
        "-c:v", "libx264", "-threads:v", "1", "-c:s", "mov_text", "-metadata:s:s:0", "language=jpn", source]);
      const picture = videoPackets(source), caption = subtitlePackets(source, 0);
      const chapters = await extractMp4Chapters({ input: source });
      const original = await Bun.file(source).bytes();
      const audio = join(dir, "読み上げ.m4a"), out = join(dir, "短い.mp4"), exact = join(dir, "同じ長さ.mp4");
      const makeM4a = (path: string, duration: number, rate: number, channels: number, codec = "aac") =>
        command([ffmpeg, "-v", "error", "-f", "lavfi", "-i", `sine=f=620:r=${rate}:d=${duration}`,
          "-c:a", codec, "-ac", String(channels), path]);
      const samples = (path: string) => JSON.parse(command([ffprobe, "-v", "error", "-select_streams", "a:0",
        "-show_entries", "stream=codec_name,profile,start_time,duration_ts,sample_rate,channels", "-of", "json", path]).toString()).streams[0];
      makeM4a(audio, 1.5, 24000, 1);
      expect(samples(audio)).toMatchObject({ codec_name: "aac", profile: "LC", start_time: "0.000000", duration_ts: 36000 });
      await expect(replaceAudio({ videoSource: source, audioM4a: audio, outputLocation: out })).rejects.toThrow("duration must match");
      const cliArgs = [process.execPath, cli, "replace-audio", source, "--audio-m4a", audio, "--pad-shorter", "--out", out];
      expect(JSON.parse(command(cliArgs).toString())).toMatchObject({ durationSeconds: 2, audioSampleRate: 24000, audioChannels: 1, chapterCount: 2 });
      expect(samples(out)).toMatchObject({ codec_name: "aac", profile: "LC", start_time: "0.000000", duration_ts: 48000, channels: 1 });
      expect(audioRate(out)).toBeWithin(610, 630);
      expect(audioPeak(out, "1.80")).toBeLessThanOrEqual(1);

      const same = join(dir, "全長.m4a");
      makeM4a(same, 2, 44100, 2);
      expect(samples(same).duration_ts).toBe(88200);
      await replaceAudio({ videoSource: source, audioM4a: same, outputLocation: exact });
      expect(samples(exact)).toMatchObject({ codec_name: "aac", profile: "LC", start_time: "0.000000", duration_ts: 88200, channels: 2 });
      for (const path of [out, exact]) {
        expect(videoPackets(path)).toBe(picture);
        expect(subtitlePackets(path, 0)).toBe(caption);
        expect(await extractMp4Chapters({ input: path })).toEqual(chapters);
      }

      const long = join(dir, "長い.m4a"), unsupported = join(dir, "非対応.m4a"), gap = join(dir, "途切れ.m4a");
      makeM4a(long, 2.1, 24000, 1);
      makeM4a(unsupported, 2, 24000, 1, "alac");
      command([ffmpeg, "-v", "error", "-i", same, "-map", "0:a:0", "-c", "copy",
        "-bsf:a", "setts=ts=TS+480*eq(N\\,20)", gap]);
      const published = await Bun.file(out).bytes();
      const check = (audioM4a: string) => replaceAudio({ videoSource: source, audioM4a, outputLocation: out, padShorter: true, force: true });
      await expect(check(long)).rejects.toThrow("--pad-shorter does not trim audio");
      await expect(check(unsupported)).rejects.toThrow("zero-start mono/stereo AAC-LC");
      await expect(check(gap)).rejects.toThrow("continuous decoded AAC-LC clock");
      expect(Bun.spawnSync([...cliArgs, "--audio-wav", audio]).success).toBe(false);
      expect(await Bun.file(out).bytes()).toEqual(published);
      expect(await Bun.file(source).bytes()).toEqual(original);
      expect((await readdir(dir)).every(name => !name.startsWith(".rendrix-replace-audio-"))).toBe(true);
      console.log("M4A narration: verified mono silence tail, stereo full length, Japanese subtitle packets and chapters, and rejected broken AAC clock");
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 40_000,
);

test.skipIf(!toolsAvailable || !hasEncoder("libx264") || !hasEncoder("libmp3lame") || !hasEncoder("aac") || !hasEncoder("mov_text"))(
  "replace-audio --at, --chapter and --edits splice WAV, MP3 or M4A without moving adjacent audio, video, subtitles or chapters", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-partial-voice-"));
    try {
      const video = join(dir, "音読.mp4"), wav = join(dir, "一節.wav"), mp3 = join(dir, "一節.mp3"), m4a = join(dir, "一節.m4a");
      const srt = join(dir, "日本語.srt"), meta = join(dir, "chapters.txt");
      await Bun.write(srt, "1\n00:00:00,813 --> 00:00:01,313\n推古朝\n");
      await Bun.write(meta, ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=813\ntitle=問題\n" +
        "[CHAPTER]\nTIMEBASE=1/1000\nSTART=813\nEND=3000\ntitle=直し\n");
      command([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=96x64:r=20:d=3",
        "-f", "lavfi", "-i", "aevalsrc=0.2*sin(2*PI*440*t)*lt(t\\,1.5)+0.2*sin(2*PI*330*t)*gte(t\\,1.5)|0.2*sin(2*PI*510*t)*lt(t\\,1.5)+0.2*sin(2*PI*380*t)*gte(t\\,1.5):s=48000:d=3",
        "-i", srt, "-f", "ffmetadata", "-i", meta, "-map", "0:v", "-map", "1:a", "-map", "2:s", "-map_chapters", "3",
        "-c:v", "libx264", "-threads:v", "1", "-c:a", "aac", "-c:s", "mov_text", "-metadata:s:s:0", "language=jpn", video]);
      command([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=f=660:r=24000:d=0.5", "-c:a", "pcm_s16le", wav]);
      command([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=f=660:r=44100:d=0.5", "-c:a", "libmp3lame", "-q:a", "3", mp3]);
      command([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=f=660:r=44100:d=0.5", "-c:a", "aac", m4a]);
      const pcm = (path: string) => command([ffmpeg, "-v", "error", "-i", path, "-map", "0:a", "-f", "s16le", "pipe:1"]);
      const original = await Bun.file(video).bytes();
      const originalPcm = pcm(video);
      const energy = (p: Buffer, channel: number, hz: number, start: number, length: number) => {
        let real = 0, imaginary = 0;
        for (let i = start; i < start + length; i++) {
          const x = p.readInt16LE(4 * i + 2 * channel), phase = 2 * Math.PI * hz * i / 48000;
          real += x * Math.cos(phase);
          imaginary += x * Math.sin(phase);
        }
        return Math.hypot(real, imaginary) / length;
      };
      for (const [path, flag] of [[wav, "--audio-wav"], [mp3, "--audio-mp3"], [m4a, "--audio-m4a"]] as const) {
        const out = join(dir, flag + ".mp4");
        const info = JSON.parse(command([process.execPath, cli, "replace-audio", video, flag, path,
          "--at", ".813", "--out", out]).toString());
        expect(info).toMatchObject({ durationSeconds: 3, audioChannels: 2, audioSampleRate: 48000, chapterCount: 2 });
        expect(info.replacedRange.startSeconds).toBe(.813);
        expect(info.replacedRange.endSeconds).toBeWithin(1.3129, 1.314);
        if (flag === "--audio-m4a") expect(info.replacedRange.endSeconds).toBe(1.313);
        const decoded = pcm(out);
        expect(decoded.length).toBe(originalPcm.length);
        for (const [i, before, after] of [[0,440,330], [1,510,380]] as const) {
          expect(energy(decoded, i, 660, 48000, 4800)).toBeGreaterThan(650);
          expect(energy(decoded, i, before, 48000, 4800)).toBeLessThan(70);
          expect(energy(decoded, i, before, 24000, 4800)).toBeGreaterThan(2400);
          expect(energy(decoded, i, before, 68300, 2200)).toBeGreaterThan(2400);
          expect(energy(decoded, i, after, 75200, 2400)).toBeGreaterThan(2400);
          // A splice that removes/inserts time would shift the 1.5-second tone transition.
          expect(energy(decoded, i, after, 65000, 5000)).toBeLessThan(100);
        }
        expect(videoPackets(out)).toBe(videoPackets(video));
        expect(subtitlePackets(out, 0)).toBe(subtitlePackets(video, 0));
        expect(await extractMp4Chapters({input: out})).toEqual(await extractMp4Chapters({input: video}));
        const saved = await Bun.file(out).bytes();
        await expect(replaceAudio({videoSource:video,audioWav:wav,atSeconds:2.6,outputLocation:out,force:true}))
          .rejects.toThrow("does not fit");
        expect(await Bun.file(out).bytes()).toEqual(saved);
      }
      for (const [at, end] of [[0,.5],[2.5,3]] as const) {
        const out = join(dir, "edge-" + at + ".mp4");
        const info = await replaceAudio({videoSource:video,audioWav:wav,atSeconds:at,outputLocation:out});
        expect(info.replacedRange).toEqual({startSeconds:at,endSeconds:end});
        expect(videoPackets(out)).toBe(videoPackets(video));
      }
      const notOutput = join(dir, "none.mp4");
      await expect(replaceAudio({videoSource:video,audioWav:wav,atSeconds:1,outputLocation:notOutput,padShorter:true}))
        .rejects.toThrow("cannot be combined");
      await expect(replaceAudio({videoSource:video,audioWav:wav,atSeconds:3,outputLocation:notOutput}))
        .rejects.toThrow("before the end");
      const batchOut = join(dir, "batch.mp4"), manifest = join(dir, "edits.json"), second = join(dir, "二節.mp3");
      command([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=f=790:r=44100:d=0.5", "-c:a", "libmp3lame", "-q:a", "3", second]);
      // Deliberately reverse the times and use paths relative to the manifest, not the process cwd.
      await Bun.write(manifest, JSON.stringify([{ atSeconds: 1.913, audioMp3: "二節.mp3" }, { atSeconds: .513, audioWav: "一節.wav" }]));
      const batchArgs = [process.execPath, cli, "replace-audio", video, "--edits", manifest, "--out", batchOut];
      const info = JSON.parse(command(batchArgs).toString());
      expect(info.replacedRanges[0]).toEqual({ startSeconds: .513, endSeconds: 1.013 });
      expect(info.replacedRanges[1].startSeconds).toBe(1.913);
      expect(info.replacedRanges[1].endSeconds).toBeWithin(2.4129, 2.414);
      const batchPcm = pcm(batchOut);
      expect(batchPcm.length).toBe(originalPcm.length);
      for (const [i, low, high] of [[0,440,330], [1,510,380]] as const) {
        for (const [tone, start] of [[low, 12000], [660, 33000], [low, 60000],
          [high, 79000], [790, 96000], [high, 125000]] as const) {
          expect(energy(batchPcm, i, tone, start, 2400)).toBeGreaterThan(650);
        }
        expect(energy(batchPcm, i, high, 96000, 2400)).toBeLessThan(75);
      }
      expect(videoPackets(batchOut)).toBe(videoPackets(video));
      expect(subtitlePackets(batchOut, 0)).toBe(subtitlePackets(video, 0));
      expect(await extractMp4Chapters({ input: batchOut })).toEqual(await extractMp4Chapters({ input: video }));

      const mixed = join(dir, "録音を含む.mp4");
      await Bun.write(manifest, JSON.stringify([{ atSeconds: 1.913, audioMp3: "二節.mp3" }, { atSeconds: .513, audioM4a: "一節.m4a" }]));
      const mixedResult = JSON.parse(command([process.execPath, cli, "replace-audio", video, "--edits", manifest, "--out", mixed]).toString());
      expect(mixedResult.replacedRanges).toEqual(info.replacedRanges);
      expect(videoPackets(mixed)).toBe(videoPackets(video));
      expect(subtitlePackets(mixed, 0)).toBe(subtitlePackets(video, 0));
      const mixedPcm = pcm(mixed);
      expect(mixedPcm.length).toBe(originalPcm.length);
      expect(energy(mixedPcm, 0, 660, 33000, 2400)).toBeGreaterThan(650);
      expect(energy(mixedPcm, 0, 790, 96000, 2400)).toBeGreaterThan(650);
      console.log("M4A phrase: 0.500 s after trimming AAC padding and resampling 44.1 to 48 kHz, including in a mixed edits manifest");

      const adjacent = join(dir, "adjacent.mp4");
      const adjacentResult = await replaceAudio({ videoSource: video, outputLocation: adjacent,
        edits: [{ atSeconds: .5, audioWav: wav }, { atSeconds: 0, audioWav: wav }] });
      expect(adjacentResult.replacedRanges).toEqual([{ startSeconds: 0, endSeconds: .5 }, { startSeconds: .5, endSeconds: 1 }]);
      expect(videoPackets(adjacent)).toBe(videoPackets(video));

      // A short take in a fixed cue slot must remove all of the old
      // sentence, including the tail after the new take ends.
      const slot = join(dir, "区間差し替え.mp4");
      const slotArgs = [process.execPath, cli, "replace-audio", video,
        "--at", ".413", "--until", "1.403", "--audio-m4a", m4a, "--out", slot];
      const slotInfo = JSON.parse(command(slotArgs).toString());
      expect(slotInfo.replacedRange).toEqual({ startSeconds: .413, endSeconds: 1.403 });
      const slotPcm = pcm(slot);
      expect(slotPcm.length).toBe(originalPcm.length);
      const quiet = (p: Buffer, start: number, stop: number) => {
        let peak = 0;
        for (let i = Math.round(start * 48000) * 4; i < Math.round(stop * 48000) * 4; i += 2) {
          peak = Math.max(peak, Math.abs(p.readInt16LE(i)));
        }
        return peak;
      };
      expect(quiet(originalPcm, 1.05, 1.3)).toBeGreaterThan(2000);
      expect(quiet(slotPcm, 1.05, 1.3)).toBeLessThan(15);
      expect(energy(slotPcm, 0, 660, 30000, 2400)).toBeGreaterThan(650);
      expect(energy(slotPcm, 0, 440, 5000, 2400)).toBeGreaterThan(2400);
      expect(energy(slotPcm, 0, 440, 68800, 1900)).toBeGreaterThan(2400);
      expect(energy(slotPcm, 0, 330, 78000, 2400)).toBeGreaterThan(2400);
      expect(videoPackets(slot)).toBe(videoPackets(video));
      expect(subtitlePackets(slot, 0)).toBe(subtitlePackets(video, 0));
      expect(await extractMp4Chapters({ input: slot })).toEqual(await extractMp4Chapters({ input: video }));
      expect(await Bun.file(video).bytes()).toEqual(original);
      for (const [chapter, startSeconds, endSeconds] of [[1, 0, .813], [2, .813, 3]] as const) {
        const out = join(dir, "chapter-" + chapter + ".mp4");
        const info = JSON.parse(command([process.execPath, cli, "replace-audio", video,
          "--chapter", String(chapter), "--audio-wav", wav, "--out", out]).toString());
        expect(info.replacedRange).toEqual({ startSeconds, endSeconds });
        const decoded = pcm(out);
        const start = Math.round(startSeconds * 48000);
        expect(decoded.length).toBe(originalPcm.length);
        expect(energy(decoded, 0, 660, start + 3000, 2400)).toBeGreaterThan(650);
        expect(quiet(decoded, startSeconds + .60, startSeconds + .70)).toBeLessThan(15);
        if (chapter === 1) expect(energy(decoded, 0, 440, 48000, 2400)).toBeGreaterThan(2400);
        else expect(energy(decoded, 0, 440, 5000, 2400)).toBeGreaterThan(2400);
        expect(videoPackets(out)).toBe(videoPackets(video));
        expect(subtitlePackets(out, 0)).toBe(subtitlePackets(video, 0));
        expect(await extractMp4Chapters({ input: out })).toEqual(await extractMp4Chapters({ input: video }));
      }
      const chapterBatchOut = join(dir, "二章一括.mp4");
      const chapterBatchArgs = [process.execPath, cli, "replace-audio", video,
        "--edits", manifest, "--out", chapterBatchOut];
      await Bun.write(manifest, JSON.stringify([{ chapter: 2, audioMp3: "二節.mp3" }, { chapter: 1, audioWav: "一節.wav" }]));
      const chapterBatch = JSON.parse(command(chapterBatchArgs).toString());
      expect(chapterBatch.replacedRanges).toEqual([{ startSeconds: 0, endSeconds: .813 }, { startSeconds: .813, endSeconds: 3 }]);
      const chapterBatchPcm = pcm(chapterBatchOut);
      expect(chapterBatchPcm.length).toBe(originalPcm.length);
      expect(energy(chapterBatchPcm, 0, 660, 4800, 2400)).toBeGreaterThan(650);
      expect(energy(chapterBatchPcm, 0, 790, 43800, 2400)).toBeGreaterThan(650);
      expect(quiet(chapterBatchPcm, 1.45, 1.55)).toBeLessThan(15);
      expect(videoPackets(chapterBatchOut)).toBe(videoPackets(video));
      expect(subtitlePackets(chapterBatchOut, 0)).toBe(subtitlePackets(video, 0));
      expect(await extractMp4Chapters({ input: chapterBatchOut })).toEqual(await extractMp4Chapters({ input: video }));

      const chapterBatchSnapshot = await Bun.file(chapterBatchOut).bytes();
      for (const [entries, message] of [
        [[{ chapter: 0, audioWav: "一節.wav" }], "from 1 to 64"],
        [[{ chapter: 3, audioWav: "一節.wav" }], "has no chapter 3"],
        [[{ chapter: 1, atSeconds: 0, audioWav: "一節.wav" }], "cannot be combined"],
        [[{ chapter: 1, audioWav: "一節.wav" }, { atSeconds: .4, audioWav: "一節.wav" }], "overlap"],
      ] as const) {
        await Bun.write(manifest, JSON.stringify(entries));
        const run = Bun.spawnSync([...chapterBatchArgs, "--force"], { stderr: "pipe" });
        expect(run.exitCode).toBe(1);
        expect(run.stderr.toString()).toContain(message);
        expect(await Bun.file(chapterBatchOut).bytes()).toEqual(chapterBatchSnapshot);
      }

      const savedSlot = await Bun.file(slot).bytes();
      const chapterArgs = [process.execPath, cli, "replace-audio", video, "--audio-wav", wav, "--out", slot, "--force"];
      for (const [extra, message] of [
        [["--chapter", "3"], "has no chapter 3"],
        [["--chapter", "0"], "from 1 to 64"],
        [["--chapter", "1", "--at", "0"], "cannot be combined"],
        [["--chapter", "1", "--pad-shorter"], "cannot be combined"],
      ] as const) {
        const error = Bun.spawnSync([...chapterArgs, ...extra], { stderr: "pipe" });
        expect(error.exitCode).toBe(1);
        expect(error.stderr.toString()).toContain(message);
      }
      expect(await Bun.file(slot).bytes()).toEqual(savedSlot);
      expect(await Bun.file(video).bytes()).toEqual(original);
      const validOutput = { videoSource: video, outputLocation: slot, force: true, audioWav: wav };
      await expect(replaceAudio({ ...validOutput, endSeconds: 1 })).rejects.toThrow("requires atSeconds");
      await expect(replaceAudio({ ...validOutput, atSeconds: 1, endSeconds: 1 })).rejects.toThrow("greater than atSeconds");
      await expect(replaceAudio({ ...validOutput, atSeconds: 1, endSeconds: 1 + .1 / 48000 })).rejects.toThrow("source sample rate");
      await expect(replaceAudio({ ...validOutput, atSeconds: 2.5, endSeconds: 3.1 })).rejects.toThrow("inside the audio track");
      await expect(replaceAudio({ ...validOutput, atSeconds: 1, endSeconds: 1.49 })).rejects.toThrow("does not fit");
      await expect(replaceAudio({ videoSource: video, outputLocation: slot, force: true, edits: [
        { atSeconds: 0, endSeconds: 1.1, audioWav: wav }, { atSeconds: 1, audioWav: wav },
      ] })).rejects.toThrow("overlap");
      expect(await Bun.file(slot).bytes()).toEqual(savedSlot);
      const boundedBatch = join(dir, "bounded-batch.mp4");
      await Bun.write(manifest, JSON.stringify([
        { atSeconds: 1.403, audioMp3: "二節.mp3" },
        { atSeconds: .413, endSeconds: 1.403, audioM4a: "一節.m4a" },
      ]));
      const bounded = JSON.parse(command([process.execPath, cli, "replace-audio", video,
        "--edits", manifest, "--out", boundedBatch]).toString());
      expect(bounded.replacedRanges[0]).toEqual({ startSeconds: .413, endSeconds: 1.403 });
      expect(bounded.replacedRanges[1].startSeconds).toBe(1.403);
      const boundedPcm = pcm(boundedBatch);
      expect(boundedPcm.length).toBe(originalPcm.length);
      expect(quiet(boundedPcm, 1.05, 1.3)).toBeLessThan(15);
      expect(energy(boundedPcm, 0, 790, 76000, 2400)).toBeGreaterThan(650);
      expect(videoPackets(boundedBatch)).toBe(videoPackets(video));
      expect(subtitlePackets(boundedBatch, 0)).toBe(subtitlePackets(video, 0));
      console.log("Bounded phrase replacement: padded 0.500 s recording through 1.403 s, with identical picture/subtitle packets and unchanged neighboring clocks");

      const savedBatch = await Bun.file(batchOut).bytes();
      const runBatch = (edits: NonNullable<Parameters<typeof replaceAudio>[0]["edits"]>, signal?: AbortSignal) =>
        replaceAudio({ videoSource: video, outputLocation: batchOut, force: true, edits, signal });
      await expect(runBatch([{ atSeconds: 0, audioWav: wav }, { atSeconds: .5 - 1 / 48000, audioMp3: second }])).rejects.toThrow("overlap");
      await expect(runBatch([{ atSeconds: 0, audioWav: wav }, { atSeconds: 2.6, audioMp3: second }])).rejects.toThrow("does not fit");
      await expect(runBatch([{ atSeconds: 0, audioWav: wav }], AbortSignal.abort(new Error("batch cancelled")))).rejects.toThrow("batch cancelled");
      expect(await Bun.file(batchOut).bytes()).toEqual(savedBatch);
      for (const flag of ["--at", "--until"]) {
        expect(Bun.spawnSync([...batchArgs, flag, "1"]).stderr.toString()).toContain("--edits cannot be combined");
      }
      await Bun.write(manifest, JSON.stringify([{ atSeconds: 0, audioWav: "https://invalid.example/not-local.wav" }]));
      expect(Bun.spawnSync([...batchArgs, "--force"]).stderr.toString()).toContain("local file paths");
      await Bun.write(manifest, JSON.stringify(Array.from({ length: 17 }, () => ({ atSeconds: 0, audioWav: "一節.wav" }))));
      expect(Bun.spawnSync([...batchArgs, "--force"]).stderr.toString()).toContain("1 to 16");
      expect(await Bun.file(batchOut).bytes()).toEqual(savedBatch);
      expect((await readdir(dir)).every(name => !name.startsWith(".rendrix-replace-audio-"))).toBe(true);
      console.log("Batch audio edits: two different decoded tones in order, source clock and MP4 packets preserved");
      const gap = join(dir, "gap.mp4");
      // Disturb a packet after encoding so filter/encoder timestamp
      // normalization can't silently create a continuous negative fixture.
      command([ffmpeg, "-v", "error", "-i", video, "-map", "0:v:0", "-map", "0:a:0", "-c", "copy",
        "-bsf:a", "setts=ts=TS+480*eq(N\\,35)", gap]);
      const framePts = command([ffprobe, "-v", "error", "-select_streams", "a:0", "-show_frames",
        "-show_entries", "frame=pts", "-of", "compact", gap]).toString();
      const pts = [...framePts.matchAll(/(?:^|\|)pts=(\d+)/gmu)].map(m => Number(m[1]));
      expect(pts.some((start, i) => i > 0 && start - pts[i - 1]! > 1024)).toBe(true);
      await expect(replaceAudio({videoSource:gap,audioWav:wav,atSeconds:1,outputLocation:notOutput}))
        .rejects.toThrow("continuous decoded AAC-LC clock");
      expect(await Bun.file(notOutput).exists()).toBe(false);
      expect(await Bun.file(video).bytes()).toEqual(original);
    } finally {
      // FFmpeg or a filesystem scanner can release a temporary fixture handle
      // shortly after the process exits on Windows.
      await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
    }
  }, 60_000,
);

test.skipIf(!toolsAvailable || !hasEncoder("libx264") || !hasEncoder("mov_text"))(
  "replace-audio patches explicit Japanese track and preserves the original English packets, video, subtitle and chapters", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-multiaudio-retake-"));
    try {
      const input = join(dir, "日英.mp4"), output = join(dir, "修正.mp4"), first = join(dir, "英修正.mp4"), take = join(dir, "修正.wav");
      const captions = join(dir, "字幕.srt"), chapters = join(dir, "chapters.txt");
      await Bun.write(captions, "1\n00:00:00,220 --> 00:00:01,800\n日本語\n");
      await Bun.write(chapters, ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=2000\ntitle=説明\n");
      command([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=96x64:r=20:d=2",
        "-f", "lavfi", "-i", "sine=f=440:r=48000:d=2", "-f", "lavfi", "-i", "sine=f=660:r=44100:d=2",
        "-i", captions, "-f", "ffmetadata", "-i", chapters, "-map", "0:v", "-map", "1:a", "-map", "2:a", "-map", "3:s",
        "-map_chapters", "4", "-c:v", "libx264", "-threads:v", "1", "-c:a", "aac", "-c:s", "mov_text",
        "-metadata:s:a:0", "language=eng", "-metadata:s:a:1", "language=jpn",
        "-disposition:a:0", "0", "-disposition:a:1", "default", input]);
      command([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=f=880:r=44100:d=0.2", "-c:a", "pcm_s24le", take]);
      const before = await Bun.file(input).bytes();
      const options = { videoSource: input, audioWav: take, outputLocation: output, atSeconds: .5, endSeconds: 1 };
      await expect(replaceAudio(options)).rejects.toThrow("requires an explicit --audio-stream-index");
      await expect(replaceAudio({ ...options, audioStreamIndex: 2 })).rejects.toThrow("No audio stream at index 2");
      await expect(replaceAudio({ ...options, audioLanguage: "ja" })).rejects.toThrow("three-letter");
      await expect(replaceAudio({ ...options, audioLanguage: "fra" })).rejects.toThrow("No audio stream tagged");
      await expect(replaceAudio({ ...options, audioLanguage: "jpn", audioStreamIndex: 1 })).rejects.toThrow("not both");
      const duplicate = join(dir, "duplicate.mp4");
      command([ffmpeg, "-v", "error", "-i", input, "-map", "0:v", "-map", "0:a", "-c", "copy",
        "-metadata:s:a:0", "language=jpn", duplicate]);
      await expect(replaceAudio({ ...options, videoSource: duplicate, audioLanguage: "jpn" })).rejects.toThrow("Multiple audio streams tagged");
      const args = [process.execPath, cli, "replace-audio", input, "--audio-wav", take, "--at", "0.5", "--until", "1", "--out", output];
      for (const [flags, error] of [
        [["--language", "jpn", "--audio-stream-index", "1"], "cannot be combined"],
        [["--language", "eng", "--language", "jpn"], "Pass --language only once"],
      ] as const) {
        const bad = Bun.spawnSync([...args, ...flags]);
        expect(bad.exitCode).not.toBe(0);
        expect(bad.stderr.toString()).toContain(error);
      }
      expect(await Bun.file(output).exists()).toBe(false);
      const result = JSON.parse(command([...args, "--language", "JPN"]).toString());
      expect(result.audioSampleRate).toBe(44100);
      expect(result.audioStreamIndex).toBe(1);
      expect(result.replacedRange).toEqual({startSeconds: .5, endSeconds: 1});
      const packetData = (path: string, track: number) => command([ffprobe, "-v", "error",
        "-select_streams", `a:${track}`, "-show_packets", "-show_data_hash", "sha256",
        "-show_entries", "packet=pts,dts,duration,data_hash", "-of", "csv=p=0", path]).toString();
      expect(packetData(output, 0)).toEqual(packetData(input, 0));
      expect(packetData(output, 1)).not.toEqual(packetData(input, 1));
      expect(videoPackets(output)).toEqual(videoPackets(input));
      expect(subtitlePackets(output, 0)).toEqual(subtitlePackets(input, 0));
      expect(await extractMp4Chapters({ input: output })).toEqual(await extractMp4Chapters({ input }));
      const streamInfo = (path: string) => JSON.parse(command([ffprobe, "-v", "error", "-select_streams", "a",
        "-show_entries", "stream=sample_rate,duration_ts:stream_tags=language:stream_disposition=default",
        "-of", "json", path]).toString());
      expect(streamInfo(output)).toEqual(streamInfo(input));
      const peak = (at: string) => {
        const pcm = command([ffmpeg, "-v", "error", "-ss", at, "-i", output, "-map", "0:a:1", "-t", "0.10",
          "-f", "s16le", "pipe:1"]);
        return Math.max(...Array.from({length: pcm.length / 2}, (_, i) => Math.abs(pcm.readInt16LE(i * 2))));
      };
      expect(peak("0.55")).toBeGreaterThan(2000);
      expect(peak("0.83")).toBeLessThan(50);
      expect(peak("1.15")).toBeGreaterThan(2000);
      await replaceAudio({ videoSource: input, audioWav: take, outputLocation: first, atSeconds: .51, audioStreamIndex: 0 });
      expect(packetData(first, 1)).toEqual(packetData(input, 1));
      expect(packetData(first, 0)).not.toEqual(packetData(input, 0));
      expect(streamInfo(first)).toEqual(streamInfo(input));
      const batch = join(dir, "一括.mp4"), chapterOut = join(dir, "章.mp4");
      const fromBatch = await replaceAudio({ videoSource: input, outputLocation: batch, audioLanguage: "jpn",
        edits: [{ audioWav: take, atSeconds: .5, endSeconds: 1 }] });
      expect(fromBatch.audioStreamIndex).toBe(1);
      expect(fromBatch.replacedRanges).toEqual([{startSeconds: .5, endSeconds: 1}]);
      expect(packetData(batch, 0)).toEqual(packetData(input, 0));
      const fromChapter = await replaceAudio({ videoSource: input, outputLocation: chapterOut, audioLanguage: "jpn", audioWav: take, chapter: 1 });
      expect(fromChapter.audioStreamIndex).toBe(1);
      expect(packetData(chapterOut, 0)).toEqual(packetData(input, 0));
      await expect(replaceAudio({ videoSource: input, audioWav: take, outputLocation: output, audioLanguage: "jpn" }))
        .rejects.toThrow("requires partial replacement");
      await expect(replaceAudio({ videoSource: input, audioWav: take, outputLocation: output, audioStreamIndex: 1 }))
        .rejects.toThrow("requires partial replacement");
      expect(await Bun.file(input).bytes()).toEqual(before);
    } finally {
      await rm(dir, {recursive: true, force: true});
    }
  }, 30_000);
