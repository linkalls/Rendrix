import { expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readdir, rm, stat, symlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { writeFileSync } from "node:fs";
import { planBatch, render, renderBatch, type BatchPlannedExport } from "rendrix/render";

const cli = resolve("packages/rendrix/src/cli.ts");
const engine = process.env.RENDRIX_ENGINE;
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
const nativeAvailable = Boolean(engine && Bun.spawnSync([ffprobe, "-version"]).success);
async function workspace<T>(use: (dir: string) => Promise<T>) {
  await mkdir("artifacts", { recursive: true });
  const dir = await mkdtemp(resolve("artifacts/render-batch-test-"));
  try { return await use(dir); }
  finally { await rm(dir, { recursive: true, force: true }); }
}
async function run(...args: string[]) {
  const child = Bun.spawn([process.execPath, cli, "render-batch", ...args],
    { stdout: "pipe", stderr: "pipe", env: process.env });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { out, err, code };
}
function probe(file: string, includeBitRate = false) {
  const info = Bun.spawnSync([ffprobe, "-v", "error",
    "-show_entries", `stream=codec_name,codec_type,width,height,nb_frames,pix_fmt${includeBitRate ? ",bit_rate" : ""}:format=duration`, "-of", "json", file]);
  if (!info.success) throw new Error(info.stderr.toString());
  return JSON.parse(info.stdout.toString());
}
function fixture(scoped = false) {
  return `
    import { Composition, Folder, useCurrentFrame${scoped ? ", registerRoot, getRemotionEnvironment" : ""} } from "${scoped ? "remotion" : "rendrix"}";
    const cfg = { width: 64, height: 64, fps: 12, durationInFrames: 3 };
    let roots = 0;
    const calls = new Map();
    const Scene = ({color}) => { const frame = useCurrentFrame();
      return <div style={{background:color, width:128,height:128}}><div style={{width:frame*10,height:64,background:"black"}}/></div>;
    };
    const Fail = () => { throw new Error("deliberate batch scene failure"); };
    async function metadata(args) {
      await Promise.resolve();
      const n = (calls.get(args.compositionId) ?? 0) + 1;
      calls.set(args.compositionId, n);
      if (!args.isRendering || roots !== 1 || n !== 1) throw new Error("catalog or metadata evaluated twice");
      ${scoped ? 'if (!getRemotionEnvironment().isRendering) throw new Error("must use the export scope");' : ""}
      switch (args.compositionId) {
        case "Second":
          return { durationInFrames: 6, defaultCodec: "wav", defaultOutName: "音声" };
        default: return { durationInFrames: args.props.frames ?? 3, defaultOutName: args.props.title ?? "第一章" };
      }
    }
    const Root = () => { roots++; return <>
      <Folder name="Chapters">
        <Composition id="First" component={Scene} {...cfg} defaultProps={{color:"red"}} calculateMetadata={metadata}/>
        <Composition id="Second" component={Scene} {...cfg} defaultProps={{color:"blue"}} calculateMetadata={metadata}/>
      </Folder>
      <Composition id="Fail" component={Fail} {...cfg}/>
      <Composition id="Last" component={Scene} {...cfg} defaultProps={{color:"green"}} />
    </>; };
    ${scoped ? "registerRoot(Root);" : "export const root = Root;"}
  `;
}

test.skipIf(!nativeAvailable)("CLI exports selected scoped entries in order and bundles the root once", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "結果");
  await Bun.write(entry, fixture(true));
  const result = await run(entry, "--out-dir", outDir, "--remotion-entry", "--renderer", "cpu",
    "--composition", "Second", "--composition", "First", "--width", "80", "--props", '{"frames":4}', "--progress");
  if (result.code) throw new Error(result.err);
  const first = join(outDir, "第一章.mp4"), second = join(outDir, "音声.wav");
  expect(JSON.parse(result.out)).toEqual({ outputs: [
    { id: "Second", out: second, codec: "wav", frames: 6 },
    { id: "First", out: first, codec: "h264", frames: 4 },
  ] });
  expect(result.err).toContain('batch complete {"id":"Second"');
  expect(result.err).toContain('batch complete {"id":"First"');
  expect(result.err.indexOf('batch complete {"id":"Second"')).toBeLessThan(result.err.indexOf('batch complete {"id":"First"'));
  expect(result.err).toContain('batch progress {"id":"First","completedFrames":4');
  const plan = await run(entry, "--out-dir", outDir, "--remotion-entry", "--dry-run",
    "--composition", "Second", "--composition", "First", "--width", "80", "--props", '{"frames":4}',
    "--engine", join(dir, "no-engine"));
  if (plan.code) throw new Error(plan.err);
  expect(JSON.parse(plan.out)).toEqual({ plan: [
    { id: "Second", out: second, codec: "wav", frames: 6, fps: 12, durationSeconds: 0.5, dimensions: null, status: "exists" },
    { id: "First", out: first, codec: "h264", frames: 4, fps: 12, durationSeconds: 1 / 3,
      dimensions: {width: 80, height: 64}, status: "exists" },
  ] });
  expect(probe(first).streams[0]).toMatchObject({ codec_name: "h264", width: 80, height: 64, nb_frames: "4" });
  expect(probe(second)).toMatchObject({ streams: [{ codec_name: "pcm_s16le", codec_type: "audio" }], format: { duration: "0.500000" } });
  expect((await readdir(outDir)).sort()).toEqual(["第一章.mp4", "音声.wav"].sort());
}), 30_000);

test.skipIf(!nativeAvailable)("native workflow preserves completed exports after a scene failure", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "batch");
  await Bun.write(entry, fixture());
  const complete: string[] = [];
  await expect(renderBatch({ input: entry, outDir, renderer: "cpu", engine, codec: "h264",
    onCompositionComplete: result => complete.push(result.id) }))
    .rejects.toThrow("Batch stopped at Fail; finished: First, Second. deliberate batch scene failure");
  expect(complete).toEqual(["First", "Second"]);
  expect((await readdir(outDir)).sort()).toEqual(["第一章.mp4", "音声.mp4"].sort());
  expect(probe(join(outDir, "音声.mp4")).streams[0]).toMatchObject({ codec_name: "h264", nb_frames: "6" });
}), 30_000);

test("one batch deadline covers entry and all metadata, including dry runs", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "batch");
  await Bun.write(entry, `
    import { Composition } from "rendrix";
    const cfg = { component: () => null, width:64, height:64, fps:12, durationInFrames:3 };
    const slow = async ({ abortSignal }) => {
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 350);
        abortSignal.addEventListener("abort", () => { clearTimeout(timer); resolve(undefined); }, { once:true });
      });
      abortSignal.throwIfAborted();
      return {};
    };
    export const root = () => <><Composition id="First" {...cfg} calculateMetadata={slow}/>
      <Composition id="Last" {...cfg} calculateMetadata={slow}/></>;
  `);
  const cliOptions = [entry, "--out-dir", outDir, "--dry-run", "--metadata-timeout-ms", "4000"];
  const result = await run(...cliOptions, "--total-timeout-ms", "500");
  expect(result.code).toBe(1);
  expect(result.out).toBe("");
  expect(result.err).toContain("Batch exceeded its total timeout of 500 ms");
  expect(await Bun.file(join(outDir, "First.mp4")).exists()).toBe(false);
  const good = await run(...cliOptions, "--total-timeout-ms", "4000");
  if (good.code) throw new Error(good.err);
  expect(JSON.parse(good.out).plan.map((r: { id: string }) => r.id)).toEqual(["First", "Last"]);
  await expect(planBatch({ input: join(dir, "missing.tsx"), outDir, totalTimeoutMs: 0 }))
    .rejects.toThrow("Invalid batch totalTimeoutMs");
  const stalled = join(dir, "entry-stalled.tsx");
  await Bun.write(stalled, "await new Promise(() => {}); export const root = () => null;");
  await expect(planBatch({ input: stalled, outDir, totalTimeoutMs: 150 })).rejects.toThrow("total timeout of 150 ms");
  const scoped = join(dir, "entry-stalled-remotion.tsx");
  await Bun.write(scoped, 'import { registerRoot } from "remotion"; await new Promise(() => {}); registerRoot(() => null);');
  await expect(planBatch({ input: scoped, outDir, remotionEntry: true, totalTimeoutMs: 400 }))
    .rejects.toThrow("total timeout of 400 ms");
}), 12_000);

test.skipIf(!nativeAvailable || process.platform !== "linux")(
  "batch deadline stops the next stalled MP4 and preserves the completed output", () => workspace(async dir => {
    const entry = join(dir, "entry.tsx"), outDir = join(dir, "batch"), wrapper = join(dir, "ffprobe.sh");
    const pidFile = join(dir, "ffprobe.pid"), real = Bun.which(ffprobe)!;
    await Bun.write(entry, fixture());
    await Bun.write(wrapper, `#!/bin/sh
case "$*" in
  *Last*.partial.mp4*) printf '%s\\n' "$$" > "${pidFile}"; exec sleep 60;;
  *) exec "${real}" "$@";;
esac
`);
    await chmod(wrapper, 0o755);
    const child = Bun.spawn([process.execPath, cli, "render-batch", entry, "--out-dir", outDir, "--renderer", "cpu",
      "--composition", "First", "--composition", "Last", "--timeout-ms", "12000", "--total-timeout-ms", "4000"], {
      stdout: "pipe", stderr: "pipe", env: { ...process.env, RENDRIX_FFPROBE: wrapper },
    });
    const [err, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    expect(code).toBe(1);
    expect(err).toContain("Batch stopped at Last; finished: First. Batch exceeded its total timeout of 4000 ms");
    expect(await readdir(outDir)).toEqual(["第一章.mp4"]);
    expect(probe(join(outDir, "第一章.mp4")).streams[0]).toMatchObject({ codec_name: "h264", nb_frames: "3" });
    const pid = Number((await Bun.file(pidFile).text()).trim());
    expect(pid).toBeGreaterThan(1);
    expect(() => process.kill(pid, 0)).toThrow();
  }), 12_000,
);

test("batch preflights every chosen filename and never overwrites an existing output", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "batch");
  await Bun.write(entry, `
    import { Composition } from "rendrix";
    const C=()=>null; const cfg={component:C,width:64,height:64,fps:10,durationInFrames:2};
    export const root=()=> <>
      <Composition id="A" {...cfg} calculateMetadata={()=>({defaultOutName:"Name"})}/>
      <Composition id="B" {...cfg} calculateMetadata={()=>({defaultOutName:"name"})}/>
      <Composition id="Bad" {...cfg} calculateMetadata={()=>({defaultOutName:"../side"})}/>
    </>;
  `);
  const config = { input: entry, outDir, engine: join(dir, "engine-that-does-not-exist") };
  await expect(renderBatch({ ...config, compositionIds: ["A", "B"] })).rejects.toThrow("Duplicate batch output filename");
  await expect(renderBatch({ ...config, compositionIds: ["A", "Bad"] })).rejects.toThrow("filename stem");
  await expect(renderBatch({ ...config, compositionIds: ["A", "Unknown"] })).rejects.toThrow("Unknown composition: Unknown");
  await expect(renderBatch({ ...config, compositionIds: ["A", "A"] })).rejects.toThrow("unique composition IDs");
  await expect(stat(outDir)).rejects.toMatchObject({ code: "ENOENT" });
  await mkdir(outDir);
  const existing = join(outDir, "Name.mp4");
  await Bun.write(existing, "keep this");
  await expect(renderBatch({ ...config, compositionIds: ["A"] })).rejects.toThrow("Batch output already exists");
  expect(await Bun.file(existing).text()).toBe("keep this");
  const signal = AbortSignal.abort(new Error("cancelled before discovery"));
  await expect(renderBatch({ ...config, input: "not-discovered.tsx", signal })).rejects.toThrow("cancelled before discovery");
  const duplicate = await run(entry, "--out-dir", outDir, "--out-dir", dir);
  expect(duplicate.code).toBe(1);
  expect(duplicate.err).toContain("Pass --out-dir only once");
}));

test.skipIf(!nativeAvailable)("cancelling a batch stops before the next file but keeps the completed MP4", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "batch");
  await Bun.write(entry, fixture());
  const controller = new AbortController();
  await expect(renderBatch({ input: entry, outDir, engine, renderer: "cpu", compositionIds: ["First", "Second"],
    signal: controller.signal, onCompositionComplete: result => {
      expect(result.id).toBe("First");
      controller.abort(new Error("stop after one file"));
    } })).rejects.toThrow("Batch stopped at Second; finished: First. stop after one file");
  expect(await readdir(outDir)).toEqual(["第一章.mp4"]);
  expect(probe(join(outDir, "第一章.mp4")).streams[0]).toMatchObject({ codec_name: "h264", nb_frames: "3" });
}), 30_000);

