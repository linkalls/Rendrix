//! Export-owned local video decoding. Independent of the layout/raster backend.
use crate::tool_probe::{capture, executable};
use anyhow::{Context, Result, ensure};
use blitz_dom::node::RasterImageData;
use blitz_traits::net::Bytes;
use image::ImageEncoder;
use serde::Deserialize;
use std::{
    borrow::Cow,
    collections::VecDeque,
    io::Read,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{
        Arc,
        mpsc::{self, Receiver},
    },
    thread::JoinHandle,
    time::{Duration, Instant, SystemTime},
};

const CACHE_LIMIT: usize = 64 * 1024 * 1024;
const FRAME_LIMIT: usize = 64 * 1024 * 1024;
const INDEX_LIMIT: usize = 1_000_000;
const TIMEOUT: Duration = Duration::from_secs(30);

/// Metadata commands cannot fill arbitrary memory or wait indefinitely.
fn probe(path: &std::path::Path) -> Result<serde_json::Value> {
    let mut command = Command::new(executable("ffprobe"));
    command
        .args(["-v", "error", "-protocol_whitelist", "file,pipe", "-select_streams", "V:0", "-show_frames", "-show_streams", "-show_entries",
            "stream=index,codec_name,width,height,sample_aspect_ratio,time_base,duration_ts:stream_tags=rotate,alpha_mode:stream_side_data=rotation,displaymatrix:frame=best_effort_timestamp,duration,pkt_duration,width,height,sample_aspect_ratio:frame_tags=:frame_side_data=", "-of", "json=compact=1"])
        .arg(path);
    let result = capture(&mut command, TIMEOUT, CACHE_LIMIT)
        .with_context(|| format!("Video probe failed: {}", path.display()))?;
    ensure!(
        result.status.success(),
        "Video probe failed: {}",
        String::from_utf8_lossy(&result.stderr)
    );
    serde_json::from_slice(&result.stdout).context("Invalid video metadata")
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rational {
    pub numerator: u32,
    pub denominator: u32,
}
impl Rational {
    pub fn validate(self, allow_zero: bool) -> Result<()> {
        ensure!(
            self.denominator > 0
                && self.denominator <= 1_000_000
                && self.numerator <= 1_000_000
                && (allow_zero || self.numerator > 0),
            "Media rational must use integers 0..1000000 and a positive denominator"
        );
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VideoRequest {
    pub src: String,
    pub frame: u32,
    #[serde(default)]
    pub frame_fraction: Option<Rational>,
    pub fps: u32,
    pub speed: Rational,
    pub trim: Rational,
    pub end: Option<Rational>,
    #[serde(default)]
    pub repeat_trim: bool,
    #[serde(default)]
    opaque_source: bool,
}

/// Compare exact normalized PTS ticks to a requested rational time in seconds.
pub fn frame_index(
    pts: &[i64],
    time_base: (i64, i64),
    request: &VideoRequest,
    end: i64,
) -> Result<usize> {
    request.speed.validate(false)?;
    request.trim.validate(true)?;
    ensure!(
        end > 0
            && end <= 1_000_000_000_000
            && time_base.0 > 0
            && time_base.0 <= 1_000_000
            && time_base.1 > 0
            && time_base.1 <= 1_000_000_000,
        "Video timestamp range exceeds exact arithmetic budget"
    );
    ensure!(
        request.fps > 0 && request.fps <= 240,
        "Invalid media output FPS"
    );
    let (fraction, frame_scale) = if let Some(frac) = request.frame_fraction {
        frac.validate(true)?;
        ensure!(
            frac.numerator < frac.denominator,
            "Expected a fraction of one video frame"
        );
        (i128::from(frac.numerator), i128::from(frac.denominator))
    } else {
        (0, 1)
    };
    let mut denominator = i128::from(request.trim.denominator)
        * i128::from(request.fps)
        * i128::from(request.speed.denominator)
        * frame_scale;
    let trim_start = i128::from(request.trim.numerator)
        * i128::from(request.fps)
        * i128::from(request.speed.denominator)
        * frame_scale;
    let elapsed = (i128::from(request.frame) * frame_scale + fraction)
        * i128::from(request.speed.numerator)
        * i128::from(request.trim.denominator);
    let mut numerator = trim_start + elapsed;
    if request.repeat_trim {
        let (upper, scale) = if let Some(trim_end) = request.end {
            trim_end.validate(false)?;
            (
                i128::from(trim_end.numerator) * denominator,
                i128::from(trim_end.denominator),
            )
        } else {
            // The same decoded endpoint is available to the PCM mixer.
            (
                (i128::from(end) * i128::from(time_base.0))
                    .checked_mul(denominator)
                    .context("Retimed video loop exceeds the timestamp range")?,
                i128::from(time_base.1),
            )
        };
        let lower = trim_start * scale;
        denominator *= scale;
        ensure!(upper > lower, "Video loop trim end must exceed trim start");
        if let Some(trim_end) = request.end {
            ensure!(
                i128::from(trim_end.numerator) * i128::from(time_base.1)
                    <= i128::from(end) * i128::from(time_base.0) * i128::from(trim_end.denominator),
                "Video loop trim end exceeds source duration"
            );
        }
        numerator = lower + (elapsed * scale) % (upper - lower);
    } else if let Some(trim_end) = request.end {
        trim_end.validate(false)?;
        ensure!(
            numerator * i128::from(trim_end.denominator)
                < i128::from(trim_end.numerator) * denominator,
            "Video request exceeds trim end"
        );
    }
    let target = numerator
        .checked_mul(i128::from(time_base.1))
        .context("Retimed video exceeds the timestamp range")?
        / (i128::from(time_base.0) * denominator);
    ensure!(
        !pts.is_empty() && target >= 0 && target < i128::from(end),
        "Video timestamp outside source duration"
    );
    // PTS ticks are integers; flooring an exact nonnegative target gives
    // the same comparison as cross-multiplying each candidate timestamp.
    Ok(pts
        .partition_point(|&pts| i128::from(pts) <= target)
        .saturating_sub(1))
}

#[derive(Clone, Copy)]
enum Orientation {
    Identity,
    CounterClockwise,
    HalfTurn,
    Clockwise,
    HorizontalFlip,
    VerticalFlip,
    CounterClockwiseFlip,
    ClockwiseFlip,
}

impl Orientation {
    fn from_stream(stream: &serde_json::Value) -> Result<Self> {
        ensure!(
            stream["tags"]["rotate"]
                .as_str()
                .is_none_or(|angle| angle == "0"),
            "Unsupported video rotation tag; normalize the clip first"
        );
        let mut orientation = None;
        if let Some(items) = stream["side_data_list"].as_array() {
            for item in items {
                let Some(matrix) = item["displaymatrix"].as_str() else {
                    ensure!(
                        item["rotation"].is_null(),
                        "Video rotation is missing its display matrix"
                    );
                    continue;
                };
                ensure!(orientation.is_none(), "Conflicting video display matrices");
                let values: Vec<i32> = matrix
                    .lines()
                    .filter(|line| !line.trim().is_empty())
                    .flat_map(|line| {
                        line.split_once(':')
                            .map_or("", |(_, values)| values)
                            .split_whitespace()
                    })
                    .map(str::parse)
                    .collect::<Result<_, _>>()
                    .context("Invalid video display matrix")?;
                orientation = Some(match values.as_slice() {
                    [65536, 0, 0, 0, 65536, 0, 0, 0, 1073741824] => Self::Identity,
                    [0, -65536, 0, 65536, 0, 0, 0, 0, 1073741824] => Self::CounterClockwise,
                    [-65536, 0, 0, 0, -65536, 0, 0, 0, 1073741824] => Self::HalfTurn,
                    [0, 65536, 0, -65536, 0, 0, 0, 0, 1073741824] => Self::Clockwise,
                    [-65536, 0, 0, 0, 65536, 0, 0, 0, 1073741824] => Self::HorizontalFlip,
                    [65536, 0, 0, 0, -65536, 0, 0, 0, 1073741824] => Self::VerticalFlip,
                    [0, 65536, 0, 65536, 0, 0, 0, 0, 1073741824] => Self::CounterClockwiseFlip,
                    [0, -65536, 0, -65536, 0, 0, 0, 0, 1073741824] => Self::ClockwiseFlip,
                    _ => {
                        anyhow::bail!("Unsupported video display matrix; normalize the clip first")
                    }
                });
            }
        }
        Ok(orientation.unwrap_or(Self::Identity))
    }

    fn dimensions(self, width: u32, height: u32) -> (u32, u32) {
        match self {
            Self::CounterClockwise
            | Self::Clockwise
            | Self::CounterClockwiseFlip
            | Self::ClockwiseFlip => (height, width),
            _ => (width, height),
        }
    }

    fn filter(self) -> Option<&'static str> {
        match self {
            Self::Identity => None,
            Self::CounterClockwise => Some("transpose=cclock"),
            Self::HalfTurn => Some("hflip,vflip"),
            Self::Clockwise => Some("transpose=clock"),
            Self::HorizontalFlip => Some("hflip"),
            Self::VerticalFlip => Some("vflip"),
            Self::CounterClockwiseFlip => Some("transpose=cclock_flip"),
            Self::ClockwiseFlip => Some("transpose=clock_flip"),
        }
    }
}

fn sample_aspect_ratio(sar: Option<&str>) -> Result<Option<(u64, u64)>> {
    let Some(sar) = sar else { return Ok(None) };
    if matches!(sar, "0:1" | "N/A") {
        return Ok(None);
    }
    let (num, den) = sar
        .split_once(':')
        .context("Invalid video pixel aspect ratio")?;
    let numerator: u64 = num.parse().context("Invalid video pixel aspect ratio")?;
    let denominator: u64 = den.parse().context("Invalid video pixel aspect ratio")?;
    ensure!(
        (1..=1_000_000).contains(&numerator) && (1..=1_000_000).contains(&denominator),
        "Unsupported video pixel aspect ratio"
    );
    Ok(Some((numerator, denominator)))
}

/// Convert the declared stream sampling grid into square-pixel display space.
/// Keep the vertical count and round to the nearest width (ties upward).
fn video_display_width(width: u32, sar: Option<&str>) -> Result<u32> {
    let Some((numerator, denominator)) = sample_aspect_ratio(sar)? else {
        return Ok(width);
    };
    let scaled = (u64::from(width) * numerator + denominator / 2) / denominator;
    ensure!(
        (1..=8192).contains(&scaled),
        "Video pixel aspect ratio exceeds the native video dimension budget"
    );
    Ok(scaled as u32)
}

// FFmpeg's built-in VP8/VP9 decoders can expose only the color stream of
// WebM with Matroska alpha side data. Select the libvpx decoder for precisely
// those tagged inputs; ordinary opaque video keeps its existing decoder.
fn alpha_webm_decoder(stream: &serde_json::Value) -> Option<&'static str> {
    let tagged = stream["tags"].as_object()?.iter().any(|(key, value)| {
        key.eq_ignore_ascii_case("alpha_mode")
            && (value.as_str() == Some("1") || value.as_u64() == Some(1))
    });
    if !tagged {
        return None;
    }
    match stream["codec_name"].as_str()? {
        "vp8" => Some("libvpx"),
        "vp9" => Some("libvpx-vp9"),
        _ => None,
    }
}

struct Decoder {
    child: Child,
    receiver: Option<Receiver<Result<Vec<u8>, String>>>,
    reader: Option<JoinHandle<()>>,
    next: usize,
}
impl Decoder {
    fn new(
        path: &std::path::Path,
        frame_bytes: usize,
        stream_index: u32,
        video_filter: Option<&str>,
        alpha_decoder: Option<&'static str>,
        first_frame: usize,
    ) -> Result<Self> {
        let mut command = Command::new(executable("ffmpeg"));
        command.args([
            "-v",
            "error",
            "-xerror",
            "-nostdin",
            "-noautorotate",
            "-protocol_whitelist",
            "file,pipe",
            "-threads",
            "1",
        ]);
        if let Some(decoder) = alpha_decoder {
            command.arg(format!("-c:{stream_index}")).arg(decoder);
        }
        command.arg("-i").arg(path);
        // Decode from the beginning as before, including the dependency
        // frames of any GOP. Drop the prefix by decoded frame ordinal before
        // scale, rotation, RGBA conversion, or the rawvideo pipe.
        let filter = match (first_frame, video_filter) {
            (0, original) => original.map(Cow::Borrowed),
            (first, None) => Some(Cow::Owned(format!("trim=start_frame={first}"))),
            (first, Some(original)) => {
                Some(Cow::Owned(format!("trim=start_frame={first},{original}")))
            }
        };
        if let Some(filter) = filter {
            command.args(["-filter_threads", "1", "-vf", filter.as_ref()]);
        }
        let mut child = command
            .args([
                "-map",
                &format!("0:{stream_index}"),
                "-an",
                "-sn",
                "-dn",
                "-fps_mode",
                "passthrough",
                "-f",
                "rawvideo",
                "-pix_fmt",
                "rgba",
                "-threads",
                "1",
                "pipe:1",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .context("Could not start video decoder")?;
        let mut stdout = child.stdout.take().context("Missing decoder pipe")?;
        let (sender, receiver) = mpsc::sync_channel(1);
        let reader = std::thread::spawn(move || {
            loop {
                let mut pixels = vec![0; frame_bytes];
                let result = stdout
                    .read_exact(&mut pixels)
                    .map(|_| pixels)
                    .map_err(|err| format!("Video decoder ended early or failed: {err}"));
                let failed = result.is_err();
                if sender.send(result).is_err() || failed {
                    break;
                }
            }
        });
        Ok(Self {
            child,
            receiver: Some(receiver),
            reader: Some(reader),
            next: first_frame,
        })
    }
    fn read(&mut self, index: usize) -> Result<Vec<u8>> {
        let started = Instant::now();
        loop {
            let pixels = self
                .receiver
                .as_ref()
                .context("Decoder closed")?
                .recv_timeout(TIMEOUT.saturating_sub(started.elapsed()))
                .context("Video decode deadline exceeded or reader disconnected")?
                .map_err(anyhow::Error::msg)?;
            let current = self.next;
            self.next += 1;
            if current == index {
                return Ok(pixels);
            }
        }
    }
}
impl Drop for Decoder {
    fn drop(&mut self) {
        let _ = self.child.kill();
        // Unblock a reader waiting on its bounded channel before joining it.
        self.receiver.take();
        let _ = self.child.wait();
        if let Some(reader) = self.reader.take() {
            let _ = reader.join();
        }
    }
}

struct Source {
    path: PathBuf,
    identity: (u64, Option<SystemTime>),
    stream_index: u32,
    width: u32,
    height: u32,
    video_filter: Option<String>,
    alpha_decoder: Option<&'static str>,
    pts: Vec<i64>,
    origin: i64,
    time_base: (i64, i64),
    end: i64,
    decoder: Option<Decoder>,
}
fn integer(value: &serde_json::Value) -> Result<i64> {
    value
        .as_i64()
        .or_else(|| value.as_str()?.parse().ok())
        .context("Video is missing integer timestamp metadata")
}
fn identity(path: &std::path::Path) -> Result<(u64, Option<SystemTime>)> {
    let meta = path
        .metadata()
        .with_context(|| format!("Cannot read video {}", path.display()))?;
    ensure!(meta.is_file(), "Video source must be a regular file");
    Ok((meta.len(), meta.modified().ok()))
}
impl Source {
    fn new(path: PathBuf) -> Result<Self> {
        let identity = identity(&path)?;
        let meta = probe(&path)?;
        // Album art and thumbnail streams are not moving pictures. Bind the
        // decoder to the exact absolute index that produced this PTS table.
        let stream = meta["streams"]
            .as_array()
            .and_then(|streams| streams.first())
            .context("No ordinary video track; attached cover art is not video")?;
        let stream_index = u32::try_from(
            stream["index"]
                .as_u64()
                .context("Video stream index missing")?,
        )?;
        let width = u32::try_from(stream["width"].as_u64().context("Video width missing")?)?;
        let height = u32::try_from(stream["height"].as_u64().context("Video height missing")?)?;
        ensure!(
            width > 0
                && height > 0
                && width <= 8192
                && height <= 8192
                && width as usize * height as usize * 4 <= FRAME_LIMIT,
            "Video dimensions exceed conservative decoder budget"
        );
        let orientation = Orientation::from_stream(stream)?;
        let display_width = video_display_width(width, stream["sample_aspect_ratio"].as_str())?;
        ensure!(
            display_width as usize * height as usize * 4 <= FRAME_LIMIT,
            "Video pixel aspect ratio exceeds the native video dimension budget"
        );
        // Resize the unrotated sampling grid first. Rotating first would
        // stretch the wrong axis on portrait files with non-square pixels.
        let mut filters = Vec::with_capacity(2);
        if display_width != width {
            filters.push(format!("scale={display_width}:ih:flags=bicubic,setsar=1"));
        }
        if let Some(filter) = orientation.filter() {
            filters.push(filter.to_owned());
        }
        let video_filter = (!filters.is_empty()).then(|| filters.join(","));
        let (coded_width, coded_height) = (width, height);
        let (width, height) = orientation.dimensions(display_width, height);
        let tb = stream["time_base"]
            .as_str()
            .context("Video time base missing")?
            .split_once('/')
            .context("Invalid time base")?;
        let time_base = (tb.0.parse::<i64>()?, tb.1.parse::<i64>()?);
        ensure!(
            time_base.0 > 0
                && time_base.1 > 0
                && time_base.0 <= i32::MAX.into()
                && time_base.1 <= i32::MAX.into(),
            "Invalid time base"
        );
        let frames = meta["frames"]
            .as_array()
            .context("No decoded video frames")?;
        ensure!(
            !frames.is_empty() && frames.len() <= INDEX_LIMIT,
            "Video frame index exceeds budget or is empty"
        );
        let origin = integer(&frames[0]["best_effort_timestamp"])?;
        let mut coded_sar: Option<(u64, u64)> = None;
        let pts: Vec<i64> = frames
            .iter()
            .enumerate()
            .map(|(index, frame)| {
                ensure!(
                    frame["width"].as_u64() == Some(u64::from(coded_width))
                        && frame["height"].as_u64() == Some(u64::from(coded_height)),
                    "Video frame {index} has a different or unknown coded size; normalize the clip to one resolution before rendering"
                );
                // The container can override the coded aspect ratio on a
                // constant-size clip. Do not confuse that with a change
                // between decoded frames within the same track.
                if let Some((num, den)) =
                    sample_aspect_ratio(frame["sample_aspect_ratio"].as_str())?
                {
                    let (first_num, first_den) = *coded_sar.get_or_insert((num, den));
                    ensure!(
                        num * first_den == first_num * den,
                        "Video frame {index} changes pixel aspect ratio; normalize the clip to one pixel aspect ratio before rendering"
                    );
                }
                integer(&frame["best_effort_timestamp"])?
                    .checked_sub(origin)
                    .context("Video PTS overflow")
            })
            .collect::<Result<_>>()?;
        ensure!(
            pts.windows(2).all(|pair| pair[1] > pair[0]),
            "Video PTS must be strictly increasing"
        );
        let last = &frames[frames.len() - 1];
        let duration = integer(&last["duration"])
            .or_else(|_| integer(&last["pkt_duration"]))
            .unwrap_or(0);
        let end = if duration > 0 {
            pts[pts.len() - 1]
                .checked_add(duration)
                .context("Duration overflow")?
        } else {
            integer(&stream["duration_ts"])?
        };
        ensure!(
            end > pts[pts.len() - 1],
            "Cannot determine exact video endpoint"
        );
        ensure!(
            identity == self::identity(&path)?,
            "Video changed during indexing"
        );
        Ok(Self {
            path,
            identity,
            stream_index,
            width,
            height,
            video_filter,
            alpha_decoder: alpha_webm_decoder(stream),
            pts,
            origin,
            time_base,
            end,
            decoder: None,
        })
    }
}

#[derive(Default)]
struct DecodeTimings {
    source_index: Duration,
    decoder_start: Duration,
    frame_read: Duration,
    png_encode: Duration,
}

#[derive(Clone)]
pub enum VideoFrame {
    Png(Bytes),
    Rgba(RasterImageData),
}
impl VideoFrame {
    fn len(&self) -> usize {
        match self {
            Self::Png(bytes) => bytes.len(),
            Self::Rgba(raster) => raster.width as usize * raster.height as usize * 4,
        }
    }
}

/// The exclusive end of the decoded video timeline, relative to its first PTS.
#[doc(hidden)]
#[derive(Clone, Copy)]
pub struct VideoSourceEnd {
    numerator: i128,
    denominator: i128,
}

impl VideoSourceEnd {
    pub fn samples(self) -> Result<u32> {
        u32::try_from(self.numerator * i128::from(crate::audio_pcm::SAMPLE_RATE) / self.denominator)
            .context("Video loop end exceeds the PCM sample range")
    }

    /// Convert the source span to an exact output-frame period, not a rounded
    /// sample count. The PCM clock floors each restart on the output timeline.
    pub fn repeat_frames(self, trim: u32, fps: u32, speed: (u64, u64)) -> Result<(u64, u64)> {
        ensure!(
            fps > 0 && speed.0 > 0 && speed.1 > 0,
            "Invalid video loop rate"
        );
        let span = self.numerator * i128::from(fps) - i128::from(trim) * self.denominator;
        ensure!(span > 0, "Video loop trim end must exceed trim start");
        let numerator = span * i128::from(speed.1);
        let denominator = self.denominator * i128::from(speed.0);
        let (mut a, mut b) = (numerator, denominator);
        while b != 0 {
            (a, b) = (b, a % b);
        }
        Ok((
            u64::try_from(numerator / a).context("Video loop period exceeds the PCM clock")?,
            u64::try_from(denominator / a).context("Video loop period exceeds the PCM clock")?,
        ))
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct FrameKey {
    source: usize,
    index: usize,
    opaque: bool,
}

#[derive(Default)]
pub struct Media {
    sources: Vec<Source>,
    cache: VecDeque<(FrameKey, VideoFrame)>,
    raw_rgba: bool,
    bytes: usize,
    pub hits: u64,
    pub decoded: u64,
    pub starts: u64,
    trim_decoder_output: bool,
    preroll_rgba_frames_avoided: u64,
    timings: DecodeTimings,
}
impl Media {
    pub fn new() -> Self {
        Self {
            // Explicit overrides keep both modes reproducible in benchmarks.
            raw_rgba: std::env::var_os("RENDRIX_EXPERIMENT_RAW_VIDEO").is_some_and(|v| v == "1"),
            trim_decoder_output: std::env::var_os("RENDRIX_VIDEO_PREROLL").is_none_or(|v| v != "0"),
            ..Self::default()
        }
    }

    pub fn prefer_direct_frames(&mut self) {
        debug_assert!(self.cache.is_empty());
        if std::env::var_os("RENDRIX_EXPERIMENT_RAW_VIDEO").is_none() {
            self.raw_rgba = true;
        }
    }

    pub fn stats(&self) -> serde_json::Value {
        let ms = |elapsed: Duration| elapsed.as_secs_f64() * 1000.0;
        serde_json::json!({
            "sources": self.sources.len(),
            "frame_transport": if self.raw_rgba { "rgba" } else { "png" },
            "cached_png_bytes": if self.raw_rgba { 0 } else { self.bytes },
            "cached_rgba_bytes": if self.raw_rgba { self.bytes } else { 0 },
            "limit_bytes": CACHE_LIMIT,
            "cache_hits": self.hits,
            "decoded_frames": self.decoded,
            "decoder_starts": self.starts,
            "preroll_rgba_frames_avoided": self.preroll_rgba_frames_avoided,
            "timings_ms": {
                "source_index": ms(self.timings.source_index),
                "decoder_start": ms(self.timings.decoder_start),
                "frame_read": ms(self.timings.frame_read),
                "png_encode": ms(self.timings.png_encode),
            }
        })
    }
    fn source_id(&mut self, path: &std::path::Path) -> Result<usize> {
        if let Some(index) = self.sources.iter().position(|source| source.path == path) {
            ensure!(
                self.sources[index].identity == identity(path)?,
                "Video source changed during export; restart the job"
            );
            return Ok(index);
        }
        ensure!(
            self.sources.len() < 4,
            "Video export exceeds four-source conservative limit"
        );
        // Audio timing can request this index before the first frame is rendered.
        let started = Instant::now();
        self.sources.push(Source::new(path.to_path_buf())?);
        self.timings.source_index += started.elapsed();
        Ok(self.sources.len() - 1)
    }

    pub fn audio_clock(
        &mut self,
        path: &std::path::Path,
        natural_end: bool,
    ) -> Result<(i64, Option<VideoSourceEnd>)> {
        let index = self.source_id(path)?;
        let source = &self.sources[index];
        let ticks = i128::from(source.origin)
            * i128::from(source.time_base.0)
            * i128::from(crate::audio_pcm::SAMPLE_RATE);
        let denominator = i128::from(source.time_base.1);
        let rounded = (ticks.abs() + denominator / 2) / denominator * ticks.signum();
        let origin =
            i64::try_from(rounded).context("Video audio origin exceeds the sample clock")?;
        let end = natural_end.then(|| VideoSourceEnd {
            numerator: i128::from(source.end) * i128::from(source.time_base.0),
            denominator,
        });
        Ok((origin, end))
    }

    pub fn image(&mut self, url: &url::Url, base: &str) -> Result<VideoFrame> {
        let request: VideoRequest = serde_json::from_str(
            &url.query_pairs()
                .find(|(key, _)| key == "request")
                .context("Missing video request")?
                .1,
        )?;
        let source_url = if std::path::Path::new(&request.src).is_absolute() {
            url::Url::from_file_path(&request.src)
                .map_err(|_| anyhow::anyhow!("Invalid video path"))?
        } else {
            url::Url::parse(base)?.join(&request.src)?
        };
        ensure!(
            source_url.scheme() == "file",
            "VideoClip supports local file inputs only"
        );
        let path = source_url
            .to_file_path()
            .map_err(|_| anyhow::anyhow!("Invalid video file URL"))?
            .canonicalize()
            .context("Video file is missing")?;
        let source_id = self.source_id(&path)?;
        let source = &self.sources[source_id];
        let index = frame_index(&source.pts, source.time_base, &request, source.end)?;
        let opaque = FrameKey {
            source: source_id,
            index,
            opaque: true,
        };
        if request.opaque_source
            && let Some(frame) = self.cached_frame(opaque)
        {
            return Ok(frame);
        }
        let original = self.source_frame(FrameKey {
            opaque: false,
            ..opaque
        })?;
        if !request.opaque_source {
            return Ok(original);
        }
        let source = &self.sources[source_id];
        let (width, height) = (source.width, source.height);
        let pixels = match &original {
            VideoFrame::Rgba(raster) => Cow::Borrowed(raster.data.as_ref()),
            VideoFrame::Png(bytes) => Cow::Owned(
                image::load_from_memory_with_format(bytes.as_ref(), image::ImageFormat::Png)?
                    .into_rgba8()
                    .into_raw(),
            ),
        };
        if pixels
            .as_chunks::<4>()
            .0
            .iter()
            .all(|pixel| pixel[3] == 255)
        {
            return Ok(original);
        }
        // A frame can appear both ways in the same scene. Never mutate its
        // shared decoder pixels, blend with a matte, or seek the decoder again.
        let mut pixels = pixels.into_owned();
        for pixel in pixels.as_chunks_mut::<4>().0 {
            pixel[3] = 255;
        }
        let frame = self.encode_frame(width, height, pixels)?;
        // Optional variants must not evict useful source frames just to cache
        // a second copy, particularly when displaying a large frame twice.
        if self.bytes + frame.len() <= CACHE_LIMIT && self.cache.len() < 128 {
            self.cache_frame(opaque, &frame);
        }
        Ok(frame)
    }

    fn cached_frame(&mut self, key: FrameKey) -> Option<VideoFrame> {
        let position = self.cache.iter().position(|(cached, _)| *cached == key)?;
        let entry = self.cache.remove(position)?;
        let frame = entry.1.clone();
        self.cache.push_back(entry);
        self.hits += 1;
        Some(frame)
    }

    fn source_frame(&mut self, key: FrameKey) -> Result<VideoFrame> {
        if let Some(frame) = self.cached_frame(key) {
            return Ok(frame);
        }
        let source = &mut self.sources[key.source];
        let index = key.index;
        let mut preroll = 0;
        if source
            .decoder
            .as_ref()
            .is_none_or(|decoder| decoder.next > index)
        {
            let started = Instant::now();
            source.decoder = None;
            preroll = if self.trim_decoder_output { index } else { 0 };
            source.decoder = Some(Decoder::new(
                &source.path,
                source.width as usize * source.height as usize * 4,
                source.stream_index,
                source.video_filter.as_deref(),
                source.alpha_decoder,
                preroll,
            )?);
            self.timings.decoder_start += started.elapsed();
            self.starts += 1;
        }
        let decoder = source.decoder.as_mut().context("Missing decoder")?;
        let start = decoder.next;
        let started = Instant::now();
        let pixels = decoder.read(index)?;
        self.timings.frame_read += started.elapsed();
        // Skipped frames still went through the codec, just not RGBA output.
        self.decoded += (decoder.next - start + preroll) as u64;
        self.preroll_rgba_frames_avoided += preroll as u64;
        let (width, height) = (source.width, source.height);
        let frame = self.encode_frame(width, height, pixels)?;
        self.cache_frame(key, &frame);
        Ok(frame)
    }

    fn encode_frame(&mut self, width: u32, height: u32, pixels: Vec<u8>) -> Result<VideoFrame> {
        if self.raw_rgba {
            return Ok(VideoFrame::Rgba(RasterImageData::new(
                width,
                height,
                Arc::new(pixels),
            )));
        }
        let started = Instant::now();
        let mut png = Vec::new();
        image::codecs::png::PngEncoder::new_with_quality(
            &mut png,
            image::codecs::png::CompressionType::Fast,
            image::codecs::png::FilterType::NoFilter,
        )
        .write_image(&pixels, width, height, image::ExtendedColorType::Rgba8)?;
        self.timings.png_encode += started.elapsed();
        Ok(VideoFrame::Png(Bytes::from(png)))
    }

    fn cache_frame(&mut self, key: FrameKey, frame: &VideoFrame) {
        let length = frame.len();
        if length > CACHE_LIMIT {
            return;
        }
        while self.bytes + length > CACHE_LIMIT || self.cache.len() >= 128 {
            if let Some((_, old)) = self.cache.pop_front() {
                self.bytes -= old.len();
            } else {
                break;
            }
        }
        self.bytes += length;
        self.cache.push_back((key, frame.clone()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn display_width_uses_the_declared_pixel_ratio_with_bounded_rounding() {
        assert_eq!(video_display_width(720, Some("8:9")).unwrap(), 640);
        assert_eq!(video_display_width(720, Some("32:27")).unwrap(), 853);
        assert_eq!(video_display_width(65, Some("3:2")).unwrap(), 98);
        assert_eq!(video_display_width(720, Some("0:1")).unwrap(), 720);
        for invalid in ["0:2", "2:0", "NaN:1", "1:1000001", "100:1", "1:100000"] {
            assert!(
                video_display_width(720, Some(invalid)).is_err(),
                "{invalid}"
            );
        }
    }

    #[test]
    fn natural_end_drives_both_clocks_without_frame_rounding() {
        let endpoint = VideoSourceEnd {
            numerator: 470,
            denominator: 1000,
        };
        assert_eq!(endpoint.samples().unwrap(), 22_560);
        assert_eq!(endpoint.repeat_frames(1, 30, (1, 1)).unwrap(), (131, 10));
        assert_eq!(endpoint.repeat_frames(1, 30, (3, 2)).unwrap(), (131, 15));
        assert!(endpoint.repeat_frames(15, 30, (3, 2)).is_err());
        let mut request = VideoRequest {
            src: String::new(),
            frame: 0,
            frame_fraction: None,
            fps: 30,
            speed: Rational {
                numerator: 3,
                denominator: 2,
            },
            trim: Rational {
                numerator: 1,
                denominator: 30,
            },
            end: None,
            repeat_trim: true,
            opaque_source: false,
        };
        let pts = [0, 37, 96, 270];
        for (frame, index) in [(0, 0), (1, 1), (2, 2), (8, 3), (9, 1), (17, 3), (18, 1)] {
            request.frame = frame;
            assert_eq!(frame_index(&pts, (1, 1000), &request, 470).unwrap(), index);
        }
    }

    #[test]
    fn fractional_clock_selects_exact_vfr_tick_and_rejects_whole_frame_fraction() {
        let mut request = VideoRequest {
            src: String::new(),
            frame: 0,
            fps: 25,
            frame_fraction: Some(Rational {
                numerator: 1,
                denominator: 2,
            }),
            speed: Rational {
                numerator: 1,
                denominator: 1,
            },
            trim: Rational {
                numerator: 0,
                denominator: 1,
            },
            end: None,
            repeat_trim: false,
            opaque_source: false,
        };
        let pts = [0, 20, 55, 130];
        assert_eq!(frame_index(&pts, (1, 1000), &request, 250).unwrap(), 1);
        request.frame_fraction = Some(Rational {
            numerator: 1,
            denominator: 3,
        });
        assert_eq!(frame_index(&pts, (1, 1000), &request, 250).unwrap(), 0);
        request.frame_fraction = Some(Rational {
            numerator: 2,
            denominator: 2,
        });
        assert!(frame_index(&pts, (1, 1000), &request, 250).is_err());
    }

    #[test]
    fn exact_vfr_speed_trim_and_boundaries() {
        let mut request = VideoRequest {
            src: String::new(),
            frame: 0,
            frame_fraction: None,
            fps: 30,
            speed: Rational {
                numerator: 1,
                denominator: 1,
            },
            trim: Rational {
                numerator: 0,
                denominator: 1,
            },
            end: None,
            repeat_trim: false,
            opaque_source: false,
        };
        let pts = [0, 40, 110, 145, 250];
        for (frame, index) in [(0, 0), (1, 0), (2, 1), (3, 1), (4, 2), (8, 4)] {
            request.frame = frame;
            assert_eq!(frame_index(&pts, (1, 1000), &request, 300).unwrap(), index);
        }
        request.frame = 9;
        assert!(frame_index(&pts, (1, 1000), &request, 300).is_err());
        request.frame = 1;
        request.speed = Rational {
            numerator: 3,
            denominator: 2,
        };
        request.trim = Rational {
            numerator: 1,
            denominator: 10,
        };
        assert_eq!(frame_index(&pts, (1, 1000), &request, 300).unwrap(), 3);
        request.end = Some(Rational {
            numerator: 3,
            denominator: 20,
        });
        assert!(frame_index(&pts, (1, 1000), &request, 300).is_err());
        request.repeat_trim = true;
        // Each output step is exactly the loop length. Every sample wraps to 100 ms.
        for frame in [0, 1, 2, u32::MAX] {
            request.frame = frame;
            assert_eq!(frame_index(&pts, (1, 1000), &request, 300).unwrap(), 1);
        }
        assert!(frame_index(&pts, (1, 1000), &request, 140).is_err());
        request.end = None;
        // Without an authored bound, wrap at the decoded endpoint instead.
        for (frame, index) in [(0, 1), (1, 3), (2, 3), (3, 4), (4, 1), (u32::MAX, 4)] {
            request.frame = frame;
            assert_eq!(frame_index(&pts, (1, 1000), &request, 300).unwrap(), index);
        }
        request.trim = Rational {
            numerator: 3,
            denominator: 10,
        };
        assert!(frame_index(&pts, (1, 1000), &request, 300).is_err());
    }
}
