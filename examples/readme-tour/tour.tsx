import { AbsoluteFill, Easing, interpolate, useCurrentFrame } from "rendrix";

export const config = { width: 960, height: 540, fps: 24, durationInFrames: 360 };

const ink = "#ebf0f4";
const dim = "#a9b8c6";
const mint = "#91f2c1";
const base = "#111923";
const line = "#354652";
const chapters = [
  { label: "01 / AUTHOR", start: 0, eyebrow: "A NATIVE VIDEO RENDERER", title: "React in.\nVideo out.", summary: "Author with TSX and Bun. Render pixels in Rust, without Chromium." },
  { label: "02 / RENDER", start: 84, eyebrow: "CHOOSE THE RENDERER", title: "CPU or GPU.", summary: "Use native CPU on headless machines. Pick a GPU backend when available." },
  { label: "03 / EDIT", start: 174, eyebrow: "REVIEW AND DELIVER", title: "Cut, caption,\nexport.", summary: "Export selected frames, attach subtitles and add chapter markers." },
  { label: "04 / RUN", start: 272, eyebrow: "BUILD YOUR FIRST VIDEO", title: "Run it locally.", summary: "Bun + Rust + FFmpeg. This clip was made with Rendrix on CPU." },
] as const;

const at = (left: number, top: number) => ({ position: "absolute" as const, left, top });
const mono = (size = 15) => ({ fontFamily: "Roboto", fontSize: size, letterSpacing: 1.3 });
const command = "bun run render examples/intro.tsx " + String.fromCharCode(92);
const tag = (active: boolean) => ({
  padding: "10px 13px", borderRadius: 6, backgroundColor: active ? mint : "#212e39",
  color: active ? base : ink, ...mono(14),
});

function Preview({stage, local}: { stage: number; local: number }) {
  const draw = interpolate(local, [0, 34], [0, 1], { easing: Easing.out(Easing.cubic), extrapolateRight: "clamp" });
  return <div style={{...at(519, 125), width: 386, height: 297, backgroundColor: "#18242f", border: `1px solid ${line}`, borderRadius: 16, overflow: "hidden"}}>
    <div style={{...at(19,19), ...mono(13), color: dim}}>{["COMPOSITION / 960×540", "BACKEND / SELECT", "TIMELINE / EXCERPT", "TERMINAL / BUN"][stage]}</div>
    <div style={{...at(19,48), width: 348, height: 1, backgroundColor: line}} />
    {stage === 0 && <>
      <div style={{...at(19,64), width: 348, height: 152, backgroundColor: "#253b48", borderRadius: 9, overflow: "hidden"}}>
        <div style={{...at(29 + draw * 112,32), width: 104, height: 82, borderRadius: 14, backgroundColor: mint}}/>
        <div style={{...at(135 + draw * 72,60), width: 63, height: 51, borderRadius: 8, backgroundColor: "#fbb27b"}}/>
        <div style={{...at(13,126), color: ink, ...mono(11)}}>TSX → PIXELS</div>
      </div>
      <div style={{...at(19,230), width: 348, height: 8, borderRadius: 5, backgroundColor: line}}>
        <div style={{width: 42 + draw * 230, height: 8, borderRadius: 5, backgroundColor: mint}}/>
      </div>
      <div style={{...at(19,251), color: dim, ...mono(12)}}>FRAME-DRIVEN ANIMATION</div>
    </>}
    {stage === 1 && <>
      {["CPU", "GPU", "HYBRID"].map((label, i) => <div key={label} style={{...at(19 + i * 112,79), ...tag(i === 0)}}>{label}</div>)}
      <div style={{...at(19,148), width: 348, height: 104, padding: "15px 16px", backgroundColor: "#22323e", borderRadius: 9}}>
        <div style={{...mono(14), color: mint}}>FORCED CPU</div>
        <div style={{marginTop: 11, fontSize: 21, color: ink}}>No GPU device required.</div>
        <div style={{marginTop: 6, fontSize: 14, color: dim}}>GPU and hybrid require suitable hardware.</div>
      </div>
    </>}
    {stage === 2 && <>
      <div style={{...at(19,77), color: dim, ...mono(12)}}>SOURCE FRAMES</div>
      {Array.from({ length: 12 }, (_, i) => <div key={i} style={{...at(20 + i * 29,101), width: 23, height: 45, backgroundColor: i < 4 || i > 7 ? "#4f8a78" : "#2e3b47", borderRadius: 4}}/>)}
      {Array.from({ length: 8 }, (_, i) => <div key={i} style={{...at(20 + i * 29,175), width: 23, height: 29, backgroundColor: mint, borderRadius: 4, opacity: draw}}/>)}
      <div style={{...at(20+draw*217,91), width: 2, height: 123, backgroundColor: "#fbb27b"}}/>
      <div style={{...at(20,233), ...tag(true)}}>CC</div>
      <div style={{...at(82,233), ...tag(false)}}>CHAPTERS</div>
      <div style={{...at(218,233), ...tag(false)}}>MP4</div>
    </>}
    {stage === 3 && <>
      <div style={{...at(19,78), ...mono(15), color: mint}}>$ {command}</div>
      <div style={{...at(19,111), ...mono(13), color: ink}}>  --renderer cpu --out intro.mp4</div>
      <div style={{...at(19,172), width: 348, height: 8, backgroundColor: line, borderRadius: 8}}>
        <div style={{width: draw * 348, height: 8, backgroundColor: mint, borderRadius: 8}}/>
      </div>
      <div style={{...at(19,206), ...mono(13), color: mint}}>{draw > .99 ? "OUTPUT / intro.mp4" : "RENDERING / CPU"}</div>
    </>}
  </div>;
}

export default function RendrixTour() {
  const frame = useCurrentFrame();
  const stage = frame >= 272 ? 3 : frame >= 174 ? 2 : frame >= 84 ? 1 : 0;
  const chapter = chapters[stage]!;
  const local = frame - chapter.start;
  const rise = interpolate(local, [0, 14], [11, 0], { easing: Easing.out(Easing.cubic), extrapolateRight: "clamp" });
  return <AbsoluteFill style={{ backgroundColor: base, color: ink, fontFamily: "Roboto", overflow: "hidden" }}>
    <div style={{...at(54,39),...mono(17),color:mint}}>RENDRIX</div>
    <div style={{...at(720,43),...mono(12),color:dim}}>NATIVE FEATURE TOUR</div>
    <div style={{...at(54,76), width: 851, height: 1, backgroundColor: line}}/>
    <div style={{...at(54,144),...mono(13),color:mint}}>{chapter.eyebrow}</div>
    <div style={{...at(51,178 + rise),width: 445,fontSize: 66,lineHeight: 1.02,fontWeight: 700,whiteSpace: "pre-line"}}>{chapter.title}</div>
    <div style={{...at(55,343),width:392,fontSize: 21,lineHeight:1.33,color:dim}}>{chapter.summary}</div>
    <Preview stage={stage} local={local}/>
    <div style={{...at(54,465),width:851,height:2,backgroundColor:line}}>
      <div style={{width:851 * (frame + 1) / 360,height:2,backgroundColor:mint}}/>
    </div>
    {chapters.map(({label}, i) => <div key={label} style={{...at(54 + i * 218,487), ...mono(12), color: i === stage ? mint : dim}}>{label}</div>)}
  </AbsoluteFill>;
}
