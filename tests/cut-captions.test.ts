import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseSrt, parseWebVtt } from "rendrix";

const cli = resolve("packages/rendrix/src/cli.ts");
const engine = process.env.RENDRIX_ENGINE;
const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const native = Boolean(engine && Bun.spawnSync([ffmpeg, "-version"]).success);
function run(...args: string[]) {
  return Bun.spawnSync([process.execPath, cli, ...args], { stdout:"pipe",stderr:"pipe",env:process.env });
}
function success(r: ReturnType<typeof run>) {
  if (!r.success) throw new Error(r.stderr.toString());
  return r.stdout.toString();
}
async function workspace(use: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(),"rendrix-captions-cut-"));
  try { await use(dir); } finally { await rm(dir,{recursive:true,force:true}); }
}

test("cut-captions clips and rebases UTF-8 text across an omitted interval", () => workspace(async (dir) => {
  const input=join(dir,"字幕.vtt");
  await Bun.write(input, "WEBVTT\n\n00:00.900 --> 00:04.400\n推古朝\n二行目\n\n00:02.000 --> 00:03.000\n重なっていても全てカット\n\n00:04.550 --> 00:05.250\n解答\n");
  const args=["cut-captions",input,"--fps","30","--duration","150","--frames","120-,0-29"];
  const source=[{startMs:900,endMs:1000,text:"推古朝\n二行目"},
    {startMs:1000,endMs:1400,text:"推古朝\n二行目"},{startMs:1550,endMs:2000,text:"解答"}];
  expect(parseSrt(success(run(...args)))).toEqual(source);
  expect(JSON.parse(success(run(...args,"--format","json")))).toEqual({
    fps:30,frames:60,sourceRanges:[{startFrame:0,endFrameExclusive:30},{startFrame:120,endFrameExclusive:150}],cues:source,
  });
}));

test("cut-captions keeps exact NTSC boundaries and reports the frame-rate fraction", () => workspace(async dir => {
  const input = join(dir, "source.srt");
  await Bun.write(input, "1\n00:00:01,000 --> 00:00:01,001\ncut\n\n2\n00:00:01,001 --> 00:00:01,009\nfirst\n\n3\n00:00:02,001 --> 00:00:02,020\nsecond\n");
  for (const fps of ["24000/1001", "30000/1001", "60000/1001"] as const) {
    const numerator = Number(fps.split("/")[0]), secondFrames = numerator / 1000, oneFrameMs = 1001000 / numerator;
    const args = ["cut-captions", input, "--fps", fps, "--duration", String(3 * secondFrames),
      "--frames", `${secondFrames}-${secondFrames},${2 * secondFrames}-${2 * secondFrames + 1}`];
    const expected = [{startMs: 0, endMs: 8, text: "first"},
      {startMs: Math.round(oneFrameMs), endMs: Math.round(oneFrameMs + 18), text: "second"}];
    expect(parseSrt(success(run(...args)))).toEqual(expected);
    expect(JSON.parse(success(run(...args, "--format", "json")))).toMatchObject({ fps: numerator / 1001,
      frameRate: fps, frames: 3, cues: expected });
  }
  for (const invalid of ["29.97", "30000/1", "60/2", "30000/1001,24"]) {
    expect(run("cut-captions", input, "--fps", invalid, "--duration", "60", "--frames", "30").stderr.toString())
      .toContain("exact NTSC rate");
  }
}));

test("cut-captions rounds only once on the final 29 fps clock and accepts an empty output", () => workspace(async dir => {
  const input=join(dir,"sub.srt");
  await Bun.write(input,"1\n00:00:01,034 --> 00:00:01,044\na\n\n2\n00:00:01,720 --> 00:00:01,755\nb\n");
  const args=["cut-captions",input,"--fps","29","--duration","60"];
  expect(parseSrt(success(run(...args,"--frames","30-30,50-50")))).toEqual([
    {startMs:0,endMs:10,text:"a"}, // 1044 − 30000/29 rounds to 10.
    {startMs:34,endMs:65,text:"b"}, // At the exact second cut, round cumulative times only.
  ]);
  expect(success(run(...args,"--frames","0-5"))).toBe("");
  for(const [flags,error] of [
    [["--frames","0-5,5-6"],"must not overlap"],
    [["--frames","60-"],"inside the composition"],
    [["--frames","3","--format","xml"],"must be srt, vtt or json"],
    [["--frames","3","--fps","30"],"only once"],
  ] as const){
    const out=run(...args,...flags);
    expect(out.exitCode).toBe(1);
    expect(out.stdout.toString()).toBe("");
    expect(out.stderr.toString()).toContain(error);
  }
}));

