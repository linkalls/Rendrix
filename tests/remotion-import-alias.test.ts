import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("migration CLI recognizes const aliases of Remotion components and helpers", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-import-alias-"));
  try {
    const input = join(dir, "entry.jsx");
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    const url = "https://cdn.example.invalid/audio.wav?token=private";
    await Bun.write(input, `
      import {Audio, staticFile, Series} from "remotion";
      import * as R from "remotion";
      import {getAudioDurationInSeconds as audioDuration} from "@remotion/media-utils";
      throw new Error("do not evaluate the entry");
      const Base = Audio;
      const Clip = (Base);
      const Video = R.OffthreadVideo;
      const Show = Series;
      const localFile = staticFile;
      const duration = audioDuration;
      let Mutable = Audio;
      const Wrapper = (props) => <Audio {...props} />;
      function Shadow({Clip}) { return <Clip playbackRate={3}/>; }
      const Scene = () => <>
        <Clip playbackRate={3}/>
        <Video src={${JSON.stringify(url)}}/>
        <Show.Sequence playbackRate={-1}/>
        <Mutable playbackRate={3}/>
        <Wrapper playbackRate={3}/>
      </>;
      duration(${JSON.stringify(url)});
      localFile("missing.png");
    `);
    const result = Bun.spawnSync([process.execPath, cli, "check-compatibility", input, "--public-dir", dir],
      {stdout: "pipe", stderr: "pipe"});
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString() + result.stderr.toString()).not.toContain("token=private");
    expect(JSON.parse(result.stdout.toString()).issues.map((issue: {api: string}) => issue.api)).toEqual([
      "remotion:Audio.playbackRate",
      "remotion:OffthreadVideo.remote-source",
      "remotion:Series.Sequence.playbackRate",
      "@remotion/media-utils:getAudioDurationInSeconds.remote-source",
      "remotion:staticFile.local-source",
    ]);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}, 20_000);

test("migration CLI recognizes immutable destructuring from scoped namespaces", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-import-destructure-"));
  try {
    const input = join(dir, "entry.jsx");
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    await Bun.write(input, `
      import * as R from "remotion";
      import * as Media from "@remotion/media-utils";
      throw new Error("the migration check must not execute this file");
      const alias = R;
      const {Audio: Clip, ["staticFile"]: file, missingExport, Video: WithFallback = Other, ...rest} = alias;
      const {getAudioDurationInSeconds: duration} = Media;
      let {Audio: Mutable} = R;
      function Shadow({Clip}) { return <Clip playbackRate={3}/>; }
      const Scene = () => <>
        <Clip playbackRate={3}/>
        <WithFallback playbackRate={3}/>
        <Mutable playbackRate={3}/>
        <rest.Audio playbackRate={3}/>
      </>;
      const asset = "missing.wav";
      file(asset);
      const remote = "https://cdn.example.invalid/read.wav?token=private";
      duration(remote);
      const modules = await import("remotion");
      const {AnimatedImage: MotionImage} = modules;
      const Images = () => <MotionImage src={remote}/>;
      const {Sequence: Section} = alias;
      const Timing = () => <Section playbackRate={-1}/>;
      const MediaClip = Clip;
      const Second = () => <MediaClip playbackRate={3}/>;
    `);
    const result = Bun.spawnSync([process.execPath, cli, "check-compatibility", input, "--public-dir", dir],
      {stdout: "pipe", stderr: "pipe"});
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString() + result.stderr.toString()).not.toContain("token=private");
    expect(JSON.parse(result.stdout.toString()).issues.map((issue: {api: string}) => issue.api)).toEqual([
      "remotion:missingExport",
      "remotion:Audio.playbackRate",
      "remotion:staticFile.local-source",
      "@remotion/media-utils:getAudioDurationInSeconds.remote-source",
      "remotion:AnimatedImage.remote-source",
      "remotion:Sequence.playbackRate",
      "remotion:Audio.playbackRate",
    ]);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}, 20_000);
