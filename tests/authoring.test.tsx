import { test, expect } from "bun:test";
import { Series, Loop, Transition, Captions, parseSrt, parseWebVtt, useCurrentFrame, frameHtml } from "../packages/rendrix/src/index";
const config={width:640,height:360,fps:30,durationInFrames:90};
const Local=()=> <div>frame {useCurrentFrame()}</div>;
test("Series and Loop preserve local frame semantics",()=>{
  const Scene=()=> <Series><Series.Item durationInFrames={10}><div>first</div></Series.Item><Series.Item durationInFrames={20}><Local/></Series.Item></Series>;
  expect(frameHtml(Scene,config,9)).toContain("first");
  expect(frameHtml(Scene,config,10)).toContain("frame 0");
  expect(frameHtml(Scene,config,29)).toContain("frame 19");
  expect(frameHtml(Scene,config,30)).not.toContain("frame ");
  const Repeated=()=> <Loop durationInFrames={10} times={3}><Local/></Loop>;
  expect(frameHtml(Repeated,config,24)).toContain("frame 4");
  expect(frameHtml(Repeated,config,30)).not.toContain("frame ");
});
test("SRT handles BOM/CRLF, exact exclusive ends, mixed Japanese and literal markup",()=>{
  const cues=parseSrt("\uFEFF1\r\n00:00:00,100 --> 00:00:00,200\r\n日本語 English 123\r\n<script>literal</script>\r\n");
  const Scene=()=> <Captions cues={cues} animate/>;
  expect(frameHtml(Scene,config,2)).not.toContain("日本語");
  expect(frameHtml(Scene,config,3)).toContain("日本語 English 123");
  expect(frameHtml(Scene,config,3)).toContain("&lt;script&gt;literal&lt;/script&gt;");
  expect(frameHtml(Scene,config,6)).not.toContain("日本語");
  expect(()=>parseSrt("1\n00:00:01,000 --> 00:00:00,000\nwrong")).toThrow();
  expect(()=>parseSrt("1\n00:61:00,000 --> 00:62:00,000\nwrong")).toThrow();
});
test("transitions expose deterministic fade/slide/wipe/scale",()=>{
  for(const effect of ["fade","slide","wipe","scale"] as const){
    const Scene=()=> <Transition effect={effect} durationInFrames={30} inFrames={10} outFrames={10}><Local/></Transition>;
    expect(frameHtml(Scene,config,5)).toBe(frameHtml(Scene,config,5));
    expect(frameHtml(Scene,config,30)).not.toContain("frame ");
  }
  expect(frameHtml(()=> <Transition effect="wipe" durationInFrames={30} inFrames={10}><Local/></Transition>,config,5)).toContain("width:320px");
});

test("WebVTT accepts cue IDs, comments and multiline text and flags unsupported positioning", () => {
  const cues = parseWebVtt("\uFEFFWEBVTT\r\n\r\nNOTE ignored\r\n\r\ntitle\r\n00:01.000 --> 00:00:02.500\r\n日本語\r\nsecond line");
  expect(cues).toEqual([{ startMs: 1000, endMs: 2500, text: "日本語\nsecond line" }]);
  expect(() => parseWebVtt("WEBVTT\n\n00:01.000 --> 00:02.000 line:0\ntext")).toThrow("positioning");
  expect(() => parseWebVtt("WEBVTT\n00:01.000 --> 00:02.000\ntext")).toThrow("header");
});
