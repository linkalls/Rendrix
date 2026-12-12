import { Children, createContext, isValidElement, useContext, type ComponentType, type CSSProperties, type ReactNode } from "react";
import { AbsoluteFill, Sequence, useCurrentFrame, useVideoConfig } from "./index";
import { measureSpring, spring } from "./remotion-spring";
import { addSeriesFrames, exactFrameNumber, readRetimedPosition, RetimedSequenceContext, seriesItemSpan, type ExactFrame } from "./sequence-clock";
import { SequenceAtExactStart } from "./timeline";

type Timing = {
  getDurationInFrames(options: { fps: number }): number;
  getProgress(options: { frame: number; fps: number }): number;
};
const TransitionProgressContext = createContext({ entering: 1, exiting: 0, isInTransitionSeries: false });

export function useTransitionProgress() {
  return useContext(TransitionProgressContext);
}

type Direction = "entering" | "exiting";
type PresentationArgs<P> = {
  children: ReactNode;
  presentationDirection: Direction;
  presentationProgress: number;
  passedProps: P;
};
type Presentation<P> = { component: ComponentType<PresentationArgs<P>>; props: P };

export function linearTiming({ durationInFrames, easing = (x: number) => x }: {
  durationInFrames: number; easing?: (x: number) => number;
}): Timing {
  if (!Number.isSafeInteger(durationInFrames) || durationInFrames <= 0)
    throw new Error("linearTiming requires a positive integer duration");
  return {
    getDurationInFrames: () => durationInFrames,
    getProgress: ({ frame }) => easing(Math.min(1, Math.max(0, frame / durationInFrames))),
  };
}

export function springTiming({ durationInFrames, config, durationRestThreshold }: {
  durationInFrames?: number; config?: Parameters<typeof spring>[0]["config"]; durationRestThreshold?: number;
} = {}): Timing {
  if (durationInFrames !== undefined && (!Number.isSafeInteger(durationInFrames) || durationInFrames <= 0))
    throw new Error("springTiming requires a positive integer duration");
  return {
    getDurationInFrames: ({ fps }) => durationInFrames ?? measureSpring({ fps, config, threshold: durationRestThreshold }),
    getProgress: ({ frame, fps }) => spring({ frame, fps, config, durationInFrames, durationRestThreshold }),
  };
}

function Fade({ children, presentationDirection, presentationProgress, passedProps }: PresentationArgs<{ shouldFadeOutExitingScene?: boolean }>) {
  const opacity = presentationDirection === "entering" ? presentationProgress
    : passedProps.shouldFadeOutExitingScene ? 1 - presentationProgress : 1;
  return <AbsoluteFill style={{ opacity }}>{children}</AbsoluteFill>;
}
export function fade(props: { shouldFadeOutExitingScene?: boolean } = {}): Presentation<typeof props> {
  return { component: Fade, props };
}

export type SlideDirection = "from-left" | "from-right" | "from-top" | "from-bottom";
type DirectionProps = { direction?: SlideDirection };
type SlideProps = DirectionProps & { enterStyle?: CSSProperties; exitStyle?: CSSProperties };
function Slide({ children, presentationDirection, presentationProgress, passedProps }: PresentationArgs<SlideProps>) {
  const direction = passedProps.direction ?? "from-left";
  const horizontal = direction === "from-left" || direction === "from-right";
  const sign = direction === "from-left" || direction === "from-top" ? -1 : 1;
  const entering = presentationDirection === "entering";
  const distance = sign * 100 * (entering ? 1 - presentationProgress : -presentationProgress);
  return <AbsoluteFill style={{ transform: `translate${horizontal ? "X" : "Y"}(${distance}%)`,
    ...(entering ? passedProps.enterStyle : passedProps.exitStyle) }}>{children}</AbsoluteFill>;
}
export function slide(props: SlideProps = {}): Presentation<SlideProps> {
  return { component: Slide, props };
}

type DiagonalDirection = "from-top-left" | "from-top-right" | "from-bottom-left" | "from-bottom-right";
type WipeProps = { direction?: NonNullable<DirectionProps["direction"]> | DiagonalDirection };

