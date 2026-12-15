//! Private decoder for 16/22.05/24/32/44.1/48/96 kHz mono/stereo PCM16 or PCM24 RIFF/WAVE input.
//! The mix clock remains 48 kHz; matching PCM does not invoke a subprocess.
use crate::audio_pcm::{SAMPLE_RATE, StereoPcm};
use crate::tool_probe::{capture, executable};
use anyhow::{Context, Result, ensure};
use std::{
    fs::File,
    io::{self, Read, Seek, SeekFrom},
    path::Path,
    process::Command,
    time::Duration,
};

const MAX_WAV_BYTES: u64 = 64 * 1024 * 1024;
const MAX_PCM_BYTES: u32 = 32 * 1024 * 1024;
const MAX_CHUNKS: usize = 256;
const VOICE_RATE: u32 = 24_000;
const CD_RATE: u32 = 44_100;
const MAX_NORMALIZED_BYTES: usize = 64 * 1024 * 1024;
// KSDATAFORMAT_SUBTYPE_PCM in RIFF byte order, not IEEE_FLOAT.
const PCM_SUBFORMAT: [u8; 16] = [
    1, 0, 0, 0, 0, 0, 0x10, 0, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71,
];

#[derive(Debug)]
struct WavData {
    sample_rate: u32,
    channels: u16,
    sample_bytes: u16,
    offset: u64,
    size: u32,
}

impl WavData {
    fn frame_bytes(&self) -> u32 {
        u32::from(self.channels) * u32::from(self.sample_bytes)
    }

    fn frame_count(&self) -> u32 {
        self.size / self.frame_bytes()
    }

    fn normalized_frame_count(&self) -> Result<usize> {
        let frames = (u64::from(self.frame_count()) * u64::from(SAMPLE_RATE))
            .div_ceil(u64::from(self.sample_rate));
        let frames = usize::try_from(frames)?;
        ensure!(
            frames <= MAX_NORMALIZED_BYTES / 8,
            "WAV exceeds 64 MiB of decoded stereo PCM"
        );
        Ok(frames)
    }
}

pub fn decode_stereo_pcm_wav(path: &Path) -> Result<StereoPcm> {
    ensure!(
        path.metadata()
            .with_context(|| format!("Inspect audio {}", path.display()))?
            .is_file(),
        "Audio input must be a regular file"
    );
    let file = File::open(path).with_context(|| format!("Open audio {}", path.display()))?;
    let metadata = file.metadata()?;
    ensure!(metadata.is_file(), "Audio input must be a regular file");
    let mut input = io::BufReader::new(file);
    let data = inspect_wav(&mut input, metadata.len(), false)
        .with_context(|| format!("Inspect PCM WAV {}", path.display()))?;
    let normalized_frames = data.normalized_frame_count()?;
    if data.sample_rate == SAMPLE_RATE {
        read_pcm(&mut input, &data)
    } else {
        resample_pcm(path, &data, normalized_frames)
    }
    .with_context(|| format!("Decode audio {}", path.display()))
}

/// A 48 kHz standalone soundtrack, read on demand at the composition clocks'
/// absolute sample offsets. Keep only a frame-sized window in memory.
pub fn open_streaming_wav(path: &Path) -> Result<Option<StreamingWav>> {
    ensure!(
        path.metadata()?.is_file(),
        "Audio input must be a regular file"
    );
    let file = File::open(path).with_context(|| format!("Open audio {}", path.display()))?;
    let metadata = file.metadata()?;
    ensure!(metadata.is_file(), "Audio input must be a regular file");
    let mut input = io::BufReader::new(file);
    let data = inspect_wav(&mut input, metadata.len(), true)
        .with_context(|| format!("Inspect PCM WAV {}", path.display()))?;
    Ok((data.sample_rate == SAMPLE_RATE).then_some(StreamingWav {
        input,
        data,
        bytes: Vec::new(),
    }))
}

pub struct StreamingWav {
    input: io::BufReader<File>,
    data: WavData,
    bytes: Vec<u8>,
}

impl StreamingWav {
    pub fn sample_count(&self) -> u32 {
        self.data.frame_count()
    }

