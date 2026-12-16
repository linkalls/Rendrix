import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { withPreviewServer } from "rendrix/player";
import { renderStill, selectComposition } from "rendrix/render";
import { createPreviewFrameTimeline, formatPreviewExportFrames } from "../packages/rendrix/src/preview-frame-timeline";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const input = "tests/preview-range-fixture.tsx";
const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";

test("preview CLI rejects counts, nonfinal open ranges and reversed ranges", () => {
  for (const audio of [[], ["--audio"]]) {
    for (const [range, diagnostic] of [
      ["10", "one contiguous range"],
      ["1-,10-12", "one contiguous range"],
      ["14-10", "inclusive end"],
    ] as const) {
      const result = Bun.spawnSync([process.execPath, cli, "preview", "not-read.tsx", ...audio, "--frames", range]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr.toString()).toContain(diagnostic);
    }
  }
});

test("preview validates closed ranges, kept-frame seeks and output-relative chapter offsets", async () => {
  for (const [args, diagnostic] of [
    [["--frames", "1-4,4-7"], "must not overlap"],
    [["--frames", "1-4,12-14", "--frame", "7"], "inside a kept source frame range"],
    [["--audio", "--frames", "1-4,4-7"], "must not overlap"],
    [["--audio", "--frames", "5-2,10-12"], "nonempty"],
    [["--audio", "--frames", "1-4,12-14", "--frame", "7"], "inside a kept source frame range"],
  ] as const) {
    const p = Bun.spawnSync([process.execPath, cli, "preview", "not-read.tsx", ...args]);
    expect(p.exitCode).toBe(1);
    expect(p.stderr.toString()).toContain(diagnostic);
  }
  await expect(withPreviewServer({ input: "not-read.tsx", frameRanges: [{startFrame: 2}, {startFrame: 5, endFrame: 10}] }, async () => {}))
    .rejects.toThrow("must not overlap");
  await expect(withPreviewServer({ input: "not-read.tsx", audio: true, frameRanges: [{startFrame: 2}, {startFrame: 5, endFrame: 10}] }, async () => {}))
    .rejects.toThrow("must not overlap");
  await expect(withPreviewServer({ input: "not-read.tsx", audio: true,
    frameRanges: [{startFrame: 2, endFrame: 4}, {startFrame: 10, endFrame: 11}],
    chapters: [{startFrame: 0, title: "Start"}, {startFrame: 3, title: "Too late"}] }, async () => {}))
    .rejects.toThrow("startFrame must begin at 0 and increase within the output frames");
});

test("kept-frame clock maps cuts without expanding omitted frames", () => {
  const t = createPreviewFrameTimeline([{startFrame: 1, endFrame: 3}, {startFrame: 999_999, endFrame: 1_000_002}]);
  expect(t.length).toBe(5);
  expect(Array.from({ length: t.length }, (_, i) => t.toSource(i))).toEqual([1, 2, 999_999, 1_000_000, 1_000_001]);
  expect(t.toIndex(999_999)).toBe(2);
  expect(t.toIndex(1_000_001)).toBe(4);
  expect(t.toIndex(3)).toBeUndefined();
  expect(t.toIndex(NaN)).toBeUndefined();
  expect(() => t.toSource(5)).toThrow("outside the kept frames");
});

test("exporting a preview range clips source segments without filling discarded frames", () => {
  const ranges = [{startFrame: 1, endFrame: 5}, {startFrame: 12, endFrame: 15}];
  expect(formatPreviewExportFrames(ranges, 1, 14)).toBe("1-4,12-14");
  expect(formatPreviewExportFrames(ranges, 4, 13)).toBe("4-4,12-13");
  expect(formatPreviewExportFrames(ranges, 13, 13)).toBe("13-13");
  expect(formatPreviewExportFrames(ranges, 5, 11)).toBe("");
});

