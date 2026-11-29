import { expect, test } from "bun:test";
import { withPreviewServer } from "rendrix/player";

test.skipIf(!process.env.RENDRIX_ENGINE)("loopback player serves native preview frames and shuts down with its callback", async () => {
  let address: URL | undefined;
  await withPreviewServer({ input: "tests/fixture.tsx", renderer: "cpu" }, async ({ url }) => {
    address = url;
    expect(url.hostname).toBe("127.0.0.1");
    const page = await fetch(url);
    expect(await page.text()).toContain("./client.js");
    const metadata = await fetch(new URL("metadata", url));
    expect(await metadata.json()).toEqual({ fps: 30, durationInFrames: 4 });
    const response = await fetch(new URL("frame/2", url));
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("image/png");
    expect([...new Uint8Array(await response.arrayBuffer()).slice(0, 8)]).toEqual([137,80,78,71,13,10,26,10]);
    expect((await fetch(new URL("frame/4", url))).status).toBe(400);
    expect((await fetch(new URL("/metadata", url))).status).toBe(404);
  });
  await expect(fetch(address!)).rejects.toThrow();
}, 30000);
