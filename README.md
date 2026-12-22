# Rendrix

Current development version: **0.1.7**. See [version notes](CHANGELOG.md). No registry publication is implied.

A browserless React/TSX → Bun → Rust → MP4/WebM renderer. The initial MVP renders real HTML/CSS with Blitz, records AnyRender commands, and rasterizes with native Vello CPU, Vello compute GPU, or Vello hybrid. Chromium is not used by Rendrix.

[![Rendrix feature tour: author, render, edit, run](docs/demo/rendrix-tour.gif)](docs/demo/rendrix-tour.mp4)

[Watch the MP4 with captions and chapters](docs/demo/rendrix-tour.mp4) · [Source and reproduction](examples/readme-tour/README.md)

The 15-second tour was rendered with Rendrix on CPU. The inline GIF is a smaller copy of that video.

The integration branch adds local VFR `VideoClip`, render ranges, cooperative cancellation, export progress, AudioClip, HTML export plugins, native timeline components, SRT/WebVTT captions and opt-in FFmpeg audio normalization. See the [authoring and export API](docs/integration-api.md), [integration audit](docs/integration-audit.md), [Remotion compatibility matrix](docs/compatibility-matrix.md) and [local verification results](docs/integration-results.md).

Use `rendrix stitch-frames cards.json --out review.mp4` to turn pre-rendered local PNG, JPEG or WebP images into an H.264 MP4. Give each image a frame hold, optionally attach a 16, 22.05, 24, 32, 44.1, 48 or 96 kHz 16- or 24-bit PCM WAV soundtrack, and add named MP4 chapter markers at output frame indices. Use `--pixel-format yuv444p` for full chroma and odd dimensions. Use `--caption-manifest tracks.json` to attach several selectable subtitle tracks in one stitch, on the expanded output clock. This does not rerender the scene. [Stitching API](docs/integration-api.md#stitch-existing-frames).

For exact NTSC video, use `fps: "24000/1001"`, `"30000/1001"` or `"60000/1001"` in the manifest or API. Other rates must be integers; decimal approximations are rejected. This is for stitching only, not composition rendering.

For transparent PNG or WebP, use `--background-color "#ffffff"` on `stitch-frames`, or set `backgroundColor: "#ffffff"` in the manifest or programmatic options. The output remains opaque H.264. The default matte is black, and JPEG input does not accept this option. Long holds of simple lossless WebP frames with a matching layout reuse decoded pictures; mixed or extended WebP files retain the ordinary path and the same output frame count.

Use `rendrix set-chapters input.mp4 --chapters labels.json --out chaptered.mp4` to edit chapter names and timestamps without rendering or transcoding, even with selectable `mov_text` subtitles and multiple AAC tracks. The manifest uses `{startMs, title}`; an empty array removes chapters. Run `rendrix extract-chapters input.mp4 > labels.json` to start from the current labels. [Chapter editing](docs/integration-api.md#edit-chapters-in-an-existing-mp4).
Use `rendrix add-captions input.mp4 --captions lesson.srt --language jpn --out subtitled.mp4` to add selectable subtitles without re-rendering. Pass `--append` to keep existing subtitles when adding another language. [MP4 captions](docs/integration-api.md#add-selectable-captions-to-an-existing-mp4). Use `rendrix cut-captions` to match existing subtitles to the same frame cuts as your review video. It writes SRT by default; use `--format vtt` for a browser-ready WebVTT sidecar. Both `cut-captions` and `cut-chapters` accept `--fps 24000/1001`, `30000/1001`, or `60000/1001` for externally cut NTSC video. When rendering cuts from a composition, [`--source-chapters`](docs/integration-api.md#reuse-composition-chapters-in-a-cut-export) keeps the chapter menu in sync with the selected frames. For an existing MP4 manifest, use [`rendrix cut-chapters`](docs/integration-api.md#match-mp4-chapters-to-an-excerpt-or-a-set-of-cuts).
Use `rendrix render-batch src/lesson.tsx --out-dir out/lesson --renderer cpu` to export a root's compositions one at a time without overwriting. On a machine with spare CPU and memory, opt in to two simultaneous exports with `--renderer cpu --concurrency 2`. Add `--dry-run` to check names, durations and existing files before rendering, or use `--frames 30-59 --muted` with a separate output directory for short, silent visual review clips. List multiple intervals, e.g. `--frames 0-29,120-149`, to keep just the opening and a later scene. Use `--cuts cuts.json` for different excerpts per composition, `--chapter-manifest chapters.json` to carry source chapters, and `--caption-manifest captions.json` to add selectable subtitles to the MP4s. Use `--narration-manifest narration.json` to attach a WAV per composition without editing TSX. Set `--sample-rate 44100` or `48000` to override composition audio delivery metadata across the batch when the selected outputs support it. For video delivery, use `--video-bitrate 2500k` instead of CRF when every selection supports a bitrate target, or `--x264-preset fast` for software H.264. Use `--artifacts-dir out/sidecars` to keep frame artifacts in separate folders for each video. Set `--audio-bitrate 96k` to give compressed soundtracks or MP3/AAC outputs a shared target; it does not add sound to a silent composition. Dry-run shows these requested settings before any renderer starts. Add `--enforce-audio-track` to give silent videos a silent soundtrack without changing narrated videos; resuming such a batch requires verified MP4s. After an interruption, reuse the same arguments with `--skip-existing` to leave existing files untouched and render only missing outputs. Add `--verify-existing` to check the existing MP4s' actual video packet count, pixel format, dimensions and timing before skipping. It also checks the codec and sample rate of any audio stream and verifies embedded chapters and subtitles, including when a manifest is removed. It does not certify matching source content. To keep different versions apart, add `--revision lesson-v2` on the first MP4 export and again when resuming with `--skip-existing --verify-existing`. A digest of the label, composition ID, selected source ranges, and any explicit batch audio/video bitrate target or x264 preset is written to the MP4 comment; missing or mismatched stamps stop the batch without overwriting. Change the label when source, props, or assets change and export into a new directory. This is a caller-declared version, not a content hash. [Batch export](docs/integration-api.md#batch-export-from-one-entry).

Run `scripts/validate-local.sh` on Linux or `./scripts/validate.ps1` in Windows PowerShell with Bun, Rust and FFmpeg installed. The native acceptance scripts use the locally built engine. Browser fixtures use an installed Chrome/Chromium when available. They exercise the Player without adding a browser to the native renderer.

On Windows, a cancelled or failed native render rechecks its own temporary output names after a brief cleanup window. It does not remove an existing final export or another worker’s files.

For a longer CPU comparison with the pinned Remotion release, set `RENDRIX_QUIZ_REPEATS=3` before running `bun benchmarks/quiz-remotion.ts` on Linux with FFmpeg and IPA Gothic (`RENDRIX_QUIZ_FONT`). It repeats the same Japanese quiz and cue sounds on one 63-second 720p/30 timeline and verifies decoded frames and every cue. The default remains 21 seconds; timings exclude Remotion bundling and browser acquisition.

## Run

Requires Rust 1.91+, Bun, FFmpeg and ffprobe with libx264. Windows is verified with Rust 1.92.0 MSVC/Bun 1.4.2; earlier Linux validation used Rust 1.99.1/Bun 1.4.3. No Node.js runtime is required. Run from the repository root:

```bash
bun install --frozen-lockfile
cargo build --release
bun run render examples/intro.tsx --out artifacts/intro.mp4 --renderer cpu
```

This produces 1280×720, 30 fps, 150 frames, five seconds of H.264/yuv420p video. Success is reported only after FFmpeg exits successfully and ffprobe verifies codec, dimensions, frame count, frame rate and duration. Output is finalized by renaming a temporary MP4. Errors remove the temporary video and return a nonzero exit status.

For image sequences, use `bun run rendrix render-frames lesson.tsx ID --out artifacts/frames --renderer cpu`. The legacy form with `--composition ID` also works. Pass only one output destination; repeated `--out` / `--output` options fail before the input is loaded.

Use `bun run rendrix --help` for commands and examples, or
`bun run rendrix render --help` (or `render --sequence --help`) for the
options for a specific export mode. Help does not load your project or start the engine.

To enable both GPU modes:

```bash
cargo build --release --features gpu
bun run render examples/intro.tsx --out artifacts/auto.mp4 --renderer auto
bun run render examples/intro.tsx --out artifacts/gpu.mp4 --renderer gpu
bun run render examples/intro.tsx --out artifacts/hybrid.mp4 --renderer hybrid
```

| Mode | Behavior |
| --- | --- |
| `cpu` | Independent software rasterizer; never discovers or initializes a GPU. Default Cargo build has no wgpu/GPU dependency. |
| `auto` | Prefer a hardware GPU; on adapter/device/renderer initialization or smoke-frame failure, report the reason and select native CPU. A CPU-only build falls back immediately. |
| `gpu` | Vello compute GPU; initialization failure is an error. Software adapters are rejected. |
| `hybrid` | Vello CPU path preparation plus GPU rasterization through `vello_gpu`; requires a GPU and fails clearly without one. |

Windows hardware validation now covers AMD Radeon integrated graphics with both Direct3D 12 and Vulkan. Compute and hybrid pass the shared CPU image comparison. Earlier software Vulkan results remain separate. See [validation results](docs/validation.md).

On Windows use PowerShell and the MSVC Rust toolchain. Engine paths automatically resolve `.exe`, including `--engine target/debug/rendrix-engine`. Unicode paths and file URL inputs are supported. Diagnose adapters and actual encoder availability with:

```powershell
bun run rendrix doctor
bun run render examples/intro.tsx --renderer gpu --encoder libx264 --out artifacts/windows.mp4
# Explicit API selection; otherwise Windows prefers DX12:
$env:WGPU_BACKEND = 'vulkan'
bun run render examples/intro.tsx --renderer hybrid --out artifacts/vulkan.mp4
Remove-Item Env:WGPU_BACKEND
```

`--encoder libx264` is the default. `auto` probes AMF, NVENC, QSV, then libx264 with an actual short encode. An explicit unavailable encoder fails; it never silently changes encoder. Native video export overlaps the FFmpeg and ffprobe version checks with encoder preflight to reduce startup time. The encoder trial order and output verification are unchanged. Hardware encoder output uses FFmpeg defaults beyond H.264/yuv420p and is not claimed to match x264 CRF 18 quality. Rendering and encoding choices are independent. `RENDRIX_FFMPEG` and `RENDRIX_FFPROBE` can specify executable paths. Frames still travel through CPU RGBA and FFmpeg stdin; zero-copy encoding is not implemented.

To style an existing React MP4 preview, pass `className` to `Player` from `rendrix/preview-player`. The class is set on the existing player container (the video element in bare mode), and changing it does not reload the clip. See the [Player compatibility notes](docs/compatibility-matrix.md).

When using native controls, pass `spaceKeyToPlayOrPause={true}` to the React MP4 `Player` to toggle playback with Space on the focused video, or `false` to suppress it. Omit the prop to keep browser-default behavior. This does not affect the custom click-to-play button or export. With native controls, opt into `frameStepKeys` to make unmodified Left/Right step one frame and Home/End jump to the current range boundaries while the paused video has focus. It does not change browser shortcuts while playing or when focus is elsewhere.

For a preview poster authored at the same size as your video, set `posterFillMode="composition-size"` on the React MP4 `Player` with `renderPoster`. The callback receives composition dimensions (or the decoded MP4 dimensions if omitted), and the overlay is centered and scaled to fit. The default `"player-size"` uses the displayed video's CSS pixels, useful for controls that should remain the same size. Neither mode changes the source MP4 or its export.

For app-owned playback buttons, supply `renderCustomControls={() => <MyControls />}` on mount. The buttons sit at the bottom of the video box and remain inside player-scoped fullscreen. Use a `PlayerRef` to play, pause or seek, and pass `controls={false}` if you want to replace the browser controls. This is a separate overlay, not an insertion into the browser’s native controls. Updating or hiding it does not reload the MP4. With `controls={false}`, opt into `autoHideCustomControlsAfterMs={2000}` to hide this author overlay after mouse inactivity during playback. Moving the mouse or focusing a control brings it back; pausing shows it. Touch-only use and the browser’s native controls are unchanged.

To skin the full-picture play/pause button, mount the React MP4 player with `controls={false}` and `clickToPlay`. Pass `renderPlayPauseButton={({ playing, isBuffering }) => <span>{isBuffering ? "Loading…" : playing ? "Pause" : "Play"}</span>}`. Return non-interactive visual content or `null` for the default transparent target. The existing focusable button still handles playback and keyboard input. `bufferStateDelayInMilliseconds` applies to its loading indicator without delaying buffering events. This does not customize native browser controls or change the exported MP4.

For a speed selector over the MP4, mount the Player with `controls={false}` and `showPlaybackRateControl`. Use `showPlaybackRateControl={[0.5, 1, 1.5, 2]}` for a custom list of unique rates from 0.25× to 2×. Selection changes the current video without rebuilding it, and emits `ratechange`. A changed `playbackRate` prop or a new source reapplies the prop value. This does not change the native control bar or export timing.

To put your own mute control over the MP4, mount with `controls={false}` and pass `renderMuteButton={({ muted, volume }) => …}`. The callback receives the video element’s current mute flag and 0–1 volume separately. Return an accessible button that calls the Player ref’s `mute()` or `unmute()`; there is no automatic click handler and unmuting does not override a zero volume. Return `null` to hide the control. This overlay can coexist with the speed selector; it does not skin the browser’s native controls.

To supply a volume slider for the MP4, mount with `controls={false}` and pass `renderVolumeSlider={({ volume, setVolume, inputRef }) => <input ref={inputRef} aria-label="Preview volume" type="range" min={0} max={1} step={0.05} value={volume} onInput={(event) => setVolume(Number(event.currentTarget.value))} />}`. The callback reflects the native video's volume without changing mute. Return `null` to hide it without reloading the media. This overlay is horizontal (`isVertical: false`), always available when supplied, and does not emulate the native or Remotion hover-to-expand controls.

Set `showPosterWhenBufferingAndPaused` with `renderPoster` to show a spinner if scrubbing a paused MP4 needs more data. The callback receives `isBuffering: true` while that poster is visible. Use `bufferStateDelayInMilliseconds={300}` to avoid flashing it on quick seeks. Unlike a stall during playback, a paused seek does not change `player.isBuffering()` or emit playback buffering events.

For a standalone fullscreen button, mount with `controls={false}` and `renderFullscreenButton={({ isFullscreen }) => <span>{isFullscreen ? "Shrink" : "Expand"}</span>}`. Place only visual content in the callback; return `null` for the built-in glyph. The button stays with the picture in fullscreen, updates on browser-driven exits, and is hidden if fullscreen is unavailable or `allowFullscreen={false}`. It does not require `clickToPlay` or change the native video bar.

For a custom first-picture preview placeholder, pass `renderLoading={({ width, height }) => <span>Opening {width} × {height}…</span>}` when mounting the React MP4 player. The dimensions are displayed CSS pixels. The player requests automatic preload while this callback is enabled, and replaces the placeholder with the decoded picture (or the opted-in poster) once a frame is available. Errors still use `errorFallback`. Later playback stalls still use the separate buffering poster. This only covers the native MP4 preview, not lazy React components or Suspense.

## Author a video

```tsx
import { useCurrentFrame, interpolate } from "rendrix";
export const config = {
  width: 1280, height: 720, fps: 30, durationInFrames: 150,
};
export default function Video() {
  const frame = useCurrentFrame();
  return <div style={{ width: 1280, height: 720, background: "#102030" }}>
    <div style={{ position: "absolute", top: 100,
      left: interpolate(frame, [0, 149], [20, 1000]),
      width: 160, height: 160, background: "coral" }} />
  </div>;
}
```

`useVideoConfig()` exposes the configuration. React function components, synchronous hooks, static markup and inline CSS work through React server rendering. Every frame is evaluated independently; animate from the frame index, not effects or wall-clock time. `interpolate` accepts matching arrays of two or more keyframes, clamps endpoints, and supports an optional `easing` function.

`AbsoluteFill`, nested `Sequence` (local frame offsets, duration clipping, optional `layout="none"` and nonnegative integer `trimBefore` to advance the child clock without moving the start), `Easing.linear/quad/cubic/in/out/inOut` and a deterministic analytic `spring({frame,fps,config})` are available. Spring supports mass, stiffness, damping and overshoot clamping; duration fitting, looping and the broader Remotion animation API are planned. `Freeze` holds its children at a nonnegative integer local frame without inserting a layout box; `active` accepts a boolean or a local-frame predicate. Parent visibility still applies. The native video frame is held and audio inside the frozen subtree is muted; sibling audio is unaffected. Independently attached soundtracks are unaffected; browser premounting is not implemented. Sequence supports animated rectangular edge crops on its default wrapper without moving its children. These are independent implementations, not full Remotion compatibility. `tests/motion.test.tsx` documents the verified boundaries.

Images use local relative files, file URLs and data URLs. In scoped Remotion entries, `<Img>` also accepts simple local opaque SDR still AVIF without a manual PNG conversion. See the [supported AVIF subset](docs/compatibility-matrix.md). Relative assets resolve beside the TSX entry point. HTTP assets fail with an explicit error; download them beforehand. Roboto is included with its license but has no glyphs for the tested Japanese phrase. Register additional local TTF/TTC fonts **once per export** with a top-level `export const fonts = ["./font.ttf"]` or repeatable `--font PATH`. Exported paths resolve beside the TSX file; CLI font paths resolve from the working directory. Use the font's actual family name in CSS and list fallback families explicitly.

`examples/japanese.tsx` uses the host's Yu Gothic collection on Windows, with verified glyph coverage, explicit Roboto/Yu Gothic fallback, CPU/compute/hybrid MP4s and image comparison. On other hosts set `RENDRIX_JAPANESE_FONT` and adapt the CSS family to the selected font. The OS font is not copied into the repository. CSS `@font-face` failed to load the tested TTC through this pinned Blitz path; use native registration for the verified behavior.

![Japanese rendered with native local font registration](docs/japanese-preview.png)

For horizontal furigana, use the opt-in `Furigana` component from `rendrix`:

```tsx
import { Furigana } from "rendrix";

// In a scene with a registered Japanese font:
<Furigana reading="こくぶんじ" readingSize="0.5em" gap={4}>国分寺</Furigana>
```

Each reading is centered above its base and the pair stays together as one
inline box. Use `gap` to add space above the kanji, and `readingSize` to keep the
reading smaller than the base. Register a font with both kana and kanji. This
does not change how existing HTML `<ruby>` renders or implement vertical ruby,
inter-character annotations, or in-word line breaks.

This is a Blitz-supported HTML/CSS subset, not general browser or full Remotion API compatibility. Browser APIs, canvas, component-declared audio tracks, embedded video, client effects, asynchronous/Suspense content and general React application interactivity are outside this MVP. CSS filters and advanced blend/color behavior have not been validated across backends. Layout is rebuilt for each frame; retained DOM updates are planned.

## List and render compositions

New Rendrix projects can export a named `root` React component containing `Composition` and nested `Folder` elements. Each `Composition` declares its own dimensions, frame rate, length and optional defaults. Choose a composition by ID when the root declares more than one. Input props override defaults by key.

```bash
bun run rendrix compositions tests/composition-fixture.tsx
bun run render tests/composition-fixture.tsx --composition Detail --out artifacts/detail.mp4 --renderer cpu
```

For a simple Remotion project using `registerRoot` and `Composition`, first run `bun run rendrix check-compatibility path/to/project` for a static migration report, then use the original entry point with the explicit opt-in. To check only the files reached from a split entry, use `bun run rendrix check-compatibility src/index.tsx --follow-local`. This statically follows relative JS/TS imports and re-exports within the entry directory (including extensionless and index imports), without running the project or scanning unrelated files. If the entry uses shared files beside `src/`, add `--source-root .` to follow reachable imports within the project instead. Relative JS/TS files referenced by literal `import()`, unshadowed `require()` or TypeScript `import Alias = require("./file")` are also scanned. Literal calls are inspected even inside callbacks; type-only import assignments are skipped. The checker recognizes members of top-level `import Alias = require("remotion")` namespaces. It also checks media props and asset references when named adapters are destructured directly from a literal `require()` or awaited `import()`. For relative JS/TS imports, the scan follows Bun’s default source extension order (including `./name.cjs` resolving to `./name.cts` when the `.cjs` file is absent). Unresolved local paths are reported; package aliases, custom resolution, non-code loaders and computed specifiers are outside this scan. With `--follow-local`, literal `staticFile()` references are also checked against the entry's default public directory, just like a render. An explicit `--public-dir` overrides it; directory scans do not guess a public directory. Literal HTTP(S) inputs in `loadFont({ url })` and `useWindowedAudioData({ src })` are also checked against the asset map without printing the URLs. Within a file, migration diagnostics also recognize direct `const { Audio: Clip, staticFile: localFile } = Remotion` bindings from a known scoped namespace. Mutable bindings, defaults, rest and dynamic keys are not inferred. The preflight also checks same-file const aliases for unsupported or ignored wrapper styling, invalid loop boundaries, and looping video volume callbacks, without evaluating the entry. The static report also catches invalid literal audio/video trim starts, exclusive ends, media durations and loop-volume modes, plus invalid literal Sequence offsets, durations, trims and Freeze frames. For catalog declarations it also flags invalid literal Composition/Still IDs, Folder names, fixed dimensions and timing, including timing props that Still does not accept. Metadata-driven sizes, computed props and spread-dependent bounds still need runtime verification. Syntax errors are listed with their source location as `source:syntax`, so a partially parsed project cannot appear clean. This is not a TypeScript type check. It also flags invalid literal edge-crop ratios on scoped Sequence and AnimatedImage, including a nonzero crop combined with a known inline clipPath or a wrapperless Sequence. The included fixture uses bare `remotion` imports and a separate root module:

```bash
bun run rendrix compositions tests/fixtures/remotion-scope/entry.jsx --remotion-entry
bun run render tests/fixtures/remotion-scope/entry.jsx --remotion-entry --composition Intro --out artifacts/migrated.mp4 --renderer cpu
```

For an offline project, pass the same `--asset-map assets.json` or
`--env-file offline.env` to `check-compatibility` and `render`. Pass
`--public-dir public` to also check `staticFile()` references. Asset checks recognize literals and
simple string concatenation or template interpolation from same-file
`const` strings. Runtime values and function calls are not evaluated.
The preflight reports missing assets with source locations without
loading the project or fetching URLs.

Migrated entries can import `measureText`, `fitText`, `fillTextBox` and `fitTextOnNLines` from `@remotion/layout-utils` to measure native captions, calculate a font size from a target width, lay out successive text spans, or size and split text within a line limit, using bundled Roboto or a registered local TTF/OTF. The [compatibility matrix](docs/compatibility-matrix.md) lists the supported CSS options and browser differences. For Japanese without spaces, Rendrix also accepts `fitTextOnNLines({ ...options, wrap: "japanese" })` with a local Japanese font. It keeps explicit line breaks and avoids common punctuation at the wrong line edge. Use `wrap: "japanese-character"` in narrow captions to allow breaks inside long kanji or kana words instead of shrinking the whole caption. You can pass the measured lines to `createRoundedTextBox` from `@remotion/rounded-text-box` to draw an SVG backdrop that follows their widths. For tables and counters, set `fontVariantNumeric: "tabular-nums"` (or `"proportional-nums"`) on both the measurement and the rendered text, using a face that includes those OpenType alternates.

For mixed Latin and Japanese captions, register both local faces and set
`fontFamily: '"Quiz Latin", "Quiz Japanese"'` in both the text layout helper
and the rendered CSS. Rendrix measures the list in priority order, not just
the first face. Use up to four declared local families (or bundled Roboto
Regular) with the requested normal-style weight; generic system family
names are not accepted by the measurement API. Rebuild the native engine
for this option.

Video, audio, and still exports also accept the Remotion argument order: `INPUT COMPOSITION OUTPUT`. Keep `--remotion-entry` for a Remotion project. Use `--out` or `--output` in place of the output argument, or keep the existing `INPUT OUTPUT --composition ID` form. For a scoped `render` or `still`, a single bare composition ID after INPUT selects that composition and uses an automatic filename. A filename with an extension still selects an explicit output path. Rendrix does not prompt for a composition: use an ID when the entry has more than one.

```bash
bun run rendrix render src/index.tsx Intro artifacts/intro.mp4 --remotion-entry --renderer cpu
bun run rendrix still src/index.tsx Intro --output artifacts/intro.png --remotion-entry --frame -1 --renderer cpu
```

For a scoped video, audio, or still export with `--remotion-entry`, omit the output path to write into `out/` in the current directory. The filename uses `calculateMetadata().defaultOutName` (without an extension), or the composition ID if unset. For stills, the extension follows `--image-format` (PNG by default); for video and audio it follows the explicit codec or encoder, then the composition codec, then H.264 MP4. Automatic filenames cannot include directories and do not overwrite existing files unless you pass `--overwrite=true`. An explicit output path keeps its original behavior.

```sh
bun run rendrix render src/index.tsx Intro --remotion-entry --renderer cpu
bun run rendrix still src/index.tsx Intro --frame -1 --image-format webp --remotion-entry --renderer cpu
```

To save the text or byte files declared by a composition's `<Artifact>` elements, pass `--artifacts-dir NEW_DIR` to `render`, `still` or `render-frames`. In scoped Remotion mode, `render` and `still` can also use their automatically named output in `out/`. An image sequence still needs an explicit output directory. The directory's parent must already exist, and the directory cannot overlap another output or replace an existing directory. Only the exported frames emit artifacts. If the render fails, Rendrix removes its artifact files; if no artifacts are emitted, it removes the empty directory. With no flag, the CLI does not save artifacts. Image-sequence commands put artifacts in a separate directory from the frames. If the export fails, already published frames are kept even though its artifact files are removed. To attach a thumbnail, declare `<Artifact filename="cover.png" content={Artifact.Thumbnail} />` on the desired frame. Video and GIF thumbnails are PNG captures of the native frame at export scale, without redrawing it. A still uses its chosen image format. In the local API, `renderFrames({ …options, onArtifact })` also reports text, binary and thumbnail artifacts for the selected source frames. Its thumbnails are copies of the exact PNG, JPEG or WebP image bytes. Each frame’s artifact callbacks finish before its file is published or its buffer callback runs.

```sh
bun run rendrix render src/index.tsx Intro --remotion-entry --artifacts-dir intro-sidecars
bun run rendrix still src/index.tsx Intro intro.png --remotion-entry --frame 0 --artifacts-dir still-sidecars
bun run rendrix render src/index.tsx Intro --remotion-entry --sequence --frames 0,30 --image-format png --out intro-frames --artifacts-dir frames-sidecars
```

Use `<Sequence playbackRate={0.5}>` to slow a visual animation without changing the output FPS. Its child receives fractional frames, and nested rates multiply. Local video follows the Sequence clock, including fractional source frames. Audible clips and their own loops also follow it when the combined rate is 0.5–2 and the enclosing timeline cuts land on whole output frames. A repeating loop’s own audio restart is sample-accurate even when its period is fractional in output frames. For other cases, set playbackRate on the media component instead.

For local scoped `Html5Video` and `@remotion/media` `Video`, `loop` without an end uses the decoded video endpoint. A shorter soundtrack does not make the loop start early. For a `volume` callback, use `loopVolumeCurveBehavior="extend"` or provide `trimAfter` / `durationInFrames` to restart the callback each cycle.

The programmatic equivalents are `listCompositions(file, { remotionEntry: true })` and `render({ input, out, remotionEntry: true, composition, inputProps })`. The compatibility path runs **project code** and should only be used with trusted local projects. It still renders through native Blitz, with no browser fallback. The supported bare imports are `registerRoot`, `Composition`, `Folder`, `AbsoluteFill`, `Sequence`, `useCurrentFrame`, `useVideoConfig`, `interpolate`, `interpolateColors`, `Easing`, and `spring` within Rendrix's existing behavior. Scoped `interpolateColors` supports common CSS colors, per-segment easing and posterized color changes; see the compatibility matrix for color-space limits. A composition may use a sync or async `calculateMetadata` callback to return `width`, `height`, `fps`, `durationInFrames`, replacement `props`, a `defaultSampleRate` of 44100 or 48000 for audio export, a `defaultCodec`, a `defaultProResProfile`, a `defaultPixelFormat`, or a `defaultOutName`. For CLI and native `render` exports, the default codec fills an unspecified encoder when it fits the requested filename. For example, `av1` applies to `.mp4`, `.mkv` and `.webm`, not `.mov`. An explicit `--codec`, `--encoder`, or `renderMedia({codec: ...})` wins. Explicit output names and containers do not change; `--pixel-format` still follows explicit CLI codec selection. For ProRes MOV, CLI and API exports use the calculated profile when the caller does not specify one. An explicit `--prores-profile` or `proResProfile` wins; an explicit pixel format must match the selected profile. A non-MOV export ignores the profile. Native video exports inherit `defaultPixelFormat` if no pixel format or transparency was specified. For example, `yuva420p` preserves transparency in WebM, and `yuv420p10le` selects 10-bit H.265. For transparent ProRes, use `yuva444p10le` with a 4444 or 4444-XQ profile. An incompatible format fails rather than silently flattening alpha or changing the codec; an explicit `--pixel-format` or `renderMedia({pixelFormat: ...})` can override it. GIF and audio-only exports ignore this video format. The default catalog uses default props with `isRendering: false`; a render merges input props over defaults and resolves the selected composition once before launching the engine with `isRendering: true`. The resolved values still follow the native renderer’s bounds. Other Remotion metadata return fields are not supported. Programmatic callers can pass an `AbortSignal` as `signal` to stop waiting for async metadata, including in `listCompositions`, `selectComposition`, and native renders. The metadata callback receives that signal as `abortSignal`; it must cooperate to stop its own work. Cancelling cannot interrupt synchronous project code. Use bare `staticFile('image.png')` with `Img` for native local images. The default public directory is next to the nearest ancestor `package.json` (or next to the entry if no package exists); override it with `--public-dir PATH` or `publicDir` in Remotion entry mode. Paths are file names in that directory rather than internet URLs. `Img` uses ordinary HTML image behavior in the native renderer, not the browser preload lifecycle. The compatibility matrix lists the supported subsets for CSS, media, transitions and captions, plus the native Player migration path. Scoped `Loop playbackRate` follows the pinned 4.0.547 render clock: for example, `durationInFrames={8} playbackRate={2}` restarts after four parent frames. `times` limits the repetitions. Audible cuts still have to land on whole output frames. Set `playbackRate` on `Series` to retime the whole list or on `Series.Sequence` to retime one item and move the following items. Fractional item spans accumulate without rounding; audible boundaries must still map to whole output frames. A `Series` wrapper also accepts `from`, `trimBefore`, `durationInFrames`, `freeze`, and `loop` to place, trim, hold or repeat the group. A loop needs a finite duration. Use a final `<Series.Sequence durationInFrames={Infinity}>` to fill the rest of the enclosing timeline without changing the composition duration. A scoped `<TransitionSeries loop durationInFrames={12}>` repeats its selected range to the end of the parent; `trimBefore` sets the range start, and `playbackRate` sets its speed. In a scoped Remotion entry, `useVideoConfig().durationInFrames` inside a finite Sequence, Loop, or Series item is its authored clip length, not the exported movie length.

To migrate a local H.264, H.265, AV1, VP8, VP9, ProRes MOV, GIF or audio-only WAV, MP3 or AAC server export, use `renderMedia` from `rendrix/render` rather than bundling for Chromium:


To inspect actual export-mode metadata before rendering, use:

```sh
bun run rendrix compositions src/index.tsx --remotion-entry --resolved --composition Intro --props input.json
```

This lists resolved composition dimensions, frame count, FPS and declared
encoder defaults without rendering frames. Omit `--composition` for all
compositions. A selected ID runs only its metadata callback, not callbacks for
other entries. The output remains an array and includes computed `props` and
declared `defaultProps`; the catalog without `--resolved` is unchanged. The API
equivalent is `getCompositions({ input, remotionEntry: true, inputProps, compositionId })`.
Pass the original `inputProps` to the render, not the already computed props.
To inspect the same named settings you will render, add
`--props-manifest props.json` alongside `--resolved --composition Intro`.
It requires a matching entry and uses the same precedence as exporting:
matching keys in the manifest override `--props`, and other keys are kept.
To preview the composition bounds for a specific export, pass the same
`--width`, `--height`, `--fps` and `--duration` values (API: `configOverrides`).
These replace the values from `calculateMetadata` just as in `render`. This
does not apply a frame-range selection, scaling, or encoder-specific options.

```ts
import { renderMedia, selectComposition } from "rendrix/render";
const input = "./src/index.tsx";
const inputProps = { title: "Hello" };
const composition = await selectComposition({ input, id: "Intro", remotionEntry: true, inputProps });
await renderMedia({ input, composition, inputProps, codec: "h264",
  outputLocation: "intro.mp4", frameRange: [0, null], renderer: "cpu" });
```

The adapter returns the actual `contentType` for both destinations, such as
`video/mp4` or `video/webm`. Omit `outputLocation` for a finalized `{ buffer, contentType }`.
File renders keep the native report and return `buffer: null`. Audio-only AAC
buffers use ADTS (`audio/aac`); a `.m4a` output wraps AAC in MP4 (`audio/mp4`). Both destinations also
report up to ten `slowestFrames`, with the original composition frame number
and wall time in milliseconds from evaluating that frame to the worker
acknowledgement. It includes waits before acknowledgement, not final muxing.
The CLI JSON report includes the same field. Use it to find expensive frames;
audio-only renders return an empty list.

To share settings between `withPreviewServer` and `renderMedia`, pass the
same `configOverrides` object (any of `width`, `height`, `fps`, and
`durationInFrames`) to both. Overrides apply after `calculateMetadata` and
do not mutate the selection returned by `selectComposition`. The range is
validated against the resulting duration; omitted settings keep the
composition's resolved values.

Set `preferLossless: true` to select 48 kHz stereo PCM16 in supported H.264,
H.265 and ProRes video outputs. MKV and ProRes already use PCM16 by default. An
explicit `audioCodec` overrides the preference. For a separate soundtrack use
a WAV sidecar. Rendrix rejects a lossless request for an unsupported container
rather than changing the filename or writing a lossy track. PCM16 preserves
the native 16-bit mix, not the source's original bit depth or encoding.

This adapter takes the trusted local entry in place of `serveUrl`. Remotion-style encoding options `crf`, `videoBitrate`, `encodingMaxRate`, `encodingBufferSize`, `audioBitrate`, `metadata`, `gopSize`, `x264Preset` and `x265Preset` treat `null` as omitted. Non-null settings are still validated against the selected codec. The native encoder finalizes a temporary file, which is cleaned up after the call; for outputs over 256 MiB or paired `separateAudioTo` exports, specify a file path. Use `h264`, `h265` or `av1` with `.mp4`, or `vp8`/`vp9`/`av1` with `.webm`. H.265 uses software HEVC encoding (FFmpeg with `libx265`) and defaults to AAC when audio is present. Omit `pixelFormat` for 8-bit or pass `"yuv420p10le"` for 10-bit SDR. Use even dimensions of at least 64×64; H.265 alpha and HDR are not supported. For transparent WebM, pass `pixelFormat: "yuva420p"`; there is no browser screenshot step. Frame ranges are inclusive; pass ordered, non-overlapping ranges (e.g. `[[0, 29], [90, null]]`) to join clips with their audio. Only the final range can be open-ended. For animated GIF use `codec: "gif"` and a `.gif` destination. GIF uses one contiguous range, has no audio, and supports `everyNthFrame`, `numberOfGifLoops` (omitted or null repeats forever, 0 plays once), and native binary alpha with `transparent: true`. Browser-only options are not silently ignored; use `render` directly for other native formats.


Use `--props='{"title":"Intro"}'` or `--props ./props.json` with `compositions`, `render`, `still`, `render-frames`, or `preview`. Use a JSON file to avoid shell-quoting issues, especially on Windows. The file must contain a JSON object, paths are relative to the working directory, and preview reads the file once at startup.

Scoped entries can keep `getLength`, `getPointAtLength`, `getTangentAtLength`, `getBoundingBox`, and `evolvePath` imports from `@remotion/paths` to measure SVG paths, move and rotate markers, and draw strokes without a browser. Use `cutPath(path, distance)` for actual prefix geometry (rather than a dash effect), including curves and separate contours. Use `getBoundingBox(path).viewBox` to frame the path geometry; add padding for strokes or markers. Keep `translatePath`, `resetPath`, `centerPath`, and `scalePath` to reposition SVG artwork and resize it around the top-left of its bounds. Path data is reserialized, and elliptical arcs can differ slightly from Remotion’s cubic approximations. Use `interpolatePath(t, from, to)` to morph matching line and Bézier contours in a scoped entry. Relative coordinates, H/V, and quadratic and smooth curves are normalized before matching. Close commands and contour order must agree. Convert arcs to cubic curves and align the command lists before morphing; paths are not automatically subdivided or aligned.

To keep a scoped project offline even when it references web assets, pass
`--remotion-entry --asset-map ./assets.json` to discovery, preview, stills,
frame sequences or exports. Each JSON entry maps an exact URL to a local path
relative to that JSON file. The API option is `assetMapFile`. See
[local asset maps](docs/integration-api.md#scoped-styles-and-remote-references).

Keep top-level `loadFont({ family: "Title", url: staticFile("title.ttf") })` from `@remotion/fonts` in a scoped entry, then use `fontFamily: "Title"` in the scene. Local TTF, OTF, WOFF and WOFF2 work with no browser or network; bundled asset imports and explicit local asset mappings also work. WOFF and WOFF2 files are unpacked temporarily for rendering and text measurement; the original asset is not modified. Register faces before rendering, with an optional single weight and normal or italic style. WOFF2 requires the current native engine, including when inspecting composition metadata. Automatic Google Fonts downloads, font collections and fonts loaded via browser effects are not supported.

Scoped entries can also keep `Gif` and `getGifDurationInSeconds` from `@remotion/gif`. Use a local GIF through `staticFile()` or a bundled asset import. Duration discovery needs no decoder; the first rendered frame decodes the asset once with local FFmpeg and reuses its composed transparent frames on seeks and loops. This API retains legacy GIF timing without needing a browser canvas.

Keep `AnimatedImage` imports from `remotion` for local GIFs, APNGs, animated WebP and animated AVIF. The native adapter follows the modern nearest-frame timing, including playback rate, trim, and the option to clear after playback. Use `cropLeft`, `cropRight`, `cropTop`, and `cropBottom` (0–1) to reveal animated images without resizing their layout. APNG must include its default image as the first animation frame. Zero-delay GIFs can use legacy `Gif`. Animated WebP uses the native engine, including transparent disposal, without FFmpeg for decoding. Animated AVIF uses local FFmpeg with verified picture and optional linked alpha tracks. The initial AVIF subset is full-range 8-bit SDR without transforms or nontrivial edits; browser effects are not supported.

For a composition sized to an animated AVIF, return `getImageDimensions(src)` from `calculateMetadata` after importing it from `@remotion/media-utils`. The size probe uses the animation's picture track, not its still thumbnail, and does not start FFprobe. Only the compatible animated AVIF subset is supported.

Scoped Remotion entries can import `Circle`, `Ellipse`, and `Rect` from
`@remotion/shapes` for basic native SVG shapes. Position them with `style`,
set a plain fill or stroke, or round a rectangle with `cornerRadius`. Sharp
`makeRect()` (including `cornerRadius`) and sharp `makeTriangle()` expose SVG
path geometry, dimensions, and a pivot, for example with `evolvePath()`.
`Polygon` and `Star` also expose `makePolygon()` and `makeStar()` geometry.
Use `Pie` or `makePie()` for closed sectors or open progress arcs, including reversed sweeps.
Spread `evolvePath(progress, path)` into these shapes to animate their outlines.
Stroke dash lengths and offsets accept user units or pixels, not percentages.
Canvas effects and general path styling are not included.

For a streaming video encode failure, the CLI shows the encoder name, exit
status, output frame when applicable, and the last 16 KiB of FFmpeg error
output. A failed export does not replace an existing destination.

### Flat CSS rotations

In a scoped Remotion entry, use `rotateX`, `rotateY` or `rotateZ` from
`@remotion/animation-utils` in a CSS `transform` string. Native rendering
flattens an isolated X/Y rotation without perspective: the card narrows
toward edge-on and its visible back appears mirrored. The transform origin
and same-axis keyframes are supported. This is not support for perspective,
`preserve-3d`, hiding back faces, the individual 3D `rotate` property,
or the Remotion flip transition.

### Video display dimensions

Local media with a declared non-square pixel aspect ratio is normalized before display,
including right-angle rotations and horizontal or vertical reflections (with or without a right-angle rotation). `getVideoMetadata` reports those display dimensions. Reflected MP4/MOV inputs no longer need an intermediate transcode; arbitrary-angle and sheared matrices are still rejected.
Embedded cover images do not count as video tracks; previews and exports
use the same first moving-picture stream as the metadata probe.
For a local MPEG-TS clip, `getVideoMetadata` reports the selected video track's
duration as reported by FFprobe, not its absolute start timestamp or a longer
audio track. This lets `calculateMetadata` size and time a composition for
the picture. FFprobe may estimate the duration for very short clips; set the
frame count explicitly if exact timing matters. Live feeds and transport stream
discontinuities are not covered.
If the normalized width is odd, choose a compatible output such as H.264 4:4:4
or set an even composition width for 4:2:0 delivery.

## Export animated GIF

A `.gif` filename (or `--codec gif`) writes a silent animation directly from native frames, without FFmpeg for encoding. GIF supports up to 50 fps after sampling and uses a 256-color palette per frame; `--transparent` gives binary transparency (alpha below 128 becomes transparent). By default the animation repeats forever; `--number-of-gif-loops 0` plays once, and positive values count repeats after the first play.

```sh
bun run rendrix render src/index.tsx --remotion-entry --composition Intro out/intro.gif --fps 15 --number-of-gif-loops 2
```

Use `--every-nth-frame N` (API: `everyNthFrame`) to render every Nth source frame without changing the composition's frame numbers or clock. The first frame is the start of the selected range, and a shorter final hold preserves the range duration to GIF centisecond precision (each hold is at least 20 ms). For example, a 30 fps composition with `--every-nth-frame 2` renders at about 15 fps. For video-file exports this option is GIF-only. Image sequences also support sampling as described below.

## Export ProRes MOV

A `.mov` filename selects ProRes for editing; `--codec prores` makes the choice explicit. Rendrix uses FFmpeg's `prores_ks` encoder with the `proxy`, `light`, `standard`, `hq`, `4444`, or `4444-xq` profiles. The default is HQ for opaque video and 4444 for transparent video. 4:2:2 profiles require an even output width; 4:4:4 profiles allow odd dimensions. Audio is stereo 48 kHz PCM when present; `--muted` omits it. Frames are rendered from the same native pipeline; ProRes stores them in a 10-bit encoder input format but does not make the native RGBA source HDR.

`renderMedia` also accepts Rendrix's optional `timeoutMs` to limit each native worker wait, including encoder finalization. Use `metadataTimeoutMs` (CLI: `--metadata-timeout-ms N`) separately to bound each asynchronous `calculateMetadata` callback. The callback receives an aborted signal if it exceeds the limit, and the operation fails before writing the output. Neither option is a whole-render deadline.

The local `renderMedia` and composition-based `renderFrames` adapters accept a synchronous `onStart({ frameCount, resolvedConcurrency, parallelEncoding })` callback. It runs once before the first frame, after resolving composition metadata and frame selection. Concurrency is 1. `parallelEncoding` describes Rendrix's native pipeline: true for video streamed to FFmpeg, false for image sequences, GIF and audio-only exports.

Use `renderMedia({ …, onProgress: ({ phase, progress, renderedDoneIn }) => { … } })` for a progress UI. Visual exports report `rendering` during native frame acknowledgements and `finalizing` at the last acknowledgement, before container verification and publication. It is still possible to cancel from that callback. Only `complete` means the file or requested buffer is ready. The 0–0.95 range follows acknowledged frames, not encoder progress. `renderedDoneIn` is null until the last visual acknowledgement; it includes setup, native work and transport, not a pure rasterization timing. Audio-only output emits just `complete`, with zero rendered frames and null frame timing. No encoded frame counts or mux progress are inferred.

Pass `onNativeProgress: ({ completedFrames, totalFrames, compositionFrame }) => { … }` to observe native frame acknowledgements. `compositionFrame` is the original source frame, including with disjoint ranges. The last acknowledgement can arrive before MP4 finalization; use the resolved render promise to announce a ready file. This is not Remotion's `onProgress` payload and does not report encoded frame counts or muxing progress.

For H.264/H.265/AV1 MP4 or MKV, or VP8/VP9/AV1 WebM, pass `videoBitrate: "2M"` instead of `crf`, and optionally pair `encodingMaxRate: "3M"` with `encodingBufferSize: "6M"`. Use `audioBitrate: "128k"` for compressed audio in MP4/WebM, Opus in MKV, AAC in ProRes MOV, or MP3/AAC-only output. WAV, PCM in MOV or MKV, GIF, and muted exports do not accept an audio bitrate. These are encoder targets, not guaranteed measured bitrates.

Select embedded sound with `audioCodec`: H.264 MP4 accepts AAC, MP3 or PCM16, H.265 MP4 accepts AAC or PCM16, WebM accepts Opus, H.264 and H.265 MKV accept PCM16 (default) or Opus, and ProRes MOV accepts PCM16 (`"pcm-16"`, default) or AAC. Use `sampleRate: 44100` with AAC or MP3, including audio-only exports; the output falls back to the composition's default rate, then to 48 kHz. PCM and Opus stay at 48 kHz. For audio-only export, `codec` selects the format instead of `audioCodec`.

To migrate cancellation wiring, import `makeCancelSignal` from `rendrix/render`, call it once per operation, and pass its `cancelSignal` to `getCompositions`, `selectComposition`, `renderStill` (composition form), or `renderMedia`. Calling `cancel()` before finalization rejects with `AbortError`; an already-finalizing video is allowed to finish publishing. Use either `cancelSignal` or `signal`, not both. Tokens created by Remotion itself are not accepted.

Set `metadata: { title: "My video" }` to embed text tags in MP4, MKV, WebM, or ProRes MOV. Keys are case-insensitively unique, and container-managed tags such as `encoder` are reserved. Use `gopSize: 30` to cap the gap between keyframes at 30 frames in software H.264/H.265/AV1 MP4 or MKV, or VP8/VP9/AV1 WebM; `gopSize: 1` makes every frame a keyframe.

For MP4, H.264 MKV, WebM, or ProRes MOV, set `separateAudioTo: "/absolute/path/track.wav"` to export the soundtrack in a separate file instead of embedding it. The same frame selection applies to both files; silent scenes get a silent soundtrack. The audio filename selects WAV, MP3, AAC, or M4A, so do not set `audioCodec`. Relative paths resolve from Rendrix's working directory. Both outputs must be new, even with `overwrite: true`; muted and audio-only exports cannot use this option.

For audio only, pass `codec: "wav"`, `"mp3"`, or `"aac"` and a matching local filename. AAC accepts raw ADTS `.aac` or MPEG-4 `.m4a`. `imageFormat: "none"` is optional. The same frame ranges trim or concatenate the source audio, without rasterizing frames. WAV output is stereo PCM at 48 kHz by default and also supports 44.1 kHz. Browser bundles and video-only settings are not supported by this path.

When migrating a video or GIF render that specifies `imageFormat: "png"` (CLI: `--image-format png`), keep that setting. Rendrix passes uncompressed RGBA frames to its native encoder path rather than writing intermediate PNG files. The video codec and output pixel format still determine compression and alpha; PNG capture does not make an MP4 lossless or transparent. For audio-only exports, `imageFormat: "none"` / `--image-format none` is accepted. Lossy JPEG capture is not supported for native video; use image-sequence output if you need separate JPEG files.

For opaque software H.264/H.265/AV1 MP4 or MKV, H.264 MPEG-TS, or AV1/VP9 WebM, use `--color-space bt709` (API: `colorSpace: "bt709"`) to encode limited-range Rec.709 YCbCr and write matching color metadata. This sets the actual RGB-to-YCbCr matrix, not just stream tags. The existing output path is unchanged if you omit the option or pass `default` / `bt601`. This handles SDR video export, not HDR, ICC display conversion, or retagging source clips. Hardware encoders and other video codecs do not accept the BT.709 override.

The scoped `renderMedia` adapter accepts `codec: "prores"` with a local `.mov` output. For transparent editing clips, use `proResProfile: "4444"` and `pixelFormat: "yuva444p10le"`; `imageFormat: "png"` is also accepted when migrating an existing call. Opaque programmatic exports without an explicit or calculated profile default to HQ.

```sh
bun run rendrix render src/index.tsx --remotion-entry --composition Overlay out/overlay.mov \
  --codec prores --prores-profile 4444 --pixel-format yuva444p10le
```

Use `--transparent` as shorthand for the alpha pixel format. The scene itself must leave the background transparent. The typed API supports `proResProfile` and `transparent`.

Use `--prores-bits-per-macroblock 1200` (API: `proResBitsPerMacroblock: 1200`) to set the software encoder bit budget for ProRes MOV. Accepts integers from 128 to 8192. The default (omitting the option, or passing `null` to `renderMedia`) lets the encoder use the profile default. This is not a constant bitrate or a promised file size.

## Export H.264 with full color detail

`--codec h264` is equivalent to the default MP4 export. Most playback devices prefer the default 4:2:0. For fine colored text or one-pixel graphics, opt in to 4:4:4 with FFmpeg's software `libx264`:

```sh
bun run rendrix render src/index.tsx --remotion-entry --composition Intro out/intro.mp4 \
  --codec h264 --pixel-format yuv444p
```

`yuv444p` keeps chroma at full resolution and accepts odd dimensions; `yuv422p` keeps full vertical chroma resolution and requires an even width. Both are opaque 8-bit formats. Decoder and browser support is less universal than 4:2:0. The native `render` API accepts `avcChromaFormat: "yuv444p"` or `"yuv422p"`. For Remotion-style calls, use `renderMedia({ …, codec: "h264", pixelFormat: "yuv444p" })`; `yuv422p` and the default `yuv420p` are also accepted.

For a standalone MPEG transport stream, render to `.ts` or pass `--codec h264-ts`. In the local adapter, `renderMedia({ codec: "h264-ts", … })` accepts a `.ts` file path or returns finalized bytes. The output uses software H.264 (opaque 8-bit 4:2:0) and optional stereo AAC at 48 or 44.1 kHz. The transport-stream clock can start above zero, and AAC has one frame of priming plus up to one frame of final padding; unlike MP4, the container does not hide these via edit lists. FFmpeg remuxes the video without re-encoding it. This is a file export, not an HLS playlist/segmenter or live streaming API. Embedded audio other than AAC, metadata, and separate audio export are not supported in this path.

For a Matroska container, render to `.mkv` (or explicitly pass `--codec h264-mkv`). The local `renderMedia` adapter uses `codec: "h264-mkv"` and accepts a local `.mkv` path or returns finalized bytes. This native route writes opaque 8-bit H.264 with software libx264. It defaults to 4:2:0; opt in to `--pixel-format yuv422p` or `yuv444p` (API: `pixelFormat`) to preserve more color detail. The 4:2:2 mode needs an even width, and 4:4:4 permits odd dimensions. Audio defaults to stereo 48 kHz PCM when audio is present. Select compressed stereo 48 kHz Opus with `--audio-codec opus --audio-bitrate 96k` or `audioCodec: "opus", audioBitrate: "96k"`. A libopus-enabled FFmpeg is required for Opus. AAC/MP3, alpha, 10-bit output and hardware encoding are not supported in this MKV path. MP4 defaults are unchanged.

## Export H.265 MP4 or MKV

MP4 still defaults to H.264. Opt in with `--codec h265` (or `--encoder libx265`):

```sh
bun run rendrix render src/index.tsx --remotion-entry --composition Intro out/intro.mp4 \
  --codec h265 --pixel-format yuv420p10le --crf 23
```

This needs FFmpeg with `libx265`. MP4 uses the `hvc1` tag and defaults to stereo 48 kHz AAC when audio is present. The default is 8-bit `yuv420p`; `yuv420p10le` requires a Main 10-capable FFmpeg/libx265 build and is not HDR or native 10-bit source rendering. Both require even output dimensions of at least 64×64. Integer CRF is 0–51 (default 23). `--x265-preset PRESET` (API: `x265Preset`) selects the HEVC software encoder effort, from `ultrafast` through `placebo`; the default remains `veryfast`. A slower preset can improve compression at the cost of extra encoding time and does not guarantee a file size. Only software H.265 MP4 or MKV accepts this option. HEVC export is opaque and software-encoded; it supports normal composition ranges, scaling and mute. The typed API uses `encoder: "libx265"` and optional `hevcPixelFormat`.

For HEVC with 48 kHz stereo PCM in Matroska, use the same command with an `.mkv` filename or `renderMedia({ …, codec: "h265", outputLocation: "intro.mkv", audioCodec: "pcm-16" })`. PCM is the MKV default. Use `--audio-codec opus --audio-bitrate 96k` (API: `audioCodec: "opus", audioBitrate: "96k"`) with a local `.mkv` destination for compressed stereo audio at 48 kHz; this requires FFmpeg with `libopus`. Selecting HEVC is explicit: a bare `.mkv` filename still selects H.264. In-memory `h265` output remains MP4.

## Export AV1 MP4, MKV or WebM

```sh
bun run rendrix render src/index.tsx --remotion-entry --composition Intro out/intro.mp4 \
  --codec av1 --crf 30 --av1-preset draft
```

AV1 is opt-in and needs an FFmpeg build with `libaom-av1`; `rendrix doctor`
checks it. It exports opaque video with even dimensions, the `av01` MP4 tag
and AAC when audio is present. The default is 8-bit `yuv420p`; set
`--pixel-format yuv420p10le` for 10-bit SDR encoding from the 8-bit RGBA
renderer. Use `--crf 0..63` (default 30)
or a target `--video-bitrate`; paired max rate/buffer limits require the
target bitrate. `--av1-preset` (API: `av1Preset`) accepts `balanced`
(the existing default), `quality` (more encoder effort), or `draft`
(realtime encoding for quick reviews). These settings can change quality and
file size at the same CRF; compare before delivery.
For Matroska, use an `.mkv` filename with `--codec av1`. Sound is stereo 48 kHz PCM16 by default when present; use `--audio-codec opus --audio-bitrate 96k` for compressed stereo audio in MKV. A bare `.mkv` filename still selects H.264 unless the composition supplies a compatible codec or the caller selects another encoder.

For WebM, use a `.webm` filename with `--codec av1`. Sound is stereo 48 kHz Opus when present. A bare `.webm` filename still selects VP9 unless the composition supplies a compatible codec or the caller selects another encoder.

The Remotion-style API accepts `codec: "av1"` with a local `.mp4`, `.mkv` or `.webm` file. Omitted or null `outputLocation` still returns MP4 bytes. Use `pixelFormat: "yuv420p10le"` to opt into 10-bit SDR. Native calls can set `encoder: "libaom-av1"` and `av1PixelFormat: "yuv420p10le"`. Alpha, HDR and hardware encoding are outside this route. Use `combine-chunks --codec av1` to join matching 8-bit or 10-bit MP4 chunks without re-encoding their video. For any supported codec, if an input chunk fails verification, the CLI reports its one-based argument position, path and inclusive composition frame range so you can rerender just that chunk (including when joining a `--frames` subrange). An existing output is left untouched.

## Export WebM

Use a `.webm` output filename for VP9 video and stereo Opus audio. Use `--codec vp8` to export VP8 instead; Rendrix keeps VP9 as its suffix default. This uses the same native scene, frame ranges and soundtrack mix as MP4. A composition without audio, or with `--muted`, writes a video-only WebM. Add `--transparent` (or the Remotion-style `--pixel-format yuva420p`) to retain background alpha. Remove any opaque background from the composition itself.

Local VP8/VP9 WebM files with alpha metadata can also be used as transparent
**inputs**. For example, `<OffthreadVideo transparent src={staticFile("overlay.webm")} />`
preserves the source alpha with FFmpeg's libvpx decoder. The video can be
layered over a scene and exported to an ordinary opaque MP4. Set
`transparent={false}` to ignore the decoded alpha for that placement while
keeping the source colors. Omitting the prop keeps Rendrix’s existing behavior.

```bash
bun run rendrix render src/index.tsx --remotion-entry --composition Intro out/intro.webm --codec vp9 --crf 28
```

FFmpeg needs `libvpx-vp9` for VP9, `libvpx` for VP8, and `libopus` for sound. Both video codecs require even dimensions and use 8-bit `yuv420p` by default or `yuva420p` for alpha. VP9 accepts integer CRF 0–63 (default 28); VP8 accepts 4–63 (default 9). The x264 preset and H.264 encoders are MP4-only. Preview still uses MP4 for its audio/video snapshot.

## Export audio only

Use an audio filename to mix a composition without rasterizing or encoding video frames. The mix is stereo at 48 kHz. Write `.wav` for lossless PCM16, `.mp3` for MP3, `.aac` for ADTS AAC, or `.m4a` for AAC in an MP4 container. The same frame ranges, props, mute behavior and supported audio clips apply. Pass comma-separated ranges to join just those audio segments; only the last range may omit its end. Rendrix still evaluates the React composition to discover its audio. MP3 and AAC encoding use FFmpeg; source decoding or resampling may also use it with any format. The native WAV writer does not need FFmpeg for compatible WAV sources.

```bash
bun run rendrix render src/index.tsx --remotion-entry --composition Intro out/intro.wav
bun run rendrix render tests/audio-timeline-fixture.tsx --audio-wav source.wav --frames 1-4,7- --out out/crop.wav
bun run rendrix render src/index.tsx --remotion-entry --composition Intro out/intro.m4a --codec aac
```

`--codec wav|mp3|aac` is optional and must match the explicit output filename. Lossy formats can have encoder priming/padding; use WAV for sample-exact cuts, or M4A rather than raw AAC to retain trim metadata.

## Preview in a browser

`bun run rendrix preview examples/intro.tsx --renderer cpu` serves an interactive,
silent loopback preview. With a compatible native engine, frame PNGs stream
directly to the preview server without temporary image files. File-only engines
still work through a temporary PNG fallback. Set `RENDRIX_STATIC_CACHE=1`
to reuse the last encoded PNG in a native CPU preview when the scene markup is
identical and has no external resources or time-dependent features. Changed
frames, media, and file-mode fallback render normally. Add `--frames 30-89` (inclusive) or
`--frames 30-` to inspect only that source range without building a video.
The CLI range uses zero-based source indices; the silent player's visible
frame numbers remain one-based, so frame 30 appears as 31. **Clear Range**
restores the specified window, not the full composition. Select **Save displayed PNG**
to download the currently visible native frame as `frame-N.png`, without
rendering it again. A pending seek still saves the frame you can see. The
`--audio` preview below builds a seekable MP4 snapshot and does not save PNGs.

Give the composition ID after the entry (or pass `--composition ID`) and
add `--frame N` to open on a specific zero-based source frame in either mode.
The starting frame must be inside the chosen range and does not trim it.
For example, `bun run rendrix preview src/index.tsx Intro --remotion-entry --frames 30-89 --frame 60`
still lets you seek all of frames 30–89.

Use the same `--width`, `--height`, `--fps` and `--duration` flags as
`render` to check another output format, for example
`bun run rendrix preview INPUT --width 1080 --height 1920 --fps 30 --duration 90`.
Both preview modes apply the overrides after composition metadata and use
the resulting clock for frame selection. Duration is a frame count. This
does not edit the entry or change later exports.

If the layout is already correct, add `--scale 0.5` for half-resolution
PNG frames or an audio/video MP4 without reflowing the composition or changing
frame duration, frame numbers or audio. **Save displayed PNG** saves the
scaled image. The scaled width and height must be whole pixels from 1 to
8192, and the default H.264 preview requires even dimensions. The Bun host
can also pass `scale` to `withComponentPreview`; the Player keeps the authored
display size. To supply selectable caption languages for the same component
snapshot, pass `captionsFiles: [{ file: "./ja.srt", language: "ja", label: "日本語",
default: true }, { file: "./en.vtt", language: "en", label: "English" }]` and
spread the returned `playerProps` into the React Player. Use 1–16 local UTF-8
SRT/WebVTT files with at most one default. All tracks are clipped and rebased
to the same MP4 range, served only during the callback, and not embedded in
the video. The single `captionsFile` option still works on its own.

Use `--audio-tracks ./soundtrack.json` instead of `--audio-wav` to add
up to 2,048 external audio cues without changing the composition, with at most
64 active together including scene audio. A JSON array can set each track’s
start frame, duration, gain, source trim and timeline fades. For hundreds of
individual narration files, use 48 kHz PCM16 WAVs and give each cue an explicit
duration. Rendrix reads them on demand without loading all audio into memory.
Use the same manifest with `render` or `preview` (it enables audio preview).
The `renderMedia` API accepts `audioTracks` directly.
[Format and units](docs/integration-api.md#external-audio-manifests)

## Preview an audio/video range

```sh
bun run rendrix preview examples/intro.tsx --renderer cpu --audio --frames 30-89 --loop
```

This generates a seekable loopback MP4 for source frames 30–89 inclusive,
including composition audio when present. The clip starts at playback time zero. Scoped video clips keep their `className` and
inline `style` on the native frame image, as in the silent preview and final
export. Use class-based selectors rather than browser `video` selectors.
The snapshot uses browser-compatible opaque H.264 even when the composition
prefers an alpha WebM, 10-bit HEVC or a different capture format for final
export. Its scene layout, resolved props and compatible audio settings are
unchanged. Use the silent PNG preview API with `transparent: true` to inspect
alpha. The preview does not change final export defaults.
Omit the end (`--frames 30-`) to preview through the composition end.

For an A/V review of several moments, use `--audio --frames 0-29,120-149`.
The native snapshot skips the discarded section, including its audio, and the
frame readout and step buttons follow the original frame numbers across the cut.
`--frame` and the jump field must name a kept frame. A/B loop endpoints use
the source frame numbers, but play only the kept media. `--captions` takes the
original SRT/VTT and trims it to the same ranges. `--chapters` takes **output**
frame offsets (0 and 30 for the example). Ranges play in source order and
must be non-overlapping and no more than 256. Omit the end on the last range
to keep through the composition’s final frame (for example, `0-29,120-`). Omit `--audio` to
preview the same cuts on demand as native PNGs, with no MP4 or FFmpeg. The silent
page shows one-based **source** frame numbers (CLI ranges and `--frame` are
zero-based). Scrubbing, stepping and loops skip discarded frames. The jump
field rejects discarded frames; **Clear Range** restores all of the selected
segments, not the discarded parts. In silent preview, use **Set In** and
**Set Out** to narrow the selection, then copy **Export range (zero-based)**
into `rendrix render`. The copied `--frames` argument keeps gaps out and
uses zero-based inclusive source numbers even though the page is one-based.
To review cuts from a batch without retyping them, run
`rendrix preview INPUT Asuka --cuts cuts.json`, optionally with `--audio`.
Export just that composition with the same saved cuts using `rendrix render INPUT Asuka out.mp4 --cuts cuts.json`.
An explicit composition ID is required. Do not combine `--cuts` with `--frames`, `--start` or `--end`; image sequences still use `--frames`.
For a narrated export, add `--narration-manifest narration.json` to the same `render` command. It uses the same per-composition `id`, `wav`, and optional source `startFrame` as audio preview and batch export. The WAV path is relative to the manifest; the selected composition must have an entry. Do not combine it with `--audio-wav`, `--audio-tracks`, or `--muted`.
For MP4 chapters, `render ... --chapter-manifest chapters.json` selects the same per-composition source chapters as preview and batch. With saved cuts, retained chapter boundaries move to their packed output positions. Do not combine it with `--chapters` or `--source-chapters`.
For per-composition settings, add `--props-manifest props.json`. Just as in batch and preview, the selected entry’s keys override matching `--props` keys; other `--props` keys are kept. Single exports require an explicit composition ID and matching entry. The same option works with `rendrix still`, `rendrix render-frames`, and `rendrix render --sequence`.
It reads the same [batch cut manifest](docs/integration-api.md),
using only the explicitly named composition's row. Unlike the inline flag,
manifest ranges have **exclusive** ends. The last range in source order can
be open. A missing row is an error, not a
fallback to the full composition.

Use the batch's `--props-manifest props.json` with the same explicit
composition ID to review its inputs too. The composition's row overrides
individual top-level keys from shared `--props`, as in the batch. An
unlisted composition uses only the shared inputs and its defaults.
For A/V review, `--audio --chapter-manifest chapters.json` also reuses
the batch's per-composition chapter marks. Source positions are mapped
through the cuts, with the active chapter carried into the start of a cut.
For unlisted compositions this flag adds no chapter marks.
Use `--audio --narration-manifest narration.json` to hear the batch WAV for
the same composition. Relative WAV paths are relative to the manifest.
`startFrame` uses the uncut source clock, so narration in discarded parts
isn't heard. A listed WAV must overlap a kept frame; an unlisted composition
keeps its ordinary audio without a separate narration WAV.

`--loop` enables repeating before you press Play in either preview mode. The A/V
page’s **Loop range** checkbox repeats that same MP4, including audio, without
another render. It does not change export settings or guarantee a gapless join.
Pass `initialLoop: true` to `withPreviewServer` for the same initial setting.
In the preview page, enter a zero-based source frame and press **Go** to jump
directly to it. For the example above, frame 30 is the first frame, not frame 0.
Use **Set In** and **Set Out** in the A/V page to copy an **Export range
(zero-based)** for `rendrix render`. Empty bounds keep that edge of the
preview window. It includes both endpoints but omits discarded frames.
Even a one-frame selection can be copied without starting a loop or
rebuilding the preview. Choose **Use range** beside a caption search result to
fill the source-frame bounds from that caption's packed playback time. It
selects frames that overlap the cue without seeking or starting a loop.
**Bookmark current frame** adds that source frame to the A/V preview URL without
seeking or interrupting playback. Reloading that tab restores the frame as long
as the same preview command is still running. A discarded or invalid frame in
the URL falls back to the configured starting frame.

For edits to source files, start `rendrix preview INPUT --audio --refreshable`.
Use **Render updated preview** after saving an edit. It builds a fresh native
A/V render, including edits to imported modules. A successful rebuild opens
the new version at the previous source frame if it is still in range, keeping
the playback speed and **Loop range** setting. A selected subtitle track also
carries over if the same file and language appear once in the updated manifest,
even when reordered. A selected subsection loop or bookmarked subsection does
not carry over; the latest displayed source frame takes precedence. If the
rebuild fails, the last playable preview stays open; see the terminal for errors.
The first URL printed by the command always opens its latest version. This is
an explicit rebuild, not a file watcher. Use **Download preview MP4** for each
version; `--save-mp4` and `--embed-captions` cannot be combined with this mode.

The **Playback speed** picker changes audio and video together from 0.25× to 2×
without rebuilding the snapshot or changing export timing.
**Previous frame** and **Next frame** pause the clip and move one source frame.
Tab to the preview region for Left/Right (one frame), Home/End (first/last
frame of the clip), or Space (play/pause). These shortcuts leave the input,
speed picker, and native video controls alone when they have focus.

## Preview one frame

`bun run rendrix still INPUT --frame N --out frame.png` renders one native PNG without starting FFmpeg or rendering earlier frames. The frame defaults to 0. Negative indices count back from the resolved composition duration: `--frame -1` exports the last frame. You can put the output file after INPUT or use `--out FILE` or `--output FILE`. The same composition, props, metadata, local assets, fonts and renderer selection apply as in video export, including `--remotion-entry` for supported projects. For JPEG thumbnails, pass `--image-format jpeg --out frame.jpg` (or `.jpeg`) and optionally `--jpeg-quality 0..100` (default 80; 0 uses the minimum encoder quality). Use `--image-format webp --out frame.webp` for lossless WebP. All three formats write natively without FFmpeg. Preview and per-frame video stills remain PNG.

```bash
bun run rendrix still tests/composition-fixture.tsx --composition Detail --frame 2 --out artifacts/detail.png --renderer cpu
```

Use `import { renderStill } from "rendrix/render"` within the workspace for the programmatic equivalent. Pass `--timeout-ms 5000` (API: `timeoutMs: 5000`) to cap the wait for the native still worker, excluding scene loading and worker cleanup. The API also accepts an `AbortSignal`; the CLI stops the worker on Ctrl+C. Incomplete images are not published. The composition-based `renderStill({ input, composition, output: null })` returns PNG, JPEG, or WebP bytes without staging an image file; file output remains available. This is a native frame preview, not Studio, a Player, an audio preview, or a browser compatibility renderer.

Use `render-frames` to write an image sequence, without starting a browser, encoding an MP4, or accessing the audio mix:

```sh
bun run rendrix render-frames examples/intro.tsx --out artifacts/intro-frames --frames 10-29 --renderer cpu
```

This writes `frame-000010.png` through `frame-000029.png` into a **new** directory, keeping the original composition frame numbers. `--scale`, `--composition`, `--props`, and `--remotion-entry` work here too. Native images and HTML/CSS scenes don't need FFmpeg; embedded video can still need FFmpeg/ffprobe for source decoding. Completed frames remain if the job stops early. If no frames were written, the empty destination is removed so you can retry. This uses one serial native worker; it does not run video-export plugin hooks.

PNG is the default for sequences. Use `--image-format jpeg --jpeg-quality 80` to write numbered `.jpg` files. The quality range is 0–100 (default 80); JPEG is lossy. Use `--image-format webp` for lossless `.webp` sequences.

With `render-frames`, choose sparse images with `--frames 0,30-35,90-` and
optionally name them with `--image-sequence-pattern 'shot-[frame].[ext]'`.
The list is written in source-frame order. A bare `--frames 2` still means two frames, not frame 2.

For Remotion CLI migration, `render --sequence` also accepts a positional composition ID and output directory:

```sh
bun run rendrix render src/index.tsx MyComposition artifacts/frames --remotion-entry --sequence --frames 0,30-35,90- --image-format png --image-sequence-pattern 'shot-[frame].[ext]'
```

A list of individual frames, such as `--frames=0,30,90`, also selects image-sequence mode in `render` without `--sequence` and defaults to PNG. Pass an output directory, not a media filename. If you use `render` with a list containing ranges, add explicit `--sequence` for image output.

The explicit `--sequence` form keeps its JPEG default (`element-[frame].jpeg`); use PNG or WebP with `--transparent` for alpha. The source frame number is padded to the width of the last selected frame. With `--sequence`, a bare `--frames N` means a single source frame; with the dedicated `render-frames` command or ordinary video export, that syntax still counts frames. Ranges are inclusive, nonoverlapping, and written in source order. Patterns must be portable basenames with a frame token and a matching extension.

The image destination is new by default. To add disjoint batches to the same real directory, use `--no-overwrite` (or `--overwrite=false`; native API: `reuseOutputDir: true`) **on every batch**. Custom-pattern padding then uses the resolved composition duration, so it stays stable across ranges. An already present output name rejects the batch before writing any new images. New images are published without replacement, even if another job claims a filename after that check. As with ordinary exports, already completed frames remain on a later failure. This needs a filesystem that supports hard links.

Use `--every-nth-frame 3` with a frame range to write every third image, starting at each range’s first frame. For example, `--frames 10-19 --every-nth-frame 3` writes source frames 10, 13, 16 and 19. CLI image names preserve source numbers. The composition adapter `renderFrames({ composition, outputDir, everyNthFrame: 3, … })` uses consecutive filenames when sampling, while callbacks still report the actual source frame. Do not combine sampling with an explicit list of individual frames. The composition adapter accepts `signal` or the `cancelSignal` from Rendrix’s `makeCancelSignal()`, including while an asynchronous frame callback is pending. Its `outputDir` can be a new path or a caller-created empty directory. It never replaces an existing frame filename, even if another writer creates it during export. Preexisting nonempty directories and directory symlinks are rejected. The native `out` form and CLI can opt in to adding to a nonempty directory as described above. Use `outputDir: null` with an awaited `onFrameBuffer(buffer, sourceFrame)` to receive encoded images one at a time directly from the native engine. No intermediate image files are written in this mode. Use the matching Rendrix engine build.

For video, omit `--sequence` and pass a list of inclusive ranges, for example `render INPUT cut.mp4 --frames=0-29,90-119`. The output joins the selected frames in source order with continuous timestamps starting at zero. The API accepts `frameRanges: [{startFrame: 0, endFrame: 30}, {startFrame: 90, endFrame: 120}]` (exclusive end). Supports MP4, MOV and WebM. Audio follows the same cuts. At frame rates that do not divide 48 kHz exactly (such as 29 or 59 fps), the final sample of each segment may be dropped or repeated once to keep the output on its audio clock. There is no automatic crossfade. Render plugins are not supported for range lists.

Add `--transparent` to `still` or `render-frames` for PNG or WebP overlays with transparent canvas pixels and straight (unassociated) alpha. It does not remove backgrounds painted by the composition. White remains the default. JPEG and MP4 do not support transparency; see [Export WebM](#export-webm) for transparent video.

For a host application that needs to scrub a trusted local composition, `withPreviewPlayer(options, async player => ...)` from `rendrix/player` reuses one native engine and returns PNG bytes from `player.request(frame)`. Rapid requests coalesce to the latest pending frame; `subscribe` and `getSnapshot` expose loading and frame state without clearing the last good image. The handle closes when the callback returns. This is a headless host API and does not run the native renderer inside a browser.

Apps can import the browser-safe state and timeline helpers from `rendrix/preview`.
`createPreviewPlayback(source, fps, clock)` takes a frame source and a monotonic animation clock
(for a browser, use `performance.now()`, `requestAnimationFrame()`, and `cancelAnimationFrame()`).
The native session/player exposes the resolved `fps` and duration on its handle. The timeline
offers play, pause and seek, and lets an in-flight frame finish before asking for the current
position, so a slower frame source can still display completed frames. Call its `dispose()`
when the host view is removed. These helpers do not include a UI, transport, audio
synchronization, or a guarantee of full-rate playback.

For a DOM widget, import `mountBrowserPlayer` from `rendrix/browser-player`.
Pass a host element and `{ durationInFrames, fps, label, load, display }`.
`load(frame, signal)` provides a renderable frame; `display(surface, value, frame)`
paints it in the widget’s surface. Each mount has its own play/pause button and
scrubber. Call `await player.dispose()` before releasing the host's frame resources.
The browser module does not start a renderer or server, fetch frames itself,
or synchronize audio. In particular it is not the Remotion Player API.

For a target video bitrate instead of CRF, use `--video-bitrate 2.5M` (API: `videoBitrate: "2.5M"`) with software H.264/H.265/AV1 MP4 or MKV, or VP8/VP9/AV1 WebM. Accepted targets are 64k–200M in bits per second, with optional decimal K/M suffixes. This is average bitrate control, not an exact filesize or a CBR guarantee. Do not combine it with `--crf`. Audio bitrate, the renderer and default encoder settings are unchanged.

For an encoder rate limit, pair `--max-rate 4M --buffer-size 8M` (API: `encodingMaxRate: "4M", encodingBufferSize: "8M"`). The first value is bits per second and the second is buffer size in bits. For software H.264/H.265 MP4 and H.264 MKV this works with CRF or a target not above the limit. For AV1 MP4/MKV and VP8/VP9/AV1 WebM, a target video bitrate is required. This configures the encoder buffer model, not a fixed output bitrate or a cap on every packet. Omitting both retains the original behavior.

Use `--gop 60` (API: `gopSize: 60`) to cap the interval between video keyframes, in frames. Supported encoders are software H.264, H.265 and AV1 in MP4 and MKV, and VP8, VP9 and AV1 in WebM. Scene changes can still insert earlier keyframes; `--gop 1` makes every frame independently seekable. Omitting the flag leaves the encoder's defaults unchanged. Short intervals can increase file size.

For AAC, MP3 or standalone WAV, use `--sample-rate 44100` (API: `sampleRate: 44100`) for a 44.1 kHz soundtrack. An explicit rate overrides `defaultSampleRate` from `calculateMetadata`; when neither is set the output remains 48 kHz. The metadata default is ignored for muted video and GIF. If the selected audio codec cannot use the declared 44.1 kHz rate, select a supported codec or explicitly export at 48 kHz. This applies to embedded AAC/MP3 and standalone or separate WAV/MP3/AAC/M4A exports. Rendrix mixes at 48 kHz and resamples the final track when needed; 44.1 kHz WAV uses local FFmpeg and remains stereo PCM16. Embedded PCM and Opus stay at 48 kHz. The direct `--audio-wav` input accepts PCM16 or PCM24 mono or stereo at 16, 22.05, 24, 32, 44.1, 48 or 96 kHz, independent of the output rate. A silent video still omits audio unless you use `--enforce-audio-track`.

To add container tags to MP4, ProRes MOV or WebM, repeat `--metadata KEY=VALUE` (API: `metadata: { title: "Example", "job.id": "42" }`). Tags survive audio muxing. Use ASCII keys beginning with a letter, with up to 64 letters, digits, underscores, periods or hyphens; names are case-insensitively unique, and container-generated keys are reserved. Values may contain spaces, Unicode or additional equals signs. GIF, image sequences and audio-only outputs do not support this option.

Use `--overwrite=false` (or `--no-overwrite`, API: `overwrite: false`) on a single-file `render` or `still` to refuse an existing output. If two jobs race, only one can publish to a new path; the destination filesystem must support hard links. Existing defaults are unchanged. Image sequences use the separate batch behavior above, and split video/audio outputs still require new destinations.

### Per-run environment file

Pass `--env-file ./config/staging.env` to `render`, `still`, `compositions`, `preview`, or `render-frames`. Rendrix reads a local UTF-8 dotenv file (up to 1 MiB) before evaluating the scene, including its module initialization and metadata hooks. File keys override inherited values for this CLI process only. Use only a trusted file: the scene and child tools can read these environment values. Rendrix does not add them to its JSON output. Existing Bun environment loading and calls without this flag are unchanged.

## Optional soundtrack

Use `--separate-audio-to out/music.wav` (API: `separateAudioTo`) to export a video without an embedded soundtrack and mix the same selected frame range into a separate audio file. The audio path is resolved from the current directory and its extension selects WAV, MP3, AAC or M4A. A silent composition still gets an audio file. Both output paths must be new to prevent accidentally replacing one part of an existing pair. This is for unmuted MP4, H.264 MKV, ProRes MOV and WebM, not audio-only, GIF, image sequences or renders with raw-frame/still side outputs. For compressed separate audio use `--audio-bitrate`; omit the embedded-only `--audio-codec`.


Use `--audio-codec` (API: `audioCodec`) to select embedded audio without changing the video codec. ProRes MOV accepts `aac` or `pcm-16` (default); H.264 MP4 accepts `aac` (default), `mp3` or `pcm-16`. H.265 MP4 accepts `aac` (default) or `pcm-16`. MP4 PCM is 48 kHz stereo and needs FFmpeg with `ipcm` muxing support. AAC remains the safer MP4 choice for playback compatibility. WebM accepts Opus, and H.264 and H.265 MKV accept `pcm-16` (default) or `opus`. Use the output suffix or `--codec` for audio-only formats.

Use `--audio-bitrate 128k` (API: `audioBitrate: "128k"`) to set the target for AAC in MP4 or MOV, MP3 in H.264 MP4, AAC/M4A and MP3 audio-only exports, or Opus in WebM or MKV. Accepts 8k–512k in bits per second or with decimal K/M suffixes; MP3 requires a standard MPEG-1 rate from 32k to 320k. The actual rate depends on the encoder and audio. A silent video remains video-only; this does not change the mix, timing, or video encoder settings. WAV, PCM in MOV or MKV, GIF, and `--muted` do not accept a bitrate. Without this flag the existing defaults remain 192k for AAC/MP3 and 128k for Opus.

Pass `--audio-wav ./music.wav` (or `audioWav` in programmatic render options) to mix one local mono/stereo PCM16 or PCM24 RIFF/WAV from composition frame zero. Input rates are 16, 22.05, 24, 32, 44.1, 48 and 96 kHz, including canonical extensible PCM. For long narration, use 48 kHz: Rendrix seeks and reads only the samples needed for the current frame, without FFmpeg input decoding or the buffered input's 32 MiB PCM-data limit for either bit depth. For example, convert a long voice track with `ffmpeg -i voice.wav -ar 48000 -c:a pcm_s16le narration.wav`. Classic RIFF/WAV is required, not RF64; the separate mix/spool/output limits still apply. Rates other than 48 kHz use the bounded FFmpeg resampler, and in-scene audio and inputs needing normalization still use their existing decode limits. Mono feeds both channels at the same level. The current path pads short audio with silence and trims long audio to the rendered duration. It checks the final MP4 for H.264 video plus stereo AAC, then replaces the output. Use `--muted` (API: `muted: true`) to produce an MP4 with no audio stream, including when the scene declares audio or embeds a video with sound. It also overrides `--audio-wav` and API `audioTracks`; the video frames and their timing are unaffected.

Use `--enforce-audio-track` (API: `enforceAudioTrack: true`) to keep one stereo 48 kHz audio stream even on a silent MP4, WebM or ProRes MOV. This is useful when a workflow requires a consistent stream layout. The option keeps existing sound and fills a missing track with silence for the selected frame range. `--muted` takes precedence; GIF cannot carry audio. Audio-only exports already produce a track.


With Bun from this repository, call the native renderer directly for up to 2,048 scheduled clips:

```ts
import { render } from "./packages/rendrix/src/render.ts";
await render({
  input: "examples/intro.tsx",
  out: "artifacts/mixed.mp4",
  renderer: "cpu",
  audioTracks: [
    { path: "./music.wav", gain: 0.4 },
    { path: "./voice.wav", startFrame: 30, durationFrames: 60 },
  ],
});
```

Paths are local or `file:` URLs; relative paths resolve from the working directory. Cues can reuse a source with different trims. Non-normalized 48 kHz PCM16 and PCM24 WAVs stream on demand; other inputs share the limits of 16 decoded source variants and 128 MiB of decoded PCM with scene audio. The mix allows 64 simultaneous tracks including scene audio. `startFrame` defaults to zero, `durationFrames` to the remaining authored composition, and `gain` to 1. `audioTracks` and `audioWav` are mutually exclusive. Tracks use local mono or stereo PCM16 or PCM24 WAV input at 16, 22.05, 24, 32, 44.1, 48 or 96 kHz. `trimSamples` is measured after conversion to the 48 kHz mix clock, independently of `startFrame`. For example, 24,000 skips half a second at any supported source rate. `fadeInFrames` and `fadeOutFrames` set linear fades at the clip boundaries; each defaults to zero and cannot exceed `durationFrames`. Where fades overlap their gains multiply. A trim at or beyond the source length is rejected. Use `normalize: true` with locally decodable compressed audio; component audio follows the scene-audio rules above.

Override the selected video at export with `--width N --height N --fps N --duration N` or API `configOverrides`. Duration is in frames. Overrides are applied after composition metadata and before frame-range selection and scene layout. H.264 dimensions must be even; FPS must be an integer.

CLI options: `--renderer`, `--encoder`, repeatable `--font PATH`, `--engine PATH`, `--frames N` (count), `--frames START-END` (inclusive range) or `--frames START-` (to the end), `--stills DIR` (PNG for each frame), `--raw-frames FILE` (raw RGBA diagnostic stream), `--audio-wav PATH` (optional soundtrack), `--muted` (no audio stream). `RENDRIX_ENGINE` selects the Rust executable. `bunx rendrix` is not a published package command; use the local commands above.

### Audio waveforms in Remotion entries

In Remotion entry mode, `getAudioData()` and `useAudioData()` from `@remotion/media-utils` read the first audio stream. For canonical mono/stereo signed PCM16, PCM24 or PCM32 RIFF WAV at the requested sample rate, Rendrix reads directly into channel arrays. This includes full-width extensible integer PCM, not float WAV or 24 valid bits in a 32-bit container. Resampling, other WAV layouts and compressed inputs still use local FFmpeg. `getWaveformPortion()` and `visualizeAudioWaveform()` let a composition draw audio waveforms without a browser; use `createSmoothSvgPath({ points })` for a smooth cubic SVG path through the waveform points. A scene's first `useAudioData()` call decodes synchronously; playback frames reuse entry-local data by source and sample rate. Use local files, `staticFile()`, bundled audio, or an explicit `RENDRIX_ASSET_MAP` entry. `visualizeAudio()` produces first-channel frequency bins via FFT (1–65,536 bins, power of two), with optional three-frame smoothing and a time offset. Both `optimizeFor` values use the same transform; treat decoded PCM as read-only. No HTTP fetch or `requestInit`. Default 48 kHz; 8–96 kHz, up to 8 channels and at most 30 minutes or 128 MiB of decoded PCM per source, whichever comes first.

For long local PCM WAV, FLAC and MP3 files with verifiable gapless timing, use `useWindowedAudioData({src, frame, fps, windowInSeconds, channelIndex})`. It preserves the source sample rate, selects one channel (default 0), and seeks to the previous, current, and next windows instead of reading the whole track. Pass its `dataOffsetInSeconds` to `visualizeAudio()`. Canonical mono/stereo signed 16-, 24- or 32-bit RIFF PCM WAVs at common sample rates are read directly by sample offset, with no FFmpeg subprocess for these windows; other supported WAVs, FLAC and MP3 keep the existing FFmpeg path. For ordinary mono/stereo native FLAC with a known sample count, both the whole-file and windowed reader take track metadata from the local header and still use FFmpeg for decoding. Unrecognized FLAC metadata falls back to FFprobe. The first call in a new window is synchronous, with entry-local reuse, and frames past EOF return no data. Window edges use half-open sample bounds; browser decoder boundary samples can differ. Supports 8–96 kHz, up to 8 source channels, windows up to 600 seconds each subject to the 128 MiB decoded-window limit. MP3 requires verifiable encoder delay and a seekable tail so start and end padding are not counted as audio. For other formats such as AAC or for untagged MP3, use the whole-file reader for short sources or convert them to PCM WAV or FLAC.

See native scenes that render a [waveform](tests/fixtures/remotion-scope/audio-waveform.jsx) or [frequency spectrum](tests/fixtures/remotion-scope/audio-spectrum.jsx) with the original audio, or [seek into long WAV, FLAC or MP3 audio](tests/fixtures/remotion-scope/windowed-audio.jsx).

## Verify

```bash
cargo fmt --check
cargo check --locked
cargo clippy --all-targets -- -D warnings
cargo test
cargo build
bun run typecheck
RENDRIX_ENGINE=target/debug/rendrix-engine bun test tests
cargo check --features gpu --all-targets
cargo clippy --features gpu --all-targets -- -D warnings
cargo test --features gpu
# Requires hardware GPU; fails rather than pretending to pass if unavailable:
cargo run --features gpu --example compare
```

Local CPU validation builds without GPU dependencies and runs actual MP4 integration tests. `scripts/validate.ps1` runs the Windows checks locally. The [CPU-first CI workflow](.github/workflows/ci.yml) also checks a native Apple Silicon CPU build, H.264/AAC exports, alpha PNG and local fonts. The macOS job is a focused smoke check, not a GPU or VideoToolbox test. Set `RENDRIX_HARDWARE_GPU=1` to include hardware acceptance and `RENDRIX_GPU_ENGINE` to point at a GPU-feature binary for process fallback tests. The image comparison covers text, gradients, image assets, opacity, transforms and clipping; its tolerance is RGB MAE ≤2/255 and at most 2% of pixels with any channel difference >16/255.

The backend policy process test and optional software adapter setup are documented in [validation](docs/validation.md). GPU device loss after initialization stops rendering with an explicit error; automatic CPU replay of a failed frame is phase 2.

## Benchmarks

The [Japanese quiz benchmark](.github/workflows/cpu-quiz-benchmark.yml) compares
a 21-second captioned quiz, animated countdown and audio cues on one Linux CPU.
It uses the same system FFmpeg, font, H.264 settings and source cues for both
Rendrix and Remotion. Each of three timed pairs is checked for picture similarity
and cue timing. It does not benchmark speech synthesis or pure encoding speed.


The current profiling/resource-cache work is described in
[performance results](docs/performance-results.md) and
[architectural decisions](docs/performance-decisions.md). `Layout` retains the
immutable default UA stylesheet and a decoded-image cache bounded to 64MiB/128
entries per export. Author styles and DOM/layout still update every frame.
Structured `layout_profile`, `resource_cache`, `startup_profile` and `gpu_profile`
metrics accompany exports. Set `RENDRIX_GPU_TIMESTAMPS=1` for optional GPU query
diagnostics; those results are measured separately from default exports.

For the local release benchmark suite on Windows, use
`./scripts/performance.ps1 -Stage optimized`, then `-Stage remotion` with
`REMOTION_BROWSER` set. Build and validate before benchmarking; the harnesses
share an exclusive lock. See the report for baseline/paired/diagnostic stages.

```bash
bun run benchmark
bun benchmarks/encode.ts
# Native CPU/compute/hybrid/auto, four sizes/rates, warmup + three exports each:
bun benchmarks/native.ts
# Matching browser benchmark matrix; set REMOTION_BROWSER to installed Chrome:
bun benchmarks/remotion-matrix.ts
```

The first command runs the same Intro component in Rendrix and Remotion 4.0.536, alternating three exports each. It downloads a browser for **Remotion only**. `REMOTION_BROWSER=/path/to/chrome-headless-shell` can use an existing executable. In proxy environments where the Remotion downloader cannot connect, obtain the officially specified browser archive through the configured proxy and use this option. The second command isolates FFmpeg encoding from rendering using the exact generated RGBA frames.

Results include JS, layout/command recording, rasterization, GPU transfer, encoding submission/drain and end-to-end times. Encoding submission/drain overlap with rendering and are not presented as isolated encoding CPU time. [Measured comparison and limitations](docs/benchmarks.md).

### Standalone SVG image sizing

Scoped `getImageDimensions()` accepts a standalone local SVG with a positive `viewBox` even when an axis has no fixed size. One fixed axis supplies the scale; with neither fixed, the image fits in the CSS 300×150 default object size. Derived dimensions are rounded to whole pixels. This is not a CSS stylesheet or percentage layout evaluator.

### JPEG photo orientation

Native image rendering and scoped `getImageDimensions()` agree on ordinary JPEG EXIF rotation and mirroring. The primary EXIF tag must be in the first 64 KiB before the first scan. Invalid or out-of-budget metadata retains the coded orientation. For JPEG photo sequences, opt in with `stitch-frames --respect-jpeg-orientation` (API: `respectJpegOrientation: true`). Each photo is normalized separately, including mirrored orientations. Set the manifest size to the displayed size; different coded directions can coexist. This adds a decode and PNG conversion per source entry. The default still uses coded pixels without normalization.

### Replace an MP4 soundtrack

```bash
bun run rendrix replace-audio source.mp4 --audio-wav corrected.wav --out corrected.mp4
bun run rendrix replace-audio source.mp4 --audio-mp3 narration.mp3 --out corrected.mp4 --pad-shorter
bun run rendrix replace-audio source.mp4 --audio-m4a recording.m4a --out corrected.mp4 --pad-shorter
```

Choose a mono/stereo 16- or 24-bit PCM WAV (16, 22.05, 24, 32, 44.1, 48 or 96 kHz) or a plain mono/stereo MP3
(16, 22.05, 24, 32, 44.1 or 48 kHz; no cover art). Rendrix checks the
decoded MP3 sample count rather than the packet duration, using FFmpeg's
recognition of gapless MP3 metadata when present. If padding remains after
decoding, Rendrix counts it rather than guessing what to trim. M4A is
supported for single-track, zero-start mono/stereo AAC-LC at the WAV sample
rates above. Rendrix checks its decoded clock and trims to the container's
audio sample count before any resampling, so AAC tail padding does not extend
a correction. ALAC, HE-AAC, cover art and discontinuous audio are not supported.
The audio starts at zero without writing an intermediate WAV. The output is AAC, not 24-bit PCM. Replacement of selected phrases still uses the existing PCM16 splice buffer; this input support does not change the native composition mixer.
By default the audio must match the video duration within about 2 ms.
If the new narration is shorter, add `--pad-shorter` (`padShorter: true` in
the API) to append silence instead of speeding up or cutting speech. This
mode rejects a longer recording; it does not shift the original cue times.
For whole-track replacement, the AAC retains the recording's sample rate and channel count.
Rendrix verifies that the original video, selectable `mov_text`
subtitle tracks, and chapter markers survive unchanged before publishing.
Whole-track replacement supports zero-start H.264, HEVC, or AV1 MP4s with at most one existing audio track. Other extra media streams are not supported.
It never writes over either input. The Bun API is `replaceAudio()` from `rendrix/render`; for a single replacement, pass exactly one of `audioWav`, `audioMp3` or `audioM4a`.

To fix one phrase without shifting the rest of a video, supply a start time
on the MP4's playback clock:

```bash
bun run rendrix replace-audio source.mp4 --at 12.350 --audio-wav phrase.wav --out corrected.mp4
```

This replaces exactly the decoded phrase length, not the rest of the file.
It requires an existing continuous, zero-start mono or stereo AAC-LC track
spanning the MP4, with standard 1024-sample packets. The phrase is resampled
to the existing AAC track's sample rate and channel count. The full audio
track is re-encoded; the video and existing subtitles and chapters are
still verified unchanged. Start and end are reported as
`replacedRange`. Use a quiet boundary for cuts; no crossfade or leveling is
applied. A phrase that would overrun the track is rejected. Do not combine
`--at` with `--pad-shorter`. In the Bun API use `atSeconds: 12.350`.

If the old line was longer than the new take, also specify its end time.
The remainder of that interval is silent, so the old tail cannot play.
A take longer than the interval is rejected, not clipped or sped up.
Both boundaries are rounded to the existing track's audio samples.

```sh
bun run rendrix replace-audio source.mp4 --at 12.350 --until 14.100 --audio-wav phrase.wav --out corrected.mp4
```

If the MP4 already has embedded chapters, use a one-based chapter number
instead of copying its timestamps:

```sh
bun run rendrix replace-audio source.mp4 --chapter 2 --audio-wav phrase.wav --out corrected.mp4
```

The same bounded replacement rules apply: a short take is padded with silence,
a take that does not fit is rejected, and other audio stays at its original
times. The final chapter ends at the source audio track's last sample.
Use a source with contiguous named chapters and a supported AAC-LC track.


In a manifest or the Bun API, the optional end field is `endSeconds`.


For several corrections, put them in one manifest so the AAC is encoded
only once:

```json
[
  { "atSeconds": 12.350, "endSeconds": 14.100, "audioWav": "takes/first.wav" },
  { "chapter": 4, "audioM4a": "takes/chapter-4.m4a" }
]
```

```bash
bun run rendrix replace-audio source.mp4 --edits edits.json --out corrected.mp4
```

Use 1–16 edits. Relative audio paths are relative to the JSON file. Each edit
can target a one-based embedded `chapter` or use `atSeconds` and optional
`endSeconds`. A chapter entry replaces the entire chapter without shifting
later audio and pads a shorter take with silence. Do not add seconds fields
to a chapter entry. Chapter and timed entries may share the same manifest.
The same AAC requirements apply. Edits run in time order, must not overlap
after resampling, and must end within the source track. Adjacent edits are
allowed. No overwrite or new result is published if validation fails.
The command reports the actual times in `replacedRanges` in playback
order. Use `edits` with absolute audio paths in the Bun API.
Do not combine `--edits` with the top-level `--chapter`, `--at`, `--until`, a separate audio file or `--pad-shorter`. The full padded interval counts for overlap validation.


For a partial edit of an MP4 with multiple audio tracks, explicitly pass the
zero-based audio index from `extract-audio INPUT.mp4 --list` or use a unique
three-letter tag such as `--language jpn`:

```bash
bun run rendrix replace-audio source.mp4 --audio-stream-index 1 --at 12.350 --until 14.100 --audio-wav phrase.wav --out corrected.mp4
```

The selected audio track must meet the same AAC-LC clock requirements as a
single-track partial edit. Other tracks are copied and checked for unchanged
packet data, timing, and metadata before publication. Whole-soundtrack
replacement still accepts at most one source audio track.

For `replace-audio`, `set-chapters` and `add-captions`, an output
created after editing starts is not replaced, even with `--force`.
If you explicitly replace an existing output but it changes during the
edit, Rendrix refuses to publish over it. A changed input also stops
publication; close other editors and rerun against the latest file.

### Render an MP4 with selectable subtitles

```sh
bun run rendrix render lesson.tsx --renderer cpu --out lesson.mp4 \
  --frames 0-29,60-89 --captions lesson.srt --embed-captions jpn
```

The SRT or WebVTT uses the original composition clock. Rendrix clips it
to the kept frames, puts the resulting cues on the exported MP4 clock,
and verifies the selectable text track before saving the final file.
Use plain, nonoverlapping cues; only MP4 with AAC or no audio is supported.
Video and audio are rendered once. Embedding copies their compressed
packets and retains any exported chapters. If no subtitle survives the
cut, an existing output is left alone.

With `render()` from `rendrix/render`, pass
`captionTrack: { file: "./lesson.srt", language: "jpn" }`. The result
reports the verified language and cue count in `embeddedCaptions`; the
native `probe` still describes the image/audio render. The same option is
available for [`renderMedia()` MP4 files and buffers](docs/integration-api.md#selectable-subtitles-with-rendermedia). It is
not available with raw/still frame outputs, a separate audio destination,
or custom MP4 tags.

To export multiple selectable languages, use
`rendrix render INPUT COMPOSITION --out OUTPUT.mp4 --caption-manifest tracks.json`,
or pass `captionTracks` to `render` or `renderMedia`. All tracks use the same
original composition clock and are clipped together through any cuts.

To export one edited composition with all of its saved inputs, use:

```sh
rendrix render INPUT COMPOSITION out.mp4 \
  --props-manifest props.json --cuts cuts.json \
  --narration-manifest narration.json --chapter-manifest chapters.json \
  --caption-manifest tracks.json
```

The subtitle tracks start on the source clock, just like narration and
chapters. Retained media and cues are shifted onto the packed output clock.

For an existing MP4, add several subtitle languages together with
`rendrix add-captions INPUT.mp4 --caption-manifest tracks.json --out OUTPUT.mp4`.
See [the multi-track manifest](docs/integration-api.md#add-several-tracks-in-one-remux).

To save an AAC track for reuse without decoding it, run
`bun run rendrix extract-audio bilingual.mp4 --language jpn --out japanese.m4a`.
For AAC from MP4 to M4A, Rendrix checks compressed packets, timing, encoder
priming, and AAC configuration before writing the output. It also keeps the
language and authored track name, without copying movie-level metadata.

To add a separate spoken-language track to an existing MP4, use
`bun run rendrix add-audio lesson.mp4 --audio-m4a japanese.m4a --language jpn --name "日本語" --out bilingual.mp4`.
The M4A must contain one zero-start AAC-LC stream with exactly the same duration as
the video. This copies packets without re-encoding, trimming, or padding, verifies
existing media and chapters, and keeps the current default audio (if present).
The original files are not changed. The API is `addMp4Audio()` from `rendrix/render`.

To drop an alternate soundtrack, use
`bun run rendrix remove-audio bilingual.mp4 --language eng --out japanese-only.mp4`.
Use `--track N` when language tags are duplicated, or `--all` for a silent copy.
Removing the only default promotes the first remaining audio track. The command
verifies that the picture, kept audio, subtitles, chapters and duration survived
unchanged. It never overwrites the source. The API is `removeMp4Audio()`.

To keep all embedded subtitles but change which one is marked default, run
`bun run rendrix set-default-caption lesson.mp4 --track 1 --out english-default.mp4`.
For the default **audio** language instead, use
`bun run rendrix set-default-audio lesson.mp4 --language jpn --out japanese-first.mp4`.
This keeps the other audio, subtitles and chapters without re-encoding.
Use the zero-based track index from `extract-captions --list`. Track order,
languages, cue packets and timing, video, audio, and chapter markers are verified
unchanged. Only the chosen subtitle is marked default. Players can override the
file's default with their own preferences. The API is `setDefaultMp4Caption()`
from `rendrix/render`.

### MP4 navigation chapters

```sh
bun run rendrix render examples/intro.tsx --renderer cpu --out out/intro.mp4 --chapters chapters.json
bun run rendrix preview examples/intro.tsx --renderer cpu --audio --chapters chapters.json
```

Use **Download preview MP4** in the audio preview to keep the exact snapshot,
including its audio and embedded chapters, without rendering or encoding again.
The page also offers **Download captions (VTT)** when captions were provided.
This is a separate, already-retimed subtitle file, not a burned-in or embedded
track. In automation, `preview INPUT --audio --save-mp4 ./review.mp4` saves
the same MP4 at startup and still starts the preview server. The file remains
after shutdown. The parent directory must already exist and support hard links;
existing destinations are never overwritten. The preview's browser-compatible
H.264 settings are unchanged.

To put a selectable subtitle track in the saved preview instead of relying
on a separate VTT, opt in with `--embed-captions` and a three-letter language.
The video served by the preview and the saved file are identical. Caption
cues are clipped onto the kept frames' packed clock; chapters remain intact.
The existing picture and audio packets are copied, not rendered or encoded
again. Use nonoverlapping plain-text cues. If no cue remains after the cut
or embedding fails, no MP4 is published.

```sh
bun run rendrix preview lesson.tsx --audio --frames 1-24,45-68 \
  --captions lesson.srt --save-mp4 review.mp4 --embed-captions jpn
```

In `withPreviewServer`, set `embedCaptionsLanguage: "jpn"` with
`audio: true`, `captionsFile` and `saveMp4`. The browser still uses the
same retimed WebVTT for playback and search.


Use **Save source frame PNG** to render the selected zero-based source frame
directly to a PNG at the preview scale, even across cut ranges. This renders
one native still using the current local scene and does not decode the H.264,
capture browser caption overlays, or render the whole MP4 again. The video
continues playing if it was playing when you clicked. If you changed the
project or assets after opening the preview, rebuild the preview to compare
with the current source. Only one still can render from a preview at a time.

The audio preview shows the current chapter and offers Previous/Next controls as well as a chapter picker on the already-rendered MP4. With
`--frames 30-89`, a chapter at `startFrame: 0` navigates to source frame 30:
chapter offsets use the zero-based output clip clock.

To review a short phrase in an audio preview, use **Listen to a selection**.
Pause and mark **Set In** and **Set Out**, or enter the zero-based source frame
numbers directly. **Play selection on repeat** plays the selected frames on the
same MP4. Both endpoints are included and the selection must be at least 0.25
seconds. **Clear selection loop** restores the whole-range loop preference
without starting or stopping playback. This is a browser seek loop for
foreground review, not a sample-accurate or gapless export operation.

Add a local UTF-8 `.srt` or `.vtt` file with
`rendrix preview INPUT --audio --captions captions.srt`. The browser can
show or hide the captions without rerendering. For `--frames 30-89`, keep
timestamps on the original composition clock: the preview clips overlapping
cues and shifts them onto the selected clip. Open **Find a caption**, type
part of a line, then click a match to jump to its start on the existing MP4.
Search works with captions turned off, recognizes Japanese, and lists only
cues kept in the preview. Captions do not change the MP4 or its exports.
Use plain-text cues; styling and cue positioning are not supported.

To reuse the export's caption list without copying paths, run
`rendrix preview INPUT --audio --caption-manifest tracks.json --caption-track 1`.
The zero-based index selects the initial track for preview and caption search
(default: 0); paths in the manifest are relative to that file. With multiple
tracks, switch in the player to change the overlay, search, and VTT download
without rendering or restarting playback. For the per-composition
`render-batch` caption manifest, also pass the composition ID:
`rendrix preview INPUT Lesson2 --audio --caption-manifest captions.json --caption-track 1`.
The composition must have a caption set in that manifest. To embed the selected
track in a saved preview MP4, use `--save-mp4` and `--embed-captions` with the
initial track's language. Player switches do not modify the saved MP4.
The full render still embeds all tracks.

Use **Copy preview time** to copy the playback position in decimal seconds.
Paste it after `replace-audio --at` when editing that same MP4.
For a clipped or disjoint preview, this is the downloaded preview MP4's time,
not the uncut source's time. If clipboard access is denied, copy the selected
time manually.

Already have the exported MP4? Review it without rerendering the composition:

```sh
bun run rendrix review-mp4 corrected.mp4 --captions subtitles.srt
```

Open the printed local URL and stop it with Ctrl+C when done. Captions are
optional and use the saved MP4's time; the original file is not changed.
**Playback speed** uses the same 0.25×–2× presets as the A/V preview and
doesn't change the MP4 clock. The chosen speed also applies to repeated sections.
**Bookmark current time** updates the local review page URL. Reload it while
the same review session is running to resume at that position, paused.
To check a narration edit, mark the current position or type the start and end
in seconds, then press **Repeat section**. The section must be at least 0.25 s.
**Stop repeating** keeps ordinary playback going; scrubbing outside the section
or jumping to a chapter or caption also clears the loop. These are playback
controls, not sample-accurate audio cuts or source-frame controls.
Your browser must support the file's codecs.

To start a new review session paused at a known offset, run
`bun run rendrix review-mp4 corrected.mp4 --start-time 12.437`.
Use `rendrix review-mp4 corrected.mp4 --chapter 2` to open paused at the second embedded chapter and automatically prepare its Repeat section range. The flag loads chapters without `--embedded-chapters`; choose either `--chapter` or `--start-time`. The `withMp4Review` API accepts the one-based `initialChapter` option.
Open the URL printed by the command. An offset past the duration is ignored.

For a narration retake, search captions and click **Use range** next to a
result. It fills the exact start and end times without seeking or playing.
Use **Bookmark section** to save both marks in the current review URL. Reloading
opens paused at the start and restores the marks, even for cues too short to
repeat. This is a local bookmark for the same running review session; the MP4
is not changed. **Bookmark current time** replaces it with a point bookmark.
Choose **Repeat section** to listen, or **Copy retake times** to paste the
`--at … --until …` flags into `replace-audio`. For multiple audio tracks, the
audio selector applies to both the WAV and the copied retake flags, which
include the zero-based `--audio-stream-index`. It does not select the
video playback track. A cue shorter than 0.25 s
can still be copied but cannot loop. If the browser blocks clipboard access,
the flags stay selected for manual copying.

With subtitles available, **Download section subtitles (SRT)** saves the
selected track for those marks. Crossing cues are clipped and the section
starts at zero. It works with the subtitle overlay hidden and doesn't move
playback or change the MP4. A range with no cues produces an empty SRT. **Download section audio (WAV)** uses the same marks to extract the selected audio track as 24-bit PCM (track 1 unless changed) with sample-rounded boundaries. It requires FFmpeg/FFprobe and a continuous, zero-start mono/stereo AAC-LC track spanning the movie. The browser download is limited to two minutes per section and does not seek or change the MP4. Use `extract-audio` for longer sections or other supported source formats.

If captions are already embedded as selectable text (MP4 `mov_text`),
open the track without exporting a separate file first:

```sh
bun run rendrix extract-captions corrected.mp4 --list
bun run rendrix review-mp4 corrected.mp4 --caption-track 0
```

To edit just one chapter's subtitles, export a chapter-relative sidecar:
```sh
bun run rendrix extract-captions corrected.mp4 --track 0 --chapter 2 > chapter2.srt
```
Chapter numbers are one-based. Cues touching a chapter boundary without
overlapping are omitted; crossing cues are clipped and all retained times
are rebased to that chapter's start. Use `--format json` for the same cue
times as JSON, or `--format vtt` for a plain-text WebVTT sidecar for a
browser `<track>`. With no cues, SRT output is empty and WebVTT has only
its header. No media is altered. Without `--chapter` the full track is extracted.
For an exact retake interval rather than a chapter, use
`bun run rendrix extract-captions corrected.mp4 --track 0 --at 12.350 --until 14.100 > retake.srt`.
Both times are required, in seconds to millisecond precision. Cues outside the
interval are omitted; crossing cues are clipped and the result starts from the
selected interval's clock, not the original timestamp. The MP4 is not changed.
The Bun API accepts the same boundaries as `startMs` and `endMs`.
To get editable audio from exactly the same interval, use
`bun run rendrix extract-audio corrected.mp4 --at 12.350 --until 14.100 --out retake.wav`. Add `--language jpn` to extract the uniquely tagged Japanese track instead of the first audio track. Use `extract-audio INPUT --list` to see the audio indices, language tags, track labels, and default flag before extracting. To find quiet sections on a particular track, use `silent-parts INPUT --language jpn`. Add `--at 12.350 --until 14.100` to scan only that compatible MP4 interval, measured from its own time zero.
This decodes the selected AAC-LC track to 24-bit PCM with sample-rounded
boundaries. It does not change the MP4. Reuse the flags with `replace-audio`
when reinserting the recording.
Use `--language jpn` (or e.g. `eng`) instead of `--track` to select by a
three-letter MP4 language tag. If it matches multiple tracks, use
`--list` and choose by index; no track is selected automatically.

Track numbers are zero-based subtitle indexes, not FFmpeg stream indexes.
Embedded captions require a zero-start MP4 and FFmpeg/FFprobe. Rendrix reads
one track as plain text for search and display; styling and image-based
subtitles are not supported. Do not combine `--caption-track` and
`--captions`. Review with just a sidecar or no embedded metadata still needs neither tool.

For bilingual review, pass `--embedded-captions` and change **Subtitle track**
while the same movie stays open. **Find a caption** follows the selected track.
The default track (or first text track) opens initially; add `--caption-track N`
to choose a different starting track. Other text tracks load when selected.
Do not mix this picker with `--captions FILE`.

```sh
bun run rendrix review-mp4 corrected.mp4 --embedded-captions --caption-language jpn
```

A three-letter language tag selects the matching embedded text track without
knowing its position; omit `--embedded-captions` to lock review to that track. The preview shows authored track names in the subtitle and audio export menus, and marks forced subtitles.
Missing or duplicate tags are reported instead of silently falling back. For
duplicates, use the zero-based `--caption-track N` instead.

To navigate chapters already in the MP4, add `--embedded-chapters`.
It only requires FFprobe and can be combined with either caption option:

```sh
bun run rendrix review-mp4 corrected.mp4 --embedded-chapters --caption-track 0
```

Use **Previous chapter** or **Next chapter**, or choose a title in **Jump to chapter** and press **Go to chapter**. The current chapter label follows normal playback and seeks. An ordinary
chapter jump preserves playback or pause and uses the saved media's clock.
**Use chapter range** instead loads the selected chapter's start and end into
**Repeat a section** without seeking or changing playback speed or pause.
Repeat that chapter or copy its boundaries as `replace-audio` flags. The final
chapter ends at the media duration rounded down to a millisecond.
The reader accepts the same zero-start, contiguous, named chapters supported
by `extract-chapters`; it does not add or modify chapters.

For example, `chapters.json` can contain `[{"startFrame":0,"title":"Introduction"},{"startFrame":60,"title":"Demo"}]`.
`render()` and `renderMedia()` also accept the array directly. Use up to 64 ordered starts, beginning at zero, in the final output's frame clock (after any cuts). Supported for H.264, H.265 and AV1 MP4. A native engine rebuild is required by this option.

## Architecture and licensing

See [backend design](docs/render-backends.md), [verified dependency decisions](docs/dependency-decisions.md), [dependency license metadata](docs/dependency-licenses.json), and [agent rules](AGENTS.md).

No project open-source license has been selected. The repository visibility is unchanged. Upstream libraries retain their licenses. FFmpeg is external; Remotion is a development-only benchmark dependency with its own license terms. No Remotion implementation code is copied into Rendrix.
