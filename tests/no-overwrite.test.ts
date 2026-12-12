import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderStill } from "../packages/rendrix/src/render";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const input = fileURLToPath(new URL("./composition-fixture.tsx", import.meta.url));
const run = async (...args: string[]) => {
  const child = Bun.spawn([process.execPath, cli, ...args], { stdout: "pipe", stderr: "pipe" });
  const [status, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ]);
  return { status, stdout, stderr };
};

test("overwrite arguments reject invalid values, contradictory options and image replacement", async () => {
  for (const [args, message] of [
    [["still", input, "frame.png", "--overwrite=maybe"], "accepts true or false"],
    [["still", input, "frame.png", "--overwrite=false", "--overwrite=true"], "only once"],
    [["render", input, "video.mp4", "--overwrite=true", "--no-overwrite"], "conflicts"],
    [["render", input, "frames", "--sequence", "--overwrite=true"], "do not support --overwrite=true"],
    [["preview", input, "--no-overwrite"], "single-file"],
  ] as const) {
    const result = await run(...args);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(message);
  }
});

if (process.env.RENDRIX_ENGINE) test("native still and video protect existing output; a still race publishes only one complete PNG", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-no-overwrite-"));
  try {
    const still = join(dir, "still.png");
    const video = join(dir, "video.mp4");
    const raced = join(dir, "race", "still.png");
    await mkdir(join(dir, "race"));
    const args = { input, composition: "Detail", renderer: "cpu" as const };
    const sentinel = Buffer.from("untouched");
    const stillArgs = ["still", input, "Detail", still, "--renderer", "cpu"];
    const videoArgs = ["render", input, "Detail", video, "--renderer", "cpu", "--frames", "1"];
    await writeFile(still, sentinel);
    await writeFile(video, sentinel);
    for (const result of [
      await run(...stillArgs, "--overwrite=false"),
      await run(...stillArgs, "--no-overwrite"),
      await run(...videoArgs, "--overwrite", "false"),
    ]) {
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("Output already exists");
    }
    expect(await readFile(still)).toEqual(sentinel);
    expect(await readFile(video)).toEqual(sentinel);

    await expect(renderStill({ ...args, out: still, overwrite: false })).rejects.toThrow("Still render failed");
    const replacement = await run(...stillArgs, "--overwrite=true");
    if (replacement.status !== 0) throw new Error(replacement.stderr);
    expect(JSON.parse(replacement.stdout)).toMatchObject({ complete: true, format: "png" });

    const results = await Promise.allSettled([
      renderStill({ ...args, out: raced, overwrite: false }),
      renderStill({ ...args, out: raced, overwrite: false }),
    ]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(r => r.status === "rejected")).toHaveLength(1);
    expect(await readFile(raced)).toEqual(await readFile(still));
    expect(await readdir(join(dir, "race"))).toEqual(["still.png"]);

    await rm(video);
    const exported = await run(...videoArgs, "--overwrite=false");
    if (exported.status !== 0) throw new Error(exported.stderr);
    expect((await readFile(video)).subarray(4, 8).toString()).toBe("ftyp");
    expect((await readdir(dir)).sort()).toEqual(["race", "still.png", "video.mp4"]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30000);