    pub fn read_window(&mut self, start_sample: u64, count: u64) -> Result<Option<StereoPcm>> {
        // The compositor never requests more than one second (one 1-fps frame).
        ensure!(
            count <= u64::from(SAMPLE_RATE),
            "WAV streaming window is too long"
        );
        let count = count.min(u64::from(self.data.frame_count()).saturating_sub(start_sample));
        if count == 0 {
            return Ok(None);
        }
        let frame_bytes = self.data.frame_bytes();
        self.input.seek(SeekFrom::Start(
            self.data.offset + start_sample * u64::from(frame_bytes),
        ))?;
        self.bytes
            .resize(usize::try_from(count)? * frame_bytes as usize, 0);
        self.input
            .read_exact(&mut self.bytes)
            .context("Read 48 kHz WAV window")?;
        let samples = self
            .bytes
            .chunks_exact(frame_bytes as usize)
            .map(|frame| decode_sample(frame, self.data.sample_bytes as usize))
            .collect();
        StereoPcm::new(samples).map(Some)
    }
}

fn inspect_wav(input: &mut (impl Read + Seek), length: u64, streaming: bool) -> Result<WavData> {
    let max_length = if streaming {
        // Classic RIFF has a 32-bit size field; RF64 remains unsupported.
        8 + u64::from(u32::MAX)
    } else {
        MAX_WAV_BYTES
    };
    ensure!(
        (12..=max_length).contains(&length),
        "Invalid audio file size"
    );
    let mut header = [0; 12];
    input.read_exact(&mut header)?;
    ensure!(
        &header[..4] == b"RIFF" && &header[8..] == b"WAVE",
        "Expected RIFF/WAVE"
    );
    let declared_end = 8 + u64::from(u32::from_le_bytes(header[4..8].try_into()?));
    ensure!(declared_end == length, "WAV RIFF size does not match file");
    let mut offset = 12;
    let mut format = None;
    let mut data = None;
    let mut chunks = 0;
    while offset < declared_end {
        chunks += 1;
        ensure!(chunks <= MAX_CHUNKS, "Too many WAV chunks");
        ensure!(declared_end - offset >= 8, "Incomplete WAV chunk header");
        let mut chunk = [0; 8];
        input.read_exact(&mut chunk)?;
        let size = u32::from_le_bytes(chunk[4..].try_into()?);
        let payload = offset + 8;
        offset = payload + u64::from(size) + u64::from(size & 1);
        ensure!(offset <= declared_end, "WAV chunk or padding is truncated");
        match &chunk[..4] {
            b"fmt " => {
                ensure!(
                    format.is_none() && size >= 16,
                    "Invalid or duplicate WAV format"
                );
                let mut fmt = [0; 16];
                input.read_exact(&mut fmt)?;
                let u16_at = |i| u16::from_le_bytes([fmt[i], fmt[i + 1]]);
                let u32_at = |i| u32::from_le_bytes([fmt[i], fmt[i + 1], fmt[i + 2], fmt[i + 3]]);
                let rate = u32_at(4);
                let channels = u16_at(2);
                let bits = u16_at(14);
                let sample_bytes = bits / 8;
                let frame_bytes = u32::from(channels) * u32::from(sample_bytes);
                let format_tag = u16_at(0);
                let mut is_pcm = format_tag == 1;
                if format_tag == 0xfffe && size == 40 && matches!(channels, 1 | 2) {
                    let mut extension = [0; 24];
                    input.read_exact(&mut extension)?;
                    let channel_mask = u32::from_le_bytes(extension[4..8].try_into()?);
                    let default_mask = if channels == 1 { 0x4 } else { 0x3 };
                    is_pcm = extension[..2] == [22, 0]
                        && extension[2..4] == bits.to_le_bytes()
                        && (channel_mask == 0 || channel_mask == default_mask)
                        && extension[8..] == PCM_SUBFORMAT;
                }
                ensure!(
                    is_pcm
                        && matches!(channels, 1 | 2)
                        && matches!(
                            rate,
                            16_000 | 22_050 | VOICE_RATE | 32_000 | CD_RATE | SAMPLE_RATE | 96_000
                        )
                        && matches!(bits, 16 | 24)
                        && u32_at(8) == rate * frame_bytes
                        && u32::from(u16_at(12)) == frame_bytes,
                    "Only 16, 22.05, 24, 32, 44.1, 48 or 96 kHz mono/stereo PCM16 or PCM24 WAV is supported"
                );
                format = Some((rate, channels, sample_bytes));
            }
            b"data" => {
                ensure!(data.is_none(), "Duplicate WAV data chunk");
                ensure!(
                    size > 0 && (streaming || size <= MAX_PCM_BYTES),
                    "Invalid WAV sample byte count"
                );
                data = Some((payload, size));
            }
            _ => {} // Skip container metadata, including odd-byte padding.
        }
        input.seek(SeekFrom::Start(offset))?;
    }
    let (sample_rate, channels, sample_bytes) = format.context("WAV format chunk is missing")?;
    let (offset, size) = data.context("WAV data chunk is missing")?;
    let parsed = WavData {
        sample_rate,
        channels,
        sample_bytes,
        offset,
        size,
    };
    ensure!(
        size.is_multiple_of(parsed.frame_bytes()),
        "Incomplete WAV sample frame"
    );
    Ok(parsed)
}

