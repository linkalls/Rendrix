import { createContext, useContext, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { waitForRenderOperation } from "./render-wait.ts";
import { validateConfig, type VideoConfig } from "./index";

export type InputProps = Record<string, unknown>;
const nativeDefaultCodecs = [
  "h264", "h264-mkv", "h264-ts", "h265", "av1", "vp8", "vp9", "prores", "gif", "wav", "mp3", "aac",
] as const;
export type NativeDefaultCodec = typeof nativeDefaultCodecs[number];
function isNativeDefaultCodec(value: unknown): value is NativeDefaultCodec {
  return nativeDefaultCodecs.some(codec => codec === value);
}
export const proResProfiles = ["proxy", "light", "standard", "hq", "4444", "4444-xq"] as const;
export type ProResProfile = typeof proResProfiles[number];
export function isProResProfile(value: unknown): value is ProResProfile {
  return proResProfiles.some(profile => profile === value);
}
const nativePixelFormats = [
  "yuv420p", "yuva420p", "yuv422p", "yuv444p", "yuv420p10le", "yuv422p10le", "yuv444p10le", "yuva444p10le",
] as const;
export type NativePixelFormat = typeof nativePixelFormats[number];
function isNativePixelFormat(value: unknown): value is NativePixelFormat {
  return nativePixelFormats.some(format => format === value);
}
type DefaultVideoImageFormat = "png" | "jpeg" | "none";
export type CompositionInfo = VideoConfig & {
  defaultVideoImageFormat?: DefaultVideoImageFormat;
  id: string; folder: string[]; defaultSampleRate?: 44100 | 48000; defaultCodec?: NativeDefaultCodec; defaultProResProfile?: ProResProfile; defaultPixelFormat?: NativePixelFormat; defaultOutName?: string;
};
type MetadataResult<P extends object> = Partial<VideoConfig> & {
  defaultVideoImageFormat?: DefaultVideoImageFormat | null;
  props?: P; defaultSampleRate?: number | null; defaultCodec?: NativeDefaultCodec; defaultProResProfile?: ProResProfile | null; defaultPixelFormat?: NativePixelFormat | null; defaultOutName?: string | null;
};
export type CalculateMetadata<P extends object = InputProps> = (args: {
  defaultProps: P;
  props: P;
  abortSignal: AbortSignal;
  compositionId: string;
  isRendering: boolean;
}) => MetadataResult<P> | Promise<MetadataResult<P>>;
type Entry = {
  info: Partial<VideoConfig> & Pick<CompositionInfo, "id" | "folder">;
  defaults: InputProps;
  component: ComponentType<InputProps>;
  calculateMetadata?: CalculateMetadata;
};
const Catalog = createContext<{ entries: Map<string, Entry>; folder: string[] } | null>(null);

function useCatalog() {
  const state = useContext(Catalog);
  if (!state) throw new Error("Composition and Folder must be inside the Rendrix root catalog");
  return state;
}
export function propsObject(value: unknown, name: string): InputProps {
  if (value === undefined) return {};
  if (value === null || typeof value !== "object" || Array.isArray(value)
      || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    throw new Error(name + " must be a plain object");
  }
  return { ...value } as InputProps;
}
type CompositionProps<P extends object> = { id: string; component: ComponentType<P>; defaultProps?: P } &
  ((VideoConfig & { calculateMetadata?: undefined }) | (Partial<VideoConfig> & { calculateMetadata: CalculateMetadata<P> }));

export function Composition<P extends object = InputProps>({ id, width, height, fps, durationInFrames, component, defaultProps, calculateMetadata, ...unsupported }: CompositionProps<P>) {
  const { entries, folder } = useCatalog();
  if (Object.keys(unsupported).length) throw new Error("Unsupported composition fields: " + Object.keys(unsupported).join(", "));
  if (typeof id !== "string" || !/^[A-Za-z0-9-]+$/.test(id)) throw new Error("Composition id must contain only letters, digits, or hyphens");
  if (entries.has(id)) throw new Error("Duplicate composition id: " + id);
  if (typeof component !== "function") throw new Error("Composition " + id + " requires a React component");
  const info = { id, width, height, fps, durationInFrames, folder: [...folder] };
  if (calculateMetadata !== undefined && typeof calculateMetadata !== "function") {
    throw new Error("Composition " + id + " requires calculateMetadata to be a function");
  }
  if (!calculateMetadata) validateConfig({ width, height, fps, durationInFrames } as VideoConfig, false);
  entries.set(id, { info, defaults: propsObject(defaultProps, "defaultProps"),
    component: component as unknown as ComponentType<InputProps>,
    calculateMetadata: calculateMetadata as unknown as CalculateMetadata | undefined });
  return null;
}
export function Folder({ name, children }: { name: string; children?: ReactNode }) {
  const { entries, folder } = useCatalog();
  if (typeof name !== "string" || !/^[A-Za-z0-9-]+$/.test(name)) throw new Error("Folder name must contain only letters, digits, or hyphens");
  return <Catalog.Provider value={{ entries, folder: [...folder, name] }}>{children}</Catalog.Provider>;
}
export function discoverRoot(Root: ComponentType) {
  const entries = new Map<string, Entry>();
  renderToStaticMarkup(<Catalog.Provider value={{ entries, folder: [] }}><Root /></Catalog.Provider>);
  if (!entries.size) throw new Error("Rendrix root did not declare any compositions");
  return entries;
}
export function validateMetadataTimeout(timeoutMs?: number) {
  if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647)) {
    throw new Error("metadataTimeoutMs must be an integer from 1 to 2147483647");
  }
}

