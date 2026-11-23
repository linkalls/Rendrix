use anyhow::{Context, Result, ensure};
use rendrix_engine::audio_pcm::{CompositionClock, SAMPLE_RATE, StereoPcm, Track};
use std::{
    ffi::OsStr,
    io::{BufWriter, Write},
    path::Path,
    process::{Command, Stdio},
};

/// Write an exact-length soundtrack alongside pre-encoded video, using a
/// separate staged file. The caller validates and publishes that file.
pub(crate) fn mux(
    ffmpeg: &OsStr,
    video: &Path,
    output: &Path,
    source: &StereoPcm,
    fps: u32,
    frames: u32,
) -> Result<()> {
    let clock = CompositionClock::new(fps)?;
    let mut child = Command::new(ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i"])
        .arg(video)
        .args([
            "-f",
            "f32le",
            "-ar",
            "48000",
            "-ac",
            "2",
            "-i",
            "pipe:0",
            "-map",
            "0:v:0",
            "-map",
            "1:a:0",
            "-c:v",
            "copy",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
        ])
        .arg(output)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::inherit())
        .spawn()
        .context("Could not start FFmpeg audio mux")?;
    let write = (|| -> Result<()> {
        let mut pipe = BufWriter::new(
            child
                .stdin
                .take()
                .context("FFmpeg audio stdin unavailable")?,
        );
        let mut bytes = Vec::new();
        for frame in 0..frames {
            let track = Track {
                source,
                frame_in_clip: frame,
                duration_frames: frames,
                trim_samples: 0,
                gain: 1.0,
                fade_in_frames: 0,
                fade_out_frames: 0,
            };
            let block = clock.mix_frame(frame, &[track])?;
            bytes.clear();
            for [left, right] in block.samples {
                bytes.extend_from_slice(&left.to_le_bytes());
                bytes.extend_from_slice(&right.to_le_bytes());
            }
            pipe.write_all(&bytes)?;
        }
        pipe.flush()?;
        Ok(())
    })();
    if write.is_err() {
        let _ = child.kill();
    }
    let status = child.wait();
    write.context("Could not feed soundtrack samples to FFmpeg")?;
    ensure!(status?.success(), "FFmpeg audio mux failed");
    Ok(())
}

pub(crate) fn verify(stream: &serde_json::Value, expected_seconds: f64) -> Result<()> {
    ensure!(
        stream["codec_type"] == "audio"
            && stream["codec_name"] == "aac"
            && stream["sample_rate"]
                .as_str()
                .and_then(|s| s.parse::<u32>().ok())
                == Some(SAMPLE_RATE)
            && stream["channels"] == 2,
        "Expected stereo 48 kHz AAC: {stream}"
    );
    let duration = stream["duration"]
        .as_str()
        .context("Missing audio duration")?
        .parse::<f64>()?;
    let start = stream["start_time"]
        .as_str()
        .context("Missing audio start time")?
        .parse::<f64>()?;
    ensure!(
        duration.is_finite()
            && (duration - expected_seconds).abs() <= 1024.0 / f64::from(SAMPLE_RATE)
            && start.is_finite()
            && start.abs() < 0.001,
        "Incorrect soundtrack timing: start {start}, duration {duration}, expected {expected_seconds}"
    );
    Ok(())
}
