import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { listCompositions, render } from "../packages/rendrix/src/render";

const fixture = (name: string) => fileURLToPath(new URL("./fixtures/remotion-scope/" + name + ".jsx", import.meta.url));
const remotionEntry = true;
test("scoped Remotion entries list concurrently and repeat without leaking registration", async () => {
  const a = fixture("entry"), b = fixture("other");
  const names = async (file: string) => (await listCompositions(file, {remotionEntry})).map(x => [x.id,x.folder]);
  expect(await Promise.all([names(a),names(b),names(a)])).toEqual([
    [["Intro",["Examples"]]], [["Other",[]]], [["Intro",["Examples"]]],
  ]);
});
test("scoped Remotion mode identifies duplicate, absent, and unsupported registration", async () => {
  const load = (name: string) => listCompositions(fixture(name), {remotionEntry});
  await expect(load("twice")).rejects.toThrow("registerRoot more than once");
  await expect(load("missing")).rejects.toThrow("did not call registerRoot");
  await expect(load("unsupported")).rejects.toThrow(/delayRender/);
});
if (process.env.RENDRIX_ENGINE) test("unmodified Remotion-style entry renders CPU pixels and timing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-remotion-test-"));
  try {
    const out=join(dir,"remotion.mp4"), raw=join(dir,"frames.rgba");
    await render({input:fixture("entry"), remotionEntry, composition:"Intro", inputProps:{color:"#ff0000"}, out, rawFrames:raw, frames:2, renderer:"cpu"});
    const bytes = await readFile(raw), n = 96*64*4;
    expect(bytes.length).toBe(n*2);
    expect([...bytes.subarray(n-4,n)]).toEqual([255,0,0,255]);
    expect([...bytes.subarray(2*n-4,2*n)]).toEqual([0,0,255,255]);
    expect((await readFile(out)).subarray(4,8).toString()).toBe("ftyp");
  } finally { await rm(dir,{recursive:true,force:true}); }
}, 25000);

const cliPath = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
async function runCli(args: string[]) {
  const child = Bun.spawn([process.execPath, cliPath, ...args], { stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ]);
  return { code, stdout, stderr };
}

test("scoped Still is a one-frame composition with input props and async metadata", async () => {
  const input = fixture("still-registration");
  const { checkCompatibility } = await import("../packages/rendrix/src/check-compatibility");
  expect((await checkCompatibility(input)).issues).toEqual([]);
  expect(await listCompositions(input, { remotionEntry })).toEqual([
    { id: "Card", folder: ["Cards"], width: 32, height: 24, fps: 1, durationInFrames: 1 },
  ]);
  const inputProps = { size: 40, color: "#00ff00" };
  const { getCompositions } = await import("../packages/rendrix/src/render");
  const [selected] = await getCompositions({ input, remotionEntry, inputProps });
  expect(selected).toMatchObject({ width: 40, height: 24, fps: 1, durationInFrames: 1, props: inputProps });
});

test.skipIf(!process.env.RENDRIX_ENGINE)("a scoped Still exports a transparent native PNG", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-still-registration-"));
  try {
    const out = join(dir, "card.png");
    const params = ["still", fixture("still-registration"), "Card", out, "--frame", "0",
      "--remotion-entry", "--renderer", "cpu", "--transparent", "--props", '{"size":40,"color":"#00ff00"}'];
    const result = await runCli(params);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ width: 40, height: 24, frame: 0 });
    const decoded = Bun.spawnSync(["ffmpeg", "-v", "error", "-i", out,
      "-frames:v", "1", "-pix_fmt", "rgba", "-f", "rawvideo", "-threads", "1", "pipe:1"]);
    expect(decoded.exitCode).toBe(0);
    expect(decoded.stdout.byteLength).toBe(40 * 24 * 4);
    const sample = (x: number, y: number) => [...decoded.stdout.subarray((y * 40 + x) * 4, (y * 40 + x + 1) * 4)];
    expect(sample(0, 0)).toEqual([0, 0, 0, 0]);
    expect(sample(5, 4)).toEqual([0, 255, 0, 255]);
    const outside = await runCli(params.map((value, index) => index === 5 ? "1" : value));
    expect(outside.code).not.toBe(0);
    expect(outside.stderr).toMatch(/frame.*range|frame.*duration/i);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 25_000);