async function waitForMetadata<T>(
  work: (abortSignal: AbortSignal) => T | Promise<T>, signal?: AbortSignal, timeoutMs?: number,
) {
  if (timeoutMs === undefined) {
    return waitForRenderOperation(async () => work(signal ?? new AbortController().signal),
      undefined, "calculateMetadata", signal);
  }
  const deadline = new AbortController();
  const combined = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
  const timer = setTimeout(() => deadline.abort(new Error(`Render timed out waiting for calculateMetadata after ${timeoutMs} ms`)), timeoutMs);
  try {
    return await waitForRenderOperation(async () => work(combined), undefined, "calculateMetadata", combined);
  } finally {
    clearTimeout(timer);
  }
}

/** Resolve an entry from a discovered catalog without evaluating the root again. */
export async function resolveEntry(entry: Entry, isRendering: boolean, inputProps?: InputProps, signal?: AbortSignal, timeoutMs?: number) {
  signal?.throwIfAborted();
  let props = { ...entry.defaults, ...propsObject(inputProps, "inputProps") };
  let { id, folder, width, height, fps, durationInFrames } = entry.info;
  let defaultSampleRate: CompositionInfo["defaultSampleRate"];
  let defaultCodec: NativeDefaultCodec | undefined;
  let defaultProResProfile: ProResProfile | undefined;
  let defaultPixelFormat: NativePixelFormat | undefined;
  let defaultOutName: string | undefined;
  let defaultVideoImageFormat: DefaultVideoImageFormat | undefined;
  const calculate = entry.calculateMetadata;
  if (calculate) {
    const result = await waitForMetadata(abortSignal => calculate({ defaultProps: { ...entry.defaults },
      props: { ...props }, compositionId: id, abortSignal, isRendering }), signal, timeoutMs);
    signal?.throwIfAborted();
    if (result === undefined) throw new Error("calculateMetadata result must be a plain object");
    const raw = propsObject(result, "calculateMetadata result");
    const { width: w, height: h, fps: f, durationInFrames: d, props: newProps, defaultSampleRate: rate, defaultCodec: codec, defaultProResProfile: profile, defaultPixelFormat: pixelFormat, defaultOutName: outName, defaultVideoImageFormat: imageFormat, ...unsupported } = raw;
    if (Object.keys(unsupported).length) throw new Error("Unsupported calculateMetadata fields: " + Object.keys(unsupported).join(", "));
    // Only undefined defers to the declaration. Null or wrong types fail in validateConfig.
    if (w !== undefined) width = w as number;
    if (h !== undefined) height = h as number;
    if (f !== undefined) fps = f as number;
    if (d !== undefined) durationInFrames = d as number;
    if (newProps !== undefined) props = propsObject(newProps, "calculateMetadata props");
    if (rate != null) {
      if (rate !== 44100 && rate !== 48000) throw new Error("calculateMetadata defaultSampleRate requires 44100 or 48000 Hz");
      defaultSampleRate = rate;
    }
    if (codec !== undefined) {
      if (!isNativeDefaultCodec(codec)) {
        throw new Error("calculateMetadata defaultCodec must be one of " + nativeDefaultCodecs.join(", "));
      }
      defaultCodec = codec;
    }
    if (profile != null) {
      if (!isProResProfile(profile)) throw new Error("calculateMetadata defaultProResProfile must be one of " + proResProfiles.join(", "));
      defaultProResProfile = profile;
    }
    if (pixelFormat != null) {
      if (!isNativePixelFormat(pixelFormat)) throw new Error("calculateMetadata defaultPixelFormat must be one of " + nativePixelFormats.join(", "));
      defaultPixelFormat = pixelFormat;
    }
    if (imageFormat != null) {
      if (imageFormat !== "png" && imageFormat !== "jpeg" && imageFormat !== "none") {
        throw new Error("calculateMetadata defaultVideoImageFormat must be png, jpeg or none");
      }
      defaultVideoImageFormat = imageFormat;
    }
    if (outName != null) {
      if (typeof outName !== "string") throw new Error("calculateMetadata defaultOutName must be a string");
      defaultOutName = outName;
    }
  }
  const config = { width, height, fps, durationInFrames } as VideoConfig;
  validateConfig(config, false);
  const info: CompositionInfo = { id, folder, ...config,
    ...(defaultSampleRate === undefined ? {} : { defaultSampleRate }),
    ...(defaultCodec === undefined ? {} : { defaultCodec }),
    ...(defaultProResProfile === undefined ? {} : { defaultProResProfile }),
    ...(defaultPixelFormat === undefined ? {} : { defaultPixelFormat }),
    ...(defaultOutName === undefined ? {} : { defaultOutName }),
    ...(defaultVideoImageFormat === undefined ? {} : { defaultVideoImageFormat }) };
  return { info, component: entry.component, props };
}