const diagonalCorners = {
  "from-top-left": [0, 0],
  "from-top-right": [1, 0],
  "from-bottom-left": [0, 1],
  "from-bottom-right": [1, 1],
} as const;

function isDiagonal(direction: NonNullable<WipeProps["direction"]>): direction is DiagonalDirection {
  return Object.hasOwn(diagonalCorners, direction);
}

function diagonalWipe(direction: DiagonalDirection, progress: number, exiting: boolean) {
  const corner = diagonalCorners[direction];
  const x = exiting ? 1 - corner[0] : corner[0];
  const y = exiting ? 1 - corner[1] : corner[1];
  const extent = (exiting ? 1 - progress : progress) * 2;
  if (extent === 2) return undefined;
  // Intersect the normalized frame rectangle with u + v <= extent,
  // where u and v are distances measured from the revealing corner.
  const points = extent <= 1
    ? [[0, 0], [extent, 0], [0, extent]]
    : [[0, 0], [1, 0], [1, extent - 1], [extent - 1, 1], [0, 1]];
  return `polygon(${points.map(([u, v]) =>
    `${(x === 0 ? u : 1 - u) * 100}% ${(y === 0 ? v : 1 - v) * 100}%`).join(", ")})`;
}

function Wipe({ children, presentationDirection, presentationProgress, passedProps }: PresentationArgs<WipeProps>) {
  const { width, height } = useVideoConfig();
  const progress = Math.max(0, Math.min(1, presentationProgress));
  const direction = passedProps.direction ?? "from-left";
  const exiting = presentationDirection === "exiting";
  if (isDiagonal(direction)) {
    if (exiting ? progress === 1 : progress === 0) return null;
    const clipPath = diagonalWipe(direction, progress, exiting);
    return <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", clipPath }}>{children}</AbsoluteFill>;
  }
  if (exiting) return <AbsoluteFill>{children}</AbsoluteFill>;
  if (progress === 0) return null;
  const horizontal = direction === "from-left" || direction === "from-right";
  const backwards = direction === "from-right" || direction === "from-bottom";
  const hidden = 1 - progress;
  const left = horizontal && backwards ? width * hidden : 0;
  const top = !horizontal && backwards ? height * hidden : 0;
  return <AbsoluteFill style={{ left, top, overflow: "hidden",
    width: horizontal ? width * progress : width, height: horizontal ? height : height * progress }}>
    <AbsoluteFill style={{ left: -left, top: -top, width, height }}>{children}</AbsoluteFill>
  </AbsoluteFill>;
}
export function wipe(props: WipeProps = {}): Presentation<WipeProps> {
  return { component: Wipe, props };
}

type MaskProps = {
  width: number;
  height: number;
  outerEnterStyle?: CSSProperties;
  outerExitStyle?: CSSProperties;
  innerEnterStyle?: CSSProperties;
  innerExitStyle?: CSSProperties;
};

function maskPresentation(
  props: MaskProps, component: ComponentType<PresentationArgs<MaskProps>>,
): Presentation<MaskProps> {
  if (![props.width, props.height].every(value => Number.isFinite(value) && value > 0)) {
    throw new Error("Transition mask requires positive finite width and height");
  }
  return { component, props };
}

function MaskedScene({
  children, presentationDirection, presentationProgress, passedProps, makeClipPath,
}: PresentationArgs<MaskProps> & { makeClipPath: (width: number, height: number, progress: number) => string }) {
  const entering = presentationDirection === "entering";
  const progress = Math.max(0, Math.min(1, presentationProgress));
  if (entering && progress === 0) return null;
  const { width, height } = passedProps;
  const clipPath = entering && progress < 1 ? makeClipPath(width, height, progress) : undefined;
  return <AbsoluteFill style={{ clipPath, ...(entering ? passedProps.outerEnterStyle : passedProps.outerExitStyle) }}>
    <AbsoluteFill style={entering ? passedProps.innerEnterStyle : passedProps.innerExitStyle}>{children}</AbsoluteFill>
  </AbsoluteFill>;
}

