import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
