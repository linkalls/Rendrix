import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const engine = process.env.RENDRIX_ENGINE ? resolve(process.env.RENDRIX_ENGINE) : undefined;
const withEntry = async (fn: (dir: string, entry: string) => Promise<void>) => {
  // macOS reports a canonical cwd (e.g. /private/var), even if TMPDIR uses /var.
  const dir = await mkdtemp(join(await realpath(tmpdir()), "rendrix-still-name-"));
  try {
    const entry = join(dir, "entry.jsx");
    await Bun.write(entry, `
      import { AbsoluteFill, Artifact, Composition, registerRoot, useCurrentFrame } from "remotion";
      let metadataCalls = 0;
      const Scene = ({collision}) => {
        const frame = useCurrentFrame();
        const filename = "notes/frame-" + frame + ".txt";
        return <AbsoluteFill style={{backgroundColor: frame === 2 ? "red" : "blue"}}>
          <Artifact filename={filename} content={"日本語:" + frame} />
          {collision ? <Artifact filename={filename + "/conflict.txt"} content="conflict" /> : null}
        </AbsoluteFill>;
      };
      const common = {component:Scene,width:96,height:64,durationInFrames:3,fps:24};
      registerRoot(() => <>
        <Composition {...common} id="Named" calculateMetadata={async ({props,isRendering})=>{
          if (++metadataCalls !== 1 || !isRendering) throw new Error("Expected a single export metadata call");
          return {defaultOutName:props.name};
        }} defaultProps={{name:"表紙 一"}} />
        <Composition {...common} id="Fallback" />
      </>);
    `);
    await fn(dir, entry);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};
async function invoke(cwd: string, input: string, command: "still" | "render", ...flags: string[]) {
  const child = Bun.spawn([process.execPath, cli, command, input, "--remotion-entry", "--renderer", "cpu", ...flags],
    { cwd, env: { ...process.env, ...(engine ? { RENDRIX_ENGINE: engine } : {}) }, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
  ]);
  return { stdout, stderr, code };
}

test("implicit still output rejects untrusted names, ambiguous selections and linked directories", () => withEntry(async (dir, input) => {
  for (const [flags, expected] of [
    [[], "Choose a composition"],
    [["Missing"], "Unknown composition: Missing"],
    [["Named", "--props", '{"name":"../outside"}'], "must be a filename stem"],
    [["Named", "--props", '{"name":"NUL.jpeg"}'], "must be a filename stem"],
    [["Named", "--artifacts-dir", "out"], "must not overlap a media or stills output"],
    [["Named", "--frame", "3"], "valid index"],
    [["Named", "--image-format", "jpeg", "--transparent"], "requires PNG or WebP"],
  ] as const) {
    const r = await invoke(dir, input, "still", ...flags);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain(expected);
  }
  expect(await readdir(dir)).toEqual(["entry.jsx"]);
  const elsewhere = join(dir, "elsewhere");
  await mkdir(elsewhere);
  await symlink(elsewhere, join(dir, "out"), process.platform === "win32" ? "junction" : "dir");
  const linked = await invoke(dir, input, "still", "Named");
  expect(linked.code).toBe(1);
  expect(linked.stderr).toContain("out directory must be a real directory");
  expect(await readdir(elsewhere)).toEqual([]);
}), 30_000);

test.skipIf(!engine)("implicit still output preserves originals and matches explicit CPU output", () => withEntry(async (dir, input) => {
  const still = async (...flags: string[]) => {
    const r = await invoke(dir, input, "still", ...flags);
    if (r.code !== 0) throw new Error(r.stderr);
    return JSON.parse(r.stdout) as { out: string; frames?: number };
  };
  const named = join(dir, "out", "表紙 一.png");
  expect((await still("Named", "--frame", "-1")).out).toBe(named);
  const png = new Uint8Array(await Bun.file(named).arrayBuffer());
  expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  const explicit = await still("Named", "explicit.png", "--frame", "-1", "--props", '{"name":"../ignored"}');
  expect(explicit.out).toBe(join(dir, "explicit.png"));
  expect(new Uint8Array(await Bun.file(explicit.out).arrayBuffer())).toEqual(png);
  const current = await still("different-frame.png", "--composition", "Named");
  expect(new Uint8Array(await Bun.file(current.out).arrayBuffer())).not.toEqual(png);
  const blocked = await invoke(dir, input, "still", "Named");
  expect(blocked.code).toBe(1);
  expect(blocked.stderr).toMatch(/already exists/i);
  expect(new Uint8Array(await Bun.file(named).arrayBuffer())).toEqual(png);
  await still("Named", "--overwrite=true");
  expect(new Uint8Array(await Bun.file(named).arrayBuffer())).not.toEqual(png);
  const jpeg = await still("--composition", "Fallback", "--image-format", "jpeg", "--jpeg-quality", "81");
  expect(jpeg.out).toBe(join(dir, "out", "Fallback.jpeg"));
  expect([...new Uint8Array(await Bun.file(jpeg.out).slice(0, 3).arrayBuffer())]).toEqual([255, 216, 255]);
  const webp = await still("Fallback", "--image-format", "webp", "--transparent");
  expect(webp.out).toBe(join(dir, "out", "Fallback.webp"));
  const header = new Uint8Array(await Bun.file(webp.out).slice(0, 12).arrayBuffer());
  expect(new TextDecoder().decode(header.subarray(8))).toBe("WEBP");
}), 60_000);

test.skipIf(!engine)("scoped render accepts a bare composition ID without rewriting explicit paths", () => withEntry(async (dir, input) => {
  const mp4 = await invoke(dir, input, "render", "Fallback");
  if (mp4.code !== 0) throw new Error(mp4.stderr);
  const file = join(dir, "out", "Fallback.mp4");
  const probe = Bun.spawnSync([process.env.RENDRIX_FFPROBE || "ffprobe", "-v", "error", "-select_streams", "v:0",
    "-show_entries", "stream=codec_name,width,height,nb_frames", "-of", "json", file]);
  if (probe.exitCode !== 0) throw new Error(probe.stderr.toString());
  expect(JSON.parse(probe.stdout.toString()).streams[0]).toEqual({ codec_name:"h264", width:96, height:64, nb_frames:"3" });
  const explicit = await invoke(dir, input, "render", "source.mp4", "--composition", "Fallback");
  if (explicit.code !== 0) throw new Error(explicit.stderr);
  expect(await Bun.file(join(dir, "source.mp4")).exists()).toBe(true);
}), 60_000);


test.skipIf(!engine)("implicit video and still destinations support artifacts without clobbering outputs", () => withEntry(async (dir, input) => {
  for (const [command, extension, sidecars, frameFlags, frames] of [
    ["render", "mp4", "video-data", ["--frames", "1-2"], [1, 2]],
    ["still", "png", "still-data", ["--frame", "2"], [2]],
  ] as const) {
    const result = await invoke(dir, input, command, "Named", "--artifacts-dir", sidecars, ...frameFlags);
    if (result.code !== 0) throw new Error(result.stderr);
    const destination = join(dir, "out", "表紙 一." + extension);
    const bytes = await Bun.file(destination).bytes();
    expect(bytes.length).toBeGreaterThan(100);
    if (command === "render") {
      const probe = Bun.spawnSync([process.env.RENDRIX_FFPROBE || "ffprobe", "-v", "error",
        "-select_streams", "v:0", "-show_entries", "stream=codec_name,nb_frames", "-of", "json", destination]);
      if (probe.exitCode !== 0) throw new Error(probe.stderr.toString());
      expect(JSON.parse(probe.stdout.toString()).streams[0]).toEqual({ codec_name:"h264", nb_frames:"2" });
    } else {
      expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    }
    expect((await readdir(join(dir, sidecars, "notes"))).sort()).toEqual(frames.map(frame => "frame-" + frame + ".txt"));
    for (const frame of frames) {
      expect(await Bun.file(join(dir, sidecars, "notes", "frame-" + frame + ".txt")).text()).toBe("日本語:" + frame);
    }
    for (const overwrite of [false, true]) {
      const failed = await invoke(dir, input, command, "Named", "--artifacts-dir", "failed", ...frameFlags,
        ...(overwrite ? ["--overwrite=true", "--props", '{"collision":true}'] : []));
      expect(failed.code).toBe(1);
      expect(failed.stderr).toMatch(overwrite ? /EEXIST|already exists/i : /already exists/i);
      expect(await readdir(dir)).not.toContain("failed");
      expect(await Bun.file(destination).bytes()).toEqual(bytes);
    }
  }
}), 60_000);
