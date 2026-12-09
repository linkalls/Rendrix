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

test("fractional Series cuts match the pinned renderer through parent rates, overlaps and gaps", () => {
  for (const group of [1, .5, 1.25, 2]) {
    for (const offset of [-1, 0, 2]) {
      const scene = ({ Sequence, Series, useCurrentFrame }: Scope) => {
        const Mark = ({ name }: { name: string }) =>
          h("i", { "data-clock": name + ":" + Number(useCurrentFrame().toFixed(8)) });
        return () => <Sequence from={1} playbackRate={.5} layout="none">
          <Series layout="none" playbackRate={group}>
            <Series.Sequence durationInFrames={5} playbackRate={2} offset={2} trimBefore={1} layout="none">
              <Mark name="first" />
            </Series.Sequence>
            <Series.Sequence durationInFrames={3} offset={offset} className="fractional" style={{opacity: .5}}>
              <Mark name="second" />
            </Series.Sequence>
            <Series.Sequence durationInFrames={3} playbackRate={2} layout="none" freeze={2}>
              <Mark name="held" />
            </Series.Sequence>
            <Series.Sequence durationInFrames={2} layout="none">
              <Mark name="after" />
            </Series.Sequence>
          </Series>
        </Sequence>;
      };
      const Native = scene(native), Ref = scene(remotion);
      for (let f = 0; f < 52; f++) {
        const cfg = { ...config, durationInFrames: 52 };
        const output = native.frameHtml(Native, cfg, f), ref = referenceFrame(Ref, cfg, f);
        expect(clocks(output), `${group} / ${offset}, frame ${f}`).toEqual(clocks(ref));
        expect(output.includes('class="fractional"')).toBe(ref.includes('class="fractional"'));
      }
    }
  }
});

