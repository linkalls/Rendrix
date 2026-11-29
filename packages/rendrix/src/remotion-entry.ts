import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { ComponentType } from "react";
import { remotionPublicDirectory } from "./remotion-assets";

const facade = "rendrix-scoped-remotion-facade";
const runtime = "rendrix-shared-entry-runtime";
const video = "rendrix-shared-remotion-video";
const audio = "rendrix-shared-remotion-audio";
const assets = "rendrix-shared-remotion-assets";
const reactPaths = /^(?:react(?:\/jsx(?:-dev)?-runtime)?|react-dom(?:\/server)?)$/;
const outsideScope = /^(?:@remotion\/|.*\.(?:css|scss|sass|less|svg|png|jpe?g|webp|gif|mp[34]|wav|woff2?)(?:\?|$))/i;

/** Evaluate an explicitly opted-in Remotion entry with a bundle-local catalog slot. */
export async function withRemotionRoot<R>(entry: string, use: (root: ComponentType) => Promise<R> | R, publicDir?: string): Promise<R> {
  const directory = remotionPublicDirectory(entry, publicDir);
  const dir = await mkdtemp(join(tmpdir(), "rendrix-remotion-entry-"));
  try {
    const wrapper = join(dir, "entry.ts");
    // Bun's disk resolver handles absolute local paths natively, including
    // Windows drive letters. The generated import is escaped as a JS string.
    await Bun.write(wrapper, `import ${JSON.stringify(entry)}; export { requireRoot } from ${JSON.stringify(facade)};`);
    const bundle = await Bun.build({
      entrypoints: [wrapper],
      target: "bun",
      format: "esm",
      splitting: false,
      throw: false,
      plugins: [{
        name: "rendrix-scoped-remotion",
        setup(build) {
          build.onResolve({ filter: /^(?:remotion|rendrix-scoped-remotion-facade)$/ }, () => ({
            path: facade, namespace: "rendrix-remotion",
          }));
          build.onResolve({ filter: /^rendrix-shared-entry-runtime$/ }, () => ({
            path: import.meta.resolve("./index.tsx"), external: true,
          }));
          build.onResolve({ filter: /^rendrix-shared-remotion-assets$/ }, () => ({
            path: import.meta.resolve("./remotion-assets.ts"), external: true,
          }));
          build.onResolve({ filter: /^rendrix-shared-remotion-audio$/ }, () => ({
            path: import.meta.resolve("./remotion-audio.tsx"), external: true,
          }));
          build.onResolve({ filter: /^rendrix-shared-remotion-video$/ }, () => ({
            path: import.meta.resolve("./remotion-video.tsx"), external: true,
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
              export { AbsoluteFill, Composition, Folder, Freeze, Sequence, useCurrentFrame,
                useVideoConfig, interpolate, Easing, spring } from ${JSON.stringify(runtime)};
              import { createRemotionStaticFile } from ${JSON.stringify(assets)};
              export const staticFile = createRemotionStaticFile(${JSON.stringify(directory)});
              export const Img = "img";
              export { RemotionAudio as Audio } from ${JSON.stringify(audio)};
              export { RemotionVideo as Video, RemotionVideo as OffthreadVideo } from ${JSON.stringify(video)};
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
    if (!bundle.success || bundle.outputs.length !== 1) {
      const detail = bundle.logs.map(log => log.message).join("; ");
      throw new Error(`Cannot build Rendrix Remotion entry${detail ? ": " + detail : ""}`);
    }
    const file = join(dir, "entry.mjs");
    await Bun.write(file, bundle.outputs[0]!);
    const scoped = await import(pathToFileURL(file).href) as { requireRoot(): ComponentType };
    return await use(scoped.requireRoot());
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
