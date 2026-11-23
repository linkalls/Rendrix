use anyhow::{Context, Result, ensure};
use rendrix_engine::{Backend, Layout, Mode};
use serde::Deserialize;
use serde_json::json;
use std::{
    fs,
    io::{self, BufRead, Write},
    path::PathBuf,
    process::{Command, Stdio},
    time::Instant,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    width: u32,
    height: u32,
    fps: u32,
    frames: u32,
    #[serde(default)]
    start_frame: u32,
    renderer: Mode,
    out: PathBuf,
    base_url: String,
    #[serde(default)]
    stills: Option<PathBuf>,
    #[serde(default)]
    raw_frames: Option<PathBuf>,
    #[serde(default = "default_encoder")]
    encoder: String,
    #[serde(default)]
    fonts: Vec<PathBuf>,
    #[serde(default = "default_overwrite")]
    overwrite: bool,
}
fn default_overwrite() -> bool {
    true
}
fn default_encoder() -> String {
    "libx264".into()
}

fn executable(name: &str) -> std::ffi::OsString {
    std::env::var_os(format!("RENDRIX_{}", name.to_uppercase())).unwrap_or_else(|| name.into())
}

fn check_tool(name: &str) -> Result<()> {
    ensure!(
        Command::new(executable(name))
            .arg("-version")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .with_context(|| format!(
                "{name} is required; install it on PATH or set RENDRIX_{}",
                name.to_uppercase()
            ))?
            .success(),
        "{name} -version failed"
    );
    Ok(())
}

