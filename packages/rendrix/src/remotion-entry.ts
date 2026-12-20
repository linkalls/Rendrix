import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { ComponentType } from "react";
import { propsObject, type InputProps } from "./compositions";
import { readRemotionAssetMap, remotionPublicDirectory } from "./remotion-assets";
import { waitForRenderOperation } from "./render-wait";

const facade = "rendrix-scoped-remotion-facade";
const runtime = "rendrix-shared-entry-runtime";
const video = "rendrix-shared-remotion-video";
const motion = "rendrix-shared-remotion-motion";
const audio = "rendrix-shared-remotion-audio";
const assets = "rendrix-shared-remotion-assets";
const reactPaths = /^(?:react(?:\/jsx(?:-dev)?-runtime)?|react-dom(?:\/server)?)$/;
const outsideScope = /^(?:@?remotion\/|.*\.(?:scss|sass|less)(?:\?|$))/i;

/** Evaluate an explicitly opted-in Remotion entry with a bundle-local catalog slot. */
export async function withRemotionRoot<R>(entry: string, use: (root: ComponentType) => Promise<R> | R,
  options: { publicDir?: string; assetMapFile?: string; inputProps?: InputProps; isRendering?: boolean; engine?: string; signal?: AbortSignal } = {},
): Promise<R> {
  options.signal?.throwIfAborted();
  const initialProps = propsObject(options.inputProps, "inputProps");
  const directory = remotionPublicDirectory(entry, options.publicDir);
  if (options.assetMapFile !== undefined &&
      (typeof options.assetMapFile !== "string" || !options.assetMapFile.trim())) {
    throw new Error("assetMapFile requires a nonempty local manifest path");
  }
  // An explicitly supplied manifest replaces the process default, even if empty.
  // The result belongs to this entry bundle; concurrent jobs share no map state.
  const manifest = options.assetMapFile ?? process.env.RENDRIX_ASSET_MAP;
  const assetMap = manifest ? readRemotionAssetMap(manifest) : {};
  const plugins: Bun.BunPlugin[] = [];
  if (process.env.RENDRIX_TAILWIND === "1") {
    let pluginPath: string;
    try {
      pluginPath = Bun.resolveSync("bun-plugin-tailwind", dirname(entry));
    } catch {
      throw new Error("RENDRIX_TAILWIND=1 requires bun-plugin-tailwind in the entry project");
    }
    const { default: tailwind } = await import(pathToFileURL(pluginPath).href) as { default: Bun.BunPlugin };
    plugins.push(tailwind);
  }
  const dir = await mkdtemp(join(tmpdir(), "rendrix-remotion-entry-"));
  let releaseEntryMedia: (() => void) | undefined;
  try {
    const wrapper = join(dir, "entry.ts");
    // Bun's disk resolver handles absolute local paths natively, including
    // Windows drive letters. The generated import is escaped as a JS string.
    await Bun.write(wrapper, `
      export { requireRoot, configure, clearEntryMedia, finishFontRegistration } from ${JSON.stringify(facade)};
      export async function loadEntry() { await import(${JSON.stringify(entry)}); }
    `);
    const bundle = await Bun.build({
      entrypoints: [wrapper],
      target: "bun",
      format: "esm",
      outdir: join(dir, "bundle"),
      publicPath: pathToFileURL(join(dir, "bundle") + sep).href,
      // Keep author-supplied characters out of generated file URL literals.
      // Bun's file loader may emit a Unicode basename incorrectly in JS.
      naming: { asset: "asset-[hash].[ext]" },
      loader: {
        ".svg": "file", ".png": "file", ".apng": "file", ".avif": "file", ".jpg": "file", ".jpeg": "file",
        ".webp": "file", ".gif": "file", ".mp4": "file", ".mov": "file",
        ".webm": "file", ".wav": "file", ".mp3": "file", ".m4a": "file",
        ".flac": "file", ".aac": "file", ".woff": "file", ".woff2": "file",
        ".ttf": "file", ".otf": "file",
      },
      splitting: false,
      throw: false,
      plugins: [...plugins, {
        name: "rendrix-scoped-remotion",
        setup(build) {
          build.onResolve({ filter: /^(?:remotion|rendrix-scoped-remotion-facade)$/ }, () => ({
            path: facade, namespace: "rendrix-remotion",
          }));
          build.onResolve({ filter: /^rendrix-shared-entry-runtime$/ }, () => ({
            path: import.meta.resolve("./index.tsx"), external: true,
          }));
          build.onResolve({ filter: /^rendrix-shared-remotion-still-image$/ }, () => ({
            path: import.meta.resolve("./remotion-still-image.ts"), external: true,
          }));
          build.onResolve({ filter: /^rendrix-shared-remotion-interpolation$/ }, () => ({
            path: import.meta.resolve("./interpolation.ts"), external: true,
          }));
          build.onResolve({ filter: /^rendrix-shared-remotion-random$/ }, () => ({
            path: import.meta.resolve("./remotion-random.ts"), external: true,
          }));
          build.onResolve({ filter: /^rendrix-shared-remotion-motion$/ }, () => ({
            path: import.meta.resolve("./remotion-spring.ts"), external: true,
          }));
          build.onResolve({ filter: /^rendrix-shared-remotion-assets$/ }, () => ({
            path: import.meta.resolve("./remotion-assets.ts"), external: true,
          }));
          build.onResolve({ filter: /^rendrix-shared-remotion-fonts$/ }, () => ({
            path: import.meta.resolve("./remotion-fonts.ts"), external: true,
          }));
          build.onResolve({ filter: /^@remotion\/fonts$/ }, () => ({
            path: "fonts", namespace: "rendrix-remotion-fonts",
          }));
          build.onLoad({ filter: /.*/, namespace: "rendrix-remotion-fonts" }, () => ({
            loader: "ts",
            contents: `export { loadFont } from ${JSON.stringify(facade)};`,
          }));
          build.onResolve({ filter: /^rendrix-shared-remotion-layout-utils$/ }, () => ({
            path: import.meta.resolve("./remotion-layout-utils.ts"), external: true,
          }));
          build.onResolve({ filter: /^@remotion\/layout-utils$/ }, () => ({
            path: "layout-utils", namespace: "rendrix-remotion-layout-utils",
          }));
          build.onLoad({ filter: /.*/, namespace: "rendrix-remotion-layout-utils" }, () => ({
            loader: "ts",
            contents: `export { measureText, fitText, fillTextBox, fitTextOnNLines } from ${JSON.stringify(facade)};`,
          }));
          build.onResolve({ filter: /^rendrix-shared-remotion-gif$/ }, () => ({
            path: import.meta.resolve("./remotion-gif.tsx"), external: true,
          }));
          build.onResolve({ filter: /^@remotion\/gif$/ }, () => ({
            path: "gif", namespace: "rendrix-remotion-gif",
          }));
          build.onLoad({ filter: /.*/, namespace: "rendrix-remotion-gif" }, () => ({
            loader: "ts",
            contents: `export { Gif, getGifDurationInSeconds } from ${JSON.stringify(facade)};`,
          }));
          build.onResolve({ filter: /^rendrix-shared-remotion-audio$/ }, () => ({
            path: import.meta.resolve("./remotion-audio.tsx"), external: true,
          }));
          build.onResolve({ filter: /^rendrix-shared-remotion-video$/ }, () => ({
            path: import.meta.resolve("./remotion-video.tsx"), external: true,
          }));
          build.onResolve({ filter: /^rendrix-shared-remotion-solid$/ }, () => ({
            path: import.meta.resolve("./remotion-solid.tsx"), external: true,
          }));
          build.onResolve({ filter: /^@remotion\/animation-utils$/ }, () => ({
            path: import.meta.resolve("./remotion-transform.ts"), external: true,
          }));
          build.onResolve({ filter: /^rendrix-shared-audio-data$/ }, () => ({
            path: import.meta.resolve("./remotion-audio-data.ts"), external: true,
          }));
          build.onResolve({ filter: /^rendrix-shared-audio-metadata$/ }, () => ({
            path: import.meta.resolve("./remotion-audio-metadata.ts"), external: true,
          }));
          build.onResolve({ filter: /^rendrix-shared-image-metadata$/ }, () => ({
            path: import.meta.resolve("./remotion-image-metadata.ts"), external: true,
          }));
          build.onResolve({ filter: /^rendrix-shared-video-metadata$/ }, () => ({
            path: import.meta.resolve("./remotion-video-metadata.ts"), external: true,
          }));
          build.onResolve({ filter: /^@remotion\/media-utils$/ }, () => ({
            path: "media-utils", namespace: "rendrix-remotion-media-utils",
          }));
          build.onLoad({ filter: /.*/, namespace: "rendrix-remotion-media-utils" }, () => ({
            loader: "ts",
            contents: `export { getAudioDurationInSeconds, getImageDimensions, getVideoMetadata, getAudioData, useAudioData, useWindowedAudioData, getWaveformPortion, visualizeAudioWaveform, createSmoothSvgPath, visualizeAudio } from ${JSON.stringify(facade)};`,
          }));
          build.onResolve({ filter: /^@remotion\/paths$/ }, () => ({
            path: import.meta.resolve("./remotion-paths.ts"), external: true,
          }));
          build.onResolve({ filter: /^@remotion\/noise$/ }, () => ({
            path: import.meta.resolve("./remotion-noise.ts"), external: true,
          }));
          build.onResolve({ filter: /^@remotion\/motion-blur$/ }, () => ({
            path: import.meta.resolve("./remotion-trail.tsx"), external: true,
          }));
          build.onResolve({ filter: /^@remotion\/rounded-text-box$/ }, () => ({
            path: import.meta.resolve("./remotion-rounded-text-box.ts"), external: true,
          }));
          build.onResolve({ filter: /^@remotion\/shapes$/ }, () => ({
            path: import.meta.resolve("./remotion-shapes.tsx"), external: true,
          }));
          build.onResolve({ filter: /^@remotion\/captions$/ }, () => ({
            path: import.meta.resolve("./remotion-captions.ts"), external: true,
          }));
          build.onResolve({ filter: /^@remotion\/transitions(?:\/(?:fade|slide|wipe|none|iris|clock-wipe))?$/ }, () => ({
            path: import.meta.resolve("./remotion-transitions.tsx"), external: true,
          }));
          build.onResolve({ filter: /^@remotion\/studio$/ }, () => ({
            path: "studio", namespace: "rendrix-remotion-studio",
          }));
          build.onLoad({ filter: /.*/, namespace: "rendrix-remotion-studio" }, () => ({
            loader: "ts",
            contents: `export { getStaticFiles } from ${JSON.stringify(facade)};`,
          }));
          build.onResolve({ filter: /^@remotion\/media$/ }, () => ({
            path: "media", namespace: "rendrix-remotion-media",
          }));
          build.onLoad({ filter: /.*/, namespace: "rendrix-remotion-media" }, () => ({
            loader: "ts",
            contents: `export { MediaAudio as Audio, Video } from ${JSON.stringify(facade)};`,
          }));
          build.onResolve({ filter: reactPaths }, ({ path }) => ({
            path: import.meta.resolve(path), external: true,
          }));
          build.onResolve({ filter: outsideScope }, ({ path }) => {
            throw new Error(`Unsupported in Rendrix Remotion entry mode: ${path}`);
          });
          build.onLoad({ filter: /.*/, namespace: "rendrix-remotion" }, () => ({
            loader: "ts",
            contents: `
              import { createElement, Fragment } from "react";
              import { Composition as NativeComposition } from ${JSON.stringify(runtime)};
              let inputProps = {};
              export function getInputProps() { return inputProps; }
              let rendering = false;
              export function getRemotionEnvironment() {
                return { isRendering: rendering, isStudio: false, isPlayer: false,
                  isReadOnlyStudio: false, isClientSideRendering: false };
              }
              export const useRemotionEnvironment = getRemotionEnvironment;
              // The native export unwinds through its existing stream cleanup
              // when authored code aborts. There is no browser or retry loop.
              export function cancelRender(reason) {
                if (typeof reason === "string") throw new Error(reason);
                if (reason instanceof Error) throw reason;
                throw new TypeError("cancelRender expects a string or Error");
              }
              let stylesheets = "";
              let assetMap = new Map();
              export function configure(css, sources, props, isRendering) {
                rendering = isRendering;
                inputProps = props;
                stylesheets = css;
                assetMap = new Map(Object.entries(sources));
              }
              function resolveSource(src) {
                if (typeof src !== "string" || !/^https?:/i.test(src)) return src;
                const file = assetMap.get(src);
                if (!file) throw new Error("Remote media URL requires a local mapping in assetMapFile / RENDRIX_ASSET_MAP. Use check-compatibility to locate literal references without logging the URL.");
                return file;
              }
              import { createLocalFontRegistry } from "rendrix-shared-remotion-fonts";
              const fontFaces = createLocalFontRegistry(${JSON.stringify(dirname(entry))}, resolveSource,
                ${JSON.stringify(dir)}, ${JSON.stringify(options.engine)});
              export const loadFont = fontFaces.loadFont;
              import { createLocalTextMeasurer } from "rendrix-shared-remotion-layout-utils";
              export const { measureText, fitText, fillTextBox, fitTextOnNLines } = createLocalTextMeasurer(fontFaces.measureFace,
                ${JSON.stringify(options.engine)});
              export function finishFontRegistration() {
                const rules = fontFaces.seal();
                if (rules) stylesheets = rules + "\\n" + stylesheets;
              }
              import { createLocalAudioDataReader } from "rendrix-shared-audio-data";
              const audioData = createLocalAudioDataReader(${JSON.stringify(dirname(entry))});
              import { createLocalGifAdapter } from "rendrix-shared-remotion-gif";
              const gifs = createLocalGifAdapter(${JSON.stringify(dirname(entry))}, ${JSON.stringify(dir)}, resolveSource,
                ${JSON.stringify(options.engine)});
              export const { Gif, AnimatedImage, getGifDurationInSeconds } = gifs;
              export function clearEntryMedia() { audioData.clear(); gifs.clear(); }
              export { getWaveformPortion, visualizeAudioWaveform, createSmoothSvgPath, visualizeAudio } from "rendrix-shared-audio-data";
              export function useAudioData(src, options) {
                return audioData.read(resolveSource(src), options, typeof src === "string" && /^https?:/i.test(src));
              }
              export function useWindowedAudioData(options) {
                const src = options?.src;
                return audioData.readWindow({ ...options, src: resolveSource(src) },
                  typeof src === "string" && /^https?:/i.test(src));
              }
              export async function getAudioData(src, options) {
                return useAudioData(src, options);
              }
              import { probeLocalAudioDuration } from "rendrix-shared-audio-metadata";
              export function getAudioDurationInSeconds(src) {
                return probeLocalAudioDuration(resolveSource(src), ${JSON.stringify(dirname(entry))});
              }
              import { probeLocalImageDimensions } from "rendrix-shared-image-metadata";
              import { probeLocalVideoMetadata } from "rendrix-shared-video-metadata";
              async function memoizedProbe(cache, probe, source) {
                let pending = cache.get(source);
                if (!pending) {
                  pending = probe(source, ${JSON.stringify(dirname(entry))});
                  if (cache.size >= 256) cache.delete(cache.keys().next().value);
                  cache.set(source, pending);
                  pending.catch(() => {
                    if (cache.get(source) === pending) cache.delete(source);
                  });
                }
                return { ...await pending };
              }
              const imageDimensions = new Map();
              export async function getImageDimensions(src) {
                return memoizedProbe(imageDimensions, probeLocalImageDimensions, resolveSource(src));
              }
              const videoMetadata = new Map();
              export async function getVideoMetadata(src) {
                const metadata = await memoizedProbe(videoMetadata, probeLocalVideoMetadata, resolveSource(src));
                return { ...metadata, isRemote: typeof src === "string" && /^https?:/i.test(src) };
              }
              function withSource(component) {
                return ({ src, ...props }) => createElement(component, { ...props, src: resolveSource(src) });
              }
              export function Composition({ component, ...props }) {
                if (!stylesheets || typeof component !== "function") {
                  return createElement(NativeComposition, { ...props, component });
                }
                function StyledScene(sceneProps) {
                  return createElement(Fragment, null,
                    createElement("style", { dangerouslySetInnerHTML: { __html: stylesheets } }),
                    createElement(component, sceneProps));
                }
                return createElement(NativeComposition, { ...props, component: StyledScene });
              }
              export function Still({ fps, durationInFrames, ...props }) {
                if (fps !== undefined || durationInFrames !== undefined) {
                  throw new Error("Still does not accept fps or durationInFrames; use Composition for explicit timing");
                }
                return createElement(Composition, { ...props, fps: 1, durationInFrames: 1 });
              }
              export { Solid } from "rendrix-shared-remotion-solid";
              export { remotionInterpolate as interpolate, interpolateColors } from "rendrix-shared-remotion-interpolation";
              export { AbsoluteFill, Artifact, Folder, Freeze, Sequence, Series, Track, Loop, useCurrentFrame, useCurrentScale, usePixelDensity,
                useRemotionVideoConfig as useVideoConfig } from ${JSON.stringify(runtime)};
              export { random } from "rendrix-shared-remotion-random";
              export { spring, measureSpring, remotionEasing as Easing } from ${JSON.stringify(motion)};
              import { createRemotionStaticFile, createRemotionStaticFiles } from ${JSON.stringify(assets)};
              export const staticFile = createRemotionStaticFile(${JSON.stringify(directory)});
              export const getStaticFiles = createRemotionStaticFiles(${JSON.stringify(directory)});
              import { createScopedAudioAdapters } from ${JSON.stringify(audio)};
              const audioAdapters = createScopedAudioAdapters(${JSON.stringify(dirname(entry))});
              import { RemotionVideo, RemotionOffthreadVideo } from ${JSON.stringify(video)};
              import { createLocalStillImageAdapter } from "rendrix-shared-remotion-still-image";
              const stillImage = createLocalStillImageAdapter(${JSON.stringify(dirname(entry))}, ${JSON.stringify(dir)});
              export function Img({ src, ...props }) {
                return createElement("img", { ...props, src: stillImage(resolveSource(src)) });
              }
              export const Audio = withSource(audioAdapters.Audio);
              export const MediaAudio = withSource(audioAdapters.MediaAudio);
              export const Video = withSource(RemotionVideo);
              export const OffthreadVideo = withSource(RemotionOffthreadVideo);
              export { Audio as Html5Audio, Video as Html5Video };
              let root: unknown;
              export function registerRoot(component: unknown) {
                if (root) throw new Error("Remotion entry called registerRoot more than once");
                if (typeof component !== "function") throw new Error("registerRoot expects a React component");
                root = component;
              }
              export function requireRoot() {
                if (typeof root !== "function") throw new Error("Remotion entry did not call registerRoot");
                return root;
              }`,
          }));
        },
      }],
    });
    // Bun's bundler must finish before the temporary directory is removed.
    options.signal?.throwIfAborted();
    const script = bundle.outputs.find(output => output.kind === "entry-point");
    if (!bundle.success || !script) {
      const detail = bundle.logs.map(log => log.message).join("; ");
      throw new Error(`Cannot build Rendrix Remotion entry${detail ? ": " + detail : ""}`);
    }
    const stylesheets = (await Promise.all(bundle.outputs
      .filter(output => output.type.startsWith("text/css"))
      .map(output => output.text()))).join("\n");
    if (/<\/style/i.test(stylesheets)) throw new Error("Stylesheets cannot contain an HTML style closing tag");
    if (/@(?:tailwind|apply|source|theme|utility|variant|custom-variant|reference)\b/i.test(stylesheets)) {
      throw new Error("Compile Tailwind CSS before importing it into Rendrix");
    }
    const scoped = await import(pathToFileURL(script.path).href) as {
      requireRoot(): ComponentType;
      clearEntryMedia(): void;
      configure(css: string, sources: Record<string, string>, inputProps: InputProps, isRendering: boolean): void;
      loadEntry(): Promise<void>;
      finishFontRegistration(): void;
    };
    // Configure the isolated facade before authored top-level code runs.
    releaseEntryMedia = scoped.clearEntryMedia;
    scoped.configure(stylesheets, assetMap, initialProps, options.isRendering === true);
    await waitForRenderOperation(() => scoped.loadEntry(), undefined, "Remotion entry", options.signal);
    options.signal?.throwIfAborted();
    scoped.finishFontRegistration();
    return await use(scoped.requireRoot());
  } finally {
    releaseEntryMedia?.();
    await rm(dir, { recursive: true, force: true });
  }
}
