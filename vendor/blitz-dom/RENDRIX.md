# Local patch provenance

Source: crates.io `blitz-dom` **0.3.0-beta.3**, upstream
`DioxusLabs/blitz` revision `5890fab3afb087d8c0c5b0652b8b635f161f3a13`,
path `packages/blitz-dom` (see `.cargo_vcs_info.json`). MIT OR Apache-2.0;
unmodified upstream root license texts are included. Upstream source notices
and bundled assets are retained.

`assets/default.css` retains its Mozilla MPL-2.0 header; the MPL text is included
as `LICENSE-MPL-2.0`. That asset is unmodified and its source is provided here.

Local changes:

- `profile.rs`: scoped structured timing with no stdout output.
- Timing spans in document CSS parsing, style attributes, external CSS,
  style resolution, layout construction/calculation, text construction/shaping
  and image decoding/conversion.
- `resources.rs`: export-owned bounded raster cache (including stable blob IDs)
  and immutable UA sheet, plus scoped resource-error reporting.
- `DocumentConfig::resources`, document shared lock/default-UA reuse;
  iframe documents retain independent resources.
- Synchronous `ImageHandler` consults the scoped decoded cache, preserving kind.
- `jpeg_orientation.rs`: apply ordinary EXIF orientation to decoded JPEG
  rasters before layout and caching; bounded primary-directory probe.
- `node/svg.rs`: normalize a 100% SVG raster viewport axis
  from the fixed axis and viewBox ratio without replacing the original layout attributes.
- Public module exports for the two additions.

No crate version upgrades, renderer substitutions or Remotion source are included.
Rebase these small semantic changes when upgrading Blitz; do not update the
vendored dependency independently of the pinned HTML/paint crates.
