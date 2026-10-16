import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { generateAssets } from "../../benchmarks/generate-assets";
export const assets=resolve(import.meta.dir,"assets");
export async function generateShowcaseAssets() {
  await mkdir(assets,{recursive:true});
  await generateAssets(assets);
  const ffmpeg=process.env.RENDRIX_FFMPEG??"ffmpeg";
  async function run(args:string[],raw?:Uint8Array) {
    const child=Bun.spawn([ffmpeg,...args],{stdin:raw?"pipe":"ignore",stdout:"ignore",stderr:"pipe"});
    const errors=new Response(child.stderr).text();
    if(raw){child.stdin!.write(raw);await child.stdin!.end();}
    if(await child.exited!==0)throw new Error(await errors);await errors;
  }
  // Two distinct source frame rates; A contains an explicit source audio stream.
  await run(["-v","error","-y","-f","lavfi","-i","testsrc2=size=640x360:rate=30:duration=12","-f","lavfi","-i","sine=frequency=880:sample_rate=48000:duration=12",
    "-c:v","libx264","-preset","veryfast","-crf","18","-pix_fmt","yuv420p","-threads","2","-c:a","aac",resolve(assets,"clip-a.mp4")]);
  await run(["-v","error","-y","-f","lavfi","-i","testsrc2=size=640x360:rate=24:duration=12","-vf","hflip,hue=h=60",
    "-c:v","libx264","-preset","veryfast","-crf","18","-pix_fmt","yuv420p","-threads","2",resolve(assets,"clip-b.mp4")]);
  const rate=44100;
  for(const name of ["music","voice"]){
    const data=new Float32Array(rate*30);
    for(let n=0;n<data.length;n++) {
      const t=n/rate;
      if(name==="music") {
        const sync=(t>=29.5&&t<29.56)?0.8*Math.sin(2*Math.PI*1000*t):0;
        data[n]=sync+0.025*(Math.sin(2*Math.PI*220*t)+Math.sin(2*Math.PI*330*t));
      }else{
        // Deterministic synthetic vowel/formant fixture, not recorded speech.
        const gate=(t>=3&&t<5)||(t>=10&&t<12)||(t>=20&&t<22);
        const envelope=gate?Math.sin(Math.PI*(t%1))**2:0;
        data[n]=envelope*0.09*(Math.sin(2*Math.PI*150*t)+Math.sin(2*Math.PI*750*t)+0.5*Math.sin(2*Math.PI*1200*t));
      }
    }
    await run(["-v","error","-y","-f","f32le","-ar",String(rate),"-ac","1","-i","pipe:0","-c:a","pcm_s16le",resolve(assets,`${name}.wav`)],new Uint8Array(data.buffer));
  }
}
if(import.meta.main)await generateShowcaseAssets();
