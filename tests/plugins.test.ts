import { test, expect } from "bun:test";
import { resolve } from "node:path";
import { mkdir, rm } from "node:fs/promises";
import { render } from "../packages/rendrix/src/render";
import type { RendrixPlugin, PluginContext } from "../packages/rendrix/src/plugins";
import { preparePlugins } from "../packages/rendrix/src/plugins";

const context: PluginContext = {
  input: "/video.tsx",
  out: "/result.mp4",
  config: { width: 1280, height: 720, fps: 30, durationInFrames: 90 },
  inputProps: {},
  startFrame: 20,
  endFrame: 30,
  renderer: "cpu",
};

test("empty plugin pipeline does not install a per-frame hook", async () => {
  const pipeline = await preparePlugins([], context);
  expect(pipeline.transformFrame).toBeUndefined();
  await pipeline.close();
});

test("plugins run setup once, compose frame patches in order and teardown in reverse", async () => {
  const events: string[] = [];
  const first: RendrixPlugin = {
    name: "first",
    setup() { events.push("setup:first"); },
    transformFrame(frame) {
      events.push(`frame:first:${frame.compositionFrame}:${frame.outputFrame}`);
      return { html: frame.html.replace("</body>", "<b>first</b></body>") };
    },
    teardown() { events.push("teardown:first"); },
  };
  const second: RendrixPlugin = {
    name: "second",
    setup() { events.push("setup:second"); },
    transformFrame(frame) {
      events.push("frame:second");
      expect(frame.html).toContain("<b>first</b>");
      return { html: frame.html.replace("</body>", "<b>second</b></body>") };
    },
    teardown() { events.push("teardown:second"); },
  };
  const pipeline = await preparePlugins([first, second], context);
  const result = await pipeline.transformFrame!({
    compositionFrame: 20, outputFrame: 0, html: "<html><body></body></html>", audio: [],
  });
  expect(result.html).toContain("<b>first</b><b>second</b>");
  expect(result.audio).toEqual([]);
  await pipeline.close();
  await pipeline.close(); // Teardown is idempotent.
  expect(events).toEqual([
    "setup:first", "setup:second",
    "frame:first:20:0", "frame:second",
    "teardown:second", "teardown:first",
  ]);
});

test("plugin setup rollback is reverse-ordered, including the failing setup", async () => {
  const events: string[] = [];
  const plugins: RendrixPlugin[] = [
    { name: "a", setup: () => { events.push("open:a"); }, teardown: () => { events.push("close:a"); } },
    { name: "b", setup: () => { events.push("open:b"); throw Error("setup failed"); },
      teardown: () => { events.push("close:b"); } },
  ];
  await expect(preparePlugins(plugins, context)).rejects.toThrow("setup failed");
  expect(events).toEqual(["open:a", "open:b", "close:b", "close:a"]);
});

test("invalid plugins and duplicate names fail before any setup side effects", async () => {
  let called = false;
  const valid: RendrixPlugin = { name: "duplicate", setup() { called = true; } };
  await expect(preparePlugins([valid, { name: "duplicate" }], context)).rejects.toThrow("Duplicate");
  expect(called).toBe(false);
  await expect(preparePlugins([{ name: "" }], context)).rejects.toThrow("non-empty");
  await expect(preparePlugins([{ name: "broken", transformFrame: true }], context)).rejects.toThrow("function");
});

test("frame transforms reject bad patches without changing composition time", async () => {
  const bad: RendrixPlugin = {
    name: "bad",
    transformFrame() { return { compositionFrame: 99 } as never; },
  };
  const pipeline = await preparePlugins([bad], context);
  await expect(pipeline.transformFrame!({
    compositionFrame: 20, outputFrame: 0, html: "<body></body>", audio: [],
  })).rejects.toThrow("unknown frame patch field");
  await pipeline.close();
});

test("teardown continues after an earlier teardown throws", async () => {
  const events: string[] = [];
  const pipeline = await preparePlugins([
    { name: "a", teardown() { events.push("a"); } },
    { name: "b", teardown() { events.push("b"); throw Error("b failed"); } },
  ], context);
  await expect(pipeline.close()).rejects.toThrow("teardown failed");
  expect(events).toEqual(["b", "a"]);
});

test("plugins can replace audio declarations while preserving the rendered HTML", async () => {
  const pipeline = await preparePlugins([{
    name: "audio-mix",
    transformFrame() {
      return { audio: [{src:"narration.wav",frame:0,trim:{numerator:0,denominator:1},gain:0.5,duration:10,fade_in:0,fade_out:0}] };
    },
  }], context);
  const result = await pipeline.transformFrame!({
    compositionFrame:20,outputFrame:0,html:"<body>keep</body>",audio:[],
  });
  expect(result.html).toBe("<body>keep</body>");
  expect(result.audio).toHaveLength(1);
  await pipeline.close();
});

test.skipIf(!process.env.RENDRIX_ENGINE)("composition and API plugins integrate with the native CPU export", async () => {
  const root = resolve(`artifacts/plugin-acceptance-${Date.now()}`);
  await mkdir(root, { recursive: true });
  let seen = 0;
  let disposed = 0;
  try {
    const result = await render({
      input: resolve("examples/plugin-overlay.tsx"),
      out: resolve(root, "render.mp4"),
      renderer: "cpu",
      startFrame: 14,
      endFrame: 16,
      overwrite: false,
      plugins: [{
        name: "acceptance/final-overlay",
        transformFrame(frame) {
          expect(frame.html).toContain("Rendrix plugin overlay");
          expect(frame.compositionFrame).toBe(14 + seen);
          expect(frame.outputFrame).toBe(seen);
          seen += 1;
          return { html: frame.html.replace("</body>", "<b>API overlay</b></body>") };
        },
        teardown() { disposed += 1; },
      }],
    });
    expect(result.frames).toBe(2);
    expect(result.plugin_ms).toBeGreaterThanOrEqual(0);
    expect(result.plugin_setup_ms).toBeGreaterThanOrEqual(0);
    expect(seen).toBe(2);
    expect(disposed).toBe(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
