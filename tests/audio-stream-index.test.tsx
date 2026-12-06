import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { AudioClip, frameData } from "rendrix";
import { render } from "rendrix/render";
import { RemotionVideo } from "../packages/rendrix/src/remotion-video";

const config = { width: 64, height: 48, fps: 30, durationInFrames: 18 };
const engine = process.env.RENDRIX_ENGINE;
const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";

async function run(...args: string[]) {
  const proc = Bun.spawn([ffmpeg, "-v", "error", ...args], { stdout: "pipe", stderr: "pipe" });
  const [bytes, stderr, code] = await Promise.all([
    new Response(proc.stdout).arrayBuffer(), new Response(proc.stderr).text(), proc.exited,
  ]);
  if (code !== 0) throw new Error(stderr);
  return bytes;
}

test("audioStreamIndex rejects invalid ordinals and does not alter video markup", () => {
  for (const audioStreamIndex of [-1, 1.5, NaN, Infinity, 0x100000000]) {
    expect(() => frameData(() => <AudioClip src="test.wav" durationInFrames={2} audioStreamIndex={audioStreamIndex} />, config, 0))
      .toThrow("zero-based unsigned integer");
    expect(() => frameData(() => <RemotionVideo src="clip.mp4" muted audioStreamIndex={audioStreamIndex} />, config, 0))
      .toThrow("zero-based unsigned integer");
  }
  const first = frameData(() => <RemotionVideo src="clip.mp4" />, config, 0);
  const second = frameData(() => <RemotionVideo src="clip.mp4" audioStreamIndex={1} />, config, 0);
  expect(second.html).toBe(first.html);
  expect(second.audio[0]?.stream_index).toBe(1);
  expect(first.audio[0]?.stream_index).toBeUndefined();
});

test.skipIf(!engine)("scoped media exports both audio streams independently with the same source and rejects missing indices", async () => {
  await mkdir("artifacts", { recursive: true });
  const root = await mkdtemp(resolve("artifacts/rendrix-streams-"));
  const source = join(root, "tracks.mp4");
  const silent = join(root, "silent.mp4");
  const input = join(root, "entry.tsx");
  try {
    await run("-f", "lavfi", "-i", "color=blue:size=64x48:rate=30:duration=1",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1",
      "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000:duration=1",
      "-map", "0:v", "-map", "1:a", "-map", "2:a",
      "-af", "volume=2", "-c:a", "aac", "-c:v", "libx264", "-threads", "1", source);
    await run("-i", source, "-map", "0:v", "-c:v", "copy", silent);
    const entry = (scene: string) =>
      `import {Composition, Html5Video, OffthreadVideo, Html5Audio, Video, Audio, Sequence, staticFile, registerRoot} from "remotion";
      const src = staticFile("tracks.mp4");
      const Scene = () => <>${scene}</>;
      registerRoot(() => <Composition id="Tracks" component={Scene} {...${JSON.stringify(config)}}/>);`;
    const out = join(root, "tracks-render.mp4");
    const opts = { input, out, engine, renderer: "cpu" as const, remotionEntry: true, publicDir: root };
    const sequence = (from: number, node: string) => `<Sequence from={${from}} durationInFrames={6}>${node}</Sequence>`;
    const series = (names: string[]) => names.map((name, i) =>
      sequence(i * 6, `<${name} src={src} ${i === 0 ? "" : `audioStreamIndex={${i === 1 ? 1 : 0}}`} />`)).join("");
    const inspect = (bytes: ArrayBuffer) => {
      const pcm = new DataView(bytes);
      const magnitude = (region: number, hz: number) => {
        let real = 0, imaginary = 0;
        for (let sample = 0; sample < 4800; sample++) {
          const angle = sample * hz * 2 * Math.PI / 48_000;
          const value = pcm.getFloat32((region * 9600 + 2400 + sample) * 8, true);
          real += value * Math.cos(angle); imaginary += value * Math.sin(angle);
        }
        return Math.hypot(real, imaginary) / 2400;
      };
      for (const [region, hz] of [440, 880, 440].entries()) {
        expect(magnitude(region, hz)).toBeGreaterThan(0.10);
        expect(magnitude(region, hz === 440 ? 880 : 440)).toBeLessThan(0.01);
      }
    };
    const readStereo = (path: string) => run("-i", path, "-map", "0:a:0", "-ac", "2", "-f", "f32le", "pipe:1");
    await Bun.write(input, entry(series(["Html5Video", "OffthreadVideo", "Video"])));
    const result = await render({ ...opts, rawFrames: join(root, "video.rgba") });
    expect(result.probe.streams[0]?.nb_read_frames).toBe("18");
    expect(result.probe.streams[1]?.codec_name).toBe("aac");
    const video = new Uint8Array(await Bun.file(join(root, "video.rgba")).arrayBuffer());
    const stride = config.width * config.height * 4;
    expect(video.slice(stride * 8, stride * 9)).toEqual(video.slice(stride, stride * 2));
    inspect(await readStereo(out));

    await Bun.write(input, entry(series(["Html5Audio", "Audio", "Html5Audio"])));
    const wav = join(root, "tracks-render.wav");
    await render({ ...opts, out: wav });
    inspect(await readStereo(wav));

    async function expectMissing(path: string, message: string) {
      const child = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", "render", input, path,
        "--renderer", "cpu", "--remotion-entry", "--public-dir", root, "--engine", resolve(engine!)],
        {stdout: "ignore", stderr: "pipe"});
      const diagnostics = await new Response(child.stderr).text();
      expect(await child.exited).not.toBe(0);
      expect(diagnostics).toContain(message);
    }
    const savedMp4 = await Bun.file(out).arrayBuffer();
    const savedWav = await Bun.file(wav).arrayBuffer();
    await Bun.write(input, entry("<OffthreadVideo src={src} audioStreamIndex={2} />"));
    await expectMissing(out, "Audio stream 2 not found");
    await Bun.write(input, entry("<Html5Audio src={src} audioStreamIndex={2} />"));
    await expectMissing(wav, "Could not decode audio stream 2");
    expect(await Bun.file(out).arrayBuffer()).toEqual(savedMp4);
    expect(await Bun.file(wav).arrayBuffer()).toEqual(savedWav);
    await Bun.write(input, entry('<Html5Video src={staticFile("silent.mp4")} />'));
    const noAudio = await render(opts);
    expect(noAudio.probe.streams).toHaveLength(1);
    await Bun.write(input, entry('<Html5Video src={staticFile("silent.mp4")} audioStreamIndex={0} />'));
    await expectMissing(out, "Audio stream 0 not found");
    expect((await readdir(root)).filter(name => name.includes(".partial."))).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
