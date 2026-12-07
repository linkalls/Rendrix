import React from "react";
import {Composition, registerRoot, useCurrentFrame} from "remotion";

function Still({color}) {
  const frame = useCurrentFrame();
  return <div style={{position: "absolute", width: 12, height: 9, left: frame * 4, top: 3, backgroundColor: color}}/>;
}

registerRoot(() => <Composition id="Thumbnail" component={Still} width={32} height={20} fps={12}
  durationInFrames={6} defaultProps={{color: "#f00000"}}
  calculateMetadata={({props}) => ({durationInFrames: 4, width: 36, props})}/>);
