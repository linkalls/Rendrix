import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withPreviewServer } from "rendrix/player";
import { render } from "rendrix/render";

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

test.skipIf(!process.env.RENDRIX_ENGINE)("audio preview serves a seekable native MP4 with its synchronized AAC track", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-preview-sound-"));
  const audioWav = join(dir, "tone.wav");
  try {
    const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
    const tone = Bun.spawn([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000",
      "-t", "0.2", "-ac", "2", "-c:a", "pcm_s16le", audioWav], { stdout: "ignore", stderr: "inherit" });
    expect(await tone.exited).toBe(0);
    await withPreviewServer({ input: "tests/fixture.tsx", renderer: "cpu", audio: true, audioWav }, async ({ url }) => {
      expect(await (await fetch(url)).text()).toContain("<video controls");
      const media = new URL("preview.mp4", url);
      const head = await fetch(media, { method: "HEAD" });
      const response = await fetch(media);
      const bytes = new Uint8Array(await response.arrayBuffer());
      expect(head.headers.get("Content-Length")).toBe(String(bytes.length));
      expect(response.headers.get("Accept-Ranges")).toBe("bytes");
      for (const [range, start, end] of [["bytes=0-31", 0, 32], ["bytes=-16", bytes.length - 16, bytes.length],
        [`bytes=${bytes.length - 20}-`, bytes.length - 20, bytes.length]] as const) {
        const partial = await fetch(media, { headers: { Range: range } });
        expect(partial.status).toBe(206);
        expect(partial.headers.get("Content-Range")).toBe(`bytes ${start}-${end - 1}/${bytes.length}`);
        expect(new Uint8Array(await partial.arrayBuffer())).toEqual(bytes.slice(start, end));
      }
      const invalid = await fetch(media, { headers: { Range: `bytes=${bytes.length}-` } });
      expect(invalid.status).toBe(416);
      expect(invalid.headers.get("Content-Range")).toBe(`bytes */${bytes.length}`);
      const local = join(dir, "served.mp4");
      await Bun.write(local, bytes);
      const probe = Bun.spawn([process.env.RENDRIX_FFPROBE || "ffprobe", "-v", "error", "-show_entries",
        "stream=codec_name,start_time,nb_frames", "-of", "json", local], { stdout: "pipe", stderr: "inherit" });
      const { streams } = await new Response(probe.stdout).json();
      expect(await probe.exited).toBe(0);
      expect(streams[0]).toMatchObject({ codec_name: "h264", nb_frames: "4", start_time: "0.000000" });
      expect(streams[1]).toMatchObject({ codec_name: "aac", start_time: "0.000000" });
      const pcm = Bun.spawn([ffmpeg, "-v", "error", "-i", local, "-map", "0:a:0", "-f", "f32le", "pipe:1"],
        { stdout: "pipe", stderr: "inherit" });
      const samples = new Float32Array(await new Response(pcm.stdout).arrayBuffer());
      expect(await pcm.exited).toBe(0);
      expect(samples.some(sample => Math.abs(sample) > 0.04)).toBe(true);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);


test("audio preview rejects explicit transparency before opening a scene", async () => {
  await expect(withPreviewServer({ input: "not-read.tsx", audio: true, transparent: true }, async () => {}))
    .rejects.toThrow("use the silent PNG preview for transparency");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("audio preview uses browser-safe H.264 without changing transparent WebM delivery", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-preview-delivery-"));
  try {
    const input = join(dir, "entry.jsx");
    await Bun.write(input, `
      import { Composition, registerRoot } from "remotion";
      function Scene() { return <div style={{width:16,height:16,background:"red"}} />; }
      registerRoot(() => <Composition id="Alpha" component={Scene} durationInFrames={2} width={64} height={48} fps={10}
        calculateMetadata={() => ({defaultCodec:"vp9", defaultPixelFormat:"yuva420p"})} />);
    `);
    const shared = { input, composition:"Alpha", renderer:"cpu", remotionEntry:true } as const;
    await withPreviewServer({ ...shared, audio:true }, async ({url}) => {
      const response = await fetch(new URL("preview.mp4", url));
      expect(response.status).toBe(200);
      const mp4 = join(dir, "preview.mp4");
      await Bun.write(mp4, response);
      const probe = Bun.spawn([process.env.RENDRIX_FFPROBE || "ffprobe", "-v", "error",
        "-show_entries", "stream=codec_name,pix_fmt,nb_frames", "-of", "json", mp4], { stdout:"pipe", stderr:"inherit" });
      const { streams } = await new Response(probe.stdout).json();
      expect(await probe.exited).toBe(0);
      expect(streams[0]).toMatchObject({ codec_name:"h264", pix_fmt:"yuv420p", nb_frames:"2" });
    });

    const delivered = await render({ ...shared, out:join(dir, "delivery.webm") });
    expect(delivered.probe.streams[0].codec_name).toBe("vp9");
    const tags = delivered.probe.streams[0].tags as Record<string, string>;
    expect(Object.entries(tags).find(([name]) => name.toLowerCase() === "alpha_mode")?.[1]).toBe("1");
  } finally {
    await rm(dir, { recursive:true, force:true });
  }
}, 30_000);
