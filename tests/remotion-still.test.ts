import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { render, renderStill, withPreviewSession, type PreviewSession } from "../packages/rendrix/src/render";
import { withPreviewPlayer, type PreviewPlayer } from "../packages/rendrix/src/player";
import { createPreviewPlayback, type FrameClock } from "../packages/rendrix/src/preview";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGNk+M/wn4GBgYGJAQoAHhgCAu/QjeYAAAAASUVORK5CYII=", "base64");
const scene = `
import React from "react";
import { AbsoluteFill, Composition, Img, Sequence, registerRoot, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
function Content({color}) {
  const f = useCurrentFrame();
  const {width} = useVideoConfig();
  return <AbsoluteFill style={{backgroundColor: f === 2 && width === 80 ? color : "#ff00ff"}}>
    <Img src={staticFile("badge.png")} width={8} height={8} style={{display:"block"}}/>
  </AbsoluteFill>;
}
function Video(props) { return <AbsoluteFill style={{backgroundColor:"#000000"}}>
  <Sequence from={2} durationInFrames={3} layout="none"><Content {...props}/></Sequence>
</AbsoluteFill>; }
registerRoot(() => <Composition id="Preview" component={Video} width={64} height={48} fps={12}
  durationInFrames={7} defaultProps={{color:"#ff0000"}}
  calculateMetadata={async({props})=>({width:80,durationInFrames:6,props})} />);`;

test("JPEG still options reject invalid input before starting a renderer", async () => {
  const args = { input: "does-not-exist.tsx", out: "x.jpg", frame: 0 };
  await expect(renderStill({ ...args, jpegQuality: 90 })).rejects.toThrow("requires JPEG");
  for (const jpegQuality of [-1, 101, 12.5, NaN]) {
    await expect(renderStill({ ...args, imageFormat: "jpeg", jpegQuality })).rejects.toThrow("0 to 100");
  }
  const p = Bun.spawn([process.execPath, cli, "still", args.input, "--out", args.out,
    "--frame", "0", "--image-format", "jpeg", "--jpeg-quality="], { stderr: "pipe", stdout: "ignore" });
  const [stderr, status] = await Promise.all([new Response(p.stderr).text(), p.exited]);
  expect(status).not.toBe(0);
  expect(stderr).toContain("--jpeg-quality requires an integer");
});

