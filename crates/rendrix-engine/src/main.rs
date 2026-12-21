mod animated_webp;
mod audio_mux;
mod gif_animation;
mod mp4_chapters;
mod text_metrics;
mod video_encoder;
mod woff2;

use audio_mux::{MuxAudio, VideoFormat};
use video_encoder::VideoEncoder;

use anyhow::{Context, Result, ensure};
use rendrix_engine::audio_pcm::{CompositionClock, SAMPLE_RATE, Track, TrackSource};
use rendrix_engine::tool_probe::{executable, short_probe};
use rendrix_engine::{Backend, Layout, Mode};
use serde::Deserialize;
use serde_json::json;
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    io::{self, BufRead, BufWriter, Write},
    path::{Path, PathBuf},
    process::Command,
    time::Instant,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    width: u32,
    height: u32,
    scale: Option<f64>,
    fps: u32,
    frames: u32,
    #[serde(default)]
    start_frame: u32,
    source_ranges: Option<Vec<std::ops::Range<u32>>>,
    #[serde(default)]
    no_overwrite: bool,
    #[serde(default)]
    audio_format: Option<audio_mux::AudioFormat>,
    audio_bitrate: Option<u32>,
    sample_rate: Option<u32>,
    separate_audio_to: Option<PathBuf>,
    audio_codec: Option<audio_mux::VideoAudioCodec>,
    #[serde(default)]
    enforce_audio_track: bool,
    #[serde(default)]
    transparent: bool,
    gif_loops: Option<u16>,
    gif_sampling: Option<GifSampling>,
    prores_profile: Option<ProResProfile>,
    prores_bits_per_macroblock: Option<u32>,
    hevc_pixel_format: Option<Yuv420PixelFormat>,
    av1_pixel_format: Option<Yuv420PixelFormat>,
    avc_chroma_format: Option<AvcChromaFormat>,
    av1_preset: Option<Av1Preset>,
    color_space: Option<VideoColorSpace>,
    renderer: Mode,
    out: PathBuf,
    base_url: String,
    #[serde(default)]
    stills: Option<PathBuf>,
    #[serde(default)]
    raw_frames: Option<PathBuf>,
    #[serde(default)]
    audio_wav: Option<PathBuf>,
    #[serde(default)]
    audio_tracks: Vec<AudioTrackConfig>,
    encoder: Option<String>,
    #[serde(default)]
    crf: Option<u8>,
    #[serde(default)]
    video_bitrate: Option<u32>,
    encoding_max_rate: Option<u32>,
    encoding_buffer_size: Option<u32>,
    gop_size: Option<u32>,
    #[serde(default)]
    metadata: BTreeMap<String, String>,
    #[serde(default)]
    chapters: Vec<mp4_chapters::Chapter>,
    #[serde(default)]
    x264_preset: Option<SoftwareH26xPreset>,
    #[serde(default)]
    x265_preset: Option<SoftwareH26xPreset>,
    #[serde(default)]
    fonts: Vec<PathBuf>,
}
#[derive(Clone, Copy, Deserialize)]
enum VideoColorSpace {
    #[serde(rename = "bt709")]
    Rec709,
}
#[derive(Clone, Copy, Deserialize)]
#[serde(deny_unknown_fields)]
struct GifSampling {
    step: u32,
    source_frames: u32,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum ProResProfile {
    Proxy,
    Light,
    Standard,
    Hq,
    #[serde(rename = "4444")]
    FourFourFourFour,
    #[serde(rename = "4444-xq")]
    Xq,
}
impl ProResProfile {
    fn index(self) -> &'static str {
        match self {
            Self::Proxy => "0",
            Self::Light => "1",
            Self::Standard => "2",
            Self::Hq => "3",
            Self::FourFourFourFour => "4",
            Self::Xq => "5",
        }
    }
    fn tag(self) -> &'static str {
        match self {
            Self::Proxy => "apco",
            Self::Light => "apcs",
            Self::Standard => "apcn",
            Self::Hq => "apch",
            Self::FourFourFourFour => "ap4h",
            Self::Xq => "ap4x",
        }
    }
    fn is_4444(self) -> bool {
        matches!(self, Self::FourFourFourFour | Self::Xq)
    }
    fn pixel_format(self, alpha: bool) -> &'static str {
        if alpha {
            "yuva444p10le"
        } else if self.is_4444() {
            "yuv444p10le"
        } else {
            "yuv422p10le"
        }
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum SoftwareH26xPreset {
    Ultrafast,
    Superfast,
    Veryfast,
    Faster,
    Fast,
    Medium,
    Slow,
    Slower,
    Veryslow,
    Placebo,
}

impl SoftwareH26xPreset {
    fn as_str(self) -> &'static str {
        match self {
            Self::Ultrafast => "ultrafast",
            Self::Superfast => "superfast",
            Self::Veryfast => "veryfast",
            Self::Faster => "faster",
            Self::Fast => "fast",
            Self::Medium => "medium",
            Self::Slow => "slow",
            Self::Slower => "slower",
            Self::Veryslow => "veryslow",
            Self::Placebo => "placebo",
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AudioTrackConfig {
    path: PathBuf,
    #[serde(default)]
    normalize: bool,
    start_frame: u32,
    duration_frames: u32,
    gain: f32,
    #[serde(default)]
    trim_samples: u32,
    #[serde(default)]
    fade_in_frames: u32,
    #[serde(default)]
    fade_out_frames: u32,
}

fn check_tool(name: &str) -> Result<()> {
    let env_name = format!("RENDRIX_{}", name.to_uppercase());
    let result = short_probe(Command::new(executable(name)).arg("-version"))
        .with_context(|| format!("check {name}; install it on PATH or set {env_name}"))?;
    ensure!(
        result.status.success(),
        "{name} -version failed: {}",
        String::from_utf8_lossy(&result.stderr)
    );
    Ok(())
}

// Version checks are independent of encoder selection. Keep error
// priority identical to the sequential path even if a later probe ends first.
fn video_preflight<T>(
    ffmpeg: impl FnOnce() -> Result<()> + Send,
    ffprobe: impl FnOnce() -> Result<()> + Send,
    encoder: impl FnOnce() -> Result<T>,
) -> Result<T> {
    std::thread::scope(|scope| {
        let ffmpeg = scope.spawn(ffmpeg);
        let ffprobe = scope.spawn(ffprobe);
        let selected = encoder();
        let ffmpeg = ffmpeg.join();
        let ffprobe = ffprobe.join();
        ffmpeg.map_err(|_| anyhow::anyhow!("FFmpeg tool probe panicked"))??;
        ffprobe.map_err(|_| anyhow::anyhow!("ffprobe tool probe panicked"))??;
        selected
    })
}

// A compiled encoder listing alone does not prove that its driver can encode.
fn encoder_works(name: &str) -> Result<bool> {
    encoder_works_for_pixel_format(name, "yuv420p")
}

fn encoder_works_for_pixel_format(name: &str, pixel_format: &str) -> Result<bool> {
    let mut command = Command::new(executable("ffmpeg"));
    if (name == "libx265" && pixel_format == "yuv420p10le")
        || (name == "libx264" && pixel_format != "yuv420p")
    {
        // FFmpeg can silently choose a different pixel format when a build lacks the requested one.
        let help = short_probe(Command::new(executable("ffmpeg")).args([
            "-hide_banner",
            "-h",
            &format!("encoder={name}"),
        ]))?;
        if !help.status.success()
            || !String::from_utf8_lossy(&help.stdout).lines().any(|line| {
                line.trim_start()
                    .strip_prefix("Supported pixel formats:")
                    .is_some_and(|list| {
                        list.split_ascii_whitespace()
                            .any(|format| format == pixel_format)
                    })
            })
        {
            return Ok(false);
        }
    }
    command.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=size=128x128:rate=30",
        "-frames:v",
        "1",
        "-c:v",
        name,
        "-pix_fmt",
        pixel_format,
    ]);
    if name == "libvpx" {
        command.args(["-auto-alt-ref", "0"]);
    }
    if name == "libx265" {
        command.args([
            "-preset",
            "veryfast",
            "-x265-params",
            "pools=none:frame-threads=2:log-level=error",
        ]);
    }
    if name == "libaom-av1" {
        command.args(["-threads", "2", "-cpu-used", "6", "-row-mt", "1"]);
    }
    let result = short_probe(command.args(["-f", "null", "-"]))
        .with_context(|| format!("probe video encoder {name}"))?;
    Ok(result.status.success())
}

fn choose_encoder(requested: &str) -> Result<String> {
    ensure!(
        ["auto", "libx264", "h264_amf", "h264_nvenc", "h264_qsv"].contains(&requested),
        "Unknown encoder: {requested}"
    );
    if requested == "auto" {
        for name in ["h264_amf", "h264_nvenc", "h264_qsv", "libx264"] {
            if encoder_works(name)? {
                return Ok(name.into());
            }
            eprintln!("Encoder {name} unavailable; trying next encoder");
        }
        anyhow::bail!("No working H.264 encoder available");
    }
    ensure!(
        encoder_works(requested)?,
        "Requested encoder {requested} failed its encode probe; use --encoder libx264 or auto"
    );
    Ok(requested.into())
}

// Match only the control record sent by the JS renderer. Ordinary, malformed
// and otherwise unknown frame records still go through strict frame validation.
const ABORT_FRAME_RECORD: &str = r#"{"abort":true}"#;

#[derive(Debug)]
struct RenderAborted;

impl std::fmt::Display for RenderAborted {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Render aborted by client")
    }
}

impl std::error::Error for RenderAborted {}

