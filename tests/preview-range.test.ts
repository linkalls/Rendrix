import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { withPreviewServer } from "rendrix/player";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const input = "tests/preview-range-fixture.tsx";
const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";

test("preview CLI rejects counts, disjoint or reversed ranges and frame ranges without audio", () => {
  for (const [flags, diagnostic] of [
    [["--frames", "10-14"], "requires --audio"],
    [["--audio", "--frames", "10"], "one contiguous range"],
    [["--audio", "--frames", "1-2,10-14"], "one contiguous range"],
    [["--audio", "--frames", "14-10"], "inclusive end"],
  ] as const) {
    const result = Bun.spawnSync([process.execPath, cli, "preview", "not-read.tsx", ...flags]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain(diagnostic);
  }
});

test("the API rejects range settings for a silent interactive preview", async () => {
  await expect(withPreviewServer({ input, startFrame: 1 }, async () => {}))
    .rejects.toThrow("Preview frame ranges require audio mode");
});

async function output(args: string[]) {
  const p = Bun.spawn(args, { stdout: "pipe", stderr: "inherit" });
  const buffer = await new Response(p.stdout).arrayBuffer();
  expect(await p.exited).toBe(0);
  return buffer;
}

async function firstLine(source: ReadableStream<Uint8Array>) {
  const reader = source.getReader();
  const decoder = new TextDecoder();
  let received = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) throw new Error("Preview CLI exited before printing its URL");
      received += decoder.decode(value, { stream: true });
      if (received.includes("\n")) return received.split("\n")[0]!.trim();
    }
  } finally {
    reader.releaseLock();
  }
}

test.skipIf(!process.env.RENDRIX_ENGINE || process.platform === "win32")(
  "audio preview CLI serves only the requested authored frames and matching sound",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-preview-range-"));
    try {
      const tone = join(dir, "tones.wav");
      await output([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1",
        "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000:duration=1",
        "-filter_complex", "[0:a][1:a]concat=n=2:v=0:a=1", "-ac", "2", "-c:a", "pcm_s16le", tone]);
      for (const [range, channel] of [["10-14", 1], ["15-", 2]] as const) {
        const processHandle = Bun.spawn([process.execPath, cli, "preview", input, "--renderer", "cpu",
          "--audio-wav", tone, "--frames", range], {
          stdout: "pipe", stderr: "inherit", signal: AbortSignal.timeout(20_000),
        });
        try {
          const url = new URL(await firstLine(processHandle.stdout));
          const page = await (await fetch(url)).text();
          const first = range === "10-14" ? 10 : 15;
          expect(page).toContain(`<input type="number" min="${first}" max="${first + 4}" step="1"`);
          expect(page).toContain(`const fps = 10, first = ${first}, last = ${first + 4};`);
          expect(page).toContain("Playback speed");
          const mp4 = join(dir, range + ".mp4");
          const response = await fetch(new URL("preview.mp4", url));
          expect(response.status).toBe(200);
          await Bun.write(mp4, response);
          const probe = JSON.parse(new TextDecoder().decode(await output([ffprobe, "-v", "error", "-show_entries",
            "stream=codec_name,start_time,nb_frames,duration", "-of", "json", mp4])));
          expect(probe.streams[0]).toMatchObject({ codec_name: "h264", start_time: "0.000000", nb_frames: "5", duration: "0.500000" });
          expect(probe.streams[1]).toMatchObject({ codec_name: "aac", start_time: "0.000000", duration: "0.500000" });
          const rgb = new Uint8Array(await output([ffmpeg, "-v", "error", "-i", mp4, "-map", "0:v:0",
            "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"]));
          const stride = 32 * 32 * 3;
          expect(rgb.length).toBe(stride * 5);
          for (let i = 0; i < 5; i++) {
            expect(rgb[i * stride + channel]!).toBeGreaterThan(235);
            expect(rgb[i * stride]!).toBeLessThan(20);
            expect(rgb[i * stride + (channel === 1 ? 2 : 1)]!).toBeLessThan(20);
          }
          const samples = new Float32Array(await output([ffmpeg, "-v", "error", "-i", mp4, "-map",
            "0:a:0", "-ac", "1", "-f", "f32le", "pipe:1"]));
          const energyAt = (frequency: number) => {
            let real = 0, imaginary = 0;
            for (let i = 2400; i < 19200; i++) {
              const angle = 2 * Math.PI * frequency * i / 48000;
              real += samples[i]! * Math.cos(angle);
              imaginary += samples[i]! * Math.sin(angle);
            }
            return Math.hypot(real, imaginary);
          };
          expect(energyAt(880)).toBeGreaterThan(10);
          expect(energyAt(880)).toBeGreaterThan(energyAt(440) * 20);
        } finally {
          processHandle.kill("SIGTERM");
          expect(await processHandle.exited).toBe(0);
        }
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 45000,
);