test.skipIf(!nativeAvailable)("rerunning a failed CLI batch skips the real existing exports and finishes missing files", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "batch");
  await Bun.write(entry, fixture(true));
  const args = [entry, "--out-dir", outDir, "--renderer", "cpu", "--remotion-entry"];
  const original = await run(...args);
  expect(original.code).toBe(1);
  expect(original.err).toContain("Batch stopped at Fail; finished: First, Second");
  const first = join(outDir, "第一章.mp4"), second = join(outDir, "音声.wav");
  const before = await Promise.all([first, second].map(async file =>
    [await Bun.file(file).bytes(), (await stat(file)).mtimeMs]));
  // Fix the failing scene; the original command can now continue the batch.
  await Bun.write(entry, fixture(true).replace("component={Fail}", "component={Scene}"));
  const resumed = await run(...args, "--skip-existing");
  if (resumed.code) throw new Error(resumed.err);
  expect(JSON.parse(resumed.out)).toEqual({
    outputs: ["Fail", "Last"].map(id => ({ id, out: join(outDir, id + ".mp4"), codec: "h264", frames: 3 })),
    skipped: [{ id: "First", out: first }, { id: "Second", out: second }],
  });
  expect(resumed.err).toContain('batch skipped {"id":"First"');
  expect(resumed.err).toContain('batch complete {"id":"Last"');
  expect(resumed.err).not.toContain('batch complete {"id":"First"');
  expect(await Promise.all([first, second].map(async file =>
    [await Bun.file(file).bytes(), (await stat(file)).mtimeMs]))).toEqual(before);
  for (const id of ["Fail", "Last"]) {
    expect(probe(join(outDir, id + ".mp4")).streams[0]).toMatchObject({ codec_name: "h264", nb_frames: "3" });
  }
  const allSkipped = await run(...args, "--skip-existing", "--engine", join(dir, "no-engine"));
  if (allSkipped.code) throw new Error(allSkipped.err);
  expect(JSON.parse(allSkipped.out).outputs).toEqual([]);
  expect(JSON.parse(allSkipped.out).skipped.map((p: { id: string }) => p.id)).toEqual(["First", "Second", "Fail", "Last"]);
}), 30_000);

test("skip-existing requires an explicit opt-in and rejects empty files, directories and symlinks", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "batch"), existing = join(outDir, "Only.mp4");
  await Bun.write(entry, `
    import { Composition } from "rendrix";
    export const root = () => <Composition id="Only" component={() => { throw new Error("must not render"); }}
      width={64} height={64} fps={12} durationInFrames={3}/>;
  `);
  await mkdir(outDir);
  const config = { input: entry, outDir, engine: join(dir, "no-engine") };
  await Bun.write(existing, "");
  expect((await planBatch(config))[0]!.status).toBe("exists");
  await expect(planBatch({ ...config, skipExisting: true })).rejects.toThrow("Cannot skip empty batch output");
  await expect(renderBatch({ ...config, skipExisting: true })).rejects.toThrow("Cannot skip empty batch output");
  await rm(existing);
  await mkdir(existing);
  await expect(renderBatch({ ...config, skipExisting: true })).rejects.toThrow("Batch output already exists");
  await rm(existing, { recursive: true });
  if (process.platform !== "win32") {
    const target = join(dir, "target.mp4");
    await Bun.write(target, "unrelated");
    await symlink(target, existing);
    await expect(renderBatch({ ...config, skipExisting: true })).rejects.toThrow("Batch output already exists");
    expect(await Bun.file(target).text()).toBe("unrelated");
    await rm(existing);
  }
  await Bun.write(existing, "Not a validated export");
  const skipped: unknown[] = [], completed: unknown[] = [];
  await expect(renderBatch({ ...config, skipExisting: true, onCompositionSkipped: r => skipped.push(r),
    onCompositionComplete: r => completed.push(r) })).resolves.toEqual([]);
  expect(skipped).toEqual([{ id: "Only", out: existing }]);
  expect(completed).toEqual([]);
  await expect(renderBatch({ ...config, skipExisting: true, frames: 99 })).rejects.toThrow("Batch frame range for Only");
  expect(await Bun.file(existing).text()).toBe("Not a validated export");
}));

test("verified resume is opt-in and refuses unsupported existing containers rather than skipping", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "review"), wav = join(outDir, "音声.wav");
  await Bun.write(entry, `
    import { Composition } from "rendrix";
    export const root = () => <Composition id="Second" component={() => null} width={64}
      height={64} fps={12} durationInFrames={3} calculateMetadata={() => ({ defaultOutName:"音声", defaultCodec:"wav" })}/>;
  `);
  const config = { input: entry, outDir, compositionIds: ["Second"], engine: join(dir, "no-engine") };
  await expect(planBatch({ ...config, verifyExisting: true })).rejects.toThrow("requires --skip-existing");
  // A missing output does not need a probe, even when its codec is not MP4.
  await expect(planBatch({ ...config, verifyExisting: true, skipExisting: true })).resolves.toMatchObject([{ status: "ready", codec: "wav" }]);
  await Bun.write(wav, "existing WAV placeholder");
  await expect(planBatch({ ...config, verifyExisting: true, skipExisting: true })).rejects.toThrow("only supports existing H.264, H.265 and AV1 MP4");
  expect(await Bun.file(wav).text()).toBe("existing WAV placeholder");
}));

test("verified resume rejects a single shifted PTS even when aggregate MP4 metadata agrees", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "resume"), output = join(outDir, "第一章.mp4");
  const good = join(dir, "ordered.mp4"), bframes = join(dir, "reordered.mp4");
  await Bun.write(entry, fixture());
  await mkdir(outDir);
  const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
  const make = (binary: string, args: string[]) => {
    const result = Bun.spawnSync([binary, "-v", "error", ...args], { stdout: "pipe", stderr: "pipe" });
    if (!result.success) throw new Error(result.stderr.toString());
    return result.stdout.toString();
  };
  for (const [path, bf] of [[good, "0"], [bframes, "2"]] as const) {
    make(ffmpeg, ["-f", "lavfi", "-i", "testsrc2=s=64x64:r=25", "-frames:v", "7",
      "-an", "-c:v", "libx264", "-threads", "1", "-bf", bf, "-x264-params", "b-adapt=0",
      "-video_track_timescale", "10000", "-movie_timescale", "10000", path]);
  }
  const args = [entry, "--out-dir", outDir, "--fps", "25", "--props", '{"frames":7}', "--composition", "First",
    "--muted", "--skip-existing", "--verify-existing", "--dry-run"];
  const countProbe = (file: string) => JSON.parse(make(ffprobe, ["-count_packets", "-show_entries",
    "stream=codec_name,width,height,avg_frame_rate,time_base,start_pts,duration_ts,nb_read_packets", "-of", "json", file]));
  const pts = (file: string) => make(ffprobe, ["-select_streams", "v:0", "-show_packets", "-show_entries",
    "packet=pts", "-of", "csv=p=0", file]).trim().split(/\r?\n/u).map(Number);
  expect(pts(bframes)).not.toEqual([...pts(bframes)].sort((a, b) => a - b));
  for (const path of [good, bframes]) {
    await Bun.write(output, Bun.file(path));
    const checked = await run(...args);
    if (checked.code) throw new Error(checked.err);
    expect(JSON.parse(checked.out).plan[0]?.verification).toBe("mp4-packets");
  }
  make(ffmpeg, ["-y", "-i", good, "-c", "copy", "-bsf:v", "setts=pts=if(eq(N\\,2)\\,PTS+1\\,PTS)",
    "-video_track_timescale", "10000", "-movie_timescale", "10000", output]);
  expect(countProbe(output)).toEqual(countProbe(good));
  expect(pts(good)).toEqual([0, 400, 800, 1200, 1600, 2000, 2400]);
  expect(pts(output)).toEqual([0, 400, 801, 1200, 1600, 2000, 2400]);
  const before = Buffer.from(await Bun.file(output).arrayBuffer());
  const rejected = await run(...args);
  expect(rejected.code).toBe(1);
  expect(rejected.err).toContain("Video packet timestamps do not follow the planned frame clock");
  expect(Buffer.from(await Bun.file(output).arrayBuffer())).toEqual(before);
  console.log("Verified batch resume rejects an off-grid MP4 PTS with identical aggregate metadata");
}), 30_000);


// The macOS smoke job may use a Homebrew FFmpeg with optional encoders absent.
const appleEncoders = process.platform === "darwin"
  ? Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-hide_banner", "-encoders"]).stdout.toString() : undefined;
for (const [codec, encoder, tag, higherFormat] of [
  ["av1", "libaom-av1", "av01", "yuv420p10le"], ["h265", "libx265", "hvc1", "yuv420p10le"],
  ["h264", "libx264", "avc1", "yuv444p"],
] as const) {
  test.skipIf(codec !== "h264" && appleEncoders !== undefined && !appleEncoders.split(/\s+/u).includes(encoder))(
    `verified resume checks stale ${codec} pixel format against resolved composition metadata`, () => workspace(async dir => {
    const entry = join(dir, "entry.tsx"), outDir = join(dir, "resume"), output = join(outDir, "First.mp4");
    await Bun.write(entry, `
      import { Composition } from "rendrix";
      export const root = () => <Composition id="First" component={() => null}
        width={64} height={64} fps={25} durationInFrames={3}
        calculateMetadata={({props}) => ({defaultCodec: props.codec, defaultPixelFormat: props.pixelFormat})}
        defaultProps={{codec:"av1",pixelFormat:"yuv420p10le"}}/>;
    `);
    await mkdir(outDir);
    const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
    let sameClock: unknown;
    for (const pixelFormat of ["yuv420p", higherFormat]) {
      const make = Bun.spawnSync([ffmpeg, "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=64x64:r=25",
        "-frames:v", "3", "-an", "-c:v", encoder, "-pix_fmt", pixelFormat, "-tag:v", tag, "-threads", "1",
        ...(codec === "av1" ? ["-cpu-used", "8", "-lag-in-frames", "0"] :
          codec === "h265" ? ["-preset", "ultrafast", "-x265-params", "pools=none:frame-threads=1"] : ["-preset", "ultrafast"]),
        "-video_track_timescale", "10000", "-movie_timescale", "10000", output]);
      if (!make.success) throw new Error(make.stderr.toString());
      const aggregate = probe(output);
      delete aggregate.streams[0].pix_fmt;
      if (sameClock === undefined) sameClock = aggregate;
      else expect(aggregate).toEqual(sameClock);
      const args = (pixelFormat: string) => [entry, "--out-dir", outDir, "--dry-run", "--verify-existing", "--skip-existing",
        "--muted", "--engine", join(dir, "no-engine"), "--props", JSON.stringify({codec,pixelFormat})];
      const before = Buffer.from(await Bun.file(output).arrayBuffer());
      const accepted = await run(...args(pixelFormat));
      if (accepted.code) throw new Error(accepted.err);
      expect(JSON.parse(accepted.out).plan[0]).toMatchObject({ status:"exists", verification:"mp4-packets" });
      const other = pixelFormat === "yuv420p" ? higherFormat : "yuv420p";
      const rejected = await run(...args(other));
      expect(rejected.code).toBe(1);
      expect(rejected.err).toContain(`Expected MP4 pixel format ${other}, found ${pixelFormat}`);
      expect(Buffer.from(await Bun.file(output).arrayBuffer())).toEqual(before);
    }
    console.log(`Verified batch resume rejects stale ${codec} pixel format without touching files`);
  }), 30_000);
}

test.skipIf(!nativeAvailable)("verified resume counts real 29 fps cut MP4 packets and never repairs mismatched files", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "review");
  await Bun.write(entry, fixture());
  const nativeArgs = [entry, "--out-dir", outDir, "--renderer", "cpu", "--fps", "29",
    "--frames", "0-0,2-2", "--muted", "--composition", "First"];
  const first = await run(...nativeArgs);
  if (first.code) throw new Error(first.err);
  const mp4 = join(outDir, "第一章.mp4");
  const original = Buffer.from(await Bun.file(mp4).arrayBuffer());
  const optIn = [...nativeArgs, "--skip-existing", "--verify-existing", "--engine", join(dir, "no-engine")];
  const plan = await run(...optIn, "--dry-run");
  if (plan.code) throw new Error(plan.err);
  expect(JSON.parse(plan.out).plan).toMatchObject([{ id:"First", frames:2, fps:29, status:"exists", verification:"mp4-packets" }]);
  const resume = await run(...optIn);
  if (resume.code) throw new Error(resume.err);
  expect(JSON.parse(resume.out)).toEqual({ outputs: [], skipped: [{ id:"First", out:mp4, verification:"mp4-packets" }] });
  expect(Buffer.from(await Bun.file(mp4).arrayBuffer()).equals(original)).toBe(true);

  for (const [extra, expected] of [
    [["--fps", "29", "--frames", "0-0,2-2", "--width", "66"], "Expected 66×64 video"],
    [["--fps", "30", "--frames", "0-0,2-2"], "Expected 30 fps"],
    [["--fps", "29", "--frames", "0-2"], "Expected 3 video packets"],
  ] as const) {
    // Put the missing composition first. Failure on First must not start Last.
    const r = await run(entry, "--out-dir", outDir, "--skip-existing", "--verify-existing", "--muted",
      "--engine", join(dir, "no-engine"), "--composition", "Last", "--composition", "First", ...extra);
    expect(r.code).toBe(1);
    expect(r.err).toContain("Cannot verify existing batch output for First");
    expect(r.err).toContain(expected);
    expect(await readdir(outDir)).toEqual(["第一章.mp4"]);
  }
  const broken = original.subarray(0, Math.floor(original.length / 2));
  await Bun.write(mp4, broken);
  const truncated = await run(...optIn);
  expect(truncated.code).toBe(1);
  expect(truncated.err).toContain("Cannot verify existing batch output for First");
  expect(Buffer.from(await Bun.file(mp4).arrayBuffer()).equals(broken)).toBe(true);
}), 30_000);

