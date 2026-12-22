# Native authoring and export API

## Export a slice

```ts
import { render } from "rendrix/render";

const controller = new AbortController();
await render({
  input: "project.tsx",
  composition: "Main",
  out: "artifacts/slice.mp4",
  renderer: "cpu",
  startFrame: 60,
  endFrame: 120,
  signal: controller.signal,
});
```

`startFrame` is inclusive and defaults to zero. `endFrame` is exclusive and defaults to the composition duration. Alternatively, set `frames` to a positive count from `startFrame`. The CLI equivalents are `--start`, `--end` and `--frames N` (count). `--frames START-END` is an alternative with an **inclusive** last frame; `--frames START-` runs to the end. Do not combine these range forms with `--start` or `--end`.

Composition hooks, CSS time and soundtrack positions use the authored frame number. The output video begins at zero, including raw frame and still indexing. Audio samples use the existing 48 kHz composition clock before the MP4 is rebased. A WAV passed as `audioWav` is anchored at composition frame zero. `audioTracks` accepts up to 2,048 scheduled cues (up to 64 simultaneous tracks including scene audio) from 16/22.05/24/32/44.1/48/96 kHz mono or stereo PCM16 or PCM24 RIFF/WAV inputs and keeps their trims, gains, fades and timing independent. Canonical paths share one decoded source per export and decoding mode. Use `normalize: true` on an audio track to have FFmpeg decode its first audio stream and resample it to 48 kHz stereo. Normalized PCM is bounded to 64 MiB per source with a 30-second decode deadline. Trim offsets use the resampled 48 kHz clock.

The AbortSignal can interrupt a pending native acknowledgement, write or engine wait before finalization. The CLI passes SIGINT and SIGTERM through the same path. Synchronous authoring and plugin hooks can delay cancellation. Once finalization starts, the worker verifies and publishes the staged MP4, without listening for cancellation.

Set `timeoutMs` or CLI `--timeout-ms N` to bound each native write, acknowledgement, finalization wait and worker exit. Without this option the export has no Bun-side operation deadline. The deadline applies to the native protocol; it does not limit authoring or plugin hooks. Cleanup allows a short grace period for Rust to exit, then escalates to its process group on Unix or the Windows process-tree command. A timeout before publication preserves the previous MP4. If publication has already happened by the time the client notices a timeout, the new MP4 can be present. Raw frames are staged before publication. PNG stills are written incrementally. Silent native preview also accepts `timeoutMs` or CLI `--timeout-ms N` for each native protocol operation. Its default is 60 seconds per operation.

Use `metadataTimeoutMs` (CLI: `--metadata-timeout-ms N`) to set an opt-in deadline per `calculateMetadata` callback, including catalog, media, stills, image sequences and preview. It is separate from `timeoutMs` and does not bound entry bundling or synchronous project code. On expiry, only the callback’s `abortSignal` is aborted, its result is discarded, and the caller receives a timeout error before the worker publishes any output. The callback must cooperate to actually stop its own work. Caller cancellation preserves its original error; the caller’s signal is not aborted by a timeout.

Pass `--no-overwrite` to the render CLI or set `overwrite: false` in the API to publish the MP4 via a same-directory hard link and reject an existing destination, including a concurrent winner. The output filesystem must support hard links. The synchronous `onProgress` callback reports acknowledged frames, including a one-based count and the absolute composition frame. The last callback runs before audio muxing and output publication. Use `rendrix render --progress` to emit the same events as JSON payloads prefixed with `Rendrix progress ` on stderr. Keep listening after the last frame: container exports emit `Rendrix status {"phase":"finalizing"}` before verification and publication, then `Rendrix status {"phase":"complete"}` only after successful export, including any requested audio or artifact sidecars. A failed export may report `finalizing` but does not report `complete`; check the process exit status. Image sequences use the same frame prefix and emit `complete` after the last file, without a container-finalization event. Stdout remains the final render result JSON.

### AudioClip

Use `<AudioClip src="./voice.mp3" durationInFrames={90} />` inside a composition or a Sequence. Sources can use local paths and file URLs. The audio component takes an optional `from`, rational `trimStart` in seconds, volume or a frame-based volume callback, mute, and fade lengths in frames. It renders sound in MP4 exports. Still and preview frames use visual markup.

AudioClips mix with programmatic tracks on the same 48 kHz composition clock. Native exports retain up to 16 decoded sources and 128 MiB of decoded PCM. Exports containing AudioClips spool up to 512 MiB of interleaved PCM before AAC encoding. Scoped Remotion entry mode also supports a subset of `Audio` with local sources, volume, mute and trim. Clips support pitch-preserving playback rates from 0.5× to 2× through FFmpeg atempo. Native AudioClip exposes this as `tempo={{ rate, end }}`, where the optional rational end is applied together with the trim start before processing. FFmpeg may round or shorten the processed tail. Each unique source, trim and tempo combination consumes a decoded-cache slot. Scoped Audio accepts `loop` and repeats the trimmed interval until the enclosing timeline ends. Numeric volumes and extending callbacks can loop to the decoded source end at a changed speed. The composition clock schedules each repetition from its exact duration, and a short processed tail leaves silence before the next cycle. Native AudioClip accepts `loop={{ end }}`, with a rational end in seconds. At normal speed, omitting the end uses the decoded source endpoint, and explicit endpoints must be within the decoded source. To combine native AudioClip tempo and looping, specify the same end in `loop` and `tempo`, and set `loop.rate` to the rational equivalent of `tempo.rate`. Express the trim bounds in composition frames with FPS as their denominator. Native AudioClip callbacks continue on the clip timeline. Scoped Audio uses `loopVolumeCurveBehavior="repeat"` by default and resets callback time at each explicit trim boundary. With no authored trim end, the scoped adapter can also repeat the curve for a local 48 kHz PCM16 mono/stereo RIFF WAV whose end is on a composition frame and trim start is on a sample. For other sources, specify the end or select `"extend"` to keep clip time.

## Compose media and captions

```tsx
import { Captions, Loop, Series, Transition, VideoClip, parseSrt } from "rendrix";

const captions = parseSrt("1\\n00:00:00,000 --> 00:00:02,000\\nこんにちは");
export function Scene() {
  return <>
    <Series>
      <Series.Item durationInFrames={60}>
        <Transition durationInFrames={60} inFrames={8}>
          <Loop durationInFrames={30} times={2}>
            <VideoClip src="./clip.mp4" durationInFrames={30}
              trimStart={{ numerator: 3, denominator: 2 }}
              style={{ width: "100%", height: "100%", objectFit: "cover" }} />
          </Loop>
        </Transition>
      </Series.Item>
    </Series>
    <Captions cues={captions} />
  </>;
}
```

`VideoClip` decodes silent local video through FFmpeg and selects frames by exact presentation timestamps. `trimStart` and `trimEnd` are rational seconds, and `playbackRate` is a positive rational multiplier. Inputs require a known endpoint and strictly increasing presentation timestamps. Canonical MP4/MOV display matrices for 90°, 180°, and 270° rotation are applied during local decoding without rewriting the source. Matrices with translation, mirroring, non-right-angle rotation or other transforms require normalization first. The decoder limits an export to four inputs, 1,000,000 frame timestamps per input, a 64 MiB raw image per frame and a separate 64 MiB frame cache. CPU exports pass decoded frames directly to the renderer; GPU/hybrid exports and native preview keep the existing PNG transport. Set `RENDRIX_EXPERIMENT_RAW_VIDEO=0` to compare against PNG transport on CPU. For native looping, set `loop` with an explicit `trimEnd` within the source duration. `durationInFrames` still sets the total visible timeline length. Add AudioClips or programmatic audio tracks for sound.

A native `VideoClip` or a scoped `OffthreadVideo muted` can be placed in a visual `Sequence` with a non-unit playback rate. The parent and clip rates multiply before PTS selection; the source trim still applies at the media clock. The frame fraction and each authored Sequence rate must fit in the bounded native rational representation (denominator at most one million), so unsupported precision fails instead of sampling the wrong frame. For a clip with audio, its combined rate must be 0.5–2, its enclosing cuts/trim/fade positions must land on whole output frames. The existing audio pitch policy applies to the combined rate. A clip’s own loop can have a fractional output-frame period and uses exact native sample boundaries; an explicit media trim end is still required for a repeating volume callback.

Set `audioStreamIndex={1}` on native `AudioClip` or a scoped `Audio`, `Html5Audio`, `Video`, `Html5Video` or `OffthreadVideo` to select the second audio stream of a local file during export. Indexing counts audio streams only, starting at zero; it does not select a stereo channel. The default is the first audio stream. An explicit missing stream fails export instead of silently using another track. This does not switch tracks in the browser player or add automatic fallback among undecodable tracks.

For pitch that follows changes in speed during native export, pass `preservePitch={false}` on the scoped audio/video adapters or set `preservePitch: false` in native `AudioClip`'s `tempo`. Existing exports preserve pitch unless this is set explicitly. Source audio is trimmed before the speed change, and the playback sample rate is rounded to the nearest hertz before conversion back to the 48 kHz mix clock. The 0.5×–2× audio rate limits still apply. Set `toneFrequency` (0.5–2, default 1) on the same scoped adapters or in native `AudioClip`'s `tempo` to multiply pitch independently of speed. It compounds with `preservePitch={false}` when used together. Browser playback controls and Remotion's wider 0.01–0.5 pitch range are not supported.

Scoped Remotion entry mode exposes `Video`, `Html5Video` and `OffthreadVideo` for local sources using the same PTS selection. At playback rates from 0.5× to 2×, the native renderer mixes the first audio track by default. Speed changes preserve pitch and apply after source trimming. Set `muted={true}` to disable it, or use `volume` to scale it. Video and audio share the first decoded video PTS as their source origin, so delayed audio starts retain their offset. Sources without an audio stream stay silent. Unmuted loops restart audio at the native sample boundary for the exact trimmed video cycle, including fractional frame durations at non-unit speeds. Silence fills the remaining interval when the processed audio is shorter than the cycle. Rates outside 0.5×–2× require `muted={true}`. These components accept inline `style`, `trimBefore` and `trimAfter` in composition frames, including the legacy `startFrom` and `endAt` names. As with `Audio` / `Html5Audio`, an integer `durationInFrames` caps the source range from the trim start, without overriding a shorter trim end. These are native adapters, not browser HTML media elements. `playbackRate` accepts a positive finite number whose reduced decimal numerator and denominator each fit in 1,000,000. Source time is the trim start plus the local frame multiplied by the rate. The trim end is exclusive. Without looping, slow playback extends the visible interval and fast playback shortens it. To loop, set `loop` and provide an explicit end using `trimAfter`, `endAt`, or `durationInFrames` within the source duration. Rendrix wraps source time over that interval using exact arithmetic, retaining fractional progress across the boundary. Use a Sequence to bound playback on the timeline. Format support depends on the installed FFmpeg and source metadata.

