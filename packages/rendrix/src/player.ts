import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createPreviewController } from "./preview-controller";
import { withPreviewSession, type PreviewSessionOptions } from "./render";

export { createPreviewController, type PreviewOutcome, type PreviewSnapshot } from "./preview-controller";

export type PreviewPlayer = ReturnType<typeof createPreviewController<Uint8Array>> & {
  readonly durationInFrames: number;
  readonly fps: number;
};

/**
 * Run a host-side scrubber inside one native preview session. The handle closes
 * when the callback finishes. This is not a browser Player or a playback clock.
 */
export async function withPreviewPlayer<T>(
  options: PreviewSessionOptions,
  use: (player: PreviewPlayer) => Promise<T>,
): Promise<T> {
  const scratch = await mkdtemp(join(tmpdir(), "rendrix-player-"));
  const path = join(scratch, "frame.png");
  try {
    return await withPreviewSession(options, async session => {
      const controller = createPreviewController<Uint8Array>(session.durationInFrames, async (frame, signal) => {
        signal.throwIfAborted();
        await rm(path, { force: true });
        signal.throwIfAborted();
        await session.seek({ frame, out: path });
        return readFile(path, { signal });
      });
      try {
        return await use(Object.freeze({ ...controller, durationInFrames: session.durationInFrames, fps: session.fps }));
      } finally {
        await controller.dispose();
      }
    });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}


/** Runs a one-player loopback preview site for the lifetime of the callback. */
export async function withPreviewServer<T>(
  options: PreviewSessionOptions,
  use: (preview: { readonly url: URL }) => Promise<T>,
): Promise<T> {
  const bundle = await Bun.build({
    entrypoints: [fileURLToPath(new URL("./preview-server-client.ts", import.meta.url))],
    target: "browser",
    format: "esm",
  });
  if (!bundle.success || bundle.outputs.length !== 1) throw new Error("Could not bundle the browser preview client");
  const script = await bundle.outputs[0].text();
  const prefix = "/" + crypto.randomUUID() + "/";
  const html = '<!doctype html><html><head><meta charset="utf-8"><title>Rendrix preview</title></head>' +
    '<body><main id="preview"></main><script type="module" src="./client.js"></script></body></html>';

  return withPreviewPlayer(options, async player => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const pathname = new URL(request.url).pathname;
        if (request.method !== "GET" || !pathname.startsWith(prefix)) return new Response(null, { status: 404 });
        const route = pathname.slice(prefix.length);
        if (!route) return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
        if (route === "client.js") return new Response(script, { headers: { "Content-Type": "text/javascript; charset=utf-8" } });
        if (route === "metadata") return Response.json({ fps: player.fps, durationInFrames: player.durationInFrames });
        const match = /^frame\/(\d+)$/.exec(route);
        if (!match) return new Response(null, { status: 404 });
        const frame = Number(match[1]);
        if (!Number.isSafeInteger(frame) || frame >= player.durationInFrames) return new Response(null, { status: 400 });
        const result = await player.request(frame);
        if (result.status !== "ready") return new Response(null, { status: result.status === "error" ? 500 : 409 });
        return new Response(new Uint8Array(result.value), {
          headers: { "Content-Type": "image/png", "Cache-Control": "no-store" },
        });
      },
    });
    try {
      return await use({ url: new URL(prefix, server.url) });
    } finally {
      await server.stop(true);
    }
  });
}
