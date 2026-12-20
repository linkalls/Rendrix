import { decodePlainWebVttText } from "./webvtt-text";
import { Children, isValidElement, useContext, type ReactNode, type CSSProperties } from "react";
import { AbsoluteFill, FrameProvider, Freeze, Sequence, useCurrentFrame, usePixelDensity, useVideoConfig } from "./index";
import { LoopIterationProvider, LoopVolumeOffset, useLoopIteration } from "./loop-clock";
import { TrailLayerBudget } from "./trail-context";
import {
  addSeriesFrames, deriveSequenceClock, readRetimedPosition, RetimedSequenceContext, seriesItemSpan,
  shiftExactSequenceClock, type ExactFrame,
} from "./sequence-clock";

type TimelineLayout = "absolute-fill" | "none";
type SeriesItemProps = {
  durationInFrames: number;
  hidden?: boolean;
  offset?: number;
  trimBefore?: number;
  layout?: TimelineLayout;
  className?: string;
  style?: CSSProperties;
  freeze?: number | null;
  playbackRate?: number;
  children?: ReactNode;
};

type SeriesProps = Pick<Parameters<typeof Sequence>[0],
  "layout" | "playbackRate" | "from" | "durationInFrames" | "trimBefore" | "freeze" | "loop" | "className" | "style" | "hidden"> & {
  children: ReactNode;
};

type TrackProps = Pick<Parameters<typeof Sequence>[0],
  "from" | "durationInFrames" | "trimBefore" | "playbackRate" | "freeze" | "loop" | "hidden" | "width" | "height" | "children"> & {
  name?: string;
  showInTimeline?: boolean;
};

/** Native render subset: timing and grouping without a layout wrapper or Studio rows. */
export function Track({
  from, durationInFrames, trimBefore, playbackRate, freeze, loop, hidden, width, height, children,
  name: _name, showInTimeline: _showInTimeline, ...unsupported
}: TrackProps) {
  const keys = Object.keys(unsupported);
  if (keys.length) throw new Error("Unsupported Track props: " + keys.join(", "));
  return <Sequence layout="none" from={from} durationInFrames={durationInFrames} trimBefore={trimBefore}
    playbackRate={playbackRate} freeze={freeze} loop={loop} hidden={hidden} width={width} height={height}>{children}</Sequence>;
}

