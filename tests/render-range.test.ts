import { test, expect } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { render } from "../packages/rendrix/src/render";

const engine = process.env.RENDRIX_ENGINE;
const input = "tests/fixture.tsx";

test.skipIf(!engine)("range export matches full native RGBA and rebases encoded video", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-range-"));
  try {
    const full = join(dir, "full.rgba");
    const slice = join(dir, "slice.rgba");
    const base = { input, engine, renderer: "cpu" as const };
    await render({ ...base, out: join(dir, "full.mp4"), rawFrames: full });
    const result = await render({
      ...base, out: join(dir, "slice.mp4"), rawFrames: slice, startFrame: 1, endFrame: 3,
    });
    const stream = result.probe.streams[0];
    const stride = stream.width * stream.height * 4;
    expect(await Bun.file(slice).arrayBuffer()).toEqual(await Bun.file(full).slice(stride, stride * 3).arrayBuffer());
    expect(stream.nb_read_frames).toBe("2");
    expect(Number(stream.start_time)).toBe(0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!engine)("cancellation preserves an existing output and reaps the staged export", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-abort-"));
  const out = join(dir, "protected.mp4");
  const controller = new AbortController();
  let tornDown = false;
  try {
    await Bun.write(out, "previous output");
    await expect(render({
      input, out, engine, renderer: "cpu", frames: 2, signal: controller.signal,
      plugins: [{
        name: "abort-at-second-frame",
        transformFrame({ outputFrame }) {
          if (outputFrame === 1) controller.abort(new Error("test cancellation"));
        },
        teardown() { tornDown = true; },
      }],
    })).rejects.toThrow("test cancellation");
    expect(await Bun.file(out).text()).toBe("previous output");
    expect(await readdir(dir)).toEqual(["protected.mp4"]);
    expect(tornDown).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!engine)("concurrent no-overwrite exports publish only one MP4", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-no-overwrite-"));
  try {
    const out = join(dir, "output.mp4");
    const options = { input, out, engine, renderer: "cpu" as const, frames: 1, overwrite: false };
    const results = await Promise.allSettled([render(options), render(options)]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(await readdir(dir)).toEqual(["output.mp4"]);
    const previous = await Bun.file(out).arrayBuffer();
    await expect(render(options)).rejects.toThrow();
    expect(await Bun.file(out).arrayBuffer()).toEqual(previous);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!engine)("progress counts acknowledged frames and cancellation at the final acknowledgement preserves output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-progress-"));
  try {
    const out = join(dir, "output.mp4");
    await Bun.write(out, "previous output");
    const controller = new AbortController();
    const snapshots: number[][] = [];
    await expect(render({
      input, out, engine, renderer: "cpu", startFrame: 1, endFrame: 3, signal: controller.signal,
      onProgress(event) {
        snapshots.push([event.completedFrames, event.totalFrames, event.compositionFrame]);
        if (event.completedFrames === event.totalFrames) controller.abort(new Error("stop after final acknowledgement"));
      },
    })).rejects.toThrow("stop after final acknowledgement");
    expect(snapshots).toEqual([[1, 2, 1], [2, 2, 2]]);
    expect(await Bun.file(out).text()).toBe("previous output");
    expect(await readdir(dir)).toEqual(["output.mp4"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!engine)("render CLI no-overwrite creates a new MP4 and preserves an existing one", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-cli-no-overwrite-"));
  try {
    const out = join(dir, "output.mp4");
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    const command = [process.execPath, cli, "render", input, "--out", out,
      "--engine", engine!, "--renderer", "cpu", "--frames", "1", "--no-overwrite"];
    const first = Bun.spawnSync(command);
    if (first.exitCode !== 0) throw new Error(first.stderr.toString());
    expect(JSON.parse(first.stdout.toString()).probe.streams[0].nb_read_frames).toBe("1");
    const original = new Uint8Array(await Bun.file(out).arrayBuffer());
    const second = Bun.spawnSync(command);
    expect(second.exitCode).not.toBe(0);
    expect(second.stderr.toString()).toContain("Output already exists");
    expect(new Uint8Array(await Bun.file(out).arrayBuffer())).toEqual(original);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test.skipIf(!engine)("CLI progress emits acknowledgements on stderr and retains final JSON on stdout", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-cli-progress-"));
  try {
    const out = join(dir, "output.mp4");
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    const command = [process.execPath, cli, "render", input, "--out", out,
      "--engine", engine!, "--renderer", "cpu", "--start", "1", "--end", "3"];
    const tracked = Bun.spawnSync([...command, "--progress"]);
    if (tracked.exitCode !== 0) throw new Error(tracked.stderr.toString());
    expect(JSON.parse(tracked.stdout.toString()).probe.streams[0].nb_read_frames).toBe("2");
    const prefix = "Rendrix progress ", status = "Rendrix status ";
    const phases = (stderr: string) => stderr.split(/\r?\n/).filter(line => line.startsWith(status))
      .map(line => JSON.parse(line.slice(status.length)));
    const log = tracked.stderr.toString();
    const progress = log.split(/\r?\n/).filter(line => line.startsWith(prefix))
      .map(line => JSON.parse(line.slice(prefix.length)));
    expect(progress.map(event => [event.completedFrames, event.totalFrames, event.compositionFrame]))
      .toEqual([[1, 2, 1], [2, 2, 2]]);
    expect(progress.every(event => Number.isFinite(event.elapsedMs) && Number.isFinite(event.fps))).toBe(true);
    expect(phases(log)).toEqual([{ phase: "finalizing" }, { phase: "complete" }]);
    expect(log.lastIndexOf(prefix)).toBeLessThan(log.indexOf(status));

    // Simulate a competing writer arriving during the last frame, after
    // --no-overwrite preflight but before the native publication boundary.
    const entry = join(dir, "race.jsx"), contested = join(dir, "contested.mp4");
    await Bun.write(entry, `import { copyFileSync, constants } from "node:fs";
      import { Composition, registerRoot, useCurrentFrame } from "remotion";
      const Scene = () => {
        if (useCurrentFrame() === 1) copyFileSync(${JSON.stringify(out)}, ${JSON.stringify(contested)}, constants.COPYFILE_EXCL);
        return <div style={{width:64,height:48,background:"red"}}/>;
      };
      registerRoot(() => <Composition id="Race" component={Scene} width={64} height={48} fps={10} durationInFrames={2}/>);
    `);
    const failed = Bun.spawnSync([process.execPath, cli, "render", entry, "--remotion-entry", "--out", contested,
      "--engine", engine!, "--renderer", "cpu", "--no-overwrite", "--progress"]);
    expect(failed.exitCode, failed.stderr.toString()).toBe(1);
    expect(failed.stdout.toString()).toBe("");
    expect(failed.stderr.toString()).toContain("without overwriting");
    expect(phases(failed.stderr.toString())).toEqual([{ phase: "finalizing" }]);
    expect(await Bun.file(contested).arrayBuffer()).toEqual(await Bun.file(out).arrayBuffer());
    expect((await readdir(dir)).sort()).toEqual(["contested.mp4", "output.mp4", "race.jsx"]);

    const untracked = Bun.spawnSync(command);
    if (untracked.exitCode !== 0) throw new Error(untracked.stderr.toString());
    expect(untracked.stderr.toString()).not.toContain(prefix);
    expect(untracked.stderr.toString()).not.toContain(status);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const renderCli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));

test("CLI rejects ambiguous, unsafe, reversed and comma-separated ranges before opening an entry", () => {
  for (const [flags, message] of [
    [["--frames", "1-2", "--start", "0"], "Do not combine"],
    [["--frames", "1-", "--end", "2"], "Do not combine"],
    [["--frames", "2", "--end", "3"], "Choose either"],
    [["--frames", "3-1"], "inclusive end"],
    [["--frames", "1-9007199254740991"], "inclusive end"],
    [["--frames", "9007199254740992-"], "safe integers"],
    [["--frames", "0,2-4"], "one contiguous range"],
    [["--frames", "0,2"], "new directory instead of a media filename"],
  ] as const) {
    const result = Bun.spawnSync([process.execPath, renderCli, "render", "entry-not-read.tsx", "--out", "unused.mp4", ...flags]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain(message);
  }
});

test.skipIf(!engine)("Remotion-style inclusive and open CLI ranges produce the exact authored frames", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-cli-frames-"));
  try {
    const entry = join(dir, "entry.jsx");
    await Bun.write(entry, `
      import React from "react";
      import {AbsoluteFill, Composition, registerRoot, useCurrentFrame} from "remotion";
      function Scene() {
        const backgroundColor = ["black", "red", "lime", "blue"][useCurrentFrame()];
        return <AbsoluteFill style={{backgroundColor}} />;
      }
      registerRoot(() => <Composition id="Ranges" width={16} height={16} fps={10} durationInFrames={4} component={Scene} />);
    `);
    const command = [process.execPath, renderCli, "render", entry, "--renderer", "cpu", "--engine", engine!, "--remotion-entry"];
    const red = [255, 0, 0, 255], green = [0, 255, 0, 255], blue = [0, 0, 255, 255], black = [0, 0, 0, 255];
    for (const [range, pixels] of [
      ["1-2", [red, green]], ["2-", [green, blue]], ["2-2", [green]], ["2", [black, red]],
    ] as const) {
      const rgba = join(dir, `${range}.rgba`);
      const result = Bun.spawnSync([...command, "--out", join(dir, `${range}.mp4`), "--raw-frames", rgba, "--frames=" + range]);
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      const stream = JSON.parse(result.stdout.toString()).probe.streams[0];
      expect(stream.nb_read_frames).toBe(String(pixels.length));
      expect(Number(stream.start_time)).toBe(0);
      const raw = new Uint8Array(await Bun.file(rgba).arrayBuffer());
      expect(raw.length).toBe(pixels.length * 1024);
      for (const [index, pixel] of pixels.entries()) {
        expect([...raw.subarray(index * 1024, index * 1024 + 4)]).toEqual(pixel);
      }
    }
    const rejected = Bun.spawnSync([...command, "--out", join(dir, "unused.mp4"), "--frames=3-4"]);
    expect(rejected.exitCode).toBe(1);
    expect(await Bun.file(join(dir, "unused.mp4")).exists()).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test("CLI rejects invalid range-list outputs before opening the entry", () => {
  for (const [output, flags, message] of [
    ["unused.wav", ["--muted", "--start", "1"], "Do not combine"],
    ["unused.gif", ["--muted"], "MP4, MKV, MOV or WebM"],
    ["unused.mp4", ["--muted", "--start", "1"], "Do not combine"],
  ] as const) {
    const result = Bun.spawnSync([process.execPath, renderCli, "render", "entry-not-read.tsx",
      "--out", output, "--frames=0-1,3-4", ...flags]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toBe("");
    expect(result.stderr.toString()).toContain(message);
  }
});

test.skipIf(!engine)("Remotion-style disjoint muted video ranges retain source frame indices and encode a gapless timeline", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-disjoint-video-"));
  try {
    const entry = join(dir, "entry.jsx");
    await Bun.write(entry, `
      import React from "react";
      import {AbsoluteFill, Composition, registerRoot, useCurrentFrame, Audio} from "remotion";
      function Scene() {
        const backgroundColor = ["black", "red", "lime", "blue", "white", "cyan"][useCurrentFrame()];
        return <AbsoluteFill style={{backgroundColor}}><Audio src="./missing.wav" /></AbsoluteFill>;
      }
      registerRoot(() => <Composition id="Cuts" width={64} height={32} fps={10} durationInFrames={6} component={Scene} />);
    `);
    const command = [process.execPath, renderCli, "render", entry, "Cuts", "--renderer", "cpu",
      "--engine", engine!, "--remotion-entry", "--muted"];
    const pixels = [[255, 0, 0, 255], [0, 255, 0, 255], [255, 255, 255, 255], [0, 255, 255, 255]];
    for (const ext of ["mp4", "webm", "mov"]) {
      const out = join(dir, `cuts.${ext}`), raw = join(dir, `cuts-${ext}.rgba`);
      const result = Bun.spawnSync([...command, "--out", out, "--raw-frames", raw, "--frames=4-,1-2", "--progress"]);
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      const { streams } = JSON.parse(result.stdout.toString()).probe;
      expect(streams).toHaveLength(1);
      expect(streams[0]).toMatchObject({ codec_type: "video", nb_read_frames: "4" });
      const stride = 64 * 32 * 4;
      const bytes = new Uint8Array(await Bun.file(raw).arrayBuffer());
      expect(bytes.length).toBe(pixels.length * stride);
      expect(pixels.map((_, i) => [...bytes.subarray(i * stride, i * stride + 4)])).toEqual(pixels);
      expect([...result.stderr.toString().matchAll(/"compositionFrame":(\d+)/g)].map(match => Number(match[1])))
        .toEqual([1, 2, 4, 5]);
      const probe = Bun.spawnSync([Bun.which("ffprobe")!, "-v", "error", "-select_streams", "v:0",
        "-show_entries", "frame=best_effort_timestamp_time", "-of", "json", out]);
      if (probe.exitCode !== 0) throw new Error(probe.stderr.toString());
      const timestamps = JSON.parse(probe.stdout.toString()).frames.map((frame: {best_effort_timestamp_time: string}) =>
        Number(frame.best_effort_timestamp_time));
      expect(timestamps).toEqual([0, 0.1, 0.2, 0.3]);
    }
    for (const [range, reason] of [
      ["1-2,2-3", "must not overlap"], ["1-2,5-8", "inside the composition"], ["1-2,5-4", "inside the composition"],
    ] as const) {
      const out = join(dir, "protected.mp4");
      await Bun.write(out, "previous");
      const rejected = Bun.spawnSync([...command, "--out", out, `--frames=${range}`]);
      expect(rejected.exitCode).toBe(1);
      expect(rejected.stderr.toString()).toContain(reason);
      expect(await Bun.file(out).text()).toBe("previous");
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30000);

test.skipIf(!engine)("CLI saved cuts select exactly the same native MP4 frames as explicit ranges", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-cli-saved-cuts-"));
  try {
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    const entry = join(dir, "entry.jsx");
    await Bun.write(entry, `import { Composition, registerRoot, useCurrentFrame } from "remotion";
      const Scene = () => <div style={{width:64,height:64,background:["red","green","black","blue"][useCurrentFrame()]}}/>;
      registerRoot(() => <Composition id="Clip" component={Scene} width={64} height={64} fps={10} durationInFrames={4}/>);`);
    const cuts = join(dir, "cuts.json");
    await Bun.write(cuts, JSON.stringify([{ id: "Clip", ranges: [{ startFrame: 0, endFrame: 1 }, { startFrame: 3, endFrame: 4 }] }]));
    const run = (file: string, ...args: string[]) => Bun.spawnSync([process.execPath, cli, "render", entry,
      "--out", join(dir, file), "--engine", engine!, "--renderer", "cpu", "--remotion-entry", ...args]);
    const viaManifest = run("cuts.mp4", "--composition", "Clip", "--cuts", cuts);
    const viaFlags = run("flags.mp4", "--composition", "Clip", "--frames", "0-0,3-3");
    for (const result of [viaManifest, viaFlags]) {
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      const stream = JSON.parse(result.stdout.toString()).probe.streams[0];
      expect(stream.nb_read_frames).toBe("2");
      expect(Number(stream.start_time)).toBe(0);
    }
    const decode = (file: string) => {
      const result = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", join(dir, file),
        "-f", "rawvideo", "-pix_fmt", "rgb24", "-threads", "1", "pipe:1"]);
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      return new Uint8Array(result.stdout);
    };
    const pixels = decode("cuts.mp4");
    expect(pixels.length).toBe(2 * 64 * 64 * 3);
    expect(pixels).toEqual(decode("flags.mp4"));
    expect(pixels[0]).toBeGreaterThan(210);
    expect(pixels[64 * 64 * 3 + 2]).toBeGreaterThan(210);
    for (const [args, error] of [
      [["--cuts", cuts], "requires an explicit composition ID"],
      [["--composition", "Other", "--cuts", cuts], "No cut list for render composition: Other"],
      [["--composition", "Clip", "--cuts", cuts, "--start", "0"], "Choose either --frames or --cuts"],
      [["--composition", "Clip", "--cuts", cuts, "--cuts", cuts], "Pass --cuts only once"],
    ] as const) {
      const failure = run("invalid.mp4", ...args);
      expect(failure.exitCode).not.toBe(0);
      expect(failure.stderr.toString()).toContain(error);
    }
    expect(await Bun.file(join(dir, "invalid.mp4")).exists()).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!engine)("CLI narration manifest retains source audio at the packed MP4 positions", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-cli-narration-"));
  try {
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
    const entry = join(dir, "entry.jsx");
    await Bun.write(entry, `import { Composition, registerRoot } from "remotion";
      const Scene = () => <div style={{width:64,height:64,background:"black"}}/>;
      registerRoot(() => <Composition id="Clip" component={Scene} width={64} height={64} fps={10} durationInFrames={6}/>);`);
    const tone = join(dir, "voice.wav");
    const makeWav = Bun.spawnSync([ffmpeg, "-v", "error", "-f", "lavfi", "-i",
      "sine=frequency=1000:sample_rate=48000:duration=0.2", "-c:a", "pcm_s16le", tone]);
    if (makeWav.exitCode !== 0) throw new Error(makeWav.stderr.toString());
    const manifest = join(dir, "narration.json");
    await Bun.write(manifest, JSON.stringify([{ id: "Unused", wav: "missing.wav" }, { id: "Clip", wav: "voice.wav", startFrame: 4 }]));
    const cuts = join(dir, "cuts.json");
    await Bun.write(cuts, JSON.stringify([{ id: "Clip", ranges: [{ startFrame: 0, endFrame: 1 }, { startFrame: 4, endFrame: 5 }] }]));
    const run = (file: string, ...args: string[]) => Bun.spawnSync([process.execPath, cli, "render", entry,
      "--out", join(dir, file), "--engine", engine!, "--renderer", "cpu", "--remotion-entry", ...args]);
    const result = run("out.mp4", "Clip", "--cuts", cuts, "--narration-manifest", manifest);
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    const decoded = Bun.spawnSync([ffmpeg, "-v", "error", "-i", join(dir, "out.mp4"), "-map", "0:a:0",
      "-c:a", "pcm_s16le", "-ac", "1", "-ar", "48000", "-f", "s16le", "pipe:1"]);
    if (decoded.exitCode !== 0) throw new Error(decoded.stderr.toString());
    const samples = new DataView(decoded.stdout.buffer, decoded.stdout.byteOffset, decoded.stdout.byteLength);
    expect(samples.byteLength).toBeGreaterThanOrEqual(9000 * 2);
    const peak = (start: number, end: number) => {
      let max = 0;
      for (let i = start; i < end; i++) max = Math.max(max, Math.abs(samples.getInt16(i * 2, true)));
      return max;
    };
    expect(peak(960, 3840)).toBeLessThan(100);
    expect(peak(5760, 8640)).toBeGreaterThan(1000);
    for (const [args, error] of [
      [["--narration-manifest", manifest], "requires an explicit composition ID"],
      [["Other", "--narration-manifest", manifest], "No narration for render composition: Other"],
      [["Clip", "--narration-manifest", manifest, "--muted"], "requires unmuted audio output"],
      [["Clip", "--narration-manifest", manifest, "--audio-wav", tone], "Choose only one"],
      [["Clip", "--narration-manifest", manifest, "--narration-manifest", manifest], "Pass --narration-manifest only once"],
    ] as const) {
      const failure = run("invalid.mp4", ...args);
      expect(failure.exitCode).not.toBe(0);
      expect(failure.stderr.toString()).toContain(error);
    }
    expect(await Bun.file(join(dir, "invalid.mp4")).exists()).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!engine)("CLI combines saved cuts, props, narration, captions and chapters into one verified MP4", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-cli-chapter-manifest-"));
  try {
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    const entry = join(dir, "entry.jsx");
    await Bun.write(entry, `import { Composition, registerRoot } from "remotion";
      const Scene = ({tone}) => <div style={{width:"100%",height:"100%",background:tone}}/>;
      registerRoot(() => <Composition id="Clip" component={Scene} width={64} height={64} fps={10} durationInFrames={6}
        defaultProps={{tone:"red",width:64}} calculateMetadata={({props})=>({width:props.width})}/>);`);
    const cuts = join(dir, "cuts.json");
    await Bun.write(cuts, JSON.stringify([{ id: "Clip", ranges: [{ startFrame: 0, endFrame: 1 }, { startFrame: 4, endFrame: 5 }] }]));
    const chapters = join(dir, "chapters.json");
    await Bun.write(chapters, JSON.stringify([
      { id: "Other", chapters: [{ startFrame: 0, title: "Other composition" }] },
      { id: "Clip", chapters: [{ startFrame: 0, title: "Opening" }, { startFrame: 2, title: "Omitted" }, { startFrame: 4, title: "Ending" }] },
    ]));
    const run = (file: string, ...args: string[]) => Bun.spawnSync([process.execPath, cli, "render", entry,
      "--out", join(dir, file), "--engine", engine!, "--renderer", "cpu", "--remotion-entry", ...args]);
    const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
    const wav = Bun.spawnSync([ffmpeg,"-v","error","-f","lavfi","-i",
      "sine=frequency=1000:sample_rate=48000:duration=0.2","-c:a","pcm_s16le",join(dir,"voice.wav")]);
    if (wav.exitCode !== 0) throw new Error(wav.stderr.toString());
    const narration = join(dir,"narration.json");
    await Bun.write(narration, JSON.stringify([{id:"Clip",wav:"voice.wav",startFrame:4}]));
    const props = join(dir,"props.json");
    await Bun.write(props, JSON.stringify([{id:"Clip",props:{tone:"blue",width:80}}]));
    const captions = join(dir,"tracks.json");
    await Bun.write(captions, JSON.stringify([{captionsFile:"ja.srt",language:"jpn"},{captionsFile:"en.srt",language:"eng"}]));
    for (const [file, removed, retained] of [["ja.srt","削除","残る"],["en.srt","discarded","retained"]]) {
      await Bun.write(join(dir,file), "1\n00:00:00,200 --> 00:00:00,300\n"+removed+
        "\n\n2\n00:00:00,400 --> 00:00:00,500\n"+retained+"\n");
    }
    const result = run("out.mp4", "Clip", "--cuts", cuts, "--chapter-manifest", chapters,
      "--props-manifest",props,"--narration-manifest",narration,"--caption-manifest",captions);
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    const decode = (...args:string[]) => {
      const stream = Bun.spawnSync([ffmpeg,"-v","error","-i",join(dir,"out.mp4"),...args,"pipe:1"]);
      if(stream.exitCode!==0) throw new Error(stream.stderr.toString());
      return stream.stdout;
    };
    const first = decode("-map","0:v:0","-frames:v","1","-f","rawvideo","-pix_fmt","rgb24","-threads","1");
    expect(first.length).toBe(80*64*3);
    expect(first[0]).toBeLessThan(30);
    expect(first[2]).toBeGreaterThan(210);
    const audio = decode("-map","0:a:0","-c:a","pcm_s16le","-ac","1","-ar","48000","-f","s16le");
    const pcm = new DataView(audio.buffer,audio.byteOffset,audio.byteLength);
    expect(pcm.byteLength).toBeGreaterThanOrEqual(18000);
    const peak = (start:number,end:number) => {
      let value=0;
      for(let i=start;i<end;i++) value=Math.max(value,Math.abs(pcm.getInt16(i*2,true)));
      return value;
    };
    expect(peak(960,3840)).toBeLessThan(100);
    expect(peak(5760,8640)).toBeGreaterThan(1000);
    for(const [track,removed,retained] of [["0:s:0","削除","残る"],["0:s:1","discarded","retained"]]){
      const text = decode("-map",track,"-c:s","srt","-f","srt").toString();
      expect(text).toContain("00:00:00,100 --> 00:00:00,200");
      expect(text).toContain(retained);
      expect(text).not.toContain(removed);
    }
    const probe = Bun.spawnSync([Bun.which("ffprobe")!, "-v", "error", "-show_chapters", "-show_streams", "-of", "json", join(dir, "out.mp4")]);
    if (probe.exitCode !== 0) throw new Error(probe.stderr.toString());
    const metadata = JSON.parse(probe.stdout.toString());
    expect(metadata.streams.filter((stream:{codec_type:string})=>stream.codec_type==="subtitle")
      .map((stream:{tags:{language:string}})=>stream.tags.language)).toEqual(["jpn","eng"]);
    expect(metadata.chapters.map((chapter: { start_time: string; end_time: string; tags: { title: string } }) =>
      [Number(chapter.start_time), Number(chapter.end_time), chapter.tags.title])).toEqual([
      [0, 0.1, "Opening"], [0.1, 0.2, "Ending"],
    ]);
    for (const [file, args, error] of [
      ["invalid.mp4", ["--chapter-manifest", chapters], "requires an explicit composition ID"],
      ["invalid.mp4", ["Missing", "--chapter-manifest", chapters], "No chapters for render composition: Missing"],
      ["invalid.mp4", ["Clip", "--chapter-manifest", chapters, "--source-chapters", chapters], "Choose only one"],
      ["invalid.mp4", ["Clip", "--chapter-manifest", chapters, "--chapter-manifest", chapters], "Pass --chapter-manifest only once"],
      ["invalid.webm", ["Clip", "--chapter-manifest", chapters], "requires MP4 video output"],
    ] as const) {
      const failure = run(file, ...args);
      expect(failure.exitCode).not.toBe(0);
      expect(failure.stderr.toString()).toContain(error);
      expect(await Bun.file(join(dir, file)).exists()).toBe(false);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!engine)("CLI props preflight matches actual native MP4 dimensions and decoded pixels", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-cli-render-props-"));
  try {
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    const entry = join(dir, "entry.jsx");
    await Bun.write(entry, `import { Composition, registerRoot } from "remotion";
      const Scene = ({tone}) => <div style={{width:"100%",height:"100%",background:tone}}/>;
      registerRoot(() => <Composition id="Clip" component={Scene} width={64} height={64} fps={10} durationInFrames={1}
        defaultProps={{tone:"red",width:64}} calculateMetadata={({props})=>({width:props.width})}/>);`);
    const manifest = join(dir, "props.json");
    await Bun.write(manifest, JSON.stringify([{id:"Other",props:{tone:"green"}},{id:"Clip",props:{tone:"blue"}}]));
    const run = (file: string, ...args: string[]) => Bun.spawnSync([process.execPath, cli, "render", entry,
      "--out", join(dir, file), "--engine", engine!, "--renderer", "cpu", "--remotion-entry", ...args]);
    const args = ["--props", JSON.stringify({tone:"red",width:80}), "--props-manifest", manifest];
    const inspect = (...flags:string[]) => Bun.spawnSync([process.execPath, cli, "compositions", entry,
      "--remotion-entry", ...args, ...flags]);
    const preflight = inspect("--resolved", "--composition", "Clip");
    if (preflight.exitCode !== 0) throw new Error(preflight.stderr.toString());
    const [resolved] = JSON.parse(preflight.stdout.toString());
    expect([resolved.id,resolved.width,resolved.height,resolved.props.tone]).toEqual(["Clip",80,64,"blue"]);
    for (const [flags,message] of [
      [[], "needs --resolved"],
      [["--resolved"], "requires an explicit composition ID"],
      [["--resolved","--composition","Missing"], "No props for compositions composition: Missing"],
    ] as const) {
      const rejected = inspect(...flags);
      expect(rejected.exitCode).not.toBe(0);
      expect(rejected.stderr.toString()).toContain(message);
    }
    const result = run("out.mp4", "Clip", ...args);
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    const stream = JSON.parse(result.stdout.toString()).probe.streams[0];
    expect([stream.width, stream.height]).toEqual([80,64]);
    const decoded = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", join(dir,"out.mp4"),
      "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-threads", "1", "pipe:1"]);
    if (decoded.exitCode !== 0) throw new Error(decoded.stderr.toString());
    expect(decoded.stdout.length).toBe(80*64*3);
    expect(decoded.stdout[2]).toBeGreaterThan(210);
    expect(decoded.stdout[0]).toBeLessThan(30);
    for (const [args, error] of [
      [["--props-manifest", manifest], "requires an explicit composition ID"],
      [["Missing", "--props-manifest", manifest], "No props for render composition: Missing"],
      [["Clip", "--props-manifest", manifest, "--props-manifest", manifest], "Pass --props-manifest only once"],
    ] as const) {
      const failure = run("invalid.mp4", ...args);
      expect(failure.exitCode).not.toBe(0);
      expect(failure.stderr.toString()).toContain(error);
    }
    expect(await Bun.file(join(dir, "invalid.mp4")).exists()).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!engine)("CLI image exports use the selected props manifest before resolving metadata", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-cli-image-props-"));
  try {
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    const entry = join(dir, "entry.jsx");
    await Bun.write(entry, `import { Composition, registerRoot } from "remotion";
      const Scene = ({tone}) => <div style={{width:"100%",height:"100%",background:tone}}/>;
      registerRoot(() => <Composition id="Clip" component={Scene} width={64} height={64} fps={10} durationInFrames={2}
        defaultProps={{tone:"red",width:64}} calculateMetadata={({props})=>({width:props.width})}/>);`);
    const manifest = join(dir, "props.json");
    await Bun.write(manifest, JSON.stringify([{id:"Other",props:{tone:"green"}},{id:"Clip",props:{tone:"blue"}}]));
    const run = (command: string, file: string, ...args: string[]) =>
      Bun.spawnSync([process.execPath, cli, command, entry, "--out", join(dir, file), "--engine", engine!,
        "--renderer", "cpu", "--remotion-entry", "--image-format", "png", ...args]);
    for (const [command, name, flags] of [
      ["still", "still.png", ["--frame", "0"]],
      ["render-frames", "frames", ["--frames", "0-0"]],
      ["render", "sequence", ["--sequence", "--frames", "0"]],
    ] as const) {
      const result = run(command, name, ...flags, "--composition", "Clip", "--props", JSON.stringify({tone:"red",width:80}), "--props-manifest", manifest);
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      const output = join(dir, name);
      const images = command === "still" ? [output] : (await readdir(output)).filter(file => file.endsWith(".png")).map(file => join(output,file));
      expect(images.length).toBe(1);
      const bytes = await Bun.file(images[0]!).arrayBuffer();
      const header = new DataView(bytes);
      expect([header.getUint32(16), header.getUint32(20)]).toEqual([80,64]);
      const decoded = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", images[0]!,
        "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-threads", "1", "pipe:1"]);
      if (decoded.exitCode !== 0) throw new Error(decoded.stderr.toString());
      expect(Array.from(decoded.stdout.slice(0,3))).toEqual([0,0,255]);
    }
    const missing = run("still", "invalid.png", "--composition", "Missing", "--props-manifest", manifest);
    expect(missing.exitCode).not.toBe(0);
    expect(missing.stderr.toString()).toContain("No props for still composition: Missing");
    expect(await Bun.file(join(dir, "invalid.png")).exists()).toBe(false);
    const repeated = run("render-frames", "invalid-frames", "--composition", "Clip", "--props-manifest", manifest, "--props-manifest", manifest);
    expect(repeated.exitCode).not.toBe(0);
    expect(repeated.stderr.toString()).toContain("Pass --props-manifest only once");
    expect(await readdir(dir)).not.toContain("invalid-frames");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