test.skipIf(!nativeAvailable)("verified resume refuses a file changed between preflight and skip", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "review"), last = join(outDir, "Last.mp4");
  await Bun.write(entry, `
    import { Composition } from "rendrix";
    const cfg = { component:() => null, width:64, height:64, fps:12, durationInFrames:2 };
    export const root = () => <><Composition id="First" {...cfg}/><Composition id="Last" {...cfg}/></>;
  `);
  const select = { input: entry, outDir, compositionIds: ["First", "Last"], renderer: "cpu" as const };
  await renderBatch({ ...select, engine });
  const skipped: string[] = [];
  await expect(renderBatch({ ...select, skipExisting: true, verifyExisting: true, engine: join(dir, "no-engine"),
    onCompositionSkipped: item => { skipped.push(item.id); writeFileSync(last, "changed after preflight"); },
  })).rejects.toThrow("Verified MP4 changed during the batch");
  expect(skipped).toEqual(["First"]);
  expect(await Bun.file(last).text()).toBe("changed after preflight");
}), 30_000);

test("dry-run resolves export metadata, dimensions and durations without the engine or output writes", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "未作成");
  await Bun.write(entry, fixture(true));
  const result = await run(entry, "--out-dir", outDir, "--dry-run", "--remotion-entry", "--composition", "First",
    "--codec", "h264", "--props", '{"frames":48,"title":"飛鳥文化"}',
    "--height", "80", "--fps", "24", "--scale", "2", "--engine", join(dir, "no-engine"));
  if (result.code) throw new Error(result.err);
  expect(result.err).not.toContain("batch complete");
  expect(JSON.parse(result.out)).toEqual({ plan: [
    { id: "First", out: join(outDir, "飛鳥文化.mp4"), codec: "h264", frames: 48, fps: 24,
      durationSeconds: 2, dimensions: { width: 128, height: 160 }, status: "ready" },
  ] });
  await expect(stat(outDir)).rejects.toMatchObject({ code: "ENOENT" });
}));

test("batch rejects a late scene with invalid scaled codec geometry before any work starts", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "batch");
  await Bun.write(entry, `
    import { Composition } from "rendrix";
    const cfg = { component: () => null, height:128, fps:12, durationInFrames:3 };
    export const root = () => <>
      <Composition id="First" width={128} {...cfg}/>
      <Composition id="LateOdd" width={130} {...cfg}/>
    </>;
  `);
  const args = [entry, "--out-dir", outDir, "--scale", "0.5", "--engine", join(dir, "no-engine")];
  for (const mode of [[], ["--dry-run"]]) {
    const result = await run(...args, ...mode);
    expect(result.code).toBe(1);
    expect(result.out).toBe("");
    expect(result.err).toContain("Batch output for LateOdd: H.264 requires even width and height after scaling");
    expect(result.err).not.toContain("batch complete");
    await expect(stat(outDir)).rejects.toMatchObject({ code: "ENOENT" });
  }
  const corrected = await run(...args, "--width", "128", "--dry-run");
  if (corrected.code) throw new Error(corrected.err);
  expect(JSON.parse(corrected.out).plan.map((p: { dimensions: unknown }) => p.dimensions))
    .toEqual([{ width:64, height:64 }, { width:64, height:64 }]);
}));

test("batch dry-run checks resolved metadata, GIF FPS and HEVC size without testing backend availability", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "batch");
  await Bun.write(entry, `
    import { Composition } from "rendrix";
    const cfg = { component: () => null, width:64, height:64, fps:12, durationInFrames:3 };
    export const root = () => <>
      <Composition id="FastGif" {...cfg} fps={51} calculateMetadata={() => ({defaultCodec:"gif"})}/>
      <Composition id="TinyHevc" {...cfg} width={32} calculateMetadata={() => ({defaultCodec:"h265"})}/>
      <Composition id="Chroma" {...cfg} calculateMetadata={() => ({defaultPixelFormat:"yuv444p"})}/>
      <Composition id="Capture" {...cfg} calculateMetadata={() => ({defaultVideoImageFormat:"jpeg"})}/>
      <Composition id="SampleRate" {...cfg} calculateMetadata={() => ({defaultCodec:"vp9", defaultSampleRate:44100})}/>
    </>;
  `);
  const base = [entry, "--out-dir", outDir, "--dry-run", "--engine", join(dir, "no-engine"), "--composition"];
  for (const [id, message, extra] of [
    ["FastGif", "GIF output requires fps 1..50", []],
    ["TinyHevc", "H.265 requires at least 64×64 after scaling", []],
    ["Chroma", "defaultPixelFormat yuv444p is incompatible", ["--codec", "vp9"]],
    ["Capture", "defaultVideoImageFormat jpeg is not supported", []],
    ["SampleRate", "44100 Hz requires AAC or MP3", []],
  ] as const) {
    const r = await run(...base, id, ...extra);
    expect(r.code).toBe(1);
    expect(r.err).toContain("Batch output for " + id + ":");
    expect(r.err).toContain(message);
  }
  for (const [id, ...extra] of [["FastGif", "--fps", "50"], ["TinyHevc", "--width", "64"],
    ["Chroma", "--width", "65", "--height", "65"], ["SampleRate", "--muted"],
    ["Capture", "--codec", "wav"]] as const) {
    const r = await run(...base, id, ...extra);
    if (r.code) throw new Error(r.err);
    expect(JSON.parse(r.out).plan[0]).toMatchObject({ id, status:"ready" });
  }
  await expect(stat(outDir)).rejects.toMatchObject({ code: "ENOENT" });
}));

test("batch CLI quality and pixel overrides are preflighted for every selected output", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "batch");
  await Bun.write(entry, fixture());
  const args = [entry, "--out-dir", outDir, "--engine", join(dir, "no-engine"), "--composition", "First"];
  for (const [expected, ...flags] of [
    ["Batch output for Second: Audio-only", "--composition", "Second", "--crf", "18"],
    ["Batch output for First:", "--pixel-format", "yuv420p10le"],
    ["--crf requires a nonnegative integer", "--crf", ""],
    ["--crf requires an integer from 0 to 51", "--crf", "63"],
    ["Batch output for Second: --video-bitrate requires", "--composition", "Second", "--video-bitrate", "1M"],
    ["--video-bitrate cannot be combined with --crf", "--video-bitrate", "500k", "--crf", "18"],
    ["--video-bitrate requires 64k to 200M", "--video-bitrate", "1k"],
    ["--x264-preset requires a standard x264 preset", "--x264-preset", "unknown"],
    ["H.265 does not accept an x264 preset", "--codec", "h265", "--x264-preset", "fast"],
    ["--av1-preset requires AV1", "--av1-preset", "draft"],
    ["--av1-preset requires quality, balanced or draft", "--codec", "av1", "--av1-preset", "unknown"],
    ["only once", "--pixel-format", "yuv420p", "--pixel-format", "yuv444p"],
  ]) {
    const result = await run(...args, ...flags);
    expect(result.code).toBe(1);
    expect(result.err).toContain(expected!);
    expect(result.err).not.toContain("batch complete");
  }
  const av1 = await run(...args, "--codec", "av1", "--pixel-format", "yuv420p10le", "--crf", "63", "--av1-preset", "draft", "--dry-run");
  if (av1.code) throw new Error(av1.err);
  expect(JSON.parse(av1.out).plan[0]).toMatchObject({ codec: "av1", status: "ready" });
  const delivery = await run(...args, "--video-bitrate", "0.192M", "--x264-preset", "ultrafast", "--dry-run");
  if (delivery.code) throw new Error(delivery.err);
  expect(JSON.parse(delivery.out).plan[0].encoding).toEqual({
    targetVideoBitrateBps: 192_000, x264Preset: "ultrafast",
  });
  await expect(stat(outDir)).rejects.toMatchObject({ code: "ENOENT" });
}));

test.skipIf(!nativeAvailable)("batch bitrate and x264 preset reach a real MP4 and guard a revisioned resume", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "batch");
  await Bun.write(entry, fixture());
  const args = [entry, "--out-dir", outDir, "--renderer", "cpu", "--composition", "First",
    "--muted", "--revision", "Delivery-v1"];
  const options = ["--video-bitrate", "192k", "--x264-preset", "ultrafast"];
  const result = await run(...args, ...options);
  if (result.code) throw new Error(result.err);
  const [{out}] = JSON.parse(result.out).outputs;
  expect(probe(out).streams[0]).toMatchObject({codec_name: "h264", nb_frames: "3"});
  const bytes = Buffer.from(await Bun.file(out).arrayBuffer());
  const encoderOptions = bytes.toString("latin1");
  expect(encoderOptions).toContain("rc=abr");
  expect(encoderOptions).toContain("bitrate=192");
  expect(encoderOptions).toContain("cabac=0");
  const equivalent = await run(...args, "--skip-existing", "--verify-existing", "--video-bitrate", "0.192M", "--x264-preset", "ultrafast");
  if (equivalent.code) throw new Error(equivalent.err);
  expect(JSON.parse(equivalent.out).skipped[0].verification).toBe("mp4-packets");
  for (const change of [["--video-bitrate", "200k", "--x264-preset", "ultrafast"],
    ["--video-bitrate", "192k", "--x264-preset", "medium"], []]) {
    const refuses = await run(...args, "--skip-existing", "--verify-existing", ...change);
    expect(refuses.code).toBe(1);
    expect(refuses.err).toMatch(/revision/iu);
    expect(Buffer.from(await Bun.file(out).arrayBuffer())).toEqual(bytes);
  }
}), 30_000);

test("batch audio bitrate preflights mixed formats before rendering", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "batch");
  await Bun.write(entry, fixture());
  const args = [entry, "--out-dir", outDir, "--engine", join(dir, "no-engine"), "--composition", "First"];
  for (const [message, ...flags] of [
    ["Batch output for Second: --audio-bitrate requires compressed audio", "--composition", "Second", "--audio-bitrate", "64k"],
    ["requires compressed audio", "--audio-bitrate", "64k", "--muted"],
    ["requires 8k to 512k", "--audio-bitrate", "513k"],
    ["MP3 requires a standard", "--codec", "mp3", "--audio-bitrate", "65k"],
  ]) {
    const result = await run(...args, ...flags);
    expect(result.code).toBe(1);
    expect(result.err).toContain(message!);
  }
  const plan = await run(...args, "--audio-bitrate", "0.064M", "--dry-run");
  if (plan.code) throw new Error(plan.err);
  expect(JSON.parse(plan.out).plan[0].encoding).toEqual({targetAudioBitrateBps: 64_000});
  await expect(stat(outDir)).rejects.toMatchObject({code: "ENOENT"});
}));

test.skipIf(!nativeAvailable)("batch audio bitrate reaches an actual MP3 and is stamped in revisioned MP4s", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx");
  await Bun.write(entry, fixture());
  const args = [entry, "--renderer", "cpu", "--composition", "First"];
  const mp3 = await run(...args, "--out-dir", join(dir,"mp3"), "--codec", "mp3", "--audio-bitrate", "64k");
  if (mp3.code) throw new Error(mp3.err);
  const [{out: sound}] = JSON.parse(mp3.out).outputs;
  expect(probe(sound, true).streams[0]).toMatchObject({codec_name: "mp3", bit_rate: "64000"});
  const mp4Args = [...args, "--out-dir", join(dir, "mp4"), "--revision", "Sound-v1", "--enforce-audio-track"];
  const mp4 = await run(...mp4Args, "--audio-bitrate", "64k");
  if (mp4.code) throw new Error(mp4.err);
  const [{out: video}] = JSON.parse(mp4.out).outputs;
  expect(probe(video).streams.map((stream: {codec_name: string}) => stream.codec_name)).toEqual(["h264", "aac"]);
  const same = await run(...mp4Args, "--skip-existing", "--verify-existing", "--audio-bitrate", "64000");
  if (same.code) throw new Error(same.err);
  expect(JSON.parse(same.out).skipped[0].verification).toBe("mp4-packets");
  const before = Buffer.from(await Bun.file(video).arrayBuffer());
  const different = await run(...mp4Args, "--skip-existing", "--verify-existing", "--audio-bitrate", "96k");
  expect(different.code).toBe(1);
  expect(different.err).toMatch(/revision/iu);
  expect(Buffer.from(await Bun.file(video).arrayBuffer())).toEqual(before);
}), 30_000);

