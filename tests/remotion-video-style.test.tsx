import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { frameData, VideoClip } from "../packages/rendrix/src/index";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";
import { RemotionOffthreadVideo } from "../packages/rendrix/src/remotion-video";
import { render, withPreviewSession } from "../packages/rendrix/src/render";

const config = { width: 96, height: 48, fps: 10, durationInFrames: 2 };

test("video class is on the native image and does not change the source or audio clock", () => {
  const result = (className?: string) =>
    frameData(() => <RemotionOffthreadVideo className={className} src="clip.mp4" trimBefore={3} volume={0.4}/>, config, 1);
  const styled = result('clip "cut"');
  expect(styled.html).toContain('class="clip &quot;cut&quot;"');
  expect(styled.html.replace(' class="clip &quot;cut&quot;"', "")).toBe(result().html);
  expect(styled.audio).toEqual(result().audio);
  expect(frameData(() => <VideoClip className="native-frame" src="clip.mp4" durationInFrames={2}/>, config, 0).html)
    .toContain('class="native-frame"');
});

function mediaCommand(...args: string[]) {
  const r = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", ...args]);
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  return r.stdout;
}

test.skipIf(!process.env.RENDRIX_ENGINE)("scoped video classes style native preview PNG and CPU export pixels", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-video-style-"));
  try {
    const input = join(dir, "entry.jsx"), source = join(dir, "source.mp4"), encoded = join(dir, "styled.mp4");
    const inputRaw = join(dir, "source.rgba"), exportRaw = join(dir, "styled.rgba");
    const width = 32, height = 16, page = width * height * 4;
    const rgba = Buffer.alloc(page * 2);
    rgba.fill(Buffer.from([255, 0, 0, 255]), 0, page);
    rgba.fill(Buffer.from([0, 255, 0, 255]), page);
    await Bun.write(inputRaw, rgba);
    mediaCommand("-f", "rawvideo", "-pixel_format", "rgba", "-video_size", `${width}x${height}`,
      "-framerate", "10", "-i", inputRaw, "-c:v", "libx264rgb", "-threads", "1", "-bf", "0", "-crf", "0", source);
    await Bun.write(join(dir, "scene.css"), `
      .clip {position:absolute;top:4px;width:18px;height:18px;object-fit:contain}
      .off {left:3px} .html5 {left:28px} .legacy {left:53px} .media {left:78px}
      .clip.shifted {top:20px}
    `);
    await Bun.write(input, `
      import React from "react";
      import { AbsoluteFill, Composition, Html5Video, OffthreadVideo, Video, registerRoot, staticFile, useCurrentFrame } from "remotion";
      import { Video as MediaVideo } from "@remotion/media";
      import "./scene.css";
      function Scene() {
        const src = staticFile("source.mp4");
        const shifted = useCurrentFrame() === 1 ? " shifted" : "";
        return <AbsoluteFill style={{backgroundColor:"black"}}>
          <OffthreadVideo muted src={src} className={"clip off" + shifted}/>
          <Html5Video muted src={src} className={"clip html5" + shifted} style={{left:32}}/>
          <Video muted src={src} className={"clip legacy" + shifted}/>
          <MediaVideo muted src={src} className={"clip media" + shifted}/>
        </AbsoluteFill>;
      }
      registerRoot(() => <Composition id="Styled" component={Scene} {...${JSON.stringify(config)}}/>);
    `);
    expect((await checkCompatibility(input)).issues).toEqual([]);
    const options = { input, remotionEntry: true as const, renderer: "cpu" as const, publicDir: dir, composition: "Styled" };
    const result = await render({ ...options, out: encoded, rawFrames: exportRaw });
    expect(result.media.sources).toBe(1);
    expect(result.probe.streams).toHaveLength(1);
    const frames = Buffer.from(await Bun.file(exportRaw).arrayBuffer());
    const stride = config.width * config.height * 4;
    expect(frames.length).toBe(stride * 2);
    function pixel(f: number, x: number, y: number) {
      const at = f * stride + (y * config.width + x) * 4;
      return [...frames.subarray(at, at + 4)];
    }
    for (const x of [10, 40, 60, 85]) {
      expect(pixel(0, x, 12)).toEqual([255, 0, 0, 255]);
      expect(pixel(0, x, 6)).toEqual([0, 0, 0, 255]); // letterboxing from object-fit
      expect(pixel(1, x, 12)).toEqual([0, 0, 0, 255]); // class moved the clip
      expect(pixel(1, x, 28)).toEqual([0, 255, 0, 255]);
    }
    expect(pixel(0, 29, 12)).toEqual([0, 0, 0, 255]); // inline left overrides the class
    await withPreviewSession(options, async session => {
      for (const frame of [1, 0, 1]) {
        const out = join(dir, `preview-${frame}.png`);
        await session.seek({ frame, out });
        const pixels = mediaCommand("-i", out, "-an", "-pix_fmt", "rgba", "-threads", "1", "-f", "rawvideo", "pipe:1");
        expect(pixels.equals(frames.subarray(frame * stride, (frame + 1) * stride))).toBe(true);
      }
    });
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 60_000);
