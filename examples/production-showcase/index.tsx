import Showcase from "./scene";
export {config} from "./scene";
const font=process.env.RENDRIX_JAPANESE_FONT??(process.platform==="win32"?"C:/Windows/Fonts/YuGothM.ttc":undefined);
if(!font)throw new Error("Set RENDRIX_JAPANESE_FONT and RENDRIX_JAPANESE_FAMILY to a local licensed CJK font");
export const fonts=[font];
export default function Composition(props: {title?:string}) {
  return <Showcase {...props} family={process.env.RENDRIX_JAPANESE_FAMILY??"Yu Gothic"}/>;
}
