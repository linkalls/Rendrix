import { Audio, Composition, Sequence, registerRoot, staticFile } from "remotion";

import { audioComposition, cues } from "./audio-workload-spec";

function AudioScene() {
  return <>{cues.map(cue => <Sequence key={cue.name} from={cue.from} durationInFrames={cue.duration}>
    <Audio src={staticFile(cue.name)} volume={cue.volume} />
  </Sequence>)}</>;
}
registerRoot(() => <Composition id="AudioBench" component={AudioScene} {...audioComposition} />);
