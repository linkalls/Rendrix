use crate::RenderTiming;
use anyhow::{Context, Result, bail, ensure};
use anyrender::{PaintScene, recording::Scene};
use anyrender_vello::VelloScenePainter;
use anyrender_vello_hybrid::{ImageManager, VelloHybridScenePainter};
use rustc_hash::FxHashMap;
use std::{
    panic::{AssertUnwindSafe, catch_unwind},
    time::Instant,
};
use wgpu_context::{BufferRenderer, BufferRendererConfig, DeviceHandle};

pub struct Gpu {
    buffer: BufferRenderer,
    renderer: Raster,
    label: String,
}
// Backend is already boxed; this enum is allocated once per process.
#[allow(clippy::large_enum_variant)]
enum Raster {
    Compute {
        renderer: vello::Renderer,
        scene: vello::Scene,
    },
    Hybrid {
        renderer: vello_gpu::Renderer,
        resources: vello_gpu::Resources,
        scene: vello_gpu::Scene,
        depth: wgpu::TextureView,
    },
}
fn guarded<T>(action: impl FnOnce() -> Result<T>) -> Result<T> {
    catch_unwind(AssertUnwindSafe(action)).unwrap_or_else(|panic| {
        let message = panic
            .downcast_ref::<String>()
            .map(String::as_str)
            .or_else(|| panic.downcast_ref::<&str>().copied())
            .unwrap_or("wgpu/Vello panic");
        Err(anyhow::anyhow!("GPU failure: {message}"))
    })
}
fn inject(stage: &str) -> Result<()> {
    ensure!(
        std::env::var("RENDRIX_TEST_GPU_FAILURE").ok().as_deref() != Some(stage),
        "Simulated GPU {stage} failure"
    );
    Ok(())
}
pub fn adapters() -> Result<serde_json::Value> {
    guarded(|| {
        let instance =
            wgpu::Instance::new(wgpu::InstanceDescriptor::new_without_display_handle_from_env());
        let adapters = pollster::block_on(instance.enumerate_adapters(wgpu::Backends::all()));
        Ok(serde_json::Value::Array(adapters.iter().map(|adapter| {
            let info = adapter.get_info();
            serde_json::json!({"name":info.name,"vendor":info.vendor,"device":info.device,
                "driver":info.driver,"driver_info":info.driver_info,
                "backend":format!("{:?}",info.backend),"device_type":format!("{:?}",info.device_type),
                "hardware":matches!(info.device_type,wgpu::DeviceType::DiscreteGpu|wgpu::DeviceType::IntegratedGpu)})
        }).collect()))
    })
}
impl Gpu {
    pub fn name(&self) -> &str {
        &self.label
    }
    pub fn new(width: u32, height: u32, hybrid: bool) -> Result<Self> {
        guarded(|| {
            inject("adapter")?;
            let instance = wgpu::Instance::new(
                wgpu::InstanceDescriptor::new_without_display_handle_from_env(),
            );
            let allow_software = std::env::var("RENDRIX_ALLOW_SOFTWARE_GPU").as_deref() == Ok("1");
            let adapters = instance.enumerate_adapters(wgpu::Backends::all());
            let mut adapters = pollster::block_on(adapters);
            // Respect WGPU_BACKEND filtering; prefer native DX12 among Windows adapters.
            if cfg!(target_os = "windows") {
                adapters.sort_by_key(|a| a.get_info().backend != wgpu::Backend::Dx12);
            }
            let info = adapters
                .iter()
                .map(|a| format!("{:?}", a.get_info()))
                .collect::<Vec<_>>()
                .join("; ");
            let adapter = adapters.into_iter().find(|a| {
                matches!(a.get_info().device_type, wgpu::DeviceType::DiscreteGpu | wgpu::DeviceType::IntegratedGpu) || allow_software
            }).with_context(|| format!("No hardware GPU adapter. Discovered: [{info}]. Install a supported Vulkan/Metal/DX12 driver or select cpu"))?;
            eprintln!("GPU adapter: {:?}", adapter.get_info());
            let software = !matches!(
                adapter.get_info().device_type,
                wgpu::DeviceType::DiscreteGpu | wgpu::DeviceType::IntegratedGpu
            );
            inject("device")?;
            let features = if hybrid {
                wgpu::Features::CLEAR_TEXTURE
            } else {
                wgpu::Features::empty()
            };
            ensure!(
                adapter.features().contains(features),
                "Adapter lacks required features {features:?}"
            );
            let (device, queue) =
                pollster::block_on(adapter.request_device(&wgpu::DeviceDescriptor {
                    required_features: features,
                    ..Default::default()
                }))
                .context("GPU device creation failed")?;
            let scope = device.push_error_scope(wgpu::ErrorFilter::Validation);
            inject("renderer")?;
            let handle = DeviceHandle {
                instance,
                adapter,
                device,
                queue,
            };
            let usage = if hybrid {
                wgpu::TextureUsages::RENDER_ATTACHMENT
            } else {
                wgpu::TextureUsages::STORAGE_BINDING
            };
            let buffer = BufferRenderer::new(
                BufferRendererConfig {
                    width,
                    height,
                    usage,
                },
                handle,
                0,
            );
            let renderer = if hybrid {
                let (renderer, resources) = vello_gpu::Renderer::new(
                    buffer.device(),
                    &vello_gpu::RenderTargetConfig {
                        format: wgpu::TextureFormat::Rgba8Unorm,
                        width: width as u16,
                        height: height as u16,
                    },
                );
                let depth = vello_gpu::Renderer::create_depth_texture_view(
                    buffer.device(),
                    &vello_gpu::RenderSize {
                        width: width as u16,
                        height: height as u16,
                    },
                );
                Raster::Hybrid {
                    renderer,
                    resources,
                    scene: vello_gpu::Scene::new(width as u16, height as u16),
                    depth,
                }
            } else {
                let renderer = vello::Renderer::new(
                    buffer.device(),
                    vello::RendererOptions {
                        use_cpu: false,
                        antialiasing_support: vello::AaSupport::area_only(),
                        ..Default::default()
                    },
                )
                .context("Vello compute renderer initialization failed")?;
                Raster::Compute {
                    renderer,
                    scene: vello::Scene::new(),
                }
            };
            if let Some(error) = pollster::block_on(scope.pop()) {
                bail!("GPU renderer validation failed: {error}");
            }
            let mut this = Self {
                buffer,
                renderer,
                label: format!(
                    "{}{}",
                    if hybrid { "hybrid" } else { "gpu" },
                    if software { "-software-test" } else { "" }
                ),
            };
            // Validate pipelines and readback before auto commits to this backend.
            this.render(Scene::new(), &mut Vec::new())
                .context("GPU initialization smoke frame failed")?;
            Ok(this)
        })
    }
    pub fn render(&mut self, commands: Scene, pixels: &mut Vec<u8>) -> Result<RenderTiming> {
        guarded(|| {
            let start = Instant::now();
            let buffer = &self.buffer;
            let size = buffer.size();
            let scope = buffer
                .device()
                .push_error_scope(wgpu::ErrorFilter::Validation);
            match &mut self.renderer {
                Raster::Compute { renderer, scene } => {
                    scene.reset();
                    VelloScenePainter::new(scene).append_scene(commands, Default::default());
                    renderer
                        .render_to_texture(
                            buffer.device(),
                            buffer.queue(),
                            scene,
                            &buffer.target_texture_view(),
                            &vello::RenderParams {
                                base_color: vello::peniko::Color::TRANSPARENT,
                                width: size.width,
                                height: size.height,
                                antialiasing_method: vello::AaConfig::Area,
                            },
                        )
                        .context("Vello rendering failed")?;
                }
                Raster::Hybrid {
                    renderer,
                    resources,
                    scene,
                    depth,
                } => {
                    scene.reset();
                    let mut encoder = buffer.device().create_command_encoder(&Default::default());
                    let mut cache = FxHashMap::default();
                    let mut bindings = FxHashMap::default();
                    let manager = ImageManager::new(
                        renderer,
                        resources,
                        buffer.device(),
                        buffer.queue(),
                        &mut encoder,
                        &mut cache,
                    );
                    VelloHybridScenePainter::new(
                        scene,
                        manager,
                        &mut bindings,
                        &buffer.device_handle,
                    )
                    .append_scene(commands, Default::default());
                    renderer.render(
                        scene,
                        resources,
                        buffer.device(),
                        buffer.queue(),
                        &mut encoder,
                        &vello_gpu::RenderSize {
                            width: size.width as u16,
                            height: size.height as u16,
                        },
                        &buffer.target_texture_view(),
                        Some(depth),
                        &vello_gpu::TextureBindings::new(),
                        vello_gpu::TargetInit::Clear(vello_gpu::ClearSettings::default()),
                    )?;
                    buffer.queue().submit([encoder.finish()]);
                    // Images were uploaded for this frame; release after the submitted render.
                    let mut cleanup = buffer.device().create_command_encoder(&Default::default());
                    for id in cache.values() {
                        renderer.destroy_image(resources, &mut cleanup, *id);
                    }
                    buffer.queue().submit([cleanup.finish()]);
                }
            }
            buffer.device().poll(wgpu::PollType::wait_indefinitely())?;
            if let Some(error) = pollster::block_on(scope.pop()) {
                bail!("GPU frame validation failed: {error}");
            }
            let raster_ms = start.elapsed().as_secs_f64() * 1000.0;
            let start = Instant::now();
            pixels.resize(size.width as usize * size.height as usize * 4, 0);
            buffer.copy_texture_to_buffer(pixels);
            Ok(RenderTiming {
                raster_ms,
                transfer_ms: start.elapsed().as_secs_f64() * 1000.0,
            })
        })
    }
}
