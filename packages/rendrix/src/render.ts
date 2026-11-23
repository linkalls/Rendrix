import { resolve, dirname, sep, parse, join } from "node:path";
import { readFile, rm } from "node:fs/promises";
import { pathToFileURL, fileURLToPath } from "node:url";
import type { ComponentType } from "react";
import { frameData, validateConfig, type Renderer, type VideoConfig } from "./index";
import { preparePlugins, type RendrixPlugin } from "./plugins";

export type Encoder = "auto" | "libx264" | "h264_amf" | "h264_nvenc" | "h264_qsv";
export type RenderOptions = { input: string; out: string; renderer?: Renderer; encoder?: Encoder; engine?: string; fonts?: string[]; stills?: string; frames?: number; rawFrames?: string;
  startFrame?: number; endFrame?: number; inputProps?: Record<string,unknown>; width?: number; height?: number; fps?: number; durationInFrames?: number; draftScale?: number;
  overwrite?: boolean; plugins?: readonly RendrixPlugin[]; signal?: AbortSignal; timeoutMs?: number;
  onProgress?: (progress: { completedFrames:number; totalFrames:number; compositionFrame:number; elapsedMs:number; fps:number; enginePid:number; encoderPid:number }) => void };
export async function resolveEngine(path = process.env.RENDRIX_ENGINE || "target/release/rendrix-engine") {
  const engine = resolve(path.startsWith("file:") ? fileURLToPath(path) : path);
  const candidates = process.platform === "win32" && !engine.toLowerCase().endsWith(".exe")
    ? [engine + ".exe", engine] : [engine];
  for (const candidate of candidates) if (await Bun.file(candidate).exists()) return candidate;
  throw new Error(`Engine not found: ${engine}. Run cargo build --release (add --features gpu for GPU/hybrid).`);
}
export async function render(options: RenderOptions) {
  const started = performance.now();
  const input = resolve(options.input.startsWith("file:") ? fileURLToPath(options.input) : options.input);
  const module = await import(pathToFileURL(input).href);
  const Component = module.default as ComponentType;
  if (typeof Component !== "function") throw new Error("Input must export a default React component");
  const config: VideoConfig = { ...module.config, ...(options.width===undefined?{}:{width:options.width}), ...(options.height===undefined?{}:{height:options.height}), ...(options.fps===undefined?{}:{fps:options.fps}), ...(options.durationInFrames===undefined?{}:{durationInFrames:options.durationInFrames}) };
  for (const key of ["width", "height", "fps", "durationInFrames"] as const) {
    if (config[key] === undefined) throw new Error(`Input config is missing ${key}`);
  }
  validateConfig(config);
  const startFrame=options.startFrame??0;
  if(options.frames!==undefined&&options.endFrame!==undefined)throw new Error("Use frames or endFrame, not both");
  const endFrame=options.endFrame??(options.frames===undefined?config.durationInFrames:startFrame+options.frames);
  const frames=endFrame-startFrame;
  if(!Number.isSafeInteger(startFrame)||!Number.isSafeInteger(endFrame)||startFrame<0||endFrame>config.durationInFrames||frames<=0)
    throw new Error("Frame range must be integer [start,end) inside composition duration");
  if (startFrame > 0xffffffff) throw new Error("startFrame must fit in the engine frame range");
  const draftScale=options.draftScale??1;
  if(!Number.isFinite(draftScale)||draftScale<=0||draftScale>1)throw new Error("draftScale must be >0 and <=1");
  const width=Math.max(2,Math.floor(config.width*draftScale/2)*2),height=Math.max(2,Math.floor(config.height*draftScale/2)*2);
  const timeoutMs=options.timeoutMs??120000;
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<=0)throw new Error("timeoutMs must be a positive integer");
  const out=resolve(options.out);
  if(options.overwrite===false&&await Bun.file(out).exists())throw new Error(`Output already exists: ${out}; use --overwrite`);
  options.signal?.throwIfAborted();
  const inputProps={...module.defaultProps,...options.inputProps};
  // CPU is the production default. GPU/hybrid/auto are explicit developer opt-ins.
  const renderer = options.renderer ?? "cpu";
  const authoredFonts: unknown = module.fonts ?? [];
  if (!Array.isArray(authoredFonts) || authoredFonts.some(font => typeof font !== "string")) throw new Error("Input fonts export must be an array of local paths");
  const fonts = [...new Set([...authoredFonts.map(font => font.startsWith("file:") ? fileURLToPath(font) : resolve(dirname(input), font)),
    ...(options.fonts ?? []).map(font => font.startsWith("file:") ? fileURLToPath(font) : resolve(font))])];
  if (!["auto", "cpu", "gpu", "hybrid"].includes(renderer)) throw new Error(`Unknown renderer: ${renderer}`);
  const engine = await resolveEngine(options.engine);
  // Composition plugins are intentionally opt-in. Programmatic plugins execute
  // after composition plugins, so the application can add outer overlays.
  const authoredPlugins: unknown = module.plugins ?? [];
  if (!Array.isArray(authoredPlugins)) throw new Error("Composition plugins export must be an array");
  if (options.plugins !== undefined && !Array.isArray(options.plugins))
    throw new Error("RenderOptions.plugins must be an array");
  const installedPlugins = [...authoredPlugins, ...(options.plugins ?? [])];
  const pluginSetupStarted = performance.now();
  const pipeline = installedPlugins.length ? await preparePlugins(installedPlugins, {
    input, out, config: Object.freeze({ ...config }), inputProps: Object.freeze({ ...inputProps }),
    startFrame, endFrame, renderer, signal: options.signal,
  }) : undefined;
  const plugin_setup_ms = installedPlugins.length ? performance.now() - pluginSetupStarted : 0;
  // This guard covers native spawn failures as well as the regular render path.
  let renderFailure: unknown;
  let failed = false;
  try {
  // Snapshot current values explicitly: Bun on Windows can otherwise inherit the
  // startup environment instead of later process.env updates.
  const child = Bun.spawn([engine], { env: { ...process.env }, stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  let termination: Promise<void> | undefined;
  function terminate() {
    return termination??=(async()=>{
      if(child.exitCode!==null)return;
      if(process.platform==="win32") {
        const killer=Bun.spawn(["taskkill","/PID",String(child.pid),"/T","/F"],{stdout:"ignore",stderr:"ignore"});
        await killer.exited;
      } else if(process.platform==="linux") {
        async function descendants(pid:number):Promise<void> {
          const children=await readFile(`/proc/${pid}/task/${pid}/children`,"utf8").catch(()=>"");
          for(const value of children.trim().split(/\s+/).filter(Boolean)) {
            const id=Number(value);await descendants(id);try{process.kill(id,"SIGKILL");}catch{}
          }
        }
        await descendants(child.pid);
      }
      if(child.exitCode===null)child.kill();
    })();
  }
  // Give Rust a chance to observe EOF, reap its FFmpeg child and delete
  // staging outputs before escalating to a forced process-tree kill.
  // Immediately killing both parent and encoder can orphan a zombie FFmpeg
  // process on Linux, causing intermittent PID-based cancellation failures.
  let abortGraceTimer: ReturnType<typeof setTimeout> | undefined;
  const abort=()=>{
    try { void Promise.resolve(child.stdin.end()).catch(()=>{ /* stdin may already be closed */ }); }
    catch { /* Pipe may already be closed synchronously. */ }
    abortGraceTimer=setTimeout(()=>{void terminate();},1500);
    void child.exited.finally(()=>{
      if(abortGraceTimer!==undefined)clearTimeout(abortGraceTimer);
    });
  };
  options.signal?.addEventListener("abort",abort,{once:true});
  async function* lines() {
    let pending = "";
    const decoder = new TextDecoder();
    for await (const chunk of child.stdout) {
      pending += decoder.decode(chunk, { stream: true });
      let end: number;
      while ((end = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, end); pending = pending.slice(end + 1);
        yield JSON.parse(line);
      }
    }
    if (pending.trim()) throw new Error("Incomplete engine response");
  }
  const responses = lines();
  async function next() {
    options.signal?.throwIfAborted();
    let timer:ReturnType<typeof setTimeout>|undefined;
    const {value,done}=await Promise.race([responses.next(),new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>{void terminate();reject(new Error(`Engine response exceeded ${timeoutMs}ms deadline`));},timeoutMs);
    })]).finally(()=>clearTimeout(timer));
    options.signal?.throwIfAborted();
    if (done) throw new Error(`Engine exited before completing render (exit ${await child.exited}); see diagnostics above`);
    return value;
  }
  async function send(value: unknown) { child.stdin.write(JSON.stringify(value) + "\n"); await child.stdin.flush(); }
  try {
    await send({ width, height, fps: config.fps, frames, ...(startFrame ? { start_frame: startFrame } : {}), ...(options.overwrite===false?{overwrite:false}:{}),
      renderer, encoder: options.encoder ?? "libx264", ...(fonts.length ? { fonts } : {}), out, base_url: pathToFileURL(dirname(input) + sep).href,
      raw_frames: options.rawFrames ? resolve(options.rawFrames) : null,
      stills: options.stills ? resolve(options.stills) : null });
    const ready = await next();
    if (!ready.ready) throw new Error("Engine did not acknowledge configuration");
    let js_ms = 0;
    let plugin_ms = 0;
    for (let frame = 0; frame < frames; frame++) {
      const t = performance.now();
      options.signal?.throwIfAborted();
      let data = frameData(Component, config, startFrame+frame, inputProps);
      if(draftScale!==1)data.html=data.html.replace("</head>",`<style>body{transform:scale(${width/config.width},${height/config.height});transform-origin:0 0}</style></head>`);
      js_ms += performance.now() - t;
      if (pipeline?.transformFrame) {
        // Never dispatch a plugin hook for a render without frame transformers.
        // Keep this time separate from React SSR in reproducible measurements.
        const pluginStarted = performance.now();
        const transformed = await pipeline.transformFrame({
          compositionFrame: startFrame + frame, outputFrame: frame,
          html: data.html, audio: data.audio,
        });
        data = { html: transformed.html, audio: [...transformed.audio] };
        plugin_ms += performance.now() - pluginStarted;
      }
      await send({ frame, html:data.html, ...(data.audio.length?{audio:data.audio}:{}) });
      if ((await next()).frame !== frame) throw new Error(`Invalid acknowledgement for frame ${frame}`);
      const elapsedMs=performance.now()-started;
      options.onProgress?.({completedFrames:frame+1,totalFrames:frames,compositionFrame:startFrame+frame,elapsedMs,fps:(frame+1)*1000/elapsedMs,enginePid:child.pid,encoderPid:ready.encoder_pid});
    }
    await child.stdin.end();
    const result = await next();
    if (!result.complete || await child.exited !== 0) throw new Error("Render did not complete successfully");
    const usage = child.resourceUsage();
    // Bun's Windows implementation returns bigint CPU times despite its typings.
    const engine_resources = usage ? { cpu_user_us: Number(usage.cpuTime.user),
      cpu_system_us: Number(usage.cpuTime.system), cpu_total_us: Number(usage.cpuTime.total),
      peak_rss_bytes: Number(usage.maxRSS) } : null;
    return { ...result, js_ms, plugin_ms, plugin_setup_ms, engine_resources, start_frame:startFrame, end_frame:endFrame, end_to_end_ms: performance.now() - started, out };
  } finally {
    // EOF lets Rust stop/reap FFmpeg and remove its pending output after JS errors.
    try { await child.stdin.end(); } catch { /* Pipe may already be closed. */ }
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([child.exited, new Promise<void>(resolve => {
      timer = setTimeout(() => { void terminate().finally(resolve); }, 5000);
    })]);
    clearTimeout(timer);
    await child.exited;
    await termination;
    options.signal?.removeEventListener("abort",abort);
    if(abortGraceTimer!==undefined)clearTimeout(abortGraceTimer);
    // Forced termination bypasses Rust Drop. Only remove this worker's exact
    // known pending files, after the process tree has exited; preserve finals.
    const output=parse(out);
    for(const suffix of [`${child.pid}.partial.mp4`,`${child.pid}.mux.partial.mp4`,`${child.pid}.partial.audio.f32`])
      await rm(join(output.dir,`${output.name}.${suffix}`),{force:true});
  }
  } catch (error) {
    renderFailure = error;
    failed = true;
    throw error;
  } finally {
    // Plugins release external resources only after Rust and FFmpeg are reaped.
    // Preserve BOTH causes if plugin cleanup fails after a render error.
    if (pipeline) {
      try {
        await pipeline.close();
      } catch (cleanupError) {
        if (failed) throw new AggregateError([renderFailure, cleanupError],
          "Rendrix render failed and plugin teardown also failed");
        throw cleanupError;
      }
    }
  }
}