export function Series({
  children, layout = "none", playbackRate = 1, from = 0, durationInFrames, trimBefore = 0,
  freeze, loop = false, hidden = false, className, style,
}: SeriesProps) {
  if (!Number.isFinite(playbackRate) || playbackRate <= 0) throw new Error("Series playbackRate must be positive and finite");
  if (layout === "none" && style != null) throw new Error('Series style requires layout="absolute-fill"');
  if (loop && (durationInFrames === undefined || !Number.isSafeInteger(durationInFrames) || durationInFrames < 1)) {
    throw new Error("Series loop requires a positive integer durationInFrames");
  }
  let cursor: number | ExactFrame = 0;
  let exactItems = false;
  let openEnded = false;
  const sequences = Children.map(children, child => {
    if (child === null) return null;
    if (!isValidElement<SeriesItemProps>(child) || child.type !== SeriesItem)
      throw new Error("Series accepts only Series.Sequence or Series.Item children");
    if (openEnded) throw new Error("Only the final Series.Sequence may have durationInFrames={Infinity}");
    const {
      durationInFrames, offset = 0, trimBefore, hidden = false, layout: itemLayout,
      className, style, freeze, playbackRate = 1,
    } = child.props;
    if (itemLayout === "none" && (className !== undefined || style !== undefined)) {
      throw new Error('Series.Sequence style and className require layout="absolute-fill"');
    }
    if (!Number.isFinite(playbackRate) || playbackRate <= 0) throw new Error("Series.Sequence playbackRate must be positive and finite");
    if (!Number.isSafeInteger(offset) ||
        (durationInFrames !== Infinity && (!Number.isSafeInteger(durationInFrames) || durationInFrames <= 0))) {
      throw new Error("Series requires a positive integer duration and integer offset");
    }
    // The tail never advances the cursor. Reuse the normal Sequence clock
    // for integer starts and preserve exact previous cuts for fractional ones.
    if (durationInFrames === Infinity) {
      openEnded = true;
      if (exactItems || typeof cursor !== "number") {
        return <SequenceAtExactStart start={addSeriesFrames(cursor, offset)} {...child.props}>{child}</SequenceAtExactStart>;
      }
      const from = cursor + offset;
      if (!Number.isSafeInteger(from)) throw new Error("Series timeline exceeds the safe integer range");
      return <Sequence from={from} trimBefore={trimBefore} layout={itemLayout}
        className={className} style={style} freeze={freeze} hidden={hidden} playbackRate={playbackRate}>{child}</Sequence>;
    }
    // Keep ordinary integer Series on the number-only path. Retimed items
    // accumulate rational spans so a fractional cut never rounds a sibling.
    let from: number, span: number;
    if (!exactItems && typeof cursor === "number" && playbackRate === 1) {
      from = cursor + offset;
      span = durationInFrames;
      cursor = from + span;
      if (!Number.isSafeInteger(from) || !Number.isSafeInteger(cursor)) {
        throw new Error("Series timeline exceeds the safe integer range");
      }
    } else {
      const start = addSeriesFrames(cursor, offset);
      const length = seriesItemSpan(durationInFrames, playbackRate);
      const end = addSeriesFrames(start, length);
      cursor = end.denominator === 1n ? Number(end.numerator) : end;
      // Stay on the exact clock even if later items add up to an integer:
      // an enclosing decimal playback rate can still put a float on the wrong side of that cut.
      exactItems ||= start.denominator !== 1n || length.denominator !== 1n;
      if (exactItems) return <SequenceAtExactStart start={start} {...child.props}>{child}</SequenceAtExactStart>;
      from = Number(start.numerator);
      span = Number(length.numerator);
    }
    if (playbackRate !== 1) {
      // Gate by the exact parent span, then apply the speed to the local clock.
      // Siblings use the same span, so rounding cannot add an extra cut frame.
      return <Sequence from={from} durationInFrames={span} layout={itemLayout} className={className} style={style} hidden={hidden}>
        <Sequence playbackRate={playbackRate} durationInFrames={durationInFrames}
          trimBefore={trimBefore} freeze={freeze} layout="none">{child}</Sequence>
      </Sequence>;
    }
    return <Sequence from={from} durationInFrames={durationInFrames} trimBefore={trimBefore}
      layout={itemLayout} className={className} style={style} freeze={freeze} hidden={hidden}>{child}</Sequence>;
  });
  if (hidden || from !== 0 || trimBefore !== 0 || durationInFrames !== undefined || freeze != null || loop || playbackRate !== 1) {
    return <Sequence layout={layout} from={from} durationInFrames={durationInFrames} trimBefore={trimBefore}
      freeze={freeze} loop={loop} hidden={hidden} playbackRate={playbackRate} className={className} style={style}>
      {sequences}
    </Sequence>;
  }
  // No extra timeline provider for a simple sequence list. Its layout box
  // is identical to a timed Series wrapper using the same style.
  return layout === "absolute-fill" ? <AbsoluteFill className={className} style={style}>{sequences}</AbsoluteFill> : <>{sequences}</>;
}
/** Shared exact placement for a fractional scene start in either series variant. */
export function SequenceAtExactStart({
  start, durationInFrames, playbackRate = 1, trimBefore = 0, layout = "absolute-fill", hidden = false, freeze, className, style, children,
}: SeriesItemProps & { start: ExactFrame }) {
  const frame = useCurrentFrame();
  const config = useVideoConfig();
  const parent = useContext(RetimedSequenceContext);
  const pixelDensity = usePixelDensity();
  if (useContext(TrailLayerBudget) !== 0) {
    throw new Error("Trail does not support a Series with fractional item boundaries inside its content");
  }
  if (!Number.isSafeInteger(trimBefore) || trimBefore < 0) {
    throw new Error("Sequence trimBefore requires a nonnegative integer");
  }
  if (hidden) return null;
  const elapsed = deriveSequenceClock(parent, frame, start, playbackRate, durationInFrames, false, 0)();
  if (elapsed.numerator < 0n ||
      (durationInFrames !== Infinity && elapsed.numerator >= BigInt(durationInFrames) * elapsed.denominator)) return null;
  const local = shiftExactSequenceClock(elapsed, trimBefore);
  if (local.numerator > BigInt(Number.MAX_SAFE_INTEGER) * local.denominator) {
    throw new Error("Sequence child frame exceeds the safe range");
  }
  const content = <FrameProvider {...config} frame={Number(local.numerator) / Number(local.denominator)}
    pixelDensity={pixelDensity} clipDurationInFrames={durationInFrames === Infinity ? config.durationInFrames : durationInFrames}>
    <RetimedSequenceContext.Provider value={() => local}>
      {freeze == null ? children : <Freeze frame={freeze}>{children}</Freeze>}
    </RetimedSequenceContext.Provider>
  </FrameProvider>;
  return layout === "none" ? content : <AbsoluteFill className={className} style={style}>{content}</AbsoluteFill>;
}
function SeriesItem({ children }: SeriesItemProps) { return <>{children}</>; }
Series.Item = SeriesItem;
Series.Sequence = SeriesItem;

