# Compatibility matrix (current checkpoint)

These are Rendrix's independent APIs, not Remotion source/API compatibility.

| Capability | Status | Evidence / boundary |
|---|---|---|
| Bun React SSR, frame hooks, Sequence, spring/interpolate | Supported/tested | Existing API/motion suites; independent frames, no effects |
| CPU rendering without GPU | Supported/tested | Default dependency graph and selection tests |
| Local PNG/JPEG and local TTF/TTC | Supported/tested subset | Existing cache/Unicode/font fixtures; supply licensed CJK font |
| Local VideoClip | Supported/tested subset | RGB H264 VFR, SDR H26430/24fps, exact trim/speed mapping, overlap/reverse seek; bounded local sources |
| General FFmpeg formats/codecs | Partial | Depends on installed FFmpeg and valid monotonic PTS/endpoint; not all codecs validated |
| Source rotation, HDR/wide gamut | Unsupported | Rotation rejected; SDR production subset only |
| Video positioning/opacity/transform | Partial | Shared img/CSS path; all CSS effects not verified |
| AudioClip, video source sound | Partial/tested | Explicit AudioClip using WAV/video path; 48k stereo mix/AAC; generated 32k mono fixture |
| Audio trim/gain/fades/overlap/silence | Supported/tested subset | Native sample tests and repeated 30s sync fixture; source PCM <=64MiB total |
| Audio playback speed/pitch, arbitrary stream edit lists | Unsupported | No implicit alteration or guessed browser audio semantics |
| Japanese fallback | Partial | Registered local Yu Gothic + Roboto tested previously; no bundled OS fonts |
| SRT/captions, Series/Loop | Supported/tested subset | Exact cue ends, nested frame offsets, literal multiline Japanese/Latin text |
| Fade/crossfade/slide/wipe/scale | Supported/tested subset | Deterministic wrappers; overlapping Sequences; vertical showcase visual review |
| Compute/Auto GPU | Experimental | Existing repeated-output mismatch unresolved |
| Hybrid GPU | Experimental | Existing fixtures pass; broad production media tests pending |
| Browser APIs, HTML5 media playback, canvas/WebGL | Unsupported | No Chromium in production |
| Async components, effects, persistent React state | Unsupported | Ordinary per-frame synchronous SSR |
| PNG/ranges/draft/props/inspect/progress/cancel CLI | Supported/tested subset | Windows process/encoder cleanup, output protection; Linux unverified; inspect excludes CSS URLs |
| Multi-export daemon, retained DOM, zero-copy encoding | Planned | Not implemented |
| 30-second vertical synthetic showcase | Supported/tested | 900 frames, binary frame IDs/PTS, AAC sync, repeated CPU equality, Japanese sample review |
| Real narrated project / ordinary-player smoke | Planned | Synthetic formant voice is not spoken narration; no interactive player test |
| Process-tree resource measurement | Partial/tested | Windows sampled memory/CPU; fixed conservative media budgets, no global hard cap |
