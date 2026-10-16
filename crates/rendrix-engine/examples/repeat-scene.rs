//! Stage isolation: clone one immutable recording into fresh and reused backends.
//! This is a correctness diagnostic, never a performance benchmark.
use anyhow::{Context, Result, ensure};
use rendrix_engine::{Backend, Layout, Mode};
use serde_json::json;
use std::{fs, path::PathBuf};

fn main() -> Result<()> {
    let input = PathBuf::from(
        std::env::args()
            .nth(1)
            .context("Pass a static HTML capture")?,
    )
    .canonicalize()?;
    let root = input.parent().context("Missing capture directory")?;
    let base = url::Url::from_directory_path(root)
        .map_err(|_| anyhow::anyhow!("Invalid base directory"))?;
    let layout = Layout::new(1280, 720, base.to_string())?;
    let recording = layout.scene(&fs::read_to_string(&input)?, 149.0 / 30.0)?;
    let mut results = Vec::new();
    for (name, mode) in [
        ("cpu", Mode::Cpu),
        ("gpu", Mode::Gpu),
        ("hybrid", Mode::Hybrid),
    ] {
        let mut reference: Option<Vec<u8>> = None;
        for instance in 0..3 {
            let mut backend = Backend::new(mode, 1280, 720)?;
            let mut pixels = Vec::new();
            let mut differences = Vec::new();
            for frame in 0..20 {
                backend.render(recording.clone(), &mut pixels)?;
                ensure!(pixels.len() == 1280 * 720 * 4, "Incomplete raw frame");
                if let Some(expected) = reference.as_ref() {
                    if expected != &pixels {
                        let mut total = 0_u64;
                        let mut maximum = 0;
                        for (index, (a, b)) in expected.iter().zip(&pixels).enumerate() {
                            if index % 4 == 3 {
                                continue;
                            }
                            let delta = a.abs_diff(*b);
                            total += u64::from(delta);
                            maximum = maximum.max(delta);
                        }
                        differences.push(json!({"frame":frame,"rgb_mae":total as f64/(1280.0*720.0*3.0),"maximum":maximum}));
                        if differences.len() == 1 {
                            image::save_buffer(
                                root.join(format!("fixed-{name}-{instance}-different.png")),
                                &pixels,
                                1280,
                                720,
                                image::ColorType::Rgba8,
                            )?;
                        }
                    }
                } else {
                    reference = Some(pixels.clone());
                    image::save_buffer(
                        root.join(format!("fixed-{name}-reference.png")),
                        &pixels,
                        1280,
                        720,
                        image::ColorType::Rgba8,
                    )?;
                }
            }
            results.push(json!({"backend":backend.name(),"instance":instance,"frames":20,"differences":differences}));
        }
    }
    let deterministic = results.iter().all(|row| {
        row["differences"]
            .as_array()
            .is_some_and(|items| items.is_empty())
    });
    fs::write(
        root.join("fixed-recording-results.json"),
        serde_json::to_vec_pretty(&json!({
        "boundary":"One layout and one immutable AnyRender Scene, same raster/font IDs and bytes, cloned into three fresh backends per mode and reused for20 frames each. No encoder.","results":results}))?,
    )?;
    ensure!(
        deterministic,
        "Repeated immutable recording is not deterministic; see fixed-recording-results.json"
    );
    Ok(())
}