export function Loop({ durationInFrames, times = Infinity, layout, style, className, playbackRate = 1, children }: {
  durationInFrames: number; times?: number; layout?: TimelineLayout; style?: CSSProperties; className?: string;
  playbackRate?: number; name?: string; showInTimeline?: boolean; children?: ReactNode;
}) {
  const frame = useCurrentFrame();
  const parent = useContext(RetimedSequenceContext);
  if (!Number.isFinite(playbackRate) || playbackRate <= 0) throw new Error("Loop playbackRate must be positive and finite");
  if (layout === "none" && (style !== undefined || className !== undefined)) {
    throw new Error('Loop style and className require layout="absolute-fill"');
  }
  if (!Number.isSafeInteger(durationInFrames) || durationInFrames <= 0 || (times !== Infinity && (!Number.isSafeInteger(times) || times <= 0)))
    throw new Error("Loop requires a positive integer duration and positive times");
  // An enclosing exact Sequence already rounded the hook frame once.
  // At unit speed only a frame next to an integer cut needs a rational read.
  const nearInteger = parent && Math.abs(frame - Math.round(frame)) <= Number.EPSILON * 2 * Math.max(1, Math.abs(frame));
  const exact = nearInteger || playbackRate !== 1
    ? readRetimedPosition(parent, frame, 0, playbackRate, durationInFrames, true)
    : null;
  const elapsed = exact?.elapsedFrame ?? frame * playbackRate;
  if (exact ? exact.beforeStart : elapsed < 0) return null;
  if (!Number.isFinite(elapsed) || elapsed > Number.MAX_SAFE_INTEGER) {
    throw new Error("Loop elapsed frame exceeds the safe range");
  }
  const iteration = exact?.iteration ?? Math.floor(elapsed / durationInFrames);
  if (iteration >= times) return null;
  // The pinned renderer budgets durationInFrames on the child clock.
  // Reuse Sequence's exact loop clock so visual and native media cuts agree.
  if (playbackRate !== 1) {
    // Direct Loop also scales the completed-iteration contribution to the
    // legacy extending volume curve; it doesn't move the media read position.
    return <Sequence loop durationInFrames={durationInFrames} playbackRate={playbackRate}
      layout={layout} style={style} className={className}>
      <LoopVolumeOffset.Provider value={iteration * durationInFrames * playbackRate}>
        {children}
      </LoopVolumeOffset.Provider>
    </Sequence>;
  }
  const iterationStart = iteration * durationInFrames;
  return <Sequence from={iterationStart} durationInFrames={durationInFrames} layout={layout} style={style} className={className}>
    <LoopIterationProvider value={{ durationInFrames, iteration }}>
      <LoopVolumeOffset.Provider value={iterationStart}>{children}</LoopVolumeOffset.Provider>
    </LoopIterationProvider>
  </Sequence>;
}
Loop.useLoop = useLoopIteration;

/** Wrap overlapping Sequences for crossfade; no implicit duration changes. */
export function Transition({ children, durationInFrames, inFrames = 0, outFrames = 0, effect = "fade", style }: {
  children?: ReactNode; durationInFrames: number; inFrames?: number; outFrames?: number;
  effect?: "fade" | "slide" | "wipe" | "scale"; style?: CSSProperties;
}) {
  const frame = useCurrentFrame();
  const { width } = useVideoConfig();
  if (![durationInFrames,inFrames,outFrames].every(Number.isSafeInteger) || durationInFrames <= 0 || inFrames < 0 || outFrames < 0 ||
      !["fade","slide","wipe","scale"].includes(effect)) throw new Error("Invalid Transition timeline/effect");
  if (frame < 0 || frame >= durationInFrames) return null;
  const enter = inFrames ? Math.min(1,frame/inFrames) : 1;
  const exit = outFrames ? Math.min(1,(durationInFrames-1-frame)/outFrames) : 1;
  const progress = Math.min(enter,exit);
  const outer: CSSProperties = effect === "wipe" ? { overflow:"hidden", width:width*progress } : {};
  const animation: CSSProperties = effect === "fade" ? { opacity:progress } :
    effect === "slide" ? { transform:`translateX(${(1-progress)*width}px)` } :
    effect === "scale" ? { transform:`scale(${0.85+0.15*progress})`,opacity:progress } : {};
  return <AbsoluteFill style={{...style,...outer,...animation}}><AbsoluteFill style={{width}}>{children}</AbsoluteFill></AbsoluteFill>;
}

