# Rendrix version notes

## Unreleased integration branch

- Choose 44.1 or 48 kHz AAC for the premixed WAV soundtrack in `combine-chunks`, without re-encoding video packets.

- Repeat a seconds-based A/B section in the saved-MP4 review page without changing the file.

- Join matching H.264 4:2:2 or 4:4:4 MP4 chunks by verified packet copy, including supported odd dimensions.

- Stitch existing images into opaque H.264 with optional 4:2:2 or 4:4:4 chroma, preserving supported odd dimensions without padding. The default remains 4:2:0.

- Opt into pointer and keyboard playback on the embedded MP4 Player with native controls hidden, without replacing the media node or rebuilding a snapshot.

- Replace a whole MP4 soundtrack or a timed phrase directly from an AAC-LC M4A recording. Verify its decoded clock and trim encoder padding before resampling while preserving video, subtitles and chapters.

- Append a selectable subtitle track to an already-captioned MP4, verifying that the existing subtitle, video, audio, and chapter data survives unchanged.

- Show a selectable WebVTT sidecar in the MP4-backed React Player. The Bun component preview can clip and shift a local SRT/WebVTT file onto the snapshot clock.

- Expose fitted composition scale and resize events on the MP4-backed React Player without seeking or rebuilding the snapshot.

- Accept 16, 22.05, 32 and 96 kHz PCM16 narration for full-track and phrase replacement in MP4. Preserve the recording rate for whole replacements and the existing AAC rate for phrase edits.

- Accept 16, 22.05, 32 and 96 kHz PCM16 narration in `stitch-frames` and `combine-chunks`, with the same verified 48 kHz output timeline.

- Import 16, 22.05, 32 and 96 kHz PCM16 narration directly in render soundtracks and scheduled audio cues, including canonical extensible WAV.

- Read compatible PCM WAV durations from their headers when sizing scoped compositions, avoiding an FFprobe subprocess per narration clip.

- Delay the buffering poster on the MP4-backed React Player without delaying playback events or the buffering ref state.

- Opt in to skipping non-empty existing batch outputs, with separate reports for skipped and newly rendered files.

- Join matching opaque AV1 MP4 chunks by verified video packet copy, with an optional aligned WAV soundtrack.

- Join matching 8-bit or 10-bit H.265 MP4 chunks without re-encoding video, with the same optional premixed WAV soundtrack as H.264.

- Decode local WOFF2 fonts, including transformed TrueType outlines, in scoped Remotion entries using the native engine.

- Load local WOFF 1.0 faces in scoped entries for native text rendering and measurement, without an external font conversion step.

- Add native AV1 WebM export (libaom, opaque 8-bit video and 48 kHz Opus); retain VP9 as the unconfigured WebM default and MP4 as the AV1 in-memory format.

- Export AV1 to Matroska with default PCM16 or optional Opus audio, preserving the existing MP4 defaults.

- Add disjoint batches to a frame directory with `--no-overwrite`, using stable filename padding and non-replacing publication.

- Infer exact loop ends for repeating scoped audio volume curves on frame-aligned mono/stereo PCM16 or PCM24 WAV sources at 44.1, 48, or 96 kHz, including canonical extensible PCM headers.

- Show runnable CLI examples and per-command options with `--help`, without opening a project or starting the native engine.

- Report unsupported scoped audio and video settings from the migration checker before running the scene.

- Open silent or A/V preview on a named composition and specific source frame without trimming its range.

- Inspect export-mode composition metadata on the CLI without rendering, optionally for just one composition.

- Select sparse source frames and set image naming patterns in the dedicated `render-frames` command.

- Support start, trim, freeze, finite loops and wrapper styles for a whole `Series`.

- Let the last `Series.Sequence` run until its parent ends with `durationInFrames={Infinity}`, including after a retimed cut.

- Schedule two external audio tracks from one JSON file in CLI preview and export, or directly with the `renderMedia` API.

- Select a different local URL asset manifest for each render or preview, without changing the process environment.

- Loop a selected preview range, with or without audio. Enable it at launch with `preview --loop`.

- Save the currently displayed native PNG from the silent preview without re-rendering.

- Let scoped CLI stills use automatic filenames with the selected image format. Accept a bare positional composition ID for automatic still, video, and audio export.

- Retime a whole Series or a Series.Sequence with a whole parent-frame span, including native audio.

- Support retimed Loop iterations on the pinned Remotion clock, including native video and frame-aligned audio.

- Apply a composition's calculated default audio sample rate unless the export explicitly overrides it.

- Expose AV1 encoder speed in the CLI and local render APIs without changing its default.

- Export opaque AV1 MP4 with optional AAC through the CLI and Remotion-style API.

- Deliver encoded composition frames through an awaited `onFrameBuffer` callback without retaining image files.

- Render frames into a caller-created empty directory in the Remotion-style adapter without overwriting files.

- Export H.265 MKV with 48 kHz stereo PCM from the CLI or the Remotion-style file adapter.

- Embed 48 kHz stereo PCM16 in H.264 and H.265 MP4 without changing the default AAC.

- Accept explicit null encoding defaults in the Remotion-style renderMedia adapter.

- Avoid temporary objects in scoped numeric interpolation and copies of standard easing arrays.

- Set video bitrate, encoder buffer limits and maximum keyframe interval for H.264 MKV exports.

- Add `pauseAndReturnToPlayStart()` to the MP4-backed React preview.

- Open the MP4-backed React preview at a chosen zero-based frame with `initialFrame`.

- Support video bitrate, optional max rate and buffer size for VP8/VP9 WebM exports.

