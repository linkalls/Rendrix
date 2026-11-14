import type { VideoConfig, Renderer } from "./index";
import type { AudioRequest } from "./media";

/**
 * A small, trusted TypeScript extension boundary around the native renderer.
 *
 * The Rust core does not know about plug-ins. Setup and teardown run once per
 * export; transformFrame is invoked only when an installed plug-in requests it.
 * This keeps optional application concerns outside the GPU/CPU hot path.
 *
 * This API is intentionally NOT a sandbox: plugins execute arbitrary Bun code
 * with the permissions of their calling process. Do not load untrusted plugins.
 */
export type PluginContext = Readonly<{
  input: string;
  out: string;
  config: Readonly<VideoConfig>;
  inputProps: Readonly<Record<string, unknown>>;
  startFrame: number;
  endFrame: number;
  renderer: Renderer;
  signal?: AbortSignal;
}>;

export type PluginFrameContent = Readonly<{
  html: string;
  audio: readonly AudioRequest[];
}>;

export type PluginFrame = PluginFrameContent & Readonly<{
  /** Absolute frame in the authored composition; unaffected by --start. */
  compositionFrame: number;
  /** Frame index in this output, beginning at zero. */
  outputFrame: number;
}>;

/** Only these two payload fields may be modified; frame timing is immutable. */
export type PluginFramePatch = Partial<PluginFrameContent>;

export interface RendrixPlugin {
  readonly name: string;
  /** Allocate external resources or precompute data once, before spawning Rust. */
  setup?(context: PluginContext): void | Promise<void>;
  /**
   * Optional, explicitly per-frame hook. Returning undefined preserves the
   * incoming payload. Patches are applied in registration order.
   */
  transformFrame?(
    frame: Readonly<PluginFrame>,
    context: PluginContext,
  ): PluginFramePatch | void | Promise<PluginFramePatch | void>;
  /** Always called in reverse order, including on cancellation and failure. */
  teardown?(context: PluginContext): void | Promise<void>;
}

export interface PreparedPlugins {
  readonly transformFrame?: (frame: PluginFrame) => Promise<PluginFrameContent>;
  close(): Promise<void>;
}

function assertPlugin(plugin: unknown, names: Set<string>): asserts plugin is RendrixPlugin {
  if (!plugin || typeof plugin !== "object" || Array.isArray(plugin)) {
    throw new Error("Each Rendrix plugin must be an object");
  }
  const value = plugin as Partial<RendrixPlugin>;
  if (typeof value.name !== "string" || !value.name.trim()) {
    throw new Error("Each Rendrix plugin requires a non-empty name");
  }
  if (names.has(value.name)) throw new Error(`Duplicate Rendrix plugin: ${value.name}`);
  for (const hook of ["setup", "transformFrame", "teardown"] as const) {
    if (value[hook] !== undefined && typeof value[hook] !== "function") {
      throw new Error(`Plugin ${value.name}: ${hook} must be a function`);
    }
  }
  names.add(value.name);
}

function applyPatch(
  pluginName: string,
  previous: PluginFrameContent,
  patch: PluginFramePatch | void,
): PluginFrameContent {
  if (patch === undefined) return previous;
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) {
    throw new Error(`Plugin ${pluginName} returned an invalid frame patch`);
  }
  // Refuse accidental frame index changes or mistyped keys instead of silently
  // changing the timing or ignoring an extension's intent.
  for (const key of Object.keys(patch)) {
    if (key !== "html" && key !== "audio") {
      throw new Error(`Plugin ${pluginName}: unknown frame patch field ${key}`);
    }
  }
  const html = patch.html ?? previous.html;
  const audio = patch.audio ?? previous.audio;
  if (typeof html !== "string" || !Array.isArray(audio) || audio.length > 64) {
    throw new Error(`Plugin ${pluginName}: frame must contain HTML and at most 64 audio declarations`);
  }
  return { html, audio };
}

/**
 * Compile a render-scoped plugin pipeline. No plugin state leaks across exports.
 * Validation finishes before any setup side effects occur.
 */
export async function preparePlugins(
  candidates: readonly unknown[],
  context: PluginContext,
): Promise<PreparedPlugins> {
  const names = new Set<string>();
  for (const plugin of candidates) assertPlugin(plugin, names);
  const plugins = candidates as readonly RendrixPlugin[];
  const started: RendrixPlugin[] = [];
  let closed = false;

  async function close() {
    if (closed) return;
    closed = true;
    const errors: unknown[] = [];
    // Reverse order mirrors nested wrappers and avoids leaking resources if
    // any individual plugin's teardown fails.
    for (const plugin of started.slice().reverse()) {
      try {
        await plugin.teardown?.(context);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, "Rendrix plugin teardown failed");
  }

  try {
    for (const plugin of plugins) {
      // Register first: a setup that partially allocates and then throws still
      // receives a teardown opportunity.
      started.push(plugin);
      await plugin.setup?.(context);
    }
  } catch (error) {
    try {
      await close();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Rendrix plugin setup and cleanup failed");
    }
    throw error;
  }

  const transformers = plugins.filter(
    (plugin): plugin is RendrixPlugin & Required<Pick<RendrixPlugin, "transformFrame">> =>
      typeof plugin.transformFrame === "function",
  );

  // No transform means no per-frame plugin iteration or async function calls.
  if (!transformers.length) return { close };
  return {
    close,
    async transformFrame(frame) {
      let current: PluginFrameContent = { html: frame.html, audio: frame.audio };
      for (const plugin of transformers) {
        const patch = await plugin.transformFrame(
          { ...frame, html: current.html, audio: current.audio },
          context,
        );
        current = applyPatch(plugin.name, current, patch);
      }
      return current;
    },
  };
}
