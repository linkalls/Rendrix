import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { AudioClip, frameData } from "rendrix";
import { render } from "rendrix/render";

const engine = process.env.RENDRIX_ENGINE;
const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const config = { width: 64, height: 48, fps: 30, durationInFrames: 36 };

async function run(...args: string[]) {
  const child = Bun.spawn([ffmpeg, "-v", "error", ...args], {stdout: "pipe", stderr: "pipe"});
  const [buffer, diagnostics, code] = await Promise.all([
    new Response(child.stdout).arrayBuffer(), new Response(child.stderr).text(), child.exited,
  ]);
  if (code !== 0) throw new Error(diagnostics);
  return buffer;
}

test("native AudioClip validates pitch modes and sends only explicit changes", () => {
  const declaration = (preservePitch?: boolean, toneFrequency?: number) => frameData(() =>
    <AudioClip src="cue.wav" durationInFrames={10} tempo={{rate: 1.5, preservePitch, toneFrequency}} />, config, 0).audio[0]?.tempo;
  expect(declaration()).not.toHaveProperty("varispeed");
  expect(declaration(true)).not.toHaveProperty("varispeed");
  expect(declaration(false)).toMatchObject({rate: 1.5, varispeed: true});
  expect(declaration(false, 1.25)).toMatchObject({ rate: 1.5, varispeed: true, pitch: 1.25 });
  expect(declaration(true, 1)).not.toHaveProperty("pitch");
  expect(() => declaration("false" as unknown as boolean)).toThrow("preservePitch must be a boolean");
  for (const invalid of [0.49, 2.01, NaN, Infinity]) {
    expect(() => declaration(true, invalid)).toThrow("toneFrequency must be between 0.5 and 2");
  }
});

test.skipIf(!engine)("scoped preservePitch controls decoded pitch without changing native pixels or clip boundaries", async () => {
  await mkdir("artifacts", {recursive: true});
  const dir = await mkdtemp(resolve("artifacts/rendrix-pitch-"));
  try {
    await run("-f", "lavfi", "-i", "sine=frequency=700:sample_rate=48000:duration=2", "-af", "volume=2",
      "-ac", "2", "-c:a", "pcm_s16le", join(dir, "cue.wav"));
    await run("-f", "lavfi", "-i", "testsrc2=size=64x48:rate=30:duration=2", "-i", join(dir, "cue.wav"),
      "-c:v", "libx264", "-threads", "1", "-c:a", "aac", join(dir, "clip.mp4"));
    const input = join(dir, "entry.tsx");
    const out = join(dir, "render.mp4");
    const rawFrames = join(dir, "frames.rgba");
    const entry = (videoPitch: string, audioPitch = videoPitch, secondRate = 0.5) => `import {Composition, Html5Audio, OffthreadVideo, Sequence, staticFile, registerRoot} from "remotion";
      function Scene() { return <>
        <Sequence durationInFrames={14}>
          <OffthreadVideo src={staticFile("clip.mp4")} trimBefore={3} trimAfter={18} playbackRate={1.5} ${videoPitch}/>
        </Sequence>
        <Sequence from={15}>
          <Html5Audio src={staticFile("cue.wav")} trimBefore={3} trimAfter={${secondRate === 1 ? 15 : 9}} playbackRate={${secondRate}} ${audioPitch}/>
        </Sequence>
        <Sequence from={29}>
          <Html5Audio src={staticFile("cue.wav")} trimBefore={3} trimAfter={9} playbackRate={1.5} loop ${audioPitch}/>
        </Sequence>
      </>; }
      registerRoot(() => <Composition component={Scene} id="Pitch" {...${JSON.stringify(config)}} />);`;
    const opts = { input, out, rawFrames, engine, renderer: "cpu" as const, remotionEntry: true, publicDir: dir };
    const decode = async () => new DataView(await run("-i", out, "-map", "0:a:0", "-ac", "2", "-f", "f32le", "pipe:1"));
    const magnitude = (pcm: DataView, frame: number, frequency: number) => {
      let x = 0, y = 0;
      for (let i = 0; i < 1920; i++) {
        const sample = pcm.getFloat32((frame * 1600 + i) * 8, true);
        const radians = i * frequency * 2 * Math.PI / 48000;
        x += sample * Math.cos(radians); y += sample * Math.sin(radians);
      }
      return Math.hypot(x, y) / 960;
    };
    const quiet = (pcm: DataView, start: number) => {
      let magnitude = 0;
      for (let i = 0; i < 1600; i++) magnitude = Math.max(magnitude, Math.abs(pcm.getFloat32((start * 1600 + i) * 8, true)));
      expect(magnitude).toBeLessThan(0.01);
    };
    await Bun.write(input, entry(""));
    const first = await render(opts);
    const baselineFrames = await Bun.file(rawFrames).arrayBuffer();
    const original = await decode();
    expect(first.probe.streams[0]?.nb_read_frames).toBe("36");
    expect(magnitude(original, 4, 700)).toBeGreaterThan(0.10);
    expect(magnitude(original, 20, 700)).toBeGreaterThan(0.10);

    await Bun.write(input, entry("preservePitch={false}"));
    const second = await render(opts);
    expect(second.probe.streams[0]?.nb_read_frames).toBe("36");
    expect(second.probe.streams[1]?.codec_name).toBe("aac");
    expect(await Bun.file(rawFrames).arrayBuffer()).toEqual(baselineFrames);
    const pitched = await decode();
    for (const [frame, hz] of [[4, 1050], [20, 350], [34, 1050]]) {
      expect(magnitude(pitched, frame, hz)).toBeGreaterThan(0.10);
      expect(magnitude(pitched, frame, 700)).toBeLessThan(0.025);
    }
    quiet(pitched, 12);
    quiet(pitched, 28);

    // Native video uses both pitch multipliers; standalone audio only shifts pitch.
    await Bun.write(input, entry("preservePitch={false} toneFrequency={1.25}", "toneFrequency={0.5}", 1));
    await render(opts);
    expect(await Bun.file(rawFrames).arrayBuffer()).toEqual(baselineFrames);
    const independent = await decode();
    expect(magnitude(independent, 4, 1312.5)).toBeGreaterThan(0.10);
    expect(magnitude(independent, 4, 1050)).toBeLessThan(0.025);
    expect(magnitude(independent, 20, 350)).toBeGreaterThan(0.10);
    expect(magnitude(independent, 34, 350)).toBeGreaterThan(0.10);
    quiet(independent, 12);
    quiet(independent, 28);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
