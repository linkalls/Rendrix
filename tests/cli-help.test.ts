import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));

async function invoke(cwd: string, ...args: string[]) {
  const child = Bun.spawn([process.execPath, cli, ...args], {
    cwd, stdout: "pipe", stderr: "pipe",
    env: { ...process.env, RENDRIX_ENGINE: join(cwd, "missing-engine") },
  });
  const [out, error, code] = await Promise.all([
    new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
  ]);
  return { out, error, code };
}

test("Rendrix lists commands and routes command help without a project or engine", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "rendrix-help-"));
  try {
    const general = await invoke(cwd, "--help");
    expect(general.code).toBe(0);
    expect(general.error).toBe("");
    expect(general.out).toContain("Commands:");
    expect(general.out).toContain("Examples:");
    expect(await invoke(cwd, "-h")).toEqual(general);
    expect(await invoke(cwd, "help")).toEqual(general);
    for (const [command, flag] of [
      ["render", "--codec"], ["render-batch", "--out-dir"], ["render-batch", "--dry-run"], ["still", "--frame"], ["render-frames", "--image-sequence-pattern"],
      ["preview", "--loop"], ["extract-captions", "--track"], ["compositions", "--resolved"], ["check-compatibility", "INPUT"],
      ["combine-chunks", "--frames-per-chunk"], ["stitch-frames", "MANIFEST.json"], ["doctor", "--engine"],
    ] as const) {
      expect(general.out).toContain(command);
      const result = await invoke(cwd, command, "--help");
      expect(result).toMatchObject({ code: 0, error: "" });
      expect(result.out).toContain("Usage: rendrix " + command);
      expect(result.out).toContain(flag);
    }
    expect(await invoke(cwd, "help", "preview")).toEqual(await invoke(cwd, "preview", "-h"));
    const sequence = await invoke(cwd, "render", "missing.tsx", "--env-file", "missing.env", "--sequence", "--help");
    expect(sequence).toMatchObject({ code: 0, error: "" });
    expect(sequence.out).toContain("--image-sequence-pattern");
    expect(sequence.out).not.toContain("--codec");
    expect(await readdir(cwd)).toEqual([]);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("help errors stay nonzero and the option terminator protects literal arguments", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "rendrix-help-errors-"));
  try {
    const bad = await invoke(cwd, "help", "toString");
    expect(bad).toMatchObject({ code: 1, out: "" });
    expect(bad.error).toContain("Unknown Rendrix command: toString");
    const empty = await invoke(cwd);
    expect(empty).toMatchObject({ code: 1, out: "" });
    expect(empty.error).toContain("Usage: rendrix COMMAND");
    const literal = await invoke(cwd, "preview", "--env-file", "missing.env", "--", "--help");
    expect(literal).toMatchObject({ code: 1, out: "" });
    expect(literal.error).toContain("readable local dotenv file");
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
