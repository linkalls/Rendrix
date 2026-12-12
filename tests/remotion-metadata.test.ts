import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getCompositions, listCompositions, render, selectComposition } from "../packages/rendrix/src/render";

const input = fileURLToPath(new URL("./fixtures/remotion-scope/metadata.jsx", import.meta.url));
const remotionEntry = true;

test("calculated output sample rate matches pinned Remotion metadata for valid values", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-meta-rate-"));
  try {
    const entry = join(dir, "entry.jsx");
    await Bun.write(entry, `
      import {Composition,registerRoot} from "remotion";
      const Scene=()=>null;
      registerRoot(()=><Composition id="Sound" width={64} height={48} fps={25} durationInFrames={10}
        component={Scene} defaultProps={{rate:44100}} calculateMetadata={async ({props})=>({defaultSampleRate:props.rate})}/>);
    `);
    const require = createRequire(import.meta.url);
    const { resolveVideoConfig } = require(join(dirname(require.resolve("remotion")), "resolve-video-config.js"));
    const options = { input: entry, id: "Sound", remotionEntry };
    for (const rate of [44100, 48000, null]) {
      const inputProps = { rate };
      const reference = await resolveVideoConfig({
        inputProps, defaultProps: { rate: 44100 }, calculateMetadata: async () => ({ defaultSampleRate: rate }),
        signal: new AbortController().signal, compositionId: "Sound",
        compositionWidth: 64, compositionHeight: 48, compositionFps: 25, compositionDurationInFrames: 10,
      });
      const [all, selected] = await Promise.all([
        getCompositions({ ...options, inputProps }), selectComposition({ ...options, inputProps }),
      ]);
      expect(selected.defaultSampleRate ?? null).toBe(reference.defaultSampleRate);
      expect(all[0]?.defaultSampleRate ?? null).toBe(reference.defaultSampleRate);
    }
    expect((await listCompositions(entry, { remotionEntry }))[0]?.defaultSampleRate).toBe(44100);
    for (const rate of ["44100", 96000, false, {}]) {
      await expect(selectComposition({ ...options, inputProps: { rate } }))
        .rejects.toThrow("calculateMetadata defaultSampleRate requires 44100 or 48000 Hz");
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("an async metadata callback supplies missing values in the default catalog", async () => {
  expect(await listCompositions(input, { remotionEntry })).toEqual([
    { id: "Dynamic", folder: [], width: 64, height: 48, fps: 10, durationInFrames: 2 },
  ]);
});

test("selectComposition resolves scoped metadata from explicit input props", async () => {
  const options = { input, id: "Dynamic", remotionEntry };
  expect(await selectComposition({ ...options, inputProps: { frames: 3, color: "#ff0000" } })).toEqual(
    { id: "Dynamic", folder: [], width: 80, height: 48, fps: 10, durationInFrames: 3 },
  );
  await expect(selectComposition({ ...options, id: "Missing" })).rejects.toThrow("Unknown composition");
  // Odd logical sizes are valid until the encoded output size is chosen.
  expect(await selectComposition({ ...options, inputProps: { invalid: true } })).toMatchObject({ width: 81, height: 48 });
});

test("odd encoded dimensions are rejected before starting a render", async () => {
  await expect(render({ input, remotionEntry, inputProps: { invalid: true }, out: "unused.mp4" }))
    .rejects.toThrow("H.264 requires even width and height");
});

if (process.env.RENDRIX_ENGINE) test("resolved input props and duration reach native render frames", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-metadata-"));
  try {
    const out = join(dir, "dynamic.mp4"), raw = join(dir, "frames.rgba");
    await render({ input, remotionEntry, renderer: "cpu", out, rawFrames: raw,
      inputProps: { frames: 3, color: "#ff0000" } });
    const bytes = await readFile(raw), stride = 80 * 48 * 4;
    expect(bytes.length).toBe(stride * 3);
    for (let i = 1; i <= 3; i += 1) {
      expect([...bytes.subarray(i * stride - 4, i * stride)]).toEqual([255, 0, 0, 255]);
    }
    expect((await readFile(out)).subarray(4, 8).toString()).toBe("ftyp");
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 25000);

const rawInput = fileURLToPath(new URL("./fixtures/remotion-scope/input-props.jsx", import.meta.url));
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
function runCli(...args: string[]) {
  const child = Bun.spawnSync([process.execPath, cli, ...args]);
  if (child.exitCode !== 0) throw new Error(child.stderr.toString());
  return JSON.parse(child.stdout.toString());
}

test("scoped raw props isolate concurrent bundles and drive root/metadata selection", async () => {
  const options = { input: rawInput, remotionEntry };
  const [left, right, missing] = await Promise.all([
    selectComposition({ ...options, id: "Left", inputProps: { profile: "Left", size: 20 } }),
    selectComposition({ ...options, id: "Right", inputProps: { profile: "Right", size: 28 } }),
    listCompositions(rawInput, { remotionEntry }),
  ]);
  expect([left.id, left.width, right.id, right.width, missing[0]?.id])
    .toEqual(["Left", 20, "Right", 28, "Default"]);
});

test("CLI compositions passes inline raw props to the root and metadata", () => {
  const args = ["compositions", rawInput, "--remotion-entry"];
  const parse = runCli(...args, "--props", '{"profile":"Cli","size":22}');
  expect(parse).toEqual([{ id: "Cli", width: 22, height: 16, fps: 24, durationInFrames: 1, folder: [] }]);
  const bad = Bun.spawnSync([process.execPath, cli, ...args, "--props", "[]"]);
  expect(bad.exitCode).not.toBe(0);
  expect(bad.stderr.toString()).toContain("inputProps must be a plain object");
});

test("CLI compositions reads a relative UTF-8 props file with BOM and rejects invalid input", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-props-file-"));
  const name = "入力 props.data";
  const args = [process.execPath, cli, "compositions", rawInput, "--remotion-entry"];
  try {
    await writeFile(join(dir, name), '\uFEFF{"profile":"File","size":26}');
    const ok = Bun.spawnSync([...args, `--props=${name}`], {cwd: dir});
    expect(ok.exitCode).toBe(0);
    expect(JSON.parse(ok.stdout.toString())).toEqual([
      { id: "File", width: 26, height: 16, fps: 24, durationInFrames: 1, folder: [] },
    ]);
    for (const [value, contents, message] of [
      [name, "{bad", "does not contain valid JSON"],
      [name, "null", "inputProps must be a plain object"],
      ["missing.json", "", "path to a readable JSON file"],
      [".", "", "path to a readable JSON file"],
    ] as const) {
      if (value === name) await writeFile(join(dir, name), contents);
      const bad = Bun.spawnSync([...args, "--props", value], {cwd: dir});
      expect(bad.exitCode).toBe(1);
      expect(bad.stderr.toString()).toContain(message);
      expect(bad.stdout.toString()).toBe("");
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test.skipIf(process.platform === "win32")("CLI still sees raw props separately from computed props", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-props-"));
  try {
    const worker = join(dir, "still-worker");
    const out = join(dir, "capture.png");
    await writeFile(worker, `#!${process.execPath}
const request = JSON.parse(await new Response(Bun.stdin.stream()).text());
await Bun.write(request.out, request.html);
console.log(JSON.stringify({complete:true, format:"png", frame:request.frame,
  width:request.width, height:request.height}));
`, { mode: 0o700 });
    runCli("still", rawInput, "--engine", worker, "--composition", "StillProfile",
      "--props", '{"profile":"StillProfile","size":24}', "--out", out, "--frame", "0",
      "--remotion-entry", "--renderer", "cpu");
    const html = await Bun.file(out).text();
    for (const value of ['data-raw="StillProfile"', 'data-module="StillProfile"', 'data-scene="computed"',
                        'data-raw-default="false"', 'data-default="from-default"']) {
      expect(html).toContain(value);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test.skipIf(!process.env.RENDRIX_ENGINE)("CLI export paints a color read from a props file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-raw-props-native-"));
  try {
    const out = join(dir, "raw-props.mp4"), raw = join(dir, "frames.rgba");
    const props = join(dir, "動画 props.json");
    await writeFile(props, JSON.stringify({ profile: "Native", color: "#123456", size: 18 }));
    runCli("render", rawInput, "--remotion-entry", "--renderer", "cpu",
      "--out", out, "--raw-frames", raw, "--composition", "Native", "--props", props);
    const bytes = await readFile(raw);
    expect(bytes.length).toBe(18 * 16 * 4);
    expect([...bytes.subarray(bytes.length - 4)]).toEqual([18, 52, 86, 255]);
    expect((await readFile(out)).subarray(4, 8).toString()).toBe("ftyp");
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 25000);

const modeInput = fileURLToPath(new URL("./fixtures/remotion-scope/environment.jsx", import.meta.url));
test("environment flags distinguish a concurrent catalog from render metadata", async () => {
  const [catalog, selected] = await Promise.all([
    listCompositions(modeInput, { remotionEntry }),
    selectComposition({input: modeInput, id: "Environment", remotionEntry}),
  ]);
  expect(catalog[0].width).toBe(16);
  expect(selected.width).toBe(18);
});

test.skipIf(!process.env.RENDRIX_ENGINE)("native CLI render sees the environment in entry, metadata and scene", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-env-native-"));
  try {
    const out = join(dir, "env.mp4"), raw = join(dir, "env.rgba");
    runCli("render", modeInput, "--remotion-entry", "--renderer", "cpu", "--out", out, "--raw-frames", raw);
    const frame = await readFile(raw);
    expect(frame.length).toBe(18 * 16 * 4);
    expect([...frame.subarray(0, 4)]).toEqual([0, 255, 0, 255]);
    expect((await readFile(out)).subarray(4, 8).toString()).toBe("ftyp");
  } finally { await rm(dir, {recursive: true, force: true}); }
}, 25000);

const envFileInput = fileURLToPath(new URL("./fixtures/remotion-scope/env-file.jsx", import.meta.url));
test("CLI --env-file reaches module evaluation and metadata without modifying its parent", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-dotenv-"));
  const name = "動画 profile.env";
  const args = [process.execPath, cli, "compositions", envFileInput, "--remotion-entry"];
  const env = {...process.env, REMOTION_RENDRIX_ENV_PROFILE: "Inherited", REMOTION_RENDRIX_ENV_WIDTH: "18"};
  try {
    await writeFile(join(dir, name), '\uFEFF# UTF-8 dotenv\r\nREMOTION_RENDRIX_ENV_PROFILE="Configured"\r\nREMOTION_RENDRIX_ENV_WIDTH=28\r\n');
    const configured = Bun.spawnSync([...args, `--env-file=${name}`], { cwd: dir, env });
    if (configured.exitCode !== 0) throw new Error(configured.stderr.toString());
    expect(JSON.parse(configured.stdout.toString())).toMatchObject([{id: "Configured", width: 28}]);
    const inherited = Bun.spawnSync(args, {cwd: dir, env});
    expect(inherited.exitCode).toBe(0);
    expect(JSON.parse(inherited.stdout.toString())).toMatchObject([{id: "Inherited", width: 18}]);
    for (const [extra, message] of [
      [["--env-file", "absent.env"], "requires a readable local dotenv file"],
      [["--env-file", "."], "requires a readable local dotenv file"],
      [["--env-file", name, "--env-file", name], "Pass --env-file only once"],
    ] as const) {
      const result = Bun.spawnSync([...args, ...extra], {cwd: dir, env});
      expect(result.exitCode).toBe(1);
      expect(result.stdout.toString()).toBe("");
      expect(result.stderr.toString()).toContain(message);
    }
    await writeFile(join(dir, name), "x".repeat(1024 * 1024 + 1));
    const large = Bun.spawnSync([...args, "--env-file", name], {cwd: dir, env});
    expect(large.exitCode).toBe(1);
    expect(large.stderr.toString()).toContain("no larger than 1 MiB");
    await writeFile(join(dir, name), Buffer.from([0xff, 0xfe, 0x58, 0]));
    const badEncoding = Bun.spawnSync([...args, "--env-file", name], {cwd: dir, env});
    expect(badEncoding.exitCode).toBe(1);
    expect(badEncoding.stderr.toString()).toContain("UTF-8 dotenv text");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test.skipIf(!process.env.RENDRIX_ENGINE)("CLI video export draws a quoted color read from --env-file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-dotenv-native-"));
  try {
    const out = join(dir, "configured.mp4"), raw = join(dir, "configured.rgba");
    const file = join(dir, "configured.env");
    await writeFile(file, 'REMOTION_RENDRIX_ENV_PROFILE=Configured\nREMOTION_RENDRIX_ENV_WIDTH=28\nREMOTION_RENDRIX_ENV_COLOR="#123456"\n');
    runCli("render", envFileInput, "Configured", out, "--remotion-entry", "--renderer", "cpu",
      "--raw-frames", raw, "--env-file", file);
    const frame = await readFile(raw);
    expect(frame.length).toBe(28 * 16 * 4);
    expect([...frame.subarray(0, 4)]).toEqual([18, 52, 86, 255]);
    expect((await readFile(out)).subarray(4, 8).toString()).toBe("ftyp");
  } finally { await rm(dir, {recursive: true, force: true}); }
}, 25000);

test("renderer catalog runs export metadata and returns resolved and declared props separately", async () => {
  const [catalog, selected] = await Promise.all([
    getCompositions({ input, remotionEntry, inputProps: { frames: 3, color: "#ff0000" } }),
    selectComposition({ input, remotionEntry, id: "Dynamic", inputProps: { frames: 4 } }),
  ]);
  expect(catalog).toEqual([{
    id: "Dynamic", folder: [], width: 80, height: 48, fps: 10, durationInFrames: 3,
    props: { color: "#ff0000" }, defaultProps: { frames: 2, color: "#00ff00" },
  }]);
  expect(selected.durationInFrames).toBe(4);
  expect(await listCompositions(input, { remotionEntry })).toMatchObject([{ width: 64 }]);
  const controller = new AbortController();
  controller.abort(new Error("catalog stopped"));
  await expect(getCompositions({ input: "entry-not-loaded", signal: controller.signal }))
    .rejects.toThrow("catalog stopped");
});

test("renderer catalog discovers all compositions in registration order with folder paths", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-export-catalog-"));
  try {
    const fixture = join(dir, "catalog.jsx");
    await writeFile(fixture, `
      import { Composition, Folder, getInputProps, getRemotionEnvironment, registerRoot } from "remotion";
      const Scene = () => { throw Error("catalog must not render the scene"); };
      const config = { width: 16, height: 16, durationInFrames: 1, fps: 24, component: Scene };
      registerRoot(() => <>
        <Folder name="Nested"><Composition id="A" {...config} defaultProps={{ label: "declared", onlyA: true }}/></Folder>
        <Composition id="B" {...config} calculateMetadata={async ({isRendering,props}) => {
          if (!isRendering || !getRemotionEnvironment().isRendering || !getInputProps().label) throw Error("wrong scope");
          return { props: { rendered: props.label } };
        }}/>
      </>);
    `);
    const results = await getCompositions({ input: fixture, remotionEntry, inputProps: { label: "input" } });
    expect(results).toMatchObject([
      { id: "A", folder: ["Nested"], defaultProps: { label: "declared", onlyA: true }, props: { label: "input", onlyA: true } },
      { id: "B", folder: [], defaultProps: {}, props: { rendered: "input" } },
    ]);
    expect(results.map(({ id }) => id)).toEqual(["A", "B"]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("CLI --resolved reports export-mode metadata in the catalog without executing scene components", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-cli-export-catalog-"));
  const entry = join(dir, "entry.jsx");
  try {
    await Bun.write(entry, `
      import { Composition, getRemotionEnvironment, registerRoot } from "remotion";
      const Scene = () => { throw Error("Do not render a scene for metadata"); };
      const Good = async ({ isRendering, props }) => {
        if (getRemotionEnvironment().isRendering !== isRendering) throw Error("Wrong environment mode");
        return { width: isRendering ? 64 : 32, durationInFrames: isRendering ? props.count : 1,
          props: { kind: isRendering ? "render" : "preview" },
          defaultOutName: isRendering ? "episode" : "draft", defaultCodec: isRendering ? "av1" : "h264" };
      };
      registerRoot(() => <>
        <Composition id="Good" component={Scene} width={16} height={16} fps={25} durationInFrames={2}
          defaultProps={{ count: 4 }} calculateMetadata={Good}/>
        <Composition id="Other" component={Scene} width={32} height={32} fps={25} durationInFrames={1}
          calculateMetadata={({ props, isRendering }) => {
            if (props.bad && isRendering) throw Error("Unselected composition metadata ran");
            if (props.stall) return new Promise(() => {});
            return {};
          }}/>
      </>);
    `);
    const args = ["compositions", entry, "--remotion-entry", "--props", '{"count":7}'];
    const discovery = runCli(...args);
    expect(discovery[0]).toMatchObject({ id: "Good", width: 32, durationInFrames: 1, defaultOutName: "draft" });
    expect(discovery[0]).not.toHaveProperty("props");
    const resolved = runCli(...args, "--resolved");
    expect(resolved).toMatchObject([
      { id: "Good", width: 64, durationInFrames: 7, fps: 25,
        defaultOutName: "episode", defaultCodec: "av1", props: { kind: "render" }, defaultProps: { count: 4 } },
      { id: "Other", defaultProps: {} },
    ]);
    expect(runCli(...args, "--resolved", "--composition", "Good")).toEqual([resolved[0]]);
    const overrides = { width: 96, height: 54, fps: 30, durationInFrames: 5 };
    expect(runCli(...args, "--resolved", "--composition", "Good", "--width", "96", "--height", "54",
      "--fps", "30", "--duration", "5")).toEqual([{ ...resolved[0], ...overrides }]);
    const selection = { input: entry, remotionEntry: true, inputProps: { count: 7, bad: true } };
    expect(await getCompositions({ ...selection, compositionId: "Good" })).toEqual([resolved[0]]);
    expect(await getCompositions({ ...selection, compositionId: "Good", configOverrides: overrides }))
      .toEqual([{ ...resolved[0], ...overrides }]);
    expect(await getCompositions({ ...selection, compositionId: "Good" })).toEqual([resolved[0]]);
    await expect(getCompositions(selection)).rejects.toThrow("Unselected composition metadata ran");
    expect(runCli("compositions", entry, "--remotion-entry", "--resolved", "--composition", "Good",
      "--props", '{"count":7,"bad":true}')).toEqual([resolved[0]]);
    for (const [commands, reason] of [
      [[...args, "--composition", "Good"], "needs --resolved"],
      [[...args, "--width", "96"], "needs compositions --resolved"],
      [[...args, "--resolved", "--width", "0"], "requires a positive integer"],
      [[...args, "--resolved", "--composition", ""], "nonempty ID"],
      [[...args, "--resolved", "--composition", "Missing"], "Unknown composition"],
      [["still", entry, "--resolved"], "--resolved only applies to rendrix compositions"],
      [["compositions", entry, "--remotion-entry", "--resolved", "--composition", "Other",
        "--props", '{"stall":true}', "--metadata-timeout-ms", "40"], "timed out"],
    ] as const) {
      const proc = Bun.spawnSync([process.execPath, cli, ...commands]);
      expect(proc.exitCode).toBe(1);
      expect(proc.stdout.toString()).toBe("");
      expect(proc.stderr.toString()).toContain(reason);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test.skipIf(!process.env.RENDRIX_ENGINE)("CLI resolved catalog dimensions and duration agree with actual CPU MP4, with and without overrides", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-cli-catalog-output-"));
  const entry = join(dir, "entry.jsx"), out = join(dir, "movie.mp4");
  try {
    await Bun.write(entry, `
      import { Composition, AbsoluteFill, registerRoot } from "remotion";
      registerRoot(() => <Composition id="Clip" component={() => <AbsoluteFill style={{background:"green"}}/>}
        width={32} height={32} fps={25} durationInFrames={2}
        calculateMetadata={({props,isRendering}) => isRendering ?
          { width: props.width, height: 64, fps: 24, durationInFrames: props.frames } : { width: 32 } } />);
    `);
    const common = [entry, "--remotion-entry", "--composition", "Clip", "--props", '{"width":84,"frames":6}'];
    const [info] = runCli("compositions", ...common, "--resolved");
    const report = runCli("render", ...common, "--out", out, "--renderer", "cpu");
    expect(info).toMatchObject({ width: 84, height: 64, durationInFrames: 6, fps: 24 });
    expect(report.probe.streams[0]).toMatchObject({
      width: info.width, height: info.height,
      r_frame_rate: info.fps + "/1", nb_read_frames: String(info.durationInFrames),
    });
    expect((await readFile(out)).subarray(4, 8).toString()).toBe("ftyp");
    const overrideOut = join(dir, "overrides.mp4");
    const flags = ["--width", "96", "--height", "54", "--fps", "30", "--duration", "5"];
    const [effective] = runCli("compositions", ...common, "--resolved", ...flags);
    const override = runCli("render", ...common, ...flags, "--out", overrideOut, "--renderer", "cpu");
    expect(effective).toMatchObject({ width: 96, height: 54, durationInFrames: 5, fps: 30 });
    expect(override.probe.streams[0]).toMatchObject({
      width: effective.width, height: effective.height,
      r_frame_rate: effective.fps + "/1", nb_read_frames: String(effective.durationInFrames),
    });
    expect((await readFile(overrideOut)).subarray(4, 8).toString()).toBe("ftyp");
  } finally { await rm(dir, { recursive: true, force: true }); }
});