test("WebVTT output preserves literal text, remains re-readable and can be empty", () => workspace(async dir => {
  const input = join(dir, "台本.srt"), sidecar = join(dir, "字幕.vtt");
  const literal = "問 <b>語</b> & > --> &lt;\n二行目";
  await Bun.write(input, "1\n00:00:00,900 --> 00:00:04,200\n" + literal + "\n");
  const args = ["cut-captions", input, "--fps", "30", "--duration", "150", "--format", "vtt"];
  const vtt = success(run(...args, "--frames", "0-29,120-149"));
  const payload = "問 &lt;b&gt;語&lt;/b&gt; &amp; &gt; --&gt; &amp;lt;\n二行目\n\n";
  expect(vtt).toBe("WEBVTT\n\n00:00:00.900 --> 00:00:01.000\n" + payload +
    "00:00:01.000 --> 00:00:01.200\n" + payload);
  const expected = [{ startMs:900, endMs:1000, text:literal }, { startMs:1000, endMs:1200, text:literal }];
  expect(parseWebVtt(vtt)).toEqual(expected);
  await Bun.write(sidecar, vtt);
  const roundTrip = success(run("cut-captions", sidecar, "--fps", "30", "--duration", "60", "--frames", "0-59", "--format", "json"));
  expect(JSON.parse(roundTrip).cues).toEqual(expected);
  expect(success(run(...args, "--frames", "0-1"))).toBe("WEBVTT\n\n");
}));

test("oversize escaped WebVTT is rejected before writing any stdout", () => workspace(async dir => {
  const input = join(dir, "short.srt");
  await Bun.write(input, "1\n00:00:00,000 --> 00:00:01,000\n" + "&".repeat(220_000));
  const out = run("cut-captions", input, "--fps", "30", "--duration", "30", "--frames", "0-29", "--format", "vtt");
  expect(out.exitCode).toBe(1);
  expect(out.stdout.toString()).toBe("");
  expect(out.stderr.toString()).toContain("exceeds 1 MiB after escaping");
}));

test.skipIf(!native)("matching render-batch cuts round-trip Japanese cues through an actual MP4", () => workspace(async dir => {
  const entry=join(dir,"lesson.tsx"), out=join(dir,"cuts"), input=join(dir,"original.srt");
  await Bun.write(entry,`
    import { Composition, useCurrentFrame } from "${resolve("packages/rendrix/src/index.tsx").replaceAll("\\","/")}";
    const Card=()=> <div style={{background:useCurrentFrame()<30?"#164":"#462",width:64,height:64}}/>;
    export const root=()=> <Composition id="Lesson" component={Card} width={64} height={64} fps={30} durationInFrames={90}/>;
  `);
  await Bun.write(input,"1\n00:00:00,040 --> 00:00:00,300\n問題\n\n\n2\n00:00:00,900\t-->  00:00:01,400\n残さない\n\n \t\n\n3\n00:00:02,160 --> 00:00:02,500\n解答\n");
  const ranges="0-11,60-77";
  const outputs=JSON.parse(success(run("render-batch",entry,"--out-dir",out,"--renderer","cpu","--muted","--frames",ranges))).outputs;
  expect(outputs[0].frames).toBe(30);
  const sidecar=join(dir,"cut.vtt"), subtitled=join(dir,"subtitled.mp4");
  await Bun.write(sidecar,success(run("cut-captions",input,"--fps","30","--duration","90","--frames",ranges,"--format","vtt")));
  success(run("add-captions",outputs[0].out,"--captions",sidecar,"--out",subtitled,"--language","jpn"));
  const read=JSON.parse(success(run("extract-captions",subtitled,"--format","json")));
  expect(read.track.language).toBe("jpn");
  expect(read.cues).toEqual([{startMs:40,endMs:300,text:"問題"},{startMs:560,endMs:900,text:"解答"}]);
}),30_000);

test("cut-captions accepts extra blank separators and spaced SubRip timing lines", () => workspace(async dir => {
  const srt = join(dir, "余白あり.srt"), vtt = join(dir, "余白あり.vtt");
  await Bun.write(srt, "1  \r\n00:00:00,150\t-->  00:00:00,800  \r\n問題\r\n二行目\r\n\r\n \t\r\n\r\n2\r\n00:00:01,150 --> 00:00:01,800\r\n解答\r\n");
  await Bun.write(vtt, "WEBVTT\n\n\n00:00.150 --> 00:00.800\n問題\n二行目\n\n \t\n\nNOTE skipped\ncomment\n\n\nanswer\n00:01.150 --> 00:01.800\n解答\n");
  for (const input of [srt, vtt]) {
    const out = success(run("cut-captions", input, "--fps", "20", "--duration", "40", "--frames", "10-39", "--format", "vtt"));
    expect(parseWebVtt(out)).toEqual([
      { startMs: 0, endMs: 300, text: "問題\n二行目" },
      { startMs: 650, endMs: 1300, text: "解答" },
    ]);
  }
}));
