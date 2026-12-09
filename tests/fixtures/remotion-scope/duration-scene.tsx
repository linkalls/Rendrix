import type * as native from "rendrix";

type Scope = Pick<typeof native, "Sequence" | "Loop" | "Series" | "useVideoConfig" | "useCurrentFrame">;

export function makeDurationScene({ Sequence, Loop, Series, useVideoConfig, useCurrentFrame }: Scope) {
  function Mark({ name }: { name: string }) {
    const { durationInFrames, width, height, fps } = useVideoConfig();
    const frame = Number(useCurrentFrame().toFixed(8));
    return <i data-clock={`${name}:${frame}:${durationInFrames}:${width}x${height}:${fps}`}/>;
  }
  return () => <>
    <Mark name="root"/>
    <Sequence from={1} playbackRate={.5} durationInFrames={6} width={40} height={18} trimBefore={1}>
      <Mark name="slow"/>
      <Sequence from={1} layout="none"><Mark name="defaultNested"/></Sequence>
      <Sequence from={1} layout="none" durationInFrames={Infinity}><Mark name="infinityNested"/></Sequence>
      <Sequence from={1} layout="none" durationInFrames={10}><Mark name="longNested"/></Sequence>
      <Sequence durationInFrames={3} freeze={2} layout="none"><Mark name="frozen"/></Sequence>
    </Sequence>
    <Sequence from={2} durationInFrames={3} playbackRate={1.5} loop layout="none"><Mark name="loopingSeq"/></Sequence>
    <Loop durationInFrames={3} times={3} playbackRate={1.5} layout="none"><Mark name="loop"/></Loop>
    <Loop durationInFrames={2} times={2} layout="none"><Mark name="unitLoop"/></Loop>
    <Series playbackRate={.5}>
      <Series.Sequence durationInFrames={4} playbackRate={2} layout="none"><Mark name="whole"/></Series.Sequence>
      <Series.Sequence durationInFrames={5} playbackRate={2} layout="none"><Mark name="fractional"/></Series.Sequence>
      <Series.Sequence durationInFrames={3} layout="none"><Mark name="after"/></Series.Sequence>
    </Series>
    <Mark name="sibling"/>
  </>;
}
