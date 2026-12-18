import {expect, test} from "bun:test";
import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

test("migration follow-local resolves emitted JS suffixes back to TS sources", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-follow-emitted-"));
  try {
    const input = join(dir, "entry.ts");
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    await Bun.write(input, [
      'import "./data.js";',
      'export {C} from "./scene.jsx";',
      'import("./later.mjs");',
      'import "./exact.js";',
      'import "./bridge.cjs";',
      'import "./missing.cjs";',
      'throw new Error("do not execute");',
    ].join("\n"));
    await Bun.write(join(dir, "data.ts"), 'import {delayRender} from "remotion";');
    await Bun.write(join(dir, "scene.tsx"), 'export const C = () => <canvas/>;');
    await Bun.write(join(dir, "later.mts"), 'import {continueRender} from "remotion";');
    await Bun.write(join(dir, "exact.js"), 'export const data = 1;');
    await Bun.write(join(dir, "exact.ts"), 'import {delayRender} from "remotion";');
    await Bun.write(join(dir, "bridge.cts"), 'import {delayRender} from "remotion";');
    const resolved = ["./data.js", "./scene.jsx", "./later.mjs", "./exact.js", "./bridge.cjs"]
      .map(path => Bun.resolveSync(path, dir));
    expect(resolved).toEqual(["data.ts", "scene.tsx", "later.mts", "exact.js", "bridge.cts"].map(path => join(dir, path)));
    const output = Bun.spawnSync([process.execPath, cli, "check-compatibility", input, "--follow-local"],
      {stdout: "pipe", stderr: "pipe"});
    expect(output.exitCode).toBe(1);
    const result = JSON.parse(output.stdout.toString());
    expect(result.scannedFiles).toBe(6);
    expect(result.issues.map(({file, api}: {file: string; api: string}) => [file, api])).toEqual([
      ["entry.ts", "local-import:unresolved"],
      ["data.ts", "remotion:delayRender"],
      ["scene.tsx", "<canvas>"],
      ["later.mts", "remotion:continueRender"],
      ["bridge.cts", "remotion:delayRender"],
    ]);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}, 20_000);
