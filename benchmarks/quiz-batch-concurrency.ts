import "./lock";
import { availableParallelism, cpus } from "node:os";
import { dirname, join, resolve } from "node:path";
import { mkdir, mkdtemp, rm } from "node:fs/promises";

const ffmpeg = process.env.RENDRIX_FFMPEG ?? "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE ?? "ffprobe";
const font = process.env.RENDRIX_QUIZ_FONT;
const engine = process.env.RENDRIX_ENGINE;
if (!font || !engine) throw new Error("Set RENDRIX_QUIZ_FONT (IPA Gothic ipag.ttf) and RENDRIX_ENGINE");
const output = resolve(process.argv[2] ?? "artifacts/quiz-batch-concurrency.json");
await mkdir(dirname(output), { recursive: true });
const work = await mkdtemp(join(dirname(output), ".quiz-batch-"));
const cli = resolve("packages/rendrix/src/cli.ts");
const ids = ["Quiz-1", "Quiz-2", "Quiz-3", "Quiz-4"];
const frames = 210;
const fps = 30;

async function command(argv: string[]) {
  const child = Bun.spawn(argv, { stdout: "pipe", stderr: "pipe", signal: AbortSignal.timeout(120_000) });
  const [exit, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if (exit !== 0) throw new Error(`Exit ${exit}: ${argv.join(" ")}\n${err}`);
  return out;
}

try {
  const cue = join(work, "cue.wav");
  const entry = join(work, "entry.tsx");
  await command([ffmpeg, "-v", "error", "-f", "lavfi", "-i",
    "aevalsrc='0.36*sin(2*PI*620*t)*(between(t,0.2,0.38)+between(t,6.2,6.38))':s=48000:d=7",
    "-ac", "2", "-c:a", "pcm_s16le", cue]);
  await Bun.write(entry, `
import { QuizVisual } from ${JSON.stringify(resolve("benchmarks/quiz-workload.tsx"))};
import { AudioClip, Composition, useCurrentFrame } from "rendrix";
function Quiz({card, gain}) {
  return <><QuizVisual frame={useCurrentFrame() + card * 210}/><AudioClip src={${JSON.stringify(cue)}} volume={gain} durationInFrames={210}/></>;
}
export function root() {
  return <>{[0, 1, 2, 0].map((card, i) => <Composition key={i} id={'Quiz-' + (i + 1)} component={Quiz}
    defaultProps={{card, gain:1 - i/8}} width={1280} height={720} fps={${fps}} durationInFrames={${frames}} />)}</>;
}
  `);
  let reference: string[] | undefined;
  async function measure(concurrency: 1 | 2, pair: number) {
    const folder = join(work, `pair-${pair}-${concurrency}`);
    const started = performance.now();
    const log = await command([process.execPath, cli, "render-batch", entry, "--out-dir", folder,
      "--renderer", "cpu", "--codec", "h264", "--concurrency", String(concurrency), "--reuse-static-frames", "--font", font!]);
    const wallMs = performance.now() - started;
    const exports = (JSON.parse(log) as {outputs: {id: string; out: string; frames: number}[]}).outputs;
    if (JSON.stringify(exports.map(({ id }) => id)) !== JSON.stringify(ids)) throw new Error("Unexpected batch output order");
    const hashes = [];
    for (const item of exports) {
      const { streams } = JSON.parse(await command([ffprobe, "-v", "error", "-show_streams", "-of", "json", item.out]));
      const [v, a] = streams;
      if (streams.length !== 2 || item.frames !== frames || v.codec_name !== "h264" || +v.nb_frames !== frames ||
        v.width !== 1280 || v.height !== 720 || v.r_frame_rate !== "30/1" || Math.abs(+v.duration - frames / fps) > 1e-4 ||
        a.codec_name !== "aac" || +a.sample_rate !== 48000 || Math.abs(+a.duration - frames / fps) > 0.03) {
        throw new Error("Unexpected video/audio metadata: " + item.id);
      }
      const hash = (await command([ffmpeg, "-v", "error", "-i", item.out, "-map", "0:v:0", "-map", "0:a:0",
        "-f", "streamhash", "-hash", "sha256", "-"])).trim();
      if (!/^0,v,SHA256=[a-f0-9]{64}\n1,a,SHA256=[a-f0-9]{64}$/u.test(hash)) throw new Error("Missing decoded stream hash");
      hashes.push(hash);
    }
    if (reference && JSON.stringify(hashes) !== JSON.stringify(reference)) throw new Error("Decoded audio/video differs");
    reference ??= hashes;
    await rm(folder, { recursive: true });
    return { concurrency, wallMs };
  }

  const warmup = [await measure(1, 0), await measure(2, 0)];
  const samples: { pair: number; concurrency: 1 | 2; wallMs: number }[] = [];
  for (let pair = 1; pair <= 3; pair++) {
    const order: readonly (1 | 2)[] = pair % 2 === 0 ? [2, 1] : [1, 2];
    for (const concurrency of order) samples.push({ pair, ...await measure(concurrency, pair) });
  }
  const median = (concurrency: 1 | 2) => samples.filter(row => row.concurrency === concurrency).map(row => row.wallMs).sort((a, b) => a - b)[1]!;
  const medians = { serial: median(1), parallel: median(2) };
  const report = { sha: process.env.GITHUB_SHA ?? null, cpu: cpus()[0]?.model, logicalCores: availableParallelism(),
    bun: Bun.version, ffmpeg: (await command([ffmpeg, "-version"])).split("\n")[0],
    clips: ids.length, framesPerClip: frames, fps, renderer: "cpu", staticReuse: true,
    decodedStreamsIdentical: true, hashes: reference, warmup, samples, medians,
    wallReductionPercent: 100 * (1 - medians.parallel / medians.serial) };
  await Bun.write(output, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report));
} finally {
  await rm(work, { recursive: true, force: true });
}
