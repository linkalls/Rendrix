import { resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { frameData, validateConfig, type VideoConfig } from "./index";

/** Scan synchronous component output at every frame; catches dynamic declarations.
 * Image URLs in CSS are not an exhaustive dependency inventory. */
export async function inspectComposition(path:string,inputProps:Record<string,unknown>={}) {
  const input=resolve(path.startsWith("file:")?fileURLToPath(path):path);
  const module=await import(pathToFileURL(input).href);
  const config:VideoConfig={...module.config};validateConfig(config);
  if(typeof module.default!=="function")throw new Error("Composition must export a default component");
  const dependencies=new Map<string,{kind:string;src:string;exists:boolean|null}>();
  async function add(kind:string,src:string) {
    const key=`${kind}:${src}`;if(dependencies.has(key))return;
    let exists:boolean|null=null;
    if(!src.startsWith("data:")) {
      const local=src.startsWith("file:")?fileURLToPath(src):resolve(dirname(input),src);
      exists=await Bun.file(local).exists();
    }
    dependencies.set(key,{kind,src,exists});
  }
  for(const font of module.fonts??[])await add("font",font);
  for(let frame=0;frame<config.durationInFrames;frame++) {
    const data=frameData(module.default,config,frame,{...module.defaultProps,...inputProps});
    for(const sound of data.audio)await add("audio",sound.src);
    for(const match of data.html.matchAll(/<img\b[^>]*\bsrc="([^"]*)"/g)) {
      const src=match[1].replace(/&amp;/g,"&").replace(/&quot;/g,'"').replace(/&#x27;/g,"'");
      if(src.startsWith("rendrix-video:")) {
        const request=JSON.parse(new URL(src).searchParams.get("request")!);await add("video",request.src);
      }else await add("image",src);
    }
  }
  return {input,config,dependencies:[...dependencies.values()],dependency_boundary:"All frame-evaluated VideoClip/AudioClip and img src declarations plus exported fonts; CSS URL imports are not exhaustively scanned",gpu:"experimental; CPU recommended for deterministic production",resource_limits:"4 video sources; 64MiB video PNG cache; 64MiB/16 audio sources; 512MiB audio spool"};
}