if (process.env.RENDRIX_ENGINE) test("native CLI still writes a real JPEG and preserves an existing file on failure", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-jpeg-"));
  try {
    const input = join(dir, "scene.jsx"), out = join(dir, "still.JPG"), low = join(dir, "low.jpeg");
    await mkdir(join(dir, "public"));
    await writeFile(join(dir, "public", "badge.png"), png);
    await writeFile(input, scene);
    await writeFile(out, "existing");
    const bad = join(dir, "ffmpeg-must-not-exist");
    const run = async (target: string, frame: number, quality: number) => {
      const p = Bun.spawn([process.execPath, cli, "still", input, "--renderer", "cpu", "--remotion-entry",
        "--frame", String(frame), "--timeout-ms", "10000", "--out", target, "--image-format=jpeg", "--jpeg-quality", String(quality),
        "--props", '{"color":"#0000ff"}'],
        { env: { ...process.env, RENDRIX_FFMPEG: bad, RENDRIX_FFPROBE: bad }, stdout: "pipe", stderr: "pipe" });
      const [stdout, stderr, status] = await Promise.all([
        new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited,
      ]);
      return { stdout, stderr, status };
    };
    expect((await run(out, 6, 100)).status).not.toBe(0);
    expect(await readFile(out, "utf8")).toBe("existing");
    expect((await run(join(dir, "wrong.png"), 4, 100)).stderr).toContain(".jpg or .jpeg extension");
    for (const [target, quality] of [[out, 100], [low, 0]] as const) {
      const result = await run(target, 4, quality);
      if (result.status !== 0) throw new Error(result.stderr);
      expect(JSON.parse(result.stdout)).toMatchObject({ complete: true, frame: 4, format: "jpeg", width: 80, height: 48 });
      const jpg = await readFile(target);
      expect([...jpg.subarray(0, 3)]).toEqual([255, 216, 255]);
      expect([...jpg.subarray(-2)]).toEqual([255, 217]);
    }
    expect((await readFile(out)).equals(await readFile(low))).toBe(false);
    const decoder = Bun.spawn([process.env.RENDRIX_FFMPEG ?? "ffmpeg", "-hide_banner", "-loglevel", "error",
      "-i", out, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], { stdout: "pipe", stderr: "inherit" });
    const [bytes, status] = await Promise.all([new Response(decoder.stdout).arrayBuffer(), decoder.exited]);
    expect(status).toBe(0);
    expect(bytes.byteLength).toBe(80 * 48 * 3);
    const rgb = new Uint8Array(bytes);
    const middle = (80 * 24 + 40) * 3;
    expect(rgb[middle]!).toBeLessThan(10);
    expect(rgb[middle + 1]!).toBeLessThan(10);
    expect(rgb[middle + 2]!).toBeGreaterThan(245);
    expect((await readdir(dir)).filter(x => x.includes(".partial.") || x === "wrong.png")).toEqual([]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 45000);

if (process.env.RENDRIX_ENGINE) test("still defaults to zero and resolves negative indices after metadata", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-still-index-"));
  try {
    const input = join(dir, "scene.jsx");
    await mkdir(join(dir, "public"));
    await writeFile(join(dir, "public", "badge.png"), png);
    await writeFile(input, scene);
    const args = { input, remotionEntry: true, renderer: "cpu" as const };
    const zero = join(dir, "zero.png"), first = join(dir, "first.png"), end = join(dir, "end.png"),
      last = join(dir, "last.png"), penultimate = join(dir, "penultimate.png"), viaCli = join(dir, "cli.png");
    expect(await renderStill({ ...args, out: zero })).toMatchObject({ frame: 0 });
    await renderStill({ ...args, out: first, frame: -6 });
    expect((await readFile(first)).equals(await readFile(zero))).toBe(true);
    await renderStill({ ...args, out: end, frame: 5 });
    expect(await renderStill({ ...args, out: last, frame: -1 })).toMatchObject({ frame: 5 });
    expect((await readFile(last)).equals(await readFile(end))).toBe(true);
    expect(await renderStill({ ...args, out: penultimate, frame: -2 })).toMatchObject({ frame: 4 });
    expect((await readFile(penultimate)).equals(await readFile(zero))).toBe(false);
    await expect(renderStill({ ...args, out: last, frame: -7 })).rejects.toThrow("Still frame must be");
    expect((await readFile(last)).equals(await readFile(end))).toBe(true);
    const run = async (flags: string[]) => {
      const p = Bun.spawn([process.execPath, cli, "still", input, "--renderer", "cpu", "--remotion-entry",
        ...flags], { stdout: "pipe", stderr: "pipe" });
      const [stdout, stderr, status] = await Promise.all([
        new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited,
      ]);
      if (status !== 0) throw new Error(stderr);
      return JSON.parse(stdout);
    };
    expect(await run([viaCli, "--frame", "-2"])).toMatchObject({ frame: 4 });
    expect((await readFile(viaCli)).equals(await readFile(penultimate))).toBe(true);
    expect(await run(["--output", viaCli])).toMatchObject({ frame: 0 });
    expect((await readFile(viaCli)).equals(await readFile(zero))).toBe(true);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 45000);

if (process.env.RENDRIX_ENGINE) test("random-access PNG exactly matches its native MP4 render frame without FFmpeg", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-still-"));
  try {
    const input = join(dir, "scene.jsx"), out = join(dir, "まだ.png");
    await mkdir(join(dir, "public"));
    await writeFile(join(dir, "public", "badge.png"), png);
    await writeFile(input, scene);
    const args = { input, remotionEntry: true, renderer: "cpu" as const, inputProps:{color:"#0000ff"} };
    const rawFrames=join(dir,"mp4.rgba");
    await render({...args, out:join(dir,"result.mp4"), rawFrames});
    await writeFile(out, "previous PNG bytes");
    await expect(renderStill({...args, out, frame:6})).rejects.toThrow("Still frame must be");
    expect(await readFile(out,"utf8")).toBe("previous PNG bytes");
    const bad = join(dir, "ffmpeg-must-not-exist");
    const p = Bun.spawn([process.execPath, cli, "still", input, "--renderer", "cpu", "--remotion-entry",
      "--frame", "4", "--out", out, "--props", JSON.stringify(args.inputProps)],
      {env:{...process.env,RENDRIX_FFMPEG:bad,RENDRIX_FFPROBE:bad},stdout:"pipe",stderr:"pipe"});
    const [stdout,stderr,exit]=await Promise.all([new Response(p.stdout).text(),new Response(p.stderr).text(),p.exited]);
    if(exit!==0)throw new Error(stderr);
    expect(JSON.parse(stdout)).toMatchObject({complete:true,frame:4,format:"png",width:80,height:48});
    expect((await readdir(dir)).filter(x=>x.includes(".partial."))).toEqual([]);
    const decoder = Bun.spawn([process.env.RENDRIX_FFMPEG ?? "ffmpeg", "-hide_banner", "-loglevel", "error",
      "-i", out, "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"], {stdout:"pipe",stderr:"inherit"});
    const [rgba,status] = await Promise.all([new Response(decoder.stdout).arrayBuffer(),decoder.exited]);
    expect(status).toBe(0);
    const raw=await readFile(rawFrames), stride=80*48*4, pic=Buffer.from(rgba);
    expect(raw.length).toBe(stride*6);
    expect(pic.equals(raw.subarray(stride*4,stride*5))).toBe(true);
    expect([...pic.subarray(0,4)]).toEqual([0,255,0,255]);
    const middle=(80*24+40)*4;
    expect([...pic.subarray(middle,middle+4)]).toEqual([0,0,255,255]);
  } finally { await rm(dir,{recursive:true,force:true}); }
},45000);

if (process.env.RENDRIX_ENGINE) test("scoped Remotion preview seeks match standalone PNGs and close before bundle cleanup", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-preview-api-"));
  try {
    const input = join(dir, "scene.jsx");
    await mkdir(join(dir, "public"));
    await writeFile(join(dir, "public", "badge.png"), png);
    await writeFile(input, scene);
    const args = { input, remotionEntry: true, renderer: "cpu" as const, inputProps: {color:"#0000ff"} };
    const frames = [4, 0, 5, 4];
    let escaped: PreviewSession | undefined;
    const sessionResult = await withPreviewSession(args, async session => {
      escaped = session;
      expect(session.durationInFrames).toBe(6);
      await expect(session.seek({frame:6,out:join(dir,"invalid.png")})).rejects.toThrow("Preview frame");
      await expect(session.seek({frame:0,out:join(dir,"wrong.svg")})).rejects.toThrow(".png extension");
      for (const [i,frame] of frames.entries()) {
        const out = join(dir, `seek-${i}.png`);
        expect(await session.seek({frame,out})).toEqual({frame,out,format:"png"});
      }
      return "scope result";
    });
    expect(sessionResult).toBe("scope result");
    await expect(escaped!.seek({frame:0,out:join(dir,"after.png")})).rejects.toThrow("closed");
    for (const [i,frame] of frames.entries()) {
      const out = join(dir, `single-${i}.png`);
      await renderStill({...args,out,frame});
      expect((await readFile(out)).equals(await readFile(join(dir,`seek-${i}.png`)))).toBe(true);
    }
    expect((await readFile(join(dir,"seek-0.png"))).equals(await readFile(join(dir,"seek-1.png")))).toBe(false);
    expect((await readdir(dir)).filter(x=>x.includes(".partial.") || /^(after|invalid)\.png$/.test(x))).toEqual([]);
    const sentinel = new Error("callback cancelled");
    let callerError;
    try { await withPreviewSession(args, async () => { throw sentinel; }); }
    catch (error) { callerError = error; }
    expect(callerError).toBe(sentinel);
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
}, 30000);

if (process.env.RENDRIX_ENGINE) test("host preview player coalesces seeks and returns native PNG bytes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-player-test-"));
  let escaped: PreviewPlayer | undefined;
  try {
    const input = join(dir, "scene.jsx");
    await mkdir(join(dir, "public"));
    await writeFile(join(dir, "public", "badge.png"), png);
    await writeFile(input, scene);
    const args = { input, remotionEntry: true, renderer: "cpu" as const, inputProps: { color: "#0000ff" } };
    const frames = await withPreviewPlayer(args, async player => {
      escaped = player;
      expect(player.durationInFrames).toBe(6);
      const a = player.request(0);
      const b = player.request(3);
      const c = player.request(4);
      expect(await a).toEqual({ status: "superseded" });
      expect(await b).toEqual({ status: "superseded" });
      const first = await c;
      const second = await player.request(5);
      if (first.status !== "ready" || second.status !== "ready") throw new Error("Expected two native PNG frames");
      expect(player.getSnapshot()).toMatchObject({ status: "ready", requested: 5, displayed: { frame: 5 } });
      // Leave a running request without awaiting the result. The scoped adapter
      // must drain it before closing the engine and removing temporary files.
      const pending = player.request(1);
      await Promise.resolve();
      return { first, second, pending };
    });
    expect(await frames.pending).toEqual({ status: "closed" });
    expect(await escaped!.request(1)).toEqual({ status: "closed" });
    for (const result of [frames.first, frames.second]) {
      const out = join(dir, `single-${result.frame}.png`);
      await renderStill({ ...args, out, frame: result.frame });
      expect(Buffer.from(result.value).equals(await readFile(out))).toBe(true);
    }
    expect(Buffer.from(frames.first.value).equals(Buffer.from(frames.second.value))).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);

if (process.env.RENDRIX_ENGINE) test("preview playback uses resolved timing and waits for the real final native frame", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-playback-"));
  try {
    const input = join(dir, "scene.jsx");
    await mkdir(join(dir, "public"));
    await writeFile(join(dir, "public", "badge.png"), png);
    await writeFile(input, scene);
    await withPreviewPlayer({ input, remotionEntry: true, renderer: "cpu" }, async player => {
      expect(player.fps).toBe(12);
      expect(player.durationInFrames).toBe(6);
      let now = 0;
      let handle = 0;
      const callbacks = new Map<number, (time: number) => void>();
      const clock: FrameClock = {
        now: () => now,
        request(callback) { callbacks.set(++handle, callback); return handle; },
        cancel(id) { callbacks.delete(id); },
      };
      const advance = (time: number) => {
        now = time;
        const due = [...callbacks.values()];
        callbacks.clear();
        for (const callback of due) callback(time);
      };
      const playback = createPreviewPlayback(player, player.fps, clock);
      const waitFor = (test: () => boolean, subscribe: (cb: () => void) => () => void) =>
        new Promise<void>(resolve => {
          if (test()) { resolve(); return; }
          const unsubscribe = subscribe(() => {
            if (test()) { unsubscribe(); resolve(); }
          });
        });
      try {
        const first = waitFor(() => player.getSnapshot().displayed?.frame === 0, player.subscribe);
        playback.play();
        await first;
        await Promise.resolve();
        const ended = waitFor(() => playback.getSnapshot().mode === "ended", playback.subscribe);
        advance(1000);
        // Let native final frame complete; clock may have queued a future tick.
        await ended;
        expect(playback.getSnapshot().frame).toBe(5);
        expect(player.getSnapshot().displayed?.frame).toBe(5);
        expect(callbacks.size).toBe(0);
      } finally { playback.dispose(); }
    });
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30000);

test("still scale rejects invalid factors before loading the project", async () => {
  for (const scale of [0, -1, 17, NaN, Infinity]) {
    await expect(renderStill({ input: "missing.tsx", out: "x.png", scale })).rejects.toThrow("at most 16");
  }
});

test.skipIf(!process.env.RENDRIX_ENGINE)("still scale rasterizes at a new pixel density while preserving CSS layout", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-scaled-still-"));
  try {
    const input = join(dir, "scene.jsx"), out = join(dir, "out.png"), jpeg = join(dir, "out.jpg");
    await writeFile(input, `
      import { AbsoluteFill, Composition, registerRoot, useVideoConfig } from "remotion";
      function Scene() {
        const {width,height} = useVideoConfig();
        return <AbsoluteFill style={{background:width===80 && height===48 ? "#0000ff" : "#ff00ff"}}>
          <style>{".patch { background:#00ff00 } @media (max-width: 81px) and (min-resolution: 1.5dppx) { .patch { background:#ff0000 } }"}</style>
          <div className="patch" style={{position:"absolute",left:8,top:8,width:16,height:16}} />
        </AbsoluteFill>;
      }
      registerRoot(() => <Composition id="Scale" component={Scene}
        width={64} height={48} durationInFrames={2} fps={30}
        calculateMetadata={async()=>({width:80})} />);
    `);
    async function run(path: string, scale: number, ...flags: string[]) {
      const result = Bun.spawn([process.execPath, cli, "still", input, path, "--remotion-entry",
        "--renderer", "cpu", "--scale", String(scale), ...flags], { stdout: "pipe", stderr: "pipe" });
      const [code, stdout, stderr] = await Promise.all([result.exited,
        new Response(result.stdout).text(), new Response(result.stderr).text()]);
      return { code, stdout, stderr };
    }
    async function decode(path: string) {
      const child = Bun.spawn([process.env.RENDRIX_FFMPEG ?? "ffmpeg", "-v", "error",
        "-i", path, "-f", "rawvideo", "-pix_fmt", "rgb24", "-threads", "1", "pipe:1"],
        { stdout: "pipe", stderr: "inherit" });
      const bytes = new Uint8Array(await new Response(child.stdout).arrayBuffer());
      expect(await child.exited).toBe(0);
      return bytes;
    }
    for (const scale of [0.5, 1.5, 2]) {
      const width = 80 * scale, height = 48 * scale;
      const result = await run(out, scale);
      if (result.code !== 0) throw new Error(result.stderr);
      expect(JSON.parse(result.stdout)).toMatchObject({ width, height, format: "png", frame: 0 });
      const file = await readFile(out);
      expect([file.readUInt32BE(16), file.readUInt32BE(20)]).toEqual([width, height]);
      const bytes = await decode(out);
      expect(bytes.length).toBe(width * height * 3);
      const at = (x: number,y: number) => [...bytes.subarray((y * width + x) * 3, (y * width + x) * 3 + 3)];
      expect(at(8 * scale - 1, 12 * scale)).toEqual([0,0,255]);
      expect(at(8 * scale, 12 * scale)).toEqual(scale >= 1.5 ? [255,0,0] : [0,255,0]);
      expect(at(24 * scale, 12 * scale)).toEqual([0,0,255]);
    }
    const jpg = await run(jpeg, 1.5, "--image-format", "jpeg");
    if (jpg.code !== 0) throw new Error(jpg.stderr);
    expect(JSON.parse(jpg.stdout)).toMatchObject({ width: 120, height: 72, format: "jpeg" });
    expect((await decode(jpeg)).length).toBe(120 * 72 * 3);

    const preserved = await readFile(out);
    expect((await run(out, 1.01)).stderr).toContain("whole pixels");
    expect(await readFile(out)).toEqual(preserved);
    await expect(renderStill({ input, out, scale: 1.1, remotionEntry: true })).rejects.toThrow("whole pixels");
    expect(await readFile(out)).toEqual(preserved);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 45000);

if (process.env.RENDRIX_ENGINE) test("still config overrides change logical layout and frame after metadata", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-still-config-"));
  try {
    const input = join(dir, "scene.jsx"), out = join(dir, "still.png"), api = join(dir, "api.png");
    await writeFile(input, `
      import React from "react";
      import {AbsoluteFill, Composition, registerRoot, useCurrentFrame, useVideoConfig} from "remotion";
      function Scene() {
        const {width, height, fps, durationInFrames} = useVideoConfig();
        const frame = useCurrentFrame();
        const valid = width === 41 && height === 25 && fps === 24 &&
          durationInFrames === 5 && frame === 4;
        return <AbsoluteFill style={{backgroundColor: valid ? "#00ff00" : "#ff00ff"}} />;
      }
      registerRoot(() => <Composition id="Layout" component={Scene} width={80} height={48} fps={12}
        durationInFrames={8} calculateMetadata={() => ({width: 60, durationInFrames: 3})} />);
    `);
    const run = async (flags: string[]) => {
      const proc = Bun.spawn([process.execPath, cli, "still", input, "Layout", out, "--remotion-entry",
        "--renderer", "cpu", "--frame", "-1", ...flags], { stdout: "pipe", stderr: "pipe" });
      const [stdout, stderr, status] = await Promise.all([
        new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited,
      ]);
      return { stdout, stderr, status };
    };
    const result = await run(["--width", "41", "--height", "25", "--fps", "24", "--duration", "5", "--scale", "2"]);
    if (result.status !== 0) throw new Error(result.stderr);
    expect(JSON.parse(result.stdout)).toMatchObject({ frame: 4, width: 82, height: 50 });
    const png = await readFile(out);
    expect(await renderStill({input, out: api, remotionEntry: true, composition: "Layout",
      renderer: "cpu", frame: -1, scale: 2, configOverrides: {width: 41, height: 25, fps: 24, durationInFrames: 5}
    })).toMatchObject({ frame: 4, width: 82, height: 50 });
    expect(await readFile(api)).toEqual(png);
    const decode = Bun.spawn([process.env.RENDRIX_FFMPEG ?? "ffmpeg", "-hide_banner", "-loglevel", "error",
      "-i", out, "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"], { stdout: "pipe", stderr: "inherit" });
    const [rgba, status] = await Promise.all([new Response(decode.stdout).arrayBuffer(), decode.exited]);
    expect(status).toBe(0);
    expect(rgba.byteLength).toBe(82 * 50 * 4);
    expect([...new Uint8Array(rgba).slice((82 * 25 + 41) * 4, (82 * 25 + 41) * 4 + 4)]).toEqual([0,255,0,255]);
    for (const flags of [["--width", "0"], ["--fps", "23.5"], ["--duration", "0"]]) {
      const rejected = await run(flags);
      expect(rejected.status).not.toBe(0);
      expect(rejected.stderr).toContain("requires a positive integer");
      expect(await readFile(out)).toEqual(png);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 45000);