test.skipIf(!nativeAvailable)("batch encodes H.264 4:4:4 with odd dimensions and respects explicit 4:2:0 on resume", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "batch"), output = join(outDir, "First.mp4");
  await Bun.write(entry, `
    import { Composition } from "rendrix";
    const Scene = () => <div style={{ background: "red", width: 65, height: 65 }} />;
    export const root = () => <Composition id="First" component={Scene} width={64} height={64} fps={25}
      durationInFrames={3} calculateMetadata={() => ({ defaultPixelFormat: "yuv444p" })}/>;
  `);
  const args = [entry, "--out-dir", outDir, "--renderer", "cpu", "--muted", "--crf", "18"];
  const result = await run(...args, "--pixel-format", "yuv444p", "--width", "65", "--height", "65");
  if (result.code) throw new Error(result.err);
  expect(probe(output).streams[0]).toMatchObject({ codec_name: "h264", pix_fmt: "yuv444p", width:65, height:65, nb_frames:"3" });
  // Make dimensions identical to isolate the format check on resume.
  const otherArgs = [entry, "--out-dir", join(dir, "even"), ...args.slice(3)];
  const even = await run(...otherArgs, "--pixel-format", "yuv420p");
  if (even.code) throw new Error(even.err);
  const evenFile = join(dir, "even", "First.mp4");
  expect(probe(evenFile).streams[0].pix_fmt).toBe("yuv420p");
  const matching = await run(...otherArgs, "--pixel-format", "yuv420p", "--skip-existing", "--verify-existing");
  if (matching.code) throw new Error(matching.err);
  expect(JSON.parse(matching.out).skipped[0]?.verification).toBe("mp4-packets");
  const before = Buffer.from(await Bun.file(evenFile).arrayBuffer());
  const inherited = await run(...otherArgs, "--skip-existing", "--verify-existing");
  expect(inherited.code).toBe(1);
  expect(inherited.err).toContain("Expected MP4 pixel format yuv444p, found yuv420p");
  expect(Buffer.from(await Bun.file(evenFile).arrayBuffer())).toEqual(before);
  console.log("Verified batch CLI encodes and resumes explicit H.264 pixel formats");
}), 30_000);

test.skipIf(!nativeAvailable || (appleEncoders !== undefined && !appleEncoders.split(/\s+/u).includes("libaom-av1")))(
  "batch encodes AV1 10-bit with its explicit draft preset and CRF", () => workspace(async dir => {
    const entry = join(dir, "entry.tsx"), outDir = join(dir, "batch");
    await Bun.write(entry, fixture());
    const result = await run(entry, "--out-dir", outDir, "--renderer", "cpu", "--muted", "--composition", "First",
      "--codec", "av1", "--pixel-format", "yuv420p10le", "--crf", "55", "--av1-preset", "draft");
    if (result.code) throw new Error(result.err);
    expect(probe(join(outDir, "第一章.mp4")).streams[0]).toMatchObject({ codec_name:"av1", pix_fmt:"yuv420p10le", nb_frames:"3" });
    console.log("Verified batch CLI encodes actual AV1 10-bit");
  }), 30_000);

test("batch previews a shared range on each resolved clock and preflights even the last selected scene", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "review");
  await Bun.write(entry, fixture());
  const args = [entry, "--out-dir", outDir, "--composition", "Second", "--composition", "First",
    "--engine", join(dir, "no-engine")];
  const open = await run(...args, "--frames", "2-", "--dry-run");
  if (open.code) throw new Error(open.err);
  expect(JSON.parse(open.out).plan.map((p: { id: string; frames: number; durationSeconds: number; sourceRange: object }) =>
    [p.id, p.frames, p.durationSeconds, p.sourceRange])).toEqual([
    ["Second", 4, 4 / 12, { startFrame: 2, endFrameExclusive: 6 }],
    ["First", 1, 1 / 12, { startFrame: 2, endFrameExclusive: 3 }],
  ]);
  const count = await run(...args, "--frames", "2", "--dry-run");
  if (count.code) throw new Error(count.err);
  expect(JSON.parse(count.out).plan.map((p: { sourceRange: object }) => p.sourceRange)).toEqual([
    { startFrame: 0, endFrameExclusive: 2 }, { startFrame: 0, endFrameExclusive: 2 },
  ]);
  const invalid = await run(...args, "--frames", "1-3");
  expect(invalid.code).toBe(1);
  expect(invalid.err).toContain("Batch frame range for First");
  expect(invalid.err).not.toContain("batch complete");
  const disjoint = await run(...args, "--frames", "2-,0-0", "--dry-run");
  if (disjoint.code) throw new Error(disjoint.err);
  expect(JSON.parse(disjoint.out).plan.map((p: { id: string; frames: number; durationSeconds: number; sourceRanges: object[] }) =>
    [p.id, p.frames, p.durationSeconds, p.sourceRanges])).toEqual([
    ["Second", 5, 5 / 12, [{startFrame: 0, endFrameExclusive: 1}, {startFrame: 2, endFrameExclusive: 6}]],
    ["First", 2, 2 / 12, [{startFrame: 0, endFrameExclusive: 1}, {startFrame: 2, endFrameExclusive: 3}]],
  ]);
  const invalidSecond = await run(...args, "--frames", "0-0,3-4");
  expect(invalidSecond.code).toBe(1);
  expect(invalidSecond.err).toContain("Batch frame range for First");
  expect(invalidSecond.err).not.toContain("batch complete");
  const overlap = await run(...args, "--frames", "0-2,1-1", "--dry-run");
  expect(overlap.code).toBe(1);
  expect(overlap.err).toContain("Frame ranges must not overlap");
  const gif = await run(...args, "--frames", "0-0,2-2", "--codec", "gif");
  expect(gif.code).toBe(1);
  expect(gif.err).toContain("Multiple video frame ranges require");
  await expect(planBatch({ input: entry, outDir, compositionIds: ["First"], startFrame: 1,
    frameRanges: [{ startFrame: 0, endFrame: 1 }] })).rejects.toThrow("not both");
  await expect(stat(outDir)).rejects.toMatchObject({ code: "ENOENT" });
}));

test.skipIf(!nativeAvailable)("batch range exports matching single-render source frames and a trimmed WAV", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "review"), single = join(dir, "single.mp4");
  await Bun.write(entry, fixture(true));
  const batch = await run(entry, "--out-dir", outDir, "--renderer", "cpu", "--remotion-entry", "--frames", "1-2",
    "--composition", "First", "--composition", "Second");
  if (batch.code) throw new Error(batch.err);
  const mp4 = join(outDir, "第一章.mp4"), wav = join(outDir, "音声.wav");
  expect(JSON.parse(batch.out).outputs).toEqual([
    { id: "First", out: mp4, frames: 2, codec: "h264" }, { id: "Second", out: wav, frames: 2, codec: "wav" },
  ]);
  const control = Bun.spawnSync([process.execPath, cli, "render", entry, "First", "--out", single,
    "--renderer", "cpu", "--remotion-entry", "--frames", "1-2"], { env: process.env, stderr: "pipe" });
  if (!control.success) throw new Error(control.stderr.toString());
  const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
  const pixels = (file: string) => {
    const r = Bun.spawnSync([ffmpeg, "-v", "error", "-i", file, "-map", "0:v:0", "-f", "framemd5", "-"]);
    if (!r.success) throw new Error(r.stderr.toString());
    return r.stdout.toString().split("\n").filter(l => /^\d/u.test(l));
  };
  const frames = pixels(mp4);
  expect(frames).toHaveLength(2);
  expect(frames).toEqual(pixels(single));
  expect(frames[0]!.split(",").at(-1)).not.toBe(frames[1]!.split(",").at(-1));
  expect(probe(mp4).streams[0]).toMatchObject({ codec_name: "h264", nb_frames: "2" });
  expect(Number(probe(wav).format.duration)).toBeCloseTo(2 / 12, 5);
}), 30_000);

test("existing file is reported but not trusted, skipped, or overwritten", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "batch");
  await Bun.write(entry, `
    import { Composition } from "rendrix";
    const cfg={component:()=>null,width:64,height:64,fps:12,durationInFrames:3};
    export const root=()=> <>
      <Composition id="First" {...cfg} calculateMetadata={()=>({defaultOutName:"第一章"})}/>
      <Composition id="Second" {...cfg} calculateMetadata={()=>({defaultCodec:"wav"})}/>
    </>;
  `);
  await mkdir(outDir);
  const out = join(outDir, "第一章.mp4");
  await Bun.write(out, "This is not a playable video.");
  const options = { input: entry, outDir, compositionIds: ["First", "Second"], engine: join(dir, "no-engine") };
  const plan = await planBatch(options);
  expect(plan.map(p => [p.id, p.status])).toEqual([["First", "exists"], ["Second", "ready"]]);
  await expect(renderBatch(options)).rejects.toThrow("Batch output already exists");
  await expect(planBatch({ ...options, compositionIds: ["Second"], scale: 2 })).rejects.toThrow("Audio-only");
  expect(await Bun.file(out).text()).toBe("This is not a playable video.");
  expect(await readdir(outDir)).toEqual(["第一章.mp4"]);
}));

test("muted batch preflights audio-only outputs and exposes mute in the plan", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "silent");
  await Bun.write(entry, fixture());
  const config = { input: entry, outDir, engine: join(dir, "no-engine"), muted: true };
  await expect(renderBatch({ ...config, compositionIds: ["First", "Second"] }))
    .rejects.toThrow("Batch --muted cannot export audio-only composition Second");
  const args = [entry, "--out-dir", outDir, "--muted", "--dry-run", "--composition", "First", "--composition", "Second"];
  const invalid = await run(...args);
  expect(invalid.code).toBe(1);
  expect(invalid.err).toContain("Batch --muted cannot export audio-only composition Second");
  const plan = await run(...args, "--codec", "h264", "--frames", "1-");
  if (plan.code) throw new Error(plan.err);
  expect(JSON.parse(plan.out).plan.map((p: { id: string; muted: true; frames: number }) => [p.id, p.muted, p.frames]))
    .toEqual([["First", true, 2], ["Second", true, 5]]);
  await expect(stat(outDir)).rejects.toMatchObject({ code: "ENOENT" });
}));

test.skipIf(!nativeAvailable)("muted review clips retain source pixels and timing but omit an actual soundtrack", () => workspace(async dir => {
  const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
  const wav = join(dir, "narration.wav"), entry = join(dir, "entry.tsx");
  const fixtureAudio = Bun.spawnSync([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=0.5",
    "-c:a", "pcm_s16le", wav]);
  if (!fixtureAudio.success) throw new Error(fixtureAudio.stderr.toString());
  await Bun.write(entry, `
    import { AudioClip, Composition, useCurrentFrame } from "rendrix";
    const Scene = ({color}) => <div style={{background:color,width:64,height:64}}>
      <div style={{width:useCurrentFrame()*10,height:64,background:"white"}}/>
      <AudioClip src="narration.wav" durationInFrames={6}/>
    </div>;
    const cfg = {component:Scene,width:64,height:64,fps:12,durationInFrames:6};
    export const root = () => <>
      <Composition id="Asuka" {...cfg} defaultProps={{color:"red"}}/>
      <Composition id="Hakuho" {...cfg} defaultProps={{color:"blue"}}/>
    </>;
  `);
  const audible = join(dir, "audible"), silent = join(dir, "silent");
  const shared = [entry, "--frames", "1-4", "--renderer", "cpu"];
  for (const report of [await run(...shared, "--out-dir", audible), await run(...shared, "--out-dir", silent, "--muted")]) {
    if (report.code) throw new Error(report.err);
    expect(JSON.parse(report.out).outputs.map((p: { id: string; frames: number }) => [p.id, p.frames]))
      .toEqual([["Asuka", 4], ["Hakuho", 4]]);
  }
  const pixels = (file: string) => {
    const r = Bun.spawnSync([ffmpeg, "-v", "error", "-i", file, "-map", "0:v:0", "-f", "framemd5", "-"]);
    if (!r.success) throw new Error(r.stderr.toString());
    return r.stdout.toString().split("\n").filter(l => /^\d/u.test(l));
  };
  for (const name of ["Asuka.mp4", "Hakuho.mp4"]) {
    const a = join(audible, name), b = join(silent, name);
    expect(probe(a).streams.map((s: { codec_type: string }) => s.codec_type)).toEqual(["video", "audio"]);
    expect(probe(b).streams.map((s: { codec_type: string }) => s.codec_type)).toEqual(["video"]);
    expect(pixels(b)).toHaveLength(4);
    expect(pixels(b)).toEqual(pixels(a));
    expect(Number(probe(b).format.duration)).toBeCloseTo(4 / 12, 3);
  }
}), 30_000);

