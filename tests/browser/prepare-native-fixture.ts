// Staged under tests/browser once the DOM widget is merged.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { render, withPreviewSession } from "../../packages/rendrix/src/render.ts";

const fixtureScene = `
import React from "react";
import { AbsoluteFill, Composition, Img, Sequence, registerRoot, staticFile, useCurrentFrame } from "remotion";
function Frame({accent}) {
  const frame = useCurrentFrame();
  return <AbsoluteFill style={{backgroundColor: frame % 2 ? "#ff9900" : accent}}>
    <Img src={staticFile("badge.png")} width={8} height={8} style={{display:"block"}}/>
  </AbsoluteFill>;
}
function Intro(props) { return <AbsoluteFill style={{backgroundColor:"#331199"}}>
  <Sequence from={2} durationInFrames={3} layout="none"><Frame {...props}/></Sequence>
</AbsoluteFill>; }
registerRoot(() => <Composition id="Proof" component={Intro} width={64} height={48} fps={12}
  durationInFrames={7} defaultProps={{accent:"#ff0000"}}
  calculateMetadata={async({props})=>({width:80,durationInFrames:6,props})} />);`;

const badge = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGNk+M/wn4GBgYGJAQoAHhgCAu/QjeYAAAAASUVORK5CYII=";
export async function nativeFrameFixture() {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-native-browser-"));
  try {
    const input = join(dir, "proof.jsx");
    await mkdir(join(dir, "public"));
    await writeFile(join(dir, "public", "badge.png"), Buffer.from(badge, "base64"));
    await writeFile(input, fixtureScene);
    const options = { input, remotionEntry: true, renderer: "cpu" as const, inputProps: { accent: "#0088ff" } };
    const rawFrames = join(dir, "preencode.rgba");
    await render({ ...options, out: join(dir, "proof.mp4"), rawFrames });
    const raw = await readFile(rawFrames);
    return await withPreviewSession(options, async session => {
      const { durationInFrames, fps } = session;
      const width = 80, height = 48; // PNG dimensions validated in Chromium.
      if (durationInFrames !== 6 || fps !== 12) throw Error("resolved metadata differs");
      const stride = width * height * 4;
      if (raw.length !== durationInFrames * stride) throw Error("export sidecar frame count differs");
      const frames: Record<number, {png: string; rgba: string}> = {};
      for (const f of [4, 0, 5, 4]) {
        const output = join(dir, `seek-${f}.png`);
        const seek = await session.seek({ frame: f, out: output });
        if (seek.frame !== f || seek.format !== "png") throw Error("preview returned a different frame");
        const png = (await readFile(output)).toString("base64");
        const rgba = raw.subarray(f * stride, (f + 1) * stride).toString("base64");
        if (frames[f] && frames[f]!.png !== png) throw Error("native seek is inconsistent");
        frames[f] = { png, rgba };
      }
      if (frames[0]!.rgba === frames[4]!.rgba) throw Error("fixture does not distinguish frames");
      return { width, height, durationInFrames, fps, frames };
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
