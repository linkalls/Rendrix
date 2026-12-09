import {expect, test} from "bun:test";
import {makePreviewReplyReader} from "../packages/rendrix/src/preview-reply-reader";

function fromChunks(chunks: readonly Uint8Array[]) {
  return makePreviewReplyReader(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  }));
}

test("preview frame bytes can share chunks with JSON and contain newlines", async () => {
  const image = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 123, 0, 255]);
  const header = Buffer.from('{"complete":true,"byte_length":11}\n');
  const next = Buffer.from('{"closed":true}\n');
  const reader = fromChunks([header.subarray(0, 9),
    Buffer.concat([header.subarray(9), image.subarray(0, 6)]),
    Buffer.concat([image.subarray(6), next])]);
  expect(await reader.read()).toEqual({complete: true, byte_length: 11});
  expect(await reader.readBytes(11)).toEqual(image);
  expect(await reader.read()).toEqual({closed: true});
  await reader.dispose();
});

test("invalid or truncated preview payloads never return a partial image", async () => {
  for (const length of [NaN, 0, -1, 1.1, 272 * 1024 * 1024 + 1]) {
    const reader = fromChunks([]);
    await expect(reader.readBytes(length)).rejects.toThrow("Invalid preview image byte length");
    await expect(reader.read()).rejects.toThrow("reader is closed");
  }
  const reader = fromChunks([new Uint8Array([1, 2, 3])]);
  await expect(reader.readBytes(4)).rejects.toThrow("Truncated preview image");
  await expect(reader.read()).rejects.toThrow("reader is closed");
});
