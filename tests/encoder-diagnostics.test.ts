import { expect, test } from "bun:test";
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));

test.skipIf(!process.env.RENDRIX_ENGINE || process.platform === "win32")(
  "render CLI reports a streaming encoder's stderr and preserves the previous output",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-encoder-failure-"));
    try {
      const wrapper = join(dir, "ffmpeg-wrapper");
      const entry = join(dir, "entry.jsx"), out = join(dir, "existing.mp4");
      await writeFile(entry, `export const config = {width:640,height:480,fps:30,durationInFrames:2};
        export default function Scene() { return <div style={{width:"100%",height:"100%",background:"blue"}}/>; }`);
      await writeFile(out, "previous complete output");
      await writeFile(wrapper, `#!/bin/sh
for arg do last="$arg"; done
case "$last" in
  *.partial.mp4)
    printf 'incomplete artifact' > "$last"
    if [ "$RENDRIX_ENCODER_FIXTURE_MODE" = late ]; then
      cat >/dev/null
      printf '%s\\n' 'encoder fixture: failure while writing the trailer' >&2
      exit 43
    fi
    printf '%s\\n' 'encoder fixture: rejected the pixel format' >&2
    exit 37 ;;
esac
exec "$RENDRIX_ENCODER_FIXTURE_FFMPEG" "$@"
`);
      await chmod(wrapper, 0o700);
      const binary = process.env.RENDRIX_FFMPEG || "ffmpeg";
      for (const [mode, stage, reason, code] of [
        ["early", "stopped accepting output frame", "rejected the pixel format", "37"],
        ["late", "after the last frame", "failure while writing the trailer", "43"],
      ] as const) {
        const r = Bun.spawnSync([process.execPath, cli, "render", entry, out, "--renderer", "cpu", "--encoder", "libx264", "--muted"],
          { stdout:"pipe",stderr:"pipe",timeout:20_000,env:{...process.env,RENDRIX_FFMPEG:wrapper,
            RENDRIX_ENCODER_FIXTURE_FFMPEG:binary,RENDRIX_ENCODER_FIXTURE_MODE:mode} });
        expect(r.exitCode).toBe(1);
        const log = r.stderr.toString();
        for (const part of [stage, "libx264", code, reason]) expect(log).toContain(part);
        expect(await readFile(out,"utf8")).toBe("previous complete output");
        expect((await readdir(dir)).some(name=>name.includes(".partial."))).toBe(false);
      }
    } finally { await rm(dir,{recursive:true,force:true}); }
  }, 40_000,
);
