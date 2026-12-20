import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const engine = process.env.RENDRIX_ENGINE;
test.skipIf(!engine)("scoped render hides unmapped URL tokens and renders mapped waveform samples", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-remote-wave-render-"));
  try {
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    const entry = join(root, "entry.ts");
    const url = "https://example.invalid/sample.wav?token=demo-test-value";
    const map = join(root, "assets.json");
    const video = join(root, "result.mp4");
    const rgba = join(root, "result.rgba");
    const wav = Buffer.alloc(44 + 16000);
    wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28);
    wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
    wav.write("data", 36); wav.writeUInt32LE(16000, 40);
    for (let i = 44; i < wav.length; i += 2) wav.writeInt16LE(16384, i);
    await Bun.write(join(root, "音声.wav"), wav);
    await Bun.write(map, JSON.stringify({ [url]: "音声.wav" }));
    await Bun.write(entry, `import { createElement as h } from "react";
import { Composition, Solid, registerRoot } from "remotion";
import { useWindowedAudioData } from "@remotion/media-utils";
const src = ${JSON.stringify(url)};
const { audioData } = useWindowedAudioData({ src, frame: 0, fps: 8, windowInSeconds: 0.25 });
function View() {
  const nonSilent = Math.abs(audioData?.channelWaveforms[0]?.[0] ?? 0) > 0.25;
  return h(Solid, { width: 16, height: 16, color: nonSilent ? "#00ff00" : "#ff0000" });
}
registerRoot(() => h(Composition, { id: "Wave", component: View, width: 16, height: 16, fps: 8, durationInFrames: 2 }));
`);
    const run = (...args: string[]) => Bun.spawnSync([process.execPath, cli, ...args]);
    const preflight = run("check-compatibility", entry, "--asset-map", map);
    expect(preflight.exitCode).toBe(0);
    expect(JSON.parse(preflight.stdout.toString()).issues).toEqual([]);
    const render = ["render", entry, "--remotion-entry", "--composition", "Wave", "--engine", engine!,
      "--renderer", "cpu", "--out", video, "--raw-frames", rgba];
    const missing = run(...render);
    expect(missing.exitCode).not.toBe(0);
    expect(missing.stderr.toString()).toContain("Remote media URL requires a local mapping");
    expect(missing.stderr.toString() + missing.stdout.toString()).not.toContain(url);
    expect(await Bun.file(video).exists()).toBe(false);
    const mapped = run(...render, "--asset-map", map);
    if (mapped.exitCode !== 0) throw new Error(mapped.stderr.toString());
    expect(JSON.parse(mapped.stdout.toString()).probe.streams[0].nb_read_frames).toBe("2");
    const raw = new Uint8Array(await Bun.file(rgba).arrayBuffer());
    expect(raw.length).toBe(2 * 16 * 16 * 4);
    expect(Array.from(raw.slice(0, 4))).toEqual([0, 255, 0, 255]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
