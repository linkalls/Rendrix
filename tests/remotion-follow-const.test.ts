import {expect, test} from "bun:test";
import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

test("migration follow-local scans immutable module paths at their call sites", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-follow-const-"));
  try {
    const input = join(dir, "entry.jsx");
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    await Bun.write(input, [
      'throw new Error("must not execute");',
      'const a = "./lazy";',
      'const b = (a);',
      'const c = "./sync";',
      'const missing = "./not-here";',
      'let mutable = "./ignored";',
      'const dynamic = "./" + "ignored";',
      'function fake(require) { require("./ignored"); }',
      'function lazy() { return import(b); }',
      'require(c);',
      'import(missing);',
      'import(mutable);',
      'import(dynamic);',
    ].join("\n"));
    await Bun.write(join(dir, "lazy.jsx"), "export const C = () => <canvas/>;");
    await Bun.write(join(dir, "sync.jsx"), "export const C = () => <iframe/>;");
    await Bun.write(join(dir, "ignored.jsx"), "export const C = () => <video/>;");
    const call = (...args: string[]) => Bun.spawnSync([process.execPath, cli, "check-compatibility", input, ...args],
      {stdout: "pipe", stderr: "pipe"});
    const isolated = call();
    expect(isolated.exitCode).toBe(0);
    expect(JSON.parse(isolated.stdout.toString())).toEqual({scannedFiles: 1, issues: []});
    const followed = call("--follow-local");
    expect(followed.exitCode).toBe(1);
    const result = JSON.parse(followed.stdout.toString());
    expect(result.scannedFiles).toBe(3);
    expect(result.issues.map(({file, api, line, column}: {file: string; api: string; line: number; column: number}) =>
      [file, api, line, column])).toEqual([
        ["entry.jsx", "local-import:unresolved", 11, 8],
        ["lazy.jsx", "<canvas>", 1, 25],
        ["sync.jsx", "<iframe>", 1, 25],
      ]);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}, 20_000);
