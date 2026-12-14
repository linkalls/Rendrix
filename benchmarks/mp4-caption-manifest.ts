import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { arch, cpus, platform, tmpdir } from "node:os";
import { join } from "node:path";
import { addMp4CaptionTracks, addMp4Captions, extractMp4Captions } from "rendrix/render";

const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
const work = await mkdtemp(join(tmpdir(), "rendrix-caption-remux-pair-"));
async function command(binary: string, args: string[]) {
  const p = Bun.spawn([binary, ...args], { stdin: "ignore", stderr: "pipe", stdout: "pipe" });
  const [code, stderr, stdout] = await Promise.all([p.exited, new Response(p.stderr).text(), new Response(p.stdout).text()]);
  if (code !== 0) throw new Error(stderr || `${binary}: ${code}`);
  return stdout;
}
const digestPackets = async (file: string, track: string) => {
  const rows = await command(ffprobe, ["-v", "error", "-select_streams", track, "-show_packets", "-show_data_hash", "sha256",
    "-show_entries", "packet=pts,dts,duration,data_hash:packet_side_data=skip_samples,discard_padding", "-of", "compact=p=0", file]);
  assert(rows.trim());
  return new Bun.CryptoHasher("sha256").update(rows).digest("hex");
};
const median = (samples: number[]) => Number(samples.toSorted((a, b) => a - b)[Math.floor(samples.length / 2)]!.toFixed(1));
try {
  const input = join(work, "base.mp4"), ja = join(work, "ja.srt"), en = join(work, "en.srt");
  const middle = join(work, "intermediate.mp4"), serial = join(work, "serial.mp4"), once = join(work, "manifest.mp4");
  const seconds = 63;
  await command(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", `testsrc2=s=1280x720:r=30:d=${seconds}`,
    "-f", "lavfi", "-i", `sine=f=440:r=48000:d=${seconds}`, "-c:v", "libx264", "-threads:v", "2",
    "-preset", "ultrafast", "-crf", "25", "-c:a", "aac", input]);
  const clock = (s: number) => `00:${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")},000`;
  for (const [file, label] of [[ja, "飛鳥文化"], [en, "Asuka culture"]] as const) {
    await Bun.write(file, Array.from({ length: 21 }, (_, i) =>
      `${i + 1}\n${clock(i * 3)} --> ${clock(i * 3 + 2)}\n${label} ${i + 1}\n\n`).join(""));
  }
  const first = { captionsFile: ja, language: "jpn" }, second = { captionsFile: en, language: "eng" };
  const paths = [serial, once] as const;
  const time = async (kind: 0 | 1) => {
    const start = performance.now();
    if (kind === 0) {
      await addMp4Captions({ input, outputLocation: middle, ...first });
      await addMp4Captions({ input: middle, outputLocation: serial, append: true, ...second });
    } else {
      await addMp4CaptionTracks({ input, outputLocation: once, tracks: [first, second] });
    }
    return performance.now() - start;
  };
  const serialMs: number[] = [], manifestMs: number[] = [];
  for (let trial = -1; trial < 5; trial++) {
    for (const kind of trial % 2 === 0 ? [0, 1] as const : [1, 0] as const) {
      const ms = await time(kind);
      if (trial >= 0) (kind === 0 ? serialMs : manifestMs).push(ms);
    }
    if (trial === -1 || trial === 4) {
      for (const selector of ["v:0", "a:0"]) {
        const expected = await digestPackets(input, selector);
        for (const file of paths) assert.equal(await digestPackets(file, selector), expected);
      }
      for (const track of [0, 1]) {
        const left = await extractMp4Captions({ input: serial, track }), right = await extractMp4Captions({ input: once, track });
        assert.deepEqual(left, right);
        assert.equal(left.cues.length, 21);
      }
    }
    await Promise.all([serial, once, middle].map(path => rm(path)));
  }
  const version = (await command(ffprobe, ["-version"])).split("\n")[0];
  console.log(JSON.stringify({ workload: "63s 720p30 H.264/AAC with two selectable subtitle tracks",
    cpu: cpus()[0]?.model, platform: platform(), arch: arch(), ffprobe: version,
    rounds: 5, serialMedianMs: median(serialMs), manifestMedianMs: median(manifestMs),
    serialMs, manifestMs, cueTimingAndAvPacketsMatched: true }, null, 2));
} finally {
  await rm(work, { recursive: true, force: true });
}