// A compiled encoder listing alone does not prove that its driver can encode.
fn encoder_works(name: &str) -> Result<bool> {
    Ok(Command::new(executable("ffmpeg"))
        .args([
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
            "yuv420p",
            "-f",
            "null",
            "-",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()?
        .success())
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

struct Encoder(std::process::Child);
impl std::ops::Deref for Encoder {
    type Target = std::process::Child;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}
impl std::ops::DerefMut for Encoder {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.0
    }
}
impl Drop for Encoder {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Frame {
    frame: u32,
    html: String,
    #[serde(default)]
    audio: Vec<rendrix_engine::audio::AudioRequest>,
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
fn main() {
    if let Err(error) = run() {
        eprintln!("Rendrix failed: {error:#}");
        std::process::exit(1);
    }
}
fn run() -> Result<()> {
    if std::env::args().nth(1).as_deref() == Some("doctor") {
        check_tool("ffmpeg")?;
        check_tool("ffprobe")?;
        let encoders = Command::new(executable("ffmpeg"))
            .args(["-hide_banner", "-encoders"])
            .output()?;
        ensure!(
            encoders.status.success(),
            "FFmpeg encoder enumeration failed"
        );
        let mut encode_probes = serde_json::Map::new();
        for name in ["libx264", "h264_amf", "h264_nvenc", "h264_qsv"] {
            encode_probes.insert(name.into(), json!(encoder_works(name)?));
        }
        return emit(json!({"gpu_compiled":cfg!(feature="gpu"),
            "adapters":rendrix_engine::gpu_adapters()?,
            "encode_probes_128x128":encode_probes,
            "ffmpeg":executable("ffmpeg").to_string_lossy(),"ffprobe":executable("ffprobe").to_string_lossy(),
            "encoders":String::from_utf8_lossy(&encoders.stdout).lines()
                .filter(|line| ["libx264","h264_amf","h264_nvenc","h264_qsv"].iter().any(|name| line.contains(name)))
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
        config.width.is_multiple_of(2) && config.height.is_multiple_of(2),
        "H.264 yuv420p requires even dimensions"
    );
    let font_start = Instant::now();
    let mut layout = Layout::new(config.width, config.height, config.base_url.clone())?;
    for font in &config.fonts {
        layout.add_font(font)?;
    }
    let font_registration_ms = font_start.elapsed().as_secs_f64() * 1000.0;
    let start = Instant::now();
    let mut backend = Backend::new(config.renderer, config.width, config.height)?;
    eprintln!("Selected renderer: {}", backend.name());
    let init_ms = start.elapsed().as_secs_f64() * 1000.0;
    let tools_start = Instant::now();
    check_tool("ffmpeg")?;
    check_tool("ffprobe")?;
    let selected_encoder = choose_encoder(&config.encoder)?;
    let tool_probe_ms = tools_start.elapsed().as_secs_f64() * 1000.0;
    eprintln!("Selected encoder: {selected_encoder} (codec h264)");
    if let Some(parent) = config.out.parent() {
        fs::create_dir_all(parent)?;
    }
    // Same filesystem, output becomes visible only after encoding and verification.
    let temporary = config
        .out
        .with_extension(format!("{}.partial.mp4", std::process::id()));
    let _pending_output = PendingOutput(temporary.clone());
    let muxed = config
        .out
        .with_extension(format!("{}.mux.partial.mp4", std::process::id()));
    let _pending_mux = PendingOutput(muxed.clone());
    let mut audio = rendrix_engine::audio::Mixer::new(
        &config.base_url,
        temporary.with_extension("audio.f32"),
        config.start_frame,
    )?;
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
        &format!("{}x{}", config.width, config.height),
        "-framerate",
        &config.fps.to_string(),
        "-i",
        "pipe:0",
        "-an",
        "-c:v",
        &selected_encoder,
        "-pix_fmt",
        "yuv420p",
        "-threads",
        "2",
        "-movflags",
        "+faststart",
    ]);
    if selected_encoder == "libx264" {
        command.args(["-preset", "veryfast", "-crf", "18"]);
    }
    let mut encoder = Encoder(
        command
            .arg(&temporary)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::inherit())
            .spawn()
            .context("Could not start FFmpeg")?,
    );
    let render_result = (|| -> Result<()> {
        let mut pipe = encoder.stdin.take().context("FFmpeg stdin unavailable")?;
        emit(
            json!({"ready":true,"backend":backend.name(),"init_ms":init_ms,"encoder_pid":encoder.id()}),
        )?;
        let mut pixels = Vec::new();
        let mut raw = config
            .raw_frames
            .as_ref()
            .map(fs::File::create)
            .transpose()?;
        let mut layout_ms = 0.0;
        let mut raster_ms = 0.0;
        let mut transfer_ms = 0.0;
        // Only one previous static frame is retained. At 4K the extra RGBA
        // allocation is deliberately skipped; rendering still works normally.
        const MAX_RASTER_CACHE_BYTES: usize = 16 * 1024 * 1024;
        let mut previous_static_rgba: Option<Vec<u8>> = None;
        // Strict GPU diagnostics must actually replay identical recordings.
        // Never let the RGBA fast path hide a nondeterministic GPU result.
        let strict_gpu_diagnostic = backend.name() != "cpu"
            && std::env::var("RENDRIX_GPU_VERIFY_REPLAYS")
                .ok()
                .is_some_and(|value| value != "0");
        let mut raster_reuses = 0_u64;
        let mut raster_cache_fills = 0_u64;
        let mut raster_reuse_ms = 0.0;
        let mut gpu_phases = std::collections::BTreeMap::<&str, f64>::new();
        let mut encode_write_ms = 0.0;
        for expected in 0..config.frames {
            let frame: Frame =
                serde_json::from_str(&lines.next().context("Frame stream ended early")??)?;
            ensure!(
                frame.frame == expected,
                "Frame order mismatch: expected {expected}, received {}",
                frame.frame
            );
            audio.frame(expected, config.fps, &frame.audio)?;
            let t = Instant::now();
            let build =
                layout.scene_with_cache(&frame.html, expected as f64 / config.fps as f64)?;
            layout_ms += t.elapsed().as_secs_f64() * 1000.0;
            let cached_pixels = if build.cache_hit && !strict_gpu_diagnostic {
                previous_static_rgba.as_ref()
            } else {
                None
            };
            if let Some(cached) = cached_pixels {
                let reuse = Instant::now();
                pixels.clone_from(cached);
                raster_reuse_ms += reuse.elapsed().as_secs_f64() * 1000.0;
                raster_reuses += 1;
            } else {
                let timing = backend.render(build.scene, &mut pixels).with_context(|| {
                    format!(
                        "Frame {expected}: renderer failed; mid-render GPU recovery is not implemented"
                    )
                })?;
                raster_ms += timing.raster_ms;
                transfer_ms += timing.transfer_ms;
                // The scene cache and RGBA cache share the exact HTML identity.
                // We only retain pixels after a successful native render.
                previous_static_rgba = if !strict_gpu_diagnostic
                    && build.cacheable
                    && pixels.len() <= MAX_RASTER_CACHE_BYTES
                {
                    raster_cache_fills += 1;
                    Some(pixels.clone())
                } else {
                    None
                };
            }
            for (name, ms) in backend.take_profile() {
                *gpu_phases.entry(name).or_default() += ms;
            }
            ensure!(
                pixels.len() == config.width as usize * config.height as usize * 4,
                "Invalid RGBA frame length"
            );
            if let Some(dir) = &config.stills {
                fs::create_dir_all(dir)?;
                image::save_buffer(
                    dir.join(format!("{expected:05}.png")),
                    &pixels,
                    config.width,
                    config.height,
                    image::ColorType::Rgba8,
                )?;
            }
            if let Some(raw) = raw.as_mut() {
                raw.write_all(&pixels)?;
            }
            let t = Instant::now();
            pipe.write_all(&pixels)
                .context("FFmpeg stopped accepting frames")?;
            encode_write_ms += t.elapsed().as_secs_f64() * 1000.0;
            emit(json!({"frame":expected}))?;
        }
        ensure!(lines.next().is_none(), "Unexpected data after final frame");
        drop(pipe);
        let t = Instant::now();
        ensure!(encoder.wait()?.success(), "FFmpeg encoding failed");
        let encode_drain_ms = t.elapsed().as_secs_f64() * 1000.0;
        let audio_start = Instant::now();
        let pcm = audio.finish(config.frames, config.fps)?;
        let final_path = if let Some(pcm) = pcm.as_ref() {
            let mut mux = Command::new(executable("ffmpeg"));
            mux.args(["-v", "error", "-xerror", "-nostdin", "-y", "-i"])
                .arg(&temporary)
                .args(["-f", "f32le", "-ar", "48000", "-ac", "2", "-i"])
                .arg(pcm)
                .args([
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
                    "-t",
                    &format!("{:.9}", config.frames as f64 / config.fps as f64),
                    "-movflags",
                    "+faststart",
                ])
                .arg(&muxed);
            rendrix_engine::media::run_tool(&mut mux)?;
            &muxed
        } else {
            &temporary
        };
        let audio_mux_ms = audio_start.elapsed().as_secs_f64() * 1000.0;
        let probe = Command::new(executable("ffprobe"))
            .args([
                "-v",
                "error",
                "-count_frames",
                "-show_entries",
                "stream=codec_type,codec_name,width,height,nb_read_frames,r_frame_rate,duration,sample_rate,channels",
                "-of",
                "json",
            ])
            .arg(final_path)
            .output()?;
        ensure!(
            probe.status.success(),
            "ffprobe failed: {}",
            String::from_utf8_lossy(&probe.stderr)
        );
        let metadata: serde_json::Value = serde_json::from_slice(&probe.stdout)?;
        let stream = &metadata["streams"][0];
        if pcm.is_some() {
            let sound = metadata["streams"]
                .as_array()
                .context("Missing streams")?
                .iter()
                .find(|stream| stream["codec_type"] == "audio")
                .context("Missing output audio")?;
            let audio_duration: f64 = sound["duration"]
                .as_str()
                .context("Missing audio duration")?
                .parse()?;
            ensure!(
                sound["codec_name"] == "aac"
                    && sound["sample_rate"] == "48000"
                    && sound["channels"] == 2
                    && (audio_duration - config.frames as f64 / config.fps as f64).abs()
                        <= 1.0 / config.fps as f64,
                "Invalid AAC format or synchronization: {sound}"
            );
        }
        ensure!(
            stream["codec_name"] == "h264"
                && stream["width"] == config.width
                && stream["height"] == config.height,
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
            stream["r_frame_rate"].as_str() == Some(&format!("{}/1", config.fps)),
            "Incorrect frame rate: {metadata}"
        );
        let duration: f64 = stream["duration"]
            .as_str()
            .context("Missing duration")?
            .parse()?;
        ensure!(
            (duration - config.frames as f64 / config.fps as f64).abs() < 0.001,
            "Incorrect duration: {duration}"
        );
        (if config.overwrite {
            fs::rename(final_path, &config.out)
        } else {
            fs::hard_link(final_path, &config.out)
        })
        .with_context(|| {
            format!(
                "Could not replace output {}; close programs holding it open",
                config.out.display()
            )
        })?;
        emit(
            json!({"complete":true,"backend":backend.name(),"encoder":selected_encoder,"frames":config.frames,"init_ms":init_ms,"layout_ms":layout_ms,"startup_profile":{"font_registration_ms":font_registration_ms,"tool_encoder_probe_ms":tool_probe_ms},"layout_profile":layout.profile(),"resource_cache":layout.cache_stats(),"scene_cache":layout.scene_cache_stats(),"raster_cache":{"reuses":raster_reuses,"fills":raster_cache_fills,"strict_gpu_diagnostic":strict_gpu_diagnostic,"reuse_copy_ms":raster_reuse_ms,"retained_bytes":previous_static_rgba.as_ref().map_or(0,Vec::len),"max_bytes":MAX_RASTER_CACHE_BYTES},"media":layout.media_stats(),"audio":audio.stats(),"audio_mux_ms":audio_mux_ms,"raster_ms":raster_ms,"transfer_ms":transfer_ms,"gpu_profile":gpu_phases,"encode_write_ms":encode_write_ms,"encode_drain_ms":encode_drain_ms,"engine_ms":start.elapsed().as_secs_f64()*1000.0,"probe":metadata}),
        )?;
        Ok(())
    })();
    if render_result.is_err() {
        let _ = encoder.kill();
        let _ = encoder.wait();
        let _ = fs::remove_file(temporary);
    }
    render_result
}
