import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Artifact, frameHtml } from "rendrix";
import { renderMedia, renderStill, type EmittedArtifact } from "rendrix/render";

test("Artifact declarations are absent from preview HTML", () => {
  const html = frameHtml(() => <div>picture<Artifact filename="notes.txt" content="no preview text" /></div>,
    { width: 64, height: 64, fps: 30, durationInFrames: 4 }, 0);
  expect(html).toContain("<div>picture</div>");
  expect(html).not.toContain("notes.txt");
  expect(html).not.toContain("no preview text");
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
    expect((await run("render", "frames", "--sequence", "--artifacts-dir", "also-data")).stderr)
      .toContain("only applies to single-file");
    expect((await run("render", "--artifacts-dir", "without-output")).stderr)
      .toContain("explicit media output");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 35_000);
