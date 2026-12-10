import { expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