function irisClip(width: number, height: number, progress: number) {
  return `circle(${Math.hypot(width, height) * progress / 2}px at ${width / 2}px ${height / 2}px)`;
}

function Iris(props: PresentationArgs<MaskProps>) {
  return <MaskedScene {...props} makeClipPath={irisClip} />;
}

export function iris(props: MaskProps): Presentation<MaskProps> {
  return maskPresentation(props, Iris);
}

function clockClip(width: number, height: number, progress: number) {
  const x = width / 2;
  const y = height / 2;
  const radius = Math.hypot(width, height);
  const segments = Math.ceil(progress * 8);
  const points = [`${x}px ${y}px`];
  // Each chord stays beyond the frame. Only the two radial edges can clip it.
  for (let step = 0; step <= segments; step++) {
    const angle = 2 * Math.PI * progress * step / segments;
    points.push(`${x + radius * Math.sin(angle)}px ${y - radius * Math.cos(angle)}px`);
  }
  return `polygon(${points.join(", ")})`;
}

function ClockWipe(props: PresentationArgs<MaskProps>) {
  return <MaskedScene {...props} makeClipPath={clockClip} />;
}

export function clockWipe(props: MaskProps): Presentation<MaskProps> {
  return maskPresentation(props, ClockWipe);
}

function NoPresentation({ children }: PresentationArgs<Record<string, never>>) {
  return <>{children}</>;
}
export function none(): Presentation<Record<string, never>> {
  return { component: NoPresentation, props: {} };
}

const skipAtRest = new Set<unknown>([Fade, Wipe, Iris, ClockWipe, NoPresentation]);

type SequenceProps = {
  durationInFrames: number; trimBefore?: number; offset?: number; hidden?: boolean;
  children?: ReactNode; className?: string; style?: CSSProperties; freeze?: number | null; playbackRate?: number;
};
type OverlayProps = {
  durationInFrames: number; offset?: number; hidden?: boolean; children?: ReactNode;
};
type TimelineFrame = number | ExactFrame;
type PositionedOverlay = OverlayProps & { from: TimelineFrame };
type TransitionProps<P> = { timing: Timing; presentation?: Presentation<P> };
type Boundary = TransitionProps<never> & { length: number };
type Segment = SequenceProps & { from: TimelineFrame; span: TimelineFrame; entering?: Boundary; exiting?: Boundary };

function sumFrames(a: TimelineFrame, b: TimelineFrame): TimelineFrame {
  if (typeof a === "number" && typeof b === "number") {
    const sum = a + b;
    if (!Number.isSafeInteger(sum)) throw new Error("TransitionSeries timeline exceeds the safe integer range");
    return sum;
  }
  const sum = addSeriesFrames(a, b);
  return sum.denominator === 1n ? Number(sum.numerator) : sum;
}
function compareFrames(a: TimelineFrame, b: TimelineFrame) {
  if (typeof a === "number" && typeof b === "number") return a - b;
  const n = (typeof a === "number" ? BigInt(a) : a.numerator) * (typeof b === "number" ? 1n : b.denominator)
    - (typeof b === "number" ? BigInt(b) : b.numerator) * (typeof a === "number" ? 1n : a.denominator);
  return n < 0n ? -1 : n > 0n ? 1 : 0;
}
const numberFrame = (frame: TimelineFrame) => typeof frame === "number" ? frame : exactFrameNumber(frame);
const overlayFrame = (frame: TimelineFrame) => typeof frame === "number" ? frame : Number(frame.numerator / frame.denominator);

function Item(_props: SequenceProps) { return null; }
function Cut<P>(_props: TransitionProps<P>) { return null; }
function Overlay(_props: OverlayProps) { return null; }

