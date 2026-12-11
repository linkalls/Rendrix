import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Artifact, frameHtml } from "rendrix";
import { render, renderFrames, renderMedia, renderStill, type EmittedArtifact } from "rendrix/render";

test("Artifact declarations are absent from preview HTML", () => {
  const html = frameHtml(() => <div>picture<Artifact filename="notes.txt" content="no preview text" /><Artifact filename="cover.png" content={Artifact.Thumbnail} /></div>,
    { width: 64, height: 64, fps: 30, durationInFrames: 4 }, 0);
  expect(html).toContain("<div>picture</div>");
  expect(html).not.toContain("notes.txt");
  expect(html).not.toContain("no preview text");
  expect(html).not.toContain("cover.png");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("native export emits source-frame text and binary artifacts, not files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-artifact-"));
  try {
    const input = join(dir, "entry.jsx");
    await Bun.write(input, `
      import React from "react";
      import { Artifact, Composition, registerRoot, Sequence, useCurrentFrame } from "remotion";
      function Sidecar({ same, invalid }) {
        const frame = useCurrentFrame();
        return <>
          <Artifact filename={invalid ? "../escape.txt" : same ? "same.txt" : "captions/frame-" + frame + ".txt"}
            content={"日本語 " + frame} />
          <Artifact filename={"binary-" + frame + ".dat"} content={new Uint8Array([0, frame, 255])} />
        </>;
      }
      function Comp(props) {
        return <div style={{backgroundColor:"blue",width:64,height:64}}>
          <Sequence from={1}><Sidecar {...props} /></Sequence>
        </div>;
      }
      registerRoot(() => <Composition id="Sidecars" component={Comp} width={64} height={64} fps={24} durationInFrames={6} />);
    `);
    const base = { input, composition: { id: "Sidecars" }, codec: "h264", renderer: "cpu" } as const;
    const events: EmittedArtifact[] = [];
    const handled: number[] = [];
    const { buffer } = await renderMedia({ ...base, muted: true, frameRange: [[0, 1], [4, 4]],
      onProgress: event => { if (event.progress === 1) handled.push(events.length); },
      onArtifact: async event => {
        await Promise.resolve();
        events.push(event);
      } });
    expect(buffer.toString("ascii", 4, 8)).toBe("ftyp");
    expect(events).toEqual([
      { filename: "captions/frame-0.txt", content: "日本語 0", frame: 1 },
      { filename: "binary-0.dat", content: Uint8Array.of(0, 0, 255), frame: 1 },
      { filename: "captions/frame-3.txt", content: "日本語 3", frame: 4 },
      { filename: "binary-3.dat", content: Uint8Array.of(0, 3, 255), frame: 4 },
    ]);
    expect(handled).toEqual([4]);
    expect(await readdir(dir)).toEqual(["entry.jsx"]);

    const bad = join(dir, "bad.mp4");
    await expect(renderMedia({ ...base, outputLocation: bad, frameRange: [1, 2], inputProps: { same: true },
      onArtifact: () => {} })).rejects.toThrow("already emitted: same.txt");
    await expect(renderMedia({ ...base, outputLocation: bad, frameRange: 1, inputProps: { invalid: true },
      onArtifact: () => {} })).rejects.toThrow("relative path");
    await expect(renderMedia({ ...base, outputLocation: bad, frameRange: 1, onArtifact: async () => {
      throw new Error("sidecar callback rejected");
    } })).rejects.toThrow("sidecar callback rejected");
    expect(await readdir(dir)).toEqual(["entry.jsx"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 25_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("native still emits its source-frame artifacts only after encoding", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-still-artifact-"));
  try {
    const input = join(dir, "entry.jsx");
    const output = join(dir, "poster.png");
    await Bun.write(input, `
      import React from "react";
      import { AbsoluteFill, Artifact, Composition, registerRoot, Sequence, useCurrentFrame } from "remotion";
      function Sidecar({ duplicate }) {
        const frame = useCurrentFrame();
        return <>
          <Artifact filename="notes/info.txt" content={"日本語 " + frame} />
          <Artifact filename={duplicate ? "notes/info.txt" : "frame.bin"} content={Uint8Array.of(1, frame, 255)} />
        </>;
      }
      function Comp(props) {
        return <AbsoluteFill style={{backgroundColor:"#2456ae"}}>
          <Sequence from={1}><Sidecar {...props} /></Sequence>
        </AbsoluteFill>;
      }
      registerRoot(() => <Composition id="Poster" component={Comp} width={64} height={64} fps={24} durationInFrames={5} />);
    `);
    const options = { input, composition: { id: "Poster" }, renderer: "cpu", frame: 4 } as const;
    const events: EmittedArtifact[] = [];
    const { buffer, contentType } = await renderStill({ ...options, output: null, onArtifact: async event => {
      await Promise.resolve();
      events.push(event);
    } });
    expect(contentType).toBe("image/png");
    expect(buffer?.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    expect(events).toEqual([
      { filename: "notes/info.txt", content: "日本語 3", frame: 4 },
      { filename: "frame.bin", content: Uint8Array.of(1, 3, 255), frame: 4 },
    ]);
    expect(await readdir(dir)).toEqual(["entry.jsx"]);
    expect((await renderStill({ ...options, output: null })).buffer).toEqual(buffer);

    await Bun.write(output, "existing");
    await expect(renderStill({ ...options, output, onArtifact: async () => {
      expect(await readFile(output, "utf8")).toBe("existing");
      throw new Error("still consumer rejected");
    } })).rejects.toThrow("still consumer rejected");
    expect(await readFile(output, "utf8")).toBe("existing");
    await expect(renderStill({ ...options, output, inputProps: { duplicate: true },
      onArtifact: () => {} })).rejects.toThrow("already emitted: notes/info.txt");
    expect(await readFile(output, "utf8")).toBe("existing");
    const abort = new AbortController();
    await expect(renderStill({ ...options, output, signal: abort.signal, onArtifact: () => {
      abort.abort(new Error("cancelled in callback"));
      return new Promise<void>(() => {});
    } })).rejects.toThrow("cancelled in callback");
    expect(await readFile(output, "utf8")).toBe("existing");

    let consumedWithExisting = false;
    await expect(renderStill({ ...options, output, overwrite: false, onArtifact: () => {
      consumedWithExisting = true;
    } })).rejects.toThrow("output already exists");
    expect(consumedWithExisting).toBe(false);

    const race = join(dir, "new.png");
    await expect(renderStill({ ...options, output: race, overwrite: false, onArtifact: async ({ filename }) => {
      if (filename === "frame.bin") await Bun.write(race, "created while rendering");
    } })).rejects.toThrow();
    expect(await readFile(race, "utf8")).toBe("created while rendering");
    expect(await renderStill({ ...options, output, onArtifact: () => {} })).toEqual({ buffer: null, contentType });
    expect((await readFile(output)).equals(buffer!)).toBe(true);
    expect((await readdir(dir)).sort()).toEqual(["entry.jsx", "new.png", "poster.png"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 25_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("CLI artifacts require an opt-in directory and clean up after a failed render", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-artifacts-cli-"));
  try {
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    const entry = join(dir, "entry.jsx");
    await Bun.write(entry, `
      import React from "react";
      import { Artifact, AbsoluteFill, Composition, registerRoot, useCurrentFrame } from "remotion";
      function Scene({ collision }) {
        const frame = useCurrentFrame();
        return <AbsoluteFill style={{ backgroundColor: "blue" }}>
          {frame === 1 && <><Artifact filename="metadata/frame.txt" content="日本語" />
            <Artifact filename="marker.bin" content={Uint8Array.of(0, 123, 255)} /></>}
          {frame === 2 && collision && <Artifact filename="metadata" content="not a directory" />}
        </AbsoluteFill>;
      }
      registerRoot(() => <Composition id="Scene" component={Scene} width={64} height={64} fps={24} durationInFrames={3} />);
    `);
    const run = async (command: string, ...args: string[]) => {
      const child = Bun.spawn([process.execPath, cli, command, entry, "--remotion-entry",
        "--renderer", "cpu", ...args], { cwd: dir, stdout: "pipe", stderr: "pipe",
        env: { ...process.env, RENDRIX_ENGINE: resolve(process.env.RENDRIX_ENGINE!) } });
      const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(),
        new Response(child.stderr).text(), child.exited]);
      return { stdout, stderr, code };
    };
    const mp4 = "video.mp4";
    const r = await run("render", mp4, "--muted", "--frames", "1-1", "--artifacts-dir", "video-data");
    if (r.code !== 0) throw new Error(r.stderr);
    expect(JSON.parse(r.stdout).complete).toBe(true);
    expect((await readFile(join(dir, mp4))).toString("ascii", 4, 8)).toBe("ftyp");
    expect(await readFile(join(dir, "video-data", "metadata", "frame.txt"), "utf8")).toBe("日本語");
    expect([...await readFile(join(dir, "video-data", "marker.bin"))]).toEqual([0, 123, 255]);
    const still = await run("still", "image.png", "--frame", "1", "--artifacts-dir", "image-data");
    if (still.code !== 0) throw new Error(still.stderr);
    expect((await readFile(join(dir, "image.png"))).subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    expect(await readFile(join(dir, "image-data", "metadata", "frame.txt"), "utf8")).toBe("日本語");

    expect((await run("still", "no-artifacts.png", "--frame", "1")).code).toBe(0);
    expect((await run("still", "no-declarations.png", "--frame", "0", "--artifacts-dir", "empty")).code).toBe(0);
    expect(await readdir(dir)).not.toContain("empty");
    expect(await readdir(dir)).not.toContain("metadata");
    expect(await readdir(dir)).not.toContain("marker.bin");

    await mkdir(join(dir, "existing"));
    await Bun.write(join(dir, "existing", "keep.txt"), "do not change");
    const clash = await run("render", "unused.mp4", "--muted", "--artifacts-dir", "existing");
    expect(clash.code).not.toBe(0);
    expect(clash.stderr).toContain("--artifacts-dir already exists");
    expect(await readdir(join(dir, "existing"))).toEqual(["keep.txt"]);
    expect(await readFile(join(dir, "existing", "keep.txt"), "utf8")).toBe("do not change");
    expect(await readdir(dir)).not.toContain("unused.mp4");

    const overlap = await run("still", "overlap/image.png", "--artifacts-dir", "overlap");
    expect(overlap.code).not.toBe(0);
    expect(overlap.stderr).toContain("must not overlap");
    const raw = await run("render", mp4, "--muted", "--artifacts-dir", "raw-and-artifacts", "--raw-frames", "raw-and-artifacts/debug.rgba");
    expect(raw.code).not.toBe(0);
    expect(raw.stderr).toContain("must not overlap");
    expect(await readdir(dir)).not.toContain("overlap");
    expect(await readdir(dir)).not.toContain("raw-and-artifacts");
    if (process.platform !== "win32") {
      await symlink(dir, join(dir, "alias"), "dir");
      const alias = await run("still", "alias/same-location/image.png", "--artifacts-dir", "same-location");
      expect(alias.code).not.toBe(0);
      expect(alias.stderr).toContain("must not overlap");
      expect(await readdir(dir)).not.toContain("same-location");
    }

    const previous = await readFile(join(dir, mp4));
    const failure = await run("render", mp4, "--muted", "--frames", "1-2",
      "--artifacts-dir", "failed", "--props", '{"collision":true}');
    expect(failure.code).not.toBe(0);
    expect(failure.stderr).toContain("metadata");
    expect((await readFile(join(dir, mp4))).equals(previous)).toBe(true);
    expect(await readdir(dir)).not.toContain("failed");
    const failedSequence = await run("render", "frames", "--sequence", "--frames", "1-2",
      "--artifacts-dir", "failed-sequence", "--props", '{"collision":true}');
    expect(failedSequence.code).not.toBe(0);
    expect(failedSequence.stderr).toContain("metadata");
    expect(await readdir(join(dir, "frames"))).toEqual(["element-1.jpeg"]);
    expect(await readdir(dir)).not.toContain("failed-sequence");
    const noSequenceArtifacts = await run("render-frames", "empty-frames", "--frames", "0-0", "--artifacts-dir", "empty-sidecars");
    expect(noSequenceArtifacts.code).toBe(0);
    expect(await readdir(join(dir, "empty-frames"))).toEqual(["frame-000000.png"]);
    expect(await readdir(dir)).not.toContain("empty-sidecars");
    expect((await run("compositions", "--artifacts-dir", "unsupported")).stderr)
      .toContain("only applies to rendrix render, still, and render-frames");
    expect((await run("render", "--artifacts-dir", "out")).stderr)
      .toContain("must not overlap a media or stills output");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 35_000);

function thumbnailScene(dir: string) {
  const input = join(dir, "thumbnail.jsx");
  return Bun.write(input, `
    import React from "react";
    import { AbsoluteFill, Artifact, Composition, registerRoot, useCurrentFrame } from "remotion";
    function ThumbnailScene({sequence = false, duplicate = false}) {
      const frame = useCurrentFrame();
      return <AbsoluteFill style={{backgroundColor: frame === 1 ? "#238025" : "#103fdd"}}>
        <Artifact filename={"frame-" + frame + ".png"} content={Artifact.Thumbnail} />
        {frame === 1 && <Artifact filename="another.png" content={Artifact.Thumbnail} />}
        <Artifact filename={"notes-" + frame + ".txt"} content={"source " + frame} />
        {sequence && <Artifact filename={duplicate ? "same.bin" : "frame-" + frame + ".bin"} content={Uint8Array.of(frame, 255)} />}
      </AbsoluteFill>;
    }
    registerRoot(() => <Composition id="Shot" component={ThumbnailScene} width={64} height={48} fps={24} durationInFrames={6}/>);
  `).then(() => input);
}

test.skipIf(!process.env.RENDRIX_ENGINE)("sequence CLI saves only selected frame artifacts into a separate directory", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-cli-sequence-artifacts-"));
  try {
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    const entry = await thumbnailScene(dir);
    const run = async (command: string, ...args: string[]) => {
      const child = Bun.spawn([process.execPath, cli, command, entry, "--remotion-entry", "--renderer", "cpu", ...args],
        { cwd: dir, stdout: "pipe", stderr: "pipe", env: { ...process.env, RENDRIX_ENGINE: resolve(process.env.RENDRIX_ENGINE!) } });
      const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(),
        new Response(child.stderr).text(), child.exited]);
      return { stdout, stderr, code };
    };
    const variants = [
      ["render", "explicit", "element-1.png", "element-4.png", "--sequence", "--frames", "1,4", "--image-format", "png"],
      ["render", "implicit", "element-1.png", "element-4.png", "--frames", "1,4"],
      ["render-frames", "native", "frame-000001.jpg", "frame-000004.jpg", "--frames", "1-4", "--every-nth-frame", "3", "--image-format", "jpeg"],
    ];
    for (const [command, label, first, last, ...flags] of variants) {
      const output = `${label}-frames`, artifacts = `${label}-artifacts`;
      const result = await run(command!, "--out", output, "--artifacts-dir", artifacts, ...flags);
      if (result.code !== 0) throw new Error(result.stderr);
      expect(JSON.parse(result.stdout).frames).toBe(2);
      expect((await readdir(join(dir, output))).sort()).toEqual([first, last]);
      expect((await readdir(join(dir, artifacts))).sort()).toEqual(["another.png", "frame-1.png", "frame-4.png", "notes-1.txt", "notes-4.txt"]);
      expect(await readFile(join(dir, artifacts, "notes-4.txt"), "utf8")).toBe("source 4");
      expect((await readFile(join(dir, artifacts, "frame-1.png"))).equals(await readFile(join(dir, output, first!)))).toBe(true);
      expect((await readFile(join(dir, artifacts, "frame-4.png"))).equals(await readFile(join(dir, output, last!)))).toBe(true);
    }

    for (const [output, artifacts] of [["same", "same"], ["sidecars/frames", "sidecars"], ["native-frames", "native-frames/embedded"]] as const) {
      const overlap = await run("render-frames", "--out", output, "--artifacts-dir", artifacts);
      expect(overlap.code).not.toBe(0);
      expect(overlap.stderr).toContain("must not overlap");
    }
    expect(await readdir(dir)).not.toContain("same");
    expect(await readdir(dir)).not.toContain("sidecars");
    expect(await readdir(join(dir, "native-frames"))).not.toContain("embedded");

    const missing = await run("render", "--sequence", "--artifacts-dir", "missing");
    expect(missing.code).not.toBe(0);
    expect(missing.stderr).toContain("explicit image output directory");
    expect(await readdir(dir)).not.toContain("missing");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 25_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("image sequences emit only selected artifacts with exact encoded thumbnail bytes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-thumbnail-sequence-"));
  try {
    const input = await thumbnailScene(dir);
    const base = { input, composition: { id: "Shot" }, renderer: "cpu", inputProps: { sequence: true },
      frames: [4, 1], scale: 1.5, imageFormat: "jpeg", jpegQuality: 88 } as const;
    const thumbnails = new Map<number, Uint8Array>();
    const destinations: number[] = [];
    const disk = join(dir, "disk");
    const artifactOrder: string[] = [];
    const onArtifact = async ({ filename, content, frame }: EmittedArtifact) => {
      await Promise.resolve();
      artifactOrder.push(`${frame}:${filename}`);
      if (filename.endsWith(".png")) {
        expect(content).toBeInstanceOf(Uint8Array);
        const bytes = content as Uint8Array;
        expect([...bytes.subarray(0, 3)]).toEqual([255, 216, 255]);
        if (!thumbnails.has(frame)) thumbnails.set(frame, Uint8Array.from(bytes));
        else expect(bytes).toEqual(thumbnails.get(frame)!);
        bytes.fill(0);
      } else if (filename.endsWith(".bin")) expect(content).toEqual(Uint8Array.of(frame, 255));
      else expect(content).toBe(`source ${frame}`);
    };
    const report = await renderFrames({ ...base, outputDir: null, onArtifact, onFrameBuffer: (bytes, frame) => {
      expect(thumbnails.has(frame)).toBe(true);
      expect(bytes.equals(Buffer.from(thumbnails.get(frame)!))).toBe(true);
      destinations.push(frame);
    } });
    expect(report.frameCount).toBe(2);
    expect(destinations).toEqual([1, 4]);
    const ordering = ["1:frame-1.png", "1:another.png", "1:notes-1.txt", "1:frame-1.bin",
      "4:frame-4.png", "4:notes-4.txt", "4:frame-4.bin"];
    expect(artifactOrder).toEqual(ordering);
    artifactOrder.length = 0;
    await renderFrames({ ...base, outputDir: disk, onArtifact });
    expect(artifactOrder).toEqual(ordering);
    expect((await readdir(disk)).sort()).toEqual(["element-1.jpeg", "element-4.jpeg"]);
    for (const frame of [1, 4]) {
      expect((await readFile(join(disk, `element-${frame}.jpeg`))).equals(Buffer.from(thumbnails.get(frame)!))).toBe(true);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 25_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("failed sequence artifacts leave earlier frames and competing files intact", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-artifact-sequence-failure-"));
  try {
    const input = await thumbnailScene(dir);
    const base = { input, composition: { id: "Shot" }, renderer: "cpu", imageFormat: "png", frames: [1, 4] } as const;
    const outputDir = join(dir, "output");
    await expect(renderFrames({ ...base, outputDir, onArtifact: async ({ frame }) => {
      await Promise.resolve();
      if (frame === 4) throw new Error("sidecar failed");
    } })).rejects.toThrow("sidecar failed");
    expect(await readdir(outputDir)).toEqual(["element-1.png"]);

    const duplicateDir = join(dir, "duplicate");
    await expect(renderFrames({ ...base, outputDir: duplicateDir, inputProps: { sequence: true, duplicate: true },
      onArtifact: () => {} })).rejects.toThrow("already emitted: same.bin");
    expect(await readdir(duplicateDir)).toEqual(["element-1.png"]);

    const racedDir = join(dir, "raced"), racedFile = join(racedDir, "element-1.png");
    await expect(renderFrames({ ...base, outputDir: racedDir, onArtifact: async () => {
      await Bun.write(racedFile, "another process");
    } })).rejects.toThrow();
    expect(await readdir(racedDir)).toEqual(["element-1.png"]);
    expect(await readFile(racedFile, "utf8")).toBe("another process");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 25_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("still thumbnails reuse the encoded output format and bytes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-thumbnail-still-"));
  try {
    const input = await thumbnailScene(dir);
    const base = { input, composition: { id: "Shot" }, renderer: "cpu", frame: 4 } as const;
    const captures: EmittedArtifact[] = [];
    const { buffer } = await renderStill({ ...base, output: null,
      onArtifact: shot => { captures.push(shot); } });
    expect(captures.map(shot => [shot.filename, shot.frame])).toEqual([["frame-4.png", 4], ["notes-4.txt", 4]]);
    expect(Buffer.from(captures[0]!.content).equals(buffer!)).toBe(true);
    const out = join(dir, "still.jpg");
    const jpeg: EmittedArtifact[] = [];
    await renderStill({ ...base, frame: 1, output: out, imageFormat: "jpeg", onArtifact: shot => {
      if (shot.content instanceof Uint8Array) {
        jpeg.push({ ...shot, content: Uint8Array.from(shot.content) });
        shot.content.fill(0);
      }
    } });
    const bytes = await readFile(out);
    expect([...bytes.subarray(0, 3)]).toEqual([255, 216, 255]);
    expect(jpeg.map(shot => [shot.filename, shot.frame])).toEqual([["frame-1.png", 1], ["another.png", 1]]);
    expect(jpeg.every(shot => Buffer.from(shot.content).equals(bytes))).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 25_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("video emits the exact scaled native frame as a PNG without a second draw", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-thumbnail-video-"));
  try {
    const input = await thumbnailScene(dir);
    const rawFrames = join(dir, "native.rgba"), output = join(dir, "video.mp4");
    const captures: EmittedArtifact[] = [];
    await render({ input, out: output, composition: "Shot", remotionEntry: true, renderer: "cpu",
      muted: true, scale: 1.5, rawFrames,
      frameRanges: [{ startFrame: 1, endFrame: 2 }, { startFrame: 4, endFrame: 5 }],
      onArtifact: shot => {
        captures.push(shot.content instanceof Uint8Array ? { ...shot, content: Uint8Array.from(shot.content) } : shot);
        if (shot.content instanceof Uint8Array) shot.content.fill(0);
      } });
    expect(captures.map(a => [a.filename, a.frame])).toEqual([
      ["frame-1.png", 1], ["another.png", 1], ["notes-1.txt", 1], ["frame-4.png", 4], ["notes-4.txt", 4],
    ]);
    expect(captures[2]!.content).toBe("source 1");
    expect(captures[4]!.content).toBe("source 4");
    expect(captures[1]!.content).toEqual(captures[0]!.content);
    const rgba = await readFile(rawFrames);
    const length = 96 * 72 * 4;
    expect(rgba.byteLength).toBe(2 * length);
    for (const [i, a] of [captures[0]!, captures[3]!].entries()) {
      const png = Buffer.from(a.content);
      expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([96, 72]);
      const file = join(dir, a.filename);
      await Bun.write(file, png);
      const child = Bun.spawn([process.env.RENDRIX_FFMPEG ?? "ffmpeg", "-v", "error", "-threads", "1",
        "-i", file, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"],
        { stdout: "pipe", stderr: "inherit" });
      const [buffer, code] = await Promise.all([new Response(child.stdout).arrayBuffer(), child.exited]);
      expect(code).toBe(0);
      expect(Buffer.from(buffer).equals(rgba.subarray(i * length, (i + 1) * length))).toBe(true);
    }
    expect((await readFile(output)).toString("ascii", 4, 8)).toBe("ftyp");

    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    const child = Bun.spawn([process.execPath, cli, "render", input, "cli.mp4", "--remotion-entry", "--renderer", "cpu",
      "--muted", "--frames", "1-1", "--scale", "1.5", "--artifacts-dir", "sidecars"],
      { cwd: dir, stdout: "pipe", stderr: "pipe", env: { ...process.env, RENDRIX_ENGINE: resolve(process.env.RENDRIX_ENGINE!) } });
    const [status, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    if (status !== 0) throw new Error(stderr);
    expect((await readFile(join(dir, "sidecars", "frame-1.png"))).equals(Buffer.from(captures[0]!.content))).toBe(true);

    const gif = join(dir, "video.gif");
    const gifCaptures: EmittedArtifact[] = [];
    await render({ input, out: gif, composition: "Shot", remotionEntry: true, renderer: "cpu",
      muted: true, scale: 1.5, startFrame: 1, endFrame: 2,
      onArtifact: shot => { gifCaptures.push(shot); } });
    expect((await readFile(gif)).toString("ascii", 0, 3)).toBe("GIF");
    expect(Buffer.from(gifCaptures[0]!.content).equals(Buffer.from(captures[0]!.content))).toBe(true);

    await expect(renderMedia({ input, composition: { id: "Shot" }, codec: "wav", frameRange: 1, onArtifact: () => {} }))
      .rejects.toThrow("Artifact.Thumbnail requires visual output");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 35_000);
