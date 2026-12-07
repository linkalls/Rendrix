import React from "react";
import {Composition, registerRoot, useCurrentFrame} from "remotion";

function View({blue}) {
  const frame = useCurrentFrame();
  return <div style={{position: "absolute", width: 10, height: 8, left: frame % 20, top: 3,
    backgroundColor: `rgb(${frame}, 48, ${blue})`}}/>;
}

registerRoot(() => <Composition id="Samples" component={View} width={40} height={24} fps={12}
  defaultProps={{blue: 100}} durationInFrames={120}
  calculateMetadata={({props}) => ({durationInFrames: 112, width: 44, props})}/>);
