import "./lock";
import { mkdir, copyFile } from "node:fs/promises";
import { resolve } from "node:path";
import { cpus, totalmem, platform, arch, availableParallelism } from "node:os";
import { bundle } from "@remotion/bundler";
import { ensureBrowser, renderMedia, renderStill, selectComposition } from "@remotion/renderer";
const encoderThreads = 2;
const ffmpegOverride: Parameters<typeof renderMedia>[0]["ffmpegOverride"] = ({ type, args }) =>
  type === "stitcher" ? [...args.slice(0, -1), "-threads", String(encoderThreads), args.at(-1)!] : args;
const concurrency = Math.min(3, availableParallelism());
const output = resolve("artifacts/benchmark");
await mkdir(`${output}/public`, {recursive:true});
await copyFile("assets/Roboto.ttf",`${output}/public/Roboto.ttf`);
await copyFile("examples/mark.png",`${output}/public/mark.png`);
const runs = Number(process.env.RENDRIX_BENCH_RUNS ?? 3);
if (!Number.isSafeInteger(runs) || runs < 1) throw new Error("Invalid RENDRIX_BENCH_RUNS");
const browser = await ensureBrowser({browserExecutable:process.env.REMOTION_BROWSER}); // download/setup excluded from timings
if (!("path" in browser)) throw new Error("Remotion browser unavailable");
const bundleStart = performance.now();
const serveUrl = await bundle({ entryPoint:resolve("benchmarks/remotion.tsx"), publicDir:`${output}/public` });
const bundleMs = performance.now()-bundleStart;
const chromiumOptions = { gl:"swangle" as const };
const composition = await selectComposition({serveUrl,id:"Intro",browserExecutable:browser.path,chromiumOptions});
await renderStill({serveUrl,composition,output: `${output}/remotion-first.png`,frame:0,
  browserExecutable:browser.path,chromiumOptions});
const results: Record<string, unknown>[] = [];
const warmupChild = Bun.spawn([process.execPath,"packages/rendrix/src/cli.ts","render","examples/intro.tsx",
  "--out",`${output}/rendrix-warmup.mp4`,"--renderer","cpu"], { env:{...process.env}, stdout:"pipe",stderr:"inherit" });
const warmupMetrics = JSON.parse(await new Response(warmupChild.stdout).text());
if (await warmupChild.exited !== 0) throw new Error("Rendrix warmup failed");
const warmupErrors: string[] = [];
await renderMedia({serveUrl,composition,codec:"h264",outputLocation:`${output}/remotion-warmup.mp4`,
  browserExecutable:browser.path,chromiumOptions,concurrency,imageFormat:"png",crf:18,x264Preset:"veryfast",pixelFormat:"yuv420p",
  ffmpegOverride, onBrowserLog:log => { if(log.type === "error") warmupErrors.push(log.text); }});
if(warmupErrors.length) throw new Error(`Remotion warmup errors: ${warmupErrors.join("; ")}`);
const report = {date:new Date().toISOString(),bun:Bun.version,remotion:"4.0.547",browser:browser.path,
  hardware:{cpu:cpus()[0]?.model,logical_cpus:cpus().length,available_parallelism:availableParallelism(),mem_bytes:totalmem(),cpu_quota:await Bun.file("/sys/fs/cgroup/cpu.max").text().catch(()=>"unknown"),platform:platform(),arch:arch()},
  config:{width:1280,height:720,fps:30,frames:150,crf:18,preset:"veryfast",pixel_format:"yuv420p",remotion_concurrency:concurrency,encoder_threads:encoderThreads},
  bundle_ms:bundleMs,warmups:{rendrix: warmupMetrics, remotion:"one full export excluded"},results};
const saveReport = () => Bun.write(`${output}/results.json`,JSON.stringify(report,null,2));
await saveReport();
const order = Array.from({length:runs}, (_,i) => i % 2 ? ["remotion","rendrix"] : ["rendrix","remotion"]).flat();
for (const [index, name] of order.entries()) {
  const out = `${output}/${name}-${index}.mp4`;
  const t = performance.now();
  if (name === "rendrix") {
    // New Bun and Rust process each run, matching the public CLI boundary.
    const child = Bun.spawn([process.execPath,"packages/rendrix/src/cli.ts","render","examples/intro.tsx","--out",out,"--renderer","cpu"], {stdout:"pipe",stderr:"inherit"});
    const data = await new Response(child.stdout).text();
    if (await child.exited !== 0) throw new Error("Rendrix benchmark failed");
    results.push({name,wall_ms:performance.now()-t,metrics:JSON.parse(data)});
  } else {
    const browserErrors:string[]=[];
    const driverStart = process.cpuUsage();
    const result = await renderMedia({serveUrl,composition,codec:"h264",outputLocation:out,
      browserExecutable:browser.path,chromiumOptions,concurrency,
      imageFormat:"png",crf:18,x264Preset:"veryfast",pixelFormat:"yuv420p",
      ffmpegOverride, onBrowserLog: log => { if (log.type === "error") browserErrors.push(log.text); }
    });
    const wall_ms = performance.now()-t;
    const driverCpu = process.cpuUsage(driverStart);
    if(browserErrors.length) throw new Error(`Remotion browser errors: ${browserErrors.join("; ")}`);
    const probe = Bun.spawn(["ffprobe","-v","error","-count_frames","-select_streams","v:0","-show_entries","stream=codec_name,width,height,nb_read_frames,r_frame_rate,duration","-of","json",out],{stdout:"pipe",stderr:"inherit"});
    const metadata=JSON.parse(await new Response(probe.stdout).text());
    if (await probe.exited!==0 || metadata.streams[0].nb_read_frames!=="150" || metadata.streams[0].width!==1280 || metadata.streams[0].height!==720 || metadata.streams[0].r_frame_rate!=="30/1" || metadata.streams[0].duration!=="5.000000") throw new Error("Invalid Remotion output");
    results.push({
      name,wall_ms,render_result:result,probe:metadata,
      driver_cpu_user_us:driverCpu.user,driver_cpu_system_us:driverCpu.system,
      driver_peak_rss_bytes:process.resourceUsage().maxRSS * 1024,
      resource_boundary:"Bun driver only, excludes Chrome and FFmpeg. RSS is a process-lifetime high-water mark.",
    });
  }
  await saveReport();
  console.error(`${name} run completed: ${(performance.now()-t).toFixed(1)} ms`);
}
console.log(JSON.stringify(report,null,2));