export type Subtitle = { startMs: number; endMs: number; text: string };
export function parseSrt(input: string): Subtitle[] {
  const text = input.replace(/^\uFEFF/,"").replace(/\r\n?/g,"\n").trim();
  if (!text) return [];
  function time(value:string) {
    const match=/^(\d{2,}):([0-5]\d):([0-5]\d),(\d{3})$/.exec(value);
    if (!match) throw new Error(`Invalid SRT timestamp: ${value}`);
    const ms=((Number(match[1])*60+Number(match[2]))*60+Number(match[3]))*1000+Number(match[4]);
    if (!Number.isSafeInteger(ms)) throw new Error("SRT timestamp exceeds exact integer range");
    return ms;
  }
  return text.split(/\n(?:[\t ]*\n)+/).map((block,index)=>{
    const lines=block.split("\n");
    if (/^[\t ]*\d+[\t ]*$/.test(lines[0])) lines.shift();
    const match=/^[\t ]*(\S+)[\t ]+-->[\t ]+(\S+)[\t ]*$/.exec(lines.shift()??"");
    if (!match || !lines.length) throw new Error(`Invalid SRT cue ${index+1}`);
    const startMs=time(match[1]),endMs=time(match[2]);
    if(endMs<=startMs)throw new Error(`SRT cue ${index+1} must end after start`);
    // Render as literal React text, never executable HTML from subtitle files.
    return {startMs,endMs,text:lines.join("\n")};
  });
}
/** Parse WebVTT cues for native literal-text caption rendering. */
export function parseWebVtt(input: string): Subtitle[] {
  const text = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trimEnd();
  const [header, ...blocks] = text.split(/\n(?:[\t ]*\n)+/);
  if (!/^WEBVTT(?:[\t ][^\n]*)?(?:\n|$)/.test(header) || header.includes("-->")) {
    throw new Error("Invalid WebVTT header");
  }

  function time(value: string) {
    const match = /^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)\.(\d{3})$/.exec(value);
    if (!match) throw new Error(`Invalid WebVTT timestamp: ${value}`);
    const ms = ((Number(match[1] ?? 0) * 60 + Number(match[2])) * 60 + Number(match[3])) * 1000 + Number(match[4]);
    if (!Number.isSafeInteger(ms)) throw new Error("WebVTT timestamp exceeds exact integer range");
    return ms;
  }

  const cues: Subtitle[] = [];
  for (const block of blocks) {
    if (!block.trim() || /^NOTE(?:[\t ]|\n|$)/.test(block)) continue;
    if (/^(STYLE|REGION)(?:\n|$)/.test(block)) {
      throw new Error("WebVTT style and region blocks are unsupported");
    }
    const lines = block.split("\n");
    if (!lines[0].includes("-->")) lines.shift();
    const match = /^(\S+)[\t ]+-->[\t ]+(\S+)(?:[\t ]+(.*))?$/.exec(lines.shift() ?? "");
    if (!match || !lines.length) throw new Error("Invalid WebVTT cue");
    if (match[3]?.trim()) throw new Error("WebVTT cue positioning is unsupported");
    const startMs = time(match[1]);
    const endMs = time(match[2]);
    if (endMs <= startMs) throw new Error("WebVTT cue must end after start");
    cues.push({ startMs, endMs, text: decodePlainWebVttText(lines.join("\n")) });
  }
  return cues;
}

export function Captions({ cues, style, animate = false }: { cues: readonly Subtitle[]; style?: CSSProperties; animate?: boolean }) {
  const frame=useCurrentFrame(),{fps}=useVideoConfig();
  for(const cue of cues) if(!Number.isSafeInteger(cue.startMs)||!Number.isSafeInteger(cue.endMs)||cue.startMs<0||cue.endMs<=cue.startMs||
      !Number.isSafeInteger(cue.endMs*fps)) throw new Error("Invalid caption timing");
  const active=cues.filter(cue=>frame*1000>=cue.startMs*fps&&frame*1000<cue.endMs*fps);
  if(!active.length)return null;
  const age=frame-active[0].startMs*fps/1000;
  return <div style={{position:"absolute",left:"5%",bottom:"8%",width:"90%",whiteSpace:"pre-wrap",textAlign:"center",fontSize:48,lineHeight:1.35,color:"white",background:"#102030",padding:16,
    ...(animate?{opacity:Math.min(1,(age+1)/4),transform:`translateY(${Math.max(0,4-age)*3}px)`}:{}),...style}}>{active.map(cue=>cue.text).join("\n")}</div>;
}
