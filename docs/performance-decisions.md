# Performance decisions (2026-10-16)

## P001 — Profile the installed pipeline before retaining DOM

Keep Blitz 0.3.0-beta.3 / AnyRender 0.14 / Parley 0.12 and the existing CPU,
Vello compute and hybrid backends. The initial instrumented 720p Intro CPU
sample attributed 137ms to CSS parsing, 71ms to style resolution, 29ms to
inline text construction/shaping, and only 0.77ms to the second resolve over
150 frames. These are inclusive spans, not an additive partition.

Retain both resolves: synchronous CSS background images can enqueue resource
messages during the first resolve. Removing the second pass saves little and
could produce blank images. Rebuild author DOM/styles/layout for each frame.
This preserves changing content, selectors, transforms, opacity and fonts.

React SSR remains ordinary React server rendering on Bun. It re-evaluates frame
hooks and arbitrary component output every frame; there is no safe general
component-output cache or supported incremental SSR tree in the current API.
A custom reconciler would change component semantics and is outside this patch.
Retained DOM mutation is deferred until author-style resolution dominates after
the cheaper immutable-resource optimizations.

## P002 — Export-owned immutable resources

Vendor the exact published `blitz-dom` release to add narrow timing hooks and
resource reuse. Other Blitz/AnyRender packages remain pinned registry releases.
Upstream revision and license files accompany the vendor source; maintain its
patch list in `vendor/blitz-dom/RENDRIX.md`.

`Layout` owns one `Arc<Resources>` for the export. The exact bundled default UA
stylesheet is parsed once with a shared Stylo lock; its key includes base URL.
One cached stylesheet is retained. Custom UA sheets, author styles, inline CSS,
style resolution, layout and animation state are never shared across documents.
Rendrix does not expose mutable CSSOM access to this immutable sheet.

Decoded raster images use an exact encoded-byte key, preserving correctness if
a file is overwritten at the same URL or two URLs refer to different bytes.
Reads and missing-file checks still run each frame. A mutex-protected LRU stores
at most 128 entries and 64MiB of encoded plus decoded payload. Oversize images
render normally without retention. SVG failures are not cached. All state is
released with `Layout`; no global asset cache or network freshness policy is
introduced. Encoded-key comparisons trade some memory bandwidth for collision
free invalidation without new dependencies.

Retain the `RasterImageData` blob identity as well as its pixel allocation. The
first valid gallery prototype retained pixels but assigned a fresh blob ID to
each document; this defeated downstream conversion caches and kept their weak
sources alive until their 64MiB eviction budget was reached. Profiling exposed
the RSS increase. Stable IDs allow CPU premultiplication and compute image
uploads to reuse the same source. Evicted or changed content receives a new ID;
if eviction happens before a queued resource is delivered, delivery creates a
normal uncached blob. Tests assert both unchanged-ID reuse and changed-ID
invalidation across more frames than the upstream pruning interval.

Synchronous image delivery enters a thread-local RAII scope referring to this
export's resources. Nested scopes restore the previous owner, and guards cannot
move between threads. Resource contents and profiling totals use mutexes;
independent layouts have independent caches. Future asynchronous net providers
must carry the resource owner explicitly rather than rely on this synchronous
scope. Upstream's renderer image caches are separate from this payload budget.

## P003 — Persistent process boundary

Within each export, keep the font registrations, render backend/device/pipelines,
surface, GPU readback buffer and pixel Vec alive, and now retain decoded images
and the UA sheet. Instrument font registration and FFmpeg/tool capability probes
separately from backend initialization.

The existing one-export JSON stream and `render()` API remain compatible. A
long-lived engine would require export/session boundaries, concurrent-request
policy, cancellation, device-loss recovery, per-client font isolation and cache
budgets across resolutions. Keep that protocol work isolated as the next
milestone instead of combining it with resource reuse. FFmpeg still needs a
fresh output muxer for each export. No daemon or cross-export speedup is claimed.

## P004 — GPU timing without speculative synchronization changes

Keep ordered rendering/readback and the existing persistent padded staging buffer.
Measure CPU command replay, renderer preparation/submission API time, copy setup
and submission, completion wait, map request to readiness, and CPU unpacking.
Map-to-ready includes the completion wait and is not additive to it.

Opt-in `RENDRIX_GPU_TIMESTAMPS=1` requests timestamp features only if the adapter
supports both required features. Four timestamps bracket rendering and texture
copy. Hybrid's render pair is in its command encoder and measures GPU execution
of the recorded render commands. Compute's queue interval includes CPU submission
gaps and is **not isolated GPU kernel execution**. The texture-copy pair is in one
encoder. The pinned compute renderer submits internally, and marks its optional
wgpu-profiler interface non-public, so isolated compute pass timings require an
upstream integration rather than enabling an unstable production dependency.
Unsupported hardware simply omits GPU timestamp
fields; CPU-only mode never initializes this machinery.

Timestamp diagnostics add submissions/readback and must be benchmarked separately
from default exports. No asynchronous-readback or encoder-interoperability speedup
is claimed. Direct hardware encoding also needs native texture handle, format and
device ownership integration; selecting an AMF FFmpeg encoder alone does not
remove CPU readback.
