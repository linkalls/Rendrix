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

test("a final open-ended Series item matches the pinned Remotion clock and parent cut", () => {
  const variants = [
    { firstRate: 1, tailRate: 1, group: 1, offset: 0, end: undefined },
    { firstRate: 2, tailRate: 1, group: 1, offset: 0, end: undefined },
    { firstRate: 2, tailRate: 2, group: 1, offset: 2, end: 16 },
    { firstRate: 2, tailRate: .5, group: .8, offset: -1, end: 17 },
    { firstRate: 2, tailRate: 2, group: 1.25, offset: 1, end: 19 },
    { firstRate: 2, tailRate: .5, group: .58, offset: -1, end: undefined },
  ];
  for (const { firstRate, tailRate, group, offset, end } of variants) {
    const scene = ({ Sequence, Series, useCurrentFrame, useVideoConfig }: Scope & Pick<typeof native, "useVideoConfig">) => {
      const Mark = () => h("i", { "data-clock": Number(useCurrentFrame().toFixed(8)) + ":" + useVideoConfig().durationInFrames });
      return () => <Sequence from={2} durationInFrames={end} layout="none">
        <Series playbackRate={group}>
          <Series.Sequence durationInFrames={5} playbackRate={firstRate} />
          <Series.Sequence durationInFrames={Infinity} offset={offset} trimBefore={3}
            playbackRate={tailRate} className="tail" style={{ opacity: .7 }}>
            <Mark />
          </Series.Sequence>
          {false}
        </Series>
      </Sequence>;
    };
    const Native = scene({ ...native, useVideoConfig: native.useRemotionVideoConfig });
    const Ref = scene(remotion);
    let active = 0;
    for (let f = 0; f < config.durationInFrames; f++) {
      const real = native.frameHtml(Native, config, f);
      const expected = referenceFrame(Ref, config, f);
      expect(clocks(real), [firstRate, tailRate, group, offset, end, f].join("/")).toEqual(clocks(expected));
      expect(real.includes('class="tail"')).toBe(expected.includes('class="tail"'));
      if (clocks(real).length) active++;
    }
    expect(active).toBeGreaterThan(5);
  }
  const { Series } = native;
  const invalid = () => <Series>
    <Series.Sequence durationInFrames={Infinity}>Cannot be first</Series.Sequence>
    <Series.Sequence durationInFrames={3} />
  </Series>;
  expect(() => native.frameHtml(invalid, config, 0)).toThrow("Only the final Series.Sequence");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("open-ended final Series scene follows exact cuts into native CPU video and PCM", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-series-tail-"));
  try {
    const ffmpeg = process.env.RENDRIX_FFMPEG ?? "ffmpeg";
    const input = join(dir, "entry.jsx"), video = join(dir, "series.mp4"), wav = join(dir, "sound.wav");
    const run = (args: string[]) => {
      const p = Bun.spawnSync(args);
      if (p.exitCode !== 0) throw new Error(p.stderr.toString());
      return p.stdout;
    };
    run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=800:sample_rate=48000:duration=0.8",
      "-ac", "2", "-c:a", "pcm_s16le", join(dir, "tone.wav")]);
    await Bun.write(input, `
      import {AbsoluteFill, Composition, Html5Audio, Sequence, Series, registerRoot, staticFile} from "remotion";
      function Scene() {
        return <AbsoluteFill style={{background:"black"}}>
          <Sequence from={1} durationInFrames={10}>
            <Series>
              <Series.Sequence durationInFrames={5} playbackRate={2}><AbsoluteFill style={{background:"red"}}/></Series.Sequence>
              <Series.Sequence durationInFrames={7} playbackRate={2}><AbsoluteFill style={{background:"lime"}}/></Series.Sequence>
              <Series.Sequence durationInFrames={Infinity} trimBefore={1} playbackRate={.5}>
                <AbsoluteFill style={{background:"blue"}}/>
                <Html5Audio src={staticFile("tone.wav")} preservePitch={false}/>
              </Series.Sequence>
            </Series>
          </Sequence>
        </AbsoluteFill>;
      }
      registerRoot(()=><Composition id="Tail" component={Scene} width={40} height={24} fps={25} durationInFrames={13}/>);
    `);
    run([process.execPath, "packages/rendrix/src/cli.ts", "render", input, "Tail", video, "--renderer", "cpu",
      "--remotion-entry", "--public-dir", dir, "--separate-audio-to", wav]);
    const pixels = run([ffmpeg, "-v", "error", "-i", video, "-an", "-f", "rawvideo", "-pix_fmt", "rgb24", "-threads", "1", "-"]);
    expect(pixels.length).toBe(13 * 40 * 24 * 3);
    const colors = Array.from({ length: 13 }, (_, f) => {
      const i = ((f * 24 + 12) * 40 + 20) * 3;
      return pixels[i]! > 200 ? "R" : pixels[i + 1]! > 200 ? "G" : pixels[i + 2]! > 200 ? "B" : "K";
    }).join("");
    expect(colors).toBe("KRRRGGGBBBBKK");
    const pcm = run([ffmpeg, "-v", "error", "-i", wav, "-f", "s16le", "-"]);
    const frameBytes = 1920 * 4;
    expect(pcm.length).toBe(13 * frameBytes);
    expect(pcm.subarray(0, 7 * frameBytes).every(x => x === 0)).toBe(true);
    expect(pcm.subarray(11 * frameBytes).every(x => x === 0)).toBe(true);
    const power = (hz: number) => {
      let re = 0, im = 0;
      for (let s = 8 * 1920; s < 10 * 1920; s++) {
        const v = pcm.readInt16LE(s * 4) / 32768, phase = s * hz * 2 * Math.PI / 48000;
        re += v * Math.cos(phase); im += v * Math.sin(phase);
      }
      return re * re + im * im;
    };
    expect(power(400)).toBeGreaterThan(1_000);
    expect(power(400)).toBeGreaterThan(50 * power(800));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 45_000);

test("hidden Series items retain their slots in the pinned Remotion clock", () => {
  for (const firstRate of [1, 2, 1.5]) for (const hideTail of [false, true]) {
    const scene = ({ Series, useCurrentFrame }: Scope) => {
      const Mark = ({ label }: { label: string }) =>
        h("i", { "data-clock": label + ":" + Number(useCurrentFrame().toFixed(8)) });
      return function View() {
        const frame = useCurrentFrame();
        return <Series layout="none">
          <Series.Sequence durationInFrames={5} playbackRate={firstRate} hidden={frame === 1} layout="none">
            <Mark label="first" />
          </Series.Sequence>
          <Series.Sequence durationInFrames={Infinity} hidden={hideTail} layout="none">
            <Mark label="tail" />
          </Series.Sequence>
        </Series>;
      };
    };
    const Candidate = scene(native), Reference = scene(remotion);
    for (let frame = 0; frame < 8; frame++) {
      expect(clocks(native.frameHtml(Candidate, config, frame)), `${firstRate} / ${hideTail} / ${frame}`)
        .toEqual(clocks(referenceFrame(Reference, config, frame)));
    }
  }
});

test.skipIf(!process.env.RENDRIX_ENGINE)("hidden fractional Series item leaves its following clip on the native MP4 timeline", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-series-hidden-"));
  try {
    const entry = join(dir, "entry.jsx"), out = join(dir, "hidden.mp4"), raw = join(dir, "hidden.rgba");
    await Bun.write(entry, `
      import {AbsoluteFill, Composition, Series, registerRoot} from "remotion";
      const View=()=><AbsoluteFill style={{backgroundColor:"#000000"}}>
        <Series>
          <Series.Sequence durationInFrames={2} playbackRate={1.5} hidden><AbsoluteFill style={{backgroundColor:"#ff0000"}}/></Series.Sequence>
          <Series.Sequence durationInFrames={2}><AbsoluteFill style={{backgroundColor:"#00ff00"}}/></Series.Sequence>
        </Series>
      </AbsoluteFill>;
      registerRoot(()=><Composition id="Hidden" component={View} width={32} height={16} fps={10} durationInFrames={6}/>);
    `);
    const p = Bun.spawnSync([process.execPath, "packages/rendrix/src/cli.ts", "render", entry,
      "--composition", "Hidden", "--out", out, "--raw-frames", raw, "--renderer", "cpu", "--remotion-entry"]);
    if (p.exitCode !== 0) throw new Error(p.stderr.toString());
    expect(JSON.parse(p.stdout.toString()).probe.streams[0].nb_read_frames).toBe("6");
    const pixels = new Uint8Array(await Bun.file(raw).arrayBuffer());
    expect(pixels.length).toBe(6 * 32 * 16 * 4);
    const colors = Array.from({length: 6}, (_, i) => [...pixels.subarray(i * 32 * 16 * 4, i * 32 * 16 * 4 + 4)]);
    const black = [0, 0, 0, 255], green = [0, 255, 0, 255];
    expect(colors).toEqual([black, black, green, green, black, black]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 25_000);

test("Series wrapper offset, trim, freeze and loop match the pinned Remotion clock", () => {
  const variants = [
    { hidden: true },
    { from: 4, trimBefore: 2, durationInFrames: 6, hidden: true },
    { from: 4, trimBefore: 2, durationInFrames: 6 },
    { from: -2, trimBefore: 3, durationInFrames: 5, playbackRate: .5 },
    { from: 2, trimBefore: 1, durationInFrames: 10, freeze: 6 },
    { from: 3, trimBefore: 2, durationInFrames: 6, loop: true, playbackRate: 2 },
    { from: 1, trimBefore: 2, durationInFrames: 4, loop: true, playbackRate: .58 },
    { from: 2, trimBefore: 1, durationInFrames: 8, loop: true, playbackRate: .5, freeze: 1 },
  ];
  for (const outer of variants) {
    const scene = ({ Sequence, Series, useCurrentFrame }: Scope) => {
      const Mark = ({ part }: { part: string }) => h("b", { "data-clock": part + ":" + Number(useCurrentFrame().toFixed(8)) });
      return () => <Sequence durationInFrames={23} from={1} layout="none">
        <Series {...outer} layout="absolute-fill" className="series-group" style={{ opacity: .75 }}>
          <Series.Sequence durationInFrames={5} playbackRate={2} layout="none"><Mark part="a" /></Series.Sequence>
          <Series.Sequence durationInFrames={Infinity} trimBefore={1} layout="none"><Mark part="b" /></Series.Sequence>
        </Series>
      </Sequence>;
    };
    const Render = scene(native), Ref = scene(remotion);
    for (let f = 0; f < config.durationInFrames; f++) {
      const actual = native.frameHtml(Render, config, f);
      const expected = referenceFrame(Ref, config, f);
      expect(clocks(actual), [JSON.stringify(outer), f].join(" @ ")).toEqual(clocks(expected));
      for (const rule of ['class="series-group"', 'opacity:0.75']) expect(actual.includes(rule)).toBe(expected.includes(rule));
    }
  }
  const { Series } = native;
  expect(() => native.frameHtml(() => <Series loop><Series.Sequence durationInFrames={2} /></Series>, config, 0))
    .toThrow("Series loop requires a positive integer durationInFrames");
  expect(() => native.frameHtml(() => <Series style={{ opacity: .7 }}><Series.Sequence durationInFrames={2} /></Series>, config, 0))
    .toThrow('Series style requires layout="absolute-fill"');
});

test.skipIf(!process.env.RENDRIX_ENGINE)("hidden Series group suppresses native video pixels and PCM during its hidden frame", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-series-hidden-group-"));
  try {
    const ffmpeg = process.env.RENDRIX_FFMPEG ?? "ffmpeg";
    const entry = join(dir, "entry.jsx"), out = join(dir, "hidden.mp4"), wav = join(dir, "mixed.wav");
    const run = (args: string[]) => {
      const p = Bun.spawnSync(args);
      if (p.exitCode !== 0) throw new Error(p.stderr.toString());
      return p.stdout;
    };
    run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=700:sample_rate=48000:duration=1",
      "-ac", "2", "-c:a", "pcm_s16le", join(dir, "tone.wav")]);
    await Bun.write(entry, `
      import {AbsoluteFill, Composition, Html5Audio, Series, registerRoot, staticFile, useCurrentFrame} from "remotion";
      const Part=()=><AbsoluteFill style={{backgroundColor: useCurrentFrame() < 3 ? "#ff0000" : "#0000ff"}}>
        <Html5Audio src={staticFile("tone.wav")}/>
      </AbsoluteFill>;
      const Scene=()=><AbsoluteFill style={{backgroundColor:"#000000"}}>
        <Series hidden={useCurrentFrame()===2}>
          <Series.Sequence durationInFrames={5}><Part/></Series.Sequence>
        </Series>
      </AbsoluteFill>;
      registerRoot(()=><Composition id="HiddenGroup" component={Scene} width={32} height={16} fps={10} durationInFrames={5}/>);
    `);
    run([process.execPath, "packages/rendrix/src/cli.ts", "render", entry, "HiddenGroup", out, "--renderer", "cpu",
      "--remotion-entry", "--public-dir", dir, "--separate-audio-to", wav]);
    const bytes = run([ffmpeg, "-v", "error", "-i", out, "-f", "rawvideo", "-pix_fmt", "rgb24", "-threads", "1", "-"]);
    const stride = 32 * 16 * 3;
    expect(bytes.length).toBe(5 * stride);
    expect(Array.from({length:5}, (_, f) => {
      const i = f * stride + (8 * 32 + 16) * 3;
      return [...bytes.subarray(i, i + 3)].map(channel => channel > 200 ? 1 : channel < 16 ? 0 : -1);
    })).toEqual([[1,0,0], [1,0,0], [0,0,0], [0,0,1], [0,0,1]]);
    const pcm = run([ffmpeg, "-v", "error", "-i", wav, "-f", "s16le", "-"]);
    const block = 4800 * 4;
    expect(pcm.length).toBe(5 * block);
    expect(pcm.subarray(2 * block, 3 * block).every(x => x === 0)).toBe(true);
    expect(pcm.subarray(block, 2 * block).some(x => x !== 0)).toBe(true);
    expect(pcm.subarray(3 * block, 4 * block).some(x => x !== 0)).toBe(true);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("a placed looping Series repeats trimmed video and PCM together in CPU output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-series-wrapper-"));
  try {
    const ffmpeg = process.env.RENDRIX_FFMPEG ?? "ffmpeg";
    const entry = join(dir, "entry.jsx"), out = join(dir, "loop.mp4"), wav = join(dir, "loop.wav");
    const run = (args: string[]) => {
      const p = Bun.spawnSync(args);
      if (p.exitCode !== 0) throw new Error(p.stderr.toString());
      return p.stdout;
    };
    for (const [name, hz] of [["a",800],["b",1400]] as const) {
      run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", `sine=frequency=${hz}:sample_rate=48000:duration=0.6`,
        "-ac", "2", "-c:a", "pcm_s16le", join(dir, name+".wav")]);
    }
    await Bun.write(entry, `
      import {AbsoluteFill, Composition, Html5Audio, Sequence, Series, registerRoot, staticFile} from "remotion";
      const Part=({file, color})=><AbsoluteFill style={{background:color}}>
        <Html5Audio src={staticFile(file)} preservePitch={false}/>
      </AbsoluteFill>;
      const Scene=()=><AbsoluteFill style={{background:"black"}}><Sequence from={1} durationInFrames={18}>
        <Series from={2} trimBefore={1} durationInFrames={4} playbackRate={.5} loop>
          <Series.Sequence durationInFrames={3}><Part file="a.wav" color="red"/></Series.Sequence>
          <Series.Sequence durationInFrames={4}><Part file="b.wav" color="lime"/></Series.Sequence>
        </Series>
      </Sequence></AbsoluteFill>;
      registerRoot(()=><Composition id="Loop" component={Scene} width={40} height={24} fps={25} durationInFrames={22}/>);
    `);
    run([process.execPath, "packages/rendrix/src/cli.ts", "render", entry, "Loop", out, "--renderer", "cpu",
      "--remotion-entry", "--public-dir", dir, "--separate-audio-to", wav]);
    const pixels = run([ffmpeg, "-v", "error", "-i", out, "-f", "rawvideo", "-pix_fmt", "rgb24", "-threads", "1", "-"]);
    expect(pixels.length).toBe(22 * 40 * 24 * 3);
    const colors = Array.from({length: 22}, (_, i) => {
      const at = ((i * 24 + 12) * 40 + 20) * 3;
      return pixels[at]! > 200 ? "R" : pixels[at + 1]! > 200 ? "G" : "K";
    }).join("");
    expect(colors).toBe("KKKRRRRGGGGRRRRGGGGKKK");
    const pcm = run([ffmpeg, "-v", "error", "-i", wav, "-f", "s16le", "-"]);
    expect(pcm.length).toBe(22 * 1920 * 4);
    expect(pcm.subarray(0, 3 * 1920 * 4).every(x => x === 0)).toBe(true);
    expect(pcm.subarray(19 * 1920 * 4).every(x => x === 0)).toBe(true);
    const power = (from: number, hz: number) => {
      let re = 0, im = 0;
      for (let i = from * 1920; i < (from + 2) * 1920; i++) {
        const sample = pcm.readInt16LE(i * 4) / 32768, angle = 2 * Math.PI * hz * i / 48000;
        re += sample * Math.cos(angle); im += sample * Math.sin(angle);
      }
      return re * re + im * im;
    };
    for (const [frame, right, wrong] of [[4,400,700],[8,700,400],[12,400,700],[16,700,400]] as const) {
      expect(power(frame,right)).toBeGreaterThan(1000);
      expect(power(frame,right)).toBeGreaterThan(50 * power(frame,wrong));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 45_000);
