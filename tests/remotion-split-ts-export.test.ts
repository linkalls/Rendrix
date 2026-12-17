import {expect, test} from "bun:test";
import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

test.skipIf(!process.env.RENDRIX_ENGINE)("split TS Remotion entry passes preflight and exports native pixels", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-split-ts-entry-"));
  try {
    const input = join(dir, "entry.ts");
    const out = join(dir, "card.png");
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    const run = (...args: string[]) => Bun.spawnSync([process.execPath, cli, ...args], {stdout: "pipe", stderr: "pipe"});
    await Bun.write(input, 'import {registerRoot} from "remotion"; import {Root} from "./root.js"; registerRoot(Root);');
    await Bun.write(join(dir, "root.tsx"), `
      import React from "react";
      import {Still} from "remotion";
      import {Scene} from "./scene.mjs";
      export const Root = () => <Still id="Card" width={32} height={24} component={Scene} />;
    `);
    await Bun.write(join(dir, "scene.mts"), `
      import React from "react";
      import {AbsoluteFill} from "remotion";
      import {background} from "./theme.js";
      export const Scene = () => React.createElement(AbsoluteFill, {style: {backgroundColor: background}});
    `);
    await Bun.write(join(dir, "theme.ts"), 'export const background = "#00ff00";');
    await Bun.write(join(dir, "unrelated.jsx"), 'export const WebOnly = () => <canvas />;');
    const preflight = run("check-compatibility", input, "--follow-local");
    expect(preflight.exitCode).toBe(0);
    expect(JSON.parse(preflight.stdout.toString())).toEqual({scannedFiles: 4, issues: []});
    const result = run("still", input, "Card", out, "--frame", "0", "--remotion-entry", "--renderer", "cpu");
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    expect(JSON.parse(result.stdout.toString())).toMatchObject({width: 32, height: 24, frame: 0});
    const decoded = Bun.spawnSync(["ffmpeg", "-v", "error", "-i", out,
      "-frames:v", "1", "-pix_fmt", "rgba", "-f", "rawvideo", "-threads", "1", "pipe:1"]);
    expect(decoded.exitCode).toBe(0);
    expect(decoded.stdout.byteLength).toBe(32 * 24 * 4);
    expect([...decoded.stdout.subarray(0, 4)]).toEqual([0, 255, 0, 255]);
    expect([...decoded.stdout.subarray(-4)]).toEqual([0, 255, 0, 255]);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}, 30_000);