`Series.Item` places clips consecutively. `Loop` restarts local frame numbering and accepts an optional repeat count. `Transition` offers `fade`, `slide`, `wipe` and `scale`; overlap sequences explicitly for crossfades. `parseSrt` handles BOMs, CRLF and multiline cues. `Captions` treats cue content as literal text and displays cues on a half-open timeline. `parseWebVtt` accepts timestamped plain-text cues, optional cue IDs and NOTE blocks. Cue positioning, regions and style blocks return errors.

## Add an export plugin

```ts
import type { RendrixPlugin } from "rendrix";

export const plugins: RendrixPlugin[] = [{
  name: "example/overlay",
  transformFrame({ html, compositionFrame }) {
    return { html: html.replace("</body>", `<aside>${compositionFrame}</aside></body>`) };
  },
}];
```

Native inputs may export `plugins`. Programmatic `render({ plugins })` works for native and scoped Remotion entries. Setup follows declaration order (module first, then API), frame patches compose in that order and teardown runs in reverse. The export context contains the config, props, range, paths, renderer and optional signal. Each frame carries its composition and output indices. Hooks can transform HTML. The preview API uses the underlying composition without export hooks. Load only trusted plugins because hooks execute with the Bun process's permissions.


## External audio manifests

Use `--audio-tracks PATH` with `rendrix render` for video or audio-only output,
or with `rendrix preview` for an audio/video snapshot. This is an alternative
to `--audio-wav`, not an additional input. It is not supported for GIF, stills
or image sequences. Use a local JSON array with 1 to 2,048 objects (up to 512 KiB):

```json
[
  {"path": "voice.wav", "startFrame": 15, "gain": 0.9},
  {"path": "music.mp3", "normalize": true, "startFrame": 0,
   "durationFrames": 120, "gain": 0.2, "fadeInFrames": 12, "fadeOutFrames": 20}
]
```

The manifest paths are relative to the JSON file unless absolute. Multiple cues may share a source
with independent trims. Non-normalized 48 kHz PCM16 and PCM24 RIFF/WAVs are read in
frame-sized windows, with at most 16 WAV readers open at any time. All other
inputs still share the limits of 16 decoded source variants and 128 MiB of
decoded PCM with audio from the scene. At most 64 authored cues may overlap,
including active scene audio on exported frames. Frame values
use the composition clock, not the exported clip’s clock. `trimSamples`, if
present, uses the mixer’s 48 kHz clock after any input resampling. Omit
`durationFrames` to run until composition end, with silence after the source
ends. Give successive cues their own durations to avoid overlapping silent
tails. Native input is mono/stereo PCM16 or PCM24 RIFF/WAV at 16, 22.05, 24, 32, 44.1, 48 or 96 kHz, including canonical extensible PCM. When needed, the renderer resamples to the 48 kHz mix clock under the buffered decode limits. `normalize: true` asks local FFmpeg to
decode and resample an alternate format under the usual size and duration
limits. The `renderMedia` API accepts `audioTracks` (paths relative to the
calling process), or `audioWav` for a single bed.

## Batch export from one entry

```sh
bun run rendrix render-batch src/lesson.tsx --out-dir out/review --dry-run
bun run rendrix render-batch src/lesson.tsx --out-dir out/review --frames 30-59 --muted --renderer cpu
bun run rendrix render-batch src/index.tsx --remotion-entry --out-dir out/review --composition Asuka --composition Hakuho --progress
bun run rendrix render-batch src/lesson.tsx --out-dir out/av1 --codec av1 --pixel-format yuv420p10le --crf 32 --av1-preset draft
```

Use `--artifacts-dir out/sidecars` (API: `artifactsDir`) to save frame
`<Artifact>` files. Choose a new directory with an existing parent, separate
from `--out-dir`. Each video gets its own subdirectory named after its output
filename, such as `out/sidecars/Asuka.mp4/`, so compositions can emit the same
artifact filename. Dry-run shows the planned locations without creating them;
jobs that emit nothing leave no sidecar directory. Audio-only jobs are rejected
before rendering. An interrupted batch keeps completed videos and their
sidecars. Resume with a **new** artifacts directory and `--skip-existing` to
continue missing videos; existing videos are neither re-rendered nor checked
for missing sidecars.

For an editing pipeline that expects an audio stream in every video, add
`--enforce-audio-track` (API: `enforceAudioTrack: true`). Silent compositions
receive silence in the output codec's audio format; authored and supplemental
audio are still mixed normally. The dry-run plan shows the flag on each job.
This option conflicts with `--muted` and rejects GIF and audio-only compositions
before starting the batch. To resume, use MP4 output with
`--skip-existing --verify-existing`: a missing or truncated audio track stops
the batch without replacing the file.

Export all registered compositions in registration order, or repeat `--composition ID` to select them in your own order. The command evaluates the root once, resolves each selected composition's metadata once in export mode, and renders one composition at a time by default. It uses each composition's `defaultOutName` (or ID) and `defaultCodec` (or H.264 MP4); `--codec` overrides the codec for every selected composition. Shared `--props`, config overrides and local fonts also apply to the selected exports. Use `--frames N` for the first N source frames, `--frames START-END` for a zero-based inclusive interval, or `--frames START-` through each composition’s last frame. List intervals such as `--frames 0-29,120-149` to splice only those scenes into one clip per composition. Intervals are ordered chronologically, cannot overlap and must fit every selected timeline before any output starts. The output timeline has no gaps; audio follows the same cuts. A list of intervals supports the usual video and audio outputs except GIF (which still accepts one contiguous range). Clips keep their composition-derived names, so use a separate output directory to avoid collisions with full exports. Use a named Rendrix root or a trusted project with a Remotion registration entry.

To export different excerpts from one batch, use `--cuts cuts.json` instead of `--frames` (API: `compositionRanges`). For example:

```json
[
  {"id":"Asuka","ranges":[{"startFrame":30,"endFrame":90},{"startFrame":120}]},
  {"id":"Hakuho","ranges":[{"startFrame":0,"endFrame":60}]}
]
```

Manifest frame numbers are zero-based, with an **exclusive** `endFrame`; leave the end out to go through the last frame. This differs from the inclusive CLI shorthand `--frames START-END`. Unlisted compositions export in full. You can use the same manifest when selecting a subset with `--composition`, but every manifest ID must exist in the entry. Selected cuts are sorted and validated against their resolved duration before any output. Use `--dry-run` to check the resulting intervals and durations. Keep a separate output directory when changing cuts: resume verification cannot distinguish two cuts with the same duration.

Use `--chapter-manifest chapters.json` (API: `compositionSourceChapters`) to add a different MP4 chapter list to each composition:

```json
[
  {"id":"Asuka","chapters":[{"startFrame":0,"title":"導入"},{"startFrame":120,"title":"復習"}]},
  {"id":"Hakuho","chapters":[{"startFrame":0,"title":"白鳳文化"}]}
]
```

Each list begins at source frame zero, with increasing starts within the resolved composition. The manifest can be combined with either shared `--frames` or per-composition `--cuts`. The chapter active when an excerpt begins starts at the packed cut point, and omitted intervals do not introduce extra markers. The plan shows the mapped `chapters` in **output** frames. Unlisted outputs are unchanged. Listed, selected outputs must be MP4; a bad chapter in a later composition stops the batch before the first file is written. With `--verify-existing`, a chaptered MP4 must also match the planned titles and times within FFprobe's millisecond precision. Plain `--skip-existing` does not check this.

Use `--caption-manifest captions.json` (API: `compositionCaptions`) to add selectable subtitles to particular MP4s. The **batch** manifest is an array of objects with a composition ID and its tracks:

```json
[
  {"id":"Asuka","tracks":[{"file":"asuka-ja.srt","language":"jpn"},{"file":"asuka-en.vtt","language":"eng"}]},
  {"id":"Hakuho","tracks":[{"file":"hakuho.srt","language":"jpn"}]}
]
```

File paths on the CLI are relative to the manifest; SDK paths are relative to the working directory. Use local UTF-8 SRT or WebVTT (max 16 tracks per composition) with the original composition clock. Each retained cue is clamped and shifted to the packed output, including with `--cuts`. The batch fails before writing if a selected subtitle track is malformed, assigned to a non-MP4, or has no retained cues. `--dry-run` shows language and cue count, not paths or text. The first track is the default. Subtitle remux preserves the video, audio and chapters. With `--verify-existing`, an existing captioned MP4 must also match planned languages, defaults, and cue text and millisecond timing. This still does not prove the source picture or audio matches. Plain `--skip-existing` leaves files alone without these checks.

Use `--props-manifest props.json` (SDK: `compositionProps`) to give selected compositions different input data without changing TSX:

```json
[
  {"id":"Asuka","props":{"heading":"飛鳥文化","questions":[1,2]}},
  {"id":"Hakuho","props":{"heading":"白鳳文化","questions":[3,4]}}
]
```

The override order is composition defaults, shared `--props` or `inputProps`, then the manifest entry for the chosen ID. Top-level values replace each other; nested objects are not merged. Resolved composition props go to its `calculateMetadata` and component, so they can affect duration and output naming. The shared entry and Remotion's `getInputProps()` still see only the shared input, not per-composition overrides. Unlisted compositions use their normal shared inputs. Unknown or duplicate IDs fail before export.

Use `--narration-manifest narration.json` (API: `compositionNarration`) to supply a different WAV soundtrack for each composition:

```json
[
  {"id":"Asuka","wav":"voice/asuka.wav"},
  {"id":"Hakuho","wav":"voice/hakuho.wav","startFrame":30}
]
```

Use `--sample-rate 44100` or `--sample-rate 48000` (API: `sampleRate`) to override the output rate for all selected compositions. This is independent of the input WAV rate. Preflight checks the requested rate against every output, and rejects the batch before export if any combination is unsupported. Omit the override to use composition metadata or the normal codec default.