fn check_abort_record(line: &str) -> Result<()> {
    if line.trim() == ABORT_FRAME_RECORD {
        return Err(RenderAborted.into());
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Frame {
    frame: u32,
    html: String,
    #[serde(default)]
    audio: Vec<AudioClipRequest>,
    #[serde(default)]
    artifact_thumbnail: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AudioClipRequest {
    path: PathBuf,
    #[serde(default)]
    video_audio: bool,
    stream_index: Option<u32>,
    frame: u32,
    trim: AudioTrim,
    repeat: Option<AudioRepeat>,
    tempo: Option<AudioTempo>,
    gain: f32,
    duration: u32,
    fade_in: u32,
    fade_out: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AudioTempo {
    rate: f64,
    #[serde(default)]
    varispeed: bool,
    pitch: Option<f64>,
    end: Option<AudioTrim>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AudioRepeat {
    end: Option<AudioTrim>,
    rate: Option<AudioTrim>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AudioTrim {
    numerator: u32,
    denominator: u32,
}

impl AudioTrim {
    fn samples(&self) -> Result<u32> {
        ensure!(self.denominator > 0, "Invalid AudioClip trim denominator");
        u32::try_from(
            u64::from(self.numerator) * u64::from(SAMPLE_RATE) / u64::from(self.denominator),
        )
        .context("AudioClip trim exceeds sample range")
    }
}

struct PendingOutput(PathBuf);
impl Drop for PendingOutput {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn emit(value: serde_json::Value) -> Result<()> {
    let mut stdout = io::stdout().lock();
    serde_json::to_writer(&mut stdout, &value)?;
    writeln!(stdout)?;
    stdout.flush()?;
    Ok(())
}
// Bound the encoded frame on both sides of the local protocol.
const MAX_IMAGE_BYTES: usize = 272 * 1024 * 1024;

fn emit_image(mut reply: serde_json::Value, bytes: &[u8]) -> Result<()> {
    ensure!(
        !bytes.is_empty() && bytes.len() <= MAX_IMAGE_BYTES,
        "Invalid encoded image length"
    );
    reply["byte_length"] = json!(bytes.len());
    let mut stdout = io::stdout().lock();
    serde_json::to_writer(&mut stdout, &reply)?;
    writeln!(stdout)?;
    stdout.write_all(bytes)?;
    stdout.flush()?;
    Ok(())
}

fn main() {
    if let Err(error) = run() {
        // The parent already owns the cancellation or render failure diagnostic.
        if !error.is::<RenderAborted>() {
            eprintln!("Rendrix failed: {error:#}");
        }
        std::process::exit(1);
    }
}

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum StillFormat {
    #[default]
    Png,
    Jpeg,
    Webp,
}

impl StillFormat {
    fn name(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Jpeg => "jpeg",
            Self::Webp => "webp",
        }
    }

    fn jpeg_quality(self, requested: Option<u8>, transparent: bool) -> Result<Option<u8>> {
        match self {
            Self::Png | Self::Webp => {
                ensure!(
                    requested.is_none(),
                    "JPEG quality requires JPEG image format"
                );
                Ok(None)
            }
            Self::Jpeg => {
                ensure!(!transparent, "Transparent output requires PNG or WebP");
                let quality = requested.unwrap_or(80);
                ensure!(quality <= 100, "JPEG quality must be from 0 to 100");
                Ok(Some(quality.max(1)))
            }
        }
    }

    fn check_extension(self, out: &Path) -> Result<()> {
        let extension = out.extension().and_then(|x| x.to_str()).unwrap_or("");
        match self {
            Self::Png => ensure!(
                extension.eq_ignore_ascii_case("png"),
                "Still output must use a .png extension"
            ),
            Self::Webp => ensure!(
                extension.eq_ignore_ascii_case("webp"),
                "WebP output must use a .webp extension"
            ),
            Self::Jpeg => ensure!(
                extension.eq_ignore_ascii_case("jpg") || extension.eq_ignore_ascii_case("jpeg"),
                "JPEG output must use a .jpg or .jpeg extension"
            ),
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StillRequest {
    width: u32,
    height: u32,
    fps: u32,
    frame: u32,
    html: String,
    renderer: Mode,
    out: Option<PathBuf>,
    #[serde(default)]
    no_overwrite: bool,
    base_url: String,
    #[serde(default)]
    fonts: Vec<PathBuf>,
    #[serde(default)]
    image_format: StillFormat,
    jpeg_quality: Option<u8>,
    scale: Option<f64>,
    #[serde(default)]
    transparent: bool,
}

fn run_still(buffered: bool) -> Result<()> {
    let mut lines = io::stdin().lock().lines();
    let request: StillRequest = serde_json::from_str(
        &lines
            .next()
            .context("Expected a still request JSON line")??,
    )?;
    ensure!(lines.next().is_none(), "Expected exactly one still request");
    ensure!((1..=240).contains(&request.fps), "fps must be 1..240");
    let format = request.image_format;
    ensure!(
        buffered == request.out.is_none(),
        "Still request requires a file only in file output mode"
    );
    if let Some(out) = &request.out {
        format.check_extension(out)?;
        if request.no_overwrite {
            ensure_absent(out)?;
        }
    }
    let jpeg_quality = format.jpeg_quality(request.jpeg_quality, request.transparent)?;
    let mut layout = Layout::with_scale(
        request.width,
        request.height,
        request.scale.unwrap_or(1.0),
        request.base_url,
    )?;
    let (width, height) = layout.dimensions();
    for font in &request.fonts {
        layout.add_font(font)?;
    }
    let mut backend = Backend::new(request.renderer, width, height)?;
    let scene = layout.scene(
        &request.html,
        f64::from(request.frame) / f64::from(request.fps),
    )?;
    let mut pixels = Vec::new();
    backend.render(scene, &mut pixels)?;
    ensure!(
        pixels.len() == width as usize * height as usize * 4,
        "Invalid RGBA frame length"
    );

    if request.transparent && backend.pixels_are_premultiplied() {
        straighten_image_alpha(&mut pixels);
    }
    let reply = json!({
        "complete": true, "frame": request.frame, "format": format.name(),
        "width": width, "height": height, "backend": backend.name()
    });
    if let Some(out) = &request.out {
        write_still_image(
            out,
            format,
            request.no_overwrite,
            jpeg_quality,
            &pixels,
            (width, height),
            &mut Vec::new(),
        )?;
        emit(reply)
    } else {
        let mut bytes = Vec::new();
        encode_still(
            &mut bytes,
            format,
            jpeg_quality,
            &pixels,
            (width, height),
            &mut Vec::new(),
        )?;
        emit_image(reply, &bytes)
    }
}

/// CPU and hybrid buffers use premultiplied RGBA8; PNG and WebP store unassociated color.
fn straighten_image_alpha(pixels: &mut [u8]) {
    for rgba in pixels.as_chunks_mut::<4>().0 {
        let alpha = u32::from(rgba[3]);
        match alpha {
            0 => rgba[..3].fill(0),
            255 => {}
            _ => {
                for channel in &mut rgba[..3] {
                    *channel = ((u32::from(*channel) * 255 + alpha / 2) / alpha).min(255) as u8;
                }
            }
        }
    }
}

fn write_still_image(
    out: &Path,
    format: StillFormat,
    no_overwrite: bool,
    jpeg_quality: Option<u8>,
    pixels: &[u8],
    (width, height): (u32, u32),
    rgb: &mut Vec<u8>,
) -> Result<()> {
    write_still(out, format, no_overwrite, |file| {
        encode_still(file, format, jpeg_quality, pixels, (width, height), rgb)
    })
}

fn encode_still(
    output: impl Write,
    format: StillFormat,
    jpeg_quality: Option<u8>,
    pixels: &[u8],
    (width, height): (u32, u32),
    rgb: &mut Vec<u8>,
) -> Result<()> {
    use image::ImageEncoder;
    if let Some(quality) = jpeg_quality {
        rgb.clear();
        rgb.reserve(pixels.len() / 4 * 3);
        rgb.extend(
            pixels
                .as_chunks::<4>()
                .0
                .iter()
                .flat_map(|pixel| [pixel[0], pixel[1], pixel[2]]),
        );
        image::codecs::jpeg::JpegEncoder::new_with_quality(output, quality).encode(
            rgb,
            width,
            height,
            image::ExtendedColorType::Rgb8,
        )?;
    } else if matches!(format, StillFormat::Webp) {
        image::codecs::webp::WebPEncoder::new_lossless(output).write_image(
            pixels,
            width,
            height,
            image::ExtendedColorType::Rgba8,
        )?;
    } else {
        image::codecs::png::PngEncoder::new(output).write_image(
            pixels,
            width,
            height,
            image::ExtendedColorType::Rgba8,
        )?;
    }
    Ok(())
}

fn write_still(
    out: &Path,
    format: StillFormat,
    no_overwrite: bool,
    encode: impl FnOnce(&mut fs::File) -> Result<()>,
) -> Result<()> {
    format.check_extension(out)?;
    if let Some(parent) = out.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent)?;
    }
    let temp = out.with_extension(format!("{}.partial.{}", std::process::id(), format.name()));
    let file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp)?;
    let _pending = PendingOutput(temp.clone());
    // Close the file before the guard attempts cleanup, including after errors on Windows.
    let mut file = file;
    encode(&mut file)?;
    file.sync_all()?;
    drop(file);
    if no_overwrite {
        fs::hard_link(&temp, out).with_context(|| {
            format!(
                "Could not publish still output {} without overwriting",
                out.display()
            )
        })?;
    } else {
        fs::rename(&temp, out)
            .with_context(|| format!("Could not replace still output {}", out.display()))?;
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PreviewConfig {
    width: u32,
    height: u32,
    fps: u32,
    duration_in_frames: u32,
    renderer: Mode,
    scale: Option<f64>,
    #[serde(default)]
    no_overwrite: bool,
    #[serde(default)]
    binary_images: bool,
    #[serde(default)]
    transparent: bool,
    #[serde(default)]
    image_format: StillFormat,
    jpeg_quality: Option<u8>,
    base_url: String,
    #[serde(default)]
    fonts: Vec<PathBuf>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PreviewSeek {
    id: u32,
    frame: i64,
    html: String,
    out: Option<PathBuf>,
}

fn run_preview() -> Result<()> {
    let mut lines = io::stdin().lock().lines();
    let header = lines.next().context("Expected preview configuration")??;
    let config: PreviewConfig = serde_json::from_str(&header)?;
    ensure!((1..=240).contains(&config.fps), "fps must be 1..240");
    ensure!(
        config.duration_in_frames > 0,
        "Preview must have at least one frame"
    );

    let format = config.image_format;
    let jpeg_quality = format.jpeg_quality(config.jpeg_quality, config.transparent)?;
    let mut layout = Layout::with_scale(
        config.width,
        config.height,
        config.scale.unwrap_or(1.0),
        config.base_url,
    )?;
    let (width, height) = layout.dimensions();
    for font in &config.fonts {
        layout.add_font(font)?;
    }
    let mut backend = Backend::new(config.renderer, width, height)?;
    let mut pixels = Vec::new();
    let mut rgb = Vec::new();
    let mut image_bytes = Vec::new();
    // Retain at most the latest encoded image we already send. File-mode and
    // non-CPU backends keep their existing behavior.
    let static_cache = config.binary_images
        && backend.name() == "cpu"
        && std::env::var("RENDRIX_STATIC_CACHE").as_deref() == Ok("1");
    let mut previous_static_html: Option<String> = None;
    let mut ready =
        json!({"ready":true, "backend": backend.name(), "width":width, "height":height});
    if config.binary_images {
        ready["binary_images"] = json!(true);
    }
    emit(ready)?;
    for line in lines {
        let req: PreviewSeek = match serde_json::from_str(&line?) {
            Ok(value) => value,
            Err(error) => {
                emit(json!({"complete":false, "id":null, "error":error.to_string()}))?;
                continue;
            }
        };
        let mut reused = false;
        let rendered = (|| -> Result<()> {
            ensure!(
                (0..i64::from(config.duration_in_frames)).contains(&req.frame),
                "Preview frame is outside the composition duration"
            );
            ensure!(
                config.binary_images == req.out.is_none(),
                "Preview request does not match the selected file or binary image mode"
            );
            if previous_static_html.as_deref() == Some(req.html.as_str()) {
                reused = true;
                return Ok(());
            }
            // A miss replaces the buffers. Don't leave a stale cache key if
            // layout, rendering or encoding returns an error partway through.
            previous_static_html = None;
            pixels.clear();
            let scene = layout.scene(&req.html, req.frame as f64 / f64::from(config.fps))?;
            backend.render(scene, &mut pixels)?;
            ensure!(
                pixels.len() == width as usize * height as usize * 4,
                "Invalid RGBA frame length"
            );
            if config.transparent && backend.pixels_are_premultiplied() {
                straighten_image_alpha(&mut pixels);
            }
            if let Some(out) = &req.out {
                write_still_image(
                    out,
                    format,
                    config.no_overwrite,
                    jpeg_quality,
                    &pixels,
                    (width, height),
                    &mut rgb,
                )
            } else {
                image_bytes.clear();
                encode_still(
                    &mut image_bytes,
                    format,
                    jpeg_quality,
                    &pixels,
                    (width, height),
                    &mut rgb,
                )?;
                ensure!(
                    image_bytes.len() <= MAX_IMAGE_BYTES,
                    "Encoded preview image exceeds size limit"
                );
                Ok(())
            }
        })();
        match rendered {
            Ok(()) => {
                let mut reply =
                    json!({"complete":true, "id":req.id,"frame":req.frame,"format":format.name()});
                if reused {
                    reply["static_reused"] = json!(true);
                } else if static_cache && static_html_eligible(&req.html) {
                    previous_static_html = Some(req.html);
                }
                if config.binary_images {
                    emit_image(reply, &image_bytes)?;
                } else {
                    emit(reply)?;
                }
            }
            Err(error) => {
                emit(json!({"complete":false, "id":req.id,"error":format!("{error:#}")}))?
            }
        }
    }
    emit(json!({"closed":true}))
}

const MAX_STATIC_HTML_BYTES: usize = 256 * 1024;

fn static_html_eligible(html: &str) -> bool {
    // Fail closed on escape sequences, character references, at-rules, and
    // markup that might load a resource or depend on renderer time or state.
    if html.len() > MAX_STATIC_HTML_BYTES || html.contains(['\\', '&', '@']) {
        return false;
    }
    let lower = html.to_ascii_lowercase();
    if !lower.contains("<img") {
        return static_markup_without_assets(&lower)
            && (!lower.contains("<svg") || plain_svg_markup(&lower));
    }
    let mut tail = 0;
    let mut markup = String::new();
    let mut images = 0;
    while let Some(at) = lower[tail..].find("<img").map(|at| tail + at) {
        images += 1;
        if images > 8
            || !matches!(
                lower.as_bytes().get(at + 4),
                Some(b' ' | b'\t' | b'\n' | b'\r')
            )
        {
            return false;
        }
        let Some(end) = lower[at + 4..].find('>').map(|end| at + 4 + end) else {
            return false;
        };
        if !immutable_image_attributes(&html[at + 4..end]) {
            return false;
        }
        markup.push_str(&lower[tail..at]);
        markup.push_str("<span></span>");
        tail = end + 1;
    }
    markup.push_str(&lower[tail..]);
    static_markup_without_assets(&markup) && (!markup.contains("<svg") || plain_svg_markup(&markup))
}

fn static_markup_without_assets(lower: &str) -> bool {
    ![
        "<img",
        "<picture",
        "<source",
        "<link",
        "<math",
        "<object",
        "<embed",
        "<video",
        "<audio",
        "<canvas",
        "<iframe",
        "<frame",
        "<script",
        "<input",
        "<textarea",
        "<select",
        "src",
        "href",
        "url",
        "image-set",
        "animation",
        "transition",
        "timeline",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

// This accepts canonical quoted attributes only. In particular it does not
// accept srcset, alternate sources, duplicate src or event handler attributes.
fn immutable_image_attributes(mut input: &str) -> bool {
    let mut has_source = false;
    loop {
        let attribute = input.trim_start_matches(|c: char| c.is_ascii_whitespace());
        if attribute.is_empty() || attribute == "/" {
            return has_source;
        }
        if input.len() == attribute.len() {
            return false;
        }
        let Some(end) = attribute.find(|c: char| !(c.is_ascii_alphanumeric() || c == '-')) else {
            return false;
        };
        let name = attribute[..end].to_ascii_lowercase();
        let rest = attribute[end..].trim_start_matches(|c: char| c.is_ascii_whitespace());
        let Some(value) = rest.strip_prefix('=') else {
            return false;
        };
        let value = value.trim_start_matches(|c: char| c.is_ascii_whitespace());
        let Some(quote) = value.chars().next().filter(|c| matches!(c, '"' | '\'')) else {
            return false;
        };
        let Some((value, remainder)) = value[1..].split_once(quote) else {
            return false;
        };
        if value.contains('<') {
            return false;
        }
        match name.as_str() {
            "src" if !has_source && still_image_data_url(value) => has_source = true,
            "alt" | "class" | "style" | "width" | "height" | "loading" | "decoding"
            | "fetchpriority"
                if static_markup_without_assets(&value.to_ascii_lowercase()) => {}
            _ => return false,
        }
        input = remainder;
    }
}

fn still_image_data_url(url: &str) -> bool {
    let Some((head, payload)) = url.split_once(',') else {
        return false;
    };
    let is_png = head == "data:image/png;base64";
    if !(is_png || head == "data:image/jpeg;base64")
        || payload.is_empty()
        || !payload
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
    {
        return false;
    }
    let Some((bytes, _)) = data_url::DataUrl::process(url)
        .ok()
        .and_then(|url| url.decode_to_vec().ok())
    else {
        return false;
    };
    if is_png {
        still_png(&bytes)
    } else {
        bytes.starts_with(&[0xff, 0xd8, 0xff]) && bytes.ends_with(&[0xff, 0xd9])
    }
}

// Refuse APNG even when its media type says PNG. Check complete chunk framing,
// but leave actual decode and CRC verification to the normal first render.
fn still_png(bytes: &[u8]) -> bool {
    let Some(mut remaining) = bytes.strip_prefix(b"\x89PNG\r\n\x1a\n") else {
        return false;
    };
    if !remaining.starts_with(b"\0\0\0\x0dIHDR") {
        return false;
    }
    while remaining.len() >= 12 {
        let chunk_length = u32::from_be_bytes(remaining[..4].try_into().unwrap()) as usize;
        let Some(end) = chunk_length
            .checked_add(12)
            .filter(|&end| end <= remaining.len())
        else {
            return false;
        };
        match &remaining[4..8] {
            b"acTL" | b"fcTL" | b"fdAT" => return false,
            b"IEND" => return chunk_length == 0 && end == remaining.len(),
            _ => remaining = &remaining[end..],
        }
    }
    false
}

// Only the SVG case needs this extra guard. In particular, foreign HTML,
// resource elements, animation elements and noncanonical markup never qualify.
fn plain_svg_markup(lower: &str) -> bool {
    lower.match_indices('<').all(|(at, _)| {
        let tail = &lower[at + 1..];
        if tail.starts_with("!doctype html>") {
            return at == 0;
        }
        let tag = tail.strip_prefix('/').unwrap_or(tail);
        let end = tag
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '-'))
            .unwrap_or(tag.len());
        matches!(
            tag.as_bytes().get(end),
            Some(b'>' | b'/' | b' ' | b'\t' | b'\n' | b'\r')
        ) && matches!(
            &tag[..end],
            "html"
                | "head"
                | "meta"
                | "style"
                | "body"
                | "div"
                | "span"
                | "p"
                | "br"
                | "b"
                | "strong"
                | "i"
                | "em"
                | "small"
                | "section"
                | "main"
                | "article"
                | "h1"
                | "h2"
                | "h3"
                | "ul"
                | "ol"
                | "li"
                | "figure"
                | "figcaption"
                | "svg"
                | "g"
                | "path"
                | "rect"
                | "circle"
                | "ellipse"
                | "line"
                | "polygon"
                | "polyline"
                | "title"
                | "desc"
                | "text"
                | "tspan"
        )
    })
}

fn run() -> Result<()> {
    if std::env::args().nth(1).as_deref() == Some("unpack-woff2") {
        return woff2::run();
    }
    if std::env::args().nth(1).as_deref() == Some("fit-text-on-n-lines") {
        return text_metrics::run_fit();
    }
    if std::env::args().nth(1).as_deref() == Some("measure-text") {
        return text_metrics::run();
    }
    if std::env::args().nth(1).as_deref() == Some("decode-animated-webp") {
        let budget = std::env::args()
            .nth(2)
            .context("Missing WebP decoded-pixel budget")?
            .parse::<usize>()
            .context("Invalid WebP decoded-pixel budget")?;
        return animated_webp::run(budget);
    }
    if std::env::args().nth(1).as_deref() == Some("preview") {
        return run_preview();
    }
    if std::env::args().nth(1).as_deref() == Some("still-buffer") {
        return run_still(true);
    }
    if std::env::args().nth(1).as_deref() == Some("still") {
        return run_still(false);
    }
    if std::env::args().nth(1).as_deref() == Some("doctor") {
        check_tool("ffmpeg")?;
        check_tool("ffprobe")?;
        let encoders =
            short_probe(Command::new(executable("ffmpeg")).args(["-hide_banner", "-encoders"]))?;
        ensure!(
            encoders.status.success(),
            "FFmpeg encoder enumeration failed"
        );
        let mut encode_probes = serde_json::Map::new();
        for name in [
            "libx264",
            "h264_amf",
            "h264_nvenc",
            "h264_qsv",
            "libx265",
            "libaom-av1",
        ] {
            encode_probes.insert(name.into(), json!(encoder_works(name)?));
        }
        return emit(json!({"gpu_compiled":cfg!(feature="gpu"),
            "adapters":rendrix_engine::gpu_adapters()?,
            "encode_probes_128x128":encode_probes,
            "ffmpeg":executable("ffmpeg").to_string_lossy(),"ffprobe":executable("ffprobe").to_string_lossy(),
            "encoders":String::from_utf8_lossy(&encoders.stdout).lines()
                .filter(|line| ["libx264","h264_amf","h264_nvenc","h264_qsv","libx265","libaom-av1"].iter().any(|name| line.contains(name)))
                .collect::<Vec<_>>()}));
    }
    let mut lines = io::stdin().lock().lines();
    let config: Config =
        serde_json::from_str(&lines.next().context("Expected configuration JSON line")??)?;
    ensure!(
        config.fps > 0 && config.fps <= 240 && config.frames > 0,
        "fps must be 1..240 and frames must be positive"
    );
    ensure!(
        config.audio_wav.is_none() || config.audio_tracks.is_empty(),
        "Choose either audio_wav or audio_tracks"
    );
    ensure!(
        config.audio_tracks.len() <= audio_mux::MAX_SCHEDULED_AUDIO_CUES,
        "At most {} external audio cues are supported",
        audio_mux::MAX_SCHEDULED_AUDIO_CUES
    );
    let suffix = config
        .out
        .extension()
        .and_then(|suffix| suffix.to_str())
        .unwrap_or("");
    let webm = suffix.eq_ignore_ascii_case("webm");
    let is_gif = suffix.eq_ignore_ascii_case("gif");
    let mov = suffix.eq_ignore_ascii_case("mov");
    let mkv = suffix.eq_ignore_ascii_case("mkv");
    let transport = suffix.eq_ignore_ascii_case("ts");
    ensure!(
        mov || config.prores_profile.is_none(),
        "ProRes profile requires a .mov output filename"
    );
    if let Some(bits) = config.prores_bits_per_macroblock {
        ensure!(
            mov && config.audio_format.is_none(),
            "Bits per macroblock requires ProRes MOV video"
        );
        ensure!(
            (128..=8192).contains(&bits),
            "ProRes bits per macroblock must be in 128..=8192"
        );
    }
    let prores = mov.then(|| {
        config.prores_profile.unwrap_or(if config.transparent {
            ProResProfile::FourFourFourFour
        } else {
            ProResProfile::Hq
        })
    });
    if let Some(profile) = prores {
        ensure!(
            !config.transparent || profile.is_4444(),
            "Transparent ProRes needs the 4444 or 4444-xq profile"
        );
        ensure!(
            config.audio_format.is_none() && config.crf.is_none() && config.x264_preset.is_none(),
            "ProRes does not accept an audio-only format, CRF or x264 preset"
        );
    }
    ensure!(
        is_gif || config.gif_loops.is_none(),
        "GIF loop count requires a .gif output filename"
    );
    ensure!(
        is_gif || config.gif_sampling.is_none(),
        "Frame sampling requires a .gif output filename"
    );
    let sampling = config.gif_sampling.unwrap_or(GifSampling {
        step: 1,
        source_frames: config.frames,
    });
    let gif_timeline = if is_gif {
        Some(gif_animation::Timeline::new(
            config.fps,
            sampling.step,
            sampling.source_frames,
            config.frames,
        )?)
    } else {
        None
    };
    if is_gif {
        ensure!(
            config.encoder.is_none() && config.crf.is_none() && config.x264_preset.is_none(),
            "GIF output does not accept video encoder or quality options"
        );
        ensure!(
            config.audio_format.is_none()
                && config.audio_wav.is_none()
                && config.audio_tracks.is_empty(),
            "GIF output does not accept audio inputs"
        );
    }
    let requested_encoder = config.encoder.as_deref().unwrap_or(if mov {
        "prores_ks"
    } else if webm {
        "libvpx-vp9"
    } else {
        "libx264"
    });
    if transport {
        ensure!(
            requested_encoder == "libx264" && config.audio_format.is_none() && !config.transparent,
            "MPEG-TS requires opaque software H.264 video"
        );
        ensure!(
            config.audio_codec.is_none()
                || config.audio_codec == Some(audio_mux::VideoAudioCodec::Aac),
            "MPEG-TS supports AAC audio only"
        );
        ensure!(
            config.metadata.is_empty() && config.separate_audio_to.is_none(),
            "MPEG-TS does not support custom metadata or separate audio output"
        );
    }
    // MPEG-TS is remuxed from the existing codec path, not encoded a second time.
    let video_format = if mov {
        ensure!(
            requested_encoder == "prores_ks",
            "MOV output requires the prores_ks encoder"
        );
        VideoFormat::ProRes
    } else if mkv {
        ensure!(config.audio_format.is_none(), "MKV is a video output");
        match requested_encoder {
            "libx264" => VideoFormat::MatroskaAvc,
            "libx265" => VideoFormat::MatroskaHevc,
            "libaom-av1" => VideoFormat::MatroskaAv1,
            _ => anyhow::bail!("MKV output requires libx264, libx265 or libaom-av1 video"),
        }
    } else {
        ensure!(
            requested_encoder != "prores_ks",
            "ProRes requires a .mov output filename"
        );
        match (webm, requested_encoder) {
            (true, "libvpx") => VideoFormat::WebmVp8,
            (true, "libvpx-vp9") => VideoFormat::WebmVp9,
            (true, "libaom-av1") => VideoFormat::WebmAv1,
            (true, _) => anyhow::bail!("WebM output requires libvpx-vp9, libvpx or libaom-av1"),
            (false, "libvpx" | "libvpx-vp9") => {
                anyhow::bail!("VP8/VP9 require a .webm output filename")
            }
            (false, "libx265") => {
                ensure!(
                    suffix.eq_ignore_ascii_case("mp4"),
                    "H.265 requires a .mp4 output filename"
                );
                VideoFormat::Hevc
            }
            (false, "libaom-av1") => {
                ensure!(
                    suffix.eq_ignore_ascii_case("mp4"),
                    "AV1 requires a .mp4, .mkv or .webm output filename"
                );
                VideoFormat::Av1Mp4
            }
            (false, _) => VideoFormat::Mp4,
        }
    };
    let av1 = video_format.is_av1();
    let rec709 = matches!(config.color_space, Some(VideoColorSpace::Rec709));
    let rec709_format = ((suffix.eq_ignore_ascii_case("mp4") || mkv)
        && matches!(requested_encoder, "libx264" | "libx265"))
        || (transport && requested_encoder == "libx264")
        || av1
        || video_format == VideoFormat::WebmVp9;
    ensure!(
        !rec709 || (config.audio_format.is_none() && !config.transparent && rec709_format),
        "BT.709 requires opaque software H.264/H.265 MP4/MKV, H.264 MPEG-TS, AV1 MP4/MKV, or AV1/VP9 WebM"
    );
    ensure!(
        av1 || config.av1_preset.is_none(),
        "AV1 preset requires AV1 MP4, MKV or WebM output"
    );
    let software_mp4_or_ts = (suffix.eq_ignore_ascii_case("mp4") || transport)
        && matches!(requested_encoder, "libx264" | "libx265" | "libaom-av1");
    let supports_rate_control =
        config.audio_format.is_none() && (software_mp4_or_ts || video_format.is_matroska());
    if let Some(gop) = config.gop_size {
        ensure!(
            (1..=i32::MAX as u32).contains(&gop),
            "GOP size must be in 1..=2147483647 frames"
        );
        ensure!(
            supports_rate_control,
            "GOP size requires software H.264, H.265, AV1, VP8 or VP9 video"
        );
    }
    if let Some(bitrate) = config.video_bitrate {
        ensure!(
            supports_rate_control,
            "Video bitrate requires MP4/MKV with libx264, libx265 or libaom-av1, MPEG-TS with libx264, or WebM with libvpx, libvpx-vp9 or libaom-av1"
        );
        ensure!(
            config.crf.is_none(),
            "Video bitrate cannot be combined with CRF"
        );
        ensure!(
            (64_000..=200_000_000).contains(&bitrate),
            "Video bitrate must be 64000..200000000 bps"
        );
    }
    ensure!(
        config.encoding_max_rate.is_some() == config.encoding_buffer_size.is_some(),
        "Use encoding_max_rate and encoding_buffer_size together"
    );
    if let Some((max_rate, buffer_size)) = config.encoding_max_rate.zip(config.encoding_buffer_size)
    {
        ensure!(
            supports_rate_control,
            "Encoding rate limits require MP4/MKV with libx264, libx265 or libaom-av1, MPEG-TS with libx264, or WebM with libvpx, libvpx-vp9 or libaom-av1"
        );
        ensure!(
            !(video_format.is_webm() || av1) || config.video_bitrate.is_some(),
            "WebM and AV1 encoding rate limits require a target video bitrate"
        );
        ensure!(
            (64_000..=200_000_000).contains(&max_rate)
                && (64_000..=1_000_000_000).contains(&buffer_size),
            "Encoding rate or buffer size is out of range"
        );
        ensure!(
            config.video_bitrate.is_none_or(|target| target <= max_rate),
            "Target video bitrate must not exceed encoding_max_rate"
        );
    }
    let hevc = video_format.is_hevc();
    ensure!(
        (hevc && config.audio_format.is_none()) || config.x265_preset.is_none(),
        "x265 preset requires H.265 MP4 or MKV with libx265"
    );
    if hevc {
        ensure!(
            !config.transparent && config.audio_format.is_none(),
            "H.265 requires opaque video"
        );
        ensure!(
            config.x264_preset.is_none(),
            "H.265 does not accept an x264 preset"
        );
    }
    ensure!(
        hevc || config.hevc_pixel_format.is_none(),
        "HEVC pixel format requires libx265"
    );
    ensure!(
        av1 || config.av1_pixel_format.is_none(),
        "AV1 pixel format requires libaom-av1"
    );
    if av1 {
        ensure!(
            !config.transparent && config.audio_format.is_none(),
            "AV1 requires opaque video"
        );
        ensure!(
            config.x264_preset.is_none(),
            "AV1 does not accept an x264 preset"
        );
    }
    let avc_chroma = config.avc_chroma_format;
    if avc_chroma.is_some() {
        ensure!(
            (video_format == VideoFormat::MatroskaAvc
                || (video_format == VideoFormat::Mp4 && suffix.eq_ignore_ascii_case("mp4")))
                && requested_encoder == "libx264"
                && !config.transparent
                && config.audio_format.is_none(),
            "H.264 4:2:2/4:4:4 requires opaque .mp4 or .mkv output and libx264"
        );
    }
    let pixel_format = if let Some(chroma) = avc_chroma {
        chroma.as_str()
    } else if hevc {
        config
            .hevc_pixel_format
            .unwrap_or(Yuv420PixelFormat::Eight)
            .as_str()
    } else if av1 {
        config
            .av1_pixel_format
            .unwrap_or(Yuv420PixelFormat::Eight)
            .as_str()
    } else {
        prores.map_or_else(
            || video_pixel_format(config.transparent),
            |p| p.pixel_format(config.transparent),
        )
    };
    let (min_crf, max_crf) = match video_format {
        VideoFormat::WebmVp8 => (4, 63),
        VideoFormat::WebmVp9
        | VideoFormat::Av1Mp4
        | VideoFormat::MatroskaAv1
        | VideoFormat::WebmAv1 => (0, 63),
        _ => (0, 51),
    };
    ensure!(
        config
            .crf
            .is_none_or(|value| (min_crf..=max_crf).contains(&value)),
        "CRF must be {min_crf}..{max_crf}"
    );
    if webm {
        ensure!(config.audio_format.is_none(), "WebM is a video output");
        ensure!(
            config.x264_preset.is_none(),
            "WebM output does not accept an x264 preset"
        );
    } else if !(hevc || av1) {
        ensure!(
            (config.crf.is_none() && config.x264_preset.is_none())
                || requested_encoder == "libx264",
            "CRF and x264 preset require the libx264 encoder"
        );
    }
    let audio_only = config.audio_format.is_some();
    ensure!(
        !is_gif || !config.enforce_audio_track,
        "GIF cannot contain an audio track"
    );
    if !config.chapters.is_empty() {
        ensure!(
            !audio_only
                && !is_gif
                && suffix.eq_ignore_ascii_case("mp4")
                && matches!(
                    video_format,
                    VideoFormat::Mp4 | VideoFormat::Hevc | VideoFormat::Av1Mp4
                ),
            "Chapters require MP4 video output"
        );
        mp4_chapters::validate(&config.chapters, config.frames)?;
    }
    if !config.metadata.is_empty() {
        ensure!(!is_gif && !audio_only, "Metadata requires video output");
        validate_metadata(&config.metadata)?;
    }
    let separate_format = if let Some(path) = &config.separate_audio_to {
        ensure!(
            !audio_only
                && !is_gif
                && config.audio_codec.is_none()
                && config.stills.is_none()
                && config.raw_frames.is_none(),
            "Separate audio requires a video render without embedded audio codec or image/raw side outputs"
        );
        ensure!(
            !path.starts_with(&config.out) && !config.out.starts_with(path),
            "Video and separate audio destinations cannot contain one another"
        );
        ensure_absent(path)?;
        let format = match path
            .extension()
            .and_then(|ext| ext.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str()
        {
            "wav" => audio_mux::AudioFormat::Wav,
            "mp3" => audio_mux::AudioFormat::Mp3,
            "aac" => audio_mux::AudioFormat::Aac,
            "m4a" => audio_mux::AudioFormat::M4a,
            _ => anyhow::bail!("Separate audio requires a WAV, MP3, AAC or M4A destination"),
        };
        if let Some(bitrate) = config.audio_bitrate {
            audio_mux::validate_bitrate(
                bitrate,
                Some(format),
                video_format.default_audio_codec(),
                false,
            )?;
        }
        Some(format)
    } else {
        None
    };
    let sample_rate = config.sample_rate.unwrap_or(SAMPLE_RATE);
    ensure!(
        matches!(sample_rate, 44_100 | SAMPLE_RATE) && (!is_gif || config.sample_rate.is_none()),
        "Sample rate must be 44100 or 48000 Hz and is not available for GIF"
    );
    if sample_rate != SAMPLE_RATE {
        let supported = separate_format.or(config.audio_format).is_some()
            || (matches!(
                video_format,
                VideoFormat::Mp4 | VideoFormat::Hevc | VideoFormat::Av1Mp4
            ) && config.audio_codec != Some(audio_mux::VideoAudioCodec::Pcm16))
            || (mov && config.audio_codec == Some(audio_mux::VideoAudioCodec::Aac));
        ensure!(
            supported,
            "44100 Hz requires AAC or MP3 output, or a standalone WAV"
        );
    }
    let mux_audio = MuxAudio::new(
        video_format,
        config.audio_format,
        config.audio_codec,
        if separate_format.is_some() {
            None
        } else {
            config.audio_bitrate
        },
        is_gif,
        !config.metadata.is_empty(),
        if separate_format.is_some() {
            SAMPLE_RATE
        } else {
            sample_rate
        },
    )?;
    ensure!(
        !config.transparent || ((webm || is_gif || mov) && !audio_only),
        "Transparent video output requires WebM, GIF or ProRes MOV"
    );
    ensure!(
        !audio_only || config.scale.is_none(),
        "Audio-only output does not accept scale"
    );
    ensure!(
        !audio_only || (config.stills.is_none() && config.raw_frames.is_none()),
        "Audio-only output cannot produce video frames"
    );
    if config.no_overwrite || separate_format.is_some() {
        ensure_absent(&config.out)?;
    }
    let end_frame = config
        .start_frame
        .checked_add(sampling.source_frames)
        .context("Render frame range exceeds the native timeline")?;
    let contiguous_range = config.start_frame..end_frame;
    let ranges = config
        .source_ranges
        .as_deref()
        .unwrap_or(std::slice::from_ref(&contiguous_range));
    let disjoint = config.source_ranges.is_some();
    if disjoint {
        ensure!(
            !is_gif
                && !ranges.is_empty()
                && ranges[0].start == config.start_frame
                && ranges.iter().all(|range| !range.is_empty())
                && ranges.windows(2).all(|pair| pair[0].end <= pair[1].start)
                && ranges
                    .iter()
                    .map(|range| u64::from(range.end - range.start))
                    .sum::<u64>()
                    == u64::from(config.frames),
            "Invalid source ranges"
        );
    }
    let timeline = audio_mux::AudioTimeline {
        ranges,
        dense: disjoint,
    };
    let source_end = ranges.last().context("Missing video source range")?.end;
    let checked_audio_path = |path: &Path| -> Result<PathBuf> {
        let original = fs::canonicalize(path).context("Audio WAV file unavailable")?;
        for destination in std::iter::once(&config.out).chain(config.raw_frames.iter()) {
            if let Ok(path) = fs::canonicalize(destination) {
                ensure!(path != original, "Output is the audio source");
            }
        }
        Ok(original)
    };
    let legacy_track = config.audio_wav.as_ref().map(|path| AudioTrackConfig {
        path: path.clone(),
        normalize: false,
        start_frame: 0,
        duration_frames: source_end,
        gain: 1.0,
        trim_samples: 0,
        fade_in_frames: 0,
        fade_out_frames: 0,
    });
    let mut soundtrack = audio_mux::Soundtracks::default();
    let mut decoded_sources = audio_mux::DecodedSources::default();
    for track in config.audio_tracks.iter().chain(legacy_track.iter()) {
        ensure!(
            track.duration_frames > 0
                && track
                    .start_frame
                    .checked_add(track.duration_frames)
                    .is_some()
                && (0.0..=8.0).contains(&track.gain)
                && track.fade_in_frames <= track.duration_frames
                && track.fade_out_frames <= track.duration_frames,
            "Invalid audio track range, gain, or fades"
        );
        let original = checked_audio_path(&track.path)?;
        let source = soundtrack.load_source(original, track.normalize, &mut decoded_sources)?;
        source.validate_trim(track.trim_samples)?;
        soundtrack.tracks.push(audio_mux::SoundTrack {
            source,
            start_frame: track.start_frame,
            duration_frames: track.duration_frames,
            gain: track.gain,
            trim_samples: track.trim_samples,
            fade_in_frames: track.fade_in_frames,
            fade_out_frames: track.fade_out_frames,
        });
    }
    soundtrack.validate_overlaps()?;

    let font_start = Instant::now();
    let mut layout = Layout::with_scale(
        config.width,
        config.height,
        config.scale.unwrap_or(1.0),
        config.base_url.clone(),
    )?;
    let (out_width, out_height) = layout.dimensions();
    if !audio_only {
        if let Some(profile) = prores {
            ensure!(
                profile.is_4444() || out_width.is_multiple_of(2),
                "ProRes 4:2:2 requires even width after scaling"
            );
        } else if let Some(chroma) = avc_chroma {
            ensure!(
                chroma == AvcChromaFormat::Full || out_width.is_multiple_of(2),
                "H.264 4:2:2 requires even width after scaling"
            );
        } else if !is_gif {
            ensure!(
                out_width.is_multiple_of(2) && out_height.is_multiple_of(2),
                "{} {pixel_format} requires even dimensions after scaling",
                video_format.video_codec()
            );
        }
        // Some libx265 builds are unstable for sub-64 dimensions; reject them
        // before launching the encoder rather than risking an incomplete export.
        ensure!(
            !hevc || (out_width >= 64 && out_height >= 64),
            "H.265 requires at least 64×64 after scaling"
        );
        for font in &config.fonts {
            layout.add_font(font)?;
        }
    }
    let font_registration_ms = font_start.elapsed().as_secs_f64() * 1000.0;
    let start = Instant::now();
    let mut backend = if audio_only {
        None
    } else {
        Some(Backend::new(config.renderer, out_width, out_height)?)
    };
    if matches!(&backend, Some(Backend::Cpu(_))) {
        layout.prefer_direct_video_frames();
    }
    let backend_name = backend.as_ref().map_or("audio", Backend::name).to_owned();
    eprintln!("Selected renderer: {backend_name}");
    let init_ms = start.elapsed().as_secs_f64() * 1000.0;
    let tools_start = Instant::now();
    let selected_encoder = if let Some(format) = config.audio_format {
        if format.needs_final_encode(sample_rate) {
            check_tool("ffmpeg")?;
            check_tool("ffprobe")?;
        }
        format.encoder().to_owned()
    } else if is_gif {
        "gif".to_owned()
    } else {
        video_preflight(
            || check_tool("ffmpeg"),
            || check_tool("ffprobe"),
            || {
                if video_format.is_webm() || mov || hevc || av1 || avc_chroma.is_some() {
                    ensure!(
                        encoder_works_for_pixel_format(requested_encoder, pixel_format)?,
                        "{} export needs FFmpeg with working {requested_encoder} {pixel_format} support",
                        if mov {
                            "ProRes"
                        } else if hevc {
                            "H.265"
                        } else if av1 {
                            "AV1"
                        } else if avc_chroma.is_some() {
                            "H.264"
                        } else {
                            "WebM"
                        }
                    );
                    Ok(requested_encoder.to_owned())
                } else {
                    choose_encoder(requested_encoder)
                }
            },
        )?
    };
    let tool_probe_ms = tools_start.elapsed().as_secs_f64() * 1000.0;
    eprintln!("Selected encoder: {selected_encoder}");
    if av1 {
        eprintln!(
            "AV1 preset: {}",
            config.av1_preset.unwrap_or_default().name()
        );
    }
    if let Some(parent) = config.out.parent() {
        fs::create_dir_all(parent)?;
    }
    // Same filesystem, output becomes visible only after encoding and verification.
    let extension = if audio_only {
        "wav"
    } else if is_gif {
        "gif"
    } else {
        video_format.extension()
    };
    let temporary = config
        .out
        .with_extension(format!("{}.partial.{extension}", std::process::id()));
    let _pending_output = (!audio_only).then(|| PendingOutput(temporary.clone()));
    let transport_output = config
        .out
        .with_extension(format!("{}.partial.ts", std::process::id()));
    let _pending_transport = transport.then(|| PendingOutput(transport_output.clone()));
    let _chapter_stage = if config.chapters.is_empty() {
        None
    } else {
        let path = chapter_stage_path(&config.out);
        let mut file = fs::File::create_new(&path).context("Could not stage MP4 chapters")?;
        let guard = PendingOutput(path);
        mp4_chapters::write(&mut file, &config.chapters, config.fps, config.frames)?;
        drop(file);
        Some(guard)
    };
    let mut encoder = if audio_only || is_gif {
        None
    } else {
        Some(spawn_video_encoder(
            &config,
            (out_width, out_height),
            &selected_encoder,
            &temporary,
            video_format,
            prores,
            pixel_format,
        )?)
    };
    {
        let mut gif = if let Some(timeline) = gif_timeline {
            Some(gif_animation::Animation::new(
                &temporary,
                (out_width, out_height),
                timeline,
                config.transparent,
                config.gif_loops,
            )?)
        } else {
            None
        };
        emit(json!({"ready":true,"backend":backend_name,"init_ms":init_ms}))?;
        let mut pixels = Vec::new();
        let mut raw_guard = None;
        let mut raw = if let Some(path) = &config.raw_frames {
            ensure!(
                path != &config.out,
                "Raw frames and video require different output paths"
            );
            let staging = path.with_extension(format!("{}.partial.rgba", std::process::id()));
            let file = fs::File::create_new(&staging)?;
            raw_guard = Some(PendingOutput(staging));
            Some(file)
        } else {
            None
        };
        let mut layout_ms = 0.0;
        let mut raster_ms = 0.0;
        let mut transfer_ms = 0.0;
        let mut gpu_phases = std::collections::BTreeMap::<&str, f64>::new();
        // Reuse the current output buffer in place, with no second raster allocation.
        let static_cache_enabled =
            backend_name == "cpu" && std::env::var("RENDRIX_STATIC_CACHE").as_deref() == Ok("1");
        let mut previous_static_html = None;
        let mut static_reuses = 0_u32;
        let mut encode_write_ms = 0.0;
        let audio_clock = CompositionClock::new(config.fps)?;
        let mut selected_frames = disjoint.then(|| timeline.frames(&audio_clock));
        let pcm_path = config
            .out
            .with_extension(format!("{}.partial.pcm", std::process::id()));
        let mut pcm_guard = None;
        let mut wav_stage = None;
        let mut separate_stage = if let Some(destination) = &config.separate_audio_to {
            if let Some(parent) = destination
                .parent()
                .filter(|path| !path.as_os_str().is_empty())
            {
                fs::create_dir_all(parent)?;
            }
            let stage =
                destination.with_extension(format!("{}.partial.sidecar.wav", std::process::id()));
            let file = fs::File::create_new(&stage)?;
            let guard = PendingOutput(stage);
            let samples = timeline.samples(&audio_clock);
            let mut writer = BufWriter::new(file);
            audio_mux::write_wav_header(&mut writer, samples)?;
            Some((guard, writer, samples))
        } else {
            None
        };
        let mut pcm = if audio_only {
            let samples = timeline.samples(&audio_clock);
            let file = fs::File::create_new(&temporary)?;
            wav_stage = Some((PendingOutput(temporary.clone()), samples));
            let mut writer = BufWriter::new(file);
            audio_mux::write_wav_header(&mut writer, samples)?;
            Some(writer)
        } else {
            None
        };

        for expected in 0..config.frames {
            let line = lines.next().context("Frame stream ended early")??;
            check_abort_record(&line)?;
            let frame: Frame = serde_json::from_str(&line)?;
            ensure!(
                frame.frame == expected,
                "Frame order mismatch: expected {expected}, received {}",
                frame.frame
            );
            let (composition_frame, cut_correction) = if let Some(frames) = selected_frames.as_mut()
            {
                frames
                    .next()
                    .context("Missing source frame for video range")?
            } else {
                (config.start_frame + expected * sampling.step, 0)
            };
            ensure!(
                !is_gif || frame.audio.is_empty(),
                "GIF output does not accept AudioClips"
            );
            ensure!(frame.audio.len() <= 64, "Too many active AudioClips");
            let sources = frame
                .audio
                .iter()
                .map(|clip| {
                    let path = clip
                        .path
                        .canonicalize()
                        .context("AudioClip source unavailable")?;
                    for destination in std::iter::once(&config.out).chain(config.raw_frames.iter())
                    {
                        if let Ok(destination) = destination.canonicalize() {
                            ensure!(destination != path, "Output is the audio source");
                        }
                    }
                    let (video_origin, video_end) = if clip.video_audio {
                        layout.video_audio_clock(
                            &path,
                            clip.repeat
                                .as_ref()
                                .is_some_and(|repeat| repeat.end.is_none()),
                        )?
                    } else {
                        (0, None)
                    };
                    let tempo = clip
                        .tempo
                        .as_ref()
                        .map(|tempo| {
                            ensure!(
                                clip.repeat
                                    .as_ref()
                                    .is_none_or(|repeat| repeat.rate.is_some()),
                                "Audio tempo loops require a rational playback rate"
                            );
                            audio_mux::Tempo::new(
                                tempo.rate,
                                clip.trim.samples()?,
                                tempo
                                    .end
                                    .as_ref()
                                    .map(AudioTrim::samples)
                                    .transpose()?
                                    .or(video_end.map(|end| end.samples()).transpose()?),
                                tempo.varispeed,
                                tempo.pitch.unwrap_or(1.0),
                            )
                        })
                        .transpose()?;
                    if clip.video_audio {
                        return Ok((
                            decoded_sources.load_video(
                                path,
                                video_origin,
                                clip.stream_index,
                                tempo,
                            )?,
                            None,
                            video_end,
                        ));
                    }
                    let stream = clip.stream_index.unwrap_or_default();
                    let source_length = if clip
                        .repeat
                        .as_ref()
                        .is_some_and(|repeat| repeat.rate.is_some() && repeat.end.is_none())
                    {
                        Some(decoded_sources.normalized_sample_count(&path, stream)?)
                    } else {
                        None
                    };
                    Ok((
                        Some(decoded_sources.load_normalized(path, stream, tempo)?),
                        source_length,
                        None,
                    ))
                })
                .collect::<Result<Vec<_>>>()?;
            if pcm.is_none()
                && separate_stage.is_none()
                && sources.iter().any(|(source, _, _)| source.is_some())
            {
                let samples = timeline.samples(&audio_clock);
                ensure!(
                    samples * 8 <= 512 * 1024 * 1024,
                    "AudioClip export exceeds 512 MiB PCM spool budget"
                );
                let spool = fs::File::create_new(&pcm_path)?;
                pcm_guard = Some(PendingOutput(pcm_path.clone()));
                let mut writer = BufWriter::new(spool);
                for (preceding, correction) in timeline.frames(&audio_clock).take(expected as usize)
                {
                    audio_mux::write_frame(
                        &mut writer,
                        &audio_clock,
                        preceding,
                        &mut soundtrack,
                        &[],
                        false,
                        correction,
                    )?;
                }
                pcm = Some(writer);
            }
            let pcm16 = audio_only || separate_stage.is_some();
            if let Some(writer) = separate_stage
                .as_mut()
                .map(|(_, writer, _)| writer)
                .or(pcm.as_mut())
            {
                let clips = frame
                    .audio
                    .iter()
                    .zip(&sources)
                    .filter_map(|(clip, (source, length, video_end))| {
                        source.as_ref().map(|source| (clip, source, *length, *video_end))
                    })
                    .filter(|(clip, source, _, _)| {
                        !clip.video_audio
                            || clip.tempo.is_some()
                            || clip
                                .trim
                                .samples()
                                .map_or(true, |trim| trim < source.sample_count())
                    })
                    .map(|(clip, source, source_length, video_end)| {
                        let mut repeat_frames = None;
                        let mut repeat_end = None;
                        if let Some(repeat) = &clip.repeat {
                            if clip.video_audio || repeat.rate.is_some() {
                                let rate = repeat.rate.as_ref();
                                if let Some(rate) = rate {
                                    ensure!(
                                        (1..=1_000_000).contains(&rate.numerator)
                                            && (1..=1_000_000).contains(&rate.denominator)
                                            && clip.tempo.as_ref().is_some_and(|tempo|
                                                tempo.rate == f64::from(rate.numerator) / f64::from(rate.denominator)
                                                && tempo.end.as_ref().map(|bound| (bound.numerator, bound.denominator))
                                                    == repeat.end.as_ref().map(|bound| (bound.numerator, bound.denominator))),
                                        "Audio loop and tempo must share speed and trim bounds"
                                    );
                                } else {
                                    ensure!(clip.tempo.is_none(), "Audio loop is missing its playback rate");
                                }
                                let (speed, scale) = rate.map_or((1, 1), |rate| {
                                    (u64::from(rate.numerator), u64::from(rate.denominator))
                                });
                                let duration = if let Some(end) = &repeat.end {
                                    ensure!(
                                        end.denominator == config.fps
                                            && clip.trim.denominator == config.fps
                                            && end.numerator > clip.trim.numerator,
                                        "Frame-based audio loop requires trim bounds in composition frames"
                                    );
                                    (u64::from(end.numerator - clip.trim.numerator) * scale, speed)
                                } else if let Some(end) = video_end {
                                    ensure!(clip.trim.denominator == config.fps, "Frame-based video audio trim requires composition frames");
                                    end.repeat_frames(clip.trim.numerator, config.fps, (speed, scale))?
                                } else {
                                    let end = source_length.context("Frame-based audio loop requires a trim end or a standalone source length")?;
                                    let remaining = end.checked_sub(clip.trim.samples()?)
                                        .filter(|&samples| samples > 0)
                                        .context("Audio trim is past the source")?;
                                    // Schedule restarts from the pre-tempo sample count: the
                                    // filter's output can run short at EOF.
                                    (u64::from(remaining) * u64::from(config.fps) * scale,
                                        u64::from(rendrix_engine::audio_pcm::SAMPLE_RATE) * speed)
                                };
                                repeat_frames = Some(duration);
                            } else {
                                repeat_end = Some(repeat.end.as_ref().map_or_else(
                                    || Ok(source.sample_count()),
                                    AudioTrim::samples,
                                )?);
                            }
                        }
                        Ok(Track {
                            source: TrackSource::Decoded(source),
                            frame_in_clip: clip.frame,
                            duration_frames: clip.duration,
                            trim_samples: if clip.tempo.is_some() {
                                0
                            } else {
                                clip.trim.samples()?
                            },
                            repeat_end,
                            repeat_frames,
                            gain: clip.gain,
                            fade_in_frames: clip.fade_in,
                            fade_out_frames: clip.fade_out,
                        })
                    })
                    .collect::<Result<Vec<_>>>()?;
                audio_mux::write_frame(
                    writer,
                    &audio_clock,
                    composition_frame,
                    &mut soundtrack,
                    &clips,
                    pcm16,
                    cut_correction,
                )?;
            }
            let Some(backend) = &mut backend else {
                ensure!(
                    !frame.artifact_thumbnail,
                    "A frame thumbnail requires visual output"
                );
                emit(json!({"frame":expected}))?;
                continue;
            };
            if previous_static_html.as_deref() == Some(frame.html.as_str()) {
                static_reuses += 1;
            } else {
                let t = Instant::now();
                let scene = layout.scene(
                    &frame.html,
                    f64::from(composition_frame) / f64::from(config.fps),
                )?;
                layout_ms += t.elapsed().as_secs_f64() * 1000.0;
                let timing = backend.render(scene, &mut pixels).with_context(|| {
                    format!(
                        "Frame {expected}: renderer failed; mid-render GPU recovery is not implemented"
                    )
                })?;
                raster_ms += timing.raster_ms;
                transfer_ms += timing.transfer_ms;
                // The encoders expect unassociated RGB; cache the converted frame only once.
                if config.transparent && backend.pixels_are_premultiplied() {
                    straighten_image_alpha(&mut pixels);
                }
                for (name, ms) in backend.take_profile() {
                    *gpu_phases.entry(name).or_default() += ms;
                }
                previous_static_html = (static_cache_enabled && static_html_eligible(&frame.html))
                    .then_some(frame.html);
            }
            ensure!(
                pixels.len() == out_width as usize * out_height as usize * 4,
                "Invalid RGBA frame length"
            );
            if let Some(dir) = &config.stills {
                fs::create_dir_all(dir)?;
                image::save_buffer(
                    dir.join(format!("{expected:05}.png")),
                    &pixels,
                    out_width,
                    out_height,
                    image::ColorType::Rgba8,
                )?;
            }
            if let Some(raw) = raw.as_mut() {
                raw.write_all(&pixels)?;
            }
            let t = Instant::now();
            if let Some(writer) = gif.as_mut() {
                writer.frame(expected, &pixels)?;
            } else {
                encoder
                    .as_mut()
                    .context("FFmpeg encoder unavailable")?
                    .write_frame(&pixels, expected)?;
            }
            encode_write_ms += t.elapsed().as_secs_f64() * 1000.0;
            let reply = json!({"frame":expected});
            if frame.artifact_thumbnail {
                let mut thumbnail = Vec::new();
                encode_still(
                    &mut thumbnail,
                    StillFormat::Png,
                    None,
                    &pixels,
                    (out_width, out_height),
                    &mut Vec::new(),
                )?;
                emit_image(reply, &thumbnail)?;
            } else {
                emit(reply)?;
            }
        }
        if let Some(line) = lines.next() {
            check_abort_record(&line?)?;
            anyhow::bail!("Unexpected data after final frame");
        }
        if let Some(((_guard, samples), format)) = wav_stage.zip(config.audio_format) {
            let expected_size = 44 + samples * 4;
            let mut writer = pcm.context("WAV output unavailable")?;
            writer.flush()?;
            drop(writer);
            ensure!(
                fs::metadata(&temporary)?.len() == expected_size,
                "Incorrect WAV sample count"
            );
            let probe = if format.needs_final_encode(sample_rate) {
                let path = config
                    .out
                    .with_extension(format!("{}.partial.audio", std::process::id()));
                drop(fs::File::create_new(&path)?);
                let _pending_audio = PendingOutput(path.clone());
                let metadata = format.encode(
                    &temporary,
                    &path,
                    samples,
                    config.audio_bitrate,
                    sample_rate,
                )?;
                publish_render(&path, &config)?;
                Some(metadata)
            } else {
                publish_render(&temporary, &config)?;
                None
            };
            return emit(json!({
                "complete":true,"backend":"audio","encoder":selected_encoder,
                "frames":config.frames,"sample_rate":sample_rate,"channels":2,
                "samples":(samples * u64::from(sample_rate)).div_ceil(u64::from(SAMPLE_RATE)),"probe":probe,
                "engine_ms":start.elapsed().as_secs_f64()*1000.0
            }));
        }
        let muxed = config
            .out
            .with_extension(format!("{}.partial.mux.{extension}", std::process::id()));
        let _pending_mux = PendingOutput(muxed.clone());
        let (final_stage, metadata, encode_drain_ms) = if let Some(writer) = gif {
            let t = Instant::now();
            writer.finish()?;
            let encode_drain_ms = t.elapsed().as_secs_f64() * 1000.0;
            let metadata = gif_animation::verify(
                &temporary,
                (out_width, out_height),
                gif_timeline.context("Missing GIF timeline")?,
                config.gif_loops,
            )?;
            (&temporary, metadata, encode_drain_ms)
        } else {
            let t = Instant::now();
            encoder
                .as_mut()
                .context("FFmpeg encoder unavailable")?
                .finish()?;
            let encode_drain_ms = t.elapsed().as_secs_f64() * 1000.0;
            let has_audio = separate_stage.is_none()
                && (config.enforce_audio_track || pcm.is_some() || !soundtrack.is_empty());
            let final_stage = if let Some(mut writer) = pcm {
                writer.flush()?;
                drop(writer);
                audio_mux::mux_pcm(
                    &executable("ffmpeg"),
                    &temporary,
                    &muxed,
                    mux_audio,
                    |pipe| {
                        io::copy(&mut fs::File::open(&pcm_path)?, pipe)?;
                        Ok(())
                    },
                )?;
                drop(pcm_guard);
                &muxed
            } else if has_audio {
                audio_mux::mux(
                    &executable("ffmpeg"),
                    &temporary,
                    &muxed,
                    &mut soundtrack,
                    config.fps,
                    timeline,
                    mux_audio,
                )?;
                &muxed
            } else {
                &temporary
            };
            let final_stage = if transport {
                let mut remux = Command::new(executable("ffmpeg"));
                remux
                    .args(["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i"])
                    .arg(final_stage)
                    .args([
                        "-map",
                        "0:v:0",
                        "-map",
                        "0:a:0?",
                        "-c",
                        "copy",
                        "-muxdelay",
                        "0",
                    ]);
                ensure!(
                    remux
                        .args(["-f", "mpegts"])
                        .arg(&transport_output)
                        .status()?
                        .success(),
                    "FFmpeg MPEG-TS remux failed"
                );
                pad_short_transport(&transport_output)?;
                &transport_output
            } else {
                final_stage
            };
            let probe = Command::new(executable("ffprobe"))
                .args([
                    "-v",
                    "error",
                    "-count_frames",
                    "-show_entries",
                    if video_format.is_matroska() {
                        "stream=codec_name,codec_type,pix_fmt,width,height,nb_read_frames,r_frame_rate,duration,sample_rate,channels,start_time:stream_tags=DURATION,alpha_mode:format=format_name"
                    } else if transport {
                        "stream=codec_name,codec_type,pix_fmt,width,height,nb_read_frames,r_frame_rate,duration,sample_rate,channels,start_time,time_base:format=format_name"
                    } else if mov || hevc || av1 || avc_chroma.is_some() {
                        "stream=codec_name,codec_type,codec_tag_string,pix_fmt,width,height,nb_read_frames,r_frame_rate,duration,sample_rate,channels,start_time:format_tags=major_brand"
                    } else {
                        "stream=codec_name,codec_type,width,height,nb_read_frames,r_frame_rate,duration,sample_rate,channels,start_time"
                    },
                    "-of",
                    "json",
                ])
                .args(if config.metadata.is_empty() {
                    &[][..]
                } else {
                    &["-show_entries", "format_tags"][..]
                })
                .args(if config.chapters.is_empty() {
                    &[][..]
                } else {
                    &["-show_entries", mp4_chapters::PROBE_ENTRIES][..]
                })
                .args(if rec709 {
                    &["-show_entries", "stream=color_range,color_space,color_transfer,color_primaries"][..]
                } else {
                    &[][..]
                })
                .arg(final_stage)
                .output()?;
            ensure!(
                probe.status.success(),
                "ffprobe failed: {}",
                String::from_utf8_lossy(&probe.stderr)
            );
            let metadata: serde_json::Value = serde_json::from_slice(&probe.stdout)?;
            if !config.metadata.is_empty() {
                let tags = metadata["format"]["tags"]
                    .as_object()
                    .context("Output container dropped its metadata")?;
                for (key, value) in &config.metadata {
                    ensure!(
                        tags.iter().any(|(name, found)| {
                            name.eq_ignore_ascii_case(key) && found.as_str() == Some(value.as_str())
                        }),
                        "Output container did not preserve metadata key {key}"
                    );
                }
            }
            let tracks = metadata["streams"]
                .as_array()
                .context("ffprobe returned no stream list")?;
            let filtered;
            let streams = if config.chapters.is_empty() {
                tracks.as_slice()
            } else {
                mp4_chapters::verify(
                    &metadata["chapters"],
                    &config.chapters,
                    config.fps,
                    config.frames,
                )?;
                // FFmpeg may expose the generated chapter atom as a text/data stream.
                filtered = tracks
                    .iter()
                    .filter(|stream| !mp4_chapters::is_chapter_track(stream))
                    .cloned()
                    .collect::<Vec<_>>();
                filtered.as_slice()
            };
            ensure!(
                streams.len() == if has_audio { 2 } else { 1 },
                "Unexpected stream count: {metadata}"
            );
            let stream = &streams[0];
            if rec709 {
                ensure!(
                    stream["color_range"] == "tv"
                        && stream["color_space"] == "bt709"
                        && stream["color_transfer"] == "bt709"
                        && stream["color_primaries"] == "bt709",
                    "Output did not preserve limited-range BT.709 video: {metadata}"
                );
            }
            if transport {
                verify_transport(
                    &metadata,
                    stream,
                    has_audio,
                    config.frames,
                    config.fps,
                    sample_rate,
                )?;
            } else if has_audio {
                audio_mux::verify(
                    &streams[1],
                    config.frames as f64 / config.fps as f64,
                    mux_audio,
                )?;
            }
            ensure!(
                stream["codec_type"] == "video"
                    && stream["codec_name"] == video_format.video_codec()
                    && stream["width"] == out_width
                    && stream["height"] == out_height,
                "Unexpected output format: {metadata}"
            );
            ensure!(
                stream["nb_read_frames"]
                    .as_str()
                    .and_then(|s| s.parse::<u32>().ok())
                    == Some(config.frames),
                "Incorrect frame count: {metadata}"
            );
            ensure!(
                transport || stream["r_frame_rate"].as_str() == Some(&format!("{}/1", config.fps)),
                "Incorrect frame rate: {metadata}"
            );
            ensure!(
                !config.transparent
                    || !video_format.is_webm()
                    || stream["tags"].as_object().is_some_and(|tags| {
                        tags.iter().any(|(key, value)| {
                            key.eq_ignore_ascii_case("alpha_mode") && value == "1"
                        })
                    }),
                "Transparent WebM is missing the alpha flag: {metadata}"
            );
            if let Some(profile) = prores {
                let expected_prefix = if config.transparent {
                    "yuva444p"
                } else if profile.is_4444() {
                    "yuv444p"
                } else {
                    "yuv422p"
                };
                ensure!(
                    metadata["format"]["tags"]["major_brand"] == "qt  "
                        && stream["codec_tag_string"] == profile.tag()
                        && stream["pix_fmt"]
                            .as_str()
                            .is_some_and(|format| format.starts_with(expected_prefix)),
                    "Incorrect ProRes MOV profile or pixel format: {metadata}"
                );
            }
            if hevc {
                ensure!(
                    (mkv || stream["codec_tag_string"] == "hvc1")
                        && stream["pix_fmt"] == pixel_format,
                    "Incorrect H.265 video tag or pixel format: {metadata}"
                );
            }
            if av1 {
                ensure!(
                    (video_format != VideoFormat::Av1Mp4 || stream["codec_tag_string"] == "av01")
                        && stream["pix_fmt"] == pixel_format,
                    "Incorrect AV1 video tag or pixel format: {metadata}"
                );
            }
            if avc_chroma.is_some() && !mkv {
                ensure!(
                    stream["codec_tag_string"] == "avc1" && stream["pix_fmt"] == pixel_format,
                    "Incorrect H.264 MP4 video tag or pixel format: {metadata}"
                );
            }
            if !transport {
                let (duration, duration_margin) = if video_format.is_matroska() {
                    let container = if mkv { "matroska" } else { "webm" };
                    ensure!(
                        metadata["format"]["format_name"]
                            .as_str()
                            .is_some_and(|names| names.split(',').any(|name| name == container)),
                        "Unexpected {container} container: {metadata}"
                    );
                    if mkv {
                        ensure!(
                            stream["pix_fmt"] == pixel_format,
                            "Unexpected MKV pixel format; expected {pixel_format}: {metadata}"
                        );
                    }
                    (audio_mux::matroska_duration(stream)?, 0.002)
                } else {
                    (
                        stream["duration"]
                            .as_str()
                            .context("Missing duration")?
                            .parse::<f64>()?,
                        0.001,
                    )
                };
                ensure!(
                    (duration - config.frames as f64 / config.fps as f64).abs() < duration_margin,
                    "Incorrect duration: {duration}"
                );
            }
            (final_stage, metadata, encode_drain_ms)
        };
        drop(raw);
        if let Some((staging, destination)) = raw_guard.as_ref().zip(config.raw_frames.as_ref()) {
            fs::rename(&staging.0, destination).context("Could not publish raw frames")?;
        }
        if let Some(((stage, mut writer, samples), (destination, format))) =
            separate_stage.zip(config.separate_audio_to.as_ref().zip(separate_format))
        {
            writer.flush()?;
            drop(writer);
            ensure!(
                fs::metadata(&stage.0)?.len() == 44 + samples * 4,
                "Incorrect WAV sample count"
            );
            let mut encoded = None;
            if format.needs_final_encode(sample_rate) {
                let path = destination
                    .with_extension(format!("{}.partial.sidecar.audio", std::process::id()));
                drop(fs::File::create_new(&path)?);
                let pending = PendingOutput(path);
                format.encode(
                    &stage.0,
                    &pending.0,
                    samples,
                    config.audio_bitrate,
                    sample_rate,
                )?;
                encoded = Some(pending);
            }
            let source = encoded.as_ref().unwrap_or(&stage);
            // Never overwrite either member of a pair. Publish only verified stages.
            fs::hard_link(&source.0, destination)
                .context("Could not publish separate audio without overwriting")?;
            if let Err(error) = fs::hard_link(final_stage, &config.out) {
                fs::remove_file(destination)
                    .context("Could not roll back separate audio after video publication failed")?;
                return Err(error).context("Could not publish video without overwriting");
            }
        } else {
            publish_render(final_stage, &config)?;
        }
        emit(
            json!({"complete":true,"backend":backend_name,"encoder":selected_encoder,"frames":config.frames,"init_ms":init_ms,"layout_ms":layout_ms,"startup_profile":{"font_registration_ms":font_registration_ms,"tool_encoder_probe_ms":tool_probe_ms},"layout_profile":layout.profile(),"resource_cache":layout.cache_stats(),"static_cache":{"enabled":static_cache_enabled,"reuses":static_reuses},"media":layout.media_stats(),"raster_ms":raster_ms,"transfer_ms":transfer_ms,"gpu_profile":gpu_phases,"encode_write_ms":encode_write_ms,"encode_drain_ms":encode_drain_ms,"engine_ms":start.elapsed().as_secs_f64()*1000.0,"probe":metadata}),
        )?;
        Ok(())
    }
}

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Av1Preset {
    Quality,
    #[default]
    Balanced,
    Draft,
}

impl Av1Preset {
    fn name(self) -> &'static str {
        match self {
            Self::Quality => "quality",
            Self::Balanced => "balanced",
            Self::Draft => "draft",
        }
    }

    fn apply(self, command: &mut Command) {
        match self {
            Self::Quality => command.args(["-cpu-used", "5"]),
            Self::Balanced => command.args(["-cpu-used", "6"]),
            // GOOD usage clamps faster cpu-used values to 6. Use the distinct
            // realtime encoder mode only when a draft is explicitly requested.
            Self::Draft => command.args([
                "-usage",
                "realtime",
                "-cpu-used",
                "8",
                "-lag-in-frames",
                "0",
            ]),
        };
    }
}

#[derive(Clone, Copy, Deserialize)]
enum Yuv420PixelFormat {
    #[serde(rename = "yuv420p")]
    Eight,
    #[serde(rename = "yuv420p10le")]
    Ten,
}

impl Yuv420PixelFormat {
    fn as_str(self) -> &'static str {
        match self {
            Self::Eight => "yuv420p",
            Self::Ten => "yuv420p10le",
        }
    }
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
enum AvcChromaFormat {
    #[serde(rename = "yuv422p")]
    Half,
    #[serde(rename = "yuv444p")]
    Full,
}

impl AvcChromaFormat {
    fn as_str(self) -> &'static str {
        match self {
            Self::Half => "yuv422p",
            Self::Full => "yuv444p",
        }
    }
}

fn validate_metadata(tags: &BTreeMap<String, String>) -> Result<()> {
    let mut keys = [
        "encoder",
        "major_brand",
        "minor_version",
        "compatible_brands",
        "duration",
        "creation_time",
    ]
    .map(str::to_owned)
    .into_iter()
    .collect::<HashSet<_>>();
    for (key, value) in tags {
        ensure!(
            key.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
                && key.len() <= 64
                && key
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
                && keys.insert(key.to_ascii_lowercase()),
            "Invalid, reserved or duplicate metadata key: {key}"
        );
        ensure!(
            !value.is_empty() && !value.contains('\0'),
            "Metadata value for {key} must be nonempty text without NUL"
        );
    }
    Ok(())
}

/// Very short exports can look like MPEG-PS to autodetection. Add standard
/// TS null packets only to bring a sub-12-packet file up to probe size.
fn pad_short_transport(path: &Path) -> Result<()> {
    const PACKET_BYTES: u64 = 188;
    const MIN_PACKETS: u64 = 12;
    let bytes = fs::metadata(path)?.len();
    ensure!(
        bytes > 0 && bytes.is_multiple_of(PACKET_BYTES),
        "MPEG-TS output is not aligned to 188-byte packets"
    );
    let count = bytes / PACKET_BYTES;
    if count < MIN_PACKETS {
        let mut file = fs::OpenOptions::new().append(true).open(path)?;
        let mut null_packet = [0xff; PACKET_BYTES as usize];
        null_packet[..4].copy_from_slice(&[0x47, 0x1f, 0xff, 0x10]);
        for _ in count..MIN_PACKETS {
            file.write_all(&null_packet)?;
        }
    }
    Ok(())
}

/// TS uses a 90 kHz clock and has no MP4-style AAC edit list to hide priming.
fn verify_transport(
    probe: &serde_json::Value,
    video: &serde_json::Value,
    has_audio: bool,
    frames: u32,
    fps: u32,
    sample_rate: u32,
) -> Result<()> {
    let seconds = |stream: &serde_json::Value, key: &str| -> Result<f64> {
        let value = stream[key]
            .as_str()
            .context("Missing MPEG-TS clock value")?
            .parse::<f64>()?;
        ensure!(value.is_finite(), "Nonfinite MPEG-TS clock value");
        Ok(value)
    };
    ensure!(
        probe["format"]["format_name"] == "mpegts"
            && video["time_base"] == "1/90000"
            && video["pix_fmt"] == "yuv420p",
        "Expected 90 kHz MPEG-TS with yuv420p video: {probe}"
    );
    let frame = 1.0 / f64::from(fps);
    let duration = f64::from(frames) * frame;
    let start = seconds(video, "start_time")?;
    let reported = seconds(video, "duration")?;
    // With fewer than three video frames FFprobe can report the H.264 field
    // rate and a half-frame duration for the last packet.
    let tick_margin = 3.0 / 90_000.0;
    ensure!(
        start >= -tick_margin
            && start <= (2.0 * frame).max(1024.0 / f64::from(sample_rate)) + tick_margin
            && ((reported - duration).abs() <= tick_margin
                || (frames < 3 && (reported - duration + frame / 2.0).abs() <= tick_margin)),
        "Incorrect MPEG-TS video timing: start {start}, duration {reported}, expected {duration}"
    );
    if has_audio {
        let audio = &probe["streams"][1];
        let packet = 1024.0 / f64::from(sample_rate);
        let audio_start = seconds(audio, "start_time")?;
        let audio_duration = seconds(audio, "duration")?;
        ensure!(
            audio["codec_type"] == "audio"
                && audio["codec_name"] == "aac"
                && audio["time_base"] == "1/90000"
                && audio["sample_rate"]
                    .as_str()
                    .and_then(|value| value.parse::<u32>().ok())
                    == Some(sample_rate)
                && audio["channels"] == 2
                && (start - audio_start - packet).abs() <= tick_margin
                && audio_duration >= duration - tick_margin
                && audio_duration <= duration + 2.0 * packet + tick_margin,
            "Incorrect MPEG-TS AAC timing or format: {audio}"
        );
    }
    Ok(())
}

fn video_pixel_format(transparent: bool) -> &'static str {
    if transparent { "yuva420p" } else { "yuv420p" }
}

fn chapter_stage_path(out: &Path) -> PathBuf {
    out.with_extension(format!("{}.partial.ffmeta", std::process::id()))
}

fn spawn_video_encoder(
    config: &Config,
    (width, height): (u32, u32),
    selected_encoder: &str,
    temporary: &Path,
    format: VideoFormat,
    prores: Option<ProResProfile>,
    pixel_format: &str,
) -> Result<VideoEncoder> {
    let mut command = Command::new(executable("ffmpeg"));
    command.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "rawvideo",
        "-pixel_format",
        "rgba",
        "-video_size",
        &format!("{width}x{height}"),
        "-framerate",
        &config.fps.to_string(),
        "-i",
        "pipe:0",
    ]);
    if !config.chapters.is_empty() {
        command
            .args(["-f", "ffmetadata", "-i"])
            .arg(chapter_stage_path(&config.out))
            .args([
                "-map",
                "0:v:0",
                "-map_metadata",
                "0:g",
                "-map_chapters",
                "1",
            ]);
    }
    command.args([
        "-an",
        "-c:v",
        selected_encoder,
        "-pix_fmt",
        pixel_format,
        "-threads",
        "2",
    ]);
    if let Some(VideoColorSpace::Rec709) = config.color_space {
        // Convert the RGB code values to limited-range Rec.709 Y'CbCr;
        // setting stream metadata alone would leave BT.601 coefficients.
        // Set frame metadata too, because the scale filter can reset it.
        command.args([
            "-vf",
            "scale=in_range=full:out_range=limited:out_color_matrix=bt709,setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709",
            "-colorspace",
            "bt709",
            "-color_primaries",
            "bt709",
            "-color_trc",
            "bt709",
            "-color_range",
            "tv",
        ]);
    }
    if format.is_webm() && !format.is_av1() {
        if let Some(bitrate) = config.video_bitrate {
            command.args(["-b:v", &bitrate.to_string()]);
        } else {
            let default_crf = if format == VideoFormat::WebmVp8 {
                9
            } else {
                28
            };
            command.args([
                "-b:v",
                "0",
                "-crf",
                &config.crf.unwrap_or(default_crf).to_string(),
            ]);
        }
        command.args(["-deadline", "good", "-cpu-used", "4"]);
        if format == VideoFormat::WebmVp8 {
            // libvpx rejects alpha combined with alternate reference frames in VP8.
            command.args(["-auto-alt-ref", "0"]);
        } else {
            command.args(["-row-mt", "1"]);
        }
    } else if !format.is_matroska() {
        command.args([
            "-movflags",
            if config.metadata.is_empty() {
                "+faststart"
            } else {
                "+faststart+use_metadata_tags"
            },
        ]);
    }
    if let Some((max_rate, buffer_size)) = config.encoding_max_rate.zip(config.encoding_buffer_size)
    {
        command.args([
            "-maxrate",
            &max_rate.to_string(),
            "-bufsize",
            &buffer_size.to_string(),
        ]);
    }
    if let Some(gop) = config.gop_size {
        command.args(["-g", &gop.to_string()]);
    }
    for (key, value) in &config.metadata {
        command.args(["-metadata", &format!("{key}={value}")]);
    }
    if let Some(profile) = prores {
        command.args(["-profile:v", profile.index(), "-f", "mov"]);
        if let Some(bits) = config.prores_bits_per_macroblock {
            command.args(["-bits_per_mb", &bits.to_string()]);
        }
    }
    if format.is_av1() {
        if format == VideoFormat::Av1Mp4 {
            command.args(["-tag:v", "av01"]);
        }
        config.av1_preset.unwrap_or_default().apply(&mut command);
        command.args(["-row-mt", "1"]);
        if let Some(bitrate) = config.video_bitrate {
            command.args(["-b:v", &bitrate.to_string()]);
        } else {
            command.args(["-b:v", "0", "-crf", &config.crf.unwrap_or(30).to_string()]);
        }
    }
    if format == VideoFormat::Hevc {
        command.args(["-tag:v", "hvc1"]);
    }
    if format.is_hevc() {
        command.args([
            "-preset",
            config
                .x265_preset
                .unwrap_or(SoftwareH26xPreset::Veryfast)
                .as_str(),
            "-x265-params",
            "pools=none:frame-threads=2:log-level=error",
        ]);
    }
    if selected_encoder == "libx264" {
        command.args([
            "-preset",
            config
                .x264_preset
                .unwrap_or(SoftwareH26xPreset::Veryfast)
                .as_str(),
        ]);
    }
    if selected_encoder == "libx264" || format.is_hevc() {
        if let Some(bitrate) = config.video_bitrate {
            command.args(["-b:v", &bitrate.to_string()]);
        } else {
            let default_crf = if format.is_hevc() { 23 } else { 18 };
            command.args(["-crf", &config.crf.unwrap_or(default_crf).to_string()]);
        }
    }
    VideoEncoder::start(command.arg(temporary), selected_encoder)
}

fn ensure_absent(path: &Path) -> Result<()> {
    match fs::symlink_metadata(path) {
        Ok(_) => anyhow::bail!("Output already exists: {}", path.display()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error).context("Could not inspect render destination"),
    }
}

fn publish_render(final_stage: &Path, config: &Config) -> Result<()> {
    if config.no_overwrite {
        fs::hard_link(final_stage, &config.out).with_context(|| {
            format!(
                "Could not publish {} without overwriting",
                config.out.display()
            )
        })?;
    } else {
        fs::rename(final_stage, &config.out).with_context(|| {
            format!(
                "Could not replace output {}; close programs holding it open",
                config.out.display()
            )
        })?;
    }
    Ok(())
}

#[cfg(test)]
mod video_preflight_tests {
    use super::*;

    #[test]
    fn successful_preflight_returns_the_selected_encoder() {
        let result = video_preflight(|| Ok(()), || Ok(()), || Ok("libx264"));
        assert_eq!(result.unwrap(), "libx264");
    }

    #[test]
    fn preflight_prioritizes_tool_failures_before_encoder_errors() {
        fn failed() -> Result<&'static str> {
            anyhow::bail!("encoder failed")
        }
        let first = video_preflight(
            || anyhow::bail!("FFmpeg missing"),
            || anyhow::bail!("ffprobe missing"),
            failed,
        );
        assert_eq!(first.unwrap_err().to_string(), "FFmpeg missing");
        let second = video_preflight(|| Ok(()), || anyhow::bail!("ffprobe missing"), failed);
        assert_eq!(second.unwrap_err().to_string(), "ffprobe missing");
        let last = video_preflight(|| Ok(()), || Ok(()), failed);
        assert_eq!(last.unwrap_err().to_string(), "encoder failed");
    }
}

#[cfg(test)]
mod still_destination_tests {
    use super::*;

    #[test]
    fn non_overwriting_still_preserves_a_destination_created_during_encoding() -> Result<()> {
        struct TestDir(PathBuf);
        impl Drop for TestDir {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }
        let id = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_nanos();
        let path = std::env::temp_dir().join(format!("rendrix-still-{}-{id}", std::process::id()));
        fs::create_dir(&path)?;
        let dir = TestDir(path);
        let out = dir.0.join("frame.png");
        ensure_absent(&out)?;
        let result = write_still(&out, StillFormat::Png, true, |file| {
            file.write_all(b"completed still")?;
            fs::write(&out, b"winner")?;
            Ok(())
        });
        assert!(format!("{:#}", result.unwrap_err()).contains("without overwriting"));
        assert_eq!(fs::read(&out)?, b"winner");
        assert_eq!(fs::read_dir(&dir.0)?.count(), 1);
        Ok(())
    }
}

#[cfg(test)]
mod static_cache_tests {
    use super::*;

    #[test]
    fn static_cache_accepts_only_embedded_still_image_sources() {
        let url = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jvO0AAAAASUVORK5CYII=";
        let jpeg = "data:image/jpeg;base64,/9j//9k=";
        assert!(static_html_eligible(&format!(
            "<div><img style='width:20px' src='{url}'/><img src=\"{jpeg}\"></div>"
        )));
        for html in [
            format!("<img src='{url}' src='changed.png'/>"),
            format!("<img src='{url}' srcset='other.png 2x'/>"),
            format!("<img src='{url}' style='background:url(other.png)'/>"),
            format!("<img src='{url}' onload='javascript:test()'/>"),
            format!("<img src='{url}'/><link href='styles.css'>"),
            format!("<img src='{url}'/><img src='other.png'>"),
            format!("<img src={url}>"),
            format!("<img src='{url}url#suffix'>"),
            "<img src='data:image/png;base64,R0lGODlh'>".to_owned(),
        ] {
            assert!(!static_html_eligible(&html), "{html}");
        }
        let (mut bytes, _) = data_url::DataUrl::process(url)
            .unwrap()
            .decode_to_vec()
            .unwrap();
        assert!(still_png(&bytes));
        bytes.splice(
            33..33,
            b"\0\0\0\x08acTL\0\0\0\x02\0\0\0\0\0\0\0\0".iter().copied(),
        );
        assert!(!still_png(&bytes));
    }

    #[test]
    fn static_cache_excludes_resources_and_time_dependent_css() {
        assert!(static_html_eligible("<div style='color:red'>日本語</div>"));
        assert!(static_html_eligible(
            "<!doctype html><div><svg viewBox='0 0 24 24'><g><path d='M0 0L6 6'/></g></svg></div>"
        ));
        for html in [
            "<IMG src=x>",
            "<svg><animate attributeName='x' dur='1s'/></svg>",
            "<svg><set attributeName='x' to='3'/></svg>",
            "<svg><foreignObject><div>HTML</div></foreignObject></svg>",
            "<svg><image width='24'/></svg>",
            "<svg><use href='#shape'/></svg>",
            "<svg><path fill='url(#gradient)'/></svg>",
            "<svg><x-unknown/></svg>",
            "<svg><path:other/></svg>",
            "<style>@keyframes move {}</style>",
            "<style>div { animation: move 1s }</style>",
            r"<div style='background:u\72l(x)'>",
            "<div style='background:u&#114;l(x)'>",
        ] {
            assert!(!static_html_eligible(html), "{html}");
        }
        assert!(!static_html_eligible(
            &"x".repeat(MAX_STATIC_HTML_BYTES + 1)
        ));
    }
}
