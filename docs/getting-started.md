# Local installation and media authoring

Use Bun (no Node.js/npm runtime), Rust 1.92+ and external FFmpeg/ffprobe with
libx264, AAC and your input decoders. No binaries/fonts are redistributed.
Windows: install the MSVC Rust toolchain plus C++ build tools/Windows SDK and put
FFmpeg/bin on PATH. Linux: install the stable Rust toolchain and your distribution
FFmpeg development/runtime prerequisites; this new media slice is Windows-tested,
not yet Linux-validated. Run from the repository root:

```sh
bun install --frozen-lockfile
cargo build --release --locked
bun run rendrix doctor
bun run render examples/intro.tsx --renderer cpu --out artifacts/intro-new.mp4
```

The CPU build never needs Vulkan or a GPU. For experimental GPU modes, build
`cargo build --release --locked --features gpu` and install a suitable current
graphics driver. Windows WGPU_BACKEND=vulkan or dx12 is selectable. CPU is the
recommended production baseline; see existing GPU repeatability failures.

Composition `config` exports width, height, integer fps and durationInFrames.
Default component props can be exported as `defaultProps`; `--props FILE.json`
overrides them. Render each frame deterministically from frame/config hooks.
Effects, browser globals and asynchronous components are not playback machinery.
Use local VideoClip/AudioClip, not ordinary HTML media elements. Their paths
resolve beside the composition; CLI font paths resolve from the current directory.
Use rational trimStart/trimEnd seconds and rational VideoClip playbackRate.
Audio speed/pitch is not implemented; source sound requires an explicit AudioClip.
Audio tracks may be shorter than output (remaining samples are silence).

```sh
bun run rendrix inspect examples/intro.tsx
bun run rendrix frame examples/intro.tsx --frame 74 --renderer cpu --out artifacts/preview.png
bun run render examples/intro.tsx --start 30 --end 90 --draft 0.5 --renderer cpu --out artifacts/draft.mp4
```

Ranges are [start,end), with original composition hooks and media time preserved;
the exported MP4 starts at zero. `--frames N` remains available (cannot combine
with --end). `--draft SCALE` renders a scaled whole scene with even dimensions;
it does not crop the composition. `--width`, `--height`, `--fps` change the hook
configuration, preserve the authored frame count and may change duration/layout.
PNG preview currently uses one native frame plus a temporary one-frame MP4.
Inspect scans every synchronous frame's explicit media/img declarations and
exported fonts; CSS URL dependencies are not exhaustively inventoried.

CLI outputs require `--overwrite` to replace files. Programmatic render keeps
its legacy replacement default; set overwrite:false for protection. No-clobber
finalization uses a same-filesystem hard link and fails on unsupported filesystems
instead of replacing an existing file. On errors, ordinary Rust cleanup and the
Bun supervisor remove worker-specific pending files. SIGINT/SIGTERM or an
AbortSignal cancels; Windows taskkill /T and Linux /proc descendant enumeration
provide forced process-tree cleanup. Linux cancellation is implemented but not
yet exercised on this host. No mid-render GPU replay is implemented.

Progress goes to stderr, results JSON to stdout; `--quiet` suppresses progress.
`--timeout-ms N` controls each engine-response deadline (default120000ms).
Media probes/reads have 30-second deadlines. Input limits currently are fixed,
documented conservative budgets rather than a fully configurable global memory
limit. See media-architecture.md. Oversize inputs fail; normalize/trim them with
FFmpeg rather than silently losing media. A future chunked audio decoder removes
the current 64MiB aggregate decoded-source constraint.

Register local Japanese TTF/TTC with `fonts` export or `--font`; use the actual
CSS family plus explicit fallback (e.g. Yu Gothic,Roboto). Never copy OS fonts into
the project. On Linux supply a licensed CJK font and its family. Captions accepts
parsed SRT cues with millisecond timestamps, wrapping/line height/alignment and
animated entry; text is literal, not subtitle HTML. Automatic text fitting and
text outline/shadow compatibility are not yet established. Unsupported browser
elements and known unimplemented filter/blend/perspective effects fail early;
the complete CSS universe is not validated.

Troubleshooting: set RENDRIX_FFMPEG/RENDRIX_FFPROBE to executable paths if PATH
lookup fails; use RENDRIX_ENGINE or --engine for a nondefault native binary.
Missing glyphs require font coverage/family checks, not a different renderer.
Ambiguous video endpoints/rotation require normalized source media. Corrupt media,
missing streams, memory budgets and invalid output timing are errors. Close media
players holding output open on Windows. Keep raw/stills diagnostics only when
needed: large raw exports consume disk outside media cache budgets.

Packaging remains local: Bun workspace package + release Rust binary + external
FFmpeg and fonts. No npm/package publication or FFmpeg redistribution is prepared
without a separate license review and explicit authorization.


## External plugins

Compose optional Bun-side `RendrixPlugin` objects with a `plugins` export
from the TSX composition, or pass them to the programmatic render call. Hooks
support one-time setup, ordered optional HTML/audio frame transformations and
reverse-order teardown. Plugins cannot alter composition frame timestamps or
native GPU implementation. See [plugin architecture](plugin-architecture.md)
and `examples/plugin-overlay.tsx`. Do not load untrusted plugins.
