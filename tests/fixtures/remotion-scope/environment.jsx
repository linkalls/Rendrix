import { AbsoluteFill, Composition, getRemotionEnvironment, registerRoot, useRemotionEnvironment } from "remotion";

const entryEnvironment = getRemotionEnvironment();
function assertScope(env) {
  if (env.isRendering !== entryEnvironment.isRendering ||
      env.isStudio !== false || env.isPlayer !== false ||
      env.isReadOnlyStudio !== false || env.isClientSideRendering !== false) {
    throw new Error("The native Remotion execution mode leaked or changed");
  }
}

function Scene({rendering}) {
  const environment = useRemotionEnvironment();
  assertScope(environment);
  if (rendering !== environment.isRendering) throw new Error("Metadata and scene disagree");
  return <AbsoluteFill style={{backgroundColor: rendering ? "lime" : "red"}} />;
}

function Root() {
  assertScope(useRemotionEnvironment());
  return <Composition id="Environment" component={Scene} height={16} fps={10} durationInFrames={1}
    calculateMetadata={({isRendering}) => {
      const environment = getRemotionEnvironment();
      assertScope(environment);
      if (environment.isRendering !== isRendering) throw new Error("Wrong metadata execution mode");
      // The consumer may change its own returned object without changing the current execution mode.
      environment.isRendering = !isRendering;
      return {width: isRendering ? 18 : 16, props: {rendering: isRendering}};
    }} />;
}

registerRoot(Root);