test("fractional spans accumulate exactly without swallowing a cut frame", () => {
  const { Series, useCurrentFrame } = native;
  const Tag = ({ name }: { name: string }) => h("i", { "data-clock": name + ":" + useCurrentFrame() });
  const decimal = () => <Series layout="none">
    <Series.Sequence durationInFrames={14} playbackRate={.14} className="clip"><Tag name="slow" /></Series.Sequence>
    <Series.Sequence durationInFrames={2} layout="none"><Tag name="next" /></Series.Sequence>
  </Series>;
  const exactConfig = { ...config, durationInFrames: 104 };
  expect(native.frameHtml(decimal, exactConfig, 99)).toContain('class="clip"');
  expect(clocks(native.frameHtml(decimal, exactConfig, 100))).toEqual(["next:0"]);

  // Six 1/.6-frame spans must end at exactly frame 10, not 10.000...002.
  const repeat = () => <Series layout="none">
    {Array.from({ length: 6 }, (_, i) => <Series.Sequence key={i} durationInFrames={1} playbackRate={.6} layout="none">
      <Tag name={"clip" + i} />
    </Series.Sequence>)}
    <Series.Sequence durationInFrames={2} layout="none"><Tag name="next" /></Series.Sequence>
  </Series>;
  expect(clocks(native.frameHtml(repeat, config, 5))).toEqual(["clip3:0"]);
  expect(clocks(native.frameHtml(repeat, config, 9))).toEqual(["clip5:0.4"]);
  expect(clocks(native.frameHtml(repeat, config, 10))).toEqual(["next:0"]);
  // 50 * .58 can round below 29 on the visual parent clock. Both the
  // ending clip and the integer-origin sibling must use the exact cut.
  const enclosingDecimal = () => <Series layout="none" playbackRate={.58}>
    <Series.Sequence durationInFrames={29} playbackRate={2} layout="none"><Tag name="a" /></Series.Sequence>
    <Series.Sequence durationInFrames={29} playbackRate={2} layout="none"><Tag name="b" /></Series.Sequence>
    <Series.Sequence durationInFrames={2} layout="none"><Tag name="next" /></Series.Sequence>
  </Series>;
  expect(clocks(native.frameHtml(enclosingDecimal, exactConfig, 49))).toEqual(["b:27.84"]);
  expect(clocks(native.frameHtml(enclosingDecimal, exactConfig, 50))).toEqual(["next:0"]);
  const partialAudio = () => <Series layout="none">
    <Series.Sequence durationInFrames={5} playbackRate={2} layout="none">
      <native.AudioClip src="tone.wav" durationInFrames={4} />
    </Series.Sequence>
  </Series>;
  expect(() => native.frameData(partialAudio, config, 0)).toThrow("boundaries on whole output frames");
  const invalid = () => h(Series, { children: null, playbackRate: 0 });
  expect(() => native.frameHtml(invalid, config, 0)).toThrow("positive and finite");
  const unaligned = () => <Series playbackRate={2}>
    <Series.Sequence durationInFrames={3}><native.AudioClip src="tone.wav" durationInFrames={3} /></Series.Sequence>
  </Series>;
  expect(() => native.frameData(unaligned, config, 0)).toThrow("boundaries on whole output frames");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("CPU export preserves a fractional Series cut and its exact audio gap", async () => {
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
          <Series.Sequence durationInFrames={5} playbackRate={2}><Mark color="red" trim={5}/></Series.Sequence>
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
    expect(Array.from({length: 12}, (_, f) => color(f)).join("")).toBe("KRRRRRKKGGGG");
    const pcm = run([ffmpeg, "-v", "error", "-i", wav, "-f", "s16le", "-"]);
    expect(pcm.length).toBe(12 * 1920 * 4);
    expect(pcm.subarray(6 * 1920 * 4, 8 * 1920 * 4).every(x => x === 0)).toBe(true);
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

test.skipIf(!process.env.RENDRIX_ENGINE)("native muted video starts at the PTS of a fractional Series sibling", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-series-video-"));
  try {
    const ffmpeg = process.env.RENDRIX_FFMPEG ?? "ffmpeg";
    const source = join(dir,"source.mp4"), entry = join(dir,"entry.jsx"), out = join(dir,"video.mp4");
    const rgb = Uint8Array.from([[255,0,0],[0,255,0],[0,0,255],[255,255,0],[255,0,255]]
      .flatMap(color => Array.from({length:40 * 24}, () => color).flat()));
    function run(args: string[], stdin?: Uint8Array) {
      const proc = Bun.spawnSync(args, stdin ? { stdin } : {});
      if (proc.exitCode !== 0) throw new Error(proc.stderr.toString());
      return proc.stdout;
    }
    run([ffmpeg, "-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "40x24",
      "-framerate", "50", "-i", "pipe:0", "-c:v", "libx264rgb", "-crf", "0", "-bf", "0", source], rgb);
    await Bun.write(entry, `
      import {AbsoluteFill, Composition, OffthreadVideo, Series, registerRoot, staticFile} from "remotion";
      const Scene=()=><Series>
        <Series.Sequence durationInFrames={5} playbackRate={2}><AbsoluteFill style={{background:"white"}}/></Series.Sequence>
        <Series.Sequence durationInFrames={2}><OffthreadVideo muted src={staticFile("source.mp4")}/></Series.Sequence>
      </Series>;
      registerRoot(()=><Composition id="V" component={Scene} width={40} height={24} fps={25} durationInFrames={5}/>);
    `);
    run([process.execPath, "packages/rendrix/src/cli.ts", "render", entry, "V", out,
      "--renderer", "cpu", "--remotion-entry", "--public-dir", dir]);
    const decoded = run([ffmpeg, "-v", "error", "-i", out, "-f", "rawvideo", "-pix_fmt", "rgb24", "-threads", "1", "-"]);
    expect(decoded.length).toBe(5 * 40 * 24 * 3);
    const center = (frame: number) => {
      const i = ((frame * 24 + 12) * 40 + 20) * 3;
      return [...decoded.subarray(i, i + 3)].map(v => v > 220 ? 1 : 0);
    };
    expect(Array.from({length: 5}, (_, f) => center(f))).toEqual([
      [1,1,1], [1,1,1], [1,1,1], [0,1,0], [1,1,0],
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 45_000);
