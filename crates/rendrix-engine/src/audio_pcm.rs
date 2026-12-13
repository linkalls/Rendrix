//! Internal stereo PCM mixing for the repository's private native engine crate.
//! This module performs no file I/O, decoding, muxing, or device initialization.
use anyhow::{Result, ensure};

pub const SAMPLE_RATE: u32 = 48_000;
pub const MAX_TRACKS: usize = 64;
const MAX_SOURCE_FRAMES: usize = 64 * 1024 * 1024 / 8;

pub struct StereoPcm(Vec<[f32; 2]>);

impl StereoPcm {
    pub fn new(samples: Vec<[f32; 2]>) -> Result<Self> {
        ensure!(
            !samples.is_empty() && samples.len() <= MAX_SOURCE_FRAMES,
            "Invalid decoded audio length"
        );
        ensure!(
            samples
                .iter()
                .flatten()
                .all(|x| x.is_finite() && x.abs() <= 32.0),
            "Decoded PCM must be finite and within audio headroom"
        );
        Ok(Self(samples))
    }

    pub fn decoded_bytes(&self) -> usize {
        self.0.len() * size_of::<[f32; 2]>()
    }

    pub fn sample_count(&self) -> u32 {
        self.0.len() as u32
    }

    pub fn validate_trim(&self, trim_samples: u32) -> Result<usize> {
        let trim = usize::try_from(trim_samples)?;
        ensure!(trim < self.0.len(), "Audio trim is past the source");
        Ok(trim)
    }
}

#[derive(Clone, Copy)]
pub enum TrackSource<'a> {
    Decoded(&'a StereoPcm),
    Window {
        pcm: &'a StereoPcm,
        first_sample: u64,
    },
}

impl<'a> TrackSource<'a> {
    fn samples_and_origin(self) -> (&'a [[f32; 2]], u64) {
        match self {
            Self::Decoded(pcm) => (&pcm.0, 0),
            Self::Window { pcm, first_sample } => (&pcm.0, first_sample),
        }
    }
}

#[derive(Clone, Copy)]
pub struct Track<'a> {
    pub source: TrackSource<'a>,
    pub frame_in_clip: u32,
    pub duration_frames: u32,
    pub trim_samples: u32,
    pub repeat_end: Option<u32>,
    pub repeat_frames: Option<(u64, u64)>,
    pub gain: f32,
    pub fade_in_frames: u32,
    pub fade_out_frames: u32,
}

pub struct MixedFrame {
    pub samples: Vec<[f32; 2]>,
    pub clipped_channels: usize,
}

pub struct CompositionClock {
    fps: u32,
}

impl CompositionClock {
    pub fn new(fps: u32) -> Result<Self> {
        ensure!((1..=240).contains(&fps), "Audio frame rate must be 1..=240");
        Ok(Self { fps })
    }

    fn signed_boundary(&self, frame: i64) -> i64 {
        (frame * i64::from(SAMPLE_RATE)).div_euclid(i64::from(self.fps))
    }

    pub fn sample_offset(&self, frame: u32) -> u64 {
        self.signed_boundary(i64::from(frame)) as u64
    }