Attach a local classic RIFF PCM16/PCM24 WAV (mono or stereo, 16, 22.05, 24, 32, 44.1, 48 or 96 kHz), relative to the manifest on the CLI or the working directory in the SDK. Canonical uncompressed WAVs are checked before outputs start. Use 48 kHz for long narration; other rates use the native mixer's bounded resampling path. By default the WAV starts at original source frame 0. Set `startFrame` to delay it by a whole number of frames on the original composition clock (for example, 30 frames is one second at 30 fps). Then `--cuts` or `--frames` retain only the matching audio; cuts never move the start relative to the original frames. A WAV that overlaps none of the selected ranges is rejected. If it ends during the selection, it contributes no sound for the rest. This is a supplemental soundtrack, not a replacement for audio authored in the scene. Use an audio-capable codec and don't specify `--muted` for selected outputs with WAVs. `--dry-run` lists the input layout, duration and retained overlap without exposing paths. `--verify-existing` also requires an audio stream for a narrated MP4: it does **not** certify matching WAV content in the final mix.

Batch-wide `--crf`, `--pixel-format` and `--av1-preset` (API: `crf`, `pixelFormat`, `av1Preset`) let you change video encoding without editing lesson source. A format explicitly overrides each composition's `defaultPixelFormat`, even when you select standard `yuv420p`. The other supported choices are `yuv422p`/`yuv444p` for H.264 MP4/MKV and `yuv420p10le` for H.265 or AV1. These batch format options do not select alpha, GIF palettes, or ProRes profiles. All selected outputs must accept the same options, so select video IDs or explicitly override the codec for mixed projects. Resume verification checks the resulting pixel format, not CRF or preset; use another output directory when you want existing files re-encoded with different quality settings.

Use `--muted` for visual review clips: it leaves the source frame range, FPS and pixels unchanged but omits the soundtrack. If any selected composition would produce an audio-only file, the whole batch fails before export. Select video compositions, or pass an explicit video codec. Muting does not skip trusted project code, metadata, or assets used by the visuals.

The batch plans all filenames before the first export and refuses duplicates, including case-only differences, unsafe names, or existing destination files. It never overwrites. If a render fails or is cancelled, completed outputs remain in the directory and later exports do not start. Select only the unfinished IDs to continue, or reuse the same arguments and directory with `--skip-existing`. Pass at most 64 IDs. Finished files are reported on stderr as they complete; `--progress` adds per-composition frame progress there. A successful batch prints JSON with the new `outputs` on stdout. With `--skip-existing`, it also includes a separate `skipped` array of composition IDs and paths. If nothing is missing, the command starts no native renderer. This option only checks for non-empty regular files at the planned names, not whether they match the source, props, or export settings. It refuses empty files, symlinks, and directories. Add `--verify-existing` (API: `verifyExisting: true`) to verify all existing H.264, H.265 and AV1 MP4s before rendering any missing output. It checks actual video packet count and presentation timestamps, codec, pixel format (including bit depth), scaled size, FPS, start and duration against the resolved export. Each expected frame time must have one packet; reordered B-frames are allowed. A muted plan also requires that the MP4 have no audio track. An unmuted plan allows zero or one audio stream (one is required when supplemental narration is planned). If present, it must be AAC at the resolved export rate: the explicit batch override if set, otherwise the composition metadata rate or 48 kHz. This does not compare the audio content. The plan and skipped output reports mark checked files with `verification: "mp4-packets"`. The same check is available with `--dry-run`. Verification reads the local file with FFprobe, not the renderer, and allows up to 30 seconds per file (or a shorter `--timeout-ms`). A mismatch or an existing non-MP4 aborts without overwriting or deleting anything. Missing outputs are unaffected by this codec restriction. Add `--verify-decode` (API: `verifyDecode: true`) together with both resume flags to also decode every video frame and any AAC track with FFmpeg, without writing decoded media. This can catch corrupt encoded data when packet timing still matches. Checked files report `verification: "mp4-decoded"`; this still does not prove that the file matches the source content. The combined packet and decode timeout is 120 seconds per file by default; override it with `--timeout-ms`. The ordinary packet-only check stays capped at 30 seconds.

The check does not prove matching source content, same-length cuts or props, validate all pixels or sound, or decode every frame. Only reuse files you intend to keep; use a fresh directory after changing the content you intend to export.

Use `--dry-run` before a long batch or after an interrupted export. It prints a JSON `plan` in the selected order with paths, codecs, frame count, frame rate, duration in seconds, video dimensions after scaling (or `null` for audio-only), and `ready` or `exists`. A single interval is reported as `sourceRange: { startFrame, endFrameExclusive }`; a list is reported in the same shape as the ordered array `sourceRanges`. Frame count and duration sum the retained frames, excluding skipped footage. With `--muted`, each plan entry also includes `muted: true`. `exists` only means a regular file is present; it does not validate that file. A normal export refuses existing files unless you explicitly opt in to skipping them; it never overwrites. Planning evaluates trusted project code and metadata but does not start the native engine or write render outputs. Both planning and batch execution reject incompatible resolved output settings (such as odd 4:2:0 dimensions after scaling, overly small H.265 video, excess GIF FPS, and incompatible metadata formats) before rendering any composition. Planning does not test encoder/backend availability, rendering, or assets.

Set `--total-timeout-ms 600000` (Bun: `totalTimeoutMs: 600_000`) to give the
whole batch one ten-minute budget, including preparation, verification of
existing files and all exports. It also works with `--dry-run`. The deadline
requests cancellation and can stop a worker stalled during verification or
finalization. It does not forcibly abort synchronous project code or the Bun
bundler, and worker cleanup can take additional time. Files already published
still remain. The per-worker `--timeout-ms`, per-composition
`--metadata-timeout-ms` and caller cancellation still apply independently.

From Bun, call `planBatch` from `rendrix/render` with the same selection and config options for these entries. From Bun, import `renderBatch` from `rendrix/render`. Pass `{ input, outDir, compositionIds, renderer, signal }`; optionally specify `startFrame` with an exclusive `endFrame` or a `frames` count, or pass `frameRanges: [{startFrame: 0, endFrame: 30}, {startFrame: 120, endFrame: 150}]` for an interval list (API ends are exclusive). Optionally set `muted: true` or `skipExisting: true`. You can also pass `onCompositionProgress(id, progress)` and `onCompositionComplete(result)`. Skips are reported separately through `onCompositionSkipped({ id, out })`. The promise resolves to the ordered list of newly rendered output reports.

Use `--renderer cpu --concurrency 2` (Bun: `renderer: "cpu", concurrency: 2`) to allow two independent native exports at a time. The default remains `1`. This does not split an individual video or share a live renderer between videos. Jobs start in selection order after all preflight checks; progress and completion events can interleave, but the returned output list keeps selection order. On failure the batch cancels the active sibling, waits for cleanup, and does not start further work. MP4s already finalized are not deleted. CPU parallel mode excludes native entries with an exported `plugins` field. Compositions share the Bun entry code, so avoid mutable state shared between scenes. Each export has its own rendering and encoding memory, so speed depends on CPU headroom and memory; use the default on constrained machines. Benchmark comparable runs with `RENDRIX_ENGINE=target/release/rendrix-engine RENDRIX_QUIZ_FONT=/path/to/ipag.ttf bun benchmarks/quiz-batch-concurrency.ts`.

## Reuse static CPU frames

Use `render --reuse-static-frames` or `render-batch --reuse-static-frames` for videos with long holds, such as a narrated quiz or a transparent overlay. MP4, MKV, ProRes MOV, WebM, and MPEG-TS are accepted; GIF, audio-only, and image-sequence outputs are not. For API calls to `render`, `renderMedia` or `renderBatch`, set `reuseStaticFrames: true`. This works when the actual renderer is CPU, including CPU fallback from auto. For these exports an explicit API `false` disables reuse even if the caller set the environment. The existing `RENDRIX_STATIC_CACHE=1` environment option is still supported where it previously worked. The engine can reuse the preceding pixels when the HTML matches byte for byte. It retains at most 256 KiB of eligible markup and uses the existing pixel buffer. Simple static inline SVG geometry and text can reuse frames. So can up to eight still PNG/JPEG images embedded as base64 data URLs in quoted `img src` attributes. In JSX, use `<img loading="lazy" src={dataUrl} />` so React does not emit a preload link; native rendering still loads the embedded image. The same 256 KiB total HTML cap applies. File paths, srcset, APNG, and other image formats are excluded. SVGs with external references, animation, filters, embedded HTML, or unsupported elements bypass reuse, as does other markup with potential media, asset or time dependencies. The encoder still receives every video frame, and audio continues on the composition clock. The render result reports reuse counts in `static_cache`.

The opt-in covers CPU MP4 exports, including jobs where auto selects CPU. GPU, hybrid, still and persistent preview paths render each requested frame.


## Scoped styles and remote references

Local CSS side-effect imports and bundled image, SVG, font and media files are resolved by Bun. CSS is applied to the selected Composition for export, stills and preview. Renderer support follows native CSS and SVG capabilities. To compile Tailwind v4 sources at bundle time, install `tailwindcss` and `bun-plugin-tailwind` in the entry project and run with `RENDRIX_TAILWIND=1`.

Use `--asset-map PATH` with `--remotion-entry` or pass `assetMapFile: PATH` to a
scoped API call to resolve HTTP(S) assets locally. The manifest must be a JSON
object, such as `{"https://example.com/logo.png?rev=2":"./media/logo.png"}`.
Keys are complete, exact URLs; values are local files relative to the manifest.
The renderer never fetches the mapped URLs. Supply trusted files that are already
on disk. The explicit manifest replaces the `RENDRIX_ASSET_MAP` environment
fallback for that invocation; an empty object disables the fallback. A missing
mapping is an error rather than a network request. Separate jobs in the same Bun
process may use different manifests for the same URL.

This applies to composition discovery and metadata, preview sessions in either
mode, still and frame outputs, and video/audio exports, including the
Remotion-style adapters. For `getCompositions` and `selectComposition`, pass
`remotionEntry: true` as well.

## Local preview Player

Run `bun run rendrix preview project.tsx --renderer cpu` and open its printed loopback URL. The server keeps a native preview session for one player and stops on SIGINT or SIGTERM. Use `--remotion-entry` to preview a scoped composition. The browser displays PNG frames from the native engine and offers play, pause, seek and a 0.25×–2× speed picker. Changing the speed while playing keeps the current position and only changes how quickly the next frames advance. Enable **Loop** to repeat the native frames. Turning it off finishes the current pass before stopping. While paused, seek to a frame and press **Set In** or **Set Out** to limit playback, including both marked frames. The slider and Home/End follow the selection; **Clear Range** restores the full preview. Use **Jump to frame** to enter a one-based frame number. Append `?frame=30` to the printed local URL to open on displayed frame 30; invalid values start at frame 1. This does not change the separate audio preview or any export.

