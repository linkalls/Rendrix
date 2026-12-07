import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { AudioClip, Freeze, Loop, Sequence, frameData, frameHtml } from "rendrix";
import { render } from "rendrix/render";
import { RemotionAudio } from "../packages/rendrix/src/remotion-audio";
import { VideoAudio } from "../packages/rendrix/src/media";

const config = { width: 64, height: 48, fps: 29, durationInFrames: 10 };
const engine = process.env.RENDRIX_ENGINE;

test("AudioClip follows sequence-local time and leaves still markup silent", () => {
  const scene = () => <Sequence from={3} durationInFrames={4}>
    <AudioClip src="cue.wav" durationInFrames={4} volume={frame => frame / 4} />
  </Sequence>;
  expect(frameData(scene, config, 2).audio).toEqual([]);
  expect(frameData(scene, config, 4).audio[0]).toMatchObject({ src: "cue.wav", frame: 1, gain: 0.25 });
  expect(frameData(scene, config, 7).audio).toEqual([]);
  expect(frameHtml(scene, config, 4)).not.toContain("cue.wav");
});

test("Freeze suppresses native audio declarations only inside an active freeze", () => {
  const scene = () => <>
    <AudioClip src="bed.wav" durationInFrames={10} />
    <Sequence from={1} durationInFrames={5}>
      <Freeze frame={0} active={frame => frame === 2}>
        <AudioClip src="voice.wav" durationInFrames={5} />
        <Freeze frame={4} active={false}>
          <VideoAudio src="clip.mp4" durationInFrames={5} />
        </Freeze>
      </Freeze>
    </Sequence>
    <Sequence from={1} durationInFrames={5} freeze={0}>
      <AudioClip src="frozen.wav" durationInFrames={5} />
    </Sequence>
  </>;
  const clocks = (frame: number) => frameData(scene, config, frame).audio.map(({ src, frame }) => [src, frame]);
  expect(clocks(2)).toEqual([["bed.wav", 2], ["voice.wav", 1], ["clip.mp4", 1]]);
  expect(clocks(3)).toEqual([["bed.wav", 3]]);
  expect(clocks(4)).toEqual([["bed.wav", 4], ["voice.wav", 3], ["clip.mp4", 3]]);
});

test("scoped Audio resets a default loop callback at the authored bound", () => {
  const scene = () => <RemotionAudio src="cue.wav" trimBefore={2} trimAfter={5} loop
    volume={frame => frame / 4} />;
  expect(frameData(scene, config, 2).audio[0]?.gain).toBe(0.5);
  expect(frameData(scene, config, 3).audio[0]?.gain).toBe(0);
  const noTrim = () => <RemotionAudio src="cue.wav" loop volume={() => 1} />;
  expect(() => frameData(noTrim, config, 3)).toThrow("needs trimAfter or endAt");
});

test("scoped Audio repeats the volume callback on the fractional output timeline", () => {
  const scene = () => <RemotionAudio src="cue.wav" trimBefore={2} trimAfter={7} loop playbackRate={1.5}
    volume={frame => frame / 4} />;
  expect(frameData(scene, config, 3).audio[0]?.gain).toBe(0.75);
  expect(frameData(scene, config, 4).audio[0]?.gain).toBe(0);
  expect(frameData(scene, config, 7).audio[0]?.gain).toBe(0);
  const noTrimEnd = () => <RemotionAudio src="cue.wav" loop playbackRate={1.5} />;
  expect(frameData(noTrimEnd, config, 3).audio[0]).toMatchObject({
    repeat: { rate: { numerator: 3, denominator: 2 } },
    tempo: { rate: 1.5 },
  });
  const extend = () => <RemotionAudio src="cue.wav" loop playbackRate={1.5}
    loopVolumeCurveBehavior="extend" volume={frame => frame / 4} />;
  expect(frameData(extend, config, 7).audio[0]?.gain).toBe(1.75);
});

test("an enclosing Loop extends the scoped Audio volume clock without moving the source clock", () => {
  const scene = (behavior?: "repeat" | "extend", muted = false) => () =>
    <Sequence from={1}><Loop durationInFrames={4} times={2}><Sequence from={1}>
      <RemotionAudio src="cue.wav" trimBefore={2} trimAfter={5}
        loopVolumeCurveBehavior={behavior} volume={frame => frame / 8} muted={muted} />
    </Sequence></Loop></Sequence>;
  expect(frameData(scene("extend"), config, 5).audio).toEqual([]);
  expect(frameData(scene("extend"), config, 3).audio[0]).toMatchObject({ frame: 1, gain: 0.125 });
  expect(frameData(scene(), config, 7).audio[0]).toMatchObject({ frame: 1, gain: 0.125 });
  expect(frameData(scene("repeat"), config, 7).audio[0]).toMatchObject({ frame: 1, gain: 0.125 });
  expect(frameData(scene("extend"), config, 7).audio[0]).toMatchObject({
    frame: 1, gain: 0.625, trim: { numerator: 2, denominator: config.fps },
  });
  expect(frameData(scene("extend", true), config, 7).audio).toEqual([]);
  expect(frameData(scene("extend"), config, 9).audio).toEqual([]);
});

