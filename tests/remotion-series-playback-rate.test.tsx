import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement as h } from "react";
import * as native from "rendrix";
import { referenceFrame, remotion } from "./reference-remotion-ssr";

type Scope = Pick<typeof native, "Sequence" | "Series" | "useCurrentFrame">;
const config = { width: 40, height: 24, fps: 25, durationInFrames: 28 };
const clocks = (markup: string) => [...markup.matchAll(/data-clock="([^"]*)"/g)].map(match => match[1]);

test("Series and item speeds match pinned Remotion through overlaps, gaps, trim, and freeze", () => {
  for (const group of [1, .5, 1.25, 2]) {
    for (const [firstRate, secondRate] of [[1, 1], [2, .5], [1.5, 1], [.5, 1.5]] as const) {
      const scene = ({ Sequence, Series, useCurrentFrame }: Scope) => {
        const Mark = ({ name }: { name: string }) =>
          h("i", { "data-clock": name + ":" + Number(useCurrentFrame().toFixed(8)) });
        return () => <Sequence from={1} playbackRate={.8} layout="none">
          <Series playbackRate={group} layout="none">
            <Series.Sequence durationInFrames={6} offset={2} trimBefore={1} playbackRate={firstRate} layout="none">
              <Mark name="first" />
            </Series.Sequence>
            <Series.Sequence durationInFrames={3} offset={-1} trimBefore={2} playbackRate={secondRate} layout="none">
              <Mark name="second" />
            </Series.Sequence>
            <Series.Sequence durationInFrames={2} offset={1} freeze={1} layout="none">
              <Mark name="held" />
            </Series.Sequence>
          </Series>
        </Sequence>;
      };
      const Native = scene(native), Ref = scene(remotion);
      for (let f = 0; f < config.durationInFrames; f++) {
        expect(clocks(native.frameHtml(Native, config, f)), `${group} / ${firstRate} / ${secondRate}, frame ${f}`)
          .toEqual(clocks(referenceFrame(Ref, config, f)));
      }
    }
  }
});

test("Series rejects partial item spans and protects exact decimal boundaries", () => {
  const { Series, useCurrentFrame } = native;
  const Tag = ({ name }: { name: string }) => h("i", { "data-clock": name + ":" + useCurrentFrame() });
  const decimal = () => <Series layout="none">
    <Series.Sequence durationInFrames={14} playbackRate={.14} className="clip"><Tag name="slow" /></Series.Sequence>
    <Series.Sequence durationInFrames={2} layout="none"><Tag name="next" /></Series.Sequence>
  </Series>;
  const exactConfig = { ...config, durationInFrames: 104 };
  expect(native.frameHtml(decimal, exactConfig, 99)).toContain('class="clip"');
  expect(clocks(native.frameHtml(decimal, exactConfig, 100))).toEqual(["next:0"]);

  const partial = () => <Series layout="none">
    <Series.Sequence durationInFrames={5} playbackRate={2} />
  </Series>;
  expect(() => native.frameHtml(partial, config, 0)).toThrow("whole parent-frame span");
  const invalid = () => h(Series, { children: null, playbackRate: 0 });
  expect(() => native.frameHtml(invalid, config, 0)).toThrow("positive and finite");
  const unaligned = () => <Series playbackRate={2}>
    <Series.Sequence durationInFrames={3}><native.AudioClip src="tone.wav" durationInFrames={3} /></Series.Sequence>
  </Series>;
  expect(() => native.frameData(unaligned, config, 0)).toThrow("boundaries on whole output frames");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("CPU export composes Series audio rates and preserves the gap between clips", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-series-rate-"));
  try {
    const input = join(dir, "entry.jsx"), video = join(dir, "series.mp4"), wav = join(dir, "series.wav");
    const ffmpeg = process.env.RENDRIX_FFMPEG ?? "ffmpeg";
    function run(args: string[]) {
      const proc = Bun.spawnSync(args);
      if (proc.exitCode !== 0) throw new Error(proc.stderr.toString());
      return proc.stdout;
    }
    run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=800:sample_rate=48000:duration=0.5",
      "-ac", "2", "-c:a", "pcm_s16le", join(dir, "input.wav")]);
    await Bun.write(input, `
      import {AbsoluteFill, Composition, Html5Audio, Sequence, Series, registerRoot, staticFile} from "remotion";
      const Mark=({color,trim})=><AbsoluteFill style={{background:color}}>
        <Html5Audio src={staticFile("input.wav")} trimAfter={trim} preservePitch={false}/>
      </AbsoluteFill>;
      const Scene=()=><AbsoluteFill style={{background:"black"}}><Sequence from={1}>
        <Series playbackRate={.5}>
          <Series.Sequence durationInFrames={4} playbackRate={2}><Mark color="red" trim={4}/></Series.Sequence>
          <Series.Sequence durationInFrames={2} offset={1}><Mark color="lime" trim={2}/></Series.Sequence>
        </Series>
      </Sequence></AbsoluteFill>;
      registerRoot(()=><Composition id="Series" component={Scene} width={40} height={24} fps={25} durationInFrames={12}/>);
    `);
    run([process.execPath, "packages/rendrix/src/cli.ts", "render", input, "Series", video,
      "--renderer", "cpu", "--remotion-entry", "--public-dir", dir, "--separate-audio-to", wav]);
    const pixels = run([ffmpeg, "-v", "error", "-i", video, "-f", "rawvideo", "-pix_fmt", "rgb24", "-threads", "1", "-"]);
    expect(pixels.length).toBe(12 * 40 * 24 * 3);
    const color = (f: number) => {
      const i = ((f * 24 + 12) * 40 + 20) * 3;
      return pixels[i]! > 200 ? "R" : pixels[i + 1]! > 200 ? "G" : "K";
    };
    expect(Array.from({length: 12}, (_, f) => color(f)).join("")).toBe("KRRRRKKGGGGK");
    const pcm = run([ffmpeg, "-v", "error", "-i", wav, "-f", "s16le", "-"]);
    expect(pcm.length).toBe(12 * 1920 * 4);
    expect(pcm.subarray(5 * 1920 * 4, 7 * 1920 * 4).every(x => x === 0)).toBe(true);
    function power(frame: number, hz: number) {
      let re = 0, im = 0;
      for (let i = frame * 1920; i < (frame + 2) * 1920; i++) {
        const sample = pcm.readInt16LE(i * 4) / 32768, angle = 2 * Math.PI * hz * i / 48000;
        re += sample * Math.cos(angle); im += sample * Math.sin(angle);
      }
      return re * re + im * im;
    }
    expect(power(2,800)).toBeGreaterThan(1000);
    expect(power(2,800)).toBeGreaterThan(50 * power(2,400));
    expect(power(8,400)).toBeGreaterThan(1000);
    expect(power(8,400)).toBeGreaterThan(50 * power(8,800));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 45_000);
