import { expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { getCompositions, listCompositions, makeCancelSignal, renderFrames, renderMedia, renderStill, selectComposition, withPreviewSession } from "rendrix/render";

const input = fileURLToPath(new URL("./fixtures/remotion-scope/metadata-abort.jsx", import.meta.url));
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const entry = { input, remotionEntry: true };
const id = "Abortable";

test("pre-aborted selection preserves the caller's error without loading an entry", async () => {
  const reason = new Error("already cancelled");
  const signal = AbortSignal.abort(reason);
  const missing = "missing-entry.jsx";
  for (const result of [listCompositions(missing, { ...entry, signal }),
    selectComposition({ ...entry, input: missing, id, signal })]) {
    expect(await result.catch(error => error)).toBe(reason);
  }
});

test("migration cancellation rejects before loading missing entries and validates competing tokens", async () => {
  const { cancel, cancelSignal } = makeCancelSignal();
  const input = "missing-entry.jsx", composition = { id };
  const media = { input, composition, codec: "h264", outputLocation: "unused.mp4" } as const;
  cancel();
  const reason = cancelSignal.reason;
  cancel();
  expect(reason).toMatchObject({ name: "AbortError", message: "Rendrix render cancelled" });
  for (const operation of [
    getCompositions({ input, cancelSignal }), selectComposition({ input, id, cancelSignal }),
    renderMedia({ ...media, cancelSignal }), renderStill({ input, composition, cancelSignal }),
  ]) expect(await operation.catch(error => error)).toBe(reason);
  await expect(renderMedia({ ...media, signal: new AbortController().signal, cancelSignal }))
    .rejects.toThrow("not both");
  await expect(renderMedia({ ...media, ...({ cancelSignal: {} } as object) }))
    .rejects.toThrow("must be an AbortSignal");
});

const cases = ["list", "select", "video", "still", "sequence", "preview"] as const;
for (const kind of cases) test(`abort escapes stalled metadata during ${kind} before output setup`, async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-metadata-abort-"));
  const marker = join(dir, "started"), out = join(dir, "original.mp4");
  const controller = new AbortController();
  const reason = new Error("cancel metadata");
  try {
    await writeFile(out, "existing data");
    const options = { ...entry, signal: controller.signal, inputProps: { marker },
      composition: id, renderer: "cpu", engine: join(dir, "never-spawn") } as const;
    const operation = kind === "list" ? listCompositions(input, options)
      : kind === "select" ? selectComposition({ ...options, id })
      : kind === "video" ? renderMedia({ input, signal: options.signal, inputProps: options.inputProps,
          composition: { id }, codec: "h264", outputLocation: out, engine: options.engine })
      : kind === "still" ? renderStill({ ...options, out: join(dir, "unexpected.png") })
      : kind === "sequence" ? renderFrames({ ...options, out: join(dir, "unexpected-sequence") })
      : withPreviewSession(options, async () => { throw new Error("Unexpected preview session"); });
    // Attach a rejection observer immediately, including when setup fails.
    const observed = operation.catch(error => error);
    const deadline = Date.now() + 3000;
    while (!await Bun.file(marker).exists() && Date.now() < deadline) await Bun.sleep(10);
    expect(await readFile(marker, "utf8")).toBe("started");
    controller.abort(reason);
    expect(await observed).toBe(reason);
    expect(await readFile(marker + ".abort", "utf8")).toBe("observed");
    expect(await readFile(out, "utf8")).toBe("existing data");
    expect((await readdir(dir)).sort()).toEqual(["original.mp4", "started", "started.abort"]);
  } finally {
    controller.abort(reason);
    await rm(dir, { recursive: true, force: true });
  }
}, 8000);

test.skipIf(!process.env.RENDRIX_ENGINE)("an aborted metadata update preserves a valid MP4 and a fresh export can still replace it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-metadata-retry-"));
  const marker = join(dir, "started"), outputLocation = join(dir, "video.mp4");
  const controller = new AbortController();
  const reason = new Error("cancel this export");
  const options = { input, composition: { id }, codec: "h264",
    renderer: "cpu", outputLocation } as const;
  try {
    const initial = await renderMedia(options);
    expect(initial.probe.streams[0]).toMatchObject({ width: 64, height: 48, nb_read_frames: "2" });
    const original = await readFile(outputLocation);
    const pending = renderMedia({ ...options, signal: controller.signal, metadataTimeoutMs: 5_000, inputProps: { marker } }).catch(error => error);
    const deadline = Date.now() + 3000;
    while (!await Bun.file(marker).exists() && Date.now() < deadline) await Bun.sleep(10);
    expect(await readFile(marker, "utf8")).toBe("started");
    controller.abort(reason);
    expect(await pending).toBe(reason);
    expect((await readFile(outputLocation)).equals(original)).toBe(true);
    const replacement = await renderMedia({ ...options, frameRange: 1, overwrite: true, metadataTimeoutMs: 50 });
    expect(replacement.probe.streams[0]).toMatchObject({ width: 64, height: 48, nb_read_frames: "1" });
  } finally {
    controller.abort(reason);
    await rm(dir, { recursive: true, force: true });
  }
}, 20000);

