# Production showcase (synthetic acceptance project)

From the repository root: `bun examples/production-showcase/render.ts`.
This builds a release **CPU-only** engine, generates local fixtures, renders
1080×1920/30fps/900 frames with H264+AAC, and probes the output. Existing output
is protected; move it deliberately before rerunning this convenience command.
Run the validation/benchmark scripts separately for full acceptance evidence.

Windows uses installed Yu Gothic; no font is copied. Other hosts require
RENDRIX_JAPANESE_FONT and RENDRIX_JAPANESE_FAMILY for a licensed local CJK font.
FFmpeg/ffprobe must be on PATH or specified through RENDRIX_FFMPEG/FFPROBE.

All video/image/audio assets are deterministic synthetic fixtures. Clip A is
FFmpeg testsrc2 at30fps with an880Hz source sound; B is transformed testsrc2
at24fps. Images are procedural PNGs. Music is generated220/330Hz tones with
a29.5s synchronization marker. The separate voice fixture uses synthesized
voiced/formant tones, **not intelligible spoken narration or a licensed voice**.
Replace these paths with your own licensed screen recordings, narration and
music for real work. No external downloads or OS font redistribution occurs.

Opening/closing titles, Japanese/English animated SRT captions, overlapping
crossfades, multiple images and source audio illustrate the production subset.
Ten binary cells at the bottom encode absolute frame index: validation can
detect missing, reordered or duplicated output frames after H264 decoding.
This fixture passing does not establish full Remotion/browser parity or GPU
determinism. Exact readiness and unresolved acceptance items are reported in
docs/production-readiness.md.