test.skipIf(!nativeAvailable)("disjoint batch exports the original source frames and exact PCM slices on one packed clock", () => workspace(async dir => {
  const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
  const entry = join(dir, "entry.tsx"), wav = join(dir, "source.wav"), outDir = join(dir, "cuts"), fullDir = join(dir, "full");
  const n = 4000; // Samples per source frame at 48 kHz and 12 fps.
  const stereo = 4;
  const source = Buffer.alloc(44 + 8 * n * stereo);
  source.write("RIFF", 0); source.writeUInt32LE(source.length - 8, 4);
  source.write("WAVEfmt ", 8); source.writeUInt32LE(16, 16); source.writeUInt16LE(1, 20);
  source.writeUInt16LE(2, 22); source.writeUInt32LE(48000, 24); source.writeUInt32LE(48000 * stereo, 28);
  source.writeUInt16LE(stereo, 32); source.writeUInt16LE(16, 34);
  source.write("data", 36); source.writeUInt32LE(source.length - 44, 40);
  for (let i = 0; i < n * 8; i++) {
    const value = (Math.floor(i / n) + 1) * 500 + i % 103;
    source.writeInt16LE(value, 44 + i * stereo);
    source.writeInt16LE(-value + 20, 46 + i * stereo);
  }
  await Bun.write(wav, source);
  await Bun.write(entry, `
    import { AudioClip, Composition, useCurrentFrame } from "rendrix";
    const C=()=>{const f=useCurrentFrame(); return <div style={{width:64,height:64,background:f%2?"#046":"#842"}}>
      <div style={{width:8*f,height:64,background:"white"}}/><AudioClip src="source.wav" durationInFrames={8}/>
    </div>;};
    const cfg={component:C,width:64,height:64,fps:12};
    export const root=()=> <>
      <Composition id="Visual" {...cfg} durationInFrames={8} />
      <Composition id="Audio" {...cfg} durationInFrames={7} calculateMetadata={()=>({defaultCodec:"wav"})} />
    </>;
  `);
  const full = await run(entry, "--out-dir", fullDir, "--renderer", "cpu", "--composition", "Visual");
  if (full.code) throw new Error(full.err);
  const cuts = await run(entry, "--out-dir", outDir, "--renderer", "cpu", "--frames", "5-,1-2");
  if (cuts.code) throw new Error(cuts.err);
  const visual = join(outDir, "Visual.mp4"), audio = join(outDir, "Audio.wav");
  expect(JSON.parse(cuts.out).outputs).toEqual([
    { id:"Visual", out:visual, codec:"h264", frames:5 }, { id:"Audio", out:audio, codec:"wav", frames:4 },
  ]);
  const decode = (file: string, ...args: string[]) => {
    const result = Bun.spawnSync([ffmpeg, "-v", "error", "-i", file, ...args, "-"]);
    if (!result.success) throw new Error(result.stderr.toString());
    return result.stdout;
  };
  // Read the encoded frame marker in the center of each cell. Lossy H.264
  // can change exact pixels at a new cut even when the source frame is right.
  const sourceMarkers = (file: string) => {
    const gray = decode(file, "-map", "0:v:0", "-pix_fmt", "gray", "-f", "rawvideo");
    expect(gray.length % 4096).toBe(0);
    return Array.from({length: gray.length / 4096}, (_, outFrame) =>
      Array.from({length: 8}, (_, cell) => Number(gray[outFrame*4096 + 32*64 + cell*8 + 4]! > 200))
        .reduce((sum, bit) => sum + bit, 0));
  };
  expect(sourceMarkers(join(fullDir, "Visual.mp4"))).toEqual([0,1,2,3,4,5,6,7]);
  expect(sourceMarkers(visual)).toEqual([1,2,5,6,7]);
  expect(Number(probe(visual).format.duration)).toBeCloseTo(5 / 12, 3);
  const pcm = decode(audio, "-map", "0:a:0", "-c:a", "pcm_s16le", "-f", "s16le");
  expect(Buffer.from(pcm)).toEqual(Buffer.concat([1,2,5,6].map(i => source.subarray(44 + n*stereo*i, 44 + n*stereo*(i+1)))));
}), 30_000);

test("parallel batch requires an explicit CPU renderer and validates its bound before discovery", () => workspace(async dir => {
  const input = join(dir, "missing.tsx"), outDir = join(dir, "unused");
  const options = { input, outDir };
  await expect(planBatch({ ...options, renderer: "cpu", concurrency: 3 as 2 })).rejects.toThrow("concurrency must be 1 or 2");
  await expect(planBatch({ ...options, concurrency: 2 })).rejects.toThrow("requires renderer cpu");
  const invalid = await run(input, "--out-dir", outDir, "--renderer", "cpu", "--concurrency", "2.0");
  expect(invalid.code).toBe(1);
  expect(invalid.err).toContain("--concurrency must be 1 or 2");
  const entry = join(dir, "entry.tsx");
  await Bun.write(entry, fixture() + "\nexport const plugins = [];");
  await expect(planBatch({ input: entry, outDir, renderer: "cpu", concurrency: 2 })).rejects.toThrow("does not support entry plugins");
  await expect(stat(outDir)).rejects.toMatchObject({ code: "ENOENT" });
}));

test.skipIf(!nativeAvailable)("two CPU workers preserve selection order and each decoded scoped video's pixels and audio", () => workspace(async dir => {
  const input = join(dir, "parallel.tsx"), cue = join(dir, "cue.wav");
  const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
  const tone = Bun.spawnSync([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=620:sample_rate=48000:duration=1",
    "-ac", "2", "-c:a", "pcm_s16le", cue]);
  if (!tone.success) throw new Error(tone.stderr.toString());
  await Bun.write(input, `
    import { Audio, Composition, registerRoot, staticFile, useCurrentFrame } from "remotion";
    const C = ({ color, volume }) => {
      const frame = useCurrentFrame();
      return <div style={{ width:64,height:64,background:color }}><div style={{width:frame+1,height:8,background:"white"}}/><Audio src={staticFile("cue.wav")} volume={volume}/></div>;
    };
    const cfg = { component:C,width:64,height:64,fps:12,durationInFrames:12 };
    registerRoot(() => <><Composition id="Red" {...cfg} defaultProps={{color:"red",volume:0.5}}/><Composition id="Blue" {...cfg} defaultProps={{color:"blue",volume:0.25}}/></>);
  `);
  const common = [input, "--renderer", "cpu", "--remotion-entry", "--public-dir", dir, "--composition", "Blue", "--composition", "Red"];
  const reference = await run(...common, "--out-dir", join(dir, "serial"));
  const parallel = await run(...common, "--out-dir", join(dir, "parallel"), "--concurrency", "2", "--progress");
  if (reference.code || parallel.code) throw new Error(reference.err + "\n" + parallel.err);
  const expected = JSON.parse(reference.out).outputs as { out: string; id: string }[];
  const actual = JSON.parse(parallel.out).outputs as typeof expected;
  expect(actual.map(({ id }) => id)).toEqual(["Blue", "Red"]);
  const hashes = (path: string) => {
    const decoded = Bun.spawnSync([ffmpeg, "-v", "error", "-i", path, "-map", "0:v:0", "-map", "0:a:0", "-f", "streamhash", "-hash", "sha256", "-"]);
    if (!decoded.success) throw new Error(decoded.stderr.toString());
    return decoded.stdout.toString();
  };
  expect(actual.map(({ out }) => hashes(out))).toEqual(expected.map(({ out }) => hashes(out)));
  expect(hashes(actual[0]!.out)).not.toBe(hashes(actual[1]!.out));
  for (const row of actual) {
    expect(probe(row.out).streams.map((stream: { codec_name: string }) => stream.codec_name)).toEqual(["h264", "aac"]);
    expect(parallel.err).toContain(`batch progress {"id":"${row.id}","completedFrames":12`);
  }
}), 40_000);

test.skipIf(!nativeAvailable || process.platform !== "linux")(
  "a failing parallel export reaps its stalled sibling and starts no new output", () => workspace(async dir => {
    const input = join(dir, "parallel-failure.tsx"), outDir = join(dir, "out");
    const wrapper = join(dir, "ffprobe.sh"), marker = join(dir, "probe.pid"), real = Bun.which(ffprobe)!;
    await Bun.write(wrapper, `#!/bin/sh
case "$*" in
  *Hold*.partial.mp4*) printf '%s\\n' "$$" > "${marker}"; exec sleep 60;;
  *) exec "${real}" "$@";;
esac
`);
    await chmod(wrapper, 0o755);
    await Bun.write(input, `
      import { Composition } from "rendrix";
      import { existsSync } from "node:fs";
      const marker = ${JSON.stringify(marker)};
      function Scene() { return <div style={{ width:64,height:64,background:"navy" }}/>; }
      function Fail() { if (existsSync(marker)) throw new Error("deliberate sibling failure"); return <Scene/>; }
      function Last() { throw new Error("last composition should never start"); }
      const cfg = { width:64,height:64,fps:12,durationInFrames:3 };
      export const root = () => <><Composition id="Keep" {...cfg} component={Scene}/><Composition id="Hold" {...cfg} component={Scene}/>
        <Composition id="Fail" {...cfg} component={Fail} durationInFrames={1200}/><Composition id="Last" {...cfg} component={Last}/></>;
    `);
    const keep = await run(input, "--out-dir", outDir, "--renderer", "cpu", "--composition", "Keep");
    if (keep.code) throw new Error(keep.err);
    const child = Bun.spawn([process.execPath, cli, "render-batch", input, "--out-dir", outDir, "--renderer", "cpu",
      "--concurrency", "2", "--skip-existing", "--timeout-ms", "7000"], {
      stdout: "pipe", stderr: "pipe", env: { ...process.env, RENDRIX_FFPROBE: wrapper },
    });
    const [err, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    expect(code).toBe(1);
    expect(err).toContain("Batch stopped at Fail. deliberate sibling failure");
    expect(err).not.toContain("last composition should never start");
    expect(await readdir(outDir)).toEqual(["Keep.mp4"]);
    expect(probe(join(outDir, "Keep.mp4")).streams[0]).toMatchObject({ codec_name: "h264", nb_frames: "3" });
    const pid = Number((await Bun.file(marker).text()).trim());
    expect(pid).toBeGreaterThan(1);
    expect(() => process.kill(pid, 0)).toThrow();
  }), 20_000,
);

test("batch cuts resolve different intervals per composition before any output", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "batch"), cuts = join(dir, "切り出し.json");
  await Bun.write(entry, fixture());
  await Bun.write(cuts, JSON.stringify([
    { id: "First", ranges: [{ startFrame: 2 }, { startFrame: 0, endFrame: 1 }] },
    { id: "Second", ranges: [{ startFrame: 3, endFrame: 4 }] },
  ]));
  const args = [entry, "--out-dir", outDir, "--codec", "h264", "--cuts", cuts,
    "--composition", "First", "--composition", "Second", "--composition", "Last"];
  const result = await run(...args, "--dry-run");
  if (result.code) throw new Error(result.err);
  expect((JSON.parse(result.out).plan as BatchPlannedExport[]).map(({ id, frames, sourceRange, sourceRanges }) =>
    ({ id, frames, ...(sourceRange ? { sourceRange } : {}), ...(sourceRanges ? { sourceRanges } : {}) }))).toEqual([
      { id: "First", frames: 2, sourceRanges: [{ startFrame: 0, endFrameExclusive: 1 }, { startFrame: 2, endFrameExclusive: 3 }] },
      { id: "Second", frames: 1, sourceRange: { startFrame: 3, endFrameExclusive: 4 } },
      { id: "Last", frames: 3 },
    ]);
  const only = await run(entry, "--out-dir", outDir, "--dry-run", "--cuts", cuts, "--composition", "Second");
  expect(only.code).toBe(0);
  expect(JSON.parse(only.out).plan.map((item: { id: string }) => item.id)).toEqual(["Second"]);
  expect((await run(...args, "--frames", "1")).err).toContain("Choose either --frames or --cuts");
  for (const [value, message] of [
    [[{ id: "Unknown", ranges: [{ startFrame: 0 }] }], "Unknown composition in batch cuts: Unknown"],
    [[{ id: "First", ranges: [{ startFrame: 0 }] }, { id: "First", ranges: [{ startFrame: 1 }] }], "Duplicate batch composition cut: First"],
    [[{ id: "Second", ranges: [{ startFrame: 1, endFrame: null }] }], "Invalid source frame range for Second"],
    [[{ id: "Second", ranges: [{ startFrame: 0, endFrame: 4 }, { startFrame: 3 }] }], "Frame ranges must not overlap"],
    [[{ id: "Second", ranges: [{ startFrame: 0, endFrame: 7 }] }], "Batch frame range for Second"],
  ] as const) {
    await Bun.write(cuts, JSON.stringify(value));
    const invalid = await run(...args);
    expect(invalid.code).toBe(1);
    expect(invalid.out).toBe("");
    expect(invalid.err).toContain(message);
  }
  expect(await stat(outDir).catch(() => null)).toBeNull();
}), 30_000);

