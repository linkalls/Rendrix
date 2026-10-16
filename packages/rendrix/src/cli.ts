#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { render } from "./render";
import type { Renderer } from "./index";
try {
  const { positionals, values } = parseArgs({ args: Bun.argv.slice(2), allowPositionals: true, strict: true,
    options: { "raw-frames": { type: "string" }, out: { type: "string" }, renderer: { type: "string", default: "auto" }, engine: { type: "string" }, stills: { type: "string" }, frames: { type: "string" } } });
  if (positionals[0] !== "render" || positionals.length !== 2 || !values.out) throw new Error("Usage: bun run render INPUT.tsx --out FILE.mp4 [--renderer auto|cpu|gpu|hybrid] [--stills DIR] [--frames N]");
  const result = await render({ input: positionals[1], out: values.out, renderer: values.renderer as Renderer,
    rawFrames: values["raw-frames"], engine: values.engine, stills: values.stills, frames: values.frames === undefined ? undefined : Number(values.frames) });
  console.log(JSON.stringify(result, null, 2));
} catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }
