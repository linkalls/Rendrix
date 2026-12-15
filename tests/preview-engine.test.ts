import { expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { withPreviewProtocol } from "../packages/rendrix/src/preview-session-core";
import { makePreviewReplyReader } from "../packages/rendrix/src/preview-reply-reader";

const engine = process.env.RENDRIX_ENGINE;

test("host preview can negotiate an older file-only worker without relaxing required buffers", async () => {
  const config = { width: 64, height: 48, fps: 30, duration_in_frames: 3, binary_images: true } as const;
  const ready = { ready: true, width: 64, height: 48 };
  const calls: unknown[] = [];
  const replies = [ready, { complete: true, id: 1, frame: 2, format: "png" }, { closed: true }];
  let aborted = false;
  const transport = {
    async write(message: unknown) { calls.push(message); },
    async read() { return replies.shift()!; },
    async readBytes() { throw new Error("A legacy worker does not send binary payloads"); },
    async end() {}, async exit() { return 0; }, abort() { aborted = true; },
  };
  const prepare = async ({out}: { out: string | null }) => ({ html: "<div>frame</div>", out });
  await withPreviewProtocol(transport, config, "png", prepare, async session => {
    expect(session.buffered).toBe(false);
    await expect(session.seekBuffer(2)).rejects.toThrow("selected image mode");
    expect(await session.seek({ frame: 2, out: "frame.png" })).toEqual({ frame: 2, format: "png", out: "frame.png" });
  }, undefined, true);
  expect(calls).toEqual([config, { id: 1, frame: 2, html: "<div>frame</div>", out: "frame.png" }]);
  expect(aborted).toBe(false);

  replies.push(ready);
  await expect(withPreviewProtocol(transport, config, "png", prepare, async () => {
    throw new Error("A buffer-only export must not start");
  })).rejects.toThrow("does not support buffered images");
  expect(aborted).toBe(true);
});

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

test.skipIf(!engine)("CPU buffered preview reuses only identical static markup and preserves the requested frame", async () => {
  const a = '<html><body style="margin:0;background:lime"></body></html>';
  const b = '<html><body style="margin:0;background:red"></body></html>';
  const asset = '<html><body><img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGP4DwQACfsD/fteaysAAAAASUVORK5CYII="></body></html>';
  const external = '<html><body><img src="examples/mark.png"></body></html>';
  const stateful = '<html><head><style>body { animation:none }</style></head><body></body></html>';
  const seeks = [[4, a], [0, a], [-1, a], [2, a], [1, b], [4, a], [3, asset], [0, asset],
    [5, stateful], [1, stateful], [3, a], [0, a], [1, external], [0, external]] as const;
  const expectedHits = [false, true, false, true, false, false, false, true, false, false, false, true, false, false];
  const results: Array<Array<Buffer | null>> = [];
  for (const enabled of [false, true]) {
    const child = Bun.spawn([engine!, "preview"], { stdin:"pipe", stdout:"pipe", stderr:"inherit",
      env: { ...process.env, RENDRIX_STATIC_CACHE: enabled ? "1" : "0" } });
    const reader = makePreviewReplyReader(child.stdout);
    const binary: Array<Buffer | null> = [];
    const send = async (value: unknown) => {
      child.stdin.write(JSON.stringify(value) + "\n");
      await child.stdin.flush();
    };
    try {
      await send({ width:64, height:48, renderer:"cpu", fps:12, duration_in_frames:6, binary_images:true, transparent:true,
        base_url:pathToFileURL(process.cwd() + sep).href });
      expect(await reader.read()).toMatchObject({ backend:"cpu", binary_images:true, ready:true });
      for (const [i, [frame, html]] of seeks.entries()) {
        await send({ id:i+1, frame, html, out:null });
        const reply = await reader.read();
        expect(reply.id).toBe(i+1);
        expect(reply.static_reused === true).toBe(enabled && expectedHits[i]);
        if (frame < 0) {
          expect(reply.complete).toBe(false);
          binary.push(null);
        } else {
          expect(reply).toMatchObject({ complete:true, frame, format:"png" });
          binary.push(await reader.readBytes(reply.byte_length as number));
        }
      }
      await child.stdin.end();
      expect(await reader.read()).toEqual({ closed:true });
      expect(await child.exited).toBe(0);
      results.push(binary);
    } finally {
      if (child.exitCode === null) child.kill();
      await reader.dispose();
      await child.exited;
    }
  }
  expect(results[1]).toEqual(results[0]);
  expect(results[1]![0]).toEqual(results[1]![11]);
  expect(results[1]![0]).not.toEqual(results[1]![4]);
}, 30_000);

test.skipIf(!engine || process.platform === "win32")("modern silent preview CLI serves a real PNG without a scratch directory", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-preview-no-scratch-"));
  const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
  const input = fileURLToPath(new URL("./fixture.tsx", import.meta.url));
  const child = spawn(process.execPath, [cli, "preview", input, "--renderer", "cpu", "--engine", engine!],
    { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, TMPDIR: join(dir, "missing") } });
  const exit = new Promise<number | null>(resolve => child.once("close", resolve));
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
  const stdout = createInterface({ input: child.stdout });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const line = await Promise.race([stdout[Symbol.asyncIterator]().next(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Preview did not publish a URL")), 5000);
    })]);
    if (line.done) {
      await exit;
      throw new Error(stderr || "Preview closed before publishing a URL");
    }
    const url = new URL(line.value);
    const frame = async (number: number) => {
      const response = await fetch(new URL(`frame/${number}`, url), { signal: AbortSignal.timeout(4000) });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/png");
      return Buffer.from(await response.arrayBuffer());
    };
    const first = await frame(0), last = await frame(3);
    expect([...first.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(first.equals(last)).toBe(false);
    expect(await readdir(dir)).toEqual([]);
    child.kill("SIGINT");
    expect(await exit).toBe(0);
  } finally {
    clearTimeout(timer);
    stdout.close();
    if (child.exitCode === null) child.kill("SIGKILL");
    await exit;
    await rm(dir, { recursive: true, force: true });
  }
}, 15000);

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
