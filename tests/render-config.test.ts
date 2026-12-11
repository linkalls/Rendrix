import { expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { render, renderMedia } from "../packages/rendrix/src/render";

const engine = process.env.RENDRIX_ENGINE;
async function cli(args: string[]) {
  const proc = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", ...args],
    { stdout: "pipe", stderr: "pipe" });
  const [exit, stdout, stderr] = await Promise.all([proc.exited,
    new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { exit, stdout, stderr };
}

test.skipIf(!engine)("metadata sample rate reaches real CLI and renderMedia exports, with explicit override", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-config-rate-meta-"));
  try {
    const input = join(dir, "entry.jsx");
    await Bun.write(input, `
      import {AbsoluteFill,Audio,Composition,registerRoot,staticFile} from "remotion";
      const Scene=()=><AbsoluteFill style={{background:"blue"}}><Audio src={staticFile("tone.wav")}/></AbsoluteFill>;
      registerRoot(()=><Composition id="Sound" component={Scene} width={64} height={48} fps={25}
        durationInFrames={10} calculateMetadata={async ()=>({defaultSampleRate:44100})}/>);
    `);
    const ffmpeg = process.env.RENDRIX_FFMPEG ?? "ffmpeg";
    const ffprobe = process.env.RENDRIX_FFPROBE ?? "ffprobe";
    function run(cmd: string[]) {
      const result = Bun.spawnSync(cmd);
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      return result.stdout;
    }
    run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=620:sample_rate=48000:duration=0.4",
      "-ac", "2", "-c:a", "pcm_s16le", join(dir, "tone.wav")]);
    const mp4 = join(dir, "metadata.mp4");
    const flags = ["--renderer", "cpu", "--remotion-entry", "--public-dir", dir];
    const cliExport = await cli(["render", input, "Sound", mp4, ...flags]);
    expect(cliExport.exit, cliExport.stderr).toBe(0);
    const probe = (path: string) => JSON.parse(run([ffprobe, "-v", "error", "-select_streams", "a",
      "-show_entries", "stream=codec_name,sample_rate,channels", "-of", "json", path]).toString()).streams;
    expect(probe(mp4)).toEqual([{ codec_name: "aac", sample_rate: "44100", channels: 2 }]);
    const pcm = run([ffmpeg, "-v", "error", "-i", mp4, "-map", "0:a:0", "-f", "s16le", "-"]);
    expect(pcm.length).toBeGreaterThanOrEqual(17640 * 4);
    expect(pcm.some(byte => byte !== 0)).toBe(true);

    const args = { input, composition: { id: "Sound" }, publicDir: dir, renderer: "cpu" } as const;
    const wav = await renderMedia({ ...args, codec: "wav", sampleRate: null });
    const wavFile = join(dir, "metadata.wav");
    await Bun.write(wavFile, wav.buffer);
    expect(probe(wavFile)).toEqual([{ codec_name: "pcm_s16le", sample_rate: "44100", channels: 2 }]);
    expect(run([ffmpeg, "-v", "error", "-i", wavFile, "-f", "s16le", "-"]).length).toBe(17640 * 4);
    const full48 = join(dir, "full48.wav"), slice48 = join(dir, "slice48.wav");
    await renderMedia({ ...args, codec: "wav", sampleRate: 48000, outputLocation: full48 });
    await renderMedia({ ...args, codec: "wav", sampleRate: 48000, outputLocation: slice48,
      configOverrides: { fps: 20, durationInFrames: 6 }, frameRange: [2, null] });
    const pcm48 = (path: string) => run([ffmpeg, "-v", "error", "-i", path, "-f", "s16le", "-"]);
    const slice = pcm48(slice48);
    expect(slice.length).toBe(9600 * 4);
    expect(slice.equals(pcm48(full48).subarray(4800 * 4, 14400 * 4))).toBe(true);
    const pinned = join(dir, "override.mp4");
    await renderMedia({ ...args, codec: "h264", outputLocation: pinned, sampleRate: 48000 });
    expect(probe(pinned)).toEqual([{ codec_name: "aac", sample_rate: "48000", channels: 2 }]);
    const muted = join(dir, "muted.mp4");
    const mutedExport = await cli(["render", input, "Sound", muted, ...flags, "--muted"]);
    expect(mutedExport.exit, mutedExport.stderr).toBe(0);
    expect(probe(muted)).toEqual([]);
    const gif = join(dir, "silent.gif");
    const gifExport = await cli(["render", input, "Sound", gif, ...flags]);
    expect(gifExport.exit, gifExport.stderr).toBe(0);
    expect(probe(gif)).toEqual([]);
    const rejected = join(dir, "incompatible.webm");
    await expect(renderMedia({ ...args, codec: "vp9", outputLocation: rejected }))
      .rejects.toThrow("from calculateMetadata defaultSampleRate; explicitly use 48000");
    expect(await Bun.file(rejected).exists()).toBe(false);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 45_000);

test("invalid render overrides are rejected before creating output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-config-invalid-"));
  try {
    const out = join(dir, "invalid.mp4");
    for (const [flags, message] of [
      [["--fps", "29.97"], "--fps requires a positive integer"],
      [["--width", "0"], "--width requires a positive integer"],
      [["--height", "Infinity"], "--height requires a positive integer"],
      [["--duration", "9007199254740993"], "--duration requires a positive integer"],
      [["--fps", "241"], "fps <= 240"],
      [["--width", "33"], "requires even width"],
      [["--duration", "2", "--frames", "1-2"], "inside the composition"],
    ] as const) {
      const result = await cli(["render", "tests/fixture.tsx", "--out", out, ...flags]);
      expect(result.exit).not.toBe(0);
      expect(result.stderr).toContain(message);
    }
    const catalog = await cli(["compositions", "tests/fixture.tsx", "--fps", "20"]);
    expect(catalog.exit).not.toBe(0);
    expect(catalog.stderr).toContain("--fps is only supported by rendrix render, still, render-frames, and preview");
    expect(await readdir(dir)).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!engine)("CLI and renderMedia share config overrides and source timing after metadata", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-config-"));
  try {
    const input = join(dir, "entry.tsx");
    const out = join(dir, "out.mp4");
    const raw = join(dir, "frames.rgba");
    await Bun.write(input, [
      'import {Composition, registerRoot, useCurrentFrame, useVideoConfig} from "remotion";',
      'const Scene = ({active}) => {',
      'const {width,height,fps,durationInFrames} = useVideoConfig(); const frame = useCurrentFrame();',
      'const ok = active && width===48 && height===32 && fps===20 && durationInFrames===7;',
      'return <div style={{width,height,background:ok ? (frame===4?"#00cc00":"#0000cc") : "#cc0000"}} />;};',
      'registerRoot(() => <Composition id="Change" component={Scene} width={64} height={48} fps={30} durationInFrames={3}',
      'defaultProps={{active:false}} calculateMetadata={async ({props})=>({height:32,props:{...props,active:true}})} />);',
    ].join("\n"));
    const call = await cli(["render", input, "--remotion-entry", "--composition", "Change", "--engine", engine!,
      "--renderer", "cpu", "--width", "48", "--height", "32", "--fps", "20", "--duration", "7", "--frames=4-6", "--out", out, "--raw-frames", raw]);
    if (call.exit !== 0) throw new Error(call.stderr);
    const [video] = JSON.parse(call.stdout).probe.streams;
    expect([video.width, video.height, video.r_frame_rate, video.nb_read_frames]).toEqual([48, 32, "20/1", "3"]);
    expect(Number(video.duration)).toBeCloseTo(0.15, 5);
    expect(Number(video.start_time)).toBe(0);
    const bytes = new Uint8Array(await Bun.file(raw).arrayBuffer()), stride = 48 * 32 * 4;
    expect(bytes.length).toBe(stride * 3);
    const color = (frame: number) => Array.from(bytes.subarray(frame * stride + stride - 4, (frame + 1) * stride));
    expect([color(0), color(1), color(2)]).toEqual([[0,204,0,255],[0,0,204,255],[0,0,204,255]]);

    // Leave height to calculateMetadata and pass stale dimensions on the selection.
    // Only explicit configOverrides should affect this export.
    const composition = { id: "Change", width: 512, height: 512, fps: 12, durationInFrames: 100 };
    const configOverrides = { width: 48, fps: 20, durationInFrames: 7 };
    const args = { input, engine, renderer: "cpu", composition, configOverrides, codec: "h264", frameRange: [4, null] } as const;
    const adapterOut = join(dir, "adapter.mp4");
    const sourceFrames: number[] = [];
    const adapted = await renderMedia({ ...args, outputLocation: adapterOut,
      onNativeProgress: event => sourceFrames.push(event.compositionFrame) });
    expect(sourceFrames).toEqual([4, 5, 6]);
    expect(adapted.probe.streams[0]).toMatchObject({
      width: 48, height: 32, r_frame_rate: "20/1", nb_read_frames: "3", duration: "0.150000", start_time: "0.000000",
    });
    const ffmpeg = process.env.RENDRIX_FFMPEG ?? "ffmpeg";
    const decode = (path: string) => {
      const r = Bun.spawnSync([ffmpeg, "-v", "error", "-i", path, "-map", "0:v:0", "-pix_fmt", "rgba", "-f", "rawvideo", "pipe:1"]);
      expect(r.exitCode, r.stderr.toString()).toBe(0);
      return r.stdout;
    };
    const expected = decode(out);
    expect(expected.byteLength).toBe(stride * 3);
    expect(decode(adapterOut).equals(expected)).toBe(true);
    const resultBuffer = await renderMedia({ ...args });
    expect(resultBuffer.contentType).toBe("video/mp4");
    const bufferPath = join(dir, "adapter-buffer.mp4");
    await Bun.write(bufferPath, resultBuffer.buffer);
    expect(decode(bufferPath).equals(expected)).toBe(true);

    const previous = await readFile(adapterOut);
    await expect(renderMedia({ ...args, outputLocation: adapterOut,
      configOverrides: { ...configOverrides, durationInFrames: 4 } })).rejects.toThrow("inside the composition");
    await expect(renderMedia({ ...args, outputLocation: adapterOut,
      configOverrides: { ...configOverrides, width: 0 } })).rejects.toThrow("width must be a positive integer");
    expect((await readFile(adapterOut)).equals(previous)).toBe(true);

    const result = await render({ input, out: join(dir, "api.mp4"), engine, renderer: "cpu", remotionEntry: true,
      composition: "Change", configOverrides: { width: 48, fps: 20, durationInFrames: 7 } });
    expect(result.probe.streams[0]).toMatchObject({ width: 48, height: 32, r_frame_rate: "20/1", nb_read_frames: "7" });
    const base = await render({ input, out: join(dir, "base.mp4"), engine, renderer: "cpu", remotionEntry: true });
    expect(base.probe.streams[0]).toMatchObject({ width: 64, height: 32, r_frame_rate: "30/1", nb_read_frames: "3" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);

test("x264 flags reject invalid values and non-libx264 encoders before output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-encoding-invalid-"));
  try {
    for (const [flags, message] of [
      [["--crf=2.5"], "integer from 0 to 51"],
      [["--crf=52"], "integer from 0 to 51"],
      [["--crf=-1"], "integer from 0 to 51"],
      [["--x264-preset", "unknown"], "standard x264 preset"],
      [["--crf=20", "--encoder", "h264_nvenc"], "require the libx264 encoder"],
      [["--x264-preset", "fast", "--encoder", "auto"], "require the libx264 encoder"],
    ] as const) {
      const result = await cli(["render", "tests/fixture.tsx", "--out", join(dir, "bad.mp4"), ...flags]);
      expect(result.exit).not.toBe(0);
      expect(result.stderr).toContain(message);
    }
    const still = await cli(["still", "tests/fixture.tsx", "--out", join(dir, "bad.png"), "--frame", "0", "--crf=12"]);
    expect(still.stderr).toContain("only supported by rendrix render");
    expect(await readdir(dir)).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!engine)("software H.264 MP4 embeds chosen CRF and preset, with unchanged defaults", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-encoding-"));
  try {
    const exportVideo = async (name: string, flags: string[] = []) => {
      const out = join(dir, name + ".mp4");
      const result = await cli(["render", "tests/fixture.tsx", "--engine", engine!,
        "--renderer", "cpu", "--frames", "3", "--out", out, ...flags]);
      if (result.exit !== 0) throw new Error(result.stderr);
      expect(JSON.parse(result.stdout).probe.streams[0]).toMatchObject({ codec_name: "h264", nb_read_frames: "3" });
      return new TextDecoder().decode(await Bun.file(out).arrayBuffer());
    };
    const baseline = await exportVideo("default");
    const custom = await exportVideo("custom", ["--crf", "32", "--x264-preset", "ultrafast"]);
    const lossless = await exportVideo("zero", ["--crf", "0", "--x264-preset", "ultrafast"]);
    expect(baseline).toContain("rc=crf");
    expect(baseline).toContain("crf=18.0");
    expect(baseline).toContain("cabac=1");
    expect(custom).toContain("rc=crf");
    expect(custom).toContain("crf=32.0");
    expect(custom).toContain("cabac=0");
    expect(lossless).toContain("rc=cqp");
    expect(lossless).toMatch(/\bqp=0\b/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);

test("video scale rejects noninteger, odd, oversized and audio-only outputs before writing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-video-scale-invalid-"));
  try {
    for (const [extension, flags, error] of [
      ["mp4", ["--scale=NaN"], "at most 16"],
      ["mp4", ["--scale=0"], "at most 16"],
      ["mp4", ["--scale=1.001"], "whole pixels"],
      ["mp4", ["--scale=0.5", "--width=66"], "requires even width"],
      ["mp4", ["--scale=2", "--width=5000"], "whole pixels"],
      ["wav", ["--scale=1"], "Audio-only output does not accept scale"],
    ] as const) {
      const result = await cli(["render", "tests/fixture.tsx", join(dir, "result." + extension), ...flags]);
      expect(result.exit).not.toBe(0);
      expect(result.stderr).toContain(error);
    }
    expect(await readdir(dir)).toEqual([]);
  } finally { await rm(dir, { recursive:true, force:true }); }
}, 30_000);

test.skipIf(!engine)("video scale preserves the composition, cropped audio and scaled PNG/raw side outputs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-video-scale-"));
  try {
    const input = join(dir, "entry.jsx"), source = join(dir, "cue.wav");
    const ffmpeg = process.env.RENDRIX_FFMPEG ?? "ffmpeg";
    const generated = Bun.spawn([ffmpeg, "-v", "error", "-f", "lavfi", "-i",
      "sine=frequency=600:sample_rate=48000:duration=0.2", "-ac", "2", "-c:a", "pcm_s16le", source],
      { stderr: "inherit" });
    expect(await generated.exited).toBe(0);
    await Bun.write(input, `import {AbsoluteFill, Composition, Html5Audio, Sequence, registerRoot,
      staticFile, useCurrentFrame, useVideoConfig} from "remotion";
      const Scene = () => {
        const {width,height} = useVideoConfig();
        const frame = useCurrentFrame();
        return <AbsoluteFill style={{background: width===80 && height===48 ? "#0000ff" : "#ff00ff"}}>
          <style>{".flag{background:#00ff00} @media(max-width:81px) and (min-resolution:1.5dppx){.flag{background:#ff0000}}"}</style>
          <div className="flag" style={{position:"absolute",left:frame*4,top:8,width:8,height:8}} />
          <Sequence from={3}><Html5Audio src={staticFile("cue.wav")}/></Sequence>
        </AbsoluteFill>;
      };
      registerRoot(() => <Composition id="Scale" component={Scene} width={64} height={48} fps={30}
        durationInFrames={9} calculateMetadata={async()=>({width:80})} />);
    `);
    async function audio(path: string) {
      const child = Bun.spawn([ffmpeg, "-v", "error", "-i", path, "-map", "0:a:0",
        "-c:a", "pcm_s16le", "-f", "s16le", "pipe:1"], { stdout:"pipe", stderr:"inherit" });
      const bytes = Buffer.from(await new Response(child.stdout).arrayBuffer());
      expect(await child.exited).toBe(0);
      return bytes;
    }
    const common = { input, engine, renderer:"cpu", remotionEntry:true, publicDir:dir, startFrame:2, endFrame:6 } as const;
    const base = join(dir,"base.mp4");
    await render({ ...common, out:base });
    const baseAudio = await audio(base);
    expect(baseAudio.length).toBeGreaterThanOrEqual(6400 * 4);
    expect(baseAudio.subarray(2000 * 4, 3000 * 4).some(byte => byte !== 0)).toBe(true);
    for (const scale of [0.5, 1.5, 2]) {
      const out = join(dir, `scaled-${scale}.mp4`), raw = join(dir,`raw-${scale}.rgba`), stills = join(dir,`stills-${scale}`);
      const result = await cli(["render", input, out, "--renderer", "cpu", "--remotion-entry",
        "--public-dir", dir, "--frames=2-5", "--scale", String(scale), "--raw-frames", raw, "--stills", stills]);
      if (result.exit !== 0) throw new Error(result.stderr);
      const [video, sound] = JSON.parse(result.stdout).probe.streams;
      const [width, height] = [80 * scale, 48 * scale];
      expect(video).toMatchObject({width,height,codec_name:"h264",nb_read_frames:"4",r_frame_rate:"30/1"});
      expect(sound).toMatchObject({codec_name:"aac",sample_rate:"48000"});
      // MP4 stream duration can round by one container tick after AAC muxing.
      expect(Math.abs(Number(video.duration) - 4 / 30)).toBeLessThan(0.001);
      expect(await audio(out)).toEqual(baseAudio);
      const bytes = await readFile(raw);
      expect(bytes.length).toBe(width * height * 4 * 4);
      const at = (f: number, x: number,y: number) => {
        const i = ((f * height + y) * width + x) * 4;
        return [...bytes.subarray(i,i+4)];
      };
      const flag = scale >= 1.5 ? [255,0,0,255] : [0,255,0,255];
      expect(at(0, 8*scale - 1, 10*scale)).toEqual([0,0,255,255]);
      expect(at(0, 8*scale, 10*scale)).toEqual(flag);
      expect(at(1, 8*scale, 10*scale)).toEqual([0,0,255,255]);
      expect(at(1, 12*scale, 10*scale)).toEqual(flag);
      const png = await readFile(join(stills,"00000.png"));
      expect([png.readUInt32BE(16),png.readUInt32BE(20)]).toEqual([width,height]);
      expect((await readdir(stills)).length).toBe(4);
    }
    const odd = await render({ ...common, scale:2, configOverrides:{width:81,height:49}, out:join(dir,"odd-logical.mp4") });
    expect(odd.probe.streams[0]).toMatchObject({width:162,height:98});
  } finally { await rm(dir,{ recursive:true, force:true }); }
}, 60_000);

