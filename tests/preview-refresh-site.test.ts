import { expect, test } from "bun:test";
import { withPreviewRefreshSite } from "../packages/rendrix/src/preview-refresh-site.ts";

test("refresh endpoint is same-origin only and generations cannot mix media bytes", async () => {
  let builds = 0;
  const ports: URL[] = [];
  const stop = new AbortController();
  await withPreviewRefreshSite(async () => {
    const number = ++builds;
    if (number === 2) throw new Error("invalid edit");
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/") return new Response('<main id="preview">Player</main>');
      if (url.pathname !== "/preview.mp4") return new Response("not public");
      if (req.headers.get("Range") === "bytes=0-0") {
        return new Response(String(number), { status: 206, headers: { "Content-Range": "bytes 0-0/4" } });
      }
      return new Response(req.method === "HEAD" ? null : number + "MP4", {
        headers: { "Content-Type": "video/mp4", "Content-Length": "4" },
      });
    } });
    ports.push(server.url);
    return { url: server.url, close: () => server.stop(true) };
  }, async root => {
    const index = await fetch(root);
    const old = new URL(index.url);
    expect(await index.text()).toContain("Render updated preview");
    const refresh = new URL("refresh", root);
    expect((await fetch(refresh, { method: "POST" })).status).toBe(404);
    expect((await fetch(refresh, { method: "POST", headers: { Origin: "http://127.0.0.1:9" } })).status).toBe(404);
    expect((await fetch(refresh, { method: "POST", headers: { Origin: root.origin }, body: "{}" })).status).toBe(404);
    expect(builds).toBe(1);
    const perform = () => fetch(refresh, { method: "POST", headers: { Origin: root.origin } });
    expect((await perform()).status).toBe(500);
    const media = new URL("preview.mp4", old);
    expect(await (await fetch(media)).text()).toBe("1MP4");
    const success = await perform();
    expect(success.status).toBe(200);
    const next = new URL((await success.json() as {path:string}).path, root);
    expect(next.href).not.toBe(old.href);
    expect(await (await fetch(new URL("preview.mp4", next))).text()).toBe("3MP4");
    expect(await (await fetch(media)).text()).toBe("1MP4");
    expect((await fetch(new URL("metadata", next))).status).toBe(404);
    expect((await fetch(new URL("preview.mp4", next), { method: "HEAD" })).headers.get("Content-Length")).toBe("4");
    const range = await fetch(media, { headers: { Range: "bytes=0-0" } });
    expect(range.status).toBe(206);
    expect(range.headers.get("Content-Range")).toBe("bytes 0-0/4");
    expect(await range.text()).toBe("1");
    expect(new URL((await fetch(root)).url).href).toBe(next.href);
  }, stop.signal);
  for (const port of ports) await expect(fetch(port)).rejects.toThrow();
});
