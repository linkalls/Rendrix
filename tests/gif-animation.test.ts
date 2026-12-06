import { expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { render } from "../packages/rendrix/src/render";

const engine = process.env.RENDRIX_ENGINE;
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const input = fileURLToPath(new URL("./fixtures/gif-overlay.tsx", import.meta.url));

async function invoke(args: string[], env = process.env) {
  const p = Bun.spawn([process.execPath, cli, ...args], { stdout:"pipe", stderr:"pipe", env: { ...env } });
  const [out, error, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return {out, error, code};
}

function loopCount(data: Buffer): number | undefined {
  const marker = Buffer.from([0x21, 0xff, 0x0b, ...Buffer.from("NETSCAPE2.0"), 0x03, 0x01]);
  const i = data.indexOf(marker);
  if (i >= 0) return data.readUInt16LE(i + marker.length);
}

test.skipIf(!engine)("GIF output renders odd sizes, binary alpha, deliberate disposal and centisecond timing without FFmpeg", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-gif-"));
  try {
    const file = join(dir, "cut.GIF");
    const result = await invoke(["render", input, file, "--codec", "gif", "--transparent", "--renderer", "cpu",
      "--frames", "1-3", "--number-of-gif-loops", "2", "--no-overwrite"], {
      ...process.env, RENDRIX_FFMPEG: join(dir,"missing-ffmpeg"), RENDRIX_FFPROBE: join(dir,"missing-ffprobe"),
    });
    if (result.code !== 0) throw new Error(result.error);
    const meta = JSON.parse(result.out);
    expect(meta.encoder).toBe("gif");
    expect(meta.probe.streams).toEqual([{ codec_name:"gif", codec_type:"video", width:49, height:25, nb_read_frames:"3", duration:"0.1" }]);
    expect(meta.probe.number_of_gif_loops).toBe(2);
    const gif = await readFile(file);
    expect(gif.toString("ascii", 0, 6)).toBe("GIF89a");
    expect(loopCount(gif)).toBe(2);
    expect(gif.at(-1)).toBe(0x3b);

    const p = Bun.spawn([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-ignore_loop", "1", "-i", file,
      "-threads", "1", "-pix_fmt", "rgba", "-fps_mode", "passthrough", "-f", "rawvideo", "pipe:1"], { stdout:"pipe", stderr:"pipe" });
    const [bits, error, code] = await Promise.all([new Response(p.stdout).arrayBuffer(), new Response(p.stderr).text(), p.exited]);
    if (code !== 0) throw new Error(error);
    const rgba = new Uint8Array(bits);
    expect(rgba).toHaveLength(3 * 49 * 25 * 4);
    const at = (f:number,x:number,y:number) => {
      const i = ((f*25+y)*49+x)*4;
      return [...rgba.slice(i,i+4)];
    };
    expect(at(0,20,5)).toEqual([0,0,255,255]);
    expect(at(0,5,5)[3]).toBe(0);
    expect(at(1,5,5)).toEqual([255,0,0,255]);
    expect(at(1,20,5)[3]).toBe(0);
    expect(at(2,5,5)[3]).toBe(0);
    expect(at(2,40,5)).toEqual([0,255,0,255]);
    expect(at(2,5,20)[3]).toBe(0);
    const probe = Bun.spawnSync([process.env.RENDRIX_FFPROBE || "ffprobe", "-v","error","-show_entries","packet=duration_time","-of","csv=p=0",file]);
    expect(probe.exitCode).toBe(0);
    expect(probe.stdout.toString().trim().split(/\r?\n/).map(Number)).toEqual([0.03,0.04,0.03]);

    const blocked = await invoke(["render", input, file, "--no-overwrite", "--renderer", "cpu"]);
    expect(blocked.code).toBe(1);
    expect(blocked.error).toContain("Output already exists");
    expect(await readFile(file)).toEqual(gif);
    expect(await readdir(dir)).toEqual(["cut.GIF"]);
  } finally { await rm(dir,{recursive:true,force:true}); }
}, 30000);

test.skipIf(!engine)("GIF typed API distinguishes infinite playback from no replay and preserves output on failure", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-gif-api-"));
  try {
    const forever = join(dir,"loop.gif"), once = join(dir,"once.gif");
    const base = { input, renderer:"cpu" as const, frames:2 };
    await render({...base,out:forever});
    await render({...base,out:once,numberOfGifLoops:0});
    expect(loopCount(await readFile(forever))).toBe(0); // GIF extension's 0 is infinite.
    const prior = await readFile(once);
    expect(loopCount(prior)).toBeUndefined();
    await expect(render({...base,out:once,plugins:[{name:"gif-guard",transformFrame(f){
      if (f.outputFrame === 1) throw new Error("stop after one frame");
      return {html:f.html};
    }}]})).rejects.toThrow("stop after one frame");
    expect(await readFile(once)).toEqual(prior);
    expect((await readdir(dir)).sort()).toEqual(["loop.gif","once.gif"]);
  } finally { await rm(dir,{recursive:true,force:true}); }
}, 30000);

test("GIF rejects incompatible containers, soundtrack inputs and flags", async () => {
  for (const [args, error] of [
    [["render",input,"bad.mp4","--codec","gif"],"requires a .gif"],
    [["render",input,"bad.mp4","--number-of-gif-loops","1"],"requires a .gif"],
    [["render",input,"bad.gif","--number-of-gif-loops","65536"],"0 to 65535"],
    [["render",input,"bad.gif","--number-of-gif-loops","1.5"],"0 to 65535"],
    [["render",input,"bad.gif","--audio-wav","missing.wav"],"does not accept audio"],
    [["render",input,"bad.gif","--crf","18"],"does not accept video encoder"],
    [["render",input,"bad.gif","--fps","60"],"fps 1..50"],
  ] as const) {
    const r = await invoke([...args]);
    expect(r.code).toBe(1);
    expect(r.error).toContain(error);
  }
});
