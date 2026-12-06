use anyhow::{Context, Result, ensure};
use gif::{DecodeOptions, DisposalMethod, Encoder, Frame, Repeat};
use serde_json::{Value, json};
use std::{
    fs::File,
    io::{BufReader, BufWriter, Write},
    path::Path,
};

pub(crate) struct Animation {
    encoder: Encoder<BufWriter<File>>,
    size: (u16, u16),
    fps: u32,
    transparent: bool,
    scratch: Vec<u8>,
}

impl Animation {
    pub(crate) fn new(
        path: &Path,
        (width, height): (u32, u32),
        fps: u32,
        transparent: bool,
        loops: Option<u16>,
    ) -> Result<Self> {
        let size = (u16::try_from(width)?, u16::try_from(height)?);
        let file = File::create_new(path)?;
        let mut encoder = Encoder::new(BufWriter::new(file), size.0, size.1, &[])?;
        match loops {
            None => encoder.set_repeat(Repeat::Infinite)?,
            Some(0) => {}
            Some(count) => encoder.set_repeat(Repeat::Finite(count))?,
        }
        Ok(Self {
            encoder,
            size,
            fps,
            transparent,
            scratch: Vec::new(),
        })
    }

    pub(crate) fn frame(&mut self, index: u32, rgba: &[u8]) -> Result<()> {
        self.scratch.clear();
        self.scratch.extend_from_slice(rgba);
        for px in self.scratch.as_chunks_mut::<4>().0 {
            if self.transparent && px[3] < 128 {
                *px = [0; 4];
            } else {
                px[3] = 255;
            }
        }
        // Keep a palette only for the current frame, rather than buffering the entire GIF.
        // A local palette keeps 256 colors per frame even when the scene's palette changes.
        let mut frame = Frame::from_rgba_speed(self.size.0, self.size.1, &mut self.scratch, 10);
        frame.delay = delay(index, self.fps);
        frame.dispose = if self.transparent {
            DisposalMethod::Background
        } else {
            DisposalMethod::Keep
        };
        self.encoder.write_frame(&frame)?;
        Ok(())
    }

    pub(crate) fn finish(self) -> Result<()> {
        // into_inner writes the GIF trailer and propagates any error before publishing.
        self.encoder.into_inner()?.flush().context("Flush GIF")
    }
}

fn tick(frame: u64, fps: u32) -> u64 {
    let fps = u64::from(fps);
    (frame * 100 + fps / 2) / fps
}

fn delay(frame: u32, fps: u32) -> u16 {
    let frame = u64::from(frame);
    (tick(frame + 1, fps) - tick(frame, fps)) as u16
}

pub(crate) fn verify(
    path: &Path,
    (width, height): (u32, u32),
    fps: u32,
    frames: u32,
    loops: Option<u16>,
) -> Result<Value> {
    let expected_repeat = loops.map_or(Repeat::Infinite, Repeat::Finite);
    let mut options = DecodeOptions::new();
    options.skip_frame_decoding(true);
    options.check_frame_consistency(true);
    let mut gif = options.read_info(BufReader::new(File::open(path)?))?;
    ensure!(
        u32::from(gif.width()) == width && u32::from(gif.height()) == height,
        "Incorrect GIF dimensions"
    );
    for frame in 0..frames {
        let actual = gif.read_next_frame()?.context("Missing GIF frame")?;
        ensure!(
            actual.delay == delay(frame, fps)
                && u32::from(actual.width) == width
                && u32::from(actual.height) == height,
            "Incorrect GIF frame metadata at {frame}"
        );
    }
    ensure!(
        gif.read_next_frame()?.is_none(),
        "Unexpected extra GIF frame"
    );
    ensure!(gif.repeat() == expected_repeat, "Incorrect GIF loop count");
    let seconds = tick(u64::from(frames), fps) as f64 / 100.0;
    Ok(json!({
        "format":{"format_name":"gif","duration":seconds.to_string()},
        "streams":[{"codec_type":"video","codec_name":"gif","width":width,"height":height,
                    "nb_read_frames":frames.to_string(),"duration":seconds.to_string()}],
        "number_of_gif_loops":loops,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delay_rounds_the_timeline_not_each_frame() {
        let delays = (0..30).map(|i| delay(i, 30)).collect::<Vec<_>>();
        assert_eq!(&delays[..6], &[3, 4, 3, 3, 4, 3]);
        assert_eq!(delays.iter().sum::<u16>(), 100);
        assert_eq!(delay(u32::MAX, 50), 2);
        assert_eq!(delay(u32::MAX, 1), 100);
    }
}
