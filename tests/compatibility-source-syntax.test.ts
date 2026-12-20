import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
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

test("reachable migration preflight verifies staticFile against the render entry public root", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-compat-assets-"));
  try {
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts",import.meta.url));
    const src = join(root,"src");
    const entry = join(src,"entry.jsx");
    const publicDir = join(root,"public");
    const alternate = join(root,"alternate");
    for (const path of [src,publicDir,alternate]) await mkdir(path);
    await Bun.write(join(root,"package.json"), "{}");
    await Bun.write(entry,"export { asset } from './chapter';\n");
    await Bun.write(join(src,"chapter.ts"),"import { staticFile } from 'remotion';\nexport const asset = staticFile('港.svg');\n");
    const run = (input:string, ...flags:string[]) => Bun.spawnSync([process.execPath,cli,"check-compatibility",input,...flags]);
    const missing = run(entry,"--follow-local");
    expect(missing.exitCode).toBe(1);
    expect(JSON.parse(missing.stdout.toString())).toEqual({scannedFiles:2,issues:[
      expect.objectContaining({file:"chapter.ts",line:2,api:"remotion:staticFile.local-source"}),
    ]});
    const withoutEntry = run(src);
    expect(withoutEntry.exitCode).toBe(0);
    expect(JSON.parse(withoutEntry.stdout.toString())).toEqual({scannedFiles:2,issues:[]});
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>';
    await Bun.write(join(publicDir,"港.svg"),svg);
    const defaultRoot = run(entry,"--follow-local");
    expect(defaultRoot.exitCode).toBe(0);
    expect(JSON.parse(defaultRoot.stdout.toString()).issues).toEqual([]);
    const overridden = run(entry,"--follow-local","--public-dir",alternate);
    expect(overridden.exitCode).toBe(1);
    expect(JSON.parse(overridden.stdout.toString()).issues[0].api).toBe("remotion:staticFile.local-source");
    await Bun.write(join(alternate,"港.svg"),svg);
    expect(run(entry,"--follow-local","--public-dir",alternate).exitCode).toBe(0);
  } finally {
    await rm(root,{recursive:true,force:true});
  }
});