test.skipIf(!engine)("AudioClip mixes with a static bed on a cropped timeline and preserves previous outputs on failure", async () => {
  await mkdir("artifacts", { recursive: true });
  const dir = await mkdtemp(resolve("artifacts/rendrix-audio-clip-"));
  const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
  const path = join(dir, "source.wav");
  const bed = join(dir, "bed.wav");
  const out = join(dir, "clip.mp4");
  const entry = join(dir, "entry.tsx");
  async function command(args: string[]) {
    const process = Bun.spawn([ffmpeg, "-v", "error", ...args], { stdout: "pipe", stderr: "inherit" });
    const bytes = await new Response(process.stdout).arrayBuffer();
    expect(await process.exited).toBe(0);
    return bytes;
  }
  try {
    for (const [destination, pan] of [[path, "c0=c0|c1=0*c0"], [bed, "c0=0*c0|c1=c0"]]) {
      await command(["-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000:duration=1",
        "-af", `volume=4,pan=stereo|${pan}`, "-c:a", "pcm_s16le", destination]);
    }
    const media = JSON.stringify(resolve("packages/rendrix/src/index.tsx"));
    await Bun.write(entry, `import { AudioClip, Sequence } from ${media};
      export const config = ${JSON.stringify(config)};
      export default function Scene() {
        return <Sequence from={5} durationInFrames={3}><AudioClip src="source.wav" durationInFrames={3} /></Sequence>;
      }`);
    const base = { input: entry, out, renderer: "cpu" as const, engine, startFrame: 2, endFrame: 9 };
    const result = await render({ ...base, audioTracks: [{ path: bed, gain: 0.5 }] });
    expect(result.probe.streams[0].nb_read_frames).toBe("7");
    expect(result.probe.streams[1].start_time).toBe("0.000000");
    const pcm = new DataView(await command(["-i", out, "-map", "0:a:0", "-f", "f32le", "pipe:1"]));
    const power = (first: number, last: number, channel: number) => {
      let sum = 0;
      for (let i = first; i < last; i++) sum += pcm.getFloat32(i * 8 + channel * 4, true) ** 2;
      return sum / (last - first);
    };
    expect(power(1200, 3500, 0)).toBeLessThan(0.001);
    expect(power(1200, 3500, 1)).toBeGreaterThan(0.015);
    expect(power(6000, 8500, 0)).toBeGreaterThan(0.06);
    expect(power(10800, 11400, 0)).toBeLessThan(0.001);
    const previous = await Bun.file(out).arrayBuffer();
    const source = await Bun.file(path).arrayBuffer();
    await expect(render({ ...base, rawFrames: path })).rejects.toThrow();
    expect(await Bun.file(out).arrayBuffer()).toEqual(previous);
    expect(await Bun.file(path).arrayBuffer()).toEqual(source);
    expect((await readdir(dir)).filter(name => name.includes(".partial."))).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);

test.skipIf(!engine)("scoped Remotion Audio supports trim, loop volume curves, and pitch-preserving tempo", async () => {
  await mkdir("artifacts", { recursive: true });
  const dir = await mkdtemp(resolve("artifacts/rendrix-remotion-audio-"));
  const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
  try {
    const assets = join(dir, "public");
    await mkdir(assets);
    const child = Bun.spawn([ffmpeg, "-v", "error", "-f", "lavfi", "-i",
      "sine=frequency=900:sample_rate=48000:duration=1", "-af", "volume=4", join(assets, "cue.wav")],
    { stdout: "ignore", stderr: "inherit" });
    expect(await child.exited).toBe(0);
    const input = join(dir, "entry.tsx");
    const entry = (loop: boolean, behavior?: "repeat" | "extend") => `import {Composition, Sequence, registerRoot, staticFile} from "remotion";
      import {Audio} from "@remotion/media";
      const Scene = () => <Sequence from={3}><Audio src={staticFile("cue.wav")} trimBefore={2} trimAfter={5} loop={${loop}} ${behavior ? `loopVolumeCurveBehavior="${behavior}" volume={frame => frame < 3 ? 1 : 0}` : ""}/></Sequence>;
      registerRoot(() => <Composition id="Sound" component={Scene} {...${JSON.stringify(config)}} />);`;
    await Bun.write(input, entry(false));
    const out = join(dir, "audio.mp4");
    const options = { input, out, engine, renderer: "cpu" as const, remotionEntry: true, publicDir: assets };
    const result = await render(options);
    expect(result.probe.streams[1].codec_name).toBe("aac");
    async function decode() {
      const decoder = Bun.spawn([ffmpeg, "-v", "error", "-i", out, "-map", "0:a:0", "-f", "f32le", "pipe:1"],
      { stdout: "pipe", stderr: "inherit" });
      const pcm = new DataView(await new Response(decoder.stdout).arrayBuffer());
      expect(await decoder.exited).toBe(0);
      return pcm;
    }
    let pcm = await decode();
    const peak = (from: number, to: number) => {
      let value = 0;
      for (let i = from; i < to; i++) value = Math.max(value, Math.abs(pcm.getFloat32(i * 8, true)));
      return value;
    };
    expect(peak(800, 4000)).toBeLessThan(0.01);
    expect(peak(6000, 9000)).toBeGreaterThan(0.2);
    expect(peak(11000, 14000)).toBeLessThan(0.01);
    await Bun.write(input, entry(true, "repeat"));
    await render(options);
    pcm = await decode();
    expect(peak(800, 4000)).toBeLessThan(0.01);
    expect(peak(11000, 14000)).toBeGreaterThan(0.2);
    await Bun.write(input, entry(true, "extend"));
    await render(options);
    pcm = await decode();
    expect(peak(6000, 9000)).toBeGreaterThan(0.2);
    expect(peak(11000, 14000)).toBeLessThan(0.01);
    for (const rate of [0.5, 2]) {
      await Bun.write(input, `import {Composition, Sequence, registerRoot, staticFile} from "remotion";
        import {Audio} from "@remotion/media";
        const Scene = () => <Sequence from={3}><Audio src={staticFile("cue.wav")}
          trimBefore={2} trimAfter={8} playbackRate={${rate}}/></Sequence>;
        registerRoot(() => <Composition id="Sound" component={Scene} {...${JSON.stringify(config)}} />);`);
      await render(options);
      pcm = await decode();
      expect(peak(800, 4000)).toBeLessThan(0.01);
      expect(peak(6200, 8600)).toBeGreaterThan(0.2);
      let risingCrossings = 0;
      for (let i = 6201; i < 8600; i++) {
        if (pcm.getFloat32((i - 1) * 8, true) <= 0 && pcm.getFloat32(i * 8, true) > 0) risingCrossings++;
      }
      expect(risingCrossings).toBeGreaterThanOrEqual(43);
      expect(risingCrossings).toBeLessThanOrEqual(47);
      if (rate === 2) expect(peak(11500, 14000)).toBeLessThan(0.01);
      else expect(peak(11500, 14000)).toBeGreaterThan(0.2);
    }
    await Bun.write(input, `import {Composition, Sequence, registerRoot, staticFile} from "remotion";
      import {Audio} from "@remotion/media";
      const Scene = () => <Sequence from={3}><Audio src={staticFile("cue.wav")}
        trimBefore={2} trimAfter={7} playbackRate={1.5} loop/></Sequence>;
      registerRoot(() => <Composition id="Sound" component={Scene} {...${JSON.stringify(config)}} durationInFrames={18} />);`);
    await render({ ...options, startFrame: 2 });
    pcm = await decode();
    expect(peak(100, 1100)).toBeLessThan(0.01);
    for (const start of [2400, 7900, 13400]) {
      expect(peak(start, start + 2400)).toBeGreaterThan(0.2);
      let crossings = 0;
      for (let i = start + 1; i < start + 2400; i++) {
        if (pcm.getFloat32((i - 1) * 8, true) <= 0 && pcm.getFloat32(i * 8, true) > 0) crossings++;
      }
      expect(crossings).toBeGreaterThanOrEqual(43);
      expect(crossings).toBeLessThanOrEqual(47);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!engine)("scoped Audio loops at changed speed to the decoded source end on cropped export", async () => {
  await mkdir("artifacts", { recursive: true });
  const dir = await mkdtemp(resolve("artifacts/rendrix-audio-eof-"));
  const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
  async function command(args: string[]) {
    const child = Bun.spawn([ffmpeg, "-v", "error", ...args], { stdout: "pipe", stderr: "inherit" });
    const bytes = await new Response(child.stdout).arrayBuffer();
    expect(await child.exited).toBe(0);
    return bytes;
  }
  try {
    const assets = join(dir, "public");
    await mkdir(assets);
    await command(["-f", "lavfi", "-i",
      "aevalsrc=0.35*sin(2*PI*900*t)*between(t\\,0.16\\,0.29):s=48000:d=0.41",
      "-c:a", "pcm_s16le", join(assets, "cue.wav")]);
    const input = join(dir, "entry.tsx");
    const out = join(dir, "loop.mp4");
    await Bun.write(input, `import {Composition, Sequence, registerRoot, staticFile} from "remotion";
      import {Audio} from "@remotion/media";
      const Scene = () => <Sequence from={3}><Audio src={staticFile("cue.wav")}
        trimBefore={2} playbackRate={1.5} loop/></Sequence>;
      registerRoot(() => <Composition id="Sound" component={Scene} width={64} height={48} fps={29} durationInFrames={125} />);`);
    const result = await render({ input, out, engine, renderer: "cpu", remotionEntry: true, publicDir: assets, startFrame: 6 });
    expect(result.probe.streams[0].nb_read_frames).toBe("119");
    expect(result.probe.streams[1].codec_name).toBe("aac");
    const pcm = new DataView(await command(["-i", out, "-map", "0:a:0", "-f", "f32le", "pipe:1"]));
    const sample = (i: number) => pcm.getFloat32(i * 8, true);
    const power = (first: number, length: number) => {
      let sum = 0;
      for (let i = first; i < first + length; i++) sum += sample(i) ** 2;
      return sum / length;
    };
    const trim = Math.floor(2 * 48000 / 29);
    const duration = (19680 - trim) / 1.5;
    for (const cycle of [1, 3, 9, 15]) {
      const start = Math.floor(3 * 48000 / 29 + cycle * duration) - Math.floor(6 * 48000 / 29);
      const center = start + Math.round((7680 - trim) / 1.5) + 1150;
      expect(power(start + 160, 1300)).toBeLessThan(0.001);
      expect(power(center, 1500)).toBeGreaterThan(0.022);
      let crossings = 0;
      for (let i = center + 1; i < center + 1500; i++) {
        if (sample(i - 1) <= 0 && sample(i) > 0) crossings++;
      }
      expect(crossings).toBeGreaterThanOrEqual(26);
      expect(crossings).toBeLessThanOrEqual(30);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);

test.skipIf(!engine)("scoped Html5Audio and media Audio match their distinct enclosing Loop volume clocks", async () => {
  await mkdir("artifacts", { recursive: true });
  const dir = await mkdtemp(resolve("artifacts/rendrix-outer-audio-"));
  const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
  async function command(args: string[]) {
    const process = Bun.spawn([ffmpeg, "-v", "error", ...args], { stdout: "pipe", stderr: "inherit" });
    const bytes = await new Response(process.stdout).arrayBuffer();
    expect(await process.exited).toBe(0);
    return bytes;
  }
  try {
    await command(["-f", "lavfi", "-i", "sine=frequency=900:sample_rate=48000:duration=1",
      "-af", "volume=4", join(dir, "cue.wav")]);
    const input = join(dir, "entry.tsx");
    const out = join(dir, "audio.mp4");
    await Bun.write(input, `import {Composition, Sequence, Loop, Html5Audio, registerRoot, staticFile} from "remotion";
      import {Audio} from "@remotion/media";
      const Scene = ({modern, behavior}) => {
        const Track = modern ? Audio : Html5Audio;
        return <Sequence from={2}><Loop durationInFrames={6} times={3}><Sequence from={1}>
          <Track src={staticFile("cue.wav")} trimBefore={2} trimAfter={7} volume={f => f < 6 ? 1 : 0}
            loopVolumeCurveBehavior={behavior} />
        </Sequence></Loop></Sequence>;
      };
      registerRoot(() => <Composition id="Sound" component={Scene} defaultProps={{modern:true,behavior:"extend"}}
        width={64} height={48} fps={30} durationInFrames={22} />);`);
    for (const modern of [true, false]) for (const behavior of ["repeat", "extend"]) {
      const result = await render({ input, out, engine, renderer: "cpu", remotionEntry: true, publicDir: dir,
        inputProps: { modern, behavior } });
      expect(result.probe.streams[0].nb_read_frames).toBe("22");
      expect(result.probe.streams[1].codec_name).toBe("aac");
      const pcm = new DataView(await command(["-i", out, "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-f", "f32le", "pipe:1"]));
      const peakAt = (frame: number) => {
        let max = 0;
        for (let i = frame * 1600 + 400; i < frame * 1600 + 1000; ++i) {
          max = Math.max(max, Math.abs(pcm.getFloat32(i * 4, true)));
        }
        return max;
      };
      expect(peakAt(1)).toBeLessThan(0.01);
      expect(peakAt(4)).toBeGreaterThan(0.15);
      for (const frame of [10, 16]) {
        if (modern || behavior === "repeat") expect(peakAt(frame)).toBeGreaterThan(0.15);
        else expect(peakAt(frame)).toBeLessThan(0.01);
      }
      expect(peakAt(21)).toBeLessThan(0.01);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
