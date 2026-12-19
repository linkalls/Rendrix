import { runAudioCommand as run } from "./audio-command";

async function packetDigest(stdout: ReadableStream<Uint8Array>) {
  const digest = new Bun.CryptoHasher("sha256"), dec = new TextDecoder();
  let pending = "", count = 0;
  const add = (line: string) => {
    const row = line.replace(/\r$/u, "");
    if (row.length > 4096 ||
        !/(?:^|\|)pts=-?\d+(?:\||$)/u.test(row) ||
        !/(?:^|\|)dts=-?\d+(?:\||$)/u.test(row) ||
        !/(?:^|\|)data_hash=SHA256:[a-f\d]{64}(?:\||$)/iu.test(row)) {
      throw new Error("Unexpected MP4 packet fingerprint");
    }
    // Include AAC priming/padding as well as compressed bytes and packet clocks.
    digest.update(row + "\n");
    count++;
  };
  for await (const chunk of stdout) {
    const rows = (pending + dec.decode(chunk, { stream: true })).split("\n");
    pending = rows.pop()!;
    if (pending.length > 4096) throw new Error("MP4 packet fingerprint exceeds 4096 characters");
    for (const row of rows) add(row);
  }
  pending += dec.decode();
  if (pending) add(pending);
  return { count, sha256: digest.digest("hex") };
}

export async function readMp4PacketDigest(path: string, stream: string, timeoutMs: number, signal?: AbortSignal) {
  return (await run(process.env.RENDRIX_FFPROBE || "ffprobe", [
    "-v", "error", "-protocol_whitelist", "file", "-f", "mov", "-select_streams", stream,
    "-show_packets", "-show_data_hash", "sha256",
    "-show_entries", "packet=pts,dts,duration,data_hash:packet_side_data=side_data_type,skip_samples,discard_padding",
    "-of", "compact=p=0:nk=0", path,
  ], "MP4 packet verification", timeoutMs, signal, packetDigest)).stdout;
}
