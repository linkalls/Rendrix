import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { cpus, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createLocalAudioDataReader } from "../packages/rendrix/src/remotion-audio-data";

const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const seconds = 240, rate = 48_000, pairs = 5;
type Reading = { ms: number; bunMaxRssKiB: number; sha256: string };
const input = process.argv[2];
if (input) {
  const t = performance.now();
  const audio = createLocalAudioDataReader(dirname(input)).read(input);
  const ms = performance.now() - t;
  const bunMaxRssKiB = process.resourceUsage().maxRSS;
  assert(audio.sampleRate === rate && audio.numberOfChannels === 2 && audio.durationInSeconds === seconds);
  const hash = new Bun.CryptoHasher("sha256");
  for (const channel of audio.channelWaveforms) {
    assert.equal(channel.length, seconds * rate);
    hash.update(new Uint8Array(channel.buffer, channel.byteOffset, channel.byteLength));
  }
  console.log(JSON.stringify({ ms, bunMaxRssKiB, sha256: hash.digest("hex") } satisfies Reading));
} else {
  const root = await mkdtemp(join(tmpdir(), "rendrix-whole-wav-bench-"));
  const src = join(root, "stereo-narration.wav");
  try {
    function run(args: string[], env?: Record<string, string | undefined>) {
      const result = Bun.spawnSync(args, { env, stdin: "ignore", stderr: "pipe", stdout: "pipe", timeout: 45_000 });
      if (!result.success) throw new Error(result.stderr.toString());
      return result.stdout.toString();
    }
    run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=f=443:r=" + rate + ":d=" + seconds,
      "-f", "lavfi", "-i", "sine=f=751:r=" + rate + ":d=" + seconds, "-filter_complex",
      "[0:a][1:a]join=inputs=2:channel_layout=stereo", "-c:a", "pcm_s16le", src]);
    const data: Record<"direct" | "ffmpeg", Reading[]> = { direct: [], ffmpeg: [] };
    let sha: string | undefined;
    for (let pair = 0; pair <= pairs; pair++) {
      for (const kind of pair % 2 === 0 ? ["ffmpeg", "direct"] as const : ["direct", "ffmpeg"] as const) {
        const r: Reading = JSON.parse(run([process.execPath, fileURLToPath(import.meta.url), src],
          { ...process.env, RENDRIX_DIRECT_PCM_WHOLE: kind === "direct" ? "1" : "0" }));
        assert(r.ms > 0 && r.bunMaxRssKiB > 0);
        assert.equal(r.sha256, sha ?? r.sha256);
        sha = r.sha256;
        if (pair !== 0) data[kind].push(r);
      }
    }
    const median = (ns: number[]) => +ns.toSorted((a, b) => a - b)[Math.floor(ns.length / 2)]!.toFixed(2);
    const summary = (reads: Reading[]) => ({ readMs: median(reads.map(x => x.ms)),
      bunPeakMiB: median(reads.map(x => x.bunMaxRssKiB / 1024)) });
    console.log(JSON.stringify({ cpu: cpus()[0]?.model, os: process.platform, arch: process.arch, bun: Bun.version,
      ffmpeg: run([ffmpeg, "-version"]).split("\n")[0], source: { seconds, rate, channels: 2, codec: "pcm_s16le" },
      pairs, warmupPairs: 1, samplesSha256: sha,
      medians: { ffmpeg: summary(data.ffmpeg), direct: summary(data.direct) }, trials: data }, null, 2));
  } finally { await rm(root, { recursive: true, force: true }); }
}