Programmatic hosts can use `withPreviewServer` from `rendrix/player`. Its URL works until the callback completes. The `rendrix/browser-player` handle also exposes `play`, `pause`, `seekTo`, `getCurrentFrame`, `isPlaying` and DOM listener methods for `frameupdate`, `play`, `pause` and `ended`. When mounting a custom browser player, pass a `discard(value)` callback to free frames that finish after they have been superseded or the player has closed (for example, call `ImageBitmap.close()`). The display callback still owns values that actually reach it.

Use `configOverrides: { width, height, fps, durationInFrames }` with the preview server or native preview session to apply a subset of the final export settings without mutating the composition. The CLI equivalents are `--width`, `--height`, `--fps` and `--duration`. These change the values seen by `useVideoConfig()`, not just browser zoom or playback speed. Frame ranges are checked against the resulting duration. Audio mode retains H.264's even-dimension requirement.

For audio playback, run `bun run rendrix preview project.tsx --renderer cpu --audio`. The native engine first renders a temporary MP4 with the composition's audio. The loopback site then serves the snapshot with byte-range support so the browser can play and seek its synchronized streams. Use `--audio-wav PATH` to add a WAV bed. Programmatic callers can use `withPreviewServer({ ...options, audio: true })` and pass the existing audio-track options. With audio mode, pass `--frames 30-89` for zero-based source frames 30 through 89 inclusive, or `--frames 30-` through the composition end. The MP4 starts at time zero; the composition and audio use their original source frame clock. `withPreviewServer` and `withComponentPreview` accept zero-based `startFrame` and exclusive `endFrame`; omit the end to play through the end of the composition. The component Player sees a clip-local frame count and zero-based frame numbers. Closing the callback removes the snapshot. Changes to the composition require a new snapshot.

The standalone audio preview can repeat an A/B selection within the current MP4. Mark the paused source frames with **Set In** and **Set Out** or enter them in the fields. The bounds are inclusive and must span at least 250 ms. While the selection repeats, whole-range looping is suspended; clearing, stepping, jumping, or scrubbing outside the selection restores that prior preference. Playback speed and the snapshot stay unchanged. Seek latency and browser scheduling can add a small gap or overshoot; this is a foreground audition tool and does not change the export. **Bookmark selection** stores the two inclusive source frame numbers in the local preview URL without moving the playhead. Reopening the URL during the same preview session restores both marks and opens paused at the first marked frame. It works for disjoint kept ranges and selections too short for repeat; **Copy export range** still omits cut frames. If either marked frame no longer exists in an updated preview, the range is ignored. **Bookmark current frame** replaces a saved selection with a single position.

For a separate caption track in the standalone audio preview, use
`preview --audio --captions PATH` or
`withPreviewServer({ ...options, audio: true, captionsFile: path })`.
Supply a local UTF-8 SRT or WebVTT file, up to 1 MiB and 10,000 cues, on the
original composition clock. The loopback site serves only a generated WebVTT
sidecar and clips and shifts cues to the actual snapshot range, rounding to
milliseconds. Captions are literal text and appear by default through the
browser video element's native track controls. The file is read once before
rendering; changing it requires reopening the preview. This does not burn
captions into video or alter the snapshot MP4. Use a rendered composition
caption component for styled exports.

The browser React package entry `rendrix/preview-player` exports `Player` and `PlayerRef`. Pass the native MP4 URL, `fps` and `durationInFrames`. The ref supports play, pause, seek, mute, volume and media events. While playing, `pauseAndReturnToPlayStart()` pauses and returns to the frame where the current playback began, even if the playhead moved since then. It has no effect if paused or ended. It uses the browser's media clock. Where available, `frameupdate` follows presented video frames via `requestVideoFrameCallback`; otherwise it uses `timeupdate`. Completed seeks also notify, and duplicate frame numbers are suppressed. The browser may skip frames, so this is not a per-frame export callback. The React Player accepts `playbackRate` (0.25–2, default 1) and emits `ratechange` with `detail.playbackRate`. A prop update keeps the current frame and changes playback of both streams through the browser’s video element; it does not change the MP4 or native export timing. Reverse playback is not supported. Pass a zero-based integer `initialFrame` to open the MP4 at a specific frame; it defaults to 0. The mounted player does not seek when this prop changes. Use `seekTo(frame)` to move it or remount to choose a new starting frame. Replacing the MP4 source restarts at the mounted starting frame (clamped to the new duration).

Call `await player.requestFullscreen()` from a click or other user gesture to enlarge the native snapshot, and `await player.exitFullscreen()` to leave. `isFullscreen()` and the `fullscreenchange` listener report the state of this player, not another video or its host page. The event exposes `detail.isFullscreen`. Pass `allowFullscreen={false}` to reject ref requests and hide the native fullscreen control in browsers that support that hint. Fullscreen support and permission depend on the browser and iframe policy; the native render is not repeated.

If a snapshot URL is unavailable or the browser cannot decode the MP4, the Player hides the failed video and announces a default error. Supply `errorFallback: ({error}) => …` to render your recovery instructions. The ref’s `error` listener receives `detail.error` (a `PreviewMediaError` with the browser media error code). A new `src` clears the failure; remount to retry the same URL directly. This handles browser media failures, not errors in the component used to create the snapshot, which still reject the native export call. Autoplay blocking is not a media error.

While playback is active, `isBuffering()` and `waiting` report the browser waiting for the MP4. `resume` reports actual playback resuming after a wait. To drive a loading indicator, subscribe to `bufferingchange` and read `detail.isBuffering`: it also clears on pause, source replacement or failure, which do not emit `resume`. All three events include the current frame. Loading metadata and scrubbing while paused do not show an active playback wait. This does not track React component asset loading.

For a visual overlay, pass `renderPoster={({width, height, isBuffering}) => …}` on mount. Opt in with `showPosterWhenUnplayed` for the initial state of each MP4 source, `showPosterWhenPaused` after playback has started, `showPosterWhenEnded` at the end of non-looping playback (including an Out bound), and `showPosterWhenBuffering` for a wait during active playback. During a paused seek, the ordinary pause poster gets out of the way. Set `showPosterWhenBufferingAndPaused` to allow a separate buffering poster when the paused seek needs MP4 data. This sends `isBuffering: true` to the poster callback only; the player ref and playback buffering events still describe active playback. When `moveToBeginningWhenEnded` is enabled, the rewind shows the paused state instead of the ended state. Set `bufferStateDelayInMilliseconds={300}` to suppress short-wait flicker, while the ref and media events continue to report the real wait immediately. Omit it or pass `0` for Rendrix’s previous immediate display. A pause, resume, failed load, or source replacement clears the pending poster. The dimensions are the measured video box in CSS pixels. The overlay does not intercept pointer input by default; leave the native controls visible in the artwork. It does not appear in native video fullscreen or replace the error fallback. Use a separate control outside the video if interactive UI is needed.

Use `getScale()` for the current fitted size and subscribe to `scalechange` for `event.detail.scale` when positioning browser UI. For example, a 960 CSS-pixel-wide box fitting a 1920-pixel composition has scale `0.5` if height does not limit it. The ratio uses the video content box and the authored dimensions (or the MP4 dimensions if omitted). It ignores padding, borders and CSS transforms, and does not represent custom `object-fit: cover` or stretched content. Read the initial value after layout; the fallback before a measurement is `1`. Resizing does not rerender the snapshot or seek.

For an embedded preview with its own toolbar, mount
`<Player {...playerProps} controls={false} clickToPlay />`. The transparent,
focusable button over the picture toggles the same playback as the ref
when clicked or activated with Space or Enter. It does not add a global
keyboard shortcut or rebuild the snapshot. Leave out `clickToPlay` to
keep a noninteractive picture when native controls are hidden. Once opted
in, hiding the target or restoring native controls keeps the video node
and current position. Mount with both props to reserve the overlay; it
does not replace native controls or extend into native video fullscreen.

On a Bun host, call `withComponentPreview` from `rendrix/player` with a React component, its `inputProps`, `compositionWidth`, `compositionHeight`, `durationInFrames`, `fps`, and an `input` path to anchor relative assets. The callback receives a loopback URL and serializable `playerProps` to pass to the browser adapter. Keep the callback open for the browser session. Changing component props requires a new snapshot. Import the browser adapter from `rendrix/preview-player`.

For a review reel, pass zero-based source intervals as
`frameRanges: [{ startFrame: 30, endFrame: 60 }, { startFrame: 90 }]` to
`withComponentPreview`, instead of `startFrame` or `endFrame`. Up to 256
non-overlapping ranges are packed in source order. End frames are exclusive;
an omitted end keeps through the composition end. The embedded Player sees
only the packed frame count. Subtitle cues are clipped to the retained ranges
and rebased to the same MP4 clock.

On the built-in page, pause and choose **Save source frame PNG** to render the
retained frame directly from the component, without decoding the preview MP4
or burning in subtitles. The saved image uses the preview's requested
`scale` and original composition frame number, including across cuts.

Pass `sourceChapters: [{ startFrame: 0, title: "Opening" }, …]` to reuse
composition chapters. The snapshot MP4 embeds the retimed chapters, and
the built-in preview page shows its chapter menu. The callback's `chapters`
array uses the embedded Player's packed frame numbers, so custom controls
can call `playerRef.current?.seekTo(chapter.startFrame)` without translating
back to the source clock. A chapter already active at the start of a retained
range keeps its title; chapters present only in omitted footage disappear.

Use the optional `onStart` and `onProgress` callbacks to show progress while
building the native preview. `completedFrames` and `totalFrames` count the
retained frames, while `compositionFrame` is the original source frame.
The last progress event is not a ready-to-play signal: the preview callback
runs only after verification and any requested MP4 save. An AbortSignal can
cancel the build. Omit progress callbacks when not needed to keep the native
renderer's default pipelined path available.

The callback also provides `frameMap`. Use
`frameMap.toPackedFrame(sourceFrame)` before seeking with the React player
from an authored marker, and `frameMap.toSourceFrame(packedFrame)` when
displaying the original frame after a player event. Both are zero-based.
A removed source frame, out-of-range index, or noninteger returns
`undefined`; do not seek when there is no match. These conversions do
not seek or render by themselves.

Set `initialSourceFrame` to open both preview players paused at a specific\nzero-based composition frame. With cuts, returned `playerProps.initialFrame`\nis mapped to the packed MP4 clock. A frame outside the retained ranges is\nrejected before rendering. This does not change the saved video.\n\nUse `sourceNarration: { id: "Lesson", wav: "./voice.wav", startFrame: 120 }`
to place a local PCM narration WAV at frame 120 of the original composition.
Omit `startFrame` to start at frame zero. Preview cuts keep only the matching
audio and shift it onto the packed video clock. Use this instead of
`audioWav` or `audioTracks` for that preview; it cannot be combined with them.

