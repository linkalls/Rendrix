import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withMp4Review } from "rendrix/player";

test("MP4 review serves only the original local bytes and untampered sidecar clock", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-review-test-"));
  try {
    const input = join(dir, "読み上げ.mp4"), captionsFile = join(dir, "字幕.srt");
    // Byte fixture for the HTTP contract; real decoding is covered in Chrome.
    const bytes = Uint8Array.from({ length: 4000 }, (_, i) => i * 13 % 256);
    await Bun.write(input, bytes);
    await Bun.write(captionsFile, "1\n00:00:00,437 --> 00:00:00,700\n推古朝 <確認>\n");
    await expect(withMp4Review({ input: "https://example.test/movie.mp4" }, async () => {}))
      .rejects.toThrow("local MP4");
    await expect(withMp4Review({ input: captionsFile }, async () => {})).rejects.toThrow("local MP4");
    let closed!: URL;
    await withMp4Review({ input, captionsFile }, async ({ url }) => {
      closed = url;
      expect(url.hostname).toBe("127.0.0.1");
      expect((await fetch(new URL("/", url))).status).toBe(404);
      expect((await fetch(new URL("other.mp4", url))).status).toBe(404);
      const page = await (await fetch(url)).text();
      expect(page).toContain("Copy preview time");
      expect(page).toContain("Find a caption");
      expect(page).not.toContain("Jump to source frame");
      expect(page).not.toContain(input);
      const mp4 = new URL("preview.mp4", url);
      const metadata = await fetch(mp4, { method: "HEAD" });
      expect(metadata.headers.get("Content-Length")).toBe("4000");
      expect(metadata.headers.get("Accept-Ranges")).toBe("bytes");
      expect(metadata.headers.get("Cache-Control")).toBe("no-store");
      const slice = await fetch(mp4, { headers: { Range: "bytes=193-222" } });
      expect(slice.status).toBe(206);
      expect(slice.headers.get("Content-Range")).toBe("bytes 193-222/4000");
      expect(new Uint8Array(await slice.arrayBuffer())).toEqual(bytes.slice(193, 223));
      const full = await fetch(mp4);
      expect(new Uint8Array(await full.arrayBuffer())).toEqual(bytes);
      const cues = await (await fetch(new URL("caption-cues.json", url))).json();
      expect(cues).toEqual([{ startMs: 437, endMs: 700, text: "推古朝 <確認>" }]);
      expect(await Bun.file(input).bytes()).toEqual(bytes);
      await Bun.write(input, bytes.slice(0, 2));
      expect((await fetch(mp4)).status).toBe(409);
    });
    await expect(fetch(closed)).rejects.toThrow();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
