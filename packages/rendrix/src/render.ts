import { resolve, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import type { ComponentType } from "react";
import { frameHtml, validateConfig, type Renderer, type VideoConfig } from "./index";

export type RenderOptions = { input: string; out: string; renderer?: Renderer; engine?: string; stills?: string; frames?: number; rawFrames?: string };
export async function render(options: RenderOptions) {
  const started = performance.now();
  const input = resolve(options.input);
  const module = await import(pathToFileURL(input).href);
  const Component = module.default as ComponentType;
  if (typeof Component !== "function") throw new Error("Input must export a default React component");
  const config: VideoConfig = { ...module.config };
  for (const key of ["width", "height", "fps", "durationInFrames"] as const) {
    if (config[key] === undefined) throw new Error(`Input config is missing ${key}`);
  }
  validateConfig(config);
  const frames = options.frames ?? config.durationInFrames;
  if (!Number.isSafeInteger(frames) || frames <= 0 || frames > config.durationInFrames) {
    throw new Error("--frames must be between 1 and the composition durationInFrames");
  }
  const renderer = options.renderer ?? "auto";
  if (!["auto", "cpu", "gpu", "hybrid"].includes(renderer)) throw new Error(`Unknown renderer: ${renderer}`);
  const engine = resolve(options.engine ?? process.env.RENDRIX_ENGINE ?? "target/release/rendrix-engine");
  if (!await Bun.file(engine).exists()) throw new Error(`Engine not found: ${engine}. Run cargo build --release (add --features gpu for GPU/hybrid).`);
  const child = Bun.spawn([engine], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  async function* lines() {
    let pending = "";
    const decoder = new TextDecoder();
    for await (const chunk of child.stdout) {
      pending += decoder.decode(chunk, { stream: true });
      let end: number;
      while ((end = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, end); pending = pending.slice(end + 1);
        yield JSON.parse(line);
      }
    }
    if (pending.trim()) throw new Error("Incomplete engine response");
  }
  const responses = lines();
  async function next() {
    const { value, done } = await responses.next();
    if (done) throw new Error(`Engine exited before completing render (exit ${await child.exited}); see diagnostics above`);
    return value;
  }
  async function send(value: unknown) { child.stdin.write(JSON.stringify(value) + "\n"); await child.stdin.flush(); }
  try {
    await send({ width: config.width, height: config.height, fps: config.fps, frames,
      renderer, out: resolve(options.out), base_url: pathToFileURL(dirname(input) + "/").href,
      raw_frames: options.rawFrames ? resolve(options.rawFrames) : null,
      stills: options.stills ? resolve(options.stills) : null });
    const ready = await next();
    if (!ready.ready) throw new Error("Engine did not acknowledge configuration");
    let js_ms = 0;
    for (let frame = 0; frame < frames; frame++) {
      const t = performance.now();
      const html = frameHtml(Component, config, frame);
      js_ms += performance.now() - t;
      await send({ frame, html });
      if ((await next()).frame !== frame) throw new Error(`Invalid acknowledgement for frame ${frame}`);
    }
    await child.stdin.end();
    const result = await next();
    if (!result.complete || await child.exited !== 0) throw new Error("Render did not complete successfully");
    return { ...result, js_ms, end_to_end_ms: performance.now() - started, out: resolve(options.out) };
  } finally { child.kill(); }
}