Pass `saveMp4: "./review.mp4"` to keep the same verified MP4 the preview is
serving, even after the callback closes. Use a new filename in an existing
local directory; existing files are not overwritten. The saved file keeps
the preview cuts and embedded chapters without a second render. To make one
`captionsFile` selectable in other video players, also set
`embedCaptionsLanguage: "jpn"` (three lowercase ISO 639-2 letters). This
muxes the retimed track without transcoding the existing media. With `captionsFiles`, add `embedLanguage: "jpn"` or `embedLanguage: "eng"`
to the entries you want in the MP4. Those entries are embedded in list order
in a single remux. Entries without `embedLanguage` remain browser-only.
The browser's `default` selection does not change the embedded track order.
An opted-in track must contain at least one cue in the retained frames; otherwise
the preview rejects it without creating the requested file.

To switch between subtitle languages, pass
`captionsFiles: [{ file: "./ja.srt", language: "ja", label: "日本語", default: true }, { file: "./en.vtt", language: "en" }]`
and use the returned `playerProps.captionTracks`. Choose a single `captionsFile`
or up to 16 files in `captionsFiles`, with at most one explicit default.

For a single caption track in the embedded React Player, give the Bun host
`captionsFile: "./narration-ja.srt"` (or a UTF-8 `.vtt`). Use the untrimmed
composition clock in that file. The host clips and shifts the cues to the
snapshot and adds a serializable `captionTrack` to `playerProps`. Pass it
through to `<Player {...playerProps} />`, or add a label and a BCP 47 language
code such as `label: "日本語", language: "ja"` to the track object. You can also
pass an existing `captionTrack={{src: "/captions/quiz.vtt"}}` directly to Player
if its cue times already match the MP4. The WebVTT URL must have the same origin
as the browser page: serve the UI and media together or forward the sidecar
through the application's own origin. The local server does not open a CORS
policy for arbitrary sites. The browser chooses how to display the track;
`default: false` omits default selection. This is one native caption track,
not burned-in text, a change to the snapshot MP4, or browser-side React
composition rendering.

## Transition series

Scoped `@remotion/transitions` supports transitions between sequences and at the start or end of a series. `TransitionSeries.Overlay` goes between two sequences. Its integer `durationInFrames` spans the cut, with `offset` shifting it in either direction, and the overlay must remain inside its two neighboring sequences. Its children receive local frame numbers and it leaves the timeline length unchanged. `slide({direction, enterStyle, exitStyle})` applies the optional styles to the moving scene containers, including when the adjacent scene is fully visible outside the overlap. Custom styles can override the generated transform. Use `useTransitionProgress()` in a scene to read `entering`, `exiting`, and `isInTransitionSeries` and animate scene elements. It uses the adjacent transitions’ timing, including custom easing endpoints. Without a transition context, including an overlay on its own, the defaults are `{entering: 1, exiting: 0, isInTransitionSeries: false}`. The series accepts `from`, `durationInFrames`, `layout`, and a positive `playbackRate` (default 1). For example, `playbackRate={2}` plays a wrapper duration of 40 frames in 20 parent frames and speeds up transitions and overlays as well. It does not change composition FPS or output length. Sequences accept `trimBefore` and a positive `playbackRate`. A 15-frame scene at 2× occupies 7.5 series frames; the adjacent transition still uses its authored number of series frames. Subsequent starts use the fractional span rather than rounding to 7 or 8. The same whole-output-frame restriction applies to retimed native audio cuts. The scoped built-in presentation wrappers may expose a different `useVideoConfig().durationInFrames` than Remotion; use the authored composition duration explicitly if your presentation depends on that difference. The `none()` presentation uses the transition's timing without adding a visual effect.

Scoped `iris({ width, height })` expands a centered circle. `clockWipe({ width, height })` reveals the incoming scene clockwise from the top. Both use native CSS shape clipping and accept outer and inner style overrides for entering and exiting scenes. Pass the dimensions of the transition canvas. For an unsupported presentation, choose a supported one or create a custom presentation with native CSS.


## Image sequence

`renderFrames({ input, out, startFrame, endFrame, renderer: "cpu", scale })` from `rendrix/render`
writes an image sequence only. `endFrame` is exclusive; omit both bounds for the whole composition.
Each file is named for its zero-based composition frame (`frame-000010.png` for frame 10).
Use `imageFormat: "jpeg"` for `.jpg` files, with optional `jpegQuality` (0–100, default 80).
PNG is the default; PNG and lossless WebP support `transparent: true`.
Use a new output directory. If the export fails before its first image, an empty reservation is removed so the same path can be retried. The API preserves completed files on cancellation or a later error and
supports `signal` and the same per-frame `onProgress` shape as `render`. The native worker defaults
to 60 seconds per operation; set `timeoutMs` to change that. It does not provide audio,
video-export plugin hooks or parallel workers.

For the server-side `renderFrames` migration shape, use
`renderFrames({input, composition: {id}, outputDir, frames: [0, 30, 65], imageFormat: "png"})`.
It uses a trusted local Remotion entry and a new or caller-created empty output directory. Sparse frames
retain source numbers and render in ascending order. An inclusive `frameRange`
accepts a single frame, a tuple, or ordered disjoint tuples; a list of ranges
number output files contiguously. `onFrameUpdate(count, sourceFrame, renderMs)`
reports each completed image. Its asynchronous return is awaited; aborting or exceeding an explicitly
set `timeoutMs` during that wait stops the sequence without attempting to cancel user code.
Pass either `signal` or `cancelSignal` from Rendrix’s `makeCancelSignal()`. The default is JPEG with `element-[frame].[ext]`
names. The native adapter returns `frameCount` plus its native report,
not Remotion's audio assets or browser renderer handles.

For a callback instead of an output directory:

```ts
const {frameCount} = await renderFrames({
  input, composition: {id: "Intro"},
  outputDir: null, frames: [0, 30, 65], imageFormat: "png",
  onFrameBuffer: async (image, sourceFrame) => {
    await consumeImage(image, sourceFrame);
  },
});
```

Choose either a directory or `outputDir: null` with `onFrameBuffer`, not both.
The callback receives one encoded JPEG, PNG, or WebP `Buffer` at a time and its source
frame number; it is awaited before `onFrameUpdate` and the next image. No images are
kept by the renderer: it stages at most one temporary image, removes it before
the callback, then removes the private staging directory when the call ends.
The report's `out` is `null`. A callback error, abort, or configured timeout
stops delivery; abort does not cancel the consumer's own work.

Use `render --codec av1` or `renderMedia({codec: "av1", …})` for opaque
software `libaom-av1` output. Supply a local `.mp4` (AAC), `.mkv`
(Opus or PCM16) or `.webm` (Opus) destination, or omit `outputLocation`
on `renderMedia` for finalized MP4 bytes. Audio is optional. Frames require
even dimensions. The default is 8-bit `yuv420p`; opt into 10-bit SDR encoding
with `--pixel-format yuv420p10le` or `pixelFormat: "yuv420p10le"`.
The renderer still produces 8-bit RGBA source pixels: this is not an HDR or
10-bit source pipeline. Matching 8-bit or 10-bit 4:2:0 AV1 MP4 chunks can be joined without re-encoding their video.
Use CRF 0–63 (default 30) or `videoBitrate`, with optional paired rate caps
when a bitrate is supplied.
Set `av1Preset` to `balanced` (default), `quality`, or `draft` to trade
encoder effort for speed. Draft uses libaom's realtime mode. This is a
Rendrix option only for AV1.

For a server-side thumbnail migration, pass an object composition selected from a
trusted local Remotion entry rather than supplying a browser bundle URL:

```ts
import {renderStill, selectComposition} from "rendrix/render";

const input = "./src/video.tsx";
const inputProps = {title: "Preview"};
const composition = await selectComposition({input, id: "Intro", inputProps, remotionEntry: true});
const {buffer, contentType} = await renderStill({input, composition, inputProps, frame: -1});
```

Provide a local `output` filename to write the image and get `buffer: null`.
The adapter selects fresh metadata from the local entry and given input props;
it does not trust dimensions or props carried in the composition object.
The original `renderStill({input, out, ...})` signature and result are unchanged.

For overlays, use `transparent: true` with `renderStill` (PNG) or `renderFrames` to remove
the default white canvas and keep the scene's alpha. PNG pixels use straight alpha so external
compositors can place the overlay over another image. Authored CSS backgrounds remain visible.

## Edit chapters in an existing MP4

```sh
bun run rendrix set-chapters lesson.mp4 --chapters labels.json --out labeled.mp4
```

```json
[
  { "startMs": 0, "title": "Introduction" },
  { "startMs": 12500, "title": "Practice" }
]
```

Use the original MP4 clock in whole milliseconds; the first start is 0, and each later start must increase. Up to 64 chapters are supported. Use an empty array to remove chapters. This is separate from frame-based chapter manifests on newly rendered exports.

To start from the existing chapters, run:

```sh
bun run rendrix extract-chapters lesson.mp4 > labels.json
```

It reads only metadata and writes the same editable array to standard output; use a different file for the JSON than for the MP4. A chapterless video returns `[]`. For inputs with chapters it requires a zero-start MP4, unambiguous millisecond positions, nonempty titles and contiguous chapter ranges through the end of the file (within 1 ms timestamp tolerance). It rounds starts to the nearest millisecond and rejects entries that collapse or cannot be preserved by the edit format. Call `extractMp4Chapters({input})` from `rendrix/render` for the same result in Bun.

Use `setMp4Chapters({input, outputLocation, chapters})` from `rendrix/render` with absolute local paths. The input must be a zero-start local MP4 with one H.264, HEVC or AV1 video track, up to 16 zero-start AAC audio tracks, optional `mov_text` subtitle tracks, and no other media tracks. VFR is supported. FFmpeg rewrites the container, but is not a render or encoder pass. FFprobe checks chapter titles and times, video/audio/subtitle packet bytes and clocks, AAC priming/padding, and selected stream metadata (including audio language and default flags, and subtitle language and default/forced flags) before the new file is published. Remuxes that cannot keep those values are rejected. The input is never overwritten; an existing separate output requires `--force`. No registry publication or native renderer setup is required to use this command from a local checkout.

## Add selectable captions to an existing MP4

```sh
bun run rendrix add-captions lesson.mp4 --captions narration.ja.srt --language jpn --out subtitled.mp4
```

