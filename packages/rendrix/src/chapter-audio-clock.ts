import { chapterManifestFromProbe } from "./extract-mp4-chapters";

export function chapterSampleRange(probe: Parameters<typeof chapterManifestFromProbe>[0], chapter: number,
  rate: number, samples: number) {
  const chapters = chapterManifestFromProbe(probe);
  const selected = chapters[chapter - 1], next = chapters[chapter];
  if (!selected) throw new Error("Source MP4 has no chapter " + chapter);
  // Match the editable chapter manifest's millisecond clock. The last
  // chapter ends at the actual audio sample count, not container rounding.
  const start = Math.round(selected.startMs / 1000 * rate);
  const end = next ? Math.round(next.startMs / 1000 * rate) : samples;
  if (start >= end || end > samples) throw new Error("Chapter range is outside the source audio track");
  return { start, end };
}

export async function checkAacClock(output: ReadableStream<Uint8Array>, samples: number, label: string) {
  const decoder = new TextDecoder();
  const error = () => new Error(label + " requires a continuous decoded AAC-LC clock");
  let pending = "", end = 0;
  function frame(line: string) {
    const row = line.trim();
    if (!row) return;
    const fields = row.split("|");
    const pts = fields[0] === "frame" && fields.find(field => /^pts=\d+$/u.test(field));
    const size = fields.find(field => /^nb_samples=\d+$/u.test(field));
    if (!pts || !size) throw error();
    const start = Number(pts.slice(4)), count = Number(size.slice(11));
    // Decode rather than inferring sample counts from packet duration: MP4
    // can stretch a packet to bridge a gap. The decoder has already removed
    // priming, but may include up to one frame of padding at the very end.
    if (start !== end || start >= samples || count < 1 || count > 1024) throw error();
    end = start + count;
  }
  for await (const chunk of output) {
    const lines = (pending + decoder.decode(chunk, { stream: true })).split("\n");
    pending = lines.pop()!;
    for (const line of lines) frame(line);
    if (pending.length > 1024) throw error();
  }
  frame(pending + decoder.decode());
  if (end < samples) throw error();
}

