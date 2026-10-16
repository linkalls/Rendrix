import type { ComponentType, ImgHTMLAttributes } from "react";
import { useCurrentFrame, useVideoConfig } from "rendrix";

export type Workload = "typography" | "gallery" | "dashboard";
export const workloads: Workload[] = ["typography", "gallery", "dashboard"];
export function WorkloadVideo({ kind, asset, Image = "img" }: {
  kind: Workload; asset: (index: number) => string;
  Image?: ComponentType<ImgHTMLAttributes<HTMLImageElement>> | "img";
}) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const seconds = frame / fps;
  return <div style={{ width: 1280, height: 720, position: "relative", overflow: "hidden", background: "#101c32", color: "#f5f4ef", fontFamily: "Roboto", padding: 32 }}>
    <div style={{ fontSize: 32, height: 60 }}>{kind} / {frame}</div>
    {kind === "typography" ? Array.from({ length: 48 }, (_, i) =>
      <div key={i} style={{ position: "absolute", left: 32 + i % 6 * 205, top: 110 + Math.floor(i / 6) * 70,
        fontSize: 20 + i % 3 * 3, opacity: 0.4 + 0.6 * ((Math.sin(seconds * 2 + i) + 1) / 2),
        transform: `translateX(${Math.sin(seconds + i) * 8}px) rotate(${Math.sin(seconds + i) * 2}deg)` }}>
        Motion {i}: {Math.floor(seconds * 10)}
      </div>) : kind === "gallery" ? <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 280px)", gap: 20 }}>
        {Array.from({ length: 12 }, (_, i) => <div key={i} style={{ width: 280, height: 170, overflow: "hidden", position: "relative" }}>
          <Image src={asset(i % 4)} width={280} height={170} style={{ transform: `translateX(${Math.sin(seconds + i) * 4}px)`, opacity: 0.7 + 0.3 * ((Math.sin(seconds + i) + 1) / 2) }} />
          <div style={{ position: "absolute", left: 10, top: 10, fontSize: 24 }}>Photo {i}</div>
        </div>)}
      </div> : <div style={{ display: "flex", gap: 20 }}>
        {[0, 1, 2, 3].map(column => <div key={column} style={{ display: "flex", flexDirection: "column", gap: 12, width: 285 }}>
          {Array.from({ length: 8 }, (_, row) => <div key={row} style={{ display: "flex", alignItems: "center", padding: 10, gap: 10, height: 61, background: "#29435a" }}>
            <div style={{ width: 28, height: 28, background: "#85dcb0", transform: `rotate(${seconds * 30 + row * 15}deg)` }} />
            <div style={{ fontSize: 18 }}><div>Track {column * 8 + row}</div><div style={{ width: 80 + (Math.sin(seconds + row) + 1) * 40, height: 4, background: "#85dcb0", marginTop: 4 }} /></div>
          </div>)}
        </div>)}
      </div>}
  </div>;
}
