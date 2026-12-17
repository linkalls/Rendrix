import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("migration CLI checks immutable numeric and boolean prop aliases", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-prop-alias-"));
  try {
    const input = join(dir, "entry.jsx");
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    await Bun.write(input, `
      import {Audio, OffthreadVideo, Sequence, Series} from "remotion";
      throw new Error("do not evaluate source");
      const fast = 3;
      const rate = (fast);
      const negative = -1;
      const off = false;
      const yes = true;
      const badDuration = (negative);
      const goodDuration = 20;
      let mutable = fast;
      const computed = Math.max(fast, 4);
      const Scene = () => <>
        <Audio src="sound.wav" playbackRate={rate} />
        <OffthreadVideo src="clip.mp4" playbackRate={rate} muted={off} />
        <Sequence playbackRate={negative} />
        <Series loop={yes} durationInFrames={badDuration} />
        <Series loop={yes} durationInFrames={goodDuration} />
        <OffthreadVideo src="clip.mp4" playbackRate={rate} muted={yes} />
        <Audio src="sound.wav" playbackRate={mutable} />
        <Audio src="sound.wav" playbackRate={computed} />
        <Audio src="sound.wav" playbackRate={rate} {...runtimeProps} />
      </>;
      function Shadow({rate}) { return <Audio src="sound.wav" playbackRate={rate} />; }
    `);
    const run = () => Bun.spawnSync([process.execPath, cli, "check-compatibility", input],
      {stdout: "pipe", stderr: "pipe"});
    const invalid = run();
    expect(invalid.exitCode).toBe(1);
    expect(JSON.parse(invalid.stdout.toString()).issues.map((issue: {api: string}) => issue.api)).toEqual([
      "remotion:Audio.playbackRate",
      "remotion:OffthreadVideo.playbackRate",
      "remotion:Sequence.playbackRate",
      "remotion:Series.loop",
    ]);
    const source = await Bun.file(input).text();
    await Bun.write(input, source.replace("fast = 3", "fast = 1").replace("negative = -1", "negative = 1"));
    const fixed = run();
    expect(fixed.exitCode).toBe(0);
    expect(JSON.parse(fixed.stdout.toString())).toEqual({scannedFiles: 1, issues: []});
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}, 20_000);

test("migration CLI checks immutable wrapper and volume-curve aliases without evaluating source", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-wrapper-alias-"));
  try {
    const input = join(dir, "entry.jsx");
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    await Bun.write(input, `
      import {Loop, Series, OffthreadVideo} from "remotion";
      throw new Error("do not evaluate source");
      const noWrapper = "none";
      const layout = (noWrapper);
      const cls = "hero";
      const style = {opacity: 0.8};
      const curve = f => f / 24;
      const volume = (curve);
      const repeat = "repeat";
      const extend = "extend";
      let runtimeBehavior = repeat;
      const Invalid = () => <>
        <Loop durationInFrames={24} layout={layout} className={cls} />
        <Series.Sequence durationInFrames={24} layout={layout} style={style} />
        <OffthreadVideo src="a.mp4" volume={volume} loop loopVolumeCurveBehavior={repeat} />
        <OffthreadVideo src="a.mp4" volume={volume} loop />
      </>;
      const ValidOrUnknown = () => <>
        <Loop durationInFrames={24} layout={layout} className={undefined} />
        <Series.Sequence durationInFrames={24} layout={layout} style={style} {...props} />
        <OffthreadVideo src="a.mp4" volume={volume} loop loopVolumeCurveBehavior={extend} />
        <OffthreadVideo src="a.mp4" volume={volume} loop loopVolumeCurveBehavior={runtimeBehavior} />
        <OffthreadVideo src="a.mp4" volume={volume} loop trimAfter={24} />
        <OffthreadVideo src="a.mp4" volume={volume} loop muted />
      </>;
      function Shadow({layout, volume}) {
        return <><Loop durationInFrames={24} layout={layout} style={style} />
          <OffthreadVideo src="a.mp4" volume={volume} loop /></>;
      }
    `);
    const run = Bun.spawnSync([process.execPath, cli, "check-compatibility", input], {
      stdout: "pipe", stderr: "pipe",
    });
    expect(run.exitCode).toBe(1);
    const issues = JSON.parse(run.stdout.toString()).issues;
    expect(issues.map((issue: {api: string}) => issue.api)).toEqual([
      "remotion:Loop.className",
      "remotion:Series.Sequence.style",
      "remotion:OffthreadVideo.volume",
      "remotion:OffthreadVideo.volume",
    ]);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}, 20_000);
