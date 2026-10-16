// Decode each measured export once and compare all frames/PTS to its baseline.
// This is deliberately outside timed export measurements.
import "./lock";
export {};
const paths = Bun.argv.slice(2);
if (!paths.length) throw new Error("Pass paired-matrix and supplementary before/after GPU result files");
const rows: any[] = [];
for (const path of paths) {
  const report = await Bun.file(path).json();
  for (const row of report.results.filter((r:any)=>!r.warmup)) {
    rows.push({...row, workload:row.workload??report.workload??"intro", version:row.version??(path.includes("before-gpu-")?"before":"after")});
  }
}
rows.sort((a,b)=>Number(a.version!=="before")-Number(b.version!=="before") || a.run-b.run);
const references = new Map<string,{path:string; frames:string[]}>();
const results = [];
let failures = 0;
for (const row of rows) {
  const path = row.metrics.out;
  const key = `${row.workload}/${row.width}x${row.height}@${row.fps}/${row.renderer}`;
  const child = Bun.spawn([process.env.RENDRIX_FFMPEG??"ffmpeg","-v","error","-i",path,"-map","0:v:0","-f","framemd5","-"],{stdout:"pipe",stderr:"inherit"});
  const output = await new Response(child.stdout).text();
  if(await child.exited!==0) throw new Error(`Decode failed: ${path}`);
  const frames = output.split(/\r?\n/).filter(line=>line.trim()&&!line.startsWith("#"));
  if(frames.length!==row.frames) throw new Error(`Incorrect decoded count: ${path}`);
  if(!references.has(key)) {
    if(row.version!=="before") throw new Error(`Missing baseline: ${key}`);
    references.set(key,{path,frames});
  }
  const reference = references.get(key)!;
  const changed = frames.flatMap((line,index)=>line===reference.frames[index]?[]:[index]);
  failures+=Number(changed.length>0);
  results.push({key,path,version:row.version,run:row.run,frames:frames.length,reference:reference.path,
    identical:changed.length===0,changed_frames:changed,
    sequence_sha256:new Bun.CryptoHasher("sha256").update(frames.join("\n")).digest("hex")});
  console.error(`${key} ${row.version} ${row.run}: ${changed.length} changed frames`);
}
await Bun.write("artifacts/performance/validation-frames.json",JSON.stringify({date:new Date().toISOString(),
  boundary:"Every measured export, every decoded frame including DTS/PTS/duration/size/MD5; reference is first baseline export for each configuration",failures,results},null,2));
if(failures) process.exitCode=1;
