import { Composition, registerRoot } from "remotion";
import "./entry.css";

const Scene = () => <div className="bg-[#ff0000]" style={{ width: 32, height: 32 }} />;
registerRoot(() => <Composition id="Tailwind" component={Scene} width={32} height={32} fps={30} durationInFrames={1} />);
