// Preserve reviewable evidence without committing generated movies or executables.
import { copyFile, mkdir, readdir } from "node:fs/promises";
export {};
const root = "docs/performance/validation";
await mkdir(root, { recursive: true });
for (const name of ["validation-frames.json", "validation-timestamps.json"])
  await copyFile(`artifacts/performance/${name}`, `${root}/${name}`);
await copyFile("artifacts/performance/quality/results.json", `${root}/gpu-quality.json`);
await mkdir(`${root}/gpu-frame-metrics`, { recursive: true });
for (const file of await readdir("artifacts/performance/quality"))
  if (file.endsWith(".log")) {
    // FFmpeg PSNR logs have trailing spaces. Normalize whitespace only in the
    // committed copy; untouched source logs remain in artifacts/performance.
    const raw = await Bun.file(`artifacts/performance/quality/${file}`).text();
    await Bun.write(`${root}/gpu-frame-metrics/${file}`, raw.replace(/[\t ]+$/gm, ""));
  }
await copyFile("artifacts/performance/memory-soak/results.json", `${root}/memory-soak.json`);
for (const name of ["intro", "typography", "gallery", "dashboard"]) {
  const destination = `${root}/${name}`;
  await mkdir(destination, { recursive: true });
  for (const file of await readdir(`artifacts/performance/visual/${name}`))
    await copyFile(`artifacts/performance/visual/${name}/${file}`, `${destination}/${file}`);
}
for (const name of ["case-11-0.png", "case-11-1.png"])
  await copyFile(`artifacts/performance/quality/${name}`, `${root}/${name}`);
