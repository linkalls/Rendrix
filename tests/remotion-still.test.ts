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
        "--frame", String(frame), "--out", target, "--image-format=jpeg", "--jpeg-quality", String(quality),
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