export function TransitionSeries({ children, from, durationInFrames, layout, trimBefore, className, style, hidden, freeze, playbackRate, loop = false }: {
  children: ReactNode; from?: number; durationInFrames?: number; layout?: "absolute-fill" | "none";
  trimBefore?: number; className?: string; style?: CSSProperties; hidden?: boolean; freeze?: number | null; playbackRate?: number; loop?: boolean;
}) {
  if (layout === "none" && style !== undefined) throw new Error('TransitionSeries style requires layout="absolute-fill"');
  if (hidden) return null;
  if (loop && (durationInFrames === undefined || !Number.isSafeInteger(durationInFrames) || durationInFrames <= 0))
    throw new Error("TransitionSeries loop requires durationInFrames to be a positive integer");
  // Retime the parent clock once: slots, overlays, transition timing, and
  // children (including native media) then read it at the same position.
  return <Sequence from={from} durationInFrames={durationInFrames} trimBefore={trimBefore} playbackRate={playbackRate} loop={loop}
    layout={layout} className={className} style={style} freeze={freeze}>
    <TransitionTimeline>{children}</TransitionTimeline>
  </Sequence>;
}

function TransitionTimeline({ children }: { children: ReactNode }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const parent = useContext(RetimedSequenceContext);
  const segments: Segment[] = [];
  const overlays: PositionedOverlay[] = [];
  let cursor: TimelineFrame = 0;
  let pending: Boundary | undefined;
  let overlay: PositionedOverlay | undefined;
  for (const child of Children.toArray(children)) {
    if (isValidElement<TransitionProps<never>>(child) && child.type === Cut) {
      const previous = segments.at(-1);
      if (pending || overlay) throw new Error("TransitionSeries transitions and overlays cannot be adjacent");
      const length = child.props.timing.getDurationInFrames({ fps });
      if (!Number.isSafeInteger(length) || length <= 0 || (previous && compareFrames(length, previous.span) > 0))
        throw new Error("Transition is longer than the available sequence");
      pending = { ...child.props, length };
      if (previous) {
        previous.exiting = pending;
        cursor = sumFrames(cursor, -length);
      }
      continue;
    }
    if (isValidElement<OverlayProps>(child) && child.type === Overlay) {
      const previous = segments.at(-1);
      if (!previous || pending || overlay) throw new Error("TransitionSeries needs a sequence on both sides of an overlay");
      const { durationInFrames, offset = 0, hidden, children: overlayChildren, ...unsupported } = child.props;
      if (Object.keys(unsupported).length) throw new Error("Unsupported TransitionSeries.Overlay props");
      if (!Number.isSafeInteger(durationInFrames) || durationInFrames <= 0 || !Number.isSafeInteger(offset))
        throw new Error("TransitionSeries.Overlay requires a positive duration and integer offset");
      const from = sumFrames(sumFrames(cursor, -Math.floor(durationInFrames / 2)), offset);
      if (compareFrames(from, previous.from) < 0 || compareFrames(from, 0) < 0)
        throw new Error("TransitionSeries.Overlay starts before its neighboring sequences");
      overlay = { durationInFrames, from, hidden, children: overlayChildren };
      continue;
    }
    if (!isValidElement<SequenceProps>(child) || child.type !== Item)
      throw new Error("TransitionSeries accepts Sequence, Transition and Overlay children");
    if ("loop" in child.props && child.props.loop)
      throw new Error("TransitionSeries.Sequence does not accept loop; put a looping Sequence inside the scene");
    const { durationInFrames, offset = 0, hidden, playbackRate = 1 } = child.props;
    if (!Number.isSafeInteger(offset) || (hidden !== undefined && typeof hidden !== "boolean"))
      throw new Error("TransitionSeries.Sequence requires an integer offset and boolean hidden");
    if (!Number.isFinite(playbackRate) || playbackRate <= 0)
      throw new Error("TransitionSeries.Sequence playbackRate must be positive and finite");
    if (!Number.isSafeInteger(durationInFrames) || durationInFrames < 1)
      throw new Error("TransitionSeries requires a positive duration covering its transition");
    const span = playbackRate === 1 ? durationInFrames : sumFrames(seriesItemSpan(durationInFrames, playbackRate), 0);
    if (pending && compareFrames(span, pending.length) < 0)
      throw new Error("TransitionSeries requires a positive duration covering its transition");
    if (overlay) {
      const end = sumFrames(overlay.from, overlay.durationInFrames);
      if (compareFrames(end, sumFrames(cursor, span)) > 0)
        throw new Error("TransitionSeries.Overlay ends after its neighboring sequences");
      overlays.push(overlay);
      overlay = undefined;
    }
    // The incoming offset shifts this slot and subsequent slots, but does
    // not change the previous scene's exit clock or the overlay's anchor.
    const start = sumFrames(cursor, offset);
    const from = compareFrames(start, 0) < 0 ? 0 : start;
    segments.push({ ...child.props, from, span, entering: pending });
    pending = undefined;
    cursor = sumFrames(from, span);
  }
  if (overlay) throw new Error("TransitionSeries cannot end with an overlay");
  if (pending && !segments.length) throw new Error("TransitionSeries needs a sequence next to a transition");

  return <>{segments.map(({ from, span, durationInFrames, entering, exiting, className, style, children, trimBefore, hidden, freeze, playbackRate }, index) => {
    if (hidden) return null;
    // Progress lives in series frames, not in the scene's retimed child
    // clock. Resolve fractional cuts with the same exact position as media.
    const exact = (typeof from !== "number" || typeof span !== "number")
      ? readRetimedPosition(parent, frame, from, 1, Infinity, false)?.local
      : undefined;
    const elapsed = exact ?? frame - numberFrame(from);
    const compare = (point: TimelineFrame) => exact ? compareFrames(exact, point) : numberFrame(elapsed) - numberFrame(point);
    if (compare(0) < 0 || compare(span) >= 0) return null;
    const local = numberFrame(elapsed);
    const outStart = sumFrames(span, -(exiting?.length ?? 0));
    const movingIn = entering !== undefined && compare(entering.length) < 0;
    const movingOut = exiting !== undefined && compare(outStart) >= 0;
    // Timings own their endpoints: a custom easing may map 0 or 1 away from the default.
    const enterProgress = entering?.timing.getProgress({ frame: local, fps }) ?? 1;
    const exitProgress = exiting?.timing.getProgress({ frame: local - numberFrame(outStart), fps }) ?? 0;
    let content = children;
    const wrap = (boundary: Boundary | undefined, side: Direction, active: boolean, progress: number) => {
      if (!boundary) return;
      const presentation = boundary.presentation ?? slide();
      const { component: Present, props } = presentation as Presentation<unknown>;
      if (!active) {
        // Keep authored presentation wrappers at their settled endpoints.
        // Retain the existing scoped behavior for the built-in presets.
        if (Present === Slide) {
          const slideStyles = props as SlideProps;
          if (!(side === "entering" ? slideStyles.enterStyle : slideStyles.exitStyle)) return;
        } else if (skipAtRest.has(Present)) {
          return;
        }
      }
      content = <Present presentationDirection={side} presentationProgress={progress} passedProps={props}>{content}</Present>;
    };
    wrap(entering, "entering", movingIn, movingIn ? enterProgress : 1);
    wrap(exiting, "exiting", movingOut, movingOut ? exitProgress : 0);
    if (entering || exiting) {
      content = <TransitionProgressContext.Provider value={{
        entering: enterProgress, exiting: exitProgress, isInTransitionSeries: true,
      }}>{content}</TransitionProgressContext.Provider>;
    }
    // Compose placement outside the transition wrappers, so CSS boxes,
    // background, and clipping do not slide with their own contents.
    const placement = { durationInFrames, trimBefore, className, style, freeze, playbackRate };
    return typeof from === "number"
      ? <Sequence key={index} from={from} {...placement}>{content}</Sequence>
      : <SequenceAtExactStart key={index} start={from} {...placement}>{content}</SequenceAtExactStart>;
  })}{overlays.map(({ from, durationInFrames, hidden, children }, index) => hidden ? null :
    // The overlay validates its unrounded bounds, then uses a floored
    // origin for its own local frame, independently of the scenes' rates.
    <Sequence key={`overlay-${index}`} from={overlayFrame(from)} durationInFrames={durationInFrames}>{children}</Sequence>
  )}</>;
}
TransitionSeries.Sequence = Item;
TransitionSeries.Transition = Cut;
TransitionSeries.Overlay = Overlay;
