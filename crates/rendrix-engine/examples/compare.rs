//! Explicitly run on GPU hosts. With RENDRIX_ALLOW_SOFTWARE_GPU=1 this tests
//! shader execution through a software adapter and must not count as hardware QA.
use anyhow::{Result, ensure};
use rendrix_engine::{Backend, Layout, Mode};
fn main() -> Result<()> {
    let dir = std::path::PathBuf::from(
        std::env::var("RENDRIX_COMPARE_DIR").unwrap_or_else(|_| "artifacts/compare".into()),
    );
    std::fs::create_dir_all(&dir)?;
    let width: u32 = std::env::var("RENDRIX_COMPARE_WIDTH")
        .unwrap_or_else(|_| "640".into())
        .parse()?;
    let height: u32 = std::env::var("RENDRIX_COMPARE_HEIGHT")
        .unwrap_or_else(|_| "360".into())
        .parse()?;
    let base = url::Url::from_directory_path(std::env::current_dir()?.join("examples"))
        .unwrap()
        .to_string();
    let mut layout = Layout::new(width, height, base)?;
    if let Some(paths) = std::env::var_os("RENDRIX_COMPARE_FONTS") {
        for path in std::env::split_paths(&paths) {
            layout.add_font(&path)?;
        }
    }
    let html = "<style>body{margin:0;background:white;font-family:Roboto}main{padding:20px;background:linear-gradient(90deg,#123456,#427e82);height:360px;color:white}h1{font-size:42px}section{width:180px;height:100px;background:#ec7e52;opacity:.6;overflow:hidden;border-radius:18px;transform:rotate(8deg)}p{font-size:32px;width:400px}</style><main><h1>Rendrix native text</h1><section><p>Clip and opacity</p></section><img src='mark.png' width='48' height='48'></main>";
    let custom_html = std::env::var("RENDRIX_COMPARE_HTML")
        .ok()
        .map(std::fs::read_to_string)
        .transpose()?;
    let scene = layout.scene(custom_html.as_deref().unwrap_or(html), 0.0)?;
    let mut cpu = Backend::new(Mode::Cpu, width, height)?;
    let mut a = vec![];
    cpu.render(scene.clone(), &mut a)?;
    image::save_buffer(
        dir.join("cpu.png"),
        &a,
        width,
        height,
        image::ColorType::Rgba8,
    )?;
    for mode in [Mode::Gpu, Mode::Hybrid] {
        let mut gpu = Backend::new(mode, width, height)?;
        let mut b = vec![];
        gpu.render(scene.clone(), &mut b)?;
        image::save_buffer(
            dir.join(format!("{}.png", gpu.name())),
            &b,
            width,
            height,
            image::ColorType::Rgba8,
        )?;
        let mut sum = 0u64;
        let mut changed = 0usize;
        let mut max = 0u8;
        for (p, q) in a.as_chunks::<4>().0.iter().zip(b.as_chunks::<4>().0.iter()) {
            let mut differs = false;
            for c in 0..3 {
                let d = p[c].abs_diff(q[c]);
                sum += d as u64;
                max = max.max(d);
                differs |= d > 16;
            }
            changed += usize::from(differs);
        }
        let pixel_count = f64::from(width) * f64::from(height);
        let mae = sum as f64 / (pixel_count * 3.0);
        let changed_fraction = changed as f64 / pixel_count;
        println!(
            "{}",
            serde_json::json!({"backend":gpu.name(),"rgb_mae_255":mae,"pixels_over_16_fraction":changed_fraction,"max_channel_error":max})
        );
        ensure!(
            mae <= 2.0 && changed_fraction <= 0.02,
            "Visual comparison failed (MAE <= 2/255, pixels > 16/255 <= 2%)"
        );
    }
    Ok(())
}