- Expose 8-bit H.264 4:2:2 and 4:4:4 for Matroska in the CLI and local renderMedia adapter.

- Recover valid captions from mixed-quality SRT imports in scoped Remotion entries.

- Repeat a finite trimmed visual range with the Remotion Sequence loop prop.

- Support the Remotion Sequence freeze prop for native visual frames.

- Keep Sequence wrapper styles, CSS classes and child dimensions when migrating Remotion entries.

- Support repeat and extend volume callbacks for scoped Html5Audio inside a single enclosing Loop.

- Support scoped `cancelRender()` for native exports without losing authored errors or replacing existing output.

- Let scoped video volume curves extend across an enclosing Loop without extending the source video clock.

- Keep the original render failure diagnostic when the client cancels the native frame stream.

- Find unsupported Remotion exports used through immutable CommonJS or awaited-import namespace bindings.
- Detect unsupported exports directly extracted from literal CommonJS require calls and awaited dynamic imports in the migration checker.

- Loop scoped audio at sample boundaries on the native PCM clock.
- Support repeating and extended volume curves for scoped audio loops with authored trim endpoints.
- Add scoped pitch-preserving audio playback rates for non-looped clips.
- Loop scoped standalone Audio at changed speeds without an explicit trim end.

- Add scoped TransitionSeries overlays, bookend transitions and the none presentation.
- Render scoped iris and clockwise wipe presentations with native CSS shape clipping.

- Add a seekable native audio preview snapshot and an MP4-backed React Player adapter.
- Render a component and input props on the Bun host for the MP4-backed Player.
- Add a Bun CLI checker that reports unsupported Remotion imports and native-rendering migration guidance.
- Add a native Tailwind v4 pixel regression and report literal Canvas, WebGL and WebGPU context requests.

- Expand scoped Remotion timeline, media, captions, transitions, CSS, Tailwind and native SVG support. Add a loopback native preview Player.

- Loop explicit local-video trim ranges on the exact native source clock.

- Honor fractional playback rates and exclusive trim endpoints in scoped Remotion video.

- Add scoped Remotion Video and OffthreadVideo adapters for muted local video and frame-based trims.

- Add opt-in native export deadlines and interrupt pending acknowledgements on cancellation.

- Add opt-in CPU static-frame reuse with unchanged frame order and audio timing.

- Reuse decoded WAV data within one native export while keeping per-track trims, gain and fades.
- Export a composition frame range with a shared sound clock and cooperative cancellation.
- Add render-scoped HTML plugins and restore Series, Loop, Transition, SRT/WebVTT captions and local VFR VideoClip.
- Mix authored AudioClips and a scoped Remotion Audio subset on the native PCM clock. Add export progress and MP4 no-overwrite.
- Add opt-in FFmpeg decoding and resampling for local programmatic audio tracks.
- Add local acceptance scripts and a static Remotion migration checker. Pin the benchmark reference to Remotion 4.0.547.

## 0.1.7 (development)

- Added optional WAV source trim and linear clip fades to programmatic MP4 audio tracks. Native Linux/Windows tests inspect decoded AAC output and preserve prior output on invalid input.

## 0.1.6 (development)

- Add a browser DOM player with host-supplied frame loading and drawing, native play/pause, a scrubber, and independent disposal. Cover canvas pixel updates and seek behavior in Chromium; audio and frame transport remain out of scope.

## 0.1.5 (development)

- Add a native PNG scrub session and a scoped host API with resolved composition timing.
- Export browser-safe playback state from `rendrix/preview`. Its scheduler allows a slow frame to finish, coalesces subsequent clock positions, and holds the last frame until the end of the timeline.
- No packaged Player UI, transport, or media/audio synchronization. Development metadata only; no registry publication.

## 0.1.4 (development)

- In explicit Remotion compatibility mode, async `calculateMetadata` can set render dimensions, FPS, duration and props. Native tests check output dimensions and all three decoded frames.
- `staticFile` and a basic native `Img` can show local images from the nearest package's `public/` directory or an explicit public directory. Linux and Windows CPU tests decode the exported pixel, including an image with Japanese characters, spaces, `#`, and `%` in its filename.
- Does not add Studio, Player, browser-loading behavior, or Remotion timeline video/audio support. Development metadata only; no registry publication.

## 0.1.3 (development)

- List and render named compositions, folders and per-render input props without changing the legacy single-entry API.
- Opt into a tested native subset for existing Remotion `registerRoot` entry files. Linux and Windows CPU tests validate independent project catalogs, explicit failures and frame/prop-dependent output pixels; this is not general Remotion or GPU hardware compatibility.

## 0.1.2 (development)

- The native programmatic renderer mixes up to two local PCM16 WAV clips with frame-based placement, duration, and independent gain.
- Native Linux and Windows integration tests decode the 29 fps MP4 and verify solo, overlap, and silence intervals. Invalid audio leaves prior output untouched.
- The CLI's single-WAV option remains supported. GPU hardware execution is not implied.

## 0.1.1 (development)

- Native MP4 export can include one local stereo 48 kHz PCM16 WAV from composition frame zero, encoded as AAC and verified before replacing the output.
- Short source audio is padded; long audio is trimmed to the video duration. Invalid input leaves the previous output unchanged.
- The Linux CPU integration test decodes a generated soundtrack and checks that the expected signal and silence appear in their intended windows. This does not establish Windows runtime or GPU hardware parity.

## 0.1.0

Initial CPU-first native TSX-to-H.264 workflow, with optional GPU backends and basic timeline primitives.
