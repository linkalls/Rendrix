use std::fs::OpenOptions;
use std::io::{self, BufWriter, Cursor, Read, Write};

use anyhow::{Context, Result, ensure};
use image::codecs::{png::PngEncoder, webp::WebPDecoder};
use image::{AnimationDecoder, ExtendedColorType, ImageDecoder, ImageEncoder, Rgba};
use serde::Serialize;

const MAX_SOURCE: usize = 16 * 1024 * 1024;
const MAX_DECODED: usize = 64 * 1024 * 1024;
const MAX_DIMENSION: u32 = 2048;
const MAX_FRAMES: usize = 1024;

#[derive(Debug, Serialize)]
struct Timeline {
    width: u32,
    height: u32,
    ends: Vec<u64>,
}

fn u24le(bytes: &[u8]) -> u32 {
    u32::from_le_bytes([bytes[0], bytes[1], bytes[2], 0])
}

fn u32le(bytes: &[u8]) -> usize {
    u32::from_le_bytes(bytes[..4].try_into().expect("validated field")) as usize
}

fn inspect(bytes: &[u8], budget: usize) -> Result<Timeline> {
    ensure!(
        (30..=MAX_SOURCE).contains(&bytes.len())
            && &bytes[..4] == b"RIFF"
            && &bytes[8..16] == b"WEBPVP8X"
            && u32le(&bytes[4..8]).checked_add(8) == Some(bytes.len())
            && u32le(&bytes[16..20]) == 10
            && bytes[20] & 2 != 0,
        "expected a bounded animated WebP RIFF file"
    );
    let width = u24le(&bytes[24..27]) + 1;
    let height = u24le(&bytes[27..30]) + 1;
    ensure!(
        width <= MAX_DIMENSION && height <= MAX_DIMENSION,
        "animated WebP dimensions must be within 2048×2048"
    );
    let frame_bytes = width as usize * height as usize * 4;
    let limit = (budget.min(MAX_DECODED) / frame_bytes).min(MAX_FRAMES);
    let mut seen_anim = false;
    let mut ends = Vec::new();
    let mut duration = 0_u64;
    let mut at = 30;
    while at < bytes.len() {
        ensure!(at + 8 <= bytes.len(), "truncated WebP chunk header");
        let chunk = &bytes[at..at + 4];
        let size = u32le(&bytes[at + 4..at + 8]);
        let start = at + 8;
        let end = start
            .checked_add(size)
            .and_then(|end| end.checked_add(size & 1))
            .context("invalid WebP chunk size")?;
        ensure!(end <= bytes.len(), "truncated WebP chunk");
        match chunk {
            b"VP8X" => anyhow::bail!("multiple extended WebP headers"),
            b"ANIM" => {
                ensure!(!seen_anim && size == 6, "invalid WebP animation header");
                seen_anim = true;
            }
            b"ANMF" => {
                ensure!(seen_anim && size >= 24, "invalid WebP animation frame");
                ensure!(
                    ends.len() < limit,
                    "animated WebP decoded-pixel or 1024-frame budget exceeded"
                );
                let x = u24le(&bytes[start..start + 3]) * 2;
                let y = u24le(&bytes[start + 3..start + 6]) * 2;
                let w = u24le(&bytes[start + 6..start + 9]) + 1;
                let h = u24le(&bytes[start + 9..start + 12]) + 1;
                let delay = u24le(&bytes[start + 12..start + 15]);
                ensure!(
                    x + w <= width && y + h <= height,
                    "WebP animation frame is outside its canvas"
                );
                ensure!(delay > 0, "animated WebP requires positive frame delays");
                duration += u64::from(delay) * 1000;
                ends.push(duration);
            }
            _ => {}
        }
        at = end;
    }
    ensure!(!ends.is_empty(), "WebP has no animation frames");
    Ok(Timeline {
        width,
        height,
        ends,
    })
}

/// Private worker mode: reads one bounded WebP from stdin, writes only PNG
/// frames with fixed names in the caller's empty temporary directory.
pub(crate) fn run(budget: usize) -> Result<()> {
    ensure!(
        budget > 0 && budget <= MAX_DECODED,
        "invalid WebP decoded-pixel budget"
    );
    let mut bytes = Vec::new();
    io::stdin()
        .lock()
        .take((MAX_SOURCE + 1) as u64)
        .read_to_end(&mut bytes)?;
    let timeline = inspect(&bytes, budget)?;
    // Even an animation with opaque subrectangles can have uncovered alpha.
    // Decode the validated private copy into RGBA and dispose to transparent,
    // as Chromium does regardless of the optional ANIM background hint.
    bytes[20] |= 0x10;
    let mut decoder = WebPDecoder::new(Cursor::new(bytes)).context("open animated WebP")?;
    ensure!(
        decoder.has_animation() && decoder.dimensions() == (timeline.width, timeline.height),
        "decoded WebP header does not match its timeline"
    );
    decoder.set_background_color(Rgba([0, 0, 0, 0]))?;
    let mut count = 0;
    let mut duration = 0_u64;
    for frame in decoder.into_frames() {
        let expected = *timeline
            .ends
            .get(count)
            .context("decoded too many WebP frames")?;
        let frame = frame.context("decode animated WebP frame")?;
        let (num, den) = frame.delay().numer_denom_ms();
        ensure!(den == 1, "unexpected WebP delay unit");
        duration += u64::from(num) * 1000;
        ensure!(
            duration == expected,
            "decoded WebP delay does not match its timeline"
        );
        let rgba = frame.into_buffer();
        let path = format!("frame-{:04}.png", count + 1);
        let mut output =
            BufWriter::new(OpenOptions::new().create_new(true).write(true).open(path)?);
        PngEncoder::new(&mut output).write_image(
            rgba.as_raw(),
            timeline.width,
            timeline.height,
            ExtendedColorType::Rgba8,
        )?;
        output.flush()?;
        count += 1;
    }
    ensure!(
        count == timeline.ends.len(),
        "incomplete animated WebP decode"
    );
    super::emit(serde_json::to_value(timeline)?)
}