fn read_pcm(input: &mut (impl Read + Seek), data: &WavData) -> Result<StereoPcm> {
    input.seek(SeekFrom::Start(data.offset))?;
    let frame_bytes = data.frame_bytes() as usize;
    let frame_count = data.frame_count() as usize;
    let mut frames = Vec::with_capacity(frame_count);
    let mut pair = [0; 6];
    for _ in 0..frame_count {
        let sample = &mut pair[..frame_bytes];
        input.read_exact(sample)?;
        frames.push(decode_sample(sample, data.sample_bytes as usize));
    }
    StereoPcm::new(frames)
}

fn decode_sample(bytes: &[u8], sample_bytes: usize) -> [f32; 2] {
    let decode = |sample: &[u8]| {
        if sample_bytes == 2 {
            f32::from(i16::from_le_bytes([sample[0], sample[1]])) / 32768.0
        } else {
            // Left-align the signed little-endian 24-bit word to keep its sign.
            i32::from_le_bytes([0, sample[0], sample[1], sample[2]]) as f32 / 2_147_483_648.0
        }
    };
    let left = decode(bytes);
    let right = if bytes.len() == 2 * sample_bytes {
        decode(&bytes[sample_bytes..])
    } else {
        left
    };
    [left, right]
}

fn resample_pcm(path: &Path, data: &WavData, frames: usize) -> Result<StereoPcm> {
    let size = frames * 8;
    // A very short WAV may end before the filter can prime. Extend only
    // those inputs, then trim on the 48 kHz timeline as for longer audio.
    let input_pad = if data.frame_count() < 64 {
        "apad=whole_len=64,"
    } else {
        ""
    };
    // Match the 48 kHz native path: put the same mono sample on both channels.
    let stereo = if data.channels == 1 {
        "pan=stereo|c0=c0|c1=c0,"
    } else {
        ""
    };
    let filter = format!(
        "{input_pad}{stereo}aresample={SAMPLE_RATE},apad=whole_len={frames},atrim=end_sample={frames}"
    );
    let mut command = Command::new(executable("ffmpeg"));
    command
        .args([
            "-hide_banner",
            "-v",
            "error",
            "-xerror",
            "-nostdin",
            "-protocol_whitelist",
            "file",
            "-f",
            "wav",
            "-i",
        ])
        .arg(path)
        .args([
            "-map",
            "0:a:0",
            "-af",
            &filter,
            "-ac",
            "2",
            "-c:a",
            "pcm_f32le",
            "-f",
            "f32le",
            "pipe:1",
        ]);
    let output = capture(&mut command, Duration::from_secs(30), size)
        .context("Could not run the FFmpeg WAV resampler; install FFmpeg or set RENDRIX_FFMPEG")?;
    ensure!(
        output.status.success() && output.stdout.len() == size,
        "Could not resample WAV to exact length: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let (pairs, _) = output.stdout.as_chunks::<8>();
    StereoPcm::new(
        pairs
            .iter()
            .map(|&[a, b, c, d, e, f, g, h]| {
                [
                    f32::from_le_bytes([a, b, c, d]),
                    f32::from_le_bytes([e, f, g, h]),
                ]
            })
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio_pcm::{CompositionClock, Track, TrackSource};

    fn chunk(id: &[u8; 4], bytes: &[u8]) -> Vec<u8> {
        let mut out = id.to_vec();
        out.extend((bytes.len() as u32).to_le_bytes());
        out.extend(bytes);
        if !bytes.len().is_multiple_of(2) {
            out.push(0);
        }
        out
    }

    fn riff(chunks: &[Vec<u8>]) -> Vec<u8> {
        let mut out = b"RIFF".to_vec();
        out.extend((4 + chunks.iter().map(|chunk| chunk.len() as u32).sum::<u32>()).to_le_bytes());
        out.extend(b"WAVE");
        for chunk in chunks {
            out.extend(chunk);
        }
        out
    }

    fn pcm_format_at_depth(channels: u16, rate: u32, bits: u16) -> Vec<u8> {
        let bytes = bits / 8;
        let mut fmt = Vec::new();
        fmt.extend(1_u16.to_le_bytes());
        fmt.extend(channels.to_le_bytes());
        fmt.extend(rate.to_le_bytes());
        fmt.extend((rate * u32::from(channels) * u32::from(bytes)).to_le_bytes());
        fmt.extend((channels * bytes).to_le_bytes());
        fmt.extend(bits.to_le_bytes());
        chunk(b"fmt ", &fmt)
    }

    fn pcm_format_rate(channels: u16, rate: u32) -> Vec<u8> {
        pcm_format_at_depth(channels, rate, 16)
    }

    fn pcm_format(channels: u16) -> Vec<u8> {
        pcm_format_rate(channels, SAMPLE_RATE)
    }

    fn extensible_format(channels: u16, rate: u32, mask: u32, subtype: u8) -> Vec<u8> {
        extensible_at_depth(channels, rate, mask, subtype, 16)
    }

    fn extensible_at_depth(channels: u16, rate: u32, mask: u32, subtype: u8, bits: u16) -> Vec<u8> {
        let classic = pcm_format_at_depth(channels, rate, bits);
        let mut fmt = classic[8..].to_vec();
        fmt[..2].copy_from_slice(&0xfffe_u16.to_le_bytes());
        fmt.extend(22_u16.to_le_bytes());
        fmt.extend(bits.to_le_bytes());
        fmt.extend(mask.to_le_bytes());
        let mut guid = PCM_SUBFORMAT;
        guid[0] = subtype;
        fmt.extend(guid);
        chunk(b"fmt ", &fmt)
    }

    #[test]
    fn wav_narration_rates_and_extensible_pcm_on_the_native_clock() {
        for rate in [16_000, 22_050, 24_000, 32_000, 44_100, 48_000, 96_000] {
            for (channels, mask) in [(1, 4), (2, 3)] {
                let samples = vec![0; usize::try_from(rate / 100).unwrap() * channels as usize * 2];
                for format in [
                    pcm_format_rate(channels, rate),
                    extensible_format(channels, rate, mask, 1),
                ] {
                    let bytes = riff(&[format, chunk(b"data", &samples)]);
                    let parsed =
                        inspect_wav(&mut io::Cursor::new(&bytes), bytes.len() as u64, false)
                            .unwrap();
                    assert_eq!(parsed.sample_rate, rate);
                    assert_eq!(parsed.channels, channels);
                    // A 10 ms cut at 22.05 kHz has an integral source count of 220;
                    // keep the exact ceiling when converting to the 48 kHz grid.
                    let expected = if rate == 22_050 { 479 } else { 480 };
                    assert_eq!(parsed.normalized_frame_count().unwrap(), expected);
                }
            }
        }
    }

    #[test]
    fn pcm24_signed_samples_and_extensible_valid_depth() {
        let data = chunk(b"data", &[1, 0, 0, 255, 255, 255, 0, 0, 128, 255, 255, 127]);
        let extensible = extensible_at_depth(2, SAMPLE_RATE, 3, 1, 24);
        for format in [pcm_format_at_depth(2, SAMPLE_RATE, 24), extensible.clone()] {
            let bytes = riff(&[format, chunk(b"JUNK", b"odd"), data.clone()]);
            let mut input = io::Cursor::new(&bytes);
            let parsed = inspect_wav(&mut input, bytes.len() as u64, false).unwrap();
            assert_eq!(parsed.frame_bytes(), 6);
            assert_eq!(parsed.frame_count(), 2);
            assert_eq!(read_pcm(&mut input, &parsed).unwrap().sample_count(), 2);
        }
        let unit = 1.0 / 8_388_608.0;
        assert_eq!(decode_sample(&[1, 0, 0, 255, 255, 255], 3), [unit, -unit]);
        assert_eq!(
            decode_sample(&[0, 0, 128, 255, 255, 127], 3),
            [-1.0, 1.0 - unit]
        );
        assert_eq!(decode_sample(&[0, 0, 192], 3), [-0.5, -0.5]);
        let mut mismatched = extensible;
        mismatched[26] = 16;
        let malformed = riff(&[mismatched, data]);
        assert!(
            inspect_wav(
                &mut io::Cursor::new(&malformed),
                malformed.len() as u64,
                true
            )
            .is_err()
        );
    }

    #[test]
    fn wav_stereo_samples_survive_container_padding_and_mix() {
        let bytes = riff(&[
            pcm_format(2),
            chunk(b"JUNK", b"odd"),
            chunk(b"data", &[0, 128, 0, 64, 0, 0, 0, 192]),
        ]);
        let mut input = io::Cursor::new(&bytes);
        let data = inspect_wav(&mut input, bytes.len() as u64, false).unwrap();
        assert_eq!(data.sample_rate, SAMPLE_RATE);
        let pcm = read_pcm(&mut input, &data).unwrap();
        let track = Track {
            source: TrackSource::Decoded(&pcm),
            frame_in_clip: 0,
            duration_frames: 1,
            trim_samples: 0,
            repeat_end: None,
            repeat_frames: None,
            gain: 1.0,
            fade_in_frames: 0,
            fade_out_frames: 0,
        };
        let mixed = CompositionClock::new(59)
            .unwrap()
            .mix_frame(0, &[track])
            .unwrap();
        assert_eq!(&mixed.samples[..3], &[[-1.0, 0.5], [0.0, -0.5], [0.0, 0.0]]);
    }

    #[test]
    fn mono_wav_preserves_odd_sample_count_and_checks_normalized_size() {
        let bytes = riff(&[chunk(b"data", &[0, 128, 0, 64, 0, 192]), pcm_format(1)]);
        let mut input = io::Cursor::new(&bytes);
        let parsed = inspect_wav(&mut input, bytes.len() as u64, false).unwrap();
        assert_eq!(parsed.normalized_frame_count().unwrap(), 3);
        let pcm = read_pcm(&mut input, &parsed).unwrap();
        assert_eq!(pcm.sample_count(), 3);
        let mixed = CompositionClock::new(30)
            .unwrap()
            .mix_frame(
                0,
                &[Track {
                    source: TrackSource::Decoded(&pcm),
                    frame_in_clip: 0,
                    duration_frames: 1,
                    trim_samples: 0,
                    repeat_frames: None,
                    repeat_end: None,
                    gain: 1.0,
                    fade_in_frames: 0,
                    fade_out_frames: 0,
                }],
            )
            .unwrap();
        assert_eq!(
            &mixed.samples[..4],
            &[[-1.0, -1.0], [0.5, 0.5], [-0.5, -0.5], [0.0, 0.0]]
        );

        let at_24k = WavData {
            sample_rate: VOICE_RATE,
            ..parsed
        };
        assert_eq!(at_24k.normalized_frame_count().unwrap(), 6);
        let too_large = WavData {
            size: MAX_PCM_BYTES,
            ..at_24k
        };
        assert!(too_large.normalized_frame_count().is_err());
    }

    #[test]
    fn wav_rejects_truncated_duplicate_and_incompatible_inputs() {
        let datum = chunk(b"data", &[0; 4]);
        let valid = riff(&[pcm_format(2), datum.clone()]);
        let bad = [
            valid[..valid.len() - 1].to_vec(),
            riff(&[pcm_format(3), datum.clone()]),
            riff(&[pcm_format(u16::MAX / 2), datum.clone()]),
            riff(&[pcm_format(2), chunk(b"data", &[0; 2])]),
            riff(&[pcm_format(1), chunk(b"data", &[0; 3])]),
            riff(&[pcm_format_rate(2, 88_200), datum.clone()]),
            riff(&[extensible_format(2, 96_000, 3, 3), datum.clone()]),
            riff(&[extensible_format(2, 96_000, 4, 1), datum.clone()]),
            riff(&[pcm_format(2), datum.clone(), datum]),
            riff(&[pcm_format(2), chunk(b"data", &[0; 3])]),
            riff(&[pcm_format(2)]),
        ];
        for fixture in bad {
            for streaming in [false, true] {
                assert!(
                    inspect_wav(
                        &mut io::Cursor::new(&fixture),
                        fixture.len() as u64,
                        streaming
                    )
                    .is_err()
                );
            }
        }
    }
}
