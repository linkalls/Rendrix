# Native media pipeline

Decision: keep ordinary Bun React SSR and the shared Blitz/AnyRender layout.
`VideoClip` emits an explicit `rendrix-video:` image resource with a local source
URL and integer/rational timeline parameters. Rust resolves it before painting;
no HTML5 playback, browser globals, custom React reconciler or Remotion code.
The decoder is independent of CPU/GPU layout and rasterization.

Composition FPS is currently a positive integer. Speed and source trim use
positive rational seconds. At local output frame n, source time is
`trim + n * speed / output_fps`. Choose the last source presentation timestamp
not greater than this time. PTS comparisons use i128 cross multiplication, never
an accumulated floating-point clock. Normalize the source to its first video
PTS. VFR uses actual per-frame timestamps, not average FPS. Stream endpoints
are exclusive; out-of-range requests fail rather than repeat a stale frame.

FFprobe indexes presentation timestamps once per source. FFmpeg decodes in
presentation order through a persistent raw-RGBA pipe with no output frame-rate
conversion. A bounded PNG frame LRU bridges the existing synchronous image
resource interface. This incurs PNG encode/decode cost, explicitly measurable;
a direct AnyRender image bridge is a later optimization. Sequential requests
reuse a decoder; a cache-missing backward seek restarts from the beginning for
correct GOP handling. This is accurate but potentially expensive for long seeks.
All requests are serialized per export; no global decoder cache exists.

Initial conservative limits: four distinct video assets/decoders, 64MiB cached
PNG payload, one million indexed timestamps, 64MiB probe JSON, 8192 maximum
source dimension and 64MiB per raw frame. A bounded decoder channel provides
backpressure. Read/probe deadlines propagate failures, kill and reap children;
Drop closes channels before joining reader threads. Source size/mtime changes
during export fail explicitly; a new export re-indexes new content. Rotated
metadata inputs are rejected until their layout semantics are tested.

Audio is separately declared with AudioClip (use the same local video path for
source sound). Per-frame SSR collects declarations in an export-local React
context; Sequence offsets therefore apply normally. Native Rust mixes stereo
48kHz float samples at integer sample boundaries, with trim, frame-evaluated
gain, sample-level fades, overlap, silence and an explicit hard peak guard.
Choose gains with headroom; clipped-sample counts are reported, not hidden.
FFmpeg decodes/resamples each distinct audio source once. Aggregate retained
PCM is limited to 64MiB/16 sources; oversize input fails, and chunked long-source
decoding is planned. Temporary transient decode buffers add to retained memory.
Playback-speed/pitch modification of audio is not yet offered.

A lazily created, 512MiB-limited PCM disk spool includes leading/trailing silence.
After visual encoding it is muxed with copied H264 and AAC192k; no video re-encode.
Only after both streams are probed does atomic output finalization occur. All
PCM/mux/video temporary files are export-owned and removed on ordinary errors.
Source sample-rate/channel conversion uses FFmpeg, with no browser audio graph.
Exact boundary tests and decoded AAC burst tests cover frame zero, offset tracks
and 29.5s through a repeated 30-second export. AAC padding is allowed within one
output frame; these tests do not establish arbitrary container edit-list parity.

SRT captions, timeline helpers, production CLI and the900-frame CPU synthetic
showcase are now verified; see production-readiness.md for exact acceptance
boundaries and remaining work. GPU modes remain experimental due to recorded repeat
differences; CPU is the trusted baseline. Existing public render calls remain
compatible. Exact resource limits and remaining gaps accompany the readiness
report. No universal format or browser parity claim is made.
