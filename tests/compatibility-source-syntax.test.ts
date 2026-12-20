import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("compatibility CLI reports syntax errors in reachable source without executing it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-compat-syntax-"));
  try {
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts",import.meta.url));
    const entry = join(dir,"entry.jsx");
    await Bun.write(entry, "import './bad';\nthrow new Error('must not execute');\nexport const output = <div/>;\n");
    const child = join(dir,"bad.ts");
    await Bun.write(child, "export const timing = 4;\nexport const invalid = ;\n");
    const run = (...options:string[]) => Bun.spawnSync([process.execPath,cli,"check-compatibility",entry,...options]);
    const isolated = run();
    expect(isolated.exitCode).toBe(0);
    expect(JSON.parse(isolated.stdout.toString())).toEqual({scannedFiles:1,issues:[]});
    const followed = run("--follow-local");
    expect(followed.exitCode).toBe(1);
    const report = JSON.parse(followed.stdout.toString());
    expect(report.scannedFiles).toBe(2);
    expect(report.issues).toEqual([expect.objectContaining({file:"bad.ts",line:2,column:24,api:"source:syntax"})]);
    expect(report.issues[0].migration).toContain("TS1109");
    await Bun.write(child, "export const timing = 4;\n");
    const fixed = run("--follow-local");
    expect(fixed.exitCode).toBe(0);
    expect(JSON.parse(fixed.stdout.toString())).toEqual({scannedFiles:2,issues:[]});
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
});