test("video bitrate rejects bad values, CRF conflicts and unsupported outputs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-video-bitrate-invalid-"));
  try {
    const input = "tests/fixture.tsx";
    const mp4 = join(dir, "bad.mp4");
    for (const value of ["", "-1M", "63k", "201M", "2Mi", "1e6", "0.0640001M"]) {
      await expect(render({ input, out: mp4, videoBitrate: value })).rejects.toThrow("64k to 200M");
    }
    await expect(render({ input, out: mp4, crf: 18, videoBitrate: "1M" })).rejects.toThrow("cannot be combined with --crf");
    for (const ext of ["gif", "mov", "wav"]) {
      await expect(render({ input, out: join(dir, "bad." + ext), videoBitrate: "1M" })).rejects.toThrow("requires MP4");
    }
    for (const encoder of ["auto", "h264_nvenc"] as const) {
      await expect(render({ input, out: mp4, encoder, videoBitrate: "1M" })).rejects.toThrow("with libx264 or libx265");
    }
    const mkv = join(dir, "bad.mkv");
    await expect(render({ input, out: mkv, encoder: "auto", videoBitrate: "1M" })).rejects.toThrow("MKV output requires libx264 or libx265");
    await expect(render({ input, out: mkv, crf: 18, videoBitrate: "1M" })).rejects.toThrow("cannot be combined with --crf");
    const seq = await cli(["render", input, "--sequence", "--out", join(dir, "frames"), "--video-bitrate", "1M"]);
    expect(seq.exit).not.toBe(0);
    expect(seq.stderr).toContain("--video-bitrate only applies to MP4, MKV or WebM video");
    expect(await readdir(dir)).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!engine)("CLI MP4 exports use actual software H.264 and H.265 bitrate control", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-video-bitrate-"));
  try {
    for (const [codec, probeCodec] of [["h264", "h264"], ["h265", "hevc"]]) {
      const out = join(dir, codec + ".mp4");
      const result = await cli(["render", "tests/fixture.tsx", "--engine", engine!,
        "--renderer", "cpu", "--width", "128", "--height", "128", "--frames", "3",
        "--out", out, "--codec", codec, "--video-bitrate", "1.25M"]);
      if (result.exit !== 0) throw new Error(result.stderr);
      expect(JSON.parse(result.stdout).probe.streams[0]).toMatchObject({
        codec_name: probeCodec, width: 128, height: 128, nb_read_frames: "3",
      });
      const payload = new TextDecoder().decode(await Bun.file(out).arrayBuffer());
      expect(payload).toContain("rc=abr");
      expect(payload).toMatch(/\bbitrate=1250\b/);
      expect(payload).not.toContain("rc=crf");
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);

test("video metadata rejects malformed, ambiguous and unsupported options before replacing output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-metadata-invalid-"));
  try {
    const mp4 = join(dir, "existing.mp4");
    await Bun.write(mp4, "previous output");
    for (const [args, message] of [
      [["render", "tests/fixture.tsx", mp4, "--metadata", "title"], "expects key=value"],
      [["render", "tests/fixture.tsx", mp4, "--metadata", "Title=one", "--metadata", "title=two"], "Duplicate --metadata key"],
      [["render", "tests/fixture.tsx", mp4, "--metadata", "major_brand=invalid"], "reserved or duplicate"],
      [["render", "tests/fixture.tsx", mp4, "--metadata", "title="], "must be nonempty"],
      [["render", "tests/fixture.tsx", join(dir, "out.wav"), "--metadata", "title=bad"], "requires MP4, MKV, MOV or WebM"],
      [["render", "tests/fixture.tsx", join(dir, "frames"), "--sequence", "--metadata", "title=bad"], "only applies to"],
    ] as const) {
      const result = await cli([...args]);
      expect(result.exit).not.toBe(0);
      expect(result.stderr).toContain(message);
    }
    expect(await Bun.file(mp4).text()).toBe("previous output");
    expect(await readdir(dir)).toEqual(["existing.mp4"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!engine)("video metadata survives native encoding and an audio mux", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-metadata-"));
  try {
    const input = "tests/fixture.tsx";
    const title = "冬の動画 = draft";
    for (const [ext, hasAudio, codec] of [
      ["mp4", false, "h264"],
      ["mp4", true, "h264"],
      ["webm", true, "vp9"],
      ["mov", true, "prores"],
    ] as const) {
      const out = join(dir, `clip-${Number(hasAudio)}.${ext}`);
      const call = await cli(["render", input, out, "--renderer", "cpu", "--frames", "4",
        "--metadata", `title=${title}`, "--metadata", "rendrix.job=nightly",
        ...(hasAudio ? ["--enforce-audio-track"] : ["--muted"])]);
      if (call.exit !== 0) throw new Error(call.stderr);
      const { streams, format } = JSON.parse(call.stdout).probe;
      expect(streams).toHaveLength(hasAudio ? 2 : 1);
      expect(streams[0]).toMatchObject({ codec_name: codec, nb_read_frames: "4" });
      if (hasAudio) expect(streams[1].codec_type).toBe("audio");
      const tags = Object.fromEntries(Object.entries(format.tags).map(([key, value]) => [key.toLowerCase(), value]));
      expect(tags).toMatchObject({ title, "rendrix.job": "nightly" });
    }
    const result = await render({ input, out: join(dir, "api.mp4"), engine, renderer: "cpu",
      frames: 2, metadata: { Author: "potato" } });
    expect(result.probe.format.tags.Author).toBe("potato");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);

test("separate audio rejects unsupported combinations and formats", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-separate-invalid-"));
  try {
    const mp4 = join(dir, "out.mp4"), wav = join(dir, "track.wav");
    for (const [output, sidecar, flags, message] of [
      [mp4, join(dir, "track.flac"), [], "requires a .wav"],
      [mp4, wav, ["--muted"], "requires an unmuted"],
      [join(dir, "out.mkv"), wav, ["--muted"], "requires an unmuted"],
      [join(dir, "out.mkv"), wav, ["--audio-codec", "opus"], "cannot be combined"],
      [join(dir, "out.gif"), wav, [], "requires an unmuted"],
      [join(dir, "out.mp3"), wav, [], "requires an unmuted"],
      [mp4, wav, ["--audio-codec", "aac"], "cannot be combined"],
      [mp4, wav, ["--audio-bitrate", "128k"], "requires compressed audio"],
      [mp4, wav, ["--sequence"], "only applies to video renders"],
    ] as const) {
      const result = await cli(["render", "tests/fixture.tsx", output, "--separate-audio-to", sidecar, ...flags]);
      expect(result.exit).not.toBe(0);
      expect(result.stderr).toContain(message);
    }
    expect(await readdir(dir)).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!engine)("separate audio exports MP4 and MKV with matching cropped WAV or silent compressed audio", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-separate-"));
  try {
    const input = "tests/fixture.tsx";
    const ffmpeg = process.env.RENDRIX_FFMPEG ?? "ffmpeg";
    const ffprobe = process.env.RENDRIX_FFPROBE ?? "ffprobe";
    const tone = join(dir, "tone.wav");
    expect(await Bun.spawn([ffmpeg, "-v", "error", "-f", "lavfi", "-i",
      "sine=frequency=600:sample_rate=48000:duration=1", "-ac", "2", "-c:a", "pcm_s16le", tone],
      { stderr: "inherit" }).exited).toBe(0);
    const common = ["--engine", engine!, "--renderer", "cpu", "--frames=2-5", "--fps", "30", "--duration", "8"];
    const out = join(dir, "out.mp4"), side = join(dir, "wav", "track.wav");
    const rendered = await cli(["render", input, out, ...common, "--audio-wav", tone, "--separate-audio-to", side]);
    if (rendered.exit !== 0) throw new Error(rendered.stderr);
    expect(JSON.parse(rendered.stdout).probe.streams.map((stream: { codec_type: string }) => stream.codec_type)).toEqual(["video"]);
    const wavOut = join(dir, "baseline.wav");
    const baseline = await cli(["render", input, wavOut, ...common, "--audio-wav", tone]);
    if (baseline.exit !== 0) throw new Error(baseline.stderr);
    const wav = await readFile(side);
    expect(wav).toEqual(await readFile(wavOut));
    expect(wav.length).toBe(44 + 6400 * 4);
    expect(wav.subarray(44).some(byte => byte !== 0)).toBe(true);

    const untouched = join(dir, "not-created.mp4");
    const collision = await cli(["render", input, untouched, ...common, "--separate-audio-to", side]);
    expect(collision.exit).not.toBe(0);
    expect(collision.stderr).toContain("Output already exists");
    expect(await readFile(side)).toEqual(wav);
    expect(await Bun.file(untouched).exists()).toBe(false);
    const newSide = join(dir, "not-created.wav");
    const videoCollision = await cli(["render", input, out, ...common, "--separate-audio-to", newSide]);
    expect(videoCollision.exit).not.toBe(0);
    expect(await Bun.file(newSide).exists()).toBe(false);

    for (const suffix of ["mp3", "aac", "m4a"]) {
      const separate = join(dir, "silent." + suffix), video = join(dir, suffix + ".mp4");
      const silent = await cli(["render", input, video, ...common, "--separate-audio-to", separate, "--audio-bitrate", "128k"]);
      if (silent.exit !== 0) throw new Error(silent.stderr);
      const probe = Bun.spawn([ffprobe, "-v", "error", "-show_entries",
        "stream=codec_name,codec_type,sample_rate,channels", "-of", "json", separate], { stdout: "pipe" });
      const streams = JSON.parse(await new Response(probe.stdout).text()).streams;
      expect(await probe.exited).toBe(0);
      expect(streams).toEqual([{ codec_name: suffix === "mp3" ? "mp3" : "aac", codec_type: "audio", sample_rate: "48000", channels: 2 }]);
    }
    const mkv = join(dir, "track.mkv"), mkvWav = join(dir, "track.wav");
    const mkvResult = await cli(["render", input, mkv, ...common, "--audio-wav", tone,
      "--separate-audio-to", mkvWav, "--metadata", "title=Separate soundtrack"]);
    if (mkvResult.exit !== 0) throw new Error(mkvResult.stderr);
    const probe = JSON.parse(mkvResult.stdout).probe;
    expect(probe.streams).toHaveLength(1);
    expect(probe.streams[0]).toMatchObject({ codec_name: "h264", codec_type: "video", nb_read_frames: "4" });
    expect(probe.format.format_name).toContain("matroska");
    expect(probe.format.tags.title).toBe("Separate soundtrack");
    expect(await readFile(mkvWav)).toEqual(wav);

    const mkvCompressed = join(dir, "silent.mkv"), m4a = join(dir, "track.m4a");
    const compressed = await cli(["render", input, mkvCompressed, ...common, "--sample-rate", "44100",
      "--audio-bitrate", "128k", "--separate-audio-to", m4a]);
    if (compressed.exit !== 0) throw new Error(compressed.stderr);
    expect(JSON.parse(compressed.stdout).probe.streams).toHaveLength(1);
    const audio = Bun.spawnSync([ffprobe, "-v", "error", "-show_entries", "stream=codec_name,sample_rate,channels", "-of", "json", m4a]);
    expect(audio.exitCode).toBe(0);
    expect(JSON.parse(audio.stdout.toString()).streams).toEqual([{ codec_name: "aac", sample_rate: "44100", channels: 2 }]);

    const notCreated = join(dir, "not-created.mkv");
    const mkvCollision = await cli(["render", input, notCreated, ...common, "--separate-audio-to", mkvWav, "--overwrite=true"]);
    expect(mkvCollision.exit).not.toBe(0);
    expect(mkvCollision.stderr).toContain("Output already exists");
    expect(await Bun.file(notCreated).exists()).toBe(false);
    expect(await readFile(mkvWav)).toEqual(wav);
    expect((await readdir(dir)).some(file => file.includes(".partial."))).toBe(false);
    expect(await readdir(join(dir, "wav"))).toEqual(["track.wav"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 45_000);

test("GOP rejects invalid sizes, stills, and unsupported encoders before export", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-gop-invalid-"));
  try {
    const input = "tests/fixture.tsx";
    for (const [cmd, ext, flags, message] of [
      ["render", "mp4", ["--gop=0"], "integer from 1"],
      ["render", "mp4", ["--gop=2147483648"], "integer from 1"],
      ["render", "mp4", ["--gop=2.5"], "positive integer"],
      ["render", "mp4", ["--gop=10", "--encoder", "auto"], "requires software"],
      ["render", "mp4", ["--gop=10", "--encoder", "h264_nvenc"], "requires software"],
      ["render", "mkv", ["--gop=10", "--encoder", "auto"], "requires software"],
      ["render", "mov", ["--gop=10"], "requires software"],
      ["render", "wav", ["--gop=10"], "requires software"],
      ["render", "gif", ["--gop=10"], "requires software"],
      ["render", "frames", ["--gop=10", "--sequence"], "only applies to video"],
      ["still", "png", ["--gop=10"], "only applies to video"],
    ] as const) {
      const result = await cli([cmd, input, join(dir, "out." + ext), ...flags]);
      expect(result.exit).not.toBe(0);
      expect(result.stderr).toContain(message);
    }
    await expect(render({ input, out: join(dir, "api.mp4"), gopSize: NaN }))
      .rejects.toThrow("integer from 1");
    expect(await readdir(dir)).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!engine)("GOP caps actual keyframe gaps in software MP4, MKV and WebM exports", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-gop-"));
  try {
    const input = "tests/gop-fixture.tsx";
    const ffprobe = process.env.RENDRIX_FFPROBE ?? "ffprobe";
    const keyFrames = async (out: string) => {
      const proc = Bun.spawn([ffprobe, "-v", "error", "-select_streams", "v:0", "-show_frames",
        "-show_entries", "frame=key_frame", "-of", "json", out], { stdout: "pipe" });
      const frames = JSON.parse(await new Response(proc.stdout).text()).frames as { key_frame: number }[];
      expect(await proc.exited).toBe(0);
      expect(frames).toHaveLength(18);
      return frames.flatMap((frame, i) => frame.key_frame ? [i] : []);
    };
    for (const [codec, ext] of [["h264", "mp4"], ["h264-mkv", "mkv"], ["h265", "mp4"], ["vp8", "webm"], ["vp9", "webm"]] as const) {
      const out = join(dir, codec + "." + ext);
      const result = await cli(["render", input, out, "--codec", codec, "--gop", "5", "--frames=2-19", "--renderer", "cpu"]);
      if (result.exit !== 0) throw new Error(result.stderr);
      expect(await keyFrames(out)).toEqual([0, 5, 10, 15]);
    }
    const all = join(dir, "all.mp4"), defaults = join(dir, "defaults.mp4");
    const common = { input, engine: engine!, renderer: "cpu", startFrame: 2, endFrame: 20 } as const;
    await render({ ...common, out: all, gopSize: 1 });
    expect(await keyFrames(all)).toEqual(Array.from({length:18}, (_, i) => i));
    await render({ ...common, out: defaults });
    expect(await keyFrames(defaults)).toEqual([0]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 45_000);

test("encoding rate controls require a valid pair and a supported software encoder", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-vbv-invalid-"));
  try {
    const input = "tests/fixture.tsx";
    for (const [cmd, extension, flags, expected] of [
      ["render", "mp4", ["--max-rate", "500k"], "Use --max-rate and --buffer-size together"],
      ["render", "mp4", ["--buffer-size", "500k"], "Use --max-rate and --buffer-size together"],
      ["render", "mp4", ["--max-rate", "0", "--buffer-size", "500k"], "--max-rate requires 64k"],
      ["render", "mp4", ["--max-rate", "200k", "--buffer-size", "2G"], "--buffer-size requires 64k"],
      ["render", "mp4", ["--max-rate", "500k", "--buffer-size", "500k", "--video-bitrate", "1M"], "must not exceed"],
      ["render", "mkv", ["--max-rate", "500k"], "Use --max-rate and --buffer-size together"],
      ["render", "mkv", ["--max-rate", "500k", "--buffer-size", "500k", "--video-bitrate", "1M"], "must not exceed"],
      ["render", "webm", ["--max-rate", "500k", "--buffer-size", "500k"], "require --video-bitrate"],
      ["render", "webm", ["--video-bitrate", "600k", "--max-rate", "500k", "--buffer-size", "500k"], "must not exceed"],
      ["render", "webm", ["--video-bitrate", "600k", "--crf", "20"], "cannot be combined with --crf"],
      ["render", "mp4", ["--max-rate", "500k", "--buffer-size", "500k", "--encoder", "auto"], "require MP4/MKV output"],
      ["render", "gif", ["--max-rate", "500k", "--buffer-size", "500k"], "require MP4/MKV output"],
      ["render", "wav", ["--max-rate", "500k", "--buffer-size", "500k"], "require MP4/MKV output"],
      ["still", "png", ["--max-rate", "500k", "--buffer-size", "500k"], "only apply to MP4"],
    ] as const) {
      const result = await cli([cmd, input, join(dir, "bad." + extension), ...flags]);
      expect(result.exit).not.toBe(0);
      expect(result.stderr).toContain(expected);
    }
    expect(await readdir(dir)).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!engine)("rate limits reduce actual H.264 and H.265 bitrate with the same CRF and frames", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-vbv-"));
  try {
    const input = "tests/vbv-fixture.tsx";
    const ffprobe = process.env.RENDRIX_FFPROBE ?? "ffprobe";
    const bitrate = async (out: string) => {
      const p = Bun.spawn([ffprobe, "-v", "error", "-select_streams", "v:0",
        "-show_entries", "stream=bit_rate,nb_frames", "-of", "json", out], { stdout: "pipe" });
      const parsed = JSON.parse(await new Response(p.stdout).text());
      expect(await p.exited).toBe(0);
      expect(parsed.streams[0].nb_frames).toBe("60");
      return Number(parsed.streams[0].bit_rate);
    };
    for (const codec of ["h264", "h265"]) {
      const raw = join(dir, `unlimited-${codec}.mp4`), capped = join(dir, `capped-${codec}.mp4`);
      const common = ["--codec", codec, "--frames=5-64", "--renderer", "cpu", "--crf", "16"];
      for (const [out, args] of [[raw, []], [capped, ["--max-rate=200k", "--buffer-size=200k"]]] as const) {
        const result = await cli(["render", input, out, ...common, ...args]);
        if (result.exit) throw new Error(result.stderr);
      }
      const limited = await bitrate(capped);
      expect(limited).toBeGreaterThan(0);
      expect(limited).toBeLessThan(400_000);
      expect(await bitrate(raw)).toBeGreaterThan(limited * 2);
    }
    const abr = join(dir, "abr.mp4");
    await render({ input, out: abr, engine, renderer: "cpu", frames: 60,
      videoBitrate: "150k", encodingMaxRate: "200k", encodingBufferSize: "200k" });
    expect(await bitrate(abr)).toBeLessThan(400_000);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 45_000);

test.skipIf(!engine)("MKV video bitrate controls change native H.264 packets through CLI and renderMedia", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-mkv-rate-"));
  try {
    const low = join(dir, "low.mkv");
    // Infer MKV format from the filename in the CLI; explicitly select it in the API.
    const cliResult = await cli(["render", "tests/vbv-fixture.tsx", low, "--renderer", "cpu",
      "--frames", "60", "--gop", "10", "--video-bitrate", "125k", "--max-rate", "180k", "--buffer-size", "180k"]);
    if (cliResult.exit !== 0) throw new Error(cliResult.stderr);
    const high = join(dir, "high.mkv");
    const { buffer } = await renderMedia({ input: "tests/fixtures/remotion-scope/vbv.tsx",
      composition: { id: "Texture" }, frameRange: [0, 59], codec: "h264-mkv", renderer: "cpu",
      gopSize: 10, videoBitrate: "750k", encodingMaxRate: "1M", encodingBufferSize: "1M" });
    await Bun.write(high, buffer);
    function videoPacketBytes(out: string) {
      const result = Bun.spawnSync([process.env.RENDRIX_FFPROBE ?? "ffprobe", "-v", "error", "-select_streams", "v:0",
        "-count_frames", "-show_streams", "-show_format", "-show_packets", "-show_entries",
        "stream=codec_name,width,height,nb_read_frames:format=format_name:packet=size,flags,pts_time", "-of", "json", out]);
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      const { streams, format, packets } = JSON.parse(result.stdout.toString()) as {
        streams: { codec_name: string; width: number; height: number; nb_read_frames: string }[];
        format: { format_name: string };
        packets: { size: string; flags: string; pts_time: string }[];
      };
      expect(format.format_name.split(",")).toContain("matroska");
      expect(streams).toHaveLength(1);
      expect(streams[0]).toMatchObject({ codec_name: "h264", width: 192, height: 192, nb_read_frames: "60" });
      expect(packets).toHaveLength(60);
      // Packet order can differ from presentation order with B-frames.
      const keys = packets.filter(packet => packet.flags.includes("K"))
        .map(packet => Math.round(Number(packet.pts_time) * 30)).sort((a, b) => a - b);
      expect(keys[0]).toBe(0);
      expect([...keys, 60].slice(1).every((frame, i) => frame - keys[i]! <= 10)).toBe(true);
      return packets.reduce((sum, { size }) => sum + Number(size), 0);
    }
    const lowBytes = videoPacketBytes(low);
    expect(lowBytes).toBeGreaterThan(0);
    const highBytes = videoPacketBytes(high);
    expect(highBytes).toBeGreaterThan(lowBytes * 1.5);
    console.log(`MKV H.264 payload at 125k vs 750k targets: ${lowBytes} vs ${highBytes} bytes (60 decoded frames each)`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 45_000);

test.skipIf(!engine)("WebM bitrate targets change actual VP8 and VP9 packets through CLI and renderMedia", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-webm-rate-"));
  const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
  try {
    for (const codec of ["vp8", "vp9"] as const) {
      const low = join(dir, `low-${codec}.webm`);
      const high = join(dir, `high-${codec}.webm`);
      const cliResult = await cli(["render", "tests/vbv-fixture.tsx", low, "--renderer", "cpu",
        "--frames", "30", "--codec", codec, "--video-bitrate", "90k", "--max-rate", "180k", "--buffer-size", "180k"]);
      if (cliResult.exit !== 0) throw new Error(cliResult.stderr);
      const { buffer } = await renderMedia({ input: "tests/fixtures/remotion-scope/vbv.tsx", composition: { id: "Texture" },
        frameRange: [0, 29], codec, renderer: "cpu", videoBitrate: "600k", encodingMaxRate: "1.2M", encodingBufferSize: "1.2M" });
      await Bun.write(high, buffer);
      function sumPackets(path: string) {
        const result = Bun.spawnSync([ffprobe, "-v", "error", "-select_streams", "v:0", "-show_packets",
          "-show_streams", "-show_entries", "stream=codec_name,width,height:packet=size", "-of", "json", path]);
        if (result.exitCode !== 0) throw new Error(result.stderr.toString());
        const { streams, packets } = JSON.parse(result.stdout.toString()) as {
          streams: { codec_name: string; width: number; height: number }[]; packets: { size: string }[];
        };
        expect(streams).toHaveLength(1);
        expect(streams[0]).toMatchObject({ codec_name: codec, width: 192, height: 192 });
        expect(packets).toHaveLength(30);
        return packets.reduce((total, { size }) => total + Number(size), 0);
      }
      const lowBytes = sumPackets(low);
      expect(lowBytes).toBeGreaterThan(0);
      expect(sumPackets(high)).toBeGreaterThan(lowBytes * 1.25);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 45_000);

test("sample rate rejects invalid values and unsupported 44.1 kHz outputs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-sample-rate-invalid-"));
  try {
    const input = "tests/fixture.tsx";
    for (const [cmd, target, flags, message] of [
      ["render", "out.mp4", ["--sample-rate", "96000"], "requires 44100 or 48000"],
      ["render", "out.mp4", ["--sample-rate", "44100", "--muted"], "cannot be used with --muted"],
      ["render", "out.gif", ["--sample-rate", "48000"], "cannot be used with --muted or GIF"],
      ["render", "out.mov", ["--sample-rate", "44100"], "requires AAC or MP3"],
      ["render", "out.webm", ["--sample-rate", "44100"], "requires AAC or MP3"],
      ["render", "out.wav", ["--sample-rate", "44100", "--audio-bitrate", "128k"], "compressed audio"],
      ["still", "out.png", ["--sample-rate", "44100"], "only applies"],
      ["render", "frames", ["--sample-rate", "44100", "--sequence"], "only applies"],
    ] as const) {
      const result = await cli([cmd, input, join(dir, target), ...flags]);
      expect(result.exit).not.toBe(0);
      expect(result.stderr).toContain(message);
    }
    expect(await readdir(dir)).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!engine)("sample rate resamples rendered audio while leaving the cropped video unchanged", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-sample-rate-"));
  try {
    const input = "tests/gop-fixture.tsx";
    const ffmpeg = process.env.RENDRIX_FFMPEG ?? "ffmpeg", ffprobe = process.env.RENDRIX_FFPROBE ?? "ffprobe";
    const tone = join(dir, "tone.wav");
    expect(await Bun.spawn([ffmpeg, "-v", "error", "-f", "lavfi", "-i",
      "sine=frequency=600:sample_rate=48000:duration=1", "-ac", "2", "-c:a", "pcm_s16le", tone],
      { stderr: "inherit" }).exited).toBe(0);
    const common = ["--engine", engine!, "--renderer", "cpu", "--frames=2-19", "--audio-wav", tone];
    const go = async (name: string, ...opts: string[]) => {
      const result = await cli(["render", input, join(dir, name), ...common, ...opts]);
      if (result.exit !== 0) throw new Error(result.stderr);
      return JSON.parse(result.stdout);
    };
    const probeAudio = async (name: string, codec: string, rate: string) => {
      const p = Bun.spawn([ffprobe, "-v", "error", "-select_streams", "a:0", "-show_entries",
        "stream=codec_name,sample_rate,channels,duration", "-of", "json", join(dir, name)], { stdout: "pipe" });
      const parsed = JSON.parse(await new Response(p.stdout).text());
      expect(await p.exited).toBe(0);
      expect(parsed.streams[0]).toMatchObject({ codec_name: codec, sample_rate: rate, channels: 2 });
      expect(Math.abs(Number(parsed.streams[0].duration) - 0.6)).toBeLessThan(0.08);
    };
    const checksum = async (name: string) => {
      const p = Bun.spawn([ffmpeg, "-v", "error", "-i", join(dir, name),
        "-map", "0:v:0", "-c", "copy", "-f", "hash", "-"], { stdout: "pipe" });
      const hash = await new Response(p.stdout).text();
      expect(await p.exited).toBe(0);
      expect(hash).toMatch(/^SHA256=/);
      return hash;
    };
    await go("default.mp4");
    await go("aac.mp4", "--sample-rate=44100");
    await go("mp3.mp4", "--sample-rate=44100", "--audio-codec", "mp3");
    await go("aac.mov", "--sample-rate=44100", "--audio-codec", "aac");
    await probeAudio("default.mp4", "aac", "48000");
    await probeAudio("aac.mp4", "aac", "44100");
    await probeAudio("mp3.mp4", "mp3", "44100");
    await probeAudio("aac.mov", "aac", "44100");
    expect(await checksum("aac.mp4")).toBe(await checksum("default.mp4"));
    expect(await checksum("mp3.mp4")).toBe(await checksum("default.mp4"));
    const side = await go("video.mp4", "--sample-rate=44100", "--separate-audio-to", join(dir, "video.m4a"));
    expect(side.probe.streams).toHaveLength(1);
    await probeAudio("video.m4a", "aac", "44100");
    const only = await render({ input, out: join(dir, "only.mp3"), engine, renderer: "cpu",
      audioWav: tone, startFrame: 2, endFrame: 20, sampleRate: 44100 });
    expect(only).toMatchObject({ sample_rate: 44100, samples: 26460, channels: 2 });
    await probeAudio("only.mp3", "mp3", "44100");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 45_000);

test.skipIf(!engine)("44.1 kHz PCM WAV preserves the mixed cuts as both standalone and sidecar", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-wav-sample-rate-"));
  try {
    const ffmpeg = process.env.RENDRIX_FFMPEG ?? "ffmpeg", ffprobe = process.env.RENDRIX_FFPROBE ?? "ffprobe";
    const tone = join(dir, "tones.wav");
    expect(await Bun.spawn([ffmpeg, "-v", "error", "-f", "lavfi", "-i",
      "sine=frequency=620:sample_rate=48000:duration=1", "-ac", "2", "-c:a", "pcm_s16le", tone],
      { stderr: "inherit" }).exited).toBe(0);
    const input = "tests/gop-fixture.tsx";
    const frames = "1-6,8-19"; // 18 selected frames, fractional samples per frame.
    const samples = Math.ceil(Math.floor(18 * 48000 / 59) * 44100 / 48000);
    const common = ["--engine", engine!, "--renderer", "cpu", "--fps=59", `--frames=${frames}`,
      "--sample-rate=44100", "--audio-wav", tone];
    const go = async (name: string, ...opts: string[]) => {
      const result = await cli(["render", input, join(dir, name), ...common, ...opts]);
      if (result.exit !== 0) throw new Error(result.stderr);
      return JSON.parse(result.stdout);
    };

    const only = await go("only.wav");
    expect(only).toMatchObject({ backend: "audio", sample_rate: 44100, channels: 2, samples });
    const side = await go("video.mp4", "--separate-audio-to", join(dir, "video.wav"));
    expect(side.probe.streams).toHaveLength(1);
    expect(side.probe.streams[0]).toMatchObject({ codec_name: "h264", nb_read_frames: "18" });
    const decode = (name: string) => {
      const path = join(dir, name);
      const info = Bun.spawnSync([ffprobe, "-v", "error", "-show_streams", "-of", "json", path]);
      expect(info.exitCode).toBe(0);
      expect(JSON.parse(info.stdout.toString()).streams).toMatchObject([{
        codec_name: "pcm_s16le", sample_rate: "44100", channels: 2, time_base: "1/44100", duration_ts: samples,
      }]);
      const pcm = Bun.spawnSync([ffmpeg, "-v", "error", "-i", path, "-f", "s16le", "-"]);
      expect(pcm.exitCode).toBe(0);
      expect(pcm.stdout.length).toBe(samples * 4);
      // Confirm the decoded waveform remains audible across both selected cuts.
      for (const sample of [1000, 8000, 12000]) {
        const chunk = pcm.stdout.subarray(4 * sample, 4 * (sample + 200));
        expect(chunk.some(byte => byte !== 0)).toBe(true);
      }
      return pcm.stdout;
    };
    expect(decode("video.wav")).toEqual(decode("only.wav"));

    const buffer = await renderMedia({ input: "tests/fixtures/remotion-scope/render-media-cuts.jsx",
      composition: { id: "Cuts" }, codec: "wav", renderer: "cpu", publicDir: dir,
      frameRange: 0, sampleRate: 44100 });
    expect(buffer.buffer.subarray(0, 4).toString()).toBe("RIFF");
    expect(buffer.buffer.readUInt32LE(24)).toBe(44100);
    expect((await readdir(dir)).sort()).toEqual(["only.wav", "tones.wav", "video.mp4", "video.wav"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
