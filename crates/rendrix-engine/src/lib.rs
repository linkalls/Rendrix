use anyhow::{Context, Result, bail, ensure};
use anyrender::{ImageRenderer, PaintScene, recording::Scene};
use anyrender_vello_cpu::VelloCpuImageRenderer;
use blitz_dom::{BaseDocument, DocumentConfig};
use blitz_html::DocumentHtmlParser;
use blitz_traits::{
    net::{NetHandler, NetProvider, Request},
    shell::{ColorScheme, Viewport},
};
use serde::{Deserialize, Serialize};
use std::{
    cell::{Cell, RefCell},
    sync::{Arc, Mutex},
    time::Instant,
};

pub mod audio;
#[cfg(feature = "gpu")]
mod gpu;
pub mod gpu_diagnostics;
#[cfg(feature = "gpu")]
mod gpu_timestamps;
pub mod media;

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
        let result: Result<Vec<u8>> = (|| match request.url.scheme() {
            "rendrix-video" => {
                let _span = blitz_dom::profile::Span::new("video_decode_ms");
                self.media
                    .lock()
                    .unwrap()
                    .image(&request.url, &self.base_url)
            }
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
        drop(read_span);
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

// A single, export-scoped static scene is intentionally retained. The full HTML
// comparison prevents hash collisions; only resource- and time-independent
// scenes qualify. A bound on HTML and commands keeps memory use predictable
// without introducing a global cache or changing live asset invalidation.
const MAX_STATIC_HTML_BYTES: usize = 256 * 1024;
const MAX_STATIC_COMMANDS: usize = 4096;

struct StaticScene {
    html: String,
    scene: Scene,
}

#[derive(Clone, Copy, Default, Serialize)]
pub struct SceneCacheStats {
    pub hits: u64,
    pub misses: u64,
    pub bypasses: u64,
    pub evictions: u64,
}

/// Cache status is explicit so the caller can safely reuse the same RGBA pixels.
pub struct SceneResult {
    pub scene: Scene,
    pub cache_hit: bool,
    pub cacheable: bool,
}

/// Fail closed when content might depend on time, assets or external state.
/// This filter may reject harmless scenes; false negatives cost speed only.
fn static_html_is_cacheable(html: &str) -> bool {
    if html.len() > MAX_STATIC_HTML_BYTES {
        return false;
    }
    let lower = html.to_ascii_lowercase();
    ![
        "<img",
        "<picture",
        "<source",
        "<link",
        "<svg",
        "<object",
        "<embed",
        "<video",
        "<audio",
        "<canvas",
        "<iframe",
        "<script",
        "<input",
        "<textarea",
        "<select",
        // Disallow any URL/ref notation, including unusual whitespace variants.
        "src",
        "href",
        "url",
        "image-set",
        "@import",
        "@font-face",
        "animation",
        "transition",
        "view-timeline",
        "scroll-timeline",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

pub struct Layout {
    width: u32,
    height: u32,
    base_url: String,
    fonts: parley::FontContext,
    profile: blitz_dom::profile::Profile,
    resources: Arc<blitz_dom::resources::Resources>,
    media: Arc<Mutex<media::Media>>,
    static_scene: RefCell<Option<StaticScene>>,
    static_stats: Cell<SceneCacheStats>,
    static_cache_enabled: bool,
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
        // A font registration can change identical markup's glyph selection.
        if self.static_scene.get_mut().take().is_some() {
            let mut stats = self.static_stats.get();
            stats.evictions += 1;
            self.static_stats.set(stats);
        }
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
            profile: Default::default(),
            resources: Arc::new(blitz_dom::resources::Resources::new(64 * 1024 * 1024)),
            media: Default::default(),
            static_scene: RefCell::new(None),
            static_stats: Cell::new(SceneCacheStats::default()),
            static_cache_enabled: std::env::var("RENDRIX_DISABLE_STATIC_CACHE").as_deref()
                != Ok("1"),
        })
    }
    pub fn profile(&self) -> blitz_dom::profile::Timings {
        self.profile.timings()
    }
    pub fn media_stats(&self) -> serde_json::Value {
        self.media.lock().unwrap().stats()
    }
    pub fn cache_stats(&self) -> serde_json::Value {
        let (entries, hits, misses) = self.resources.image_stats();
        serde_json::json!({"image_bytes":self.resources.image_bytes(), "entries":entries,
            "hits":hits,"misses":misses,"limit_bytes":64*1024*1024,"limit_entries":128})
    }
    /// An explicit toggle for A/B correctness and performance verification.
    /// Configure before rendering; toggling invalidates the retained recording.
    pub fn set_static_cache_enabled(&mut self, enabled: bool) {
        self.static_cache_enabled = enabled;
        self.static_scene.get_mut().take();
    }
    pub fn scene(&self, html: &str, time: f64) -> Result<Scene> {
        Ok(self.scene_with_cache(html, time)?.scene)
    }
    pub fn scene_cache_stats(&self) -> serde_json::Value {
        let stats = self.static_stats.get();
        serde_json::json!({
            "hits":stats.hits,"misses":stats.misses,
            "bypasses":stats.bypasses,"evictions":stats.evictions,
            "enabled":self.static_cache_enabled,
            "retained":self.static_scene.borrow().is_some(),
            "max_html_bytes":MAX_STATIC_HTML_BYTES,"max_commands":MAX_STATIC_COMMANDS,
        })
    }
    pub fn scene_with_cache(&self, html: &str, time: f64) -> Result<SceneResult> {
        let _profile = self.profile.enter();
        if self.static_cache_enabled
            && self
                .static_scene
                .borrow()
                .as_ref()
                .is_some_and(|entry| entry.html == html)
        {
            let mut stats = self.static_stats.get();
            stats.hits += 1;
            self.static_stats.set(stats);
            return Ok(SceneResult {
                scene: self.static_scene.borrow().as_ref().unwrap().scene.clone(),
                cache_hit: true,
                cacheable: true,
            });
        }
        let eligible = self.static_cache_enabled && static_html_is_cacheable(html);
        let mut stats = self.static_stats.get();
        if eligible {
            stats.misses += 1;
        } else {
            stats.bypasses += 1;
        }
        if self.static_scene.borrow_mut().take().is_some() {
            stats.evictions += 1;
        }
        self.static_stats.set(stats);
        let scene = self.build_scene(html, time)?;
        let cacheable = eligible && scene.commands.len() <= MAX_STATIC_COMMANDS;
        if cacheable {
            *self.static_scene.borrow_mut() = Some(StaticScene {
                html: html.to_owned(),
                scene: scene.clone(),
            });
        }
        Ok(SceneResult {
            scene,
            cache_hit: false,
            cacheable,
        })
    }
    fn build_scene(&self, html: &str, time: f64) -> Result<Scene> {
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
                1.0,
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
    fn static_layout_and_scene_cache_skips_unmodified_frames_without_pixel_drift() -> Result<()> {
        let cached = Layout::new(160, 100, "file:///".into())?;
        let mut uncached = Layout::new(160, 100, "file:///".into())?;
        uncached.set_static_cache_enabled(false);
        let mut cpu = Backend::new(Mode::Cpu, 160, 100)?;
        let html = "<style>body{margin:0;background:#122233}div{padding:12px;font-family:Roboto;color:white}</style><div>Identical frame</div>";
        let mut reference = Vec::new();
        cpu.render(uncached.scene(html, 0.0)?, &mut reference)?;
        for frame in 0..10 {
            let build = cached.scene_with_cache(html, frame as f64 / 30.0)?;
            assert!(build.cacheable);
            assert_eq!(build.cache_hit, frame > 0);
            let mut pixels = Vec::new();
            cpu.render(build.scene, &mut pixels)?;
            assert_eq!(pixels, reference, "cache changed native CPU RGBA pixels");
        }
        let stats = cached.scene_cache_stats();
        assert_eq!(stats["hits"], 9);
        assert_eq!(stats["misses"], 1);
        assert_eq!(stats["evictions"], 0);
        assert_eq!(uncached.scene_cache_stats()["hits"], 0);
        assert_eq!(uncached.scene_cache_stats()["bypasses"], 1);
        Ok(())
    }

    #[test]
    fn changed_html_invalidates_single_entry_cache_and_produces_new_pixels() -> Result<()> {
        let layout = Layout::new(80, 80, "file:///".into())?;
        let mut cpu = Backend::new(Mode::Cpu, 80, 80)?;
        let red = "<style>body{margin:0;background:red}</style>";
        let blue = "<style>body{margin:0;background:blue}</style>";
        let first = layout.scene_with_cache(red, 0.0)?;
        assert!(!first.cache_hit);
        let mut first_pixels = Vec::new();
        cpu.render(first.scene, &mut first_pixels)?;
        let changed = layout.scene_with_cache(blue, 1.0)?;
        assert!(!changed.cache_hit);
        let mut changed_pixels = Vec::new();
        cpu.render(changed.scene, &mut changed_pixels)?;
        assert_ne!(first_pixels, changed_pixels);
        assert!(!layout.scene_with_cache(red, 2.0)?.cache_hit);
        assert_eq!(layout.scene_cache_stats()["evictions"], 2);
        Ok(())
    }

    #[test]
    fn time_dependent_and_external_asset_html_never_enters_static_cache() -> Result<()> {
        for input in [
            "<img src='data:image/png;base64,AAAA'>",
            "<style>.a { background:url('asset.png') }</style>",
            "<style>@keyframes spin{} .a{animation:spin 1s infinite}</style>",
            "<link rel='stylesheet' href='file.css'>",
            "<div style='transition:opacity 1s'>A</div>",
            "<svg><rect width='10' height='10'/></svg>",
        ] {
            assert!(!static_html_is_cacheable(input), "unsafe reuse of {input}");
        }
        assert!(!static_html_is_cacheable(
            &"A".repeat(MAX_STATIC_HTML_BYTES + 1)
        ));
        assert!(static_html_is_cacheable(
            "<div style='opacity:.5'>static</div>"
        ));
        let layout = Layout::new(100, 100, "file:///".into())?;
        let animated = "<style>@keyframes fade{to{opacity:0}}.a{animation:fade 1s}</style><div class=a>A</div>";
        assert!(!layout.scene_with_cache(animated, 0.0)?.cacheable);
        assert!(!layout.scene_with_cache(animated, 1.0)?.cache_hit);
        assert_eq!(layout.scene_cache_stats()["bypasses"], 2);
        Ok(())
    }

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
