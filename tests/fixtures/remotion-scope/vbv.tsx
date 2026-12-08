import { Composition, registerRoot, useCurrentFrame } from "remotion";
import TextureFrame from "../../vbv-texture";

function Texture() {
  return <TextureFrame frame={useCurrentFrame()} />;
}

registerRoot(() => <Composition id="Texture" component={Texture} width={192} height={192} fps={30} durationInFrames={66} />);
