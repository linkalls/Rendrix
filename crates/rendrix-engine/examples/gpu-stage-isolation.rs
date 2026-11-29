//! Run a bounded GPU reproducibility experiment with one immutable recording.
//!
//! Examples:
//! cargo run --release --features gpu --example gpu-stage-isolation -- \
//!   --html artifacts/gpu-stage-captures/gallery-105.html --width 1280 --height 720 \
//!   --mode gpu --redraws 20 --readbacks 3 --instances 3 \
//!   --report artifacts/gpu-stage-captures/amd-vulkan-105.json
//!
//! Never silently accept GPU nondeterminism. The full report is written before
//! the process returns a nonzero status for a mismatch or a test error.
#[cfg(feature = "gpu")]
fn main() -> anyhow::Result<()> {
    use anyhow::{Context, Result, bail, ensure};
    use rendrix_engine::{Backend, Layout, Mode};
    use serde_json::json;
    use std::{
        fs,
        path::PathBuf,
        time::{SystemTime, UNIX_EPOCH},
    };

    struct Options {
        html: PathBuf,
        report: PathBuf,
        width: u32,
        height: u32,
        time: f64,
        redraws: usize,
        readbacks: usize,
        instances: usize,
        mode: Mode,
    }
    fn bounded(value: &str, name: &str, min: usize, max: usize) -> Result<usize> {
        let parsed: usize = value
            .parse()
            .with_context(|| format!("Invalid {name}: {value}"))?;
        ensure!(
            (min..=max).contains(&parsed),
            "{name} must be between {min} and {max}"
        );
        Ok(parsed)
    }
    fn parse() -> Result<Options> {
        let mut args = std::env::args().skip(1);
        let mut html = None;
        let mut report = None;
        let mut width = 1280;
        let mut height = 720;
        let mut time = 0.0;
        let mut redraws = 20;
        let mut readbacks = 3;
        let mut instances = 3;
        let mut mode = Mode::Gpu;
        while let Some(flag) = args.next() {
            let value = args
                .next()
                .with_context(|| format!("Missing value after {flag}"))?;
            match flag.as_str() {
                "--html" => html = Some(PathBuf::from(value)),
                "--report" => report = Some(PathBuf::from(value)),
                "--width" => width = bounded(&value, "width", 2, 8192)? as u32,
                "--height" => height = bounded(&value, "height", 2, 8192)? as u32,
                "--time" => {
                    time = value.parse::<f64>().context("Invalid --time in seconds")?;
                    ensure!(
                        time.is_finite() && time >= 0.0,
                        "--time must be finite and nonnegative"
                    );
                }
                "--redraws" => redraws = bounded(&value, "redraws", 2, 64)?,
                "--readbacks" => readbacks = bounded(&value, "readbacks", 0, 8)?,
                "--instances" => instances = bounded(&value, "instances", 1, 5)?,
                "--mode" => {
                    mode = match value.as_str() {
                        "gpu" => Mode::Gpu,
                        "hybrid" => Mode::Hybrid,
                        _ => bail!("--mode must be gpu or hybrid; CPU is not a GPU diagnostic"),
                    }
                }
                _ => bail!(
                    "Unknown option {flag}; expected --html, --report, --width, --height, --time, --redraws, --readbacks, --instances or --mode"
                ),
            }
        }
        let html = html.context("--html CAPTURE.html is required")?;
        let report = report.context("--report REPORT.json is required")?;
        ensure!(
            width % 2 == 0 && height % 2 == 0,
            "width/height must be even"
        );
        Ok(Options {
            html,
            report,
            width,
            height,
            time,
            redraws,
            readbacks,
            instances,
            mode,
        })
    }

    let options = parse()?;
    let html_path = options
        .html
        .canonicalize()
        .with_context(|| format!("Missing HTML capture: {}", options.html.display()))?;
    let base = html_path
        .parent()
        .context("HTML path has no parent directory")?;
    let base_url = url::Url::from_directory_path(base)
        .map_err(|_| anyhow::anyhow!("Invalid capture directory"))?;
    let html = fs::read_to_string(&html_path).context("Read captured HTML")?;
    let layout = Layout::new(options.width, options.height, base_url.to_string())?;
    // Reuse the same CPU-recorded commands between all native GPU instances.
    let scene = layout.scene(&html, options.time)?;
    let count = scene.commands.len();
    let mut outcomes = Vec::new();
    let mut failure = false;
    for index in 0..options.instances {
        eprintln!(
            "Rendrix GPU stage isolation: instance {}/{}",
            index + 1,
            options.instances
        );
        let run = (|| -> Result<serde_json::Value> {
            let mut backend = Backend::new(options.mode, options.width, options.height)?;
            backend.diagnose_gpu(scene.clone(), options.redraws, options.readbacks)
        })();
        match run {
            Ok(report) => {
                failure |= report["render_differences"].as_u64().unwrap_or(0) != 0
                    || report["readback_differences"].as_u64().unwrap_or(0) != 0
                    || report["compute_core_encoding_differences"]
                        .as_u64()
                        .unwrap_or(0)
                        != 0;
                outcomes.push(json!({"instance":index, "diagnostic": report}));
            }
            Err(error) => {
                failure = true;
                outcomes.push(json!({"instance":index,"error":format!("{error:#}")}));
            }
        }
    }
    let generated_unix_secs = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
    let report = json!({
        "schema_version": 1,
        "generated_unix_secs": generated_unix_secs,
        "html_capture": html_path,
        "immutable_recording_commands": count,
        "document_time_seconds": options.time,
        "redraws_per_instance": options.redraws,
        "same_texture_readbacks_per_draw": options.readbacks,
        "instance_count": options.instances,
        "mode": format!("{:?}", options.mode),
        "strict_failure": failure,
        "outcomes": outcomes,
        "limitations": "Only the requested GPU/driver/input was examined. Stable reads do not prove correct shaders; compute core hashes exclude late-bound resources. Hardware GPU and AMD DX12/Vulkan must be checked separately.",
    });
    if let Some(parent) = options
        .report
        .parent()
        .filter(|dir| !dir.as_os_str().is_empty())
    {
        fs::create_dir_all(parent)?;
    }
    // Use a unique staging filename and rename only after a complete JSON write.
    let pending = options
        .report
        .with_extension(format!("{}.partial", std::process::id()));
    fs::write(&pending, serde_json::to_vec_pretty(&report)?)?;
    fs::rename(&pending, &options.report).with_context(|| {
        format!(
            "Could not publish GPU report at {}",
            options.report.display()
        )
    })?;
    println!("GPU diagnostic report: {}", options.report.display());
    if failure {
        bail!(
            "GPU diagnostic found differences or failed runs; inspect {}",
            options.report.display()
        );
    }
    Ok(())
}

#[cfg(not(feature = "gpu"))]
fn main() -> anyhow::Result<()> {
    anyhow::bail!("This GPU diagnostic requires --features gpu")
}