test("preview CLI rejects invalid configuration before reading the scene", () => {
  for (const [flag, value] of [["width", "0"], ["height", "Infinity"], ["fps", "29.97"], ["duration", "9007199254740993"]]) {
    const result = Bun.spawnSync([process.execPath, cli, "preview", "not-read.tsx", `--${flag}`, value!]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain(`--${flag} requires a positive integer`);
  }
});

test("preview CLI rejects invalid scale before opening the entry", () => {
  for (const value of ["0", "NaN", "Infinity", "17", "-1"]) {
    const result = Bun.spawnSync([process.execPath, cli, "preview", "not-read.tsx", `--scale=${value}`]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain("greater than 0 and at most 16");
    expect(result.stdout.toString()).toBe("");
  }
});

test("preview chapters require audio mode and a single manifest", () => {
  for (const [args, diagnostic] of [
    [["--chapters", "not-read.json"], "requires audio preview mode"],
    [["--audio", "--chapters", "one.json", "--chapters", "two.json"], "Pass --chapters only once"],
  ] as const) {
    const result = Bun.spawnSync([process.execPath, cli, "preview", "not-read.tsx", ...args]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain(diagnostic);
    expect(result.stdout.toString()).toBe("");
  }
});

test("audio preview rejects invalid or out-of-window chapters before loading the scene", async () => {
  await expect(withPreviewServer({ input: "not-read.tsx", chapters: [] }, async () => {}))
    .rejects.toThrow("Chapters require audio preview mode");
  for (const chapters of [
    [{ startFrame: 1, title: "Not starting at zero" }],
    [{ startFrame: 0, title: "Start" }, { startFrame: 5, title: "Out of range" }],
  ]) {
    await expect(withPreviewServer({ input: "not-read.tsx", audio: true, startFrame: 7, endFrame: 12, chapters },
      async () => { throw new Error("Invalid chapters were accepted"); }))
      .rejects.toThrow("startFrame must begin at 0 and increase within the output frames");
  }
});

test("preview-only loop is rejected for an export", () => {
  const result = Bun.spawnSync([process.execPath, cli, "render", "not-read.tsx", "--out", "unused.mp4", "--loop"]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr.toString()).toContain("--loop is only supported by rendrix preview");
});

test("preview CLI rejects malformed initial positions and ambiguous composition IDs", () => {
  for (const [args, diagnostic] of [
    [["--frame=-1"], "nonnegative safe integer"],
    [["--frame", "2.5"], "nonnegative safe integer"],
    [["--frame", "9007199254740992"], "nonnegative safe integer"],
    [["--audio", "--frame", "4", "--frames", "5-8"], "inside the source frame range"],
    [["--frame", "9", "--frames", "5-8"], "inside the source frame range"],
    [["Intro", "--composition", "Detail"], "Specify the composition ID only once"],
  ] as const) {
    const result = Bun.spawnSync([process.execPath, cli, "preview", "not-read.tsx", ...args]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain(diagnostic);
    expect(result.stdout.toString()).toBe("");
  }
});

test("silent preview rejects malformed bounds before opening the entry", async () => {
  for (const range of [{ startFrame: -1 }, { startFrame: 0.5 }, { startFrame: 4, endFrame: 4 }, { endFrame: -1 }]) {
    await expect(withPreviewServer({ input: "not-read.tsx", ...range }, async () => {}))
      .rejects.toThrow("Preview range must be nonempty");
  }
});

async function assertSilentClip(url: URL, first: number, end: number) {
  expect(await (await fetch(new URL("metadata", url))).json()).toEqual({
    fps: 10, durationInFrames: 20, startFrame: first, endFrame: end,
  });
  for (const frame of [first - 1, end]) {
    expect((await fetch(new URL(`frame/${frame}`, url))).status).toBe(400);
  }
  const expected = await mkdtemp(join(tmpdir(), "rendrix-preview-expected-still-"));
  try {
    for (const frame of new Set([first, end - 1])) {
      const out = join(expected, frame + ".png");
      await renderStill({ input, frame, renderer: "cpu", out });
      const response = await fetch(new URL(`frame/${frame}`, url));
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe("image/png");
      expect(Buffer.from(await response.arrayBuffer()).equals(await readFile(out))).toBe(true);
    }
  } finally {
    await rm(expected, { recursive: true, force: true });
  }
}

test.skipIf(!process.env.RENDRIX_ENGINE)("silent preview applies bounds on the authored composition clock", async () => {
  for (const range of [{ startFrame: 9, endFrame: 16 }, { startFrame: 15 }]) {
    await withPreviewServer({ input, renderer: "cpu", ...range }, ({ url }) =>
      assertSilentClip(url, range.startFrame, range.endFrame ?? 20));
  }
  await expect(withPreviewServer({ input, renderer: "cpu", initialFrame: 20 },
    async () => { throw new Error("Initial position accepted"); }))
    .rejects.toThrow("Initial preview frame must be inside the source frame range");
  for (const range of [{ startFrame: 20 }, { endFrame: 21 }]) {
    await expect(withPreviewServer({ input, renderer: "cpu", ...range }, async () => { throw new Error("Range accepted"); }))
      .rejects.toThrow("Preview range must be nonempty");
  }
}, 20000);

async function output(args: string[]) {
  const p = Bun.spawn(args, { stdout: "pipe", stderr: "inherit" });
  const buffer = await new Response(p.stdout).arrayBuffer();
  expect(await p.exited).toBe(0);
  return buffer;
}

async function firstLine(source: ReadableStream<Uint8Array>) {
  const reader = source.getReader();
  const decoder = new TextDecoder();
  let received = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) throw new Error("Preview CLI exited before printing its URL");
      received += decoder.decode(value, { stream: true });
      if (received.includes("\n")) return received.split("\n")[0]!.trim();
    }
  } finally {
    reader.releaseLock();
  }
}

test("preview batch manifests reject ambiguous selection and incompatible flags before reading the entry", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-preview-cuts-"));
  try {
    const manifest = join(dir, "cuts.json");
    const cases = [
      { selection: [], expected: "requires an explicit composition ID" },
      { selection: ["Missing"], expected: "No cut list for preview composition: Missing" },
      { selection: ["Alpha", "--frames", "1-4"], expected: "Choose either --frames or --cuts" },
      { selection: ["Alpha", "--cuts", manifest], expected: "Pass --cuts only once" },
    ];
    await Bun.write(manifest, JSON.stringify([
      { id: "Alpha", ranges: [{ startFrame: 1, endFrame: 5 }, { startFrame: 12, endFrame: 15 }] },
    ]));
    for (const { selection, expected } of cases) {
      const p = Bun.spawnSync([process.execPath, cli, "preview", "not-read.tsx", ...selection, "--cuts", manifest]);
      expect(p.exitCode).toBe(1);
      expect(p.stderr.toString()).toContain(expected);
      expect(p.stdout.toString()).toBe("");
    }
    const propsManifest = join(dir, "props.json");
    await Bun.write(propsManifest, JSON.stringify([
      { id: "Alpha", props: { color: "lime" } },
      { id: "Alpha", props: { color: "red" } },
    ]));
    for (const [args, expected] of [
      [[], "requires an explicit composition ID"],
      [["Alpha"], "Duplicate batch prop set: Alpha"],
      [["Alpha", "--props-manifest", propsManifest], "Pass --props-manifest only once"],
    ] as const) {
      const p = Bun.spawnSync([process.execPath, cli, "preview", "not-read.tsx",
        ...args, "--props-manifest", propsManifest]);
      expect(p.exitCode).toBe(1);
      expect(p.stderr.toString()).toContain(expected);
      expect(p.stdout.toString()).toBe("");
    }

  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test.skipIf(!process.env.RENDRIX_ENGINE || process.platform === "win32")(
  "preview CLI uses the same props and exclusive cuts as the batch plan",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-preview-shared-cuts-"));
    try {
      const entry = join(dir, "entry.tsx");
      const manifest = join(dir, "cuts.json");
      const propsManifest = join(dir, "props.json");
      const ranges = [{ startFrame: 1, endFrame: 5 }, { startFrame: 12, endFrame: 15 }];
      await Bun.write(entry, `
        import { AbsoluteFill, Composition, registerRoot } from "remotion";
        function Scene({ palette }) {
          return <AbsoluteFill style={{ background: palette.background }} />;
        }
        function metadata({ props }) {
          return { fps: props.fps, durationInFrames: props.duration };
        }
        const defaults = { fps: 10, duration: 20, palette: { background: "black" } };
        registerRoot(() => <>
          <Composition id="Alpha" component={Scene} width={32} height={32} fps={10} durationInFrames={20}
            defaultProps={defaults} calculateMetadata={metadata} />
          <Composition id="Beta" component={Scene} width={32} height={32} fps={10} durationInFrames={20}
            defaultProps={defaults} calculateMetadata={metadata} />
        </>);
      `);
      await Bun.write(manifest, JSON.stringify([
        { id: "Alpha", ranges: [...ranges].reverse() },
        { id: "Beta", ranges: [{startFrame: 17}, {startFrame: 1, endFrame: 3}] },
      ]));
      const shared = { fps: 12, duration: 21, palette: { background: "red", extra: true } };
      const overrides = { duration: 19, palette: { background: "lime" } };
      await Bun.write(propsManifest, JSON.stringify([{id: "Alpha", props: overrides}]));
      const common = ["--remotion-entry", "--renderer", "cpu", "--cuts", manifest,
        "--props", JSON.stringify(shared), "--props-manifest", propsManifest];
      const planned = Bun.spawnSync([process.execPath, cli, "render-batch", entry,
        "--dry-run", "--out-dir", join(dir, "export"), "--composition", "Alpha", ...common]);
      if (planned.exitCode !== 0) throw new Error(planned.stderr.toString());
      const selected = JSON.parse(planned.stdout.toString()).plan[0];
      expect(selected.frames).toBe(7);
      expect(selected.fps).toBe(12);
      expect(selected.sourceRanges).toEqual(ranges.map(({startFrame, endFrame}) => ({startFrame, endFrameExclusive: endFrame})));
      for (const id of ["Alpha", "Beta"]) {
        const running = Bun.spawn([process.execPath, cli, "preview", entry, id, ...common], {
          stdout: "pipe", stderr: "inherit", signal: AbortSignal.timeout(15_000),
        });
        try {
          const url = new URL(await firstLine(running.stdout));
          const meta = await (await fetch(new URL("metadata", url))).json();
          if (id === "Alpha") {
            expect(meta).toMatchObject({ fps: selected.fps, durationInFrames: 19, sourceRanges: ranges });
            const reference = join(dir, "reference.png");
            await renderStill({ input: entry, composition: id, remotionEntry: true, renderer: "cpu",
              frame: 1, out: reference, inputProps: {...shared, ...overrides} });
            for (const [frame, status] of [[1, 200], [5, 400], [12, 200], [15, 400]]) {
              const response = await fetch(new URL("frame/" + frame, url));
              expect(response.status).toBe(status!);
              const body = await response.arrayBuffer();
              if (frame === 1) expect(Buffer.from(body).equals(await readFile(reference))).toBe(true);
            }
          } else {
            expect(meta).toMatchObject({fps: 12, durationInFrames: 21, startFrame: 1, endFrame: 21,
              sourceRanges: [{startFrame: 1, endFrame: 3}, {startFrame: 17, endFrame: 21}]});
          }
        } finally {
          running.kill();
          await running.exited;
        }
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30000);

test.skipIf(!process.env.RENDRIX_ENGINE || process.platform === "win32")(
  "open final cuts use the actual video end in audio snapshots and reject outside initial frames",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-preview-open-tail-"));
    try {
      const captions = join(dir, "source.srt");
      await Bun.write(captions, "1\n00:00:01,900 --> 00:00:02,200\n最後\n");
      const opts = [process.execPath, cli, "preview", input, "--renderer", "cpu", "--audio",
        "--frames", "1-2,17-", "--captions", captions];
      const running = Bun.spawn([...opts, "--frame", "19"], {
        stdout: "pipe", stderr: "inherit", signal: AbortSignal.timeout(20_000),
      });
      try {
        const url = new URL(await firstLine(running.stdout));
        const body = await (await fetch(new URL("captions.vtt", url))).text();
        expect(body).toContain("00:00:00.400 --> 00:00:00.500");
        expect(body).toContain("最後");
        for (const [frame, status] of [[19, 200], [20, 400], [3, 400]]) {
          const response = await fetch(new URL("source-frame/" + frame + ".png", url));
          expect(response.status).toBe(status!);
          await response.arrayBuffer();
        }
      } finally {
        running.kill();
        await running.exited;
      }
      const target = join(dir, "reject.mp4");
      const p = Bun.spawnSync([...opts, "--frame", "20", "--save-mp4", target]);
      expect(p.exitCode).toBe(1);
      expect(p.stderr.toString()).toContain("Initial preview frame must be inside a kept source frame range");
      expect(await Bun.file(target).exists()).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30000);

test("preview chapter manifests reject conflicts before accessing the input", () => {
  for (const [args, diagnostic] of [
    [["Alpha"], "requires audio preview mode"],
    [["--audio"], "requires an explicit composition ID"],
    [["Alpha", "--audio", "--chapters", "other.json"], "Choose only one"],
    [["Alpha", "--audio", "--source-chapters", "other.json"], "Choose only one"],
    [["Alpha", "--audio", "--chapter-manifest", "other.json"], "Pass --chapter-manifest only once"],
  ] as const) {
    const p = Bun.spawnSync([process.execPath, cli, "preview", "not-read.tsx",
      ...args, "--chapter-manifest", "chapters.json"]);
    expect(p.exitCode).toBe(1);
    expect(p.stderr.toString()).toContain(diagnostic);
    expect(p.stdout.toString()).toBe("");
  }
});

test.skipIf(!process.env.RENDRIX_ENGINE || process.platform === "win32")(
  "preview and batch use identical chapter markers on the packed output clock",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-preview-shared-chapters-"));
    try {
      const entry = join(dir, "entry.tsx");
      const manifest = join(dir, "chapters.json");
      const preview = join(dir, "review.mp4");
      await Bun.write(entry, `
        import { AbsoluteFill, Composition, registerRoot } from "remotion";
        function Scene() { return <AbsoluteFill style={{ background: "red" }} />; }
        registerRoot(() => <Composition id="Alpha" component={Scene} width={32} height={32}
          fps={10} durationInFrames={20} />);
      `);
      await Bun.write(manifest, JSON.stringify([{id: "Alpha", chapters: [
        {startFrame: 0, title: "問題"}, {startFrame: 6, title: "解答"}, {startFrame: 13, title: "解説"},
      ]}]));
      const common = ["--remotion-entry", "--renderer", "cpu", "--chapter-manifest", manifest, "--frames", "1-4,12-14"];
      const p = Bun.spawnSync([process.execPath, cli, "render-batch", entry, "--dry-run",
        "--out-dir", join(dir, "export"), "--composition", "Alpha", ...common]);
      if (p.exitCode !== 0) throw new Error(p.stderr.toString());
      const planned = JSON.parse(p.stdout.toString()).plan[0].chapters;
      expect(planned).toEqual([
        {startFrame: 0, title: "問題"}, {startFrame: 4, title: "解答"}, {startFrame: 5, title: "解説"},
      ]);
      const running = Bun.spawn([process.execPath, cli, "preview", entry, "Alpha", "--audio",
        "--save-mp4", preview, ...common], {stdout: "pipe", stderr: "inherit", signal: AbortSignal.timeout(20_000)});
      try {
        const url = new URL(await firstLine(running.stdout));
        expect((await fetch(new URL("preview.mp4", url), {method: "HEAD"})).status).toBe(200);
        const raw = await output([ffprobe, "-v", "error", "-show_chapters", "-of", "json", preview]);
        const actual = JSON.parse(new TextDecoder().decode(raw)).chapters;
        expect(actual.map((c: { start_time: string; tags: { title: string } }) => ({
          startFrame: Math.round(Number(c.start_time) * 10), title: c.tags.title,
        }))).toEqual(planned);
      } finally {
        running.kill();
        await running.exited;
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30000);

test.skipIf(!process.env.RENDRIX_ENGINE || process.platform === "win32")(
  "preview CLI scales native PNG and audio MP4 without changing layout or source clock",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-preview-config-"));
    try {
      const entry = join(dir, "entry.tsx");
      const tone = join(dir, "tone.wav");
      await Bun.write(entry, `
        import { AbsoluteFill, Composition, registerRoot, useCurrentFrame, useVideoConfig } from "remotion";
        function Scene({ computed }) {
          const { width, height, fps, durationInFrames } = useVideoConfig();
          const frame = useCurrentFrame();
          const valid = computed && width === 48 && height === 64 && fps === 20 && durationInFrames === 7;
          return <AbsoluteFill style={{ background: valid ? (frame === 2 ? "lime" : "blue") : "red" }} />;
        }
        registerRoot(() => <>
          <Composition id="Other" component={Scene} width={32} height={32} fps={10}
            durationInFrames={2} defaultProps={{ computed: false }} />
          <Composition id="Dynamic" component={Scene}
            width={64} height={48} fps={10} durationInFrames={2} defaultProps={{ computed: false }}
            calculateMetadata={async () => ({ width: 80, durationInFrames: 3, props: { computed: true },
              defaultCodec: "h265", defaultPixelFormat: "yuv420p10le", defaultVideoImageFormat: "jpeg",
              defaultSampleRate: 44100 })} />
        </>);
      `);
      await output([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1",
        "-ac", "2", "-c:a", "pcm_s16le", tone]);
      const options = { input: entry, renderer: "cpu", remotionEntry: true, composition: "Dynamic" } as const;
      const configOverrides = { width: 48, height: 64, fps: 20, durationInFrames: 7 };
      const expectedPng = join(dir, "expected.png");
      await renderStill({ ...options, configOverrides, scale: 0.5, frame: 2, out: expectedPng });
      expect(await selectComposition({ ...options, id: "Dynamic" })).toMatchObject({
        width: 80, height: 48, fps: 10, durationInFrames: 3,
        defaultCodec: "h265", defaultPixelFormat: "yuv420p10le", defaultVideoImageFormat: "jpeg", defaultSampleRate: 44100,
      });
      const chapterPath = join(dir, "chapters.json");
      const captionsPath = join(dir, "読み上げ.vtt");
      const title = '答え <近代> & 解説';
      await Bun.write(chapterPath, JSON.stringify([{ startFrame: 0, title: "問題" }, { startFrame: 3, title }]));
      await Bun.write(captionsPath, "WEBVTT\n\n00:00.080 --> 00:00.300\n日本語 <確認>\n\n00:00.330 --> 00:00.400\n最後\n");
      for (const audio of [false, true]) {
        const processHandle = Bun.spawn([process.execPath, cli, "preview", entry, "Dynamic", "--renderer", "cpu", "--remotion-entry",
          "--width", "48", "--height", "64", "--fps", "20", "--duration", "7", "--frames", "2-", "--frame", "4", "--scale", "0.5", "--loop",
          ...(audio ? ["--audio-wav", tone, "--chapters", chapterPath, "--captions", captionsPath] : [])], {
          stdout: "pipe", stderr: "inherit", signal: AbortSignal.timeout(20_000),
        });
        try {
          const url = new URL(await firstLine(processHandle.stdout));
          if (!audio) {
            expect(await (await fetch(new URL("metadata", url))).json()).toEqual({
              fps: 20, durationInFrames: 7, startFrame: 2, endFrame: 7, initialFrame: 4, initialLoop: true,
            });
            const response = await fetch(new URL("frame/2", url));
            expect(response.status).toBe(200);
            const png = Buffer.from(await response.arrayBuffer());
            expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([24, 32]);
            expect(png.equals(await readFile(expectedPng))).toBe(true);
            expect((await fetch(new URL("frame/6", url))).status).toBe(200);
            expect((await fetch(new URL("frame/7", url))).status).toBe(400);
            expect((await fetch(new URL("captions.vtt", url))).status).toBe(404);
            expect((await fetch(new URL("caption-cues.json", url))).status).toBe(404);
          } else {
            const page = await (await fetch(url)).text();
            expect(page).toContain("const fps = 20, first = 2, last = 6;");
            expect(page).toContain("const initial = 4;");
            expect(page).toContain('<input id="loop-range" type="checkbox" checked>');
            expect(page).toContain('<option value="2">問題</option><option value="5">答え &lt;近代&gt; &amp; 解説</option>');
            expect(page).toContain('<video controls playsinline preload="metadata" loop src="./preview.mp4"');
            expect(page).toContain('<track kind="captions" label="Captions" src="./captions.vtt" default>');
            const captionsUrl = new URL("captions.vtt", url);
            const vtt = await fetch(captionsUrl);
            expect(vtt.headers.get("Content-Type")).toBe("text/vtt; charset=utf-8");
            expect(await vtt.text()).toBe("WEBVTT\n\n00:00:00.000 --> 00:00:00.200\n日本語 &lt;確認&gt;\n\n00:00:00.230 --> 00:00:00.250\n最後\n\n");
            expect((await fetch(captionsUrl, { method: "HEAD" })).status).toBe(200);
            expect((await fetch(captionsUrl, { method: "POST" })).status).toBe(404);
            expect((await fetch(new URL("/captions.vtt", url))).status).toBe(404);
            const response = await fetch(new URL("preview.mp4", url));
            expect(response.status).toBe(200);
            const mp4 = join(dir, "preview.mp4");
            await Bun.write(mp4, response);
            const { streams, chapters } = JSON.parse(new TextDecoder().decode(await output([ffprobe, "-v", "error",
              "-show_entries", "stream=codec_name,pix_fmt,sample_rate,width,height,r_frame_rate,nb_frames,duration:chapter=start_time,end_time:chapter_tags=title",
              "-of", "json", mp4])));
            expect(chapters).toEqual([
              { start_time: "0.000000", end_time: "0.150000", tags: { title: "問題" } },
              { start_time: "0.150000", end_time: "0.250000", tags: { title } },
            ]);
            expect(streams[0]).toMatchObject({
              codec_name: "h264", pix_fmt: "yuv420p", width: 24, height: 32, r_frame_rate: "20/1", nb_frames: "5", duration: "0.250000",
            });
            expect(streams[1]).toMatchObject({ codec_name: "aac", sample_rate: "44100", duration: "0.250000" });
            const rgb = new Uint8Array(await output([ffmpeg, "-v", "error", "-i", mp4, "-map", "0:v:0",
              "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"]));
            expect(rgb.length).toBe(24 * 32 * 3);
            expect(rgb[0]!).toBeLessThan(20);
            expect(rgb[1]!).toBeGreaterThan(235);
            expect(rgb[2]!).toBeLessThan(20);
          }
        } finally {
          processHandle.kill("SIGTERM");
          expect(await processHandle.exited).toBe(0);
        }
      }
      // Neither preview changes the authored metadata of the next render.
      expect(await selectComposition({ ...options, id: "Dynamic" })).toMatchObject({
        width: 80, height: 48, fps: 10, durationInFrames: 3,
        defaultCodec: "h265", defaultPixelFormat: "yuv420p10le", defaultVideoImageFormat: "jpeg", defaultSampleRate: 44100,
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 45_000,
);

test.skipIf(!process.env.RENDRIX_ENGINE || process.platform === "win32")(
  "silent preview CLI serves only the requested native PNG frames", async () => {
    for (const [range, first, end] of [["9-15", 9, 16], ["15-", 15, 20]] as const) {
      const processHandle = Bun.spawn([process.execPath, cli, "preview", input, "--renderer", "cpu", "--frames", range], {
        stdout: "pipe", stderr: "inherit", signal: AbortSignal.timeout(15_000),
      });
      try {
        const url = new URL(await firstLine(processHandle.stdout));
        expect(await (await fetch(url)).text()).toContain("./client.js");
        await assertSilentClip(url, first, end);
      } finally {
        processHandle.kill("SIGTERM");
        expect(await processHandle.exited).toBe(0);
      }
    }
  }, 35000,
);

test.skipIf(!process.env.RENDRIX_ENGINE || process.platform === "win32")(
  "silent cuts serve the original PNG at each kept source frame and reject gaps without FFmpeg", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-silent-cuts-"));
    const processHandle = Bun.spawn([process.execPath, cli, "preview", input, "--renderer", "cpu",
      "--frames", "12-14,1-4", "--frame", "13", "--loop"], {
      stdout: "pipe", stderr: "inherit", signal: AbortSignal.timeout(20_000),
      env: { ...process.env, RENDRIX_FFMPEG: join(dir, "missing"), RENDRIX_FFPROBE: join(dir, "also-missing") },
    });
    try {
      const url = new URL(await firstLine(processHandle.stdout));
      expect(await (await fetch(new URL("metadata", url))).json()).toEqual({
        fps: 10, durationInFrames: 20, startFrame: 1, endFrame: 15,
        initialFrame: 13, initialLoop: true,
        sourceRanges: [{startFrame: 1, endFrame: 5}, {startFrame: 12, endFrame: 15}],
      });
      for (const frame of [1, 4, 12, 13, 14]) {
        const path = join(dir, `frame-${frame}.png`);
        await renderStill({ input, renderer: "cpu", frame, out: path });
        const response = await fetch(new URL(`frame/${frame}`, url));
        expect(response.status).toBe(200);
        expect(Buffer.from(await response.arrayBuffer()).equals(await readFile(path))).toBe(true);
      }
      for (const frame of [0, 5, 11, 15, 20]) expect((await fetch(new URL(`frame/${frame}`, url))).status).toBe(400);
      expect((await fetch(new URL("preview.mp4", url))).status).toBe(404);
    } finally {
      processHandle.kill("SIGTERM");
      expect(await processHandle.exited).toBe(0);
      await rm(dir, { recursive: true, force: true });
    }
    await expect(withPreviewServer({ input, renderer: "cpu",
      frameRanges: [{startFrame: 1, endFrame: 5}, {startFrame: 19, endFrame: 21}],
    }, async () => { throw new Error("Invalid range accepted"); })).rejects.toThrow("inside the composition durationInFrames");
  }, 30_000,
);

test.skipIf(!process.env.RENDRIX_ENGINE || process.platform === "win32")(
  "scaled audio preview retains the requested authored frames and matching sound",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-preview-range-"));
    try {
      const tone = join(dir, "tones.wav");
      await output([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1",
        "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000:duration=1",
        "-filter_complex", "[0:a][1:a]concat=n=2:v=0:a=1", "-ac", "2", "-c:a", "pcm_s16le", tone]);
      for (const [range, channel] of [["10-14", 1], ["15-", 2]] as const) {
        const processHandle = Bun.spawn([process.execPath, cli, "preview", input, "--renderer", "cpu",
          "--audio-wav", tone, "--frames", range, "--scale", "0.5"], {
          stdout: "pipe", stderr: "inherit", signal: AbortSignal.timeout(20_000),
        });
        try {
          const url = new URL(await firstLine(processHandle.stdout));
          const page = await (await fetch(url)).text();
          const first = range === "10-14" ? 10 : 15;
          expect(page).toContain(`<input type="number" min="${first}" max="${first + 4}" step="1"`);
          expect(page).toContain(`const fps = 10, first = ${first}, last = ${first + 4};`);
          expect(page).toContain("Playback speed");
          expect(page).toContain('<input id="loop-range" type="checkbox">');
          expect(page).not.toContain('preload="metadata" loop');
          const mp4 = join(dir, range + ".mp4");
          const response = await fetch(new URL("preview.mp4", url));
          expect(response.status).toBe(200);
          await Bun.write(mp4, response);
          const probe = JSON.parse(new TextDecoder().decode(await output([ffprobe, "-v", "error", "-show_entries",
            "stream=codec_name,start_time,nb_frames,duration", "-of", "json", mp4])));
          expect(probe.streams[0]).toMatchObject({ codec_name: "h264", start_time: "0.000000", nb_frames: "5", duration: "0.500000" });
          expect(probe.streams[1]).toMatchObject({ codec_name: "aac", start_time: "0.000000", duration: "0.500000" });
          const rgb = new Uint8Array(await output([ffmpeg, "-v", "error", "-i", mp4, "-map", "0:v:0",
            "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"]));
          const stride = 16 * 16 * 3;
          expect(rgb.length).toBe(stride * 5);
          for (let i = 0; i < 5; i++) {
            expect(rgb[i * stride + channel]!).toBeGreaterThan(235);
            expect(rgb[i * stride]!).toBeLessThan(20);
            expect(rgb[i * stride + (channel === 1 ? 2 : 1)]!).toBeLessThan(20);
          }
          const samples = new Float32Array(await output([ffmpeg, "-v", "error", "-i", mp4, "-map",
            "0:a:0", "-ac", "1", "-f", "f32le", "pipe:1"]));
          const energyAt = (frequency: number) => {
            let real = 0, imaginary = 0;
            for (let i = 2400; i < 19200; i++) {
              const angle = 2 * Math.PI * frequency * i / 48000;
              real += samples[i]! * Math.cos(angle);
              imaginary += samples[i]! * Math.sin(angle);
            }
            return Math.hypot(real, imaginary);
          };
          expect(energyAt(880)).toBeGreaterThan(10);
          expect(energyAt(880)).toBeGreaterThan(energyAt(440) * 20);
        } finally {
          processHandle.kill("SIGTERM");
          expect(await processHandle.exited).toBe(0);
        }
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 45000,
);

test.skipIf(!process.env.RENDRIX_ENGINE || process.platform === "win32")(
  "audio preview CLI splices video and sound, preserving source labels, clipped subtitles and output chapters",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-preview-multiple-"));
    try {
      const tone = join(dir, "sound.wav");
      await output([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1",
        "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000:duration=1",
        "-filter_complex", "[0:a][1:a]concat=n=2:v=0:a=1", "-ac", "2", "-c:a", "pcm_s16le", tone]);
      const captions = join(dir, "original.vtt"), chapters = join(dir, "clip.json");
      await Bun.write(captions, "WEBVTT\n\n00:00.200 --> 00:01.600\n両方の区間へ <字幕>\n\n00:00.800 --> 00:01.400\n除外\n");
      await Bun.write(chapters, JSON.stringify([{startFrame: 0, title: "赤"}, {startFrame: 4, title: "青"}]));
      const p = Bun.spawn([process.execPath, cli, "preview", input, "--renderer", "cpu", "--audio-wav", tone,
        "--frames", "15-19,0-3", "--frame", "15", "--captions", captions, "--chapters", chapters], {
        stdout: "pipe", stderr: "inherit", signal: AbortSignal.timeout(20_000),
      });
      try {
        const url = new URL(await firstLine(p.stdout));
        const html = await (await fetch(url)).text();
        expect(html).toContain("const ranges = [[0,4,0],[15,20,4]];");
        expect(html).toContain("const initial = 15;");
        expect(html).toContain("range 0–3, 15–19");
        expect(html).toContain('<option value="0">赤</option><option value="15">青</option>');
        expect(await (await fetch(new URL("captions.vtt", url))).text()).toBe(
          "WEBVTT\n\n00:00:00.200 --> 00:00:00.400\n両方の区間へ &lt;字幕&gt;\n\n00:00:00.400 --> 00:00:00.500\n両方の区間へ &lt;字幕&gt;\n\n");
        const indexUrl = new URL("caption-cues.json", url);
        const index = await fetch(indexUrl);
        expect(index.headers.get("Content-Type")).toContain("application/json");
        expect(await index.json()).toEqual([
          { startMs: 200, endMs: 400, text: "両方の区間へ <字幕>" },
          { startMs: 400, endMs: 500, text: "両方の区間へ <字幕>" },
        ]);
        expect((await fetch(indexUrl, { method: "POST" })).status).toBe(404);
        expect((await fetch(new URL("/caption-cues.json", url))).status).toBe(404);
        const mp4 = join(dir,"preview.mp4");
        await Bun.write(mp4, await fetch(new URL("preview.mp4", url)));
        const {streams, chapters: actual} = JSON.parse(new TextDecoder().decode(await output([ffprobe, "-v", "error",
          "-show_entries", "stream=codec_name,nb_frames,duration:chapter=start_time:chapter_tags=title", "-of", "json", mp4])));
        expect(streams[0]).toMatchObject({codec_name: "h264", nb_frames: "9", duration: "0.900000"});
        expect(streams[1]).toMatchObject({codec_name: "aac", duration: "0.900000"});
        expect(actual).toEqual([{start_time:"0.000000", tags:{title:"赤"}}, {start_time:"0.400000",tags:{title:"青"}}]);
        const rgb = new Uint8Array(await output([ffmpeg, "-v", "error", "-i", mp4, "-map", "0:v:0",
          "-threads", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"]));
        expect(rgb.length).toBe(9 * 32 * 32 * 3);
        for (let i = 0; i < 9; i++) {
          const pixel = rgb.subarray(i * 32 * 32 * 3, i * 32 * 32 * 3 + 3);
          const channel = i < 4 ? 0 : 2;
          expect(pixel[channel]!).toBeGreaterThan(235);
          for (let j = 0; j < 3; j++) if (j !== channel) expect(pixel[j]!).toBeLessThan(20);
        }
        const samples = new Float32Array(await output([ffmpeg, "-v", "error", "-i", mp4, "-map", "0:a:0",
          "-ac", "1", "-f", "f32le", "pipe:1"]));
        function power(hz: number, from: number, to: number) {
          let re = 0, im = 0;
          for (let i = from; i < to; i++) {
            re += samples[i]! * Math.cos(i * hz * Math.PI / 24000);
            im += samples[i]! * Math.sin(i * hz * Math.PI / 24000);
          }
          return Math.hypot(re, im);
        }
        expect(power(440, 2400, 15000)).toBeGreaterThan(power(880, 2400, 15000) * 20);
        expect(power(880, 24000, 38000)).toBeGreaterThan(power(440, 24000, 38000) * 20);
      } finally {
        p.kill("SIGTERM");
        expect(await p.exited).toBe(0);
      }
    } finally {
      await rm(dir, {recursive: true, force: true});
    }
  }, 35000,
);

test.skipIf(!process.env.RENDRIX_ENGINE)(
  "audio preview renders a lossless, scaled native PNG for an absolute kept source frame",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-preview-frame-png-"));
    const input = "tests/preview-range-fixture.tsx";
    const common = { input, renderer: "cpu" as const, scale: 0.5 };
    try {
      const expected = join(dir, "expected.png");
      await renderStill({ ...common, frame: 11, out: expected, transparent: false });
      await withPreviewServer({
        ...common, audio: true, frameRanges: [{ startFrame: 1, endFrame: 3 }, { startFrame: 11, endFrame: 13 }],
      }, async ({ url }) => {
        const page = await (await fetch(url)).text();
        expect(page).toContain('id="save-source-frame"');
        const path = (frame: string) => new URL("source-frame/" + frame + ".png", url);
        expect((await fetch(path("11"), { method: "HEAD" })).status).toBe(404);
        expect((await fetch(path("-1"))).status).toBe(404);
        for (const n of ["0", "3", "10", "13", "9007199254740993"]) expect((await fetch(path(n))).status).toBe(400);
        const pending = await Promise.all([fetch(path("11")), fetch(path("11"))]);
        // Either can win. If the second request arrives after the first finishes, both may succeed.
        const images = pending.filter(r => r.status === 200);
        expect(images.length).toBeGreaterThan(0);
        for (const r of pending) {
          if (r.status !== 200) { expect(r.status).toBe(409); continue; }
          expect(r.headers.get("content-type")).toBe("image/png");
          expect(r.headers.get("content-disposition")).toBe('attachment; filename="rendrix-source-frame-11.png"');
          const actual = Buffer.from(await r.arrayBuffer());
          expect(actual.readUInt32BE(16)).toBe(16);
          expect(actual.readUInt32BE(20)).toBe(16);
          expect(actual.equals(await readFile(expected))).toBe(true);
        }
        const another = Buffer.from(await (await fetch(path("1"))).arrayBuffer());
        expect(another.equals(await readFile(expected))).toBe(false);
        expect((await fetch(new URL("preview.mp4", url), {headers:{Range:"bytes=0-15"}})).status).toBe(206);
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000,
);

test("preview narration accepts only a single, explicit audio manifest source", () => {
  for (const [args, diagnostic] of [
    [["Alpha"], "requires audio preview mode"],
    [["--audio"], "requires an explicit composition ID"],
    [["Alpha", "--audio-wav", "other.wav"], "Choose only one"],
    [["Alpha", "--audio-tracks", "other.json"], "Choose only one"],
    [["Alpha", "--audio", "--narration-manifest", "other.json"], "Pass --narration-manifest only once"],
  ] as const) {
    const p = Bun.spawnSync([process.execPath, cli, "preview", "not-read.tsx",
      ...args, "--narration-manifest", "narration.json"]);
    expect(p.exitCode).toBe(1);
    expect(p.stderr.toString()).toContain(diagnostic);
    expect(p.stdout.toString()).toBe("");
  }
});

test.skipIf(!process.env.RENDRIX_ENGINE || process.platform === "win32")(
  "preview and batch produce identical audible audio from a relative WAV on the cut source clock",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-preview-shared-narration-"));
    try {
      const entry = join(dir, "entry.tsx"), manifest = join(dir, "voices.json");
      const preview = join(dir, "review.mp4"), outDir = join(dir, "export");
      await Bun.write(entry, `
        import { AbsoluteFill, Composition, registerRoot } from "remotion";
        function Scene() { return <AbsoluteFill style={{ background: "red" }} />; }
        registerRoot(() => <Composition id="Alpha" component={Scene} width={32} height={32}
          fps={10} durationInFrames={20} />);
      `);
      await output([ffmpeg, "-v", "error", "-f", "lavfi", "-i",
        "sine=frequency=650:sample_rate=48000:duration=0.6", "-ac", "2", join(dir, "朗読.wav")]);
      await Bun.write(manifest, JSON.stringify([{id: "Alpha", wav: "朗読.wav", startFrame: 9}]));
      const common = ["--remotion-entry", "--renderer", "cpu", "--narration-manifest", manifest];
      const rejected = Bun.spawnSync([process.execPath, cli, "preview", entry, "Alpha", "--audio",
        "--frames", "0-3", "--save-mp4", preview, ...common]);
      expect(rejected.stderr.toString()).toContain("does not overlap any retained source frames");
      expect(await Bun.file(preview).exists()).toBe(false);
      const ranges = ["--frames", "0-4,12-17"];
      const batch = Bun.spawnSync([process.execPath, cli, "render-batch", entry, "--out-dir", outDir,
        "--composition", "Alpha", ...ranges, ...common]);
      if (batch.exitCode !== 0) throw new Error(batch.stderr.toString());
      const running = Bun.spawn([process.execPath, cli, "preview", entry, "Alpha", "--audio",
        "--save-mp4", preview, ...ranges, ...common], {stdout: "pipe", stderr: "inherit", signal: AbortSignal.timeout(20_000)});
      try {
        await firstLine(running.stdout);
        const pcm = (file: string) => output([ffmpeg, "-v", "error", "-i", file, "-map", "0:a:0", "-f", "s16le", "-"]);
        const actual = Buffer.from(await pcm(preview));
        expect(actual.equals(Buffer.from(await pcm(join(outDir, "Alpha.mp4"))))).toBe(true);
        const peak = (start: number, stop: number) => {
          let max = 0;
          for (let i = Math.round(start * 96_000); i < Math.round(stop * 96_000); i++) max = Math.max(max, Math.abs(actual.readInt16LE(i * 2)));
          return max;
        };
        expect(peak(0.1, 0.4)).toBeLessThan(20);
        expect(peak(0.56, 0.72)).toBeGreaterThan(500);
        expect(peak(0.91, 1)).toBeLessThan(20);
      } finally {
        running.kill();
        await running.exited;
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

test("preview caption manifest rejects incompatible or invalid flags", () => {
  for (const [args, diagnostic] of [
    [["--caption-manifest", "tracks.json"], "requires audio preview mode"],
    [["--audio", "--caption-track", "0"], "requires --caption-manifest"],
    [["--audio", "--caption-manifest", "tracks.json", "--caption-track=-1"], "zero-based"],
    [["--audio", "--caption-manifest", "tracks.json", "--caption-track", "0", "--caption-track", "1"], "only once"],
    [["--audio", "--caption-manifest", "tracks.json", "--captions", "captions.srt"], "Choose either"],
  ] as const) {
    const p = Bun.spawnSync([process.execPath, cli, "preview", "not-read.tsx", ...args]);
    expect(p.exitCode).toBe(1);
    expect(p.stderr.toString()).toContain(diagnostic);
    expect(p.stdout.toString()).toBe("");
  }
});

test.skipIf(!process.env.RENDRIX_ENGINE || process.platform === "win32")(
  "audio preview selects a relative track from the export manifest and retimes it over cuts",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-preview-caption-manifest-"));
    try {
      const manifest = join(dir, "tracks.json"), saved = join(dir, "preview.mp4");
      await Bun.write(join(dir, "en.vtt"), "WEBVTT\n\n00:00.000 --> 00:02.000\nEnglish\n");
      await Bun.write(join(dir, "字幕.vtt"),
        "WEBVTT\n\n00:00.200 --> 00:01.600\n日本語\n\n00:00.800 --> 00:01.400\n除外\n");
      await Bun.write(manifest, JSON.stringify([
        {captionsFile: "en.vtt", language: "eng"}, {captionsFile: "字幕.vtt", language: "jpn"},
      ]));
      const base = [process.execPath, cli, "preview", input, "--renderer", "cpu", "--audio",
        "--frames", "0-3,15-19", "--caption-manifest", manifest];
      for (const [args, diagnostic] of [
        [["--caption-track", "2", "--save-mp4", saved], "not found; manifest has 2"],
        [["--caption-track", "1", "--save-mp4", saved, "--embed-captions", "eng"], "must match"],
      ] as const) {
        const p = Bun.spawnSync([...base, ...args]);
        expect(p.exitCode).toBe(1);
        expect(p.stderr.toString()).toContain(diagnostic);
        expect(await Bun.file(saved).exists()).toBe(false);
      }
      const first = Bun.spawn(base, {stdout: "pipe", stderr: "inherit", signal: AbortSignal.timeout(20_000)});
      try {
        const url = new URL(await firstLine(first.stdout));
        const captions = await (await fetch(new URL("captions.vtt", url))).text();
        expect(captions).toContain("English");
        expect(captions).not.toContain("日本語");
      } finally {
        first.kill();
        await first.exited;
      }
      const p = Bun.spawn([...base, "--caption-track", "1", "--save-mp4", saved, "--embed-captions", "jpn"],
        {stdout: "pipe", stderr: "inherit", signal: AbortSignal.timeout(20_000)});
      try {
        const url = new URL(await firstLine(p.stdout));
        expect(await (await fetch(new URL("caption-cues.json", url))).json()).toEqual([
          {startMs: 200, endMs: 400, text: "日本語"}, {startMs: 400, endMs: 500, text: "日本語"},
        ]);
        const html = await (await fetch(url)).text();
        expect(html).toMatch(/<option value="1" data-track-key="[a-f0-9]{64}" selected>jpn \(#1\)<\/option>/u);
        expect(html).not.toContain(join(dir, "字幕.vtt"));
        expect(await (await fetch(new URL("subtitle/0.json", url))).json()).toEqual([
          {startMs: 0, endMs: 400, text: "English"}, {startMs: 400, endMs: 900, text: "English"},
        ]);
        expect(await (await fetch(new URL("subtitle/1.json", url))).json()).toEqual([
          {startMs: 200, endMs: 400, text: "日本語"}, {startMs: 400, endMs: 500, text: "日本語"},
        ]);
        expect((await fetch(new URL("subtitle/1.vtt", url), {method: "HEAD"})).status).toBe(200);
        expect((await fetch(new URL("subtitle/1.json", url), {method: "POST"})).status).toBe(404);
        expect((await fetch(new URL("subtitle/2.vtt", url))).status).toBe(404);
        const {streams} = JSON.parse(new TextDecoder().decode(await output([ffprobe, "-v", "error", "-select_streams", "s",
          "-show_entries", "stream=codec_name:stream_tags=language", "-of", "json", saved])));
        expect(streams).toEqual([{codec_name: "mov_text", tags: {language: "jpn"}}]);
      } finally {
        p.kill();
        await p.exited;
      }
    } finally {
      await rm(dir, {recursive: true, force: true});
    }
  }, 30_000);

test("preview rejects missing, unknown, and ambiguous batch caption sets before opening the entry", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-preview-batch-caption-validation-"));
  try {
    const manifest = join(dir, "tracks.json");
    const alpha = {id: "Alpha", tracks: [{file: "ja.vtt", language: "jpn"}]};
    for (const [data, args, diagnostic] of [
      [[alpha], [], "requires an explicit composition ID"],
      [[alpha], ["Beta"], "No caption set for preview composition: Beta"],
      [[alpha, alpha], ["Alpha"], "Duplicate batch caption set: Alpha"],
      [[alpha, {captionsFile: "flat.vtt", language: "eng"}], ["Alpha"], "Each batch caption set requires an id and tracks"],
    ] as const) {
      await Bun.write(manifest, JSON.stringify(data));
      const p = Bun.spawnSync([process.execPath, cli, "preview", "not-read.tsx",
        ...args, "--audio", "--caption-manifest", manifest]);
      expect(p.exitCode).toBe(1);
      expect(p.stderr.toString()).toContain(diagnostic);
      expect(p.stdout.toString()).toBe("");
    }
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test.skipIf(!process.env.RENDRIX_ENGINE || process.platform === "win32")(
  "preview and render-batch reuse the same per-composition caption manifest",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-real-batch-caption-preview-"));
    try {
      const entry = join(dir, "entry.tsx"), manifest = join(dir, "captions.json"), outDir = join(dir, "out");
      await Bun.write(entry, `
        import { AbsoluteFill, Composition, registerRoot } from "remotion";
        function Scene() { return <AbsoluteFill style={{ background: "red" }} />; }
        registerRoot(() => <Composition id="Beta" component={Scene} width={32} height={32}
          fps={10} durationInFrames={20} />);
      `);
      await Bun.write(join(dir, "日本語.vtt"), "WEBVTT\n\n00:00.250 --> 00:00.550\n選んだ字幕\n");
      await Bun.write(manifest, JSON.stringify([
        {id: "Beta", tracks: [{file: "日本語.vtt", language: "jpn"}]},
      ]));
      const flags = ["--remotion-entry", "--renderer", "cpu", "--frames", "1-6", "--caption-manifest", manifest];
      const p = Bun.spawn([process.execPath, cli, "preview", entry, "Beta", "--audio", ...flags],
        {stdout: "pipe", stderr: "inherit", signal: AbortSignal.timeout(20_000)});
      try {
        const url = new URL(await firstLine(p.stdout));
        expect(await (await fetch(new URL("caption-cues.json", url))).json()).toEqual([
          {startMs: 150, endMs: 450, text: "選んだ字幕"},
        ]);
        await output([process.execPath, cli, "render-batch", entry, "--composition", "Beta", "--out-dir", outDir, ...flags]);
        const srt = new TextDecoder().decode(await output([ffmpeg, "-v", "error", "-i", join(outDir, "Beta.mp4"),
          "-map", "0:s:0", "-f", "srt", "-"]));
        expect(srt).toContain("00:00:00,150 --> 00:00:00,450");
        expect(srt).toContain("選んだ字幕");
      } finally {
        p.kill();
        await p.exited;
      }
    } finally {
      await rm(dir, {recursive: true, force: true});
    }
  }, 30_000);
