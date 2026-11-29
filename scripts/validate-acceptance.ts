import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { resolveEngine } from "../packages/rendrix/src/render.ts";

const output = resolve("artifacts/local-validation");
const engine = await resolveEngine();
await mkdir(output, { recursive: true });
const env: Record<string, string | undefined> = { ...process.env, RENDRIX_ENGINE: engine, VK_DRIVER_FILES: "/nonexistent/no-gpu.json" };
const bun = process.execPath;
async function run(command: string[], environment = env) {
  console.log(command.join(" "));
  const proc = Bun.spawn(command, { env: environment, stdout: "inherit", stderr: "inherit" });
  const exit = await proc.exited;
  if (exit !== 0) throw new Error(`${command.join(" ")} exited ${exit}`);
}

await run([process.env.RENDRIX_FFMPEG || "ffmpeg", "-version"]);
await run([process.env.RENDRIX_FFPROBE || "ffprobe", "-version"]);
await run([bun, "test", "tests/media-acceptance/analyzers.test.ts"]);
const fontUrl = "https://raw.githubusercontent.com/notofonts/noto-cjk/f8d157532fbfaeda587e826d4cd5b21a49186f7c/Sans/OTF/Japanese/NotoSansCJKjp-Regular.otf";
const font = Bun.file(process.env.RENDRIX_JAPANESE_FONT || resolve(output, "NotoSansCJKjp-Regular.otf"));
if (!await font.exists() && !process.env.RENDRIX_JAPANESE_FONT) {
  const response = await fetch(fontUrl);
  if (!response.ok) throw new Error(`Japanese font fixture download failed: HTTP ${response.status}`);
  await Bun.write(font, response);
}
const hash = Bun.spawnSync(["git", "hash-object", "--no-filters", font.name!]);
if (hash.exitCode !== 0 || hash.stdout.toString().trim() !== "f56224957fb13a81b4c14bac34f2f058a017f9fb") {
  throw new Error("Unexpected Japanese acceptance font bytes");
}
await run([bun, "tests/media-acceptance/jp-sync-ci.mjs"], {
  ...env, RENDRIX_JAPANESE_FONT: resolve(font.name!), RENDRIX_CAPTION_DIAGNOSTICS: resolve(output, "captions"),
});
await run([bun, "run", "render", "examples/intro.tsx", "--renderer", "cpu", "--out", resolve(output, "intro.mp4")]);
const chrome = process.env.CHROME_BIN || Bun.which("google-chrome") || Bun.which("chromium");
if (chrome) {
  const browserEnv = { ...env, CHROME_BIN: chrome };
  await run([bun, "tests/browser/browser-player-ci.ts"], browserEnv);
  await run([bun, "tests/browser/native-browser-ci.ts"], browserEnv);
} else {
  console.log("SKIP browser fixtures: set CHROME_BIN to an installed Chrome or Chromium executable.");
}
