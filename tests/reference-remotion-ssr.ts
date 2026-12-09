import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createElement as h, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { VideoConfig } from "rendrix";

const refRequire = createRequire(import.meta.url);
// Pinned Remotion's actual CJS runtime, with an explicit server-render timeline.
// This is only an oracle; the native renderer does not import these internals.
export const remotion = refRequire("remotion");
const { VideoContext } = refRequire(join(dirname(refRequire.resolve("remotion")), "use-video.js"));

export function referenceFrame(Scene: ComponentType, config: VideoConfig, frame: number) {
  const i = remotion.Internals;
  const time = { frame: { Test: frame }, isPlaying: () => false, isInsideFreeze: false, audioAndVideoTags: { current: [] } };
  const environment = { isStudio: false, isRendering: true, isClientSideRendering: false, isPlayer: false, isReadOnlyStudio: false };
  return renderToStaticMarkup(h(i.RemotionEnvironmentContext.Provider, { value: environment },
    h(i.CanUseRemotionHooksProvider, null, h(VideoContext.Provider,
      { value: { ...config, id: "Test", defaultProps: {}, props: {}, component: Scene } },
      h(i.TimelineContext.Provider, { value: time }, h(i.AbsoluteTimeContext.Provider, { value: time }, h(Scene)))))));
}
