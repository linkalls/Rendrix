import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";

test("compatibility checker scans source without executing it and emits migration guidance", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-compat-check-"));
  try {
    const scene = join(root, "scene.tsx");
    await Bun.write(scene, [
      'import { Sequence, delayRender as wait } from "remotion";',
      'import type { PlayerRef } from "@remotion/player";',
      'import { Player } from "@remotion/player";',
      'export { flip } from "@remotion/transitions/flip";',
      'import "./theme.scss";',
      'void import("@remotion/preload");',
      'throw new Error("must never be executed");',
      'export default () => <Sequence><canvas /></Sequence>;',
      'document.createElement("canvas").getContext("webgl2");',
      'import "remotion/internal";',
    ].join("\n"));
    await Bun.write(join(root, "supported.ts"), 'export { iris } from "@remotion/transitions/iris";');
    await mkdir(join(root, "node_modules"));
    await Bun.write(join(root, "node_modules", "ignored.js"), 'import "@remotion/lambda";');
    const report = await checkCompatibility(root);
    expect(report.scannedFiles).toBe(2);
    expect(report.issues.map(({ file, line, api }) => [file, line, api])).toEqual([
      ["scene.tsx", 1, "remotion:delayRender"],
      ["scene.tsx", 3, "@remotion/player"],
      ["scene.tsx", 4, "@remotion/transitions/flip"],
      ["scene.tsx", 5, "./theme.scss"],
      ["scene.tsx", 6, "@remotion/preload"],
      ["scene.tsx", 8, "<canvas>"],
      ["scene.tsx", 9, "getContext:webgl2"],
      ["scene.tsx", 10, "remotion/internal"],
    ]);
    expect(report.issues[0]?.migration).toContain("calculateMetadata");
    expect(report.issues[1]?.migration).toContain("withComponentPreview");
    const cli = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", "check-compatibility", root],
      { stdout: "pipe", stderr: "inherit" });
    expect(await new Response(cli.stdout).json()).toEqual(report);
    expect(await cli.exited).toBe(1);
    const clean = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", "check-compatibility", join(root, "supported.ts")],
      { stdout: "pipe", stderr: "inherit" });
    expect(await new Response(clean.stdout).json()).toEqual({ scannedFiles: 1, issues: [] });
    expect(await clean.exited).toBe(0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