test.skipIf(!nativeAvailable)("batch cuts render the same selected frames as standalone exports", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "batch");
  await Bun.write(entry, fixture());
  const firstRanges = [{ startFrame: 0, endFrame: 1 }, { startFrame: 2, endFrame: 3 }];
  const lastRanges = [{ startFrame: 1, endFrame: 3 }];
  const outputs = await renderBatch({ input: entry, outDir, renderer: "cpu", engine, muted: true,
    compositionIds: ["First", "Last"], compositionRanges: [
      { id: "First", ranges: firstRanges }, { id: "Last", ranges: lastRanges },
    ] });
  expect(outputs.map(({ id, frames }) => [id, frames])).toEqual([["First", 2], ["Last", 2]]);
  for (const [index, ranges] of [firstRanges, lastRanges].entries()) {
    const { out, id } = outputs[index]!;
    const single = join(dir, id + ".mp4");
    const standaloneEntry = join(dir, id + ".tsx");
    await Bun.write(standaloneEntry, fixture());
    await render({ input: standaloneEntry, out: single, composition: id, engine, renderer: "cpu", muted: true,
      ...(ranges.length === 1 ? ranges[0]! : { frameRanges: ranges }) });
    expect(probe(out).streams[0]).toMatchObject({ codec_name: "h264", nb_frames: "2" });
    const picture = (path: string) => {
      const result = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error",
        "-i", path, "-an", "-f", "framemd5", "-"]);
      if (!result.success) throw new Error(result.stderr.toString());
      return result.stdout.toString().split("\n").filter(line => /^0,/.test(line));
    };
    expect(picture(out)).toHaveLength(2);
    expect(picture(out)).toEqual(picture(single));
  }
}), 30_000);


test("batch chapter manifest maps source markers through each cut at preflight", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "chaptered"), manifest = join(dir, "章.json"), cuts = join(dir, "cuts.json");
  await Bun.write(entry, fixture());
  await Bun.write(cuts, JSON.stringify([{ id: "First", ranges: [{ startFrame: 0, endFrame: 1 }, { startFrame: 2 }] }]));
  const chapterSets = [
    { id: "First", chapters: [{startFrame: 0, title: "冒頭"}, {startFrame: 2, title: "後半"}] },
    { id: "Last", chapters: [{startFrame: 0, title: "最後"}] },
  ];
  await Bun.write(manifest, JSON.stringify(chapterSets));
  const args = [entry, "--out-dir", outDir, "--chapter-manifest", manifest, "--cuts", cuts,
    "--composition", "First", "--composition", "Last"];
  const good = await run(...args, "--dry-run");
  if (good.code) throw new Error(good.err);
  expect(JSON.parse(good.out).plan.map((item: BatchPlannedExport) => item.chapters)).toEqual([
    [{ startFrame: 0, title: "冒頭" }, { startFrame: 1, title: "後半" }],
    [{ startFrame: 0, title: "最後" }],
  ]);
  const incompatible = await run(entry, "--out-dir", outDir, "--chapter-manifest", manifest, "--composition", "First", "--codec", "gif");
  expect(incompatible.err).toContain("Source chapters require MP4 video output");
  await Bun.write(manifest, JSON.stringify([chapterSets[0], { id: "Last",
    chapters: [{startFrame: 0, title: "冒頭"}, {startFrame: 3, title: "場外"}] }]));
  const invalid = await run(...args);
  expect(invalid.code).toBe(1);
  expect(invalid.err).toContain("Batch output for Last: Invalid source chapter 2");
  expect(await stat(outDir).catch(() => null)).toBeNull();
  await Bun.write(manifest, JSON.stringify([chapterSets[0], chapterSets[0]]));
  expect((await run(...args, "--dry-run")).err).toContain("Duplicate batch chapter set: First");
  await Bun.write(manifest, JSON.stringify([{ id: "Missing", chapters: chapterSets[0]!.chapters }]));
  expect((await run(...args, "--dry-run")).err).toContain("Unknown composition in batch chapters: Missing");
}), 30_000);

test.skipIf(!nativeAvailable)("chaptered batch export retains packed picture and verifies existing chapter titles and timing", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "batch");
  await Bun.write(entry, fixture());
  const cut = { id: "First", ranges: [{ startFrame: 0, endFrame: 1 }, { startFrame: 2, endFrame: 3 }] };
  const chapters = [{ startFrame: 0, title: "総論" }, { startFrame: 2, title: "復習＝問題 #1" }];
  const opts = { input: entry, outDir, renderer: "cpu" as const, engine, muted: true,
    compositionIds: ["First"], compositionRanges: [cut], compositionSourceChapters: [{ id: "First", chapters }], revision: "chapter-v1" };
  const out = (await renderBatch(opts))[0]!.out;
  const packetTest = (path: string) => {
    const result = Bun.spawnSync([ffprobe, "-v", "error", "-select_streams", "v:0",
      "-show_packets", "-show_chapters", "-show_data_hash", "sha256",
      "-show_entries", "packet=pts,duration,data_hash:chapter=start_time,end_time:chapter_tags=title", "-of", "json", path]);
    if (!result.success) throw new Error(result.stderr.toString());
    return JSON.parse(result.stdout.toString());
  };
  const plainEntry = join(dir, "plain.tsx"), plain = join(dir, "plain.mp4");
  await Bun.write(plainEntry, fixture());
  await render({ input: plainEntry, out: plain, engine, renderer: "cpu", muted: true, frameRanges: cut.ranges, composition: "First" });
  const info = packetTest(out);
  expect(info.packets).toHaveLength(2);
  expect(info.packets).toEqual(packetTest(plain).packets);
  expect(info.chapters.map((row: { tags: { title: string }, start_time: string }) => row.tags.title))
    .toEqual(chapters.map(({ title }) => title));
  expect(Number(info.chapters[1].start_time)).toBeCloseTo(1/12, 3);
  const resumeEntry = join(dir, "resume.tsx"), mismatchedEntry = join(dir, "mismatched.tsx");
  await Bun.write(resumeEntry, fixture());
  await Bun.write(mismatchedEntry, fixture());
  const resume = { ...opts, input: resumeEntry, skipExisting: true, verifyExisting: true };
  expect((await planBatch(resume))[0]!.verification).toBe("mp4-packets");
  const before = Bun.hash(await Bun.file(out).arrayBuffer());
  await expect(planBatch({ ...resume, input: mismatchedEntry, compositionSourceChapters: [{ id: "First", chapters:
    [{ startFrame: 0, title: "違う目次" }, chapters[1]!] }] })).rejects.toThrow("chapter 1 title or timing");
  expect(Bun.hash(await Bun.file(out).arrayBuffer())).toBe(before);
}), 30_000);


test("batch caption manifest preflights remapped cue counts and local files before writing", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "captioned"), manifest = join(dir, "字幕.json");
  await Bun.write(entry, fixture());
  await Bun.write(join(dir, "本文.srt"), "1\n00:00:00,010 --> 00:00:00,050\n冒頭\n\n2\n00:00:00,175 --> 00:00:00,230\n復習\n");
  await Bun.write(join(dir, "場外.srt"), "1\n00:00:00,500 --> 00:00:00,550\n範囲外\n");
  const first = { id:"First", tracks: [{ file: "本文.srt", language: "jpn" }] };
  await Bun.write(manifest, JSON.stringify([first]));
  const args = [entry, "--out-dir", outDir, "--caption-manifest", manifest,
    "--composition", "First", "--composition", "Last", "--frames", "0-0,2-2"];
  const plan = await run(...args, "--dry-run");
  if (plan.code) throw new Error(plan.err);
  expect(JSON.parse(plan.out).plan.map((job: BatchPlannedExport) => job.captions)).toEqual([[{ language: "jpn", cueCount: 2 }], undefined]);
  expect(plan.out).not.toContain("本文.srt");
  for (const [tracks, expected] of [
    [[{ file: "場外.srt", language: "jpn" }], "No captions are inside the retained render frames"],
    [[{ file: "http://example.invalid/demo.srt", language: "jpn" }], "requires one local SRT/WebVTT file"],
    [[{ file: "本文.srt", language: "jp" }], "ISO 639-2"],
  ] as const) {
    await Bun.write(manifest, JSON.stringify([first, { id: "Last", tracks }]));
    const bad = await run(...args);
    expect(bad.code).toBe(1);
    expect(bad.err).toContain(expected);
    expect(await stat(outDir).catch(() => null)).toBeNull();
  }
  await Bun.write(manifest, JSON.stringify([{ ...first, id: "Missing" }]));
  expect((await run(...args, "--dry-run")).err).toContain("Unknown composition in batch captions: Missing");
}), 30_000);

test.skipIf(!nativeAvailable)("batch captions preserve picture packets and verify existing text, timing and language", () => workspace(async dir => {
  const entry = join(dir, "batch.tsx"), outDir = join(dir, "video");
  const file = join(dir, "原稿.srt"), english = join(dir, "english.vtt");
  const ja = "1\n00:00:00,007 --> 00:00:00,070\n冒頭\n\n2\n00:00:00,190 --> 00:00:00,235\n復習\n";
  await Bun.write(entry, fixture());
  await Bun.write(file, ja);
  await Bun.write(english, "WEBVTT\n\n00:00:00.190 --> 00:00:00.235\nReview\n");
  const frameRanges = [{ startFrame: 0,endFrame: 1 }, { startFrame: 2,endFrame: 3 }];
  const request = { input: entry, outDir, renderer: "cpu" as const, engine, muted:true,
    compositionIds: ["First"], frameRanges, compositionCaptions: [{ id:"First",
      tracks: [{ file, language:"jpn" }, { file: english, language:"eng" }] }] };
  const out = (await renderBatch(request))[0]!.out;
  const { extractMp4Captions } = await import("rendrix/render");
  const subtitle = await extractMp4Captions({ input: out, track: 1 });
  expect(subtitle.track).toMatchObject({ language: "eng", isDefault: false });
  expect(subtitle.srt).toContain("00:00:00,107 --> 00:00:00,152");
  expect(subtitle.srt).toContain("Review");
  const plainEntry = join(dir, "plain.tsx"), plain = join(dir, "plain.mp4");
  await Bun.write(plainEntry, fixture());
  await render({ input: plainEntry, out: plain, engine, muted:true, renderer:"cpu", composition:"First", frameRanges });
  const packets = (path: string) => {
    const r = Bun.spawnSync([ffprobe, "-v", "error", "-select_streams", "v:0",
      "-show_packets", "-show_data_hash", "sha256", "-show_entries", "packet=pts,duration,data_hash", "-of", "json", path]);
    if (!r.success) throw new Error(r.stderr.toString());
    return JSON.parse(r.stdout.toString()).packets;
  };
  expect(packets(out)).toHaveLength(2);
  expect(packets(out)).toEqual(packets(plain));
  const resume = { ...request, skipExisting:true, verifyExisting:true };
  const sameEntry = join(dir, "same.tsx"), updatedEntry = join(dir, "updated.tsx");
  await Bun.write(sameEntry, fixture());
  await Bun.write(updatedEntry, fixture());
  expect((await planBatch({ ...resume, input: sameEntry }))[0]!.verification).toBe("mp4-packets");
  const before = Bun.hash(await Bun.file(out).arrayBuffer());
  await Bun.write(file, ja.replace("冒頭", "差し替え"));
  await expect(planBatch({ ...resume, input: updatedEntry })).rejects.toThrow("Existing MP4 subtitle text or timing does not match track 1");
  expect(Bun.hash(await Bun.file(out).arrayBuffer())).toBe(before);
}), 30_000);


function narrationWav(values: readonly number[]) {
  const sampleCount = values.length * 4_000;
  const wav = Buffer.alloc(44 + sampleCount * 4);
  wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(48_000, 24); wav.writeUInt32LE(192_000, 28);
  wav.writeUInt16LE(4, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36);
  wav.writeUInt32LE(sampleCount * 4, 40);
  for (let i = 0; i < sampleCount; i++) {
    const n = values[Math.floor(i / 4_000)]!;
    wav.writeInt16LE(n, 44 + i * 4); wav.writeInt16LE(n, 46 + i * 4);
  }
  return wav;
}

