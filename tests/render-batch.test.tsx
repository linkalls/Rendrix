import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { planBatch, renderBatch } from "rendrix/render";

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
function probe(file: string) {
  const info = Bun.spawnSync([ffprobe, "-v", "error",
    "-show_entries", "stream=codec_name,codec_type,width,height,nb_frames:format=duration", "-of", "json", file]);
  if (!info.success) throw new Error(info.stderr.toString());
  return JSON.parse(info.stdout.toString());
}
function fixture(scoped = false) {
  return `
    import { Composition, Folder${scoped ? ", registerRoot, getRemotionEnvironment" : ""} } from "${scoped ? "remotion" : "rendrix"}";
    const cfg = { width: 64, height: 64, fps: 12, durationInFrames: 3 };
    let roots = 0;
    const calls = new Map();
    const Scene = ({color}) => <div style={{background:color, width:128,height:128}} />;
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
