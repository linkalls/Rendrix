import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { render } from "../packages/rendrix/src/render";

const engine = process.env.RENDRIX_ENGINE;
async function cli(args: string[]) {
  const proc = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", ...args],
    { stdout: "pipe", stderr: "pipe" });
  const [exit, stdout, stderr] = await Promise.all([proc.exited,
    new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { exit, stdout, stderr };
}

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
    const still = await cli(["still", "tests/fixture.tsx", "--out", join(dir, "still.png"), "--frame", "0", "--fps", "20"]);
    expect(still.stderr).toContain("--fps is only supported by rendrix render");
    expect(await readdir(dir)).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!engine)("CLI export overrides update actual MP4 layout, frame timing and range after metadata", async () => {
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