test("batch narration preflights WAV format and retained source coverage for all selected jobs", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "result"), manifest = join(dir, "朗読.json");
  await Bun.write(entry, fixture());
  await Bun.write(join(dir, "第一章.wav"), narrationWav([5_000, 0, -5_000]));
  await Bun.write(join(dir, "短い.wav"), narrationWav([1_000]));
  await Bun.write(join(dir, "壊れ.wav"), "not a WAVE file");
  const chosen = { id: "First", wav: "第一章.wav" };
  await Bun.write(manifest, JSON.stringify([chosen]));
  const args = [entry, "--out-dir", outDir, "--narration-manifest", manifest, "--frames", "2-2",
    "--composition", "First", "--composition", "Last"];
  const result = await run(...args, "--dry-run");
  if (result.code) throw new Error(result.err);
  const plan = JSON.parse(result.out).plan as BatchPlannedExport[];
  expect(plan[0]!.narration).toMatchObject({ sampleRate: 48_000, channels: 2, bitDepth: 16, sourceDurationSeconds: 0.25 });
  expect(plan[0]!.narration?.retainedSourceSeconds).toBeCloseTo(1 / 12, 10);
  expect(plan[1]!.narration).toBeUndefined();
  expect(result.out).not.toContain("第一章.wav");
  expect((await run(...args, "--muted")).err).toContain("without --muted");
  for (const [wav, message] of [
    ["短い.wav", "Narration WAV ends before any retained source frames"],
    ["壊れ.wav", "Narration requires a complete PCM16/PCM24 RIFF WAV"],
    ["https://example.invalid/bad.wav", "requires an id and a local .wav path"],
  ]) {
    await Bun.write(manifest, JSON.stringify([chosen, { id:"Last", wav }]));
    expect((await run(...args)).err).toContain(message!);
    expect(await stat(outDir).catch(() => null)).toBeNull();
  }
  await Bun.write(manifest, JSON.stringify([{ ...chosen, id: "Missing" }]));
  expect((await run(...args, "--dry-run")).err).toContain("Unknown composition in batch narration: Missing");
}), 30_000);

test.skipIf(!nativeAvailable)("batch narration uses each WAV on the uncut source clock and verifies an MP4 audio stream", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), wavOut = join(dir, "waves");
  const first = join(dir, "source-a.wav"), last = join(dir, "source-b.wav");
  await Bun.write(entry, fixture());
  await Bun.write(first, narrationWav([9_000, 18_000, -9_000]));
  await Bun.write(last, narrationWav([4_000, 16_000, -4_000]));
  const compositionNarration = [{ id: "First", wav: first }, { id: "Last", wav: last }];
  const batch = await renderBatch({ input: entry, outDir: wavOut, engine, renderer: "cpu", codec: "wav",
    compositionNarration, compositionIds: ["First", "Last"], frameRanges: [
      { startFrame: 0, endFrame: 1 }, { startFrame: 2, endFrame: 3 },
    ] });
  expect(batch.map(({frames}) => frames)).toEqual([2, 2]);
  for (const [index, { out }] of batch.entries()) {
    const audio = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", out, "-f", "s16le", "-"]);
    if (!audio.success) throw new Error(audio.stderr.toString());
    expect(audio.stdout.byteLength).toBe(8_000 * 4);
    const amplitude = index === 0 ? 9_000 : 4_000;
    expect(audio.stdout.readInt16LE(2_000 * 4)).toBe(amplitude);
    expect(audio.stdout.readInt16LE(6_000 * 4)).toBe(-amplitude);
  }
  const silentEntry = join(dir, "silent.tsx"), resumeEntry = join(dir, "resume.tsx"), mp4Out = join(dir, "video");
  await Bun.write(silentEntry, fixture());
  await Bun.write(resumeEntry, fixture());
  const { out: silent } = (await renderBatch({ input: silentEntry, outDir: mp4Out, engine, renderer: "cpu",
    compositionIds: ["First"], muted:true }))[0]!;
  const before = Bun.hash(await Bun.file(silent).arrayBuffer());
  await expect(planBatch({ input: resumeEntry, outDir: mp4Out, renderer: "cpu", compositionIds: ["First"],
    compositionNarration, skipExisting:true, verifyExisting:true })).rejects.toThrow("Expected an audio stream for the batch narration");
  expect(Bun.hash(await Bun.file(silent).arrayBuffer())).toBe(before);
  const videoEntry = join(dir, "narrated.tsx"), resumeVideo = join(dir, "resume-narrated.tsx");
  await Bun.write(videoEntry, fixture());
  await Bun.write(resumeVideo, fixture());
  const narrated = { input: videoEntry, outDir: join(dir, "narrated"), renderer: "cpu" as const, engine,
    compositionIds: ["First"], compositionNarration };
  const { out } = (await renderBatch(narrated))[0]!;
  expect(probe(out).streams.map((stream: { codec_name: string }) => stream.codec_name)).toEqual(["h264", "aac"]);
  const data = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", out,
    "-map", "0:a:0", "-f", "s16le", "-"]);
  if (!data.success) throw new Error(data.stderr.toString());
  expect(data.stdout.readInt16LE(2_000 * 4)).toBeGreaterThan(6_000);
  expect(data.stdout.readInt16LE(10_000 * 4)).toBeLessThan(-6_000);
  expect((await planBatch({ ...narrated, input: resumeVideo, skipExisting:true, verifyExisting:true }))[0]!.verification)
    .toBe("mp4-packets");
}), 30_000);

test("batch dry-run computes delayed WAV overlap on the original clock", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), manifest = join(dir, "narration.json"), outDir = join(dir, "out");
  await Bun.write(entry, fixture());
  await Bun.write(join(dir, "voice.wav"), narrationWav([8_000, 16_000, -8_000]));
  const writeManifest = (startFrame: unknown) =>
    Bun.write(manifest, JSON.stringify([{id:"First", wav:"voice.wav", startFrame}]));
  const args = [entry, "--out-dir", outDir, "--narration-manifest", manifest, "--composition", "First"];
  await writeManifest(1);
  const result = await run(...args, "--frames", "0-0,2-2", "--dry-run");
  if (result.code) throw new Error(result.err);
  const narration = JSON.parse(result.out).plan[0].narration;
  expect(narration.startFrame).toBe(1);
  expect(narration.retainedSourceSeconds).toBeCloseTo(1 / 12, 10);
  expect((await run(...args, "--frames", "0-0")).err).toContain("does not overlap any retained source frames");
  for (const bad of [-1, 0.5, "1", null, 2 ** 32]) {
    await writeManifest(bad);
    expect((await run(...args, "--dry-run")).err).toContain("startFrame must be a nonnegative source frame");
  }
  expect(await stat(outDir).catch(() => null)).toBeNull();
}), 30_000);

test.skipIf(!nativeAvailable)("delayed batch narration stays sample-aligned across disjoint cuts", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), wav = join(dir, "voice.wav");
  await Bun.write(entry, fixture());
  await Bun.write(wav, narrationWav([8_000, 16_000, -8_000]));
  const [{out}] = await renderBatch({input:entry, outDir:join(dir, "out"), engine,
    renderer:"cpu", codec:"wav", compositionIds:["First"],
    compositionNarration:[{id:"First", wav, startFrame:1}],
    frameRanges:[{startFrame:0, endFrame:1}, {startFrame:2, endFrame:3}]});
  const audio = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", out, "-f", "s16le", "-"]);
  if (!audio.success) throw new Error(audio.stderr.toString());
  expect(audio.stdout.byteLength).toBe(8_000 * 4);
  expect(audio.stdout.readInt16LE(2_000 * 4)).toBe(0);
  expect(audio.stdout.readInt16LE(6_000 * 4)).toBe(16_000);
}), 30_000);

const propsFixture = `
  import { Composition } from "rendrix";
  const Card = ({ tone }) => <div style={{ background: tone, width: 64, height: 64 }}/>;
  const metadata = ({props}) => ({durationInFrames: props.frames, defaultOutName: props.title});
  const defaults = { title: "既定", frames: 2, tone: "#ff0000" };
  export const root = () => <>
    <Composition id="First" component={Card} width={64} height={64} fps={12}
      durationInFrames={2} defaultProps={defaults} calculateMetadata={metadata}/>
    <Composition id="Last" component={Card} width={64} height={64} fps={12}
      durationInFrames={2} defaultProps={defaults} calculateMetadata={metadata}/>
  </>;
`;

test("batch props override shared values in dry-run and reject bad manifests before export", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), manifest = join(dir, "props.json"), outDir = join(dir, "out");
  await Bun.write(entry, propsFixture);
  const first = { id:"First", props:{title:"飛鳥", frames:3} };
  await Bun.write(manifest, JSON.stringify([first]));
  const args = [entry, "--out-dir", outDir, "--props", '{"title":"共通","frames":4}', "--props-manifest", manifest];
  const result = await run(...args, "--dry-run");
  if (result.code !== 0) throw new Error(result.err);
  const plan = JSON.parse(result.out).plan as BatchPlannedExport[];
  expect(plan.map(({out, frames}) => [out, frames])).toEqual([[join(outDir,"飛鳥.mp4"),3], [join(outDir,"共通.mp4"),4]]);
  for (const [data, expected] of [
    [[first, first], "Duplicate batch prop set: First"],
    [[first, {id:"Missing",props:{}}], "Unknown composition in batch props: Missing"],
    [[first, {id:"Last",props:[]}], "requires an id and a plain props object"],
    [[first, {id:"Last",props:null}], "requires an id and a plain props object"],
  ] as const) {
    await Bun.write(manifest, JSON.stringify(data));
    const bad = await run(...args);
    expect(bad.code).not.toBe(0);
    expect(bad.err).toContain(expected);
    expect(await stat(outDir).catch(() => null)).toBeNull();
  }
}), 30_000);

test.skipIf(!nativeAvailable)("batch CLI supplies composition props to native pixels and metadata", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), manifest = join(dir, "props.json"), outDir = join(dir, "out");
  await Bun.write(entry, propsFixture);
  await Bun.write(manifest, JSON.stringify([{id:"First",props:{title:"飛鳥",tone:"#0000ff",frames:3}}]));
  const result = await run(entry, "--out-dir", outDir, "--renderer", "cpu", "--engine", engine!,
    "--props", '{"title":"白鳳","tone":"#00ff00","frames":4}', "--props-manifest", manifest);
  if (result.code !== 0) throw new Error(result.err);
  const paths = [join(outDir,"飛鳥.mp4"), join(outDir,"白鳳.mp4")];
  for (const [i, path] of paths.entries()) {
    expect(Number(probe(path).streams[0].nb_frames)).toBe(3 + i);
    const raw = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", path,
      "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"]);
    if (!raw.success) throw new Error(raw.stderr.toString());
    const at = (32 * 64 + 32) * 3;
    expect(raw.stdout[at + (i === 0 ? 2 : 1)]!).toBeGreaterThan(220);
    expect(raw.stdout[at + (i === 0 ? 1 : 2)]!).toBeLessThan(30);
  }
}), 30_000);

test("batch sample rate rejects unsupported output combinations before rendering", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "samples");
  await Bun.write(entry, fixture());
  const args = [entry, "--out-dir", outDir, "--composition", "First"];
  expect((await run(...args, "--sample-rate", "22050")).err).toContain("requires 44100 or 48000");
  expect((await run(...args, "--sample-rate", "44100", "--codec", "vp9")).err).toContain("embedded PCM and Opus stay at 48000");
  expect((await run(...args, "--sample-rate", "48000", "--muted")).err).toContain("cannot be used with --muted");
  expect(await stat(outDir).catch(() => null)).toBeNull();
}));

test.skipIf(!nativeAvailable)("CLI batch sample rate overrides composition metadata and governs MP4 resume", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "audio"), manifest = join(dir, "narration.json");
  await Bun.write(entry, fixture().replace("default: return {", "default: return { defaultSampleRate: 48000,"));
  await Bun.write(join(dir, "voice.wav"), narrationWav([7_000, -5_000, 8_000]));
  await Bun.write(manifest, JSON.stringify([{ id: "First", wav: "voice.wav" }]));
  const args = [entry, "--out-dir", outDir, "--composition", "First", "--renderer", "cpu", "--narration-manifest", manifest];
  const result = await run(...args, "--sample-rate", "44100");
  if (result.code) throw new Error(result.err);
  const [{ out }] = JSON.parse(result.out).outputs;
  const audio = Bun.spawnSync([ffprobe, "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_name,sample_rate", "-of", "json", out]);
  if (!audio.success) throw new Error(audio.stderr.toString());
  expect(JSON.parse(audio.stdout.toString()).streams).toEqual([{ codec_name: "aac", sample_rate: "44100" }]);
  const before = Bun.hash(await Bun.file(out).arrayBuffer());
  const resume = await run(...args, "--sample-rate", "44100", "--skip-existing", "--verify-existing", "--dry-run");
  if (resume.code) throw new Error(resume.err);
  expect(JSON.parse(resume.out).plan[0].verification).toBe("mp4-packets");
  const mismatch = await run(...args, "--skip-existing", "--verify-existing", "--dry-run");
  expect(mismatch.code).not.toBe(0);
  expect(mismatch.err).toContain("Expected AAC audio at 48000 Hz");
  expect(Bun.hash(await Bun.file(out).arrayBuffer())).toBe(before);
}), 30_000);

