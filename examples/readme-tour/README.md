# Rendrix feature tour

This silent 15-second demo is authored in [tour.tsx](tour.tsx) and rendered using Rendrix's native CPU pipeline. It uses only original graphics and the renderer's bundled font. The MP4 contains selectable English captions and four chapters. The smaller GIF in the root README is made by FFmpeg from the decoded MP4, not rendered separately.

With the same Bun, Rust, and FFmpeg prerequisites as the root README:

```sh
bun install --frozen-lockfile
cargo build --release --locked
bash examples/readme-tour/render.sh artifacts/readme-tour
```

Output: `artifacts/readme-tour/rendrix-tour.mp4` and `rendrix-tour.gif`. The optional first argument chooses the destination.
