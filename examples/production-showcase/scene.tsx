import type { ComponentType } from "react";
import { AbsoluteFill, Sequence, Transition, Captions, parseSrt, VideoClip, AudioClip, useCurrentFrame,
  type VideoClipProps, type AudioClipProps } from "rendrix";

export const config={width:1080,height:1920,fps:30,durationInFrames:900};
const cues=parseSrt(`1
00:00:02,000 --> 00:00:08,000
日本語と English の字幕
Native video + synchronized sound

2
00:00:08,000 --> 00:00:15,000
映像を重ねて、クロスフェード
Two clips · 30fps / 24fps

3
00:00:15,000 --> 00:00:25,000
音楽・音声・字幕をひとつに
React + Bun + Rust

4
00:00:25,000 --> 00:00:29,000
最後まで、フレームで正確に
900 frames / 30 seconds`);
export type ShowcaseProps={Video?:ComponentType<VideoClipProps>;Audio?:ComponentType<AudioClipProps>;family?:string;image?:(src:string)=>string;title?:string};
export default function Showcase({Video=VideoClip,Audio=AudioClip,family="Yu Gothic",image=src=>src,title="Rendrix / 映像制作"}:ShowcaseProps) {
  const frame=useCurrentFrame();
  return <AbsoluteFill style={{background:"#0e192e",color:"#f3f4ec",fontFamily:`'${family}',Roboto`,overflow:"hidden"}}>
    <div style={{position:"absolute",left:64,top:70,fontSize:30,color:"#85d7b4"}}>BROWSERLESS / NATIVE MOTION</div>
    <Sequence from={0} durationInFrames={100}>
      <Transition durationInFrames={100} inFrames={20} outFrames={20} effect="slide">
        <div style={{position:"absolute",left:64,top:250,fontSize:72,lineHeight:1.4}}>{title}<br/>React to finished video.</div>
      </Transition>
    </Sequence>
    <Sequence from={60} durationInFrames={360}>
      <Transition durationInFrames={360} inFrames={30} outFrames={30}>
        <Video src="./assets/clip-a.mp4" durationInFrames={360} style={{position:"absolute",left:64,top:270,width:952,height:536}}/>
      </Transition>
    </Sequence>
    <Sequence from={390} durationInFrames={360}>
      <Transition durationInFrames={360} inFrames={30} outFrames={30}>
        <Video src="./assets/clip-b.mp4" durationInFrames={360} style={{position:"absolute",left:64,top:270,width:952,height:536}}/>
      </Transition>
    </Sequence>
    <div style={{position:"absolute",left:64,top:880,fontSize:32}}>日本語 + English / {frame} / 899</div>
    {[0,1,2].map(i=><img key={i} src={image(`./assets/photo-${i}.png`)} style={{position:"absolute",left:64+i*324,top:990,width:304,height:304,opacity:0.8+0.2*Math.sin(frame/30+i),transform:`rotate(${Math.sin(frame/40+i)*3}deg)`}}/>)}
    <Captions cues={cues} animate style={{bottom:320,fontSize:42,lineHeight:1.5}}/>
    <Sequence from={750} durationInFrames={150}>
      <Transition durationInFrames={150} inFrames={20} outFrames={10} effect="scale">
        <div style={{position:"absolute",left:64,top:270,fontSize:68,lineHeight:1.5}}>つくる、動かす、届ける。<br/>Made with Rendrix.</div>
      </Transition>
    </Sequence>
    <Audio src="./assets/music.wav" durationInFrames={900} volume={f=>f<450?0.15:0.12} fadeInFrames={15} fadeOutFrames={15}/>
    <Audio src="./assets/voice.wav" durationInFrames={900} volume={0.65}/>
    <Audio src="./assets/clip-a.mp4" from={60} durationInFrames={360} volume={0.08} fadeInFrames={15} fadeOutFrames={15}/>
    <div style={{position:"absolute",left:64,top:1810,fontSize:24}}>Synthetic fixtures · CPU baseline · no Chromium</div>
    {/* Ten binary cells encode every absolute frame for decoded order validation. */}
    {Array.from({length:10},(_,bit)=><div key={bit} style={{position:"absolute",left:64+bit*28,top:1860,width:24,height:24,background:frame&(1<<bit)?"#f0f0f0":"#101010"}}/>)}
  </AbsoluteFill>;
}
