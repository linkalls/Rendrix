import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { frameHtml } from "../packages/rendrix/src/index";
import Scene, { config } from "./furigana-fixture";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const entry = fileURLToPath(new URL("furigana-fixture.tsx", import.meta.url));
const font = process.env.RENDRIX_JAPANESE_TEST_FONT;

test("Furigana serializes centered, stacked text without browser ruby layout", () => {
  const html = frameHtml(Scene, config, 0);
  expect(html).toContain("display:inline-flex;flex-direction:column;align-items:center");
  expect(html).toContain('aria-hidden="true"');
  expect(html).toContain("font-size:0.5em");
  expect(html).toContain("margin-bottom:8px");
  expect(html).toContain(">こくぶんじ</span><span>国分寺</span>");
  expect(html).not.toContain("<ruby");
});

async function checked(command: string[]) {
  const child = Bun.spawn(command, { stdout: "pipe", stderr: "pipe" });
  const [data, error, code] = await Promise.all([
    new Response(child.stdout).arrayBuffer(), new Response(child.stderr).text(), child.exited,
  ]);
  if (code !== 0) throw new Error(error);
  return new Uint8Array(data);
}

test.skipIf(!font || !process.env.RENDRIX_ENGINE)("CPU CLI puts reading above kanji and honors a larger gap", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-furigana-"));
  try {
    const boxes = [];
    const fontFamily = process.env.RENDRIX_JAPANESE_TEST_FAMILY || "IPA Gothic";
    for (const gap of [2, 14]) {
      const out = join(dir, `${gap}.png`);
      await checked([process.execPath, cli, "still", entry, "--renderer", "cpu", "--out", out,
        "--font", font!, "--props", JSON.stringify({ gap, font: fontFamily })]);
      const rgb = await checked([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", out,
        "-threads", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
      expect(rgb).toHaveLength(config.width * config.height * 3);
      let redBottom = -1, blueTop = config.height, redLeft = config.width, redRight = -1;
      for (let i = 0; i < rgb.length; i += 3) {
        const [r, g, b] = [rgb[i]!, rgb[i + 1]!, rgb[i + 2]!];
        const x = (i / 3) % config.width, y = Math.floor(i / 3 / config.width);
        if (r > 120 && g < 100 && b < 120) {
          redBottom = Math.max(y, redBottom);
          redLeft = Math.min(x, redLeft);
          redRight = Math.max(x, redRight);
        }
        if (x > 61 && x < 176 && r < 100 && g < 100 && b > 120) blueTop = Math.min(y, blueTop);
      }
      expect(redBottom).toBeGreaterThan(0);
      expect(redLeft).toBeGreaterThan(50);
      expect(redRight).toBeLessThan(190);
      expect(blueTop).toBeLessThan(config.height);
      expect(blueTop).toBeGreaterThan(redBottom);
      boxes.push(blueTop - redBottom);
    }
    expect(boxes[1]! - boxes[0]!).toBeGreaterThanOrEqual(10);

    const video = join(dir, "reading.mp4"), rawStills = join(dir, "stills");
    await checked([process.execPath, cli, "render", entry, "--renderer", "cpu", "--encoder", "libx264",
      "--out", video, "--stills", rawStills, "--font", font!, "--props", JSON.stringify({ gap: 14, font: fontFamily })]);
    const probe = await checked([process.env.RENDRIX_FFPROBE || "ffprobe", "-v", "error",
      "-select_streams", "v:0", "-count_frames", "-show_entries", "stream=codec_name,width,height,nb_read_frames",
      "-of", "json", video]);
    expect(JSON.parse(new TextDecoder().decode(probe)).streams).toEqual([
      { codec_name: "h264", width: config.width, height: config.height, nb_read_frames: "1" },
    ]);
    expect((await readFile(join(rawStills, "00000.png"))).equals(await readFile(join(dir, "14.png")))).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);
