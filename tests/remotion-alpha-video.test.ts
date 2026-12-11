import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
const engine = process.env.RENDRIX_ENGINE;

async function run(args: string[], env = process.env) {
  const p = Bun.spawn(args, { env, stdout:"pipe", stderr:"pipe" });
  const [bytes, error, code] = await Promise.all([new Response(p.stdout).arrayBuffer(), new Response(p.stderr).text(), p.exited]);
  if (code !== 0) throw new Error(error);
  return Buffer.from(bytes);
}
async function rgba(path: string) {
  return run([ffmpeg,"-v","error","-i",path,"-an","-pix_fmt","rgba","-threads","1","-f","rawvideo","pipe:1"]);
}

for (const [codec, lib] of [["vp9", "libvpx-vp9"], ["vp8","libvpx"]] as const) {
  test.skipIf(!engine)(`scoped OffthreadVideo can retain or discard local ${codec} alpha in the same native render`, async () => {
    const dir = await mkdtemp(join(tmpdir(),"rendrix-alpha-source-"));
    try {
      const [width,height] = [64,48], stride = width * height * 4;
      const raw = Buffer.alloc(stride * 2);
      for (let frame=0; frame<2; frame++) for (let y=0; y<height; y++) for (let x=0; x<width; x++) {
        const i = frame * stride + (y * width + x) * 4;
        raw[i + (frame === 0 ? 0 : 1)] = 255;
        raw[i+3] = x < 16 ? 0 : x < 40 ? 128 : 255;
      }
      const source = join(dir,"source.webm");
      const inputRgba = join(dir,"source.rgba");
      await Bun.write(inputRgba, raw);
      await run([ffmpeg,"-v","error","-f","rawvideo","-pixel_format","rgba","-video_size","64x48",
        "-framerate","10","-i",inputRgba,"-f","lavfi","-i","anullsrc=r=48000:cl=stereo:d=0.2",
        "-map","1:a:0","-map","0:v:0","-c:a","libopus","-threads","1","-c:v",lib,"-auto-alt-ref","0",
        ...(codec === "vp9" ? ["-lossless","1"] : ["-crf","4","-b:v","1M"]),"-pix_fmt","yuva420p",source]);
      const {streams} = JSON.parse((await run([ffprobe,"-v","error","-select_streams","v:0",
        "-show_entries","stream=index,codec_name:stream_tags=alpha_mode","-of","json",source])).toString());
      expect(streams[0]).toMatchObject({ index:1,codec_name:codec });
      expect(Object.entries(streams[0].tags).find(([k])=>k.toLowerCase()==="alpha_mode")?.[1]).toBe("1");

      const entry = join(dir,"entry.jsx");
      await Bun.write(entry,`
        import { AbsoluteFill, Composition, OffthreadVideo, registerRoot } from "remotion";
        const source = ${JSON.stringify(pathToFileURL(source).href)};
        function Scene() {
          const style = x => ({position: "absolute", left:x, top:0, width:64, height:48});
          return <AbsoluteFill style={{background:"blue"}}>
            <OffthreadVideo transparent muted src={source} style={style(0)} />
            <OffthreadVideo transparent={false} muted src={source} style={style(64)} />
            <OffthreadVideo muted src={source} style={style(128)} />
          </AbsoluteFill>;
        }
        registerRoot(() => <Composition id="Overlay" component={Scene} width={192} height={48}
          durationInFrames={2} fps={10} />);
      `);
      const invoke = (mode: "0" | "1", command: string, ...args: string[]) =>
        run([process.execPath,cli,command,entry,"Overlay","--remotion-entry","--renderer","cpu",...args],
          { ...process.env, RENDRIX_EXPERIMENT_RAW_VIDEO: mode });
      const outputWidth = width * 3, outputStride = stride * 3;
      const check = (pixels: Buffer, frame: number, color: number) => {
        const sample = (x: number, ch: number) => pixels[frame*outputStride+(24*outputWidth+x)*4+ch]!;
        // Explicit true and omitted transparency retain the original alpha.
        for (const offset of [0,128]) {
          expect(sample(offset+8,2)).toBeGreaterThan(225);
          expect(sample(offset+8,color)).toBeLessThan(25);
          expect(sample(offset+26,2)).toBeGreaterThan(85);
          expect(sample(offset+26,2)).toBeLessThan(180);
          expect(sample(offset+26,color)).toBeGreaterThan(85);
          expect(sample(offset+26,color)).toBeLessThan(180);
          expect(sample(offset+54,color)).toBeGreaterThan(225);
          expect(sample(offset+54,2)).toBeLessThan(25);
        }
        // The opaque placement shows the decoded RGB even when source alpha
        // is 0 or 128; it cannot reuse the painted translucent variant.
        for (const x of [72,90,118]) {
          expect(sample(x,color)).toBeGreaterThan(225);
          expect(sample(x,2)).toBeLessThan(25);
        }
      };
      for (const mode of ["0","1"] as const) {
        const still = join(dir,`frame-${mode}.png`), video = join(dir,`out-${mode}.mp4`);
        await invoke(mode,"still",still);
        const report = JSON.parse((await invoke(mode,"render",video,"--crf","12")).toString());
        expect(report.probe.streams[0]).toMatchObject({codec_name:"h264", width:192, height:48, nb_read_frames:"2"});
        // One indexed source and one decoder, not a second media pipeline.
        expect(report.media).toMatchObject({
          sources:1, frame_transport:mode === "1" ? "rgba" : "png", decoded_frames:2, decoder_starts:1,
        });
        const picture = await rgba(still), encoded = await rgba(video);
        expect(picture.length).toBe(outputStride);
        expect(encoded.length).toBe(outputStride*2);
        check(picture,0,0);
        check(encoded,0,0);
        check(encoded,1,1);
        const late = join(dir,`late-${mode}.png`);
        await invoke(mode,"still",late,"--frame","1");
        const latePixels = await rgba(late);
        expect(latePixels.length).toBe(outputStride);
        check(latePixels,0,1);
      }
    } finally {
      await rm(dir,{recursive:true,force:true});
    }
  }, 30_000);
}