    pub fn mix_frame(&self, frame: u32, tracks: &[Track<'_>]) -> Result<MixedFrame> {
        ensure!(
            tracks.len() <= MAX_TRACKS,
            "Too many simultaneous audio tracks"
        );
        let frame = i64::from(frame);
        let first_sample = self.signed_boundary(frame);
        let sample_count = (self.signed_boundary(frame + 1) - first_sample) as usize;
        let mut samples = vec![[0.0_f32; 2]; sample_count];
        for track in tracks {
            ensure!(
                track.frame_in_clip < track.duration_frames
                    && track.fade_in_frames <= track.duration_frames
                    && track.fade_out_frames <= track.duration_frames
                    && (0.0..=8.0).contains(&track.gain),
                "Invalid audio track timeline or gain"
            );
            let trim = i64::from(track.trim_samples);
            if let TrackSource::Decoded(decoded) = track.source {
                decoded.validate_trim(track.trim_samples)?;
            } else {
                ensure!(
                    track.repeat_end.is_none() && track.repeat_frames.is_none(),
                    "Streamed audio tracks cannot loop inside the mixer"
                );
            }
            let period = track
                .repeat_end
                .map(|end| {
                    let TrackSource::Decoded(decoded) = track.source else {
                        anyhow::bail!("Audio loop requires a decoded source");
                    };
                    ensure!(
                        end > track.trim_samples && end <= decoded.sample_count(),
                        "Audio loop end must follow the trim start and be within the decoded source"
                    );
                    Ok(i64::from(end - track.trim_samples))
                })
                .transpose()?;
            // Quantize the clip and frame on a single signed composition clock.
            // Rounding clip-local frames independently repeats or skips samples
            // for frame rates that do not divide 48 kHz, including 59 fps.
            let clip_start_frame = frame - i64::from(track.frame_in_clip);
            let clip_start = self.signed_boundary(clip_start_frame);
            // Restart at the boundary of this repetition on the composition clock.
            let mut source_start = clip_start;
            let mut fractional_loop = None;
            if let Some((numerator, denominator)) = track.repeat_frames {
                ensure!(
                    denominator > 0
                        && i128::from(numerator) * i128::from(SAMPLE_RATE)
                            >= i128::from(denominator) * i128::from(self.fps)
                        && period.is_none(),
                    "Invalid frame-based audio loop"
                );
                if numerator.is_multiple_of(denominator) {
                    let frames = numerator / denominator;
                    source_start = self
                        .signed_boundary(frame - (u64::from(track.frame_in_clip) % frames) as i64);
                } else {
                    let ticks_per_sample = i128::from(self.fps) * i128::from(denominator);
                    let origin = i128::from(clip_start_frame)
                        * i128::from(SAMPLE_RATE)
                        * i128::from(denominator);
                    let period = i128::from(numerator) * i128::from(SAMPLE_RATE);
                    // Invert floor-rounded sample boundaries without rounding the period.
                    let cycle = ((i128::from(first_sample) + 1) * ticks_per_sample - 1 - origin)
                        .div_euclid(period);
                    let start = origin + cycle * period;
                    source_start = start.div_euclid(ticks_per_sample) as i64;
                    let next = start + period;
                    fractional_loop = Some((
                        next.div_euclid(ticks_per_sample) as i64,
                        next,
                        period,
                        ticks_per_sample,
                    ));
                }
            }
            let clip_end_frame = clip_start_frame + i64::from(track.duration_frames);
            let clip_end = self.signed_boundary(clip_end_frame);
            let fade_in_end =
                self.signed_boundary(clip_start_frame + i64::from(track.fade_in_frames));
            let fade_out_start =
                self.signed_boundary(clip_end_frame - i64::from(track.fade_out_frames));
            let (source_samples, source_origin) = track.source.samples_and_origin();
            for (offset, dest) in samples.iter_mut().enumerate() {
                let absolute = first_sample + offset as i64;
                if let Some((boundary, next, period, ticks_per_sample)) = &mut fractional_loop
                    && absolute == *boundary
                {
                    source_start = *boundary;
                    *next += *period;
                    *boundary = next.div_euclid(*ticks_per_sample) as i64;
                }
                let elapsed = absolute - source_start;
                let source_index =
                    trim + period.map_or(elapsed, |length| elapsed.rem_euclid(length));
                let Some(src) = u64::try_from(source_index)
                    .ok()
                    .and_then(|i| i.checked_sub(source_origin))
                    .and_then(|i| usize::try_from(i).ok())
                    .and_then(|i| source_samples.get(i))
                else {
                    continue; // Silence beyond the decoded source.
                };
                let fade_in = fraction(absolute - clip_start, fade_in_end - clip_start);
                let fade_out = fraction(clip_end - absolute, clip_end - fade_out_start);
                let level = track.gain * fade_in * fade_out;
                for (out, input) in dest.iter_mut().zip(src) {
                    *out += input * level;
                }
            }
        }
        let mut clipped_channels = 0;
        for x in samples.iter_mut().flatten() {
            clipped_channels += usize::from(x.abs() > 1.0);
            *x = x.clamp(-1.0, 1.0);
        }
        Ok(MixedFrame {
            samples,
            clipped_channels,
        })
    }
}

fn fraction(numerator: i64, denominator: i64) -> f32 {
    if denominator == 0 {
        1.0
    } else {
        (numerator as f32 / denominator as f32).min(1.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base_track(source: &StereoPcm) -> Track<'_> {
        Track {
            source: TrackSource::Decoded(source),
            frame_in_clip: 0,
            duration_frames: 6,
            trim_samples: 0,
            repeat_end: None,
            repeat_frames: None,
            gain: 1.0,
            fade_in_frames: 0,
            fade_out_frames: 0,
        }
    }

    #[test]
    fn frame_based_loop_restarts_on_the_composition_boundary_after_many_cycles() -> Result<()> {
        let clock = CompositionClock::new(59)?;
        let source = StereoPcm::new(vec![[0.5; 2]; 20])?;
        let track = Track {
            source: TrackSource::Decoded(&source),
            frame_in_clip: 7000,
            duration_frames: 8000,
            trim_samples: 2,
            repeat_end: None,
            repeat_frames: Some((7, 1)),
            gain: 1.0,
            fade_in_frames: 0,
            fade_out_frames: 0,
        };
        let samples = clock.mix_frame(7003, &[track])?.samples;
        assert_eq!(samples[..18], [[0.5; 2]; 18]);
        assert!(samples[18..].iter().all(|sample| *sample == [0.0; 2]));
        let previous = Track {
            frame_in_clip: 6999,
            ..track
        };
        assert!(
            clock
                .mix_frame(7002, &[previous])?
                .samples
                .iter()
                .all(|sample| *sample == [0.0; 2])
        );
        Ok(())
    }

    #[test]
    fn fractional_loop_restarts_inside_a_frame_without_accumulating_rounding() -> Result<()> {
        let clock = CompositionClock::new(59)?;
        let source = StereoPcm::new(vec![[0.5; 2]; 20])?;
        let track = Track {
            frame_in_clip: 1501,
            duration_frames: 2000,
            repeat_frames: Some((3, 2)),
            ..base_track(&source)
        };
        // The clip starts at frame 1, and cycle 1001 starts at 1502.5.
        let offset = (3005 * 48_000 / 118 - clock.sample_offset(1502)) as usize;
        let samples = clock.mix_frame(1502, &[track])?.samples;
        assert!(samples[..offset].iter().all(|sample| *sample == [0.0; 2]));
        assert_eq!(samples[offset..offset + 20], [[0.5; 2]; 20]);
        Ok(())
    }

    #[test]
    fn sample_derived_fractional_loop_restarts_multiple_times_per_frame() -> Result<()> {
        let clock = CompositionClock::new(59)?;
        let mut pcm = vec![[0.0; 2]; 9];
        pcm[0] = [0.5; 2];
        let source = StereoPcm::new(pcm)?;
        let track = Track {
            frame_in_clip: 1,
            repeat_frames: Some((17 * 59, 2 * 48_000)),
            ..base_track(&source)
        };
        let frame_start = clock.sample_offset(2) as usize;
        let actual: Vec<_> = clock
            .mix_frame(2, &[track])?
            .samples
            .iter()
            .enumerate()
            .filter_map(|(index, &sample)| (sample == [0.5; 2]).then_some(index))
            .collect();
        let expected: Vec<_> = (0..250)
            .map(|cycle| (2 * 48_000 + 17 * 59 * cycle) / (2 * 59))
            .filter(|&sample| (frame_start..clock.sample_offset(3) as usize).contains(&sample))
            .map(|sample| sample - frame_start)
            .collect();
        assert_eq!(actual, expected);
        Ok(())
    }

    #[test]
    fn clock_matches_a_full_sixty_seconds_at_noninteger_frames_per_sample() {
        for fps in [24, 25, 30, 59, 60, 120] {
            let clock = CompositionClock::new(fps).unwrap();
            assert_eq!(clock.sample_offset(60 * fps), 60 * 48_000);
        }
    }

    #[test]
    fn off_grid_clip_and_middle_slice_match_the_exact_source_ramp() {
        let clock = CompositionClock::new(59).unwrap();
        let ramp: Vec<_> = (1..=8192)
            .map(|x| {
                let value = x as f32 / 16384.0;
                [value, -value]
            })
            .collect();
        let source = StereoPcm::new(ramp.clone()).unwrap();
        let mixed = |from, to| {
            (from..to)
                .flat_map(|frame| {
                    let mut track = base_track(&source);
                    track.frame_in_clip = frame - 1;
                    clock.mix_frame(frame, &[track]).unwrap().samples
                })
                .collect::<Vec<_>>()
        };
        let whole = mixed(1, 7);
        let split = (clock.sample_offset(2) - clock.sample_offset(1)) as usize;
        assert_eq!(whole.as_slice(), &ramp[..whole.len()]);
        assert_eq!(mixed(2, 7).as_slice(), &whole[split..]);
        assert_eq!(split, 814);
    }

    #[test]
    fn loop_wraps_at_the_sample_boundary_even_in_a_cropped_frame() {
        let clock = CompositionClock::new(59).unwrap();
        let ramp: Vec<_> = (0..2500).map(|i| [i as f32 / 4096.0; 2]).collect();
        let source = StereoPcm::new(ramp.clone()).unwrap();
        let mut track = base_track(&source);
        track.trim_samples = 100;
        track.repeat_end = Some(1201);
        track.frame_in_clip = 1;
        let samples = clock.mix_frame(4, &[track]).unwrap().samples;
        let first = (clock.sample_offset(4) - clock.sample_offset(3)) as usize;
        for (offset, sample) in samples.into_iter().enumerate() {
            assert_eq!(sample, ramp[100 + (first + offset) % 1101]);
        }
        track.repeat_end = Some(2501);
        assert!(clock.mix_frame(4, &[track]).is_err());
    }

    #[test]
    fn handles_negative_clip_origin_and_source_eof_with_silence() {
        let clock = CompositionClock::new(59).unwrap();
        let mut input = vec![[0.0; 2]; 815];
        input[814] = [0.5, -0.25];
        let source = StereoPcm::new(input).unwrap();
        let mut track = base_track(&source);
        track.frame_in_clip = 1;
        let mixed = clock.mix_frame(0, &[track]).unwrap();
        assert_eq!(mixed.samples[0], [0.5, -0.25]);
        assert!(mixed.samples[1..].iter().all(|x| x == &[0.0; 2]));
    }

    #[test]
    fn applies_trim_fades_overlap_and_clipping() {
        let clock = CompositionClock::new(30).unwrap();
        let mut input = vec![[0.75, -0.25]; 1601];
        input[0] = [0.0; 2];
        let source = StereoPcm::new(input).unwrap();
        let track = || Track {
            trim_samples: 1,
            duration_frames: 1,
            fade_in_frames: 1,
            fade_out_frames: 1,
            ..base_track(&source)
        };
        let result = clock.mix_frame(0, &[track()]).unwrap();
        assert_eq!(result.samples[0], [0.0, 0.0]);
        assert_eq!(result.samples[800], [0.1875, -0.0625]);
        let track = || Track {
            trim_samples: 1,
            ..base_track(&source)
        };
        let result = clock.mix_frame(0, &[track(), track()]).unwrap();
        assert_eq!(result.samples[0], [1.0, -0.5]);
        assert_eq!(result.clipped_channels, 1600);
    }
}
