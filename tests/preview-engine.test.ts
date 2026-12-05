import { expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const engine = process.env.RENDRIX_ENGINE;

async function invoke(args: string[], requests: unknown[], bad: string) {
  const child = Bun.spawn([engine!, ...args], {
    env: { ...process.env, RENDRIX_FFMPEG: bad, RENDRIX_FFPROBE: bad },
    stdin: "pipe", stdout: "pipe", stderr: "pipe",
  });
  const stdout = new Response(child.stdout).text();
  const stderr = new Response(child.stderr).text();
  try {
    child.stdin.write(requests.map(x => JSON.stringify(x)).join("\n") + "\n");
    await child.stdin.flush();
  } finally {
    await child.stdin.end();
  }
  const [out, err, exit] = await Promise.all([stdout, stderr, child.exited]);
  if (exit !== 0) throw new Error(err || `Rendrix engine exited ${exit}`);
  return out.trim().split(/\r?\n/).map(line => JSON.parse(line));
}

if (engine) test("native preview engine seeks out of order, survives invalid frame, and closes without FFmpeg", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-preview-"));
  try {
    const base = { width: 64, height: 48, fps: 12, renderer: "cpu",
      base_url: pathToFileURL(dir + sep).href };
    const bad = join(dir, "missing-ffmpeg"), original = join(dir, "保護.png");
    await writeFile(original, "OLD");
    const frames = [4, 0, -1, 5, 4];
    const backgrounds = ["#00ff00", "#0000ff", "#ffff00", "#ff0000", "#00ff00"];
    const html = (n: number) => `<html><body style="margin:0;background:${backgrounds[n]}"><div style="width:16px;height:16px;background:#fff"></div></body></html>`;
    const seeks = frames.map((frame, i) => ({ id: i+1, frame, html: html(i),
      out: i === 2 ? original : join(dir, `seek-${i}.png`) }));
    const replies = await invoke(["preview"], [{ ...base, duration_in_frames: 6 }, ...seeks], bad);
    expect(replies).toHaveLength(7);
    expect(replies[0]).toMatchObject({ ready:true, width:64, height:48 });
    expect(replies[3]).toMatchObject({ complete:false, id:3, error:expect.stringContaining("outside") });
    expect(await readFile(original,"utf8")).toBe("OLD");
    expect(replies.at(-1)).toEqual({ closed:true });
    for (const i of [0,1,3,4]) {
      const { out, frame, html } = seeks[i]!;
      expect(replies[i+1]).toMatchObject({ complete:true, id:i+1, frame, format:"png" });
      const one = join(dir, `single-${i}.png`);
      await invoke(["still"], [{ ...base, frame, html, out:one }], bad);
      expect((await readFile(out)).equals(await readFile(one))).toBe(true);
    }
    const first = await readFile(seeks[0]!.out);
    expect(first.equals(await readFile(seeks[4]!.out))).toBe(true);
    expect(first.equals(await readFile(seeks[1]!.out))).toBe(false);
    expect((await readdir(dir)).filter(x=>x.includes(".partial."))).toEqual([]);
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
}, 30000);

test.skipIf(process.platform === "win32")("silent preview CLI applies the native reply timeout", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-preview-timeout-"));
  try {
    const worker = join(dir, "worker");
    await writeFile(worker, "#!/bin/sh\nwhile IFS= read -r request; do :; done\n", { mode: 0o700 });
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    const input = fileURLToPath(new URL("./fixture.tsx", import.meta.url));
    const child = Bun.spawn([process.execPath, cli, "preview", input, "--engine", worker, "--timeout-ms", "100"],
      { stdout: "pipe", stderr: "pipe" });
    try {
      const result = Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ]);
      const deadline = Bun.sleep(3000).then(() => { throw new Error("Preview CLI did not exit"); });
      const [stdout, stderr, code] = await Promise.race([result, deadline]);
      expect(code).toBe(1);
      expect(stdout).toBe("");
      expect(stderr).toContain("Preview engine timed out waiting for reply");
    } finally {
      if (child.exitCode === null) {
        child.kill("SIGKILL");
        await child.exited;
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});


for (const phase of ["startup", "seek"] as const) {
  test.skipIf(process.platform === "win32")(`preview CLI SIGINT stops a stalled worker during ${phase}`, async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-preview-cancel-"));
    const worker = join(dir, "worker");
    // No subprocesses: the worker acknowledges configuration only in the seek case.
    await writeFile(worker, `#!${process.execPath}
import { createInterface } from "node:readline";
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if ("${phase}" === "seek" && request.id === undefined) {
    console.log(JSON.stringify({ ready: true, width: request.width, height: request.height }));
  } else {
    console.error("stalled " + process.pid + " " + (request.out ?? ""));
    await Bun.sleep(60000);
  }
}
`, { mode: 0o700 });
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    const input = fileURLToPath(new URL("./fixture.tsx", import.meta.url));
    const child = spawn(process.execPath, [cli, "preview", input, "--engine", worker,
      "--timeout-ms", "10000"], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, TMPDIR: dir } });
    const exit = new Promise<number | null>(resolve => child.once("close", resolve));
    const stderr = createInterface({ input: child.stderr });
    const stdout = createInterface({ input: child.stdout });
    const out = stdout[Symbol.asyncIterator]();
    const err = stderr[Symbol.asyncIterator]();
    let url: URL | undefined;
    let pid: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (phase === "seek") {
        const line = await out.next();
        url = new URL(line.value!);
        void fetch(new URL("frame/0", url)).catch(() => undefined);
      }
      const line = await err.next();
      expect(line.value).toMatch(/^stalled \d+/);
      pid = Number(line.value!.split(" ")[1]);
      child.kill("SIGINT");
      const code = await Promise.race([exit, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("SIGINT waited for the worker reply timeout")), 2000);
      })]);
      expect(code).toBe(0);
      expect((await out.next()).done).toBe(true);
      expect((await err.next()).done).toBe(true);
      expect(() => process.kill(pid!, 0)).toThrow(/ESRCH|no such process/i);
      expect(await readdir(dir)).toEqual(["worker"]);
      if (url) await expect(fetch(url)).rejects.toThrow();
    } finally {
      clearTimeout(timer);
      if (typeof pid === "number") {
        try { process.kill(pid, "SIGKILL"); } catch { /* Already reaped. */ }
      }
      if (child.exitCode === null) child.kill("SIGKILL");
      await exit;
      stdout.close();
      stderr.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 8000);
}
