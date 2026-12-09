//! Private decoder for 44.1/48 kHz stereo, 16-bit PCM RIFF/WAVE input.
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
const MAX_PCM16_BYTES: u32 = 32 * 1024 * 1024;
const MAX_CHUNKS: usize = 256;
const SECONDARY_RATE: u32 = 44_100;
const MAX_NORMALIZED_BYTES: usize = 64 * 1024 * 1024;

#[derive(Debug)]
struct WavData {
    sample_rate: u32,
    offset: u64,
    size: u32,
}

pub fn decode_stereo_pcm16_wav(path: &Path) -> Result<StereoPcm> {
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
    let data = inspect_wav(&mut input, metadata.len())
        .with_context(|| format!("Inspect PCM WAV {}", path.display()))?;
    if data.sample_rate == SAMPLE_RATE {
        read_pcm16(&mut input, &data)
    } else {
        resample_pcm16(path, &data)
    }
    .with_context(|| format!("Decode audio {}", path.display()))
}

fn inspect_wav(input: &mut (impl Read + Seek), length: u64) -> Result<WavData> {
    ensure!(
        (12..=MAX_WAV_BYTES).contains(&length),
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
    let mut sample_rate = None;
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
                    sample_rate.is_none() && size >= 16,
                    "Invalid or duplicate WAV format"
                );
                let mut fmt = [0; 16];
                input.read_exact(&mut fmt)?;
                let u16_at = |i| u16::from_le_bytes([fmt[i], fmt[i + 1]]);
                let u32_at = |i| u32::from_le_bytes([fmt[i], fmt[i + 1], fmt[i + 2], fmt[i + 3]]);
                let rate = u32_at(4);
                ensure!(
                    u16_at(0) == 1
                        && u16_at(2) == 2
                        && matches!(rate, SECONDARY_RATE | SAMPLE_RATE)
                        && u32_at(8) == rate * 4
                        && u16_at(12) == 4
                        && u16_at(14) == 16,
                    "Only 44.1 or 48 kHz stereo 16-bit PCM WAV is supported"
                );
                sample_rate = Some(rate);
            }
            b"data" => {
                ensure!(data.is_none(), "Duplicate WAV data chunk");
                ensure!(
                    size > 0 && size <= MAX_PCM16_BYTES && size.is_multiple_of(4),
                    "Invalid WAV stereo sample byte count"
                );
                data = Some((payload, size));
            }
            _ => {} // Skip container metadata, including odd-byte padding.
        }
        input.seek(SeekFrom::Start(offset))?;
    }
    let sample_rate = sample_rate.context("WAV format chunk is missing")?;
    let (offset, size) = data.context("WAV data chunk is missing")?;
    Ok(WavData {
        sample_rate,
        offset,
        size,
    })
}

fn read_pcm16(input: &mut (impl Read + Seek), data: &WavData) -> Result<StereoPcm> {
    input.seek(SeekFrom::Start(data.offset))?;
    let mut frames = Vec::with_capacity(data.size as usize / 4);
    let mut pair = [0; 4];
    for _ in 0..data.size / 4 {
        input.read_exact(&mut pair)?;
        frames.push([
            f32::from(i16::from_le_bytes([pair[0], pair[1]])) / 32768.0,
            f32::from(i16::from_le_bytes([pair[2], pair[3]])) / 32768.0,
        ]);
    }
    StereoPcm::new(frames)
}

fn resample_pcm16(path: &Path, data: &WavData) -> Result<StereoPcm> {
    let source_frames = u64::from(data.size / 4);
    let frames = (source_frames * u64::from(SAMPLE_RATE)).div_ceil(u64::from(data.sample_rate));
    let size = usize::try_from(frames * 8)?;
    ensure!(
        size <= MAX_NORMALIZED_BYTES,
        "Resampled WAV exceeds 64 MiB of decoded PCM"
    );
    // A very short WAV may end before the filter can prime. Extend only
    // those inputs, then trim on the 48 kHz timeline as for longer audio.
    let input_pad = if source_frames < 64 {
        "apad=whole_len=64,"
    } else {
        ""
    };
    let filter = format!(
        "{input_pad}aresample={SAMPLE_RATE},apad=whole_len={frames},atrim=end_sample={frames}"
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
    use crate::audio_pcm::{CompositionClock, Track};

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

    fn pcm_format_rate(channels: u16, rate: u32) -> Vec<u8> {
        let mut fmt = Vec::new();
        fmt.extend(1_u16.to_le_bytes());
        fmt.extend(channels.to_le_bytes());
        fmt.extend(rate.to_le_bytes());
        fmt.extend((rate * u32::from(channels) * 2).to_le_bytes());
        fmt.extend((channels * 2).to_le_bytes());
        fmt.extend(16_u16.to_le_bytes());
        chunk(b"fmt ", &fmt)
    }

    fn pcm_format(channels: u16) -> Vec<u8> {
        pcm_format_rate(channels, SAMPLE_RATE)
    }

    #[test]
    fn wav_stereo_samples_survive_container_padding_and_mix() {
        let bytes = riff(&[
            pcm_format(2),
            chunk(b"JUNK", b"odd"),
            chunk(b"data", &[0, 128, 0, 64, 0, 0, 0, 192]),
        ]);
        let mut input = io::Cursor::new(&bytes);
        let data = inspect_wav(&mut input, bytes.len() as u64).unwrap();
        assert_eq!(data.sample_rate, SAMPLE_RATE);
        let pcm = read_pcm16(&mut input, &data).unwrap();
        let track = Track {
            source: &pcm,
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
    fn wav_rejects_truncated_duplicate_and_incompatible_inputs() {
        let datum = chunk(b"data", &[0; 4]);
        let valid = riff(&[pcm_format(2), datum.clone()]);
        let bad = [
            valid[..valid.len() - 1].to_vec(),
            riff(&[pcm_format(1), datum.clone()]),
            riff(&[pcm_format_rate(2, 96_000), datum.clone()]),
            riff(&[pcm_format(2), datum.clone(), datum]),
            riff(&[pcm_format(2), chunk(b"data", &[0; 3])]),
            riff(&[pcm_format(2)]),
        ];
        for fixture in bad {
            assert!(inspect_wav(&mut io::Cursor::new(&fixture), fixture.len() as u64).is_err());
        }
    }
}
