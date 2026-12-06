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
    timeline: Timeline,
    transparent: bool,
    scratch: Vec<u8>,
}

impl Animation {
    pub(crate) fn new(
        path: &Path,
        (width, height): (u32, u32),
        timeline: Timeline,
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
            timeline,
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
        frame.delay = self.timeline.delay(index);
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

#[derive(Clone, Copy)]
pub(crate) struct Timeline {
    fps: u32,
    step: u32,
    source_frames: u32,
    frames: u32,
}

impl Timeline {
    pub(crate) fn new(fps: u32, step: u32, source_frames: u32, frames: u32) -> Result<Self> {
        ensure!(
            fps > 0 && step > 0 && source_frames > 0,
            "Empty or invalid GIF timeline"
        );
        ensure!(
            source_frames.div_ceil(step) == frames,
            "Incorrect GIF frame count"
        );
        ensure!(
            u64::from(fps) <= 50 * u64::from(step),
            "GIF output requires at most 50 fps after sampling"
        );
        ensure!(
            100 * u64::from(step.min(source_frames)) <= u64::from(u16::MAX) * u64::from(fps),
            "GIF frame delay exceeds 655.35 seconds"
        );
        Ok(Self {
            fps,
            step,
            source_frames,
            frames,
        })
    }

    fn delay(self, index: u32) -> u16 {
        let start = u64::from(index) * u64::from(self.step);
        let end = (start + u64::from(self.step)).min(u64::from(self.source_frames));
        // A sub-20ms partial tail may otherwise be read at a viewer's default delay.
        ((tick(end, self.fps) - tick(start, self.fps)) as u16).max(2)
    }

    fn seconds(self) -> f64 {
        let last_start = u64::from(self.frames - 1) * u64::from(self.step);
        (tick(last_start, self.fps) + u64::from(self.delay(self.frames - 1))) as f64 / 100.0
    }
}

pub(crate) fn verify(
    path: &Path,
    (width, height): (u32, u32),
    timeline: Timeline,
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
    for frame in 0..timeline.frames {
        let actual = gif.read_next_frame()?.context("Missing GIF frame")?;
        ensure!(
            actual.delay == timeline.delay(frame)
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
    let seconds = timeline.seconds();
    Ok(json!({
        "format":{"format_name":"gif","duration":seconds.to_string()},
        "streams":[{"codec_type":"video","codec_name":"gif","width":width,"height":height,
                    "nb_read_frames":timeline.frames.to_string(),"duration":seconds.to_string()}],
        "number_of_gif_loops":loops,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delay_rounds_the_timeline_not_each_frame() {
        let timeline = Timeline::new(30, 1, 30, 30).unwrap();
        let delays = (0..30).map(|i| timeline.delay(i)).collect::<Vec<_>>();
        assert_eq!(&delays[..6], &[3, 4, 3, 3, 4, 3]);
        assert_eq!(delays.iter().sum::<u16>(), 100);
        assert_eq!(
            Timeline::new(50, 1, u32::MAX, u32::MAX)
                .unwrap()
                .delay(u32::MAX - 1),
            2
        );
        assert_eq!(
            Timeline::new(1, 1, u32::MAX, u32::MAX)
                .unwrap()
                .delay(u32::MAX - 1),
            100
        );
    }

    #[test]
    fn sampling_keeps_exact_source_cut_and_validates_delay() {
        let timeline = Timeline::new(30, 2, 3, 2).unwrap();
        assert_eq!([timeline.delay(0), timeline.delay(1)], [7, 3]);
        assert_eq!(timeline.seconds(), 0.1);
        let short_tail = Timeline::new(120, 3, 4, 2).unwrap();
        assert_eq!([short_tail.delay(0), short_tail.delay(1)], [3, 2]);
        assert_eq!(short_tail.seconds(), 0.05);
        assert_eq!(Timeline::new(60, 2, 60, 30).unwrap().seconds(), 1.0);
        assert!(Timeline::new(60, 1, 60, 60).is_err());
        assert!(Timeline::new(30, 2, 3, 3).is_err());
        assert!(Timeline::new(1, 1000, 1000, 1).is_err());
        assert_eq!(Timeline::new(1, u32::MAX, 1, 1).unwrap().delay(0), 100);
    }
}