export async function listRoot(Root: ComponentType, inputProps?: InputProps, signal?: AbortSignal, timeoutMs?: number) {
  signal?.throwIfAborted();
  const result: CompositionInfo[] = [];
  for (const entry of discoverRoot(Root).values()) result.push((await resolveEntry(entry, false, inputProps, signal, timeoutMs)).info);
  return result;
}

/** Enumerate metadata in export mode without rendering a frame. */
export async function listResolvedRoot(Root: ComponentType, inputProps?: InputProps, signal?: AbortSignal,
  timeoutMs?: number, id?: string) {
  signal?.throwIfAborted();
  const entries = discoverRoot(Root);
  const selected = id === undefined ? undefined : entries.get(id);
  if (id !== undefined && selected === undefined) throw new Error("Unknown composition: " + id);
  const result: (CompositionInfo & { props: InputProps; defaultProps: InputProps })[] = [];
  for (const entry of selected ? [selected] : entries.values()) {
    const { info, props } = await resolveEntry(entry, true, inputProps, signal, timeoutMs);
    result.push({ ...info, props, defaultProps: { ...entry.defaults } });
  }
  return result;
}

export async function selectRoot(Root: ComponentType, id: string | undefined, inputProps: InputProps | undefined, signal?: AbortSignal, timeoutMs?: number) {
  signal?.throwIfAborted();
  const entries = discoverRoot(Root);
  const entry = id === undefined && entries.size === 1 ? entries.values().next().value : id === undefined ? undefined : entries.get(id);
  if (!entry) throw new Error(id === undefined ? "Choose a composition: " + [...entries.keys()].join(", ") : "Unknown composition: " + id);
  return resolveEntry(entry, true, inputProps, signal, timeoutMs);
}
