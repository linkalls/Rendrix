import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";

test("compatibility checker scans source without executing it and emits migration guidance", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-compat-check-"));
  try {
    const scene = join(root, "scene.tsx");
    await Bun.write(scene, [
      'import { Sequence, delayRender as wait } from "remotion";',
      'import type { PlayerRef } from "@remotion/player";',
      'import { Player } from "@remotion/player";',
      'export { flip } from "@remotion/transitions/flip";',
      'import "./theme.scss";',
      'void import("@remotion/preload");',
      'throw new Error("must never be executed");',
      'export default () => <Sequence><canvas /></Sequence>;',
      'document.createElement("canvas").getContext("webgl2");',
      'import "remotion/internal";',
    ].join("\n"));
    await Bun.write(join(root, "supported.ts"), 'export { iris } from "@remotion/transitions/iris";\n' +
      'export { Html5Audio, Html5Video } from "remotion";');
    await mkdir(join(root, "node_modules"));
    await Bun.write(join(root, "node_modules", "ignored.js"), 'import "@remotion/lambda";');
    const report = await checkCompatibility(root);
    expect(report.scannedFiles).toBe(2);
    expect(report.issues.map(({ file, line, api }) => [file, line, api])).toEqual([
      ["scene.tsx", 1, "remotion:delayRender"],
      ["scene.tsx", 3, "@remotion/player"],
      ["scene.tsx", 4, "@remotion/transitions/flip"],
      ["scene.tsx", 5, "./theme.scss"],
      ["scene.tsx", 6, "@remotion/preload"],
      ["scene.tsx", 8, "<canvas>"],
      ["scene.tsx", 9, "getContext:webgl2"],
      ["scene.tsx", 9, "document.createElement:canvas"],
      ["scene.tsx", 10, "remotion/internal"],
    ]);
    expect(report.issues[0]?.migration).toContain("calculateMetadata");
    expect(report.issues[1]?.migration).toContain("withComponentPreview");
    const cli = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", "check-compatibility", root],
      { stdout: "pipe", stderr: "inherit" });
    expect(await new Response(cli.stdout).json()).toEqual(report);
    expect(await cli.exited).toBe(1);
    const clean = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", "check-compatibility", join(root, "supported.ts")],
      { stdout: "pipe", stderr: "inherit" });
    expect(await new Response(clean.stdout).json()).toEqual({ scannedFiles: 1, issues: [] });
    expect(await clean.exited).toBe(0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test("migration CLI flags browser 3D entry points without rejecting Three.js math", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-compat-browser-3d-"));
  try {
    const scene = join(root, "scene.tsx");
    const clean = join(root, "geometry.ts");
    await Bun.write(scene, [
      'import { ThreeCanvas } from "@remotion/three";',
      'import * as fiber from "@react-three/fiber";',
      'import type { ThreeEvent } from "@react-three/fiber";',
      'import { Vector3, WebGLRenderer as Renderer } from "three";',
      'import * as THREE from "three";',
      'void THREE.Vector3; void THREE["WebGLRenderer"];',
      'function shadow(THREE: any) { return THREE.WebGLRenderer; }',
      'void fiber.Canvas;',
      'const gpu = await import("three/webgpu");',
      'const kind = "webgpu";',
      'canvas?.["getContext"]?.(kind);',
      'canvas.getContext("bitmaprenderer");',
      'let unknown = "webgl"; canvas.getContext(unknown);',
      'throw new Error("do not execute the scene");',
    ].join("\n"));
    await Bun.write(clean, 'import { Vector3, Color } from "three";\n' +
      'import type { WebGLRenderer } from "three";\n' +
      'import type * as F from "@react-three/fiber";\n');
    const run = (file: string) => Bun.spawn(
      [process.execPath, "packages/rendrix/src/cli.ts", "check-compatibility", file],
      { stdout: "pipe", stderr: "inherit" },
    );
    const cli = run(scene);
    const report = await new Response(cli.stdout).json();
    expect(await cli.exited).toBe(1);
    expect(report.issues.map(({ line, api }: { line: number; api: string }) => [line, api])).toEqual([
      [1, "@remotion/three"],
      [2, "@react-three/fiber"],
      [4, "three:WebGLRenderer"],
      [6, "three:WebGLRenderer"],
      [9, "three/webgpu"],
      [11, "getContext:webgpu"],
      [12, "getContext:bitmaprenderer"],
    ]);
    expect(report.issues[0].migration).toContain("Pre-render");
    const geometry = run(clean);
    expect(await new Response(geometry.stdout).json()).toEqual({ scannedFiles: 1, issues: [] });
    expect(await geometry.exited).toBe(0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("checker detects directly extracted dynamic and CommonJS exports without executing them", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-compat-dynamic-"));
  try {
    const scene = join(root, "scene.ts");
    await Bun.write(scene, [
      'const { Sequence, delayRender: wait, ...rest } = require("remotion");',
      'const { Audio, Unknown } = await import("@remotion/media");',
      'const fn = (await import("remotion")).continueRender;',
      'const canvas = require("remotion")["useBufferState"];',
      'const { "spring": motion } = (require("remotion"));',
      'const ok = (await import("remotion")).spring;',
      'const unknown = require("remotion")[computed];',
      'const pending = import("remotion");',
      'const { unsupported } = require("@remotion/player");',
      'const { Sequence: { nested } } = require("remotion");',
      'const { [computed]: x } = require("remotion");',
      'throw new Error("must never execute");',
    ].join("\n"));
    const report = await checkCompatibility(scene);
    expect(report.scannedFiles).toBe(1);
    expect(report.issues.map(({ line, api }) => [line, api])).toEqual([
      [1, "remotion:delayRender"],
      [2, "@remotion/media:Unknown"],
      [3, "remotion:continueRender"],
      [4, "remotion:useBufferState"],
      [9, "@remotion/player"],
    ]);
    expect(report.issues[0]?.migration).toContain("calculateMetadata");
    expect(report.issues[2]?.migration).toContain("calculateMetadata");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("checker resolves static namespace members without confusing shadowed names", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-compat-namespace-"));
  try {
    const scene = join(root, "scene.tsx");
    await Bun.write(scene, [
      'import * as R from "remotion";',
      'import * as M from "@remotion/media";',
      'import type * as T from "remotion";',
      'const good = <R.Sequence />;',
      'const bad = <R.Unknown />;',
      'const wait = (R).delayRender;',
      'const another = M?.["Unknown"];',
      'function local(R: any) { return R.delayRender; }',
      '{ const M = { Unknown: true }; void M.Unknown; }',
      'const computed = "Unknown"; void M[computed];',
      'type Props = T.Unknown;',
      'throw new Error("must never be executed");',
    ].join("\n"));
    const report = await checkCompatibility(scene);
    expect(report.issues.map(({ line, column, api }) => [line, column, api])).toEqual([
      [5, 16, "remotion:Unknown"],
      [6, 18, "remotion:delayRender"],
      [7, 21, "@remotion/media:Unknown"],
    ]);
    const cli = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", "check-compatibility", scene],
      { stdout: "pipe", stderr: "inherit" });
    expect(await new Response(cli.stdout).json()).toEqual(report);
    expect(await cli.exited).toBe(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("checker reports static keys destructured from imported namespaces", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-compat-binding-"));
  try {
    const scene = join(root, "scene.ts");
    await Bun.write(scene, [
      'import * as R from "remotion";',
      'const { Sequence, delayRender: start, ["continueRender"]: finish, ...rest } = (R);',
      'const { NotAnExport: { child = 0 } } = R;',
      'const computed = "NotAnExport"; const { [computed]: ignored } = R;',
      'function local(R: any) { const { delayRender } = R; return delayRender; }',
      'throw new Error("must never be executed");',
    ].join("\n"));
    const cli = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", "check-compatibility", scene],
      { stdout: "pipe", stderr: "inherit" });
    const report = await new Response(cli.stdout).json() as Awaited<ReturnType<typeof checkCompatibility>>;
    expect(report.issues.map(({ line, api }) => [line, api])).toEqual([
      [2, "remotion:delayRender"],
      [2, "remotion:continueRender"],
      [3, "remotion:NotAnExport"],
    ]);
    expect(await cli.exited).toBe(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("checker follows immutable module bindings but ignores promises and local loaders", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-compat-module-binding-"));
  try {
    const scene = join(root, "scene.tsx");
    await Bun.write(scene, [
      'const C = require("remotion");',
      'const R = (await import("remotion"));',
      'const M = await (import("@remotion/media"));',
      'const alias = (R);',
      'const ok = <C.Sequence />; const bad = <C.Unknown />;',
      'const wait = alias.delayRender;',
      'const { Audio, ["Unknown"]: badMedia } = M;',
      'const pending = import("remotion"); void pending.then;',
      'let mutable = C; mutable = { random: () => 0 }; void mutable.random;',
      'function local(require: any) { const r = require("remotion"); return r.delayRender; }',
      'function parameter(C: any) { return C.delayRender; }',
      'function direct(require: any) { return require("@remotion/player").fake; }',
      'const cycleA = cycleB; const cycleB = cycleA; void cycleA.nope;',
      'const key = "Unknown"; void C[key];',
      'export {};', // Parse parenthesized top-level await in module context.
      'throw new Error("must never execute");',
    ].join("\n"));
    const expected = [[5, "remotion:Unknown"], [6, "remotion:delayRender"], [7, "@remotion/media:Unknown"]];
    const report = await checkCompatibility(scene);
    expect(report.issues.map(({ line, api }) => [line, api])).toEqual(expected);
    const cli = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", "check-compatibility", scene],
      { stdout: "pipe", stderr: "inherit" });
    expect(await new Response(cli.stdout).json()).toEqual(report);
    expect(await cli.exited).toBe(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("CLI reports explicit unsupported Sequence timing without executing the scene", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-compat-sequence-props-"));
  try {
    const scene = join(root, "scene.tsx");
    await Bun.write(scene, [
      'import { Sequence as Clip } from "remotion";',
      'import * as R from "remotion";',
      'import { Sequence as Local } from "./local";',
      'const bad = <Clip playbackRate={2} premountFor={(12)} />;',
      'const browser = <R.Sequence postmountFor={+5}>Text</R.Sequence>;',
      'const valid = <Clip playbackRate={1.0} premountFor={0} />;',
      'const dynamic = <Clip playbackRate={rate} />;',
      'const spread = <Clip playbackRate={2} {...props} />;',
      'const explicit = <Clip {...props} playbackRate={-0.5} />;',
      'const override = <Clip playbackRate={2} playbackRate={1} />;',
      'function shadow(Clip: any) { return <Clip playbackRate={2} />; }',
      'const unrelated = <Local playbackRate={2} />;',
      'throw new Error("must never be executed");',
    ].join("\n"));
    const cli = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", "check-compatibility", scene],
      { stdout: "pipe", stderr: "inherit" });
    const report = await new Response(cli.stdout).json() as Awaited<ReturnType<typeof checkCompatibility>>;
    expect(report.issues.map(({ line, api }) => [line, api])).toEqual([
      [4, "remotion:Sequence.premountFor"],
      [5, "remotion:Sequence.postmountFor"],
      [9, "remotion:Sequence.playbackRate"],
    ]);
    expect(await cli.exited).toBe(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("CLI diagnoses unsupported Series timing and wrapper styles before rendering", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-compat-series-"));
  try {
    const scene = join(root, "series.tsx");
    await Bun.write(scene, [
      'import { Series as Timeline } from "remotion";',
      'import * as R from "remotion";',
      'const M = await import("remotion");',
      'const outer = <Timeline playbackRate={-2} />;',
      'const item = <Timeline.Sequence playbackRate={0.5} layout="none" style={{ opacity: 0.5 }} />;',
      'const namespace = <R.Series.Sequence layout={"none"} className="clip" />;',
      'const dynamicNamespace = <M.Series.Sequence playbackRate={(-2)} />;',
      'const unaffected = <Timeline.Sequence playbackRate={1} layout="absolute-fill" className="clip" />;',
      'const hidden = <R.Series.Sequence playbackRate={2} layout="none" style={{}} {...props} />;',
      'const unknown = <R.Series.Sequence layout={layout} className="clip" />;',
      'const unknownStyle = <R.Series.Sequence layout="none" style={maybeUndefined} />;',
      'const afterSpread = <R.Series.Sequence {...props} layout="none" style={{}} />;',
      'function shadow(Timeline: any) { return <Timeline.Sequence playbackRate={2} />; }',
      'const override = <Timeline.Sequence layout="none" layout="absolute-fill" style={{}} />;',
      'const validRate = <R.Series playbackRate={2}><R.Series.Sequence durationInFrames={8} playbackRate={2} /></R.Series>;',
      'const fraction = <R.Series.Sequence durationInFrames={5} playbackRate={2} />;',
      'const outsidePrecision = <R.Series.Sequence durationInFrames={5} playbackRate={0.0000001} />;',
      'const exactDecimal = <R.Series.Sequence durationInFrames={14} playbackRate={.14} />;',
      'throw new Error("must never be executed");',
    ].join("\n"));
    const cli = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", "check-compatibility", scene],
      { stdout: "pipe", stderr: "inherit" });
    const report = await new Response(cli.stdout).json() as Awaited<ReturnType<typeof checkCompatibility>>;
    expect(report.issues.map(({ line, api }) => [line, api])).toEqual([
      [4, "remotion:Series.playbackRate"],
      [5, "remotion:Series.Sequence.style"],
      [6, "remotion:Series.Sequence.className"],
      [7, "remotion:Series.Sequence.playbackRate"],
      [12, "remotion:Series.Sequence.style"],
      [17, "remotion:Series.Sequence.playbackRate"],
    ]);
    expect(report.issues.every(issue => issue.file === "series.tsx" && issue.column > 1 && issue.migration)).toBe(true);
    expect(await cli.exited).toBe(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("preflight reports native media incompatibilities without importing or rendering", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-compat-media-props-"));
  try {
    const scene = join(root, "media.tsx");
    await Bun.write(scene, [
      'import { Html5Audio as Sound, OffthreadVideo as Clip } from "remotion";',
      'import * as Media from "@remotion/media";',
      'import { Video as Local } from "./missing";',
      'const R = await import("remotion");',
      'const a = <Sound src="sound.wav" playbackRate={3} pauseWhenBuffering />;',
      'const b = <Clip src="clip.mp4" playbackRate={4} />;',
      'const c = <Clip src="clip.mp4" muted playbackRate={4} />;',
      'const d = <Media.Video src="clip.mp4" playbackRate={0} onVideoFrame={inspect} />;',
      'const e = <Media.Audio src="sound.wav" trimBefore={0} startFrom={0} trimAfter={20} endAt={25} />;',
      'const f = <R.Audio src="sound.wav" toneFrequency={3} audioStreamIndex={-1} />;',
      'const g = <Clip src="clip.mp4" loop volume={(f => f / 10)} />;',
      'const h = <Sound src="sound.wav" loop durationInFrames={20} volume={f => f / 10} />;',
      'const i = <Clip src="clip.mp4" loop loopVolumeCurveBehavior="extend" volume={() => 0.5} />;',
      'const j = <Media.Audio src="sound.wav" toneFrequency={0.5} audioStreamIndex={2} muted playbackRate={2} />;',
      'const k = <Clip playbackRate={3} {...props} />;',
      'const l = <Clip {...props} playbackRate={3} />;',
      'const m = <Clip {...props} muted={false} playbackRate={3} />;',
      'const n = <Clip muted={maybe} playbackRate={3} />;',
      'const o = <Sound loop {...props} volume={(f) => f} />;',
      'const p = <Local preload="auto" playbackRate={0} />;',
      'function shadow(Clip: any) { return <Clip onVideoFrame={inspect} playbackRate={0} />; }',
      'throw new Error("must never execute");',
    ].join("\n"));
    const cli = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", "check-compatibility", scene],
      { stdout: "pipe", stderr: "inherit" });
    const report = await new Response(cli.stdout).json() as Awaited<ReturnType<typeof checkCompatibility>>;
    expect(report.issues.map(({line, api}) => [line, api])).toEqual([
      [5, "remotion:Html5Audio.playbackRate"],
      [5, "remotion:Html5Audio.pauseWhenBuffering"],
      [6, "remotion:OffthreadVideo.playbackRate"],
      [8, "@remotion/media:Video.playbackRate"],
      [8, "@remotion/media:Video.onVideoFrame"],
      [9, "@remotion/media:Audio.startFrom"],
      [9, "@remotion/media:Audio.endAt"],
      [10, "remotion:Audio.toneFrequency"],
      [10, "remotion:Audio.audioStreamIndex"],
      [11, "remotion:OffthreadVideo.volume"],
      [17, "remotion:OffthreadVideo.playbackRate"],
    ]);
    expect(report.issues[2]?.migration).toContain("mute");
    expect(report.issues[9]?.migration).toContain('loopVolumeCurveBehavior="extend"');
    expect(await cli.exited).toBe(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("preflight accepts finite transition speeds and diagnoses invalid or out-of-budget literals", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-compat-transition-rate-"));
  try {
    const source = join(root, "scene.tsx");
    await Bun.write(source, [
      'import { TransitionSeries as T } from "@remotion/transitions";',
      'import * as Tr from "@remotion/transitions";',
      'const ok = <T playbackRate={0.5}><T.Sequence playbackRate={1}/></T>;',
      'const validScene = <T.Sequence durationInFrames={7} playbackRate={2}/>;',
      'const invalid = <Tr.TransitionSeries playbackRate={-1}/>;',
      'const overridden = <Tr.TransitionSeries.Sequence playbackRate={2} {...props}/>;',
      'const bad = <Tr.TransitionSeries.Sequence {...props} playbackRate={0}/>;',
      'function shadow(T: any) { return <T.Sequence playbackRate={0}/>; }',
      'const outOfBudget = <T.Sequence durationInFrames={5} playbackRate={0.0000001}/>;',
    ].join("\n"));
    const report = await checkCompatibility(source);
    expect(report.issues.map(({ line, api }) => [line, api])).toEqual([
      [5, "@remotion/transitions:TransitionSeries.playbackRate"],
      [7, "@remotion/transitions:TransitionSeries.Sequence.playbackRate"],
      [9, "@remotion/transitions:TransitionSeries.Sequence.playbackRate"],
    ]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("preflight checks the series loop boundary without guessing dynamic duration or spreads", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-compat-transition-loop-"));
  try {
    const source = join(root, "scene.tsx");
    await Bun.write(source, [
      'import { TransitionSeries as T } from "@remotion/transitions";',
      'const valid = <T durationInFrames={8} loop playbackRate={1.5}/>;',
      'const noLimit = <T loop/>;',
      'const fractional = <T loop={true} durationInFrames={1.5}/>;',
      'const zero = <T loop durationInFrames={0}/>;',
      'const noLoop = <T loop={false}/>;',
      'const unknown = <T {...props} loop/>;',
      'const dynamic = <T loop durationInFrames={duration}/>;',
      'const overwritten = <T loop durationInFrames={0} {...props}/>;',
      'const unsupported = <T.Sequence durationInFrames={2} loop/>;',
      'function shadow(T: any) { return <T loop/>; }',
      'import {Series as S} from "remotion";',
      'const nativeSeriesBad = <S loop/>;',
      'const nativeSeriesOk = <S loop durationInFrames={10}/>;',
      'const nativeSeriesDynamic = <S {...props} loop/>;',
    ].join("\n"));
    const report = await checkCompatibility(source);
    expect(report.issues.map(({ line, api }) => [line, api])).toEqual([
      [3, "@remotion/transitions:TransitionSeries.loop"],
      [4, "@remotion/transitions:TransitionSeries.loop"],
      [5, "@remotion/transitions:TransitionSeries.loop"],
      [10, "@remotion/transitions:TransitionSeries.Sequence.loop"],
      [13, "remotion:Series.loop"],
    ]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("asset preflight reports missing scoped literal sources, without fetching or leaking URLs", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-compat-assets-"));
  try {
    const scene = join(root, "scene.tsx");
    const map = join(root, "assets.json");
    const env = join(root, "offline.env");
    await Bun.write(scene, [
      'import { Img as StillImage, OffthreadVideo, AnimatedImage } from "remotion";',
      'import * as M from "@remotion/media";',
      'import { getVideoMetadata as measure } from "@remotion/media-utils";',
      'import { Gif } from "@remotion/gif";',
      'const Media = M;',
      'const a = <StillImage src="https://example.invalid/private.png?token=SECRET" />;',
      'const b = <Media.Audio {...props} src={("https://example.invalid/voice.wav")} />;',
      'const c = <OffthreadVideo src="https://example.invalid/clip.mp4" {...props} />;',
      'const d = <AnimatedImage src={`https://example.invalid/timer.gif`} />;',
      'const e = <Gif src="./local.gif" />;',
      'const f = measure("https://example.invalid/clip.mp4");',
      'function unrelated(StillImage: any, measure: any) {',
      '  measure("https://example.invalid/elsewhere");',
      '  return <StillImage src="https://example.invalid/unrelated.png" />;',
      '}',
      'const g = <M.Video src="https://example.invalid/clip.mp4" src="./local.mp4" />;',
      'const h = <StillImage src={"https://example.invalid/" + name} />;',
      'const i = <StillImage src="https://example.invalid/q?a=1&amp;b=2" />;',
      'throw new Error("must never be executed");',
    ].join("\n"));
    const initial = await checkCompatibility(scene);
    expect(initial.issues.map(({ line, api }) => [line, api])).toEqual([
      [6, "remotion:Img.remote-source"],
      [7, "@remotion/media:Audio.remote-source"],
      [9, "remotion:AnimatedImage.remote-source"],
      [11, "@remotion/media-utils:getVideoMetadata.remote-source"],
    ]);
    expect(JSON.stringify(initial)).not.toContain("SECRET");
    await Bun.write(join(root, "local.asset"), "stat only, not decoded");
    await Bun.write(map, JSON.stringify({
      "https://example.invalid/private.png?token=SECRET": "local.asset",
      "https://example.invalid/voice.wav": "local.asset",
      "https://example.invalid/timer.gif": "local.asset",
      "https://example.invalid/clip.mp4": "local.asset",
    }));
    await Bun.write(env, 'RENDRIX_ASSET_MAP=' + JSON.stringify(map) + "\n");
    expect((await checkCompatibility(scene, { assetMapPath: map })).issues).toEqual([]);
    const cli = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts",
      "check-compatibility", scene, "--env-file", env], { stdout: "pipe", stderr: "pipe" });
    const [body, errors, status] = await Promise.all([
      new Response(cli.stdout).text(), new Response(cli.stderr).text(), cli.exited,
    ]);
    expect(errors).toBe("");
    expect(status).toBe(0);
    expect(JSON.parse(body)).toEqual({ scannedFiles: 1, issues: [] });
    await Bun.write(map, JSON.stringify({ "https://example.invalid/voice.wav": "missing.wav" }));
    await expect(checkCompatibility(scene, { assetMapPath: map })).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("preflight shares the render's explicit asset map and public directory without executing code", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-compat-public-"));
  try {
    const src = join(root, "src"), assets = join(root, "public assets");
    const scene = join(src, "entry.tsx"), map = join(root, "offline assets.json"), env = join(root, "offline.env");
    await mkdir(src);
    await mkdir(join(assets, "図版"), { recursive: true });
    await Bun.write(join(assets, "図版", "扇 #1.png"), "metadata check only");
    await Bun.write(scene, [
      'import * as R from "remotion";',
      'import { staticFile as asset } from "remotion";',
      'const a = asset("図版/扇 #1.png");',
      'const b = R.staticFile("/図版/扇 #1.png");',
      'const c = asset("図版/まだない.png");',
      'const d = R.staticFile("../outside.png");',
      'const e = asset("図版");',
      'const f = asset("図版/" + dynamic);',
      'function local(asset: any) { return asset("fake.png"); }',
      'const g = <R.Img src="https://example.invalid/fan.png" />;',
      'throw new Error("must never be executed");',
    ].join("\n"));
    await Bun.write(join(root, "outside.png"), "must be outside public root");
    await Bun.write(map, JSON.stringify({ "https://example.invalid/fan.png": "public assets/図版/扇 #1.png" }));
    // A missing inherited map must not be read when the explicit flag is given.
    await Bun.write(env, "RENDRIX_ASSET_MAP=not-a-real-map.json\n");
    const expected = [
      [5, "remotion:staticFile.local-source"],
      [6, "remotion:staticFile.local-source"],
      [7, "remotion:staticFile.local-source"],
    ];
    expect((await checkCompatibility(src, { assetMapPath: map })).issues).toEqual([]);
    const report = await checkCompatibility(src, { assetMapPath: map, publicDir: assets });
    expect(report.issues.map(({ line, api }) => [line, api])).toEqual(expected);
    const bin = join(import.meta.dir, "../packages/rendrix/src/cli.ts");
    const cli = Bun.spawn([process.execPath, bin, "check-compatibility", "src", "--env-file",
      "offline.env", "--asset-map", "offline assets.json", "--public-dir", "public assets"],
    { cwd: root, stdout: "pipe", stderr: "pipe" });
    const [body, errors, status] = await Promise.all([
      new Response(cli.stdout).text(), new Response(cli.stderr).text(), cli.exited,
    ]);
    expect(errors).toBe("");
    expect(status).toBe(1);
    expect(JSON.parse(body)).toEqual(report);
    const unconfigured = await checkCompatibility(scene, { publicDir: assets });
    expect(unconfigured.issues.at(-1)?.api).toBe("remotion:Img.remote-source");
    const compatible = [
      'import { staticFile } from "remotion";',
      'const file = staticFile("図版/扇 #1.png");',
    ];
    await Bun.write(scene, compatible.join("\n"));
    expect((await checkCompatibility(scene, { publicDir: assets })).issues).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("CLI can follow a split Remotion entry without scanning unrelated or type-only files", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-compat-graph-"));
  try {
    const project = join(root, "project"), entry = join(project, "entry.tsx");
    await mkdir(join(project, "scenes"), { recursive: true });
    await Bun.write(entry, 'import { registerRoot } from "remotion";\nimport { Root } from "./scenes";\nimport type { Unused } from "./types";\nregisterRoot(Root);');
    await Bun.write(join(project, "scenes", "index.tsx"), 'export { Root } from "./root.tsx";');
    const scene = join(project, "scenes", "root.tsx");
    await Bun.write(scene, 'import "../entry";\nimport { delayRender } from "remotion";\nthrow new Error("do not execute");\nexport const Root = () => null;');
    await Bun.write(join(project, "types.ts"), 'import "@remotion/unused-types"; export type Unused = string;');
    await Bun.write(join(project, "unrelated.tsx"), 'import "@remotion/unrelated";');
    await Bun.write(join(root, "outside.ts"), 'import "@remotion/outside";');
    expect(await checkCompatibility(entry)).toEqual({ scannedFiles: 1, issues: [] });
    const cli = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", "check-compatibility", entry, "--follow-local"],
      { stdout: "pipe", stderr: "inherit" });
    const report = await new Response(cli.stdout).json() as Awaited<ReturnType<typeof checkCompatibility>>;
    expect(await cli.exited).toBe(1);
    expect(report.scannedFiles).toBe(3);
    expect(report.issues.map(({file, line, api}) => [file, line, api])).toEqual([
      [join("scenes", "root.tsx"), 2, "remotion:delayRender"],
    ]);
    await Bun.write(scene, 'import "../entry";\nimport "../../outside.ts";\nimport "./missing";\nexport const Root = () => null;');
    const outside = await checkCompatibility(entry, { followLocal: true });
    expect(outside.scannedFiles).toBe(3);
    expect(outside.issues.map(({line, api}) => [line, api])).toEqual([[2, "local-import:unresolved"], [3, "local-import:unresolved"]]);
    if (process.platform !== "win32") {
      await symlink(join(root, "outside.ts"), join(project, "linked.ts"));
      await Bun.write(scene, 'import "../linked"; export const Root = () => null;');
      const linked = await checkCompatibility(entry, { followLocal: true });
      expect(linked.scannedFiles).toBe(3);
      expect(linked.issues.map(({api}) => api)).toEqual(["local-import:unresolved"]);
    }
    await Bun.write(scene, 'import "../entry";\nexport const Root = () => null;');
    expect(await checkCompatibility(entry, { followLocal: true })).toEqual({ scannedFiles: 3, issues: [] });
    await expect(checkCompatibility(project, { followLocal: true })).rejects.toThrow("requires a single JS/TS entry file");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("CLI source root reaches shared files above the entry but not outside the project", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-compat-root-"));
  try {
    const project = join(root, "workspace"), entry = join(project, "src", "entry.tsx");
    await mkdir(join(project, "src"), { recursive: true });
    await Bun.write(entry, 'export { Root } from "../shared";\nimport "../../outside.ts";');
    await Bun.write(join(project, "shared.tsx"), 'import { delayRender } from "remotion";\nexport const Root = () => null;');
    await Bun.write(join(project, "unrelated.tsx"), 'import "@remotion/unrelated";');
    await Bun.write(join(root, "outside.ts"), 'import "@remotion/outside";');
    const narrow = await checkCompatibility(entry, { followLocal: true });
    expect(narrow.scannedFiles).toBe(1);
    expect(narrow.issues.map(({api}) => api)).toEqual(["local-import:unresolved", "local-import:unresolved"]);
    const cli = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", "check-compatibility", entry,
      "--follow-local", "--source-root", project], { stdout: "pipe", stderr: "inherit" });
    const report = await new Response(cli.stdout).json() as Awaited<ReturnType<typeof checkCompatibility>>;
    expect(await cli.exited).toBe(1);
    expect(report.scannedFiles).toBe(2);
    expect(report.issues.map(({file, api}) => [file, api])).toEqual([
      [join("src", "entry.tsx"), "local-import:unresolved"], ["shared.tsx", "remotion:delayRender"],
    ]);
    await expect(checkCompatibility(entry, { sourceRoot: project })).rejects.toThrow("requires --follow-local");
    await expect(checkCompatibility(entry, { followLocal: true, sourceRoot: entry })).rejects.toThrow("requires a local directory");
    await mkdir(join(project, "other"));
    await expect(checkCompatibility(entry, { followLocal: true, sourceRoot: join(project, "other") }))
      .rejects.toThrow("inside the selected source root");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("follow-local reaches literal lazy imports and require without evaluating the entry", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-compat-lazy-"));
  try {
    const entry = join(root, "entry.tsx"), bin = join(import.meta.dir, "../packages/rendrix/src/cli.ts");
    await Bun.write(entry, [
      'const load = () => import("./lazy");',
      'const legacy = () => require("./legacy.cjs");',
      'const missing = () => import("./missing");',
      'function ignored(require: (name: string) => unknown) { return require("./unrelated"); }',
      'const computed = (name: string) => import("./" + name);',
      'throw new Error("must not execute");',
    ].join("\n"));
    await Bun.write(join(root, "lazy.tsx"), 'import { delayRender } from "remotion";');
    await Bun.write(join(root, "legacy.cjs"), 'const { continueRender } = require("remotion");');
    await Bun.write(join(root, "unrelated.ts"), 'import "@remotion/unrelated";');
    expect(await checkCompatibility(entry)).toEqual({ scannedFiles: 1, issues: [] });
    const report = await checkCompatibility(entry, { followLocal: true });
    expect(report.scannedFiles).toBe(3);
    expect(report.issues.map(({ file, line, api }) => [file, line, api])).toEqual([
      ["entry.tsx", 3, "local-import:unresolved"],
      ["lazy.tsx", 1, "remotion:delayRender"],
      ["legacy.cjs", 1, "remotion:continueRender"],
    ]);
    const cli = Bun.spawn([process.execPath, bin, "check-compatibility", entry, "--follow-local"],
      { stdout: "pipe", stderr: "inherit" });
    expect(await new Response(cli.stdout).json()).toEqual(report);
    expect(await cli.exited).toBe(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("CLI finds missing finite loop durations and styles on wrappers that will not exist", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-compat-loop-layout-"));
  try {
    const scene = join(root, "scene.tsx");
    await Bun.write(scene, [
      'import { Sequence as Clip, Loop, Series } from "remotion";',
      'import { TransitionSeries as Scenes } from "@remotion/transitions";',
      'const none = "none", yes = true, n = -2;',
      'const a = <Clip loop={yes} />;',
      'const b = <Clip loop durationInFrames={null} />;',
      'const c = <Clip loop durationInFrames={12} />;',
      'const d = <Clip loop {...opts} />;',
      'const e = <Loop durationInFrames={0} times={n} />;',
      'const f = <Loop durationInFrames={10} times={0.5} {...opts} />;',
      'const g = <Loop durationInFrames={12} times={Infinity} />;',
      'const h = <Series style={{ opacity: .5 }} />;',
      'const i = <Series {...opts} style={{ opacity: .5 }} />;',
      'const j = <Series layout={none} className="layer" />;',
      'const k = <Series layout={none} style={null} />;',
      'const l = <Scenes layout={none} style={null} className="layer" />;',
      'const m = <Clip layout={none} style={{ opacity: .5 }} className="layer" />;',
      'const n2 = <Clip layout={none} style={maybe} className={maybe} />;',
      'const p = <Scenes layout="absolute-fill" style={{ opacity: .5 }} />;',
      'const q = <Loop times={runtime} durationInFrames={n} />;',
      'throw new Error("preflight must never execute this file");',
    ].join("\n"));
    const cli = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", "check-compatibility", scene],
      { stdout: "pipe", stderr: "inherit" });
    const report = await new Response(cli.stdout).json() as Awaited<ReturnType<typeof checkCompatibility>>;
    expect(report.issues.map(({ line, api }) => [line, api])).toEqual([
      [4, "remotion:Sequence.loop"],
      [5, "remotion:Sequence.loop"],
      [8, "remotion:Loop.durationInFrames"],
      [8, "remotion:Loop.times"],
      [11, "remotion:Series.style"],
      [13, "remotion:Series.className"],
      [15, "@remotion/transitions:TransitionSeries.style"],
      [15, "@remotion/transitions:TransitionSeries.className"],
      [16, "remotion:Sequence.style"],
      [16, "remotion:Sequence.className"],
      [19, "remotion:Loop.durationInFrames"],
    ]);
    expect(await cli.exited).toBe(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("preflight catches statically invalid media trims and loop-volume modes", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-compat-media-trims-"));
  try {
    const scene = join(root, "cuts.tsx");
    await Bun.write(scene, [
      'import { OffthreadVideo as Clip, Html5Audio } from "remotion";',
      'import * as Media from "@remotion/media";',
      'const negative = -1;',
      'const a = <Clip src="local.mp4" muted trimBefore={negative} />;',
      'const b = <Html5Audio src="local.wav" endAt={0} />;',
      'const c = <Media.Video src="local.mp4" startFrom={18} trimAfter={18} />;',
      'const d = <Media.Audio src="local.wav" trimBefore={1} durationInFrames={2.5} />;',
      'const e = <Clip durationInFrames={3} trimBefore={9007199254740990} />;',
      'const f = <Clip {...props} trimAfter={3.5} />;',
      'const g = <Clip trimBefore={-1} {...props} />;',
      'const h = <Clip {...props} trimBefore={2} trimAfter={1} />;',
      'const i = <Clip trimBefore={a} trimAfter={2} />;',
      'const j = <Clip trimBefore={0} trimAfter={1} durationInFrames={5} loopVolumeCurveBehavior="extend" />;',
      'const mode = "wrap";',
      'const k = <Media.Audio loopVolumeCurveBehavior={mode} />;',
      'const l = <Media.Audio loopVolumeCurveBehavior="unknown" {...props} />;',
      'throw new Error("must not run");',
    ].join("\n"));
    const cli = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", "check-compatibility", scene],
      { stdout: "pipe", stderr: "inherit" });
    const report = await new Response(cli.stdout).json() as Awaited<ReturnType<typeof checkCompatibility>>;
    expect(report.issues.map(({ line, api }) => [line, api])).toEqual([
      [4, "remotion:OffthreadVideo.trimBefore"],
      [5, "remotion:Html5Audio.endAt"],
      [6, "@remotion/media:Video.trimAfter"],
      [7, "@remotion/media:Audio.durationInFrames"],
      [8, "remotion:OffthreadVideo.durationInFrames"],
      [9, "remotion:OffthreadVideo.trimAfter"],
      [15, "@remotion/media:Audio.loopVolumeCurveBehavior"],
    ]);
    expect(report.issues[2]?.migration).toContain("exclusive");
    expect(await cli.exited).toBe(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("follow-local inspects the same relative modules as Bun's scoped-entry bundler", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-compat-bun-resolver-"));
  try {
    const entry = join(root, "entry.ts");
    const cases = [
      { importName: "ordinal", winner: "ordinal.jsx", others: ["ordinal.ts", "ordinal.js"] },
      { importName: "bridge.cjs", winner: "bridge.cts", others: ["bridge.ts"] },
      { importName: "exact.cjs", winner: "exact.cjs", others: ["exact.cts"] },
      { importName: "esm.js", winner: "esm.mts", others: ["esm.cts"] },
      { importName: "prefer-ts.js", winner: "prefer-ts.ts", others: ["prefer-ts.tsx", "prefer-ts.mts"] },
      { importName: "folder", winner: join("folder", "index.jsx"), others: [join("folder", "index.ts")] },
    ];
    await mkdir(join(root, "folder"));
    for (const [index, { winner, others }] of cases.entries()) {
      const moduleSource = (marker: string) => 'import { delayRender } from "remotion";\nconsole.log(delayRender, ' + JSON.stringify(marker) + ');';
      await Bun.write(join(root, winner), moduleSource("RENDRIX_WIN_" + index));
      for (const other of others) await Bun.write(join(root, other), moduleSource("RENDRIX_WRONG"));
    }
    await Bun.write(entry, cases.map(({ importName }) => 'import "./' + importName + '";').join("\n"));
    const bundle = await Bun.build({ entrypoints: [entry], target: "bun", external: ["remotion"] });
    expect(bundle.success).toBe(true);
    const js = await bundle.outputs[0]!.text();
    for (const index of cases.keys()) expect(js).toContain("RENDRIX_WIN_" + index);
    expect(js).not.toContain("RENDRIX_WRONG");

    const cli = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", "check-compatibility", entry, "--follow-local"],
      { stdout: "pipe", stderr: "inherit" });
    const report = await new Response(cli.stdout).json() as Awaited<ReturnType<typeof checkCompatibility>>;
    expect(await cli.exited).toBe(1);
    expect(report.scannedFiles).toBe(cases.length + 1);
    expect(report.issues.map(({file, api}) => [file, api]).sort()).toEqual(
      cases.map(({ winner }) => [winner, "remotion:delayRender"]).sort());
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test("checks TypeScript require import assignments without running the entry", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-compat-import-equals-"));
  try {
    const entry = join(root, "entry.tsx");
    await mkdir(join(root, "public"));
    await Bun.write(entry, [
      'import R = require("remotion");',
      'import bridge = require("./bridge.cjs");',
      'import type OnlyTypes = require("./ignored");',
      'import Player = require("@remotion/player");',
      'R.delayRender();',
      'R.staticFile("missing.png");',
      'const scene = <R.Audio playbackRate={0} src="voice.wav"/>;',
      'function shadow(R: { delayRender: () => void }) { R.delayRender(); }',
      'console.log(scene, bridge.label, Player, typeof shadow);',
      'throw new Error("never execute this fixture");',
    ].join("\n"));
    await Bun.write(join(root, "bridge.cts"), 'import "@remotion/unimplemented-bridge"; export const label = "REACHED_CTS";');
    await Bun.write(join(root, "ignored.ts"), 'import "@remotion/unimplemented-type-only"; export type T = string;');
    const bundle = await Bun.build({entrypoints: [entry], target: "bun", external: ["remotion", "@remotion/*", "react", "react/*"]});
    expect(bundle.success).toBe(true);
    const js = await bundle.outputs[0]!.text();
    expect(js).toContain("REACHED_CTS");
    expect(js).not.toContain("@remotion/unimplemented-type-only");
    const cli = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", "check-compatibility", entry, "--follow-local", "--public-dir", join(root,"public")],
      { stdout: "pipe", stderr: "inherit" });
    const report = await new Response(cli.stdout).json() as Awaited<ReturnType<typeof checkCompatibility>>;
    expect(await cli.exited).toBe(1);
    expect(report.scannedFiles).toBe(2);
    expect(report.issues.map(({ api }) => api).sort()).toEqual([
      "@remotion/player", "@remotion/unimplemented-bridge", "remotion:Audio.playbackRate",
      "remotion:delayRender", "remotion:staticFile.local-source",
    ].sort());
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("checks media and asset usage after direct destructuring of scoped module loaders", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-compat-loader-destructure-"));
  try {
    const entry = join(root, "entry.tsx"), publicDir = join(root, "public");
    await mkdir(publicDir);
    await Bun.write(entry, [
      'const { staticFile: local, OffthreadVideo: Clip, delayRender } = (require("remotion"));',
      'const { Audio: Sound } = await (import("@remotion/media"));',
      'const { getVideoMetadata: info } = await import("@remotion/media-utils");',
      'const video = <Clip src={local("missing.mp4")} onVideoFrame={() => {}} />;',
      'const sound = <Sound src="voice.wav" playbackRate={0} />;',
      'info("https://example.invalid/lesson.mp4");',
      'function shadow(require: any) {',
      '  const { Audio: LocalSound } = require("remotion");',
      '  return <LocalSound playbackRate={0} />;',
      '}',
      'const { Audio: DefaultSound = () => null } = require("remotion");',
      'const noGuess = <DefaultSound playbackRate={0} />;',
      'export {};', // Parse parenthesized top-level await in module context.
      'throw new Error("must not execute entry");',
    ].join("\n"));
    const expected = [
      "remotion:delayRender", "remotion:OffthreadVideo.onVideoFrame", "remotion:staticFile.local-source",
      "@remotion/media:Audio.playbackRate", "@remotion/media-utils:getVideoMetadata.remote-source",
    ].sort();
    const report = await checkCompatibility(entry, { publicDir });
    expect(report.issues.map(({ api }) => api).sort()).toEqual(expected);
    const cli = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", "check-compatibility", entry, "--public-dir", publicDir],
      { stdout: "pipe", stderr: "inherit" });
    expect(await new Response(cli.stdout).json()).toEqual(report);
    expect(await cli.exited).toBe(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("CLI finds invalid literal Sequence and Freeze frames without executing a project", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-frame-preflight-"));
  try {
    const path = join(dir, "clock.tsx");
    await Bun.write(path, [
      'import { Sequence as Clip, Freeze } from "remotion";',
      'import * as R from "remotion";',
      'const Cut = Clip, bad = -2;',
      'throw new Error("do not execute the entry");',
      'export default (props) => <>',
      '  <Cut from={1.5} />',
      '  <Clip durationInFrames={0} />',
      '  <Clip trimBefore={bad} />',
      '  <Clip freeze={-1} />',
      '  <Freeze frame={2.5} />',
      '  <R.Freeze frame="3" />',
      '  <Clip from={-20} durationInFrames={Infinity} trimBefore={0} freeze={null} />',
      '  <Freeze frame={0} />',
      '  <Clip from={1.5} {...props} />',
      '  <R.Freeze frame={props.frame} />',
      '  <Clip loop durationInFrames={0} />',
      '  <Clip {...props} from={1.5} />',
      '</>;',
    ].join("\n"));
    const cli = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", "check-compatibility", path],
      { stdout: "pipe", stderr: "inherit" });
    const report = await new Response(cli.stdout).json();
    expect(await cli.exited).toBe(1);
    expect(report.issues.map(({ line, api }: { line: number; api: string }) => [line, api])).toEqual([
      [6, "remotion:Sequence.from"], [7, "remotion:Sequence.durationInFrames"],
      [8, "remotion:Sequence.trimBefore"], [9, "remotion:Sequence.freeze"],
      [10, "remotion:Freeze.frame"], [11, "remotion:Freeze.frame"],
      [16, "remotion:Sequence.loop"], [17, "remotion:Sequence.from"],
    ]);
    expect(report.issues[0].column).toBe(8);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLI preflights static Composition, Still and Folder declarations without evaluating metadata", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-catalog-preflight-"));
  try {
    const path = join(dir, "entry.tsx");
    await Bun.write(path, [
      'import { Composition as C, Folder } from "remotion";',
      'import * as R from "remotion";',
      'const Comp = C, badID = "bad id", zero = 0;',
      'throw new Error("the checker must not execute this module");',
      'export default ({ props, dynamic }) => <>',
      '  <Comp id={badID} width={zero} height={8193} fps={241} durationInFrames="30" component={Scene} />',
      '  <R.Folder name="bad/path" />',
      '  <Folder />',
      '  <R.Still id="Poster" fps={30} durationInFrames={null} width={301} height={101} component={Scene} />',
      '  <C id="Metadata" width={0} calculateMetadata={() => ({ width: 301, height: 101, fps: 30, durationInFrames: 1 })} component={Scene} />',
      '  <C id="Odd" width={301} height={101} fps={30} durationInFrames={1} component={Scene} />',
      '  <C id="Unknown" width={dynamic} height={101} fps={30} durationInFrames={1} component={Scene} />',
      '  <C id="Potentially-overwritten" width={0} {...props} />',
      '  <R.Still id="Dynamic" fps={dynamic} {...props} />',
      '  <Folder {...props} name={dynamic} />',
      '  <C id="Missing" width={300} height={100} fps={30} component={Scene} />',
      '</>;',
    ].join("\n"));
    const cli = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", "check-compatibility", path],
      { stdout: "pipe", stderr: "inherit" });
    const report = await new Response(cli.stdout).json();
    expect(await cli.exited).toBe(1);
    expect(report.issues.map(({ line, api }: { line: number; api: string }) => [line, api])).toEqual([
      [6, "remotion:Composition.id"], [6, "remotion:Composition.width"], [6, "remotion:Composition.height"],
      [6, "remotion:Composition.fps"], [6, "remotion:Composition.durationInFrames"], [7, "remotion:Folder.name"],
      [8, "remotion:Folder.name"], [9, "remotion:Still.fps"], [9, "remotion:Still.durationInFrames"],
      [16, "remotion:Composition.durationInFrames"],
    ]);
    expect(report.issues[0].column).toBe(9);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLI catches literal crop errors on scoped Sequence and AnimatedImage without guessing dynamic props", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-crop-preflight-"));
  try {
    const path = join(dir, "crop.tsx");
    await Bun.write(path, [
      'import { Sequence as S, AnimatedImage as Image } from "remotion";',
      'import * as R from "remotion";',
      'const Sequence = S, bad = -.2, fifth = .2, clipping = { clipPath: "circle(50%)" };',
      'throw new Error("the preflight must not execute this file");',
      'export default ({ props, dynamic }) => <>',
      '  <Sequence cropLeft={bad} cropBottom="0.5" />',
      '  <R.AnimatedImage src="clip.gif" cropRight={1.1} />',
      '  <Image src="clip.gif" cropTop cropBottom={null} />',
      '  <S layout="none" cropRight={fifth} />',
      '  <S cropLeft={fifth} style={{ clipPath: "circle(50%)" }} />',
      '  <Image src="clip.gif" cropTop={0.7} style={{ ...props.style, ["clipPath"]: "circle(50%)" }} />',
      '  <S layout="none" cropLeft={0} />',
      '  <S cropLeft={0.6} cropRight={0.6} style={{ clipPath: "none" }} />',
      '  <S cropRight={1.2} {...props} />',
      '  <Image cropRight={dynamic} style={clipping} />',
      '  <S cropLeft={fifth} style={{ clipPath: "circle(50%)", ...props.style }} />',
      '  <S cropLeft={fifth} style={{ clipPath: "circle(50%)", [dynamic]: 0 }} />',
      '  <S cropLeft={fifth} style={{ clipPath: "circle(50%)", clipPath: "none" }} />',
      '  <S {...props} cropBottom={-1} />',
      '  <S layout="none" {...props} cropRight={fifth} />',
      '  <S cropLeft={fifth} style={{ clipPath: "circle(50%)", get clipPath() { return "none"; } }} />',
      '  <S cropLeft={fifth} style={clipping} />',
      '</>;',
    ].join("\n"));
    const cli = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", "check-compatibility", path],
      { stdout: "pipe", stderr: "inherit" });
    const report = await new Response(cli.stdout).json();
    expect(await cli.exited).toBe(1);
    expect(report.issues.map(({ line, api }: { line: number; api: string }) => [line, api])).toEqual([
      [6, "remotion:Sequence.cropLeft"], [6, "remotion:Sequence.cropBottom"],
      [7, "remotion:AnimatedImage.cropRight"], [8, "remotion:AnimatedImage.cropTop"],
      [8, "remotion:AnimatedImage.cropBottom"], [9, "remotion:Sequence.cropRight"],
      [10, "remotion:Sequence.cropLeft"], [11, "remotion:AnimatedImage.cropTop"], [19, "remotion:Sequence.cropBottom"],
    ]);
    expect(report.issues[0].column).toBe(13);
    expect(report.issues[5].migration).toContain('layout="absolute-fill"');
    expect(report.issues[6].migration).toContain("inline clipPath");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("migration CLI checks immutable dynamic module names without executing the entry", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-compat-module-alias-"));
  try {
    const entry = join(root, "scene.ts");
    await Bun.write(entry, [
      'const gpu = "three/webgpu"; const alias = gpu;',
      'void import(alias);',
      'const three = "three"; const THREE = await import(three);',
      'void THREE.Vector3; void THREE["WebGLRenderer"];',
      'const remotion = "remotion";',
      'const { delayRender: wait } = require(remotion);',
      'const R = require(remotion); void R.continueRender;',
      'let mutable = gpu; void import(mutable);',
      'function shadow(alias: string) { return import(alias); }',
      'function local(require: any) { return require(gpu); }',
      'throw new Error("must not execute");',
    ].join("\n"));
    const cli = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", "check-compatibility", entry],
      { stdout: "pipe", stderr: "inherit" });
    const report = await new Response(cli.stdout).json();
    expect(await cli.exited).toBe(1);
    expect(report.issues.map(({ line, api }: { line: number; api: string }) => [line, api])).toEqual([
      [2, "three/webgpu"],
      [4, "three:WebGLRenderer"],
      [6, "remotion:delayRender"],
      [7, "remotion:continueRender"],
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("preflight catches browser canvas creation before a context is requested", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-compat-canvas-creation-"));
  try {
    const file = join(root, "scene.ts");
    await Bun.write(file, [
      'const shape = "OffscreenCanvas";',
      'new OffscreenCanvas(64, 64);',
      'new (self[shape])(64, 64);',
      'document.createElement("canvas");',
      'const tag = "CANVAS"; globalThis.document["createElement"](tag);',
      'document.createElement("div");',
      'function mock(document: any, OffscreenCanvas: any, self: any) {',
      '  document.createElement("canvas"); new OffscreenCanvas(1, 1); new self.OffscreenCanvas(1, 1);',
      '}',
      'const unrelated = { OffscreenCanvas: class {} }; new unrelated.OffscreenCanvas();',
      'import Renderer = require("three/webgpu");',
      'throw new Error("preflight must not execute the source");',
    ].join("\n"));
    const cli = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", "check-compatibility", file],
      { stdout: "pipe", stderr: "inherit" });
    const report = await new Response(cli.stdout).json();
    expect(await cli.exited).toBe(1);
    expect(report.issues.map(({ line, api }: { line: number; api: string }) => [line, api])).toEqual([
      [2, "new OffscreenCanvas"],
      [3, "new OffscreenCanvas"],
      [4, "document.createElement:canvas"],
      [5, "document.createElement:canvas"],
      [11, "three/webgpu"],
    ]);
    expect(report.issues[0].migration).toContain("pre-render");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