test.skipIf(!process.env.RENDRIX_ENGINE)("migration cancel after the final frame protects the committed MP4 and allows retry", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-migration-cancel-"));
  const outputLocation = join(dir, "video.mp4");
  const options = { input, composition: { id }, codec: "h264", renderer: "cpu", outputLocation } as const;
  const { cancel, cancelSignal } = makeCancelSignal();
  try {
    await renderMedia(options);
    const original = await readFile(outputLocation);
    const frames: number[] = [];
    const pending = renderMedia({ ...options, overwrite: true, cancelSignal, frameRange: 0,
      onNativeProgress: ({ completedFrames, totalFrames }) => {
        frames.push(completedFrames);
        if (completedFrames === totalFrames) cancel();
      } });
    await expect(pending).rejects.toThrow("Rendrix render cancelled");
    expect(frames).toEqual([1]);
    expect(await readFile(outputLocation)).toEqual(original);
    expect(await readdir(dir)).toEqual(["video.mp4"]);
    const fresh = makeCancelSignal();
    const result = await renderMedia({ ...options, overwrite: true, frameRange: 1, cancelSignal: fresh.cancelSignal });
    expect(result.probe.streams[0].nb_read_frames).toBe("1");
  } finally {
    cancel();
    await rm(dir, { recursive: true, force: true });
  }
}, 20_000);

test("metadata deadline covers catalog and native output APIs without arming the caller's signal", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-metadata-deadline-"));
  const marker = join(dir, "started"), outputLocation = join(dir, "existing.mp4");
  const controller = new AbortController();
  const metadataTimeoutMs = 50;
  const options = { input, metadataTimeoutMs, signal: controller.signal, inputProps: { marker } };
  const scoped = { ...options, remotionEntry: true };
  const engine = join(dir, "never-spawn");
  const composition = { id };
  try {
    await writeFile(outputLocation, "existing data");
    const launches = [
      () => listCompositions(input, scoped),
      () => getCompositions(scoped),
      () => selectComposition({ ...scoped, id }),
      () => renderMedia({ ...options, composition, engine, codec: "h264", outputLocation }),
      () => renderStill({ ...options, composition, engine, output: join(dir, "unexpected.png") }),
      () => renderFrames({ ...options, composition, engine, outputDir: join(dir, "unexpected-sequence") }),
      () => withPreviewSession({ ...scoped, composition: id, engine }, async () => { throw new Error("Unexpected preview"); }),
    ];
    for (const launch of launches) {
      await expect(launch()).rejects.toThrow("timed out waiting for calculateMetadata after 50 ms");
      expect(await readFile(marker, "utf8")).toBe("started");
      expect(await readFile(marker + ".abort", "utf8")).toBe("observed");
      expect(controller.signal.aborted).toBe(false);
      await rm(marker);
      await rm(marker + ".abort");
    }
    expect(await readFile(outputLocation, "utf8")).toBe("existing data");
    expect(await readdir(dir)).toEqual(["existing.mp4"]);
    expect(await selectComposition({ input, id, remotionEntry: true, metadataTimeoutMs })).toMatchObject({ width: 64, height: 48 });
    for (const invalid of [0, 0.5, -1, 2_147_483_648, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(listCompositions("missing-entry.jsx", { metadataTimeoutMs: invalid })).rejects.toThrow("metadataTimeoutMs");
    }
  } finally {
    controller.abort();
    await rm(dir, { recursive: true, force: true });
  }
}, 8000);

test("CLI metadata deadline protects explicit outputs and does not create an automatic one on failure", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-cli-metadata-deadline-"));
  const output = join(dir, "video.mp4"), marker = join(dir, "started");
  try {
    await writeFile(output, "existing data");
    for (const destination of [["--out", output], []]) {
      const proc = Bun.spawnSync([process.execPath, cli, "render", input, "--remotion-entry",
        "--composition", id, ...destination, "--metadata-timeout-ms", "50", "--props", JSON.stringify({ marker })],
      { cwd: dir, stdout: "pipe", stderr: "pipe", timeout: 4_000 });
      expect(proc.exitCode).toBe(1);
      expect(proc.stderr.toString()).toContain("timed out waiting for calculateMetadata after 50 ms");
      expect(await readFile(marker + ".abort", "utf8")).toBe("observed");
      await rm(marker);
      await rm(marker + ".abort");
    }
    expect(await readFile(output, "utf8")).toBe("existing data");
    expect(await readdir(dir)).toEqual(["video.mp4"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 8000);
