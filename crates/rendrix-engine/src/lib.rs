mod media;
#[doc(hidden)]
pub mod tool_probe;
use anyhow::{Context, Result, bail, ensure};
use anyrender::{ImageRenderer, PaintScene, recording::Scene};
use anyrender_vello_cpu::VelloCpuImageRenderer;
use blitz_dom::{BaseDocument, DocumentConfig};
use blitz_html::DocumentHtmlParser;
use blitz_traits::{
    net::{Bytes, NetHandler, NetProvider, Request},
    shell::{ColorScheme, Viewport},
};
use serde::{Deserialize, Serialize};
use std::{
    sync::{Arc, Mutex},
    time::Instant,
};

pub mod audio_pcm;
pub mod audio_wav;
#[cfg(feature = "gpu")]
mod gpu;
#[cfg(feature = "gpu")]
pub mod gpu_diagnostics;
#[cfg(feature = "gpu")]
mod gpu_timestamps;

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
    /// CPU and hybrid outputs are premultiplied; compute Vello separates alpha on write.
    pub fn pixels_are_premultiplied(&self) -> bool {
        match self {
            Self::Cpu(_) => true,
            #[cfg(feature = "gpu")]
            Self::Gpu(gpu) => gpu.pixels_are_premultiplied(),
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
    /// Hardware GPU stage isolation for a single immutable recorded scene.
    /// This is a diagnostic, not an MP4 export or an auto-fallback mechanism.
    #[cfg(feature = "gpu")]
    pub fn diagnose_gpu(
        &mut self,
        scene: Scene,
        redraws: usize,
        readbacks_per_draw: usize,
    ) -> Result<serde_json::Value> {
        match self {
            Self::Gpu(gpu) => gpu.diagnose_fixed_scene(scene, redraws, readbacks_per_draw),
            Self::Cpu(_) => bail!("GPU diagnostics require --renderer gpu or hybrid"),
        }
    }

    pub fn take_profile(&mut self) -> std::collections::BTreeMap<&'static str, f64> {
        match self {
            Self::Cpu(_) => Default::default(),
            #[cfg(feature = "gpu")]
            Self::Gpu(gpu) => std::mem::take(&mut gpu.profile),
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
    media: Arc<Mutex<media::Media>>,
    base_url: String,
}
impl NetProvider for Assets {
    fn fetch(&self, _: usize, request: Request, handler: Box<dyn NetHandler>) {
        let read_span = blitz_dom::profile::Span::new("asset_read_ms");
        if request.url.scheme() == "rendrix-video" {
            let result = {
                let _span = blitz_dom::profile::Span::new("video_decode_ms");
                self.media
                    .lock()
                    .unwrap()
                    .image(&request.url, &self.base_url)
            };
            drop(read_span);
            let url = request.url.to_string();
            match result {
                Ok(media::VideoFrame::Png(bytes)) => handler.bytes(url, bytes),
                Ok(media::VideoFrame::Rgba(raster)) => {
                    blitz_dom::net::respond_with_raster(handler, url, raster)
                }
                Err(err) => self.errors.lock().unwrap().push(format!("{url}: {err:#}")),
            }
            return;
        }
        let result: Result<Bytes> = (|| match request.url.scheme() {
            "data" => Ok(data_url::DataUrl::process(request.url.as_str())
                .map_err(|e| anyhow::anyhow!("{e:?}"))?
                .decode_to_vec()
                .map_err(|e| anyhow::anyhow!("{e:?}"))?
                .0
                .into()),
            "file" => Ok(std::fs::read(
                request
                    .url
                    .to_file_path()
                    .map_err(|_| anyhow::anyhow!("Invalid file URL"))?,
            )?
            .into()),
            scheme => bail!("Unsupported asset scheme {scheme}; use local file or data URLs"),
        })();
        drop(read_span);
        match result {
            Ok(bytes) => handler.bytes(request.url.to_string(), bytes),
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
    scale: f64,
    base_url: String,
    fonts: parley::FontContext,
    profile: blitz_dom::profile::Profile,
    resources: Arc<blitz_dom::resources::Resources>,
    media: Arc<Mutex<media::Media>>,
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
        Self::with_scale(width, height, 1.0, base_url)
    }

    pub fn with_scale(width: u32, height: u32, scale: f64, base_url: String) -> Result<Self> {
        ensure!(
            width > 0 && height > 0 && width <= 8192 && height <= 8192,
            "Dimensions must be between 1 and 8192"
        );
        ensure!(
            scale > 0.0 && scale <= 16.0,
            "Scale must be greater than 0 and at most 16"
        );
        let dimension = |size| {
            let output = f64::from(size) * scale;
            ensure!(
                (1.0..=8192.0).contains(&output) && output.fract() == 0.0,
                "Scaled output dimensions must be whole pixels between 1 and 8192"
            );
            Ok(output as u32)
        };
        let (width, height) = (dimension(width)?, dimension(height)?);
        let mut fonts = parley::FontContext::new();
        fonts.collection.register_fonts(
            include_bytes!("../../../assets/Roboto.ttf").to_vec().into(),
            None,
        );
        Ok(Self {
            width,
            height,
            scale,
            base_url,
            fonts,
            profile: Default::default(),
            resources: Arc::new(blitz_dom::resources::Resources::new(64 * 1024 * 1024)),
            media: Arc::new(Mutex::new(media::Media::new())),
        })
    }
    pub fn dimensions(&self) -> (u32, u32) {
        (self.width, self.height)
    }

    pub fn profile(&self) -> blitz_dom::profile::Timings {
        self.profile.timings()
    }
    #[doc(hidden)]
    pub fn video_audio_origin(&self, path: &std::path::Path) -> Result<i64> {
        Ok(self.video_audio_clock(path, false)?.0)
    }

    #[doc(hidden)]
    pub fn video_audio_clock(
        &self,
        path: &std::path::Path,
        natural_end: bool,
    ) -> Result<(i64, Option<media::VideoSourceEnd>)> {
        self.media.lock().unwrap().audio_clock(path, natural_end)
    }

    /// Set before the first scene of a CPU export. Preview and GPU keep their
    /// existing transport unless explicitly overridden.
    #[doc(hidden)]
    pub fn prefer_direct_video_frames(&mut self) {
        self.media.lock().unwrap().prefer_direct_frames();
    }

    pub fn media_stats(&self) -> serde_json::Value {
        self.media.lock().unwrap().stats()
    }
    pub fn cache_stats(&self) -> serde_json::Value {
        let (entries, hits, misses) = self.resources.image_stats();
        serde_json::json!({"image_bytes":self.resources.image_bytes(), "entries":entries,
            "hits":hits,"misses":misses,"limit_bytes":64*1024*1024,"limit_entries":128})
    }
    pub fn scene(&self, html: &str, time: f64) -> Result<Scene> {
        let _profile = self.profile.enter();
        let _resources = blitz_dom::resources::enter(self.resources.clone());
        let parse_span = blitz_dom::profile::Span::new("document_init_css_ms");
        let assets = Arc::new(Assets {
            media: self.media.clone(),
            base_url: self.base_url.clone(),
            ..Default::default()
        });
        let mut document = BaseDocument::new(DocumentConfig {
            resources: Some(self.resources.clone()),
            viewport: Some(Viewport::new(
                self.width,
                self.height,
                self.scale as f32,
                ColorScheme::Light,
            )),
            base_url: Some(self.base_url.clone()),
            net_provider: Some(assets.clone()),
            font_ctx: Some(self.fonts.clone()),
            ..Default::default()
        });
        drop(parse_span);
        {
            let _span = blitz_dom::profile::Span::new("html_dom_construction_ms");
            let mut mutator = document.mutate();
            DocumentHtmlParser::parse_into_mutator(&mut mutator, html);
        }
        ensure!(
            document
                .query_selector("canvas, iframe, video, audio")
                .expect("valid renderer capability selector")
                .is_none(),
            "Browser canvas, iframe and HTML media require a browser runtime; use native VideoClip/AudioClip or pre-rendered images"
        );
        // Resolve delivers synchronous image/font resources back into the DOM.
        {
            let _span = blitz_dom::profile::Span::new("resolve_first_ms");
            document.resolve(time);
        }
        {
            let _span = blitz_dom::profile::Span::new("resolve_second_ms");
            document.resolve(time);
        }
        let errors = assets.errors.lock().unwrap();
        let mut errors = errors.clone();
        errors.extend(_resources.errors());
        if !errors.is_empty() {
            bail!("Asset loading failed: {}", errors.join("; "));
        }
        let mut scene = Scene::new();
        let _span = blitz_dom::profile::Span::new("drawing_commands_ms");
        blitz_paint::paint_scene(
            &mut scene,
            &mut document,
            self.scale,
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
    fn image_ids(scene: &Scene) -> Vec<u64> {
        scene
            .commands
            .iter()
            .filter_map(|command| match command {
                anyrender::recording::RenderCommand::Fill(fill) => match &fill.brush {
                    anyrender::Paint::Image(image) => Some(image.image.data.id()),
                    _ => None,
                },
                _ => None,
            })
            .collect()
    }
    #[test]
    fn corrupt_images_fail_and_do_not_poison_the_next_frame() -> Result<()> {
        let layout = Layout::new(100, 100, "file:///".into())?;
        let Err(error) = layout.scene("<img src='data:image/png;base64,bm90IGEgcG5n'>", 0.0) else {
            panic!("corrupt image must fail");
        };
        assert!(error.to_string().contains("Could not parse image"));
        assert!(layout.scene("<div>Next frame</div>", 1.0).is_ok());
        Ok(())
    }
    #[test]
    fn shared_resources_preserve_animation_and_file_changes_with_bounded_memory() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("rendrix-cache-{}", std::process::id()));
        std::fs::create_dir_all(&dir)?;
        let path = dir.join("changing.png");
        let base = url::Url::from_directory_path(&dir).unwrap().to_string();
        let mut layout = Layout::new(100, 100, base)?;
        layout.resources = Arc::new(blitz_dom::resources::Resources::new(512));
        let mut renderer = Backend::new(Mode::Cpu, 100, 100)?;
        let mut pixels = Vec::new();
        let mut previous_image = Vec::new();
        for frame in 0..40 {
            let color = [frame * 5, 100, 200, 255];
            image::save_buffer(&path, &color.repeat(16), 4, 4, image::ColorType::Rgba8)?;
            let html = format!(
                "<style>body{{margin:0;background:white}}.moving{{position:absolute;left:{}px;width:10px;height:10px;background:red}}</style><img src='changing.png' width='20' height='20'><div class='moving' style='top:50px'></div><p>{frame}</p>",
                frame
            );
            let scene = layout.scene(&html, frame as f64 / 30.0)?;
            let ids = image_ids(&scene);
            assert_eq!(ids.len(), 1);
            assert_ne!(
                ids, previous_image,
                "changed image bytes must invalidate raster identity"
            );
            previous_image = ids;
            renderer.render(scene, &mut pixels)?;
            assert_eq!(&pixels[(5 * 100 + 5) * 4..][..4], &color);
            assert_eq!(
                &pixels[(55 * 100 + frame as usize + 5) * 4..][..4],
                &[255, 0, 0, 255]
            );
            assert!(layout.resources.image_bytes() <= 512);
        }
        // Deleting an already cached asset must still produce a loading error.
        std::fs::remove_file(&path)?;
        assert!(layout.scene("<img src='changing.png'>", 2.0).is_err());
        std::fs::remove_dir(&dir)?;
        Ok(())
    }

    #[test]
    fn cached_and_uncached_scenes_are_pixel_identical() -> Result<()> {
        let cached = Layout::new(200, 100, "file:///".into())?;
        let mut backend = Backend::new(Mode::Cpu, 200, 100)?;
        for frame in 0..12 {
            let html = format!(
                "<style>body{{margin:0;background:white;font-family:Roboto}}.x{{position:absolute;left:{}px;top:20px;transform:rotate({}deg);opacity:.6;color:blue}}</style><div class=x>Frame {frame}</div>",
                frame * 3,
                frame * 2
            );
            let fresh = Layout::new(200, 100, "file:///".into())?;
            let mut a = Vec::new();
            let mut b = Vec::new();
            backend.render(cached.scene(&html, frame as f64 / 30.0)?, &mut a)?;
            backend.render(fresh.scene(&html, frame as f64 / 30.0)?, &mut b)?;
            assert_eq!(a, b, "frame {frame}");
        }
        Ok(())
    }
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
                assert!(
                    pixels
                        .as_chunks::<4>()
                        .0
                        .iter()
                        .all(|pixel| *pixel == expected)
                );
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
        let expected_ids = image_ids(&scene);
        assert_eq!(expected_ids.len(), 1);
        renderer.render(scene, &mut pixels)?;
        // Cross the upstream image-cache prune interval with fresh asset blobs.
        for frame in 0..16 {
            let scene = layout.scene(
                "<style>body{margin:0}</style><img src='mark.png' width='48' height='48'>",
                frame as f64 / 30.0,
            )?;
            assert_eq!(
                image_ids(&scene),
                expected_ids,
                "unchanged pixels must retain the renderer cache key"
            );
            renderer.render(scene, &mut pixels)?;
        }
        assert_eq!(layout.resources.image_stats().2, 1);
        assert_eq!(layout.resources.image_stats().1, 16);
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
