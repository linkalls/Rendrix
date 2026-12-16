import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { within } from "../packages/rendrix/src/render-wait.ts";

test.skipIf(!process.env.RENDRIX_ENGINE)("refresh CLI keeps the old native MP4 after a bad edit and renders a corrected imported dependency", async () => {
  const dir = await mkdtemp(join(process.cwd(), ".rendrix-refresh-fixture-"));
  const entry = join(dir, "scene.ts"), dependency = join(dir, "dependency.ts");
  const rewrite = (source: string) => writeFile(dependency, source);
  const bin = "packages/rendrix/src/cli.ts";
  let child: ReturnType<typeof Bun.spawn<"ignore", "pipe", "inherit">> | undefined;
  try {
    await writeFile(entry, `
import { createElement } from "react";
import { background } from "./dependency.ts";
export const config = { width: 64, height: 48, fps: 10, durationInFrames: 2 };
export default function Frame() {
  return createElement("div", { style: { width: 64, height: 48, background } });
}
`);
    await rewrite('export const background = "#ff0000";');
    child = Bun.spawn([process.execPath, bin, "preview", entry, "--audio", "--refreshable", "--renderer", "cpu"],
      { stdin: "ignore", stdout: "pipe", stderr: "inherit" });
    const reader = child.stdout.getReader();
    let line = "";
    try {
      await within((async () => {
        while (!line.includes("\n")) {
          const {value, done} = await reader.read();
          if (done) throw new Error("Refresh CLI exited before printing its URL: " + line);
          line += new TextDecoder().decode(value);
        }
      })(), 20_000, () => { child?.kill(); throw new Error("Refresh CLI did not start"); });
    } finally { reader.releaseLock(); }
    const root = new URL(line.trim());
    const page = await fetch(root);
    const first = new URL(page.url);
    expect(await page.text()).toContain("Render updated preview");
    const render = () => fetch(new URL("refresh", root), { method: "POST", headers: { Origin: root.origin } });
    const bytes = async (url: URL) => new Uint8Array(await (await fetch(new URL("preview.mp4", url))).arrayBuffer());
    const original = await bytes(first);
    expect(original.byteLength).toBeGreaterThan(500);
    await rewrite('throw new Error("bad edit"); export const background = "#00ff00";');
    expect((await render()).status).toBe(500);
    expect(await bytes(first)).toEqual(original);
    await rewrite('export const background = "#00ff00";');
    const response = await render();
    expect(response.status).toBe(200);
    const next = new URL((await response.json() as { path: string }).path, root);
    const updated = await bytes(next);
    expect(updated).not.toEqual(original);
    expect(await bytes(first)).toEqual(original);
    const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
    async function pixel(name: string, video: Uint8Array) {
      const path = join(dir, name);
      await Bun.write(path, video);
      const tool = Bun.spawn([ffmpeg, "-v", "error", "-i", path, "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"], {
        stdout: "pipe", stderr: "inherit",
      });
      const raw = new Uint8Array(await new Response(tool.stdout).arrayBuffer());
      expect(await tool.exited).toBe(0);
      return raw.slice((24 * 64 + 32) * 3, (24 * 64 + 32) * 3 + 3);
    }
    const red = await pixel("red.mp4", original);
    const green = await pixel("green.mp4", updated);
    expect(red[0]).toBeGreaterThan(200);
    expect(red[1]).toBeLessThan(30);
    expect(green[0]).toBeLessThan(30);
    expect(green[1]).toBeGreaterThan(200);
  } finally {
    if (child?.exitCode === null) {
      child.kill("SIGTERM");
      await within(child.exited.then(() => undefined), 5000, () => { child?.kill("SIGKILL"); });
    }
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