Or call `addMp4Captions({ input, captionsFile, outputLocation, language: "jpn" })` from `rendrix/render`. The API takes absolute local paths. It adds a `mov_text` subtitle track; the picture and sound are stream-copied, not rendered again. The playback app controls whether to display the track. Rendrix verifies the decoded subtitle text and millisecond times, existing chapter titles/times, and the picture/audio packet hashes, clocks and AAC priming before publishing. The original stays untouched. An existing destination is rejected unless `--force` (API: `force: true`) is explicit, and a failed verification still leaves it alone.

Use one UTF-8 SRT or WebVTT file, up to 1 MiB and 10,000 cues, with plain multiline text and no markup, overlap, timestamps past the end, or custom placement. Time zero is the beginning of this MP4, not the uncut source composition; use timestamps relative to the finished clip. The input must be a zero-start MP4 with one H.264, HEVC or AV1 picture track, up to 16 zero-start AAC audio tracks, and optional chapters. By default, an existing subtitle or other media track is rejected. This is a local FFmpeg/FFprobe operation; no renderer, browser or hard-coded subtitles are involved.

To add a second language without replacing the first one, use:

```sh
bun run rendrix add-captions subtitled.mp4 --captions narration.en.vtt --language eng --append --out bilingual.mp4
bun run rendrix extract-captions bilingual.mp4 --list
```

To correct just one track in an existing bilingual or multilingual MP4 without re-rendering:

```sh
bun run rendrix extract-captions bilingual.mp4 --list
bun run rendrix add-captions bilingual.mp4 --captions corrected.ja.srt --replace-track 0 --out corrected.mp4
```

`--replace-track` uses the zero-based index printed by `extract-captions --list` (not the FFmpeg stream number). The replaced track keeps its slot and dispositions; its language is inherited unless you pass `--language`. Other tracks, chapters, video and audio are verified before publication. This replaces an entire selectable track; it does not change burned-in text. It takes one SRT/VTT file, not `--append` or a manifest. Programmatically, pass `replaceTrack` to `addMp4Captions`. To select by the existing language instead, pass `--replace-language jpn` (API: `replaceLanguage: "jpn"`). Missing and duplicate tags are rejected, and a duplicate can be disambiguated by index. This is independent of `--language`, which optionally changes the replacement track's tag.
If a caption file is consistently early or late, pass an integer offset in milliseconds:
`--offset-ms=-250` advances the new track, and `--offset-ms=250` delays it.
For a single SRT/VTT track only (API: `offsetMs`), the edit clips cues at the
start and end of the MP4 and discards those entirely outside; if none remain,
it fails without changing the output. Without an offset, the previous strict
bounds still apply. Picture, sound, chapter markers, and other subtitles are
unchanged.

Remove one selectable track or all selectable tracks without touching the source:

```sh
bun run rendrix extract-captions bilingual.mp4 --list
bun run rendrix remove-captions bilingual.mp4 --track 1 --out one-language.mp4
bun run rendrix remove-captions bilingual.mp4 --language eng --out without-english.mp4
bun run rendrix remove-captions bilingual.mp4 --all --out no-subtitles.mp4
```

Use exactly one of `--track N` (zero-based), `--language TAG` (one existing three-letter MP4 tag), or `--all`. Missing or duplicate language tags are rejected; use an index to disambiguate. If the only default subtitle is removed, the first remaining subtitle becomes the default. Other subtitles keep their text, timing, language and remaining flags. Picture, audio and chapter markers are verified unchanged before publication. The same local zero-start MP4 constraints apply. Burned-in text cannot be removed. An existing separate output requires `--force`. In the Bun API use `removeMp4Captions({input, outputLocation, track: 1})` `language: "eng"`, or `track: "all"` from `rendrix/render`.


Pass `append: true` in the API. Each invocation adds one track, up to 16 total.
Supported existing subtitle tracks are `mov_text` only. Their order, language,
default/forced flags, and packet clocks and hashes are verified before
publishing. An appended track does not take over as the default. The cue count
in the result is for the new track only. If existing data cannot survive the
remux unchanged, the command fails without replacing either file.

### Add several tracks in one remux

```json
[
  { "captionsFile": "lesson.ja.srt", "language": "jpn" },
  { "captionsFile": "lesson.en.vtt", "language": "eng" }
]
```

```sh
bun run rendrix add-captions lesson.mp4 --caption-manifest tracks.json --out bilingual.mp4
```

Paths in the manifest are relative to its directory. Tracks are added in
list order. The first track is default if the input has no subtitles;
use `--append` to preserve all already embedded tracks and their default
flags. The 16-track total limit applies. Each track is verified on the
existing MP4 clock before any destination is published, so an invalid
track does not leave a partially captioned output. The command reports
`tracksAdded` and the total new `captionCount`. In Bun, use
`addMp4CaptionTracks({ input, outputLocation, tracks, append })` with
absolute local paths.


### Select the default subtitle by language

`bun run rendrix set-default-caption lesson.mp4 --language eng --out english-first.mp4` marks the uniquely tagged English subtitle as default without changing the original, cue text, or other media. Use `--track N` if there are duplicate language tags; absent or ambiguous tags are errors. This setting is a hint to players, not burned-in text. The Bun API accepts `setDefaultMp4Caption({ input, outputLocation, language: "eng" })` and returns the resolved zero-based `defaultTrack`.

`bun run rendrix set-default-audio lesson.mp4 --language jpn --out japanese-first.mp4` sets the default **audio** track on a compatible local MP4. Use a three-letter language tag that occurs once or `--track N` (zero-based among audio tracks). The Bun API is `setDefaultMp4Audio({input, outputLocation, language: "jpn"})` and returns `defaultTrack`. Original encoded packets, timing, other disposition flags, captions and chapters are verified before publishing the output. Players may override this container default.

## Selectable subtitles with `render` and `renderMedia()`

For an MP4 export of a local Remotion-style entry, Rendrix accepts
`captionTrack` with a local SRT or WebVTT. The sidecar stays on the authored
composition clock; when `frameRange` splices ranges, the text is clipped
and shifted onto the exported MP4 clock. This is a Rendrix option, not
a Remotion API property.

```ts
const { buffer, embeddedCaptions } = await renderMedia({
  input: "./src/index.tsx",
  composition: { id: "Lesson" },
  codec: "h264",
  frameRange: [[0, 29], [60, 89]],
  captionTrack: { file: "./lesson.srt", language: "jpn" },
});
```

Use H.264, H.265 or AV1 in MP4 with AAC or no audio. Set `outputLocation`
for a file, or leave it unset for finalized bytes. Both return
`embeddedCaptions: { language, cueCount }` when captions are requested.
The tracks are selectable, not burned in. Chapter times and compressed
video/audio packets are kept during the subtitle pass. Non-MP4 containers,
PCM/MP3 audio, a separate soundtrack, and custom tags are not supported
with this option. Progress reaches 1 only after caption validation and
file publication or the successful buffer read.

### Export a multilingual MP4

```sh
bun run rendrix render lesson.tsx Lesson --renderer cpu --frames 0-29,120-149 \
  --out bilingual.mp4 --caption-manifest tracks.json
```