test.skipIf(!nativeAvailable)("revision-stamped resume distinguishes same-length exports and leaves older files untouched", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), output = join(dir, "exports");
  const captionManifest = join(dir, "captions.json"), voiceManifest = join(dir, "voice.json");
  await Bun.write(entry, fixture());
  await Bun.write(join(dir, "captions.srt"), "1\n00:00:00,000 --> 00:00:00,150\n復習\n");
  await Bun.write(captionManifest, JSON.stringify([{ id: "First", tracks: [{ file: "captions.srt", language: "jpn" }] }]));
  await Bun.write(join(dir, "voice.wav"), narrationWav([2_000, 4_000, 6_000]));
  await Bun.write(voiceManifest, JSON.stringify([{ id: "First", wav: "voice.wav" }]));
  const args = [entry, "--out-dir", output, "--renderer", "cpu", "--composition", "First",
    "--caption-manifest", captionManifest, "--narration-manifest", voiceManifest];
  const verify = ["--skip-existing", "--verify-existing", "--engine", join(dir, "missing-engine")];
  expect((await run(...args, "--dry-run", "--revision", "invalid label")).err).toContain("Batch revision must be");
  const noMedia = [entry, "--out-dir", output, "--dry-run", "--revision", "lesson-v1", "--composition", "Second"];
  expect((await run(...noMedia)).err).toContain("Batch revision requires MP4 output");
  const built = await run(...args, "--revision", "lesson-v1", "--frames", "0-1");
  if (built.code !== 0) throw new Error(built.err);
  const [{out}] = JSON.parse(built.out).outputs as [{out: string}];
  const bytes = await Bun.file(out).bytes();
  expect(probe(out).streams.map((stream: { codec_name: string }) => stream.codec_name)).toEqual(["h264", "aac", "mov_text"]);
  const tag = Bun.spawnSync([ffprobe, "-v", "error", "-show_entries", "format_tags=comment", "-of", "json", out]);
  if (!tag.success) throw new Error(tag.stderr.toString());
  expect(JSON.parse(tag.stdout.toString()).format.tags.comment).toMatch(/^rendrix-batch-v1:[a-f0-9]{64}$/u);
  const same = await run(...args, "--revision", "lesson-v1", "--frames", "0-1", ...verify);
  if (same.code !== 0) throw new Error(same.err);
  expect(JSON.parse(same.out).skipped[0].verification).toBe("mp4-packets");
  const unsafe = await run(...args, "--revision", "lesson-v1", "--frames", "0-1", "--skip-existing");
  expect(unsafe.err).toContain("requires --verify-existing");
  for (const request of [
    ["--revision", "lesson-v2", "--frames", "0-1", "--props", '{"color":"blue"}'],
    ["--revision", "lesson-v1", "--frames", "1-2"],
  ]) {
    const refused = await run(...args, ...request, ...verify);
    expect(refused.code).not.toBe(0);
    expect(refused.err).toContain("Existing MP4 batch revision is missing or does not match");
    expect(await Bun.file(out).bytes()).toEqual(bytes);
  }
  const legacyDir = join(dir, "unstamped");
  const legacyArgs = [entry, "--out-dir", legacyDir, "--renderer", "cpu", "--composition", "First"];
  const legacy = await run(...legacyArgs);
  if (legacy.code !== 0) throw new Error(legacy.err);
  expect((await run(...legacyArgs, ...verify)).code).toBe(0);
  expect((await run(...legacyArgs, "--revision", "lesson-v1", ...verify)).err)
    .toContain("Existing MP4 batch revision is missing");
}), 30_000);

test("batch enforce audio preflights unsupported combinations before any export", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "batch-audio-track");
  await Bun.write(entry, fixture());
  const args = [entry, "--out-dir", outDir];
  const valid = await run(...args, "--composition", "First", "--enforce-audio-track", "--dry-run", "--engine", join(dir, "missing"));
  if (valid.code) throw new Error(valid.err);
  expect(JSON.parse(valid.out).plan[0].enforceAudioTrack).toBe(true);
  expect((await run(...args, "--enforce-audio-track", "--composition", "First", "--composition", "Second")).err)
    .toContain("Batch output for Second: --enforce-audio-track requires video output");
  expect((await run(...args, "--composition", "First", "--enforce-audio-track", "--codec", "gif")).err)
    .toContain("GIF cannot contain an audio track");
  expect((await run(...args, "--enforce-audio-track", "--muted")).err).toContain("cannot be used with --muted");
  expect((await run(...args, "--enforce-audio-track", "--skip-existing")).err).toContain("requires --verify-existing");
  expect(await stat(outDir).catch(() => null)).toBeNull();
}));

test.skipIf(!nativeAvailable)("batch enforce audio produces synchronized silence without replacing existing narration", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "batch-audio-track"), manifest = join(dir, "voice.json");
  await Bun.write(entry, fixture());
  await Bun.write(join(dir, "voice.wav"), narrationWav([7_000, -5_000, 8_000]));
  await Bun.write(manifest, JSON.stringify([{ id: "Last", wav: "voice.wav" }]));
  const args = [entry, "--out-dir", outDir, "--composition", "First", "--composition", "Last", "--renderer", "cpu",
    "--narration-manifest", manifest, "--sample-rate", "44100"];
  const initial = await run(...args);
  if (initial.code) throw new Error(initial.err);
  const [blank] = JSON.parse(initial.out).outputs;
  const before = await Bun.file(blank.out).bytes();
  expect(probe(blank.out).streams.map((s: {codec_name: string}) => s.codec_name)).toEqual(["h264"]);
  const verify = ["--skip-existing", "--verify-existing", "--enforce-audio-track"];
  const refused = await run(...args, ...verify);
  expect(refused.code).not.toBe(0);
  expect(refused.err).toContain("Expected an audio stream for --enforce-audio-track");
  expect(await Bun.file(blank.out).bytes()).toEqual(before);
  const enabledArgs = args.map(v => v === outDir ? join(dir, "enforced") : v);
  const built = await run(...enabledArgs, "--enforce-audio-track");
  if (built.code) throw new Error(built.err);
  const [silent, voiced] = JSON.parse(built.out).outputs;
  const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
  for (const output of [silent, voiced]) {
    const info = Bun.spawnSync([ffprobe, "-v", "error", "-select_streams", "a:0",
      "-show_entries", "stream=codec_name,sample_rate,channels,start_time,duration", "-of", "json", output.out]);
    if (!info.success) throw new Error(info.stderr.toString());
    expect(JSON.parse(info.stdout.toString()).streams).toEqual([
      { codec_name: "aac", sample_rate: "44100", channels: 2, start_time: "0.000000", duration: "0.250000" },
    ]);
    const decoded = Bun.spawnSync([ffmpeg, "-v", "error", "-i", output.out, "-map", "0:a:0", "-f", "s16le", "-"]);
    if (!decoded.success) throw new Error(decoded.stderr.toString());
    expect(decoded.stdout.length).toBeGreaterThan(0);
    expect(decoded.stdout.some(byte => byte !== 0)).toBe(output === voiced);
  }
  const resumed = await run(...enabledArgs, ...verify);
  if (resumed.code) throw new Error(resumed.err);
  expect(JSON.parse(resumed.out).skipped.map((s: {verification: string}) => s.verification)).toEqual(["mp4-packets", "mp4-packets"]);
  const short = join(dir, "short.mp4");
  const remux = Bun.spawnSync([ffmpeg, "-v", "error", "-i", silent.out, "-f", "lavfi", "-i",
    "anullsrc=r=44100:cl=stereo:d=0.1", "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "aac", short]);
  if (!remux.success) throw new Error(remux.stderr.toString());
  const shortBytes = await Bun.file(short).bytes();
  await Bun.write(silent.out, shortBytes);
  const truncated = await run(...enabledArgs, ...verify);
  expect(truncated.code).not.toBe(0);
  expect(truncated.err).toContain("Expected the enforced audio stream to span the video from time zero");
  expect(await Bun.file(silent.out).bytes()).toEqual(shortBytes);

}), 30_000);

function batchArtifactFixture() {
  return `
    import { Artifact, Composition, useCurrentFrame } from "rendrix";
    const Scene = ({name, fail}) => {
      const frame = useCurrentFrame();
      return <div style={{background:"red", width:64, height:64}}>
        {frame === 0 && name && <Artifact filename="lesson/note.txt" content={name + " 日本語"} />}
        {frame === 1 && fail && <Artifact filename="lesson" content="collides with a directory" />}
      </div>;
    };
    const timing = {width:64,height:64,durationInFrames:2,fps:10};
    export const root = () => <>
      <Composition id="One" {...timing} component={Scene} defaultProps={{name:"第一章"}} />
      <Composition id="Two" {...timing} component={Scene} defaultProps={{name:"第二章"}} />
      <Composition id="Empty" {...timing} component={Scene} />
    </>;
  `;
}

test("batch artifact dry run checks paths and media kinds without creating files", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "videos"), artifacts = join(dir, "sidecars");
  await Bun.write(entry, batchArtifactFixture());
  const args = [entry, "--out-dir", outDir, "--dry-run", "--engine", join(dir, "no-engine")];
  const plan = await run(...args, "--artifacts-dir", artifacts);
  if (plan.code) throw new Error(plan.err);
  expect(JSON.parse(plan.out).plan.map(({artifactsDir}: {artifactsDir: string}) => artifactsDir))
    .toEqual(["One.mp4","Two.mp4","Empty.mp4"].map(name => join(artifacts, name)));
  await expect(stat(outDir)).rejects.toMatchObject({code: "ENOENT"});
  await expect(stat(artifacts)).rejects.toMatchObject({code: "ENOENT"});
  await mkdir(artifacts);
  const cases = [
    [artifacts, "already exists"],
    [outDir, "must not overlap"],
    [dir, "must not overlap"],
    [join(outDir, "nested"), "ENOENT"],
    [join(dir, "new-sidecars"), "requires video output: One", "--codec", "wav"],
  ];
  for (const [root, message, ...flags] of cases) {
    const check = await run(...args, "--artifacts-dir", root!, ...flags);
    expect(check.code).toBe(1);
    expect(check.err).toContain(message!);
  }
  expect(await readdir(artifacts)).toEqual([]);
}));

test.skipIf(!nativeAvailable)("batch frame artifacts survive a later failed video and resume into a new directory", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "videos"), first = join(dir, "first-sidecars"), next = join(dir, "next-sidecars");
  const props = join(dir, "fail.json");
  await Bun.write(entry, batchArtifactFixture());
  await Bun.write(props, JSON.stringify([{id:"Two",props:{fail:true}}]));
  const args = [entry, "--out-dir", outDir, "--renderer", "cpu"];
  const failed = await run(...args, "--artifacts-dir", first, "--props-manifest", props);
  expect(failed.code).toBe(1);
  expect(failed.err).toContain("Batch stopped at Two; finished: One");
  const movie = join(outDir, "One.mp4");
  expect(probe(movie).streams[0]).toMatchObject({codec_name: "h264", nb_frames: "2"});
  const bytes = Buffer.from(await Bun.file(movie).arrayBuffer());
  expect(await Bun.file(join(first, "One.mp4", "lesson", "note.txt")).text()).toBe("第一章 日本語");
  expect(await readdir(first)).toEqual(["One.mp4"]);
  expect(await readdir(outDir)).toEqual(["One.mp4"]);

  const resumed = await run(...args, "--artifacts-dir", next, "--skip-existing", "--verify-existing");
  if (resumed.code) throw new Error(resumed.err);
  expect(JSON.parse(resumed.out).skipped[0]).toMatchObject({id:"One",verification:"mp4-packets"});
  expect(await Bun.file(join(next, "Two.mp4", "lesson", "note.txt")).text()).toBe("第二章 日本語");
  expect(await readdir(next)).toEqual(["Two.mp4"]);
  expect(Buffer.from(await Bun.file(movie).arrayBuffer())).toEqual(bytes);
  expect(await Bun.file(join(first, "One.mp4", "lesson", "note.txt")).text()).toBe("第一章 日本語");
  const unused = join(dir, "unused-sidecars");
  const skipped = await run(...args, "--artifacts-dir", unused, "--skip-existing", "--verify-existing");
  if (skipped.code) throw new Error(skipped.err);
  await expect(stat(unused)).rejects.toMatchObject({code: "ENOENT"});
}), 30_000);

test.skipIf(!nativeAvailable)("batch artifact staging never overwrites a destination created mid-render", () => workspace(async dir => {
  const entry = join(dir, "entry.tsx"), outDir = join(dir, "videos"), artifactsDir = join(dir, "sidecars");
  const destination = join(outDir, "One.mp4");
  await Bun.write(entry, batchArtifactFixture());
  let competed = false;
  await expect(renderBatch({ input: entry, outDir, artifactsDir, compositionIds: ["One"], renderer: "cpu",
    onCompositionProgress: (_, progress) => {
      if (progress.completedFrames !== 1 || competed) return;
      competed = true;
      writeFileSync(destination, "other job's file", { flag: "wx" });
    },
  })).rejects.toThrow("Batch stopped at One");
  expect(competed).toBe(true);
  expect(await Bun.file(destination).text()).toBe("other job's file");
  expect(await readdir(outDir)).toEqual(["One.mp4"]);
  await expect(stat(artifactsDir)).rejects.toMatchObject({ code: "ENOENT" });
}), 30_000);
