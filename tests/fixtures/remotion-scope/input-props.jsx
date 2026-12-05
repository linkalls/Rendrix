import { Composition, getInputProps, registerRoot } from "remotion";

const initial = getInputProps();
function Scene({ text, onlyDefault }) {
  const live = getInputProps();
  return <div style={{width: "100%", height: "100%", backgroundColor: live.color ?? "black"}} data-raw={live.profile} data-module={initial.profile} data-scene={text}
    data-raw-default={String(Object.hasOwn(live, "onlyDefault"))} data-default={onlyDefault} />;
}

function Root() {
  const raw = getInputProps();
  return <Composition id={raw.profile ?? "Default"} component={Scene}
    width={16} height={16} fps={24} durationInFrames={1}
    defaultProps={{ profile: "do-not-use-for-catalog", onlyDefault: "from-default" }}
    calculateMetadata={async ({ props }) => {
      await new Promise(resolve => setTimeout(resolve, 10));
      if (getInputProps().profile !== initial.profile || getInputProps().profile !== raw.profile) {
        throw new Error("Raw props changed during metadata evaluation");
      }
      return { width: props.size ?? 16, props: { ...props, text: "computed" } };
    }} />;
}

registerRoot(Root);
