use anyhow::{Context, Result, bail, ensure};
use anyrender::{ImageRenderer, PaintScene, recording::Scene};
use anyrender_vello_cpu::VelloCpuImageRenderer;
use blitz_dom::DocumentConfig;
use blitz_html::HtmlDocument;
use blitz_traits::{
    net::{NetHandler, NetProvider, Request},
    shell::{ColorScheme, Viewport},
};
use serde::{Deserialize, Serialize};
use std::{
    sync::{Arc, Mutex},
    time::Instant,
};

#[cfg(feature = "gpu")]
mod gpu;

/// Explicit diagnostic only; normal forced-CPU rendering never calls this.
pub fn gpu_adapters() -> Result<serde_json::Value> {
    #[cfg(feature = "gpu")]
    {
        gpu::adapters()
    }
    #[cfg(not(feature = "gpu"))]
    {
        Ok(serde_json::json!({"skipped":"GPU feature not compiled"}))
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Auto,
    Cpu,
    Gpu,
    Hybrid,
}

/// Selection is isolated so failure policy can be tested without any GPU API.
pub fn select<T>(
    mode: Mode,
    cpu: impl FnOnce() -> T,
    gpu: impl FnOnce(bool) -> Result<T>,
) -> Result<T> {
    match mode {
        Mode::Cpu => Ok(cpu()),
        Mode::Gpu | Mode::Hybrid => gpu(mode == Mode::Hybrid),
        Mode::Auto => match gpu(false) {
            Ok(renderer) => Ok(renderer),
            Err(error) => {
                eprintln!("GPU initialization unavailable: {error:#}; falling back to native CPU");
                Ok(cpu())
            }
        },
    }
}

pub enum Backend {
    Cpu(Box<VelloCpuImageRenderer>),
    #[cfg(feature = "gpu")]
    Gpu(Box<gpu::Gpu>),
}
impl Backend {
    pub fn new(mode: Mode, width: u32, height: u32) -> Result<Self> {
        select(
            mode,
            || Self::Cpu(Box::new(VelloCpuImageRenderer::new(width, height))),
            |hybrid| {
                #[cfg(feature = "gpu")]
                {
                    gpu::Gpu::new(width, height, hybrid).map(|r| Self::Gpu(Box::new(r)))
                }
                #[cfg(not(feature = "gpu"))]
                {
                    let _ = hybrid;
                    bail!(
                        "GPU support is not compiled; build with cargo build --release --features gpu, or use --renderer cpu"
                    )
                }
            },
        )
    }
    pub fn name(&self) -> &str {
        match self {
            Self::Cpu(_) => "cpu",
            #[cfg(feature = "gpu")]
            Self::Gpu(r) => r.name(),
        }
    }
    pub fn render(&mut self, scene: Scene, pixels: &mut Vec<u8>) -> Result<RenderTiming> {
        let start = Instant::now();
        match self {
            Self::Cpu(r) => {
                r.reset();
                r.render_to_vec(|p| p.append_scene(scene, Default::default()), pixels);
                Ok(RenderTiming {
                    raster_ms: start.elapsed().as_secs_f64() * 1000.0,
                    transfer_ms: 0.0,
                })
            }
            #[cfg(feature = "gpu")]
            Self::Gpu(r) => r.render(scene, pixels),
        }
    }
}

#[derive(Default, Serialize)]
pub struct RenderTiming {
    pub raster_ms: f64,
    pub transfer_ms: f64,
}

/// Local/data assets only: synchronous delivery makes asset completion deterministic.
#[derive(Default)]
struct Assets {
    errors: Mutex<Vec<String>>,
}
impl NetProvider for Assets {
    fn fetch(&self, _: usize, request: Request, handler: Box<dyn NetHandler>) {
        let result: Result<Vec<u8>> = (|| match request.url.scheme() {
            "data" => Ok(data_url::DataUrl::process(request.url.as_str())
                .map_err(|e| anyhow::anyhow!("{e:?}"))?
                .decode_to_vec()
                .map_err(|e| anyhow::anyhow!("{e:?}"))?
                .0),
            "file" => Ok(std::fs::read(
                request
                    .url
                    .to_file_path()
                    .map_err(|_| anyhow::anyhow!("Invalid file URL"))?,
            )?),
            scheme => bail!("Unsupported asset scheme {scheme}; use local file or data URLs"),
        })();
        match result {
            Ok(bytes) => handler.bytes(request.url.to_string(), bytes.into()),
            Err(err) => self
                .errors
                .lock()
                .unwrap()
                .push(format!("{}: {err:#}", request.url)),
        }
    }
}

pub struct Layout {
    width: u32,
    height: u32,
    base_url: String,
    fonts: parley::FontContext,
}
impl Layout {
    /// Register file bytes once per export; every frame clones this collection.
    pub fn add_font(&mut self, path: &std::path::Path) -> Result<()> {
        let bytes = std::fs::read(path)
            .with_context(|| format!("Could not read font {}", path.display()))?;
        let registered = self.fonts.collection.register_fonts(bytes.into(), None);
        ensure!(
            !registered.is_empty(),
            "No usable fonts in {}",
            path.display()
        );
        Ok(())
    }
    pub fn new(width: u32, height: u32, base_url: String) -> Result<Self> {
        if width == 0 || height == 0 || width > 8192 || height > 8192 {
            bail!("Dimensions must be between 1 and 8192");
        }
        let mut fonts = parley::FontContext::new();
        fonts.collection.register_fonts(
            include_bytes!("../../../assets/Roboto.ttf").to_vec().into(),
            None,
        );
        Ok(Self {
            width,
            height,
            base_url,
            fonts,
        })
    }
    pub fn scene(&self, html: &str, time: f64) -> Result<Scene> {
        let assets = Arc::new(Assets::default());
        let mut document = HtmlDocument::from_html(
            html,
            DocumentConfig {
                viewport: Some(Viewport::new(
                    self.width,
                    self.height,
                    1.0,
                    ColorScheme::Light,
                )),
                base_url: Some(self.base_url.clone()),
                net_provider: Some(assets.clone()),
                font_ctx: Some(self.fonts.clone()),
                ..Default::default()
            },
        );
        // Resolve delivers synchronous image/font resources back into the DOM.
        document.as_mut().resolve(time);
        document.as_mut().resolve(time);
        let errors = assets.errors.lock().unwrap();
        if !errors.is_empty() {
            bail!("Asset loading failed: {}", errors.join("; "));
        }
        let mut scene = Scene::new();
        blitz_paint::paint_scene(
            &mut scene,
            document.as_mut(),
            1.0,
            self.width,
            self.height,
            0,
            0,
        );
        Ok(scene)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires RENDRIX_TEST_JAPANESE_FONT pointing at Yu Gothic collection"]
    fn japanese_local_font_and_explicit_fallback_have_no_missing_glyphs() -> Result<()> {
        let path = std::env::var("RENDRIX_TEST_JAPANESE_FONT")?;
        let mut layout = Layout::new(1280, 200, "file:///".into())?;
        layout.add_font(std::path::Path::new(&path))?;
        for families in ["'Yu Gothic',Roboto", "Roboto,'Yu Gothic'"] {
            let html = format!(
                "<p style=\"font-family:{families};font-size:40px\">日本語の動画レンダリング Rendrix</p>"
            );
            let scene = layout.scene(&html, 0.0)?;
            let glyphs: Vec<_> = scene
                .commands
                .iter()
                .filter_map(|command| {
                    if let anyrender::recording::RenderCommand::GlyphRun(run) = command {
                        Some(&run.glyphs)
                    } else {
                        None
                    }
                })
                .flatten()
                .collect();
            assert!(glyphs.len() >= 19);
            assert!(
                glyphs.iter().all(|glyph| glyph.id != 0),
                "missing glyphs for {families}"
            );
        }
        Ok(())
    }
    #[cfg(feature = "gpu")]
    #[test]
    #[ignore = "requires physical GPU; run explicitly on a hardware host"]
    fn gpu_padded_readback_preserves_rows_and_frame_order() -> Result<()> {
        let layout = Layout::new(322, 182, "file:///".into())?;
        for mode in [Mode::Gpu, Mode::Hybrid] {
            let mut backend = Backend::new(mode, 322, 182)?;
            assert!(!backend.name().contains("software"));
            for color in ["#123456", "#abcdef", "#123456"] {
                let scene = layout.scene(
                    &format!("<style>body{{margin:0;background:{color}}}</style>"),
                    0.0,
                )?;
                let mut pixels = Vec::new();
                backend.render(scene, &mut pixels)?;
                let expected = if color == "#abcdef" {
                    [171, 205, 239, 255]
                } else {
                    [18, 52, 86, 255]
                };
                assert_eq!(pixels.len(), 322 * 182 * 4);
                assert!(pixels.chunks_exact(4).all(|pixel| pixel == expected));
            }
        }
        Ok(())
    }
    #[test]
    fn cpu_never_calls_gpu() {
        assert_eq!(
            select(Mode::Cpu, || 7, |_| panic!("GPU touched")).unwrap(),
            7
        );
    }
    #[test]
    fn cpu_grid_and_flex_place_colored_cells() -> Result<()> {
        let layout = Layout::new(200, 100, "file:///".into())?;
        let mut backend = Backend::new(Mode::Cpu, 200, 100)?;
        for container in [
            "display:grid;grid-template-columns:100px 100px",
            "display:flex",
        ] {
            let html = format!(
                "<style>body{{margin:0;{container}}}div{{width:100px;height:100px}}</style><div style='background:red'></div><div style='background:blue'></div>"
            );
            let mut pixels = Vec::new();
            backend.render(layout.scene(&html, 0.0)?, &mut pixels)?;
            assert_eq!(&pixels[(50 * 200 + 50) * 4..][..4], &[255, 0, 0, 255]);
            assert_eq!(&pixels[(50 * 200 + 150) * 4..][..4], &[0, 0, 255, 255]);
        }
        Ok(())
    }
    #[test]
    fn auto_falls_back_for_adapter_device_and_renderer_errors() {
        for failure in [
            "no hardware adapter",
            "device request failed",
            "pipeline initialization failed",
        ] {
            assert_eq!(
                select(Mode::Auto, || "cpu", |_| bail!("{failure}")).unwrap(),
                "cpu"
            );
            assert!(select(Mode::Gpu, || "cpu", |_| bail!("{failure}")).is_err());
            assert!(select(Mode::Hybrid, || "cpu", |_| bail!("{failure}")).is_err());
        }
        assert_eq!(select(Mode::Auto, || "cpu", |_| Ok("gpu")).unwrap(), "gpu");
    }
    #[test]
    fn cpu_paints_local_image_and_reports_missing_assets() -> Result<()> {
        let base = url::Url::from_directory_path(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../examples"),
        )
        .unwrap()
        .to_string();
        let layout = Layout::new(100, 100, base)?;
        let mut renderer = Backend::new(Mode::Cpu, 100, 100)?;
        let scene = layout.scene(
            "<style>body{margin:0}</style><img src='mark.png' width='48' height='48'>",
            0.0,
        )?;
        let mut pixels = vec![];
        renderer.render(scene, &mut pixels)?;
        // Cross the upstream image-cache prune interval with fresh asset blobs.
        for frame in 0..16 {
            let scene = layout.scene(
                "<style>body{margin:0}</style><img src='mark.png' width='48' height='48'>",
                frame as f64 / 30.0,
            )?;
            renderer.render(scene, &mut pixels)?;
        }
        let i = (24 * 100 + 24) * 4;
        assert_eq!(&pixels[i..i + 4], &[133, 220, 176, 255]);
        let blank = layout.scene("<style>body{margin:0;background:white}</style>", 0.0)?;
        renderer.render(blank, &mut pixels)?;
        assert_eq!(
            &pixels[i..i + 4],
            &[255, 255, 255, 255],
            "old image commands must not persist"
        );
        assert!(layout.scene("<img src='missing.png'>", 0.0).is_err());
        Ok(())
    }
    #[test]
    fn cpu_paints_layout_text_opacity() -> Result<()> {
        let layout = Layout::new(200, 100, "file:///tmp/".into())?;
        let html = "<style>body{margin:0;background:white;font-family:Roboto}div{background:#ff0000;width:100px;height:50px;opacity:.5}</style><div>Rendrix</div>";
        let scene = layout.scene(html, 0.0)?;
        assert!(!scene.commands.is_empty());
        let mut renderer = Backend::new(Mode::Cpu, 200, 100)?;
        let mut pixels = vec![];
        renderer.render(scene.clone(), &mut pixels)?;
        assert_eq!(pixels.len(), 200 * 100 * 4);
        let i = (40 * 200 + 80) * 4;
        assert!(
            pixels[i] > 240 && pixels[i + 1] > 100 && pixels[i + 1] < 150,
            "{:?}",
            &pixels[i..i + 4]
        );
        assert!(
            pixels
                .as_chunks::<4>()
                .0
                .iter()
                .take(200 * 30)
                .any(|p| p[0] < 200),
            "text must paint"
        );
        let mut second = vec![];
        renderer.render(scene, &mut second)?;
        assert_eq!(pixels, second);
        Ok(())
    }
}
