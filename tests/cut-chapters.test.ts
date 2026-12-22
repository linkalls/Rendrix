import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { retimeChapters } from "rendrix/render";

const cli = resolve("packages/rendrix/src/cli.ts");
const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const chapter = (startMs: number, title: string) => ({ startMs, title });
const content = [chapter(0, "前半"), chapter(1000, "同じ題"), chapter(2000, "消える章"),
  chapter(3000, "同じ題"), chapter(4500, "解答 #1")];
function run(...args: string[]) {
  return Bun.spawnSync([process.execPath, cli, ...args], { stdout:"pipe", stderr:"pipe", env:process.env });
}
function success(r: ReturnType<typeof run>) {
  if (!r.success) throw new Error(r.stderr.toString());
  return r.stdout.toString();
}
async function workspace(use: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(),"rendrix-chapter-cut-"));
  try { await use(dir); } finally { await rm(dir,{recursive:true,force:true}); }
}

test("cut-chapters inherits the chapter active at a splice point and drops skipped chapters", () => workspace(async dir => {
  const input=join(dir,"日本語.json");
  await Bun.write(input,JSON.stringify(content));
  const args=["cut-chapters",input,"--fps","30","--duration","150"];
  expect(JSON.parse(success(run(...args,"--frames","120-,30-44,47-59")))).toEqual([
    chapter(0,"同じ題"), chapter(933,"同じ題"), chapter(1433,"解答 #1"),
  ]);
  expect(JSON.parse(success(run(...args,"--frames","90-93")))).toEqual([chapter(0,"同じ題")]);
  for (const [flags,error] of [
    [["--frames","0-10,10-20"],"must not overlap"],
    [["--frames","150-"],"inside the composition"],
    [["--frames","1","--format","json"],"always writes JSON"],
    [["--frames","1","--fps","29"],"only once"],
  ] as const) {
    const result=run(...args,...flags);
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toBe("");
    expect(result.stderr.toString()).toContain(error);
  }
}));

test("cut-chapters inherits and rebases titles on an exact NTSC frame clock", () => workspace(async dir => {
  const input = join(dir, "source.json");
  const chapters = [chapter(0,"before"), chapter(1000,"not retained"), chapter(1001,"first"),
    chapter(2001,"second"), chapter(2020,"third")];
  await Bun.write(input, JSON.stringify(chapters));
  for (const fps of ["24000/1001", "30000/1001", "60000/1001"] as const) {
    const numerator = Number(fps.split("/")[0]), f = numerator / 1000, oneFrameMs = 1001000 / numerator;
    const expected = [chapter(0,"first"), chapter(Math.round(oneFrameMs),"second"),
      chapter(Math.round(oneFrameMs + 18),"third")];
    const out = success(run("cut-chapters", input, "--fps", fps, "--duration", String(3*f), "--frames", `${f}-${f},${2*f}-${2*f+1}`));
    expect(JSON.parse(out)).toEqual(expected);
    expect(retimeChapters(chapters, {fps, durationInFrames: 3*f,
      frameRanges: [{startFrame:f,endFrame:f+1}, {startFrame:2*f,endFrame:2*f+2}]})).toEqual(expected);
  }
}));

test("chapter cuts round once even on an irregular millisecond clock", () => {
  const options = { fps:29, durationInFrames:90, frameRanges:[{startFrame:28,endFrame:31},{startFrame:57,endFrame:60}] };
  expect(retimeChapters([chapter(0,"first"),chapter(1000,"second"),chapter(2000,"third")],options))
    .toEqual([chapter(0,"first"),chapter(34,"second"),chapter(138,"third")]);
  expect(retimeChapters([],options)).toEqual([]);
  expect(() => retimeChapters([chapter(2,"missing initial marker")],options)).toThrow("begin at 0");
  expect(() => retimeChapters([chapter(0,"first"),chapter(3103,"beyond")],options)).toThrow("before the end");
});

test.skipIf(!process.env.RENDRIX_ENGINE || !Bun.spawnSync([ffmpeg,"-version"]).success)(
  "chapter cuts attach exact Japanese titles to actual render-batch MP4 without extending it", () => workspace(async dir => {
    const entry=join(dir,"lesson.tsx"), out=join(dir,"cuts"), input=join(dir,"original.json");
    await Bun.write(entry,`
      import { Composition, useCurrentFrame } from "${resolve("packages/rendrix/src/index.tsx").replaceAll("\\","/")}";
      const Card=()=> <div style={{background:useCurrentFrame()<30?"#164":"#462",width:64,height:64}}/>;
      export const root=()=> <Composition id="Lesson" component={Card} width={64} height={64} fps={30} durationInFrames={90}/>;
    `);
    await Bun.write(input,JSON.stringify([chapter(0,"飛鳥"),chapter(900,"省く"),chapter(2000,"天平"),chapter(2450,"根拠 #1")]));
    const ranges="0-11,60-77";
    const results=JSON.parse(success(run("render-batch",entry,"--out-dir",out,"--renderer","cpu","--muted","--frames",ranges))).outputs;
    expect(results[0].frames).toBe(30);
    const manifest=join(dir,"cut.json"), target=join(dir,"with-chapters.mp4");
    await Bun.write(manifest,success(run("cut-chapters",input,"--fps","30","--duration","90","--frames",ranges)));
    success(run("set-chapters",results[0].out,"--chapters",manifest,"--out",target));
    expect(JSON.parse(success(run("extract-chapters",target)))).toEqual([
      chapter(0,"飛鳥"),chapter(400,"天平"),chapter(850,"根拠 #1"),
    ]);
  }),30_000);