test("migration preflight checks known Solid crop props without executing the entry", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-solid-crop-preflight-"));
  try {
    const path = join(dir, "entry.tsx");
    await Bun.write(path, [
      'import { Solid as Tile } from "remotion";',
      'import * as R from "remotion";',
      'throw new Error("must not run");',
      'const a = <Tile width={10} height={10} cropLeft={1.1} />;',
      'const b = <R.Solid width={10} height={10} cropTop={0.25} style={{clipPath:"inset(0)"}} />;',
      'const c = <R.Solid width={10} height={10} cropTop={0} style={{clipPath:"inset(0)"}} />;',
      'const d = <Tile width={10} height={10} cropLeft={9} {...props} />;',
      'const e = <Tile width={10} height={10} {...props} cropBottom="25%" />;',
      'const local = (Tile: any) => <Tile cropLeft={2} />;',
    ].join("\n"));
    const result = await runCli(["check-compatibility", path]);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout).issues.map(({api}: {api: string}) => api)).toEqual([
      "remotion:Solid.cropLeft", "remotion:Solid.cropTop", "remotion:Solid.cropBottom",
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("migration preflight flags definite Solid canvas effects and density", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-solid-canvas-preflight-"));
  try {
    const path = join(dir, "entry.tsx");
    await Bun.write(path, [
      'import { Solid as Tile } from "remotion";',
      'import * as R from "remotion";',
      'const a = <Tile width={10} height={10} effects={[blur()]} />;',
      'const b = <R.Solid width={10} height={10} pixelDensity={2} />;',
      'const c = <Tile width={10} height={10} effects={[]} pixelDensity={1} />;',
      'const d = <Tile width={10} height={10} effects={[...optional]} pixelDensity={choose()} />;',
      'const e = <Tile width={10} height={10} effects={[blur()]} pixelDensity={3} {...props} />;',
      'const local = (Tile: any) => <Tile effects={[blur()]} pixelDensity={3} />;',
    ].join("\n"));
    const result = await runCli(["check-compatibility", path]);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout).issues.map(({api}: {api: string}) => api)).toEqual([
      "remotion:Solid.effects", "remotion:Solid.pixelDensity",
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("scoped Solid registers without requiring a canvas backend", async () => {
  const input = fixture("solid-layers");
  const { checkCompatibility } = await import("../packages/rendrix/src/check-compatibility");
  expect((await checkCompatibility(input)).issues).toEqual([]);
  expect((await listCompositions(input, { remotionEntry }))[0]).toMatchObject({ id: "Layers", durationInFrames: 4 });
});

test.skipIf(!process.env.RENDRIX_ENGINE)("scoped Solid draws retimed, hidden and edge-cropped native layers", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-solid-"));
  try {
    const input = fixture("solid-layers");
    const out = join(dir, "frames");
    const result = await runCli(["render-frames", input, out, "--composition", "Layers",
      "--remotion-entry", "--renderer", "cpu", "--transparent"]);
    expect(result.code).toBe(0);
    for (let frame = 0; frame < 4; frame++) {
      const decoded = Bun.spawnSync(["ffmpeg", "-v", "error", "-i", join(out, `frame-00000${frame}.png`),
        "-frames:v", "1", "-pix_fmt", "rgba", "-f", "rawvideo", "-threads", "1", "pipe:1"]);
      expect(decoded.exitCode).toBe(0);
      expect(decoded.stdout.byteLength).toBe(32 * 24 * 4);
      const pixel = (x: number, y: number) => {
        const offset = (y * 32 + x) * 4;
        return [...decoded.stdout.subarray(offset, offset + 4)];
      };
      expect(pixel(3, 4)).toEqual([255, 0, 0, 255]);
      expect(pixel(26, 17)).toEqual([0, 0, 0, 0]);
      expect(pixel(28, 3)).toEqual(frame === 2 ? [0, 255, 0, 255] : [0, 0, 0, 0]);
      const clear = [0, 0, 0, 0], yellow = [255, 255, 0, 255];
      expect(pixel(25, 10)).toEqual(frame === 0 ? yellow : clear);
      expect(pixel(29, 10)).toEqual(frame === 2 ? clear : yellow);
      expect(pixel(24, 21)).toEqual(frame === 1 ? [255, 0, 255, 255] : clear);
      expect(pixel(29, 21)).toEqual(frame < 2 ? [0, 255, 255, 255] : clear);
      for (const [x, y] of [[31, 10], [29, 7], [29, 14]]) expect(pixel(x, y)).toEqual(clear);
      if (frame === 1 || frame === 2) {
        const [red, green, blue, alpha] = pixel(15, 10);
        expect([green, alpha]).toEqual([0, 255]);
        expect(Math.abs(red - 127)).toBeLessThanOrEqual(1);
        expect(Math.abs(blue - 127)).toBeLessThanOrEqual(1);
      } else {
        expect(pixel(15, 10)).toEqual([255, 0, 0, 255]);
      }
    }
    const rejected = join(dir, "effects.png");
    const effects = await runCli(["still", input, "Layers", rejected, "--frame", "1",
      "--remotion-entry", "--renderer", "cpu", "--props", '{"effects":true}']);
    expect(effects.code).not.toBe(0);
    expect(effects.stderr).toContain("Solid canvas effects");
    const rate = await runCli(["still", input, "Layers", rejected, "--frame", "1",
      "--remotion-entry", "--renderer", "cpu", "--props", '{"invalidRate":true}']);
    expect(rate.code).not.toBe(0);
    expect(rate.stderr).toContain("Sequence playbackRate must be positive and finite");
    for (const [invalidCrop, message] of [["ratio", "Solid crop ratios"], ["style", "Solid crop cannot be combined"]]) {
      const invalid = await runCli(["still", input, "Layers", rejected, "--frame", "1",
        "--remotion-entry", "--renderer", "cpu", "--props", JSON.stringify({ invalidCrop })]);
      expect(invalid.code).not.toBe(0);
      expect(invalid.stderr).toContain(message);
    }
    expect(await Bun.file(rejected).exists()).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 25_000);

test("CLI rejects duplicate destinations and composition IDs before loading input", async () => {
  const input = "does-not-exist.tsx";
  for (const [cmd, flags, expected] of [
    ["render", ["Intro", "one.mp4", "--composition", "Other"], "composition ID only once"],
    ["render", ["Intro", "one.mp4", "--out", "two.mp4"], "output only once"],
    ["render", ["--out", "one.mp4", "--output", "two.mp4"], "output only once"],
    ["still", ["Intro", "--output", "one.png", "--composition", "Other"], "composition ID only once"],
    ["render", ["Intro", "one", "--output", "two", "--sequence"], "output only once"],
  ] as const) {
    const result = await runCli([cmd, input, ...flags]);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain(expected);
  }
});

if (process.env.RENDRIX_ENGINE) test("Render and still accept Remotion's positional composition and output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-cli-positional-"));
  try {
    const input = join(dir, "entry.jsx");
    await Bun.write(input, `
      import {AbsoluteFill, Composition, registerRoot} from "remotion";
      const Scene = ({color}) => <AbsoluteFill style={{backgroundColor:color}}/>;
      registerRoot(() => <>
        <Composition id="First" component={Scene} width={64} height={64} fps={25} durationInFrames={2} defaultProps={{color:"#00ff00"}}/>
        <Composition id="Detail" component={Scene} width={80} height={48} fps={30} durationInFrames={4} defaultProps={{color:"#0000ff"}}/>
      </>);
    `);
    const common = ["--remotion-entry", "--renderer", "cpu"];
    const path = (name: string) => join(dir, name);
    const success = async (cmd: string, args: string[]) => {
      const result = await runCli([cmd, input, ...args, ...common]);
      if (result.code) throw new Error(result.stderr);
      return JSON.parse(result.stdout);
    };
    const named = await success("render", ["--composition", "Detail", "--out", path("named.mp4")]);
    for (const [flags, file] of [
      [["Detail", path("positional.mp4")], "positional.mp4"],
      [["Detail", "--output", path("output.mp4")], "output.mp4"],
    ] as const) {
      const result = await success("render", [...flags]);
      expect(result.probe.streams).toEqual(named.probe.streams);
      expect(result.probe.streams[0]).toMatchObject({ width: 80, height: 48, nb_read_frames: "4" });
      expect(await readFile(path(file))).toEqual(await readFile(path("named.mp4")));
    }
    const audio = await success("render", ["Detail", path("four.wav")]);
    expect(audio).toMatchObject({ frames: 4, samples: 6400, channels: 2 });
    const still = await success("still", ["Detail", path("last.png"), "--frame=-1"]);
    expect(still).toMatchObject({ width: 80, height: 48, frame: 3 });
    await success("still", ["Detail", "--output", path("last-alias.png"), "--frame=-1"]);
    expect(await readFile(path("last-alias.png"))).toEqual(await readFile(path("last.png")));
    await success("render", ["--output", path("first.mp4"), "--composition", "First"]);
    const unknown = await runCli(["render", input, "Missing", path("missing.mp4"), ...common]);
    expect(unknown.code).not.toBe(0);
    expect(unknown.stderr).toContain("Missing");
    expect(await Bun.file(path("missing.mp4")).exists()).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 45_000);

test("scoped cancelRender preserves the authored error from awaited metadata", async () => {
  const { selectComposition } = await import("../packages/rendrix/src/render");
  const options = { input: fixture("cancel"), id: "Cancel", remotionEntry };
  await expect(selectComposition({ ...options, inputProps: { mode: "metadata" } }))
    .rejects.toThrow("authored metadata error");
  expect((await selectComposition(options)).id).toBe("Cancel");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("scoped cancelRender fails the CLI after the first frame without replacing the MP4", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-remotion-cancel-"));
  try {
    const out = join(dir, "cancel.mp4");
    const args = ["render", fixture("cancel"), "Cancel", out, "--renderer", "cpu", "--remotion-entry", "--progress"];
    const baseline = await runCli(args);
    expect(baseline.stderr).not.toContain("authored");
    expect(baseline.code).toBe(0);
    const original = await readFile(out);
    expect(original.subarray(4, 8).toString()).toBe("ftyp");
    for (const mode of ["error", "text"]) {
      const cancelled = await runCli([...args, "--props", JSON.stringify({ mode })]);
      expect(cancelled.code).not.toBe(0);
      expect(cancelled.stderr).toContain("Rendrix progress ");
      expect(cancelled.stderr).toContain("authored frame " + mode);
      expect(cancelled.stderr).not.toContain("unknown field");
      expect(cancelled.stdout.trim()).toBe("");
      expect(await readFile(out)).toEqual(original);
    }
    const { readdir } = await import("node:fs/promises");
    expect(await readdir(dir)).toEqual(["cancel.mp4"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test("migration preflight accepts scoped Remotion Artifact and the native CLI exports it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-artifact-migration-"));
  try {
    const input = join(dir, "entry.jsx");
    const supported = `
      import {Artifact as Sidecar, Composition, registerRoot} from "remotion";
      import * as Remotion from "remotion";
      const Scene = () => <div style={{width:64, height:64, backgroundColor:"#123456"}}>
        <Sidecar filename="note.txt" content="migration sidecar" />
        <Remotion.Artifact filename="second.txt" content="namespace sidecar" />
      </div>;
      registerRoot(() => <Composition id="ArtifactTest" component={Scene}
        width={64} height={64} fps={30} durationInFrames={1} />);
    `;
    await Bun.write(input, supported);
    const report = await runCli(["check-compatibility", input]);
    expect(report.code).toBe(0);
    expect(JSON.parse(report.stdout)).toEqual({scannedFiles:1, issues:[]});
    if (process.env.RENDRIX_ENGINE) {
      const artifacts = join(dir, "artifacts");
      const out = join(dir, "output.png");
      const result = await runCli(["still", input, "ArtifactTest", out,
        "--remotion-entry", "--renderer", "cpu", "--artifacts-dir", artifacts]);
      if (result.code) throw new Error(result.stderr);
      expect(await Bun.file(out).exists()).toBe(true);
      expect(await readFile(join(artifacts, "note.txt"), "utf8")).toBe("migration sidecar");
      expect(await readFile(join(artifacts, "second.txt"), "utf8")).toBe("namespace sidecar");
    }
    await Bun.write(input, supported + '\nimport {delayRender} from "remotion";\n');
    const unsupported = await runCli(["check-compatibility", input]);
    expect(unsupported.code).toBe(1);
    expect(JSON.parse(unsupported.stdout).issues.map((issue: {api: string}) => issue.api)).toEqual(["remotion:delayRender"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 20_000);
