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
  test.skipIf(!engine)(`scoped OffthreadVideo composites local ${codec} alpha in native still and video`, async () => {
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
        "-framerate","10","-i",inputRgba,"-an","-threads","1","-c:v",lib,"-auto-alt-ref","0",
        ...(codec === "vp9" ? ["-lossless","1"] : ["-crf","4","-b:v","1M"]),"-pix_fmt","yuva420p",source]);
      const {streams} = JSON.parse((await run([ffprobe,"-v","error","-select_streams","v:0",
        "-show_entries","stream=codec_name:stream_tags=alpha_mode","-of","json",source])).toString());
      expect(streams[0].codec_name).toBe(codec);
      expect(Object.entries(streams[0].tags).find(([k])=>k.toLowerCase()==="alpha_mode")?.[1]).toBe("1");

      const entry = join(dir,"entry.jsx");
      await Bun.write(entry,`
        import { AbsoluteFill, Composition, OffthreadVideo, registerRoot } from "remotion";
        function Scene() {
          return <AbsoluteFill style={{background:"blue"}}>
            <OffthreadVideo transparent muted src={${JSON.stringify(pathToFileURL(source).href)}} style={{width:64,height:48}} />
          </AbsoluteFill>;
        }
        registerRoot(() => <Composition id="Overlay" component={Scene} width={64} height={48}
          durationInFrames={2} fps={10} />);
      `);
      const invoke = (command: string, ...args: string[]) =>
        run([process.execPath,cli,command,entry,"Overlay","--remotion-entry","--renderer","cpu",...args]);
      const still = join(dir,"frame.png"), video = join(dir,"out.mp4");
      await invoke("still",still);
      const report = JSON.parse((await invoke("render",video,"--crf","12")).toString());
      expect(report.probe.streams[0]).toMatchObject({ codec_name:"h264",nb_read_frames:"2" });
      const check = (pixels: Buffer, frame: number, color: number) => {
        const sample = (x: number, ch: number) => pixels[frame*stride+(24*width+x)*4+ch]!;
        expect(sample(8,2)).toBeGreaterThan(225);
        expect(sample(8,color)).toBeLessThan(25);
        expect(sample(26,2)).toBeGreaterThan(85);
        expect(sample(26,2)).toBeLessThan(180);
        expect(sample(26,color)).toBeGreaterThan(85);
        expect(sample(26,color)).toBeLessThan(180);
        expect(sample(54,color)).toBeGreaterThan(225);
        expect(sample(54,2)).toBeLessThan(25);
      };
      const picture = await rgba(still), encoded = await rgba(video);
      expect(picture.length).toBe(stride);
      expect(encoded.length).toBe(stride*2);
      check(picture,0,0);
      check(encoded,0,0);
      check(encoded,1,1);
    } finally {
      await rm(dir,{recursive:true,force:true});
    }
  }, 30_000);
}
