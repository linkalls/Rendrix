//! Sample-aligned native mixing; FFmpeg only decodes sources and encodes AAC.
use crate::media::{Rational, capture, executable};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use std::{
    fs::{self, File},
    io::{Seek, SeekFrom, Write},
    path::PathBuf,
    process::Command,
    time::SystemTime,
};

const RATE: u64 = 48_000;
const SOURCE_LIMIT: usize = 64 * 1024 * 1024;
const OUTPUT_LIMIT: u64 = 512 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AudioRequest {
    pub src: String,
    pub frame: u32,
    pub trim: Rational,
    pub gain: f32,
    pub duration: u32,
    pub fade_in: u32,
    pub fade_out: u32,
}
struct Source {
    path: PathBuf,
    identity: (u64, Option<SystemTime>),
    samples: Vec<f32>,
}
fn identity(path: &std::path::Path) -> Result<(u64, Option<SystemTime>)> {
    let metadata = path.metadata()?;
    ensure!(metadata.is_file(), "Audio must be a local file");
    Ok((metadata.len(), metadata.modified().ok()))
}
pub struct Mixer {
    base: url::Url,
    sources: Vec<Source>,
    bytes: usize,
    path: PathBuf,
    file: Option<File>,
    pub clipped_samples: u64,
    pub mixing_ms: f64,
    pub decode_ms: f64,
}
pub fn sample_boundary(frame: u32, fps: u32) -> u64 {
    u64::from(frame) * RATE / u64::from(fps)
}
impl Mixer {
    pub fn new(base: &str, path: PathBuf) -> Result<Self> {
        Ok(Self {
            base: url::Url::parse(base)?,
            sources: Vec::new(),
            bytes: 0,
            path,
            file: None,
            clipped_samples: 0,
            mixing_ms: 0.0,
            decode_ms: 0.0,
        })
    }
    fn source(&mut self, src: &str) -> Result<usize> {
        let url = if std::path::Path::new(src).is_absolute() {
            url::Url::from_file_path(src).map_err(|_| anyhow::anyhow!("Invalid audio path"))?
        } else {
            self.base.join(src)?
        };
        ensure!(
            url.scheme() == "file",
            "AudioClip supports local file inputs only"
        );
        let path = url
            .to_file_path()
            .map_err(|_| anyhow::anyhow!("Invalid audio URL"))?
            .canonicalize()
            .context("Audio file missing")?;
        if let Some(index) = self.sources.iter().position(|source| source.path == path) {
            ensure!(
                identity(&path)? == self.sources[index].identity,
                "Audio source changed during export"
            );
            return Ok(index);
        }
        ensure!(
            self.sources.len() < 16 && self.bytes < SOURCE_LIMIT,
            "Audio source budget exceeded (16 files / 64MiB decoded)"
        );
        let before = identity(&path)?;
        let start = std::time::Instant::now();
        let mut command = Command::new(executable("ffmpeg"));
        command
            .args(["-v", "error", "-xerror", "-nostdin", "-threads", "1", "-i"])
            .arg(&path)
            .args([
                "-map",
                "0:a:0",
                "-vn",
                "-sn",
                "-dn",
                "-ac",
                "2",
                "-ar",
                "48000",
                "-c:a",
                "pcm_f32le",
                "-f",
                "f32le",
                "pipe:1",
            ]);
        let raw = capture(&mut command, SOURCE_LIMIT - self.bytes).with_context(|| {
            format!(
                "Could not decode audio {} (requires an audio stream)",
                path.display()
            )
        })?;
        ensure!(
            !raw.is_empty() && raw.len().is_multiple_of(8),
            "Audio decoder returned invalid stereo samples"
        );
        let samples: Vec<f32> = raw
            .chunks_exact(4)
            .map(|bytes| f32::from_le_bytes(bytes.try_into().unwrap()))
            .collect();
        ensure!(
            samples.iter().all(|sample| sample.is_finite()),
            "Audio contains non-finite samples"
        );
        ensure!(before == identity(&path)?, "Audio changed during decoding");
        self.bytes += raw.len();
        self.sources.push(Source {
            path,
            identity: before,
            samples,
        });
        self.decode_ms += start.elapsed().as_secs_f64() * 1000.0;
        Ok(self.sources.len() - 1)
    }
    pub fn frame(&mut self, frame: u32, fps: u32, requests: &[AudioRequest]) -> Result<()> {
        ensure!(
            requests.len() <= 64,
            "At most 64 simultaneous audio tracks supported"
        );
        if requests.is_empty() && self.file.is_none() {
            return Ok(());
        }
        let start = sample_boundary(frame, fps);
        let end = sample_boundary(frame.checked_add(1).context("Audio frame overflow")?, fps);
        ensure!(
            end * 8 <= OUTPUT_LIMIT,
            "Audio output exceeds 512MiB PCM spool budget"
        );
        let mut mixed = vec![0.0_f32; (end - start) as usize * 2];
        for request in requests {
            request.trim.validate(true)?;
            ensure!(
                request.frame < request.duration
                    && request.duration > 0
                    && request.gain.is_finite()
                    && request.gain >= 0.0
                    && request.gain <= 8.0,
                "Invalid audio timeline/gain"
            );
            let index = self.source(&request.src)?;
            let source = &self.sources[index].samples;
            let trim =
                u64::from(request.trim.numerator) * RATE / u64::from(request.trim.denominator);
            ensure!(
                trim < source.len() as u64 / 2,
                "Audio trim starts beyond source duration"
            );
            let local_start = sample_boundary(request.frame, fps);
            let source_start = trim + local_start;
            let duration = sample_boundary(request.duration, fps);
            let fade_in = sample_boundary(request.fade_in, fps);
            let fade_out = sample_boundary(request.fade_out, fps);
            let mix_start = std::time::Instant::now();
            for sample in 0..end - start {
                let local = local_start + sample;
                let fade = if fade_in == 0 {
                    1.0
                } else {
                    (local as f32 / fade_in as f32).min(1.0)
                } * if fade_out == 0 {
                    1.0
                } else {
                    (duration.saturating_sub(local) as f32 / fade_out as f32).min(1.0)
                };
                for channel in 0..2 {
                    mixed[sample as usize * 2 + channel] += source
                        .get((source_start + sample) as usize * 2 + channel)
                        .copied()
                        .unwrap_or(0.0)
                        * request.gain
                        * fade;
                }
            }
            self.mixing_ms += mix_start.elapsed().as_secs_f64() * 1000.0;
        }
        if self.file.is_none() {
            let mut file = File::create(&self.path)?;
            file.set_len(start * 8)?; // Leading silence, including late first track.
            file.seek(SeekFrom::Start(start * 8))?;
            self.file = Some(file);
        }
        let mut bytes = Vec::with_capacity(mixed.len() * 4);
        for sample in mixed {
            self.clipped_samples += u64::from(sample.abs() > 1.0);
            bytes.extend_from_slice(&sample.clamp(-1.0, 1.0).to_le_bytes());
        }
        self.file
            .as_mut()
            .context("Missing audio spool")?
            .write_all(&bytes)?;
        Ok(())
    }
    pub fn finish(&mut self, frames: u32, fps: u32) -> Result<Option<PathBuf>> {
        if let Some(mut file) = self.file.take() {
            let size = sample_boundary(frames, fps) * 8;
            ensure!(
                size <= OUTPUT_LIMIT,
                "Audio output exceeds PCM spool budget"
            );
            file.set_len(size)?;
            file.flush()?;
            return Ok(Some(self.path.clone()));
        }
        Ok(None)
    }
    pub fn stats(&self) -> serde_json::Value {
        serde_json::json!({"decoded_bytes":self.bytes,"sources":self.sources.len(),"limit_bytes":SOURCE_LIMIT,"clipped_samples":self.clipped_samples,"mixing_ms":self.mixing_ms,"decode_ms":self.decode_ms,"sample_rate":RATE,"channels":2})
    }
}
impl Drop for Mixer {
    fn drop(&mut self) {
        self.file.take();
        let _ = fs::remove_file(&self.path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sample_boundaries_do_not_accumulate_drift() {
        for fps in [24, 25, 30, 59, 60, 120] {
            assert_eq!(sample_boundary(30 * fps, fps), 30 * 48_000);
            let sum: u64 = (0..30 * fps)
                .map(|n| sample_boundary(n + 1, fps) - sample_boundary(n, fps))
                .sum();
            assert_eq!(sum, 30 * 48_000);
        }
    }
    #[test]
    fn mix_overlap_trim_fades_silence_and_peak_guard() {
        let root = std::env::temp_dir().join(format!("rendrix-audio-unit-{}", std::process::id()));
        let source_path = root.with_extension("source");
        let output = root.with_extension("f32");
        fs::write(&source_path, b"identity").unwrap();
        let path = source_path.canonicalize().unwrap();
        let mut mixer = Mixer::new("file:///", output.clone()).unwrap();
        let mut samples = Vec::new();
        for _ in 0..48001 {
            samples.extend([0.75, -0.25]);
        }
        mixer.sources.push(Source {
            identity: identity(&path).unwrap(),
            path: path.clone(),
            samples,
        });
        let request = |frame, fade_in| AudioRequest {
            src: url::Url::from_file_path(&path).unwrap().to_string(),
            frame,
            trim: Rational {
                numerator: 1,
                denominator: 48000,
            },
            gain: 1.0,
            duration: 3,
            fade_in,
            fade_out: 0,
        };
        mixer.frame(0, 30, &[]).unwrap();
        mixer.frame(1, 30, &[request(0, 1)]).unwrap();
        mixer.frame(2, 30, &[request(1, 0), request(1, 0)]).unwrap();
        mixer.frame(3, 30, &[]).unwrap();
        mixer.finish(4, 30).unwrap();
        let bytes = fs::read(&output).unwrap();
        let values: Vec<f32> = bytes
            .chunks_exact(4)
            .map(|bytes| f32::from_le_bytes(bytes.try_into().unwrap()))
            .collect();
        assert_eq!(values.len(), 6400 * 2);
        assert!(values[..3200].iter().all(|sample| *sample == 0.0));
        assert_eq!(values[3200], 0.0);
        assert!((values[6398] - 0.75 * 1599.0 / 1600.0).abs() < 1e-6);
        assert_eq!(values[6400], 1.0);
        assert_eq!(values[6401], -0.5);
        assert_eq!(mixer.clipped_samples, 1600);
        assert!(values[9600..].iter().all(|sample| *sample == 0.0));
        drop(mixer);
        assert!(!output.exists());
        fs::remove_file(source_path).unwrap();
    }
}
