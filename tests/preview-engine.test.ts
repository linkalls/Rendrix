import { expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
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