Use the [same ordered manifest format](#add-several-tracks-in-one-remux)
as `add-captions`, with local paths relative to the JSON file and an explicit
MP4 output. Here each input subtitle is on the original composition clock,
not the final cut clock. The first listed track is the default. All tracks
are added in one verified stream-copy remux after the single native render.

For `render()` and `renderMedia()`, pass an ordered `captionTracks` array of
1 to 16 `{ file, language }` entries instead of `captionTrack`. The result
contains `embeddedCaptionTracks: [{ language, cueCount }, …]` in input order.
Do not mix the single-track and array options. The existing single-track
result is unchanged. If any track is invalid or has no cues in the retained
ranges, the export fails without publishing a partial MP4.

## Match captions to an excerpt or a set of cuts

```sh
bun run rendrix render-batch src/lesson.tsx --out-dir out/review --frames 0-29,120-149 --renderer cpu
bun run rendrix cut-captions narration.vtt --fps 30 --duration 150 --frames 0-29,120-149 > review.srt
bun run rendrix cut-captions narration.srt --fps 30 --duration 150 --frames 0-29,120-149 --format vtt > review.vtt
bun run rendrix add-captions out/review/Lesson.mp4 --captions review.srt --language jpn --out review-captioned.mp4
```

For externally cut NTSC video, pass the exact source rate to `cut-captions` or `cut-chapters`: `--fps 24000/1001`, `--fps 30000/1001`, or `--fps 60000/1001`. The corresponding APIs accept those strings as `fps`; numeric rates must still be integers. Caption JSON preserves its numeric `fps` and adds the exact `frameRate` string for those inputs. This does not make composition FPS fractional.

Supply the source composition's resolved FPS and duration in **frames**, even if the excerpt is shorter. Use the same `--frames` selection as the video. Intervals are zero-based, inclusive on the CLI, sorted by source position, and must not overlap. A last open end resolves to the source duration. The command clips each cue to retained scenes, splits cues crossing a cut, and removes the omitted time before rounding once to milliseconds. It writes SRT on stdout without touching the source or starting the renderer. Redirect to a new file, not the input. `--format vtt` writes browser-ready plain WebVTT, escaping cue tags and angle brackets, and keeps the serialized file within 1 MiB. The CLI and audio preview use the same escaping; on input, common WebVTT character references are decoded once. `--format json` reports the resolved intervals and retimed cues. Use `retimeCaptions(cues, options)` from `rendrix/render` for programmatic use; API range ends are exclusive. Supports local UTF-8 SRT and plain WebVTT cues, up to 256 intervals, 10,000 cues and 1 MiB of cue text. Extra blank lines between cues are accepted in either format. SubRip cue numbers and timing lines accept horizontal spacing and tabs; timestamps remain strict. It does not add styling, resolve overlapping cues, or mux subtitles by itself.

In `review-mp4`, pause on a decoded image and select **Download still (PNG)**.
This saves the browser's decoded picture at its intrinsic display resolution
(up to 16 megapixels), without captions or controls. The filename labels the
playhead time, not a source-frame index or exact sample timestamp. It does not
seek, rerender, or re-encode the video. Browser color conversion applies.

In native A/V preview and saved-MP4 review, uncheck **Show subtitles** to hide only the on-video overlay. The selected track is still searchable; cue range selection and any preview VTT download are unchanged. Switching tracks keeps the overlay setting, and the refreshable preview restores it when a new render opens.

## Read selectable captions from a finished MP4

```sh
bun run rendrix extract-captions lesson.mp4 --list
bun run rendrix extract-captions lesson.mp4 --track 0 > narration.srt
bun run rendrix extract-captions lesson.mp4 --track 0 --format json
```

`--list` prints track indices, codecs, language tags and the default flag, plus `handlerName` and `isForced: true` when authored. The index counts subtitle streams (zero-based), not all streams. If there is more than one subtitle stream, pass `--track N` explicitly, even if one is marked default. With a single supported track, omit it. A captionless MP4 lists no tracks. JSON extraction returns `{ track, cues }` with millisecond starts and ends. SRT and JSON go to stdout; if redirecting, use a file other than the source MP4.

Requires a zero-start local MP4 and a selectable text track stored as `mov_text` (the format written by `add-captions`). Extracts up to 10,000 cues or 2 MiB of SRT without touching the MP4 or decoding its picture or sound. Burned-in and bitmap subtitles cannot be extracted this way. SRT conversion does not preserve arbitrary placement or styling. Import `listMp4CaptionTracks({input})` and `extractMp4Captions({input, track})` from `rendrix/render` for the same behavior with absolute paths.

For an existing video, `withMp4Review({ input, embeddedCaptions: true }, use)`
from `rendrix/player` exposes a caption picker and searches the selected track.
Set `embeddedCaptionTrack` to override the initial MP4 default. This mode reads
only local `mov_text` tracks, keeps the original MP4 clock and file bytes, and
cannot be combined with a sidecar `captionsFile`.

## Stitch existing frames

For exact NTSC video, use `fps: "24000/1001"`, `"30000/1001"` or `"60000/1001"` in the manifest or API. Other rates must be integers; decimal approximations are rejected. PNG/WebP holds, AAC, chapters and selectable captions use that same timeline.

If the images already exist, `stitchFramesToVideo` does not rerender the composition:

```ts
import { stitchFramesToVideo } from "rendrix/render";

await stitchFramesToVideo({
  frames: ["frames/element-0.png", { path: "frames/element-1.png", holdFrames: 150 }],
  imageFormat: "png",
  width: 1920,
  height: 1080,
  fps: 30,
  outputLocation: "out.mp4",
  audioWav: "mix.wav", // optional
  captionTrack: { file: "lesson.vtt", language: "jpn" }, // optional
});
```

List the images in playback order. A plain path occupies one output frame; `{ path, holdFrames }`
holds one existing image for the indicated positive integer number of frames. At 30 fps, 150
frames is five seconds. No repeated input files are needed and the image is read once for that
entry. The output remains constant-frame-rate, and the limit of 100,000 frames applies after holds.
With enough repeated frames and a bounded number of hold boundaries, the stitcher sends each source
image once (plus one final timing sentinel) and repeats decoded pixels on the output clock. This
fast path covers plain 8-bit RGB or RGBA PNGs when their layouts match. Mixed layouts, other image
formats, and short or overly complex holds use the original repeated-input path. Both paths use the same constant
frame rate, color conversion, H.264 settings, soundtrack and chapter positions.
It accepts static local PNG, JPEG or WebP (one format per call), all with the same dimensions.
For JPEG, `--respect-jpeg-orientation` (`respectJpegOrientation: true` in the API) matches the
manifest size against dimensions after EXIF rotation or mirroring. Each photo is normalized
individually into a temporary in-memory RGB PNG; normal photos and rotated or mirrored photos
can coexist, and each hold keeps its original duration. This costs an FFmpeg decode/conversion
per source entry; without the flag, the original JPEG path and coded dimensions are unchanged.
Only ordinary primary EXIF in the first 64 KiB before the first scan is considered; missing,
invalid or out-of-budget tags retain the coded orientation.
PNG and WebP transparency is composited onto black. The output is software
H.264 MP4, at integer fps from 1 to 240. The default `pixelFormat: "yuv420p"` requires even
width and height. Use `"yuv422p"` for even width and any height, or `"yuv444p"` for full
chroma and even or odd dimensions; images are neither resized nor padded. Higher-chroma
H.264 is useful for fine colored text and graphics. Keep the default for broad playback
compatibility. It verifies chroma format, size, frame count and duration before publishing.
An existing output is protected unless `force: true`; cancellation or failure leaves it untouched.
Pass `signal` or Rendrix's `cancelSignal`. Omit `outputLocation` for a finalized buffer (up to 256 MiB).

The CLI reads the same ordered entries from a local JSON manifest:

```json
{
  "width": 1920,
  "height": 1080,
  "fps": 30,
  "imageFormat": "png",
  "frames": [
    { "path": "stills/question.png", "holdFrames": 150 },
    { "path": "stills/answer.png", "holdFrames": 90 }
  ],
  "chapters": [
    { "startFrame": 0, "title": "問題" },
    { "startFrame": 150, "title": "解答" }
  ]
}
```

```sh
bun run rendrix stitch-frames cards.json --out review.mp4 --audio-wav mix.wav \
  --captions lesson.vtt --embed-captions jpn
```

Image paths are relative to the manifest. The output and optional WAV path are relative to the
working directory unless absolute, as is the optional captions path. Pass the two caption flags
together for one selectable UTF-8 SRT/WebVTT track, with a three-letter ISO 639-2 language code.
For multiple languages, use `--caption-manifest tracks.json` instead, with the same ordered
`[{"captionsFile":"lesson-ja.vtt","language":"jpn"},{"captionsFile":"lesson-en.srt","language":"eng"}]`
format as `render` and `add-captions`. Subtitle paths are relative to the caption manifest.
In the API use `captionTracks: [{ file, language }, ...]` instead of `captionTrack` (1–16 tracks).
Each track must have at least one cue inside the movie and must remain unchanged through export.
Captions use the output clock after frame holds, not the manifest row numbers. Cues are clipped to
the movie, and an empty track is rejected. The video, AAC packets and chapter positions are
verified after embedding, before an output is published. The optional manifest `crf` sets H.264 quality.
Set `pixelFormat` in the manifest or override it with `--pixel-format yuv444p`.
`--force` allows replacing the existing output only after the new file has been verified.

Use the optional `chapters` array in the API or manifest to add up to 64 named MP4 navigation
markers. The first starts at frame 0, and later starts increase strictly within the expanded output
frame range, including held frames. Each chapter ends at the next marker or the end of the movie.
Titles are UTF-8 (up to 255 bytes); blank titles, control characters and a trailing backslash are
rejected. Titles and start/end times are verified before publication. The MP4 movie clock rounds
chapter times to about a millisecond without audio, or to audio-clock precision with AAC. The
picture and soundtrack use the same encoding and timelines with or without chapters. This adds
container metadata, not a new image cut, new keyframes or an on-screen chapter menu.


Without `audioWav`, the MP4 has no audio. Pass one premixed local 16- or 24-bit PCM WAV, mono or stereo at
16, 22.05, 24, 32, 44.1, 48 or 96 kHz. This includes mono WAV files from text-to-speech engines without preconversion.
It starts at video time zero, is encoded to stereo 48 kHz AAC, and is trimmed or padded
with silence to the nearest sample at the end of the selected frames. The resulting MP4 audio track's
actual start and duration are verified. If the narration WAV is edited during stitching, the
job fails rather than publishing an output with unverified audio. For a two-stage render of a composition, export a WAV with
`renderMedia({codec: "wav", ...})` for the same frame selection and pass that file here. This does not
take Remotion's `assetsInfo` or mix multiple sources. Use `renderMedia` to render and mix a composition
in one step.

## Extract audio without re-encoding

```sh
bun run rendrix extract-audio interview.mp4 --out narration.m4a --audio-stream-index 1
bun run rendrix extract-audio interview.mp4 --out narration-ja.m4a --language jpn
bun run rendrix extract-audio interview.mp4 --list
```

Use `--language TAG` (API: `audioLanguage`) to select one tagged audio track instead of a zero-based audio index. Tags are matched case-insensitively as three letters. Missing or duplicate tags fail rather than choosing a track silently. First run `--list` to see each track’s zero-based audio index, container stream index, language, title, codec, sample rate, channel count, and default flag. Listing returns JSON without creating a file; a video without audio returns an empty tracks array.

The CLI accepts local relative paths, defaults to the first audio track (index 0), and prints the completed output path and track index as JSON on stdout. Use `--force` to replace an existing output or `--timeout-ms` to bound each copy or probe.

```ts
import { extractAudio } from "rendrix/render";

await extractAudio({
  videoSource: "/projects/edit/interview.mp4",
  audioOutput: "/projects/edit/interview.m4a",
  audioStreamIndex: 0, // zero-based audio track; optional
});
```

Both paths must be absolute and local. The source can be MP4/MOV, Matroska/WebM or MPEG-TS. Match the output suffix to the existing codec: AAC to `.aac` or `.m4a`, ALAC to `.m4a`, MP3 to `.mp3`, Opus to `.opus` or `.ogg`, Vorbis to `.ogg`, FLAC to `.flac`, and 16/24/32-bit little-endian PCM (or 32-bit float PCM) to `.wav`. The adapter stream-copies through FFmpeg, checks the output using FFprobe, and never transcodes to fit a different extension. The container can rewrite headers, timing and padding metadata, especially for raw AAC. No video, metadata or chapters are intentionally copied.

Output is protected unless `force: true`. A failed or canceled copy leaves the previous file untouched. Use `signal` or `cancelSignal` for cancellation and `timeoutMs` to bound each copy or probe (default 120 seconds). Rendrix uses its configured FFmpeg and FFprobe, not Remotion's `binariesDirectory` or `logLevel` options.

On FFmpeg versions with the [Opus end-of-stream parser diagnostic](https://github.com/FFmpeg/FFmpeg/commit/618fc15e65), Rendrix only accepts a clean exit with that single diagnostic if the selected input and output packet fingerprints match and the output decodes without errors.

### Export one chapter for editing

```sh
bun run rendrix extract-audio lesson.mp4 --chapter 2 --out chapter-2.wav
bun run rendrix replace-audio lesson.mp4 --chapter 2 --audio-wav chapter-2-edited.wav --out reviewed.mp4
```

Use `chapter: 2` with the API for the same export. Chapter numbers start at one.
Unlike the default whole-track copy, chapter mode decodes to 24-bit PCM WAV at
the selected track's original sample rate and channel count. It requires a local
MP4 with contiguous embedded chapters and a continuous, zero-start mono/stereo
AAC-LC track spanning the MP4. The range uses the same boundaries as
`replace-audio --chapter`, ending at the last actual audio sample for the final
chapter. The original MP4 is not changed. The same no-overwrite default applies,
and the CLI adds the chapter number to its JSON result.

For partial edits of a multitrack MP4, pass `audioStreamIndex` (CLI
`--audio-stream-index`), the zero-based audio-relative index, or pass
`audioLanguage: "jpn"` (CLI `--language jpn`) for a unique three-letter tag.
Missing or duplicate tags fail without writing the output. The selector
applies to the entire request, including chapter or manifest edits. Other audio
tracks are copied and verified; whole-track replacement does not accept this selector.

### Export a retake interval for editing

```sh
bun run rendrix extract-audio lesson.mp4 --at 12.350 --until 14.100 --out retake.wav
```

Pass both boundaries in seconds to millisecond precision, instead of a chapter.
The MP4 must start at zero and have a supported continuous AAC-LC track, as in
chapter mode. The endpoints round to the nearest source sample. The start is
included, the end is excluded, and ranges outside the track are rejected.
The 24-bit WAV preserves the selected track's sample rate and channel count.
The Bun API uses whole-millisecond `startMs` and `endMs` for this mode. The
same flags work with `extract-captions` and `replace-audio`.

`extract-audio INPUT --list` also reports `handlerName`, the container's
track label when available. The audio index distinguishes tracks even when
they share a language tag. The listing includes the container's default flag;
without an explicit selector, extraction still uses audio index 0.

## Find silent intervals

```sh
bun run rendrix silent-parts narration.m4a --threshold-db -35 --min-duration 0.3
```

The CLI returns `silentParts`, `audibleParts`, and `durationInSeconds` as JSON on stdout, without producing or modifying media files. It accepts optional `--audio-stream-index` or `--language jpn` (API: `audioLanguage: "jpn"`), and `--timeout-ms`. A missing or duplicate language tag fails rather than scanning the wrong track. The threshold is in dBFS and the minimum interval is in seconds.

Use `silent-parts INPUT.mp4 --at 12.350 --until 14.100 --language jpn`
(API: `startMs: 12350, endMs: 14100`) to scan just the same sample-aligned
interval that `extract-audio` would export. Both endpoints are required, the
end is excluded, and `--chapter` is mutually exclusive. Returned intervals are
relative to the selected start, and the minimum silence duration applies
inside that interval only. Timed analysis requires the same compatible
zero-start AAC-LC MP4 as timed extraction; it does not create a WAV.

```ts
import { getSilentParts } from "rendrix/render";

const { silentParts, audibleParts, durationInSeconds } = await getSilentParts({
  src: "/projects/edit/interview.mp4",
  noiseThresholdInDecibels: -35,
  minDurationInSeconds: 0.3,
});
```

This scans one local audio stream with FFmpeg; it does not modify the input or create output. Each interval has `startInSeconds` and `endInSeconds`. Defaults are −20 dBFS, one second, and the first audio stream. Set `audioStreamIndex` to select another audio track. The API requires an absolute local path and a known container duration. It uses the audio timestamps within the file; if observed trailing silence already reached the minimum duration, the last silent interval extends to the end of the container. It does not invent silence in regions with no audio samples. Use `signal` or `cancelSignal` to cancel the scan. The native adapter uses the configured system FFmpeg/FFprobe and does not accept Remotion's compositor binary location or logging options.

## Join pre-rendered silent MP4 chunks

No script is required for this workflow:

```sh
bun run rendrix combine-chunks --out joined.mp4 --fps 30 --frames-per-chunk 90 \
  --duration 150 --audio-wav mix.wav --sample-rate 44100 --chapters chapters.json -- first.mp4 second.mp4
```

CLI paths may be relative to the current directory. List clips in playback order after `--`.
`--frames 30-119` (inclusive) or `--frames 30-` limits a contiguous range; `--duration` still
refers to the original composition. H.264 is the default; add `--codec h265` for HVC1 or `--codec av1` for AV01 chunks. Omit `--audio-wav` for a silent MP4. An existing output is
protected unless explicitly replaced with `--force`. The command also supports `--help`.

Optional `--chapters` reads a local UTF-8 JSON array, for example
`[{"startFrame":0,"title":"はじめ"},{"startFrame":90,"title":"続き"}]`.
Start at frame 0 and use strictly increasing frame indices relative to the joined output,
including when the source range begins later. Chapters can start inside a chunk as well as
at a cut. Use up to 64 entries. The output is verified for chapter names and times (within 1 ms)
before publication, without re-encoding its video.

Use `--source-chapters CHAPTERS.json` (SDK: `sourceChapters`) instead to
reuse the original composition's chapter manifest without editing its frame
numbers. For example, at `--frames 30-119`, the chapter active at source
frame 30 starts at output frame 0, and a chapter at source frame 90 moves
to output frame 60. Chapters after the cut do not appear. This matches
`render --source-chapters`, but chunk joining still accepts only a contiguous
selection. Do not combine the two chapter options.

To include selectable subtitles while joining, use `--caption-manifest tracks.json`
(the same [manifest format](#add-several-tracks-in-one-remux) as `add-captions`),
or pass `captionTracks: [{ captionsFile, language }]` with absolute local paths.
Subtitle times are relative to the **joined output**, even when the source starts
later. For source-clock subtitles, first run `cut-captions`. The file is published
only after cue text and times, picture and audio packets, and any chapters verify.
There is no second picture or audio encode.

From TypeScript:

```ts
import { combineChunks } from "rendrix/render";

await combineChunks({
  videoFiles: ["/renders/first.mp4", "/renders/second.mp4"],
  outputLocation: "/renders/joined.mp4",
  codec: "h264",
  fps: 30,
  framesPerChunk: 90,
  compositionDurationInFrames: 150,
  audioWav: "/renders/mix.wav", // optional, already mixed for these frames
  sampleRate: 44100, // optional AAC output rate; defaults to 48000
  chapters: [{ startFrame: 0, title: "はじめ" }, { startFrame: 90, title: "続き" }],
});
```

Render each part separately at the same integer FPS, with no audio and identical encoding settings. Use H.264 AVC1 with matching `yuv420p`, `yuv422p` or `yuv444p` (detected from the inputs, with no additional flag), or set `codec: "h265"` for H.265 HVC1 with consistent `yuv420p` or `yuv420p10le`, or set `codec: "av1"` for AV1 AV01 with consistent `yuv420p` or `yuv420p10le`. H.264 4:2:2 requires an even width; 4:4:4 accepts odd dimensions with no padding. You cannot mix codecs, pixel formats, or mismatched codec headers. WebM and MKV are outside the MP4 join workflow. Pass absolute local paths in order. Chunks start at zero and have exactly `framesPerChunk` frames except the last. When the files cover only a selected contiguous range, also pass its inclusive `frameRange`, keeping `compositionDurationInFrames` equal to the original composition duration.

The join preserves encoded video packet bytes and builds a consistent decode clock across cuts, including a short final chunk. It verifies the output frame timestamps, packet count, and packet fingerprints before publishing. The previous output is protected unless `force: true`; errors and cancellation leave it untouched.

Without `audioWav`, the assembled MP4 is silent. To add one soundtrack, pass an absolute path to a premixed, 16- or 24-bit PCM WAV at 16, 22.05, 24, 32, 44.1, 48 or 96 kHz, mono or stereo. The WAV starts at zero in the joined output even for a nonzero `frameRange`: export the WAV for the same range, not the whole original composition. The WAV is encoded once to stereo AAC at 48 kHz by default. Use `--sample-rate 44100` (API: `sampleRate: 44100`) for 44.1 kHz, independently of the input WAV rate. The option requires a WAV soundtrack; only 44.1 and 48 kHz output are supported. Audio is trimmed or padded with silence to the nearest sample at the end of the joined video, and checked for correct start and duration. This leaves the encoded video packets unchanged. Per-chunk audio, Remotion's `audioFiles`/`audioCodec` inputs, and automatic parallel rendering are not supported.


### Static preview cache

With `RENDRIX_STATIC_CACHE=1`, a native CPU preview worker in binary image mode
can return the previous image when the renderer receives identical static
HTML. It reuses the existing encoded buffer, skips another layout, raster and
image encode, and keeps the requested frame index. The same safety filter used
for static export skips external images, media, URL-bearing markup and animations. A small allowlist covers static inline SVG paths, shapes and text.
Workers keep only the latest eligible image. File output and GPU preview
are unaffected.

Run `bun benchmarks/preview-static.ts` with a CPU release engine for a warmed,
alternating 1080p native preview comparison with the cache on and off. The
script checks byte-for-byte PNG equality before reporting timings.

## Reuse composition chapters in a cut export

```sh
bun run rendrix render lesson.tsx --frames 30-59,120-149 --source-chapters chapters.json --out review.mp4
bun run rendrix preview lesson.tsx --audio --frames 30-59,120-149 --source-chapters chapters.json --save-mp4 review.mp4
```

`chapters.json` contains up to 64 `{ startFrame, title }` objects on the full composition's zero-based frame clock, starting at frame 0. Use the resolved composition duration after any overrides. Both commands inherit the title already active at the start of a cut, omit titles not present in any retained frame, and avoid repeating the same chapter when a gap is cut out of it. The chapter menu jumps to original source frame numbers; the saved MP4 stores the adjusted starts on its packed output clock. In the A/V snapshot, **Use chapter range** fills the loop and export bounds for the selected chapter without moving the playhead or starting playback. The export flag keeps gaps cut out, even when the chapter crosses multiple retained spans. This works alongside caption retiming. The equivalent option in `render`, `renderMedia`, `withPreviewServer`, and `withComponentPreview` is `sourceChapters`. Do not combine it with `--chapters` or `chapters`, which still read frame numbers on the *finished* output. This is for MP4 rendering and A/V snapshots, not silent still previews or `render-batch`.

## Match MP4 chapters to an excerpt or a set of cuts

```sh
bun run rendrix extract-chapters lesson.mp4 > original-chapters.json
bun run rendrix cut-chapters original-chapters.json --fps 30 --duration 150 --frames 0-29,120-149 > review-chapters.json
bun run rendrix set-chapters out/review/Lesson.mp4 --chapters review-chapters.json --out review-with-chapters.mp4
```

Use the original source's integer FPS and frame count, and the same selection as the rendered review. These commands expect the `{ startMs, title }` array from `extract-chapters`, not the `{ startFrame, title }` manifest for regular composition rendering. Cuts inherit the title active at the first retained frame. A chapter entirely omitted by the cuts disappears, and returning to the same chapter after a gap does not create a redundant marker. Genuine markers with equal titles remain distinct. The output is a zero-based JSON array for `set-chapters`. The chapter cut itself is offline metadata only and does not open or rewrite a video. Programmatically, use `retimeChapters(chapters, options)` from `rendrix/render`; API range ends are exclusive.
