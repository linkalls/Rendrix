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
    renderer: Mode,
    out: PathBuf,
    base_url: String,
    #[serde(default)]
    stills: Option<PathBuf>,
    #[serde(default)]
    raw_frames: Option<PathBuf>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Frame {
    frame: u32,
    html: String,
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
    let layout = Layout::new(config.width, config.height, config.base_url)?;
    let start = Instant::now();
    let mut backend = Backend::new(config.renderer, config.width, config.height)?;
    eprintln!("Selected renderer: {}", backend.name());
    let init_ms = start.elapsed().as_secs_f64() * 1000.0;
    ensure!(
        Command::new("ffmpeg")
            .arg("-version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .context("FFmpeg is required; install ffmpeg and ffprobe")?
            .success(),
        "ffmpeg -version failed"
    );
    ensure!(
        Command::new("ffprobe")
            .arg("-version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .context("ffprobe is required to verify the MP4")?
            .success(),
        "ffprobe -version failed"
    );
    if let Some(parent) = config.out.parent() {
        fs::create_dir_all(parent)?;
    }
    // Same filesystem, output becomes visible only after encoding and verification.
    let temporary = config
        .out
        .with_extension(format!("{}.partial.mp4", std::process::id()));
    let _pending_output = PendingOutput(temporary.clone());
    let mut encoder = Command::new("ffmpeg")
        .args([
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
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "18",
            "-pix_fmt",
            "yuv420p",
            "-threads",
            "2",
            "-movflags",
            "+faststart",
        ])
        .arg(&temporary)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::inherit())
        .spawn()
        .context("Could not start FFmpeg")?;
    let render_result = (|| -> Result<()> {
        let mut pipe = encoder.stdin.take().context("FFmpeg stdin unavailable")?;
        emit(json!({"ready":true,"backend":backend.name(),"init_ms":init_ms}))?;
        let mut pixels = Vec::new();
        let mut raw = config
            .raw_frames
            .as_ref()
            .map(fs::File::create)
            .transpose()?;
        let mut layout_ms = 0.0;
        let mut raster_ms = 0.0;
        let mut transfer_ms = 0.0;
        let mut encode_write_ms = 0.0;
        for expected in 0..config.frames {
            let frame: Frame =
                serde_json::from_str(&lines.next().context("Frame stream ended early")??)?;
            ensure!(
                frame.frame == expected,
                "Frame order mismatch: expected {expected}, received {}",
                frame.frame
            );
            let t = Instant::now();
            let scene = layout.scene(&frame.html, expected as f64 / config.fps as f64)?;
            layout_ms += t.elapsed().as_secs_f64() * 1000.0;
            let timing = backend.render(scene, &mut pixels).with_context(|| {
                format!(
                    "Frame {expected}: renderer failed; mid-render GPU recovery is not implemented"
                )
            })?;
            raster_ms += timing.raster_ms;
            transfer_ms += timing.transfer_ms;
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
        let probe = Command::new("ffprobe")
            .args([
                "-v",
                "error",
                "-count_frames",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=codec_name,width,height,nb_read_frames,r_frame_rate,duration",
                "-of",
                "json",
            ])
            .arg(&temporary)
            .output()?;
        ensure!(
            probe.status.success(),
            "ffprobe failed: {}",
            String::from_utf8_lossy(&probe.stderr)
        );
        let metadata: serde_json::Value = serde_json::from_slice(&probe.stdout)?;
        let stream = &metadata["streams"][0];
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
        fs::rename(&temporary, &config.out)?;
        emit(
            json!({"complete":true,"backend":backend.name(),"frames":config.frames,"init_ms":init_ms,"layout_ms":layout_ms,"raster_ms":raster_ms,"transfer_ms":transfer_ms,"encode_write_ms":encode_write_ms,"encode_drain_ms":encode_drain_ms,"engine_ms":start.elapsed().as_secs_f64()*1000.0,"probe":metadata}),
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
