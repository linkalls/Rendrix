use crate::RenderTiming;
use anyhow::{Context, Result, bail, ensure};
use anyrender::{PaintScene, recording::Scene};
use anyrender_vello::VelloScenePainter;
use anyrender_vello_hybrid::{ImageManager, VelloHybridScenePainter};
use rustc_hash::FxHashMap;
use std::{
    panic::{AssertUnwindSafe, catch_unwind},
    sync::{Arc, Mutex, mpsc},
    time::{Duration, Instant},
};
use wgpu_context::DeviceHandle;

/// Offscreen target owned by Rendrix, with one separately retained map buffer.
struct Target {
    device_handle: DeviceHandle,
    view: wgpu::TextureView,
}
impl Target {
    fn new(
        width: u32,
        height: u32,
        usage: wgpu::TextureUsages,
        device_handle: DeviceHandle,
    ) -> Self {
        let texture = device_handle
            .device
            .create_texture(&wgpu::TextureDescriptor {
                label: Some("Rendrix offscreen RGBA"),
                size: wgpu::Extent3d {
                    width,
                    height,
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: wgpu::TextureFormat::Rgba8Unorm,
                usage: usage | wgpu::TextureUsages::COPY_SRC,
                view_formats: &[],
            });
        Self {
            device_handle,
            view: texture.create_view(&Default::default()),
        }
    }
    fn device(&self) -> &wgpu::Device {
        &self.device_handle.device
    }
    fn queue(&self) -> &wgpu::Queue {
        &self.device_handle.queue
    }
    fn size(&self) -> wgpu::Extent3d {
        self.view.texture().size()
    }
    fn target_texture_view(&self) -> wgpu::TextureView {
        self.view.clone()
    }
}

pub struct Gpu {
    pub profile: std::collections::BTreeMap<&'static str, f64>,
    buffer: Target,
    renderer: Raster,
    label: String,
    readback: wgpu::Buffer,
    device_lost: Arc<Mutex<Option<String>>>,
    initialized: bool,
    timestamps: Option<crate::gpu_timestamps::Timestamps>,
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
/// Optional strict verification replays the exact immutable GPU recording.
/// Never downgrade a pixel mismatch to a tolerance-based "success".
fn verification_replays(value: Option<&str>) -> Result<usize> {
    let Some(value) = value else {
        return Ok(0);
    };
    let count: usize = value
        .parse()
        .context("RENDRIX_GPU_VERIFY_REPLAYS must be an integer from 0 to 8")?;
    ensure!(count <= 8, "RENDRIX_GPU_VERIFY_REPLAYS must be <= 8");
    Ok(count)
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
            let mut features = if hybrid {
                wgpu::Features::CLEAR_TEXTURE
            } else {
                wgpu::Features::empty()
            };
            ensure!(
                adapter.features().contains(features),
                "Adapter lacks required features {features:?}"
            );
            let timestamp_features =
                wgpu::Features::TIMESTAMP_QUERY | wgpu::Features::TIMESTAMP_QUERY_INSIDE_ENCODERS;
            let timestamps = std::env::var("RENDRIX_GPU_TIMESTAMPS").as_deref() == Ok("1")
                && adapter.features().contains(timestamp_features);
            if timestamps {
                features |= timestamp_features;
            }
            eprintln!(
                "GPU timestamp queries: {} (opt in with RENDRIX_GPU_TIMESTAMPS=1)",
                if timestamps {
                    "enabled"
                } else {
                    "disabled or unavailable"
                }
            );
            let (device, queue) =
                pollster::block_on(adapter.request_device(&wgpu::DeviceDescriptor {
                    required_features: features,
                    ..Default::default()
                }))
                .context("GPU device creation failed")?;
            let device_lost = Arc::new(Mutex::new(None));
            let lost = Arc::clone(&device_lost);
            device.set_device_lost_callback(move |reason, message| {
                *lost.lock().unwrap() = Some(format!("GPU device lost ({reason:?}): {message}"));
            });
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
            let buffer = Target::new(width, height, usage, handle);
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
            let readback = buffer.device().create_buffer(&wgpu::BufferDescriptor {
                label: Some("Rendrix persistent readback"),
                size: u64::from((width * 4).next_multiple_of(256)) * u64::from(height),
                usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            });
            let timestamps =
                timestamps.then(|| crate::gpu_timestamps::Timestamps::new(buffer.device()));
            let mut this = Self {
                profile: Default::default(),
                buffer,
                renderer,
                readback,
                device_lost,
                initialized: false,
                timestamps,
                label: format!(
                    "{}{}",
                    if hybrid { "hybrid" } else { "gpu" },
                    if software { "-software-test" } else { "" }
                ),
            };
            // Validate pipelines and readback before auto commits to this backend.
            this.render(Scene::new(), &mut Vec::new())
                .context("GPU initialization smoke frame failed")?;
            this.initialized = true;
            Ok(this)
        })
    }
    pub fn render(&mut self, commands: Scene, pixels: &mut Vec<u8>) -> Result<RenderTiming> {
        // The initialization smoke frame is excluded. Actual compositions are
        // verified only when explicitly requested, to preserve default speed.
        let repeats = if self.initialized {
            verification_replays(std::env::var("RENDRIX_GPU_VERIFY_REPLAYS").ok().as_deref())?
        } else {
            0
        };
        if repeats == 0 {
            return self.render_once(commands, pixels);
        }
        let immutable = commands.clone();
        let mut timing = self.render_once(commands, pixels)?;
        let reference = pixels.clone();
        let first_profile = self.profile.clone();
        let start = Instant::now();
        for attempt in 0..repeats {
            let mut replay = Vec::new();
            let next_timing = self.render_once(immutable.clone(), &mut replay)?;
            timing.raster_ms += next_timing.raster_ms;
            timing.transfer_ms += next_timing.transfer_ms;
            if replay != reference {
                // An error ends the export and prevents publishing a misleading
                // MP4. We cannot safely claim a driver/shader fix here.
                let first = reference
                    .iter()
                    .zip(replay.iter())
                    .position(|(a, b)| a != b);
                let differing = reference
                    .iter()
                    .zip(replay.iter())
                    .filter(|(a, b)| a != b)
                    .count();
                bail!(
                    "GPU strict replay mismatch at attempt {}/{repeats}: first_byte={first:?}, differing_bytes={differing}, reference_len={}, replay_len={}; export aborted (GPU determinism is unverified)",
                    attempt + 1,
                    reference.len(),
                    replay.len()
                );
            }
        }
        self.profile = first_profile;
        self.profile.insert(
            "strict_replay_validation_ms",
            start.elapsed().as_secs_f64() * 1000.0,
        );
        Ok(timing)
    }

    fn render_once(&mut self, commands: Scene, pixels: &mut Vec<u8>) -> Result<RenderTiming> {
        guarded(|| {
            if self.initialized
                && std::env::var("RENDRIX_TEST_GPU_FRAME_FAILURE").as_deref() == Ok("1")
            {
                bail!("Simulated GPU frame failure after initialization");
            }
            if let Some(reason) = self.device_lost.lock().unwrap().as_ref() {
                bail!("{reason}");
            }
            let start = Instant::now();
            let buffer = &self.buffer;
            let size = buffer.size();
            let scope = buffer
                .device()
                .push_error_scope(wgpu::ErrorFilter::Validation);
            let mut phases = std::collections::BTreeMap::new();
            let hybrid_timing = matches!(&self.renderer, Raster::Hybrid { .. });
            if let Some(ts) = &self.timestamps
                && !hybrid_timing
            {
                let mut marker = buffer.device().create_command_encoder(&Default::default());
                marker.write_timestamp(&ts.queries, 0);
                buffer.queue().submit([marker.finish()]);
            }
            match &mut self.renderer {
                Raster::Compute { renderer, scene } => {
                    scene.reset();
                    let prepare = Instant::now();
                    VelloScenePainter::new(scene).append_scene(commands, Default::default());
                    phases.insert(
                        "command_replay_ms",
                        prepare.elapsed().as_secs_f64() * 1000.0,
                    );
                    let submit = Instant::now();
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
                    phases.insert(
                        "prepare_submit_api_ms",
                        submit.elapsed().as_secs_f64() * 1000.0,
                    );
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
                    let prepare = Instant::now();
                    VelloHybridScenePainter::new(
                        scene,
                        manager,
                        &mut bindings,
                        &buffer.device_handle,
                    )
                    .append_scene(commands, Default::default());
                    phases.insert(
                        "command_replay_ms",
                        prepare.elapsed().as_secs_f64() * 1000.0,
                    );
                    let submit = Instant::now();
                    if let Some(ts) = &self.timestamps {
                        encoder.write_timestamp(&ts.queries, 0);
                    }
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
                    if let Some(ts) = &self.timestamps {
                        encoder.write_timestamp(&ts.queries, 1);
                    }
                    buffer.queue().submit([encoder.finish()]);
                    phases.insert(
                        "prepare_submit_api_ms",
                        submit.elapsed().as_secs_f64() * 1000.0,
                    );
                    // Images were uploaded for this frame; release after the submitted render.
                    let mut cleanup = buffer.device().create_command_encoder(&Default::default());
                    for id in cache.values() {
                        renderer.destroy_image(resources, &mut cleanup, *id);
                    }
                    buffer.queue().submit([cleanup.finish()]);
                }
            }
            // Preparation/submission only. Completion is waited once, with the
            // subsequent copy submission, in transfer_ms. Queue order preserves frames.
            let raster_ms = start.elapsed().as_secs_f64() * 1000.0;
            let start = Instant::now();
            pixels.resize(size.width as usize * size.height as usize * 4, 0);
            let row_bytes = size.width as usize * 4;
            let padded = row_bytes.next_multiple_of(256);
            let mut copy =
                buffer
                    .device()
                    .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                        label: Some("Rendrix ordered readback"),
                    });
            let copy_start = Instant::now();
            if let Some(ts) = &self.timestamps {
                if !hybrid_timing {
                    copy.write_timestamp(&ts.queries, 1);
                }
                copy.write_timestamp(&ts.queries, 2);
            }
            copy.copy_texture_to_buffer(
                buffer.target_texture_view().texture().as_image_copy(),
                wgpu::TexelCopyBufferInfo {
                    buffer: &self.readback,
                    layout: wgpu::TexelCopyBufferLayout {
                        offset: 0,
                        bytes_per_row: Some(padded as u32),
                        rows_per_image: None,
                    },
                },
                size,
            );
            if let Some(ts) = &self.timestamps {
                copy.write_timestamp(&ts.queries, 3);
                ts.resolve(&mut copy);
            }
            let submission = buffer.queue().submit([copy.finish()]);
            phases.insert(
                "copy_prepare_submit_ms",
                copy_start.elapsed().as_secs_f64() * 1000.0,
            );
            let (ts_sender, ts_receiver) = mpsc::sync_channel(1);
            if let Some(ts) = &self.timestamps {
                ts.read
                    .slice(..)
                    .map_async(wgpu::MapMode::Read, move |result| {
                        let _ = ts_sender.send(result);
                    });
            }
            let map_start = Instant::now();
            let (sender, receiver) = mpsc::sync_channel(1);
            self.readback
                .slice(..)
                .map_async(wgpu::MapMode::Read, move |result| {
                    let _ = sender.send(result);
                });
            let wait_start = Instant::now();
            buffer
                .device()
                .poll(wgpu::PollType::Wait {
                    submission_index: Some(submission),
                    timeout: Some(Duration::from_secs(30)),
                })
                .context("GPU completion failed or exceeded 30 seconds")?;
            phases.insert(
                "completion_wait_ms",
                wait_start.elapsed().as_secs_f64() * 1000.0,
            );
            if let Some(reason) = self.device_lost.lock().unwrap().as_ref() {
                bail!("{reason}");
            }
            receiver
                .recv_timeout(Duration::from_secs(1))
                .context("GPU readback callback did not complete")?
                .context("GPU readback mapping failed")?;
            phases.insert(
                "map_request_to_ready_ms",
                map_start.elapsed().as_secs_f64() * 1000.0,
            );
            let unpack_start = Instant::now();
            let mapped = self.readback.slice(..).get_mapped_range()?;
            for (source, destination) in mapped
                .chunks_exact(padded)
                .zip(pixels.chunks_exact_mut(row_bytes))
            {
                destination.copy_from_slice(&source[..row_bytes]);
            }
            drop(mapped);
            self.readback.unmap();
            phases.insert(
                "cpu_unpack_ms",
                unpack_start.elapsed().as_secs_f64() * 1000.0,
            );
            if let Some(ts) = &self.timestamps {
                ts_receiver
                    .recv_timeout(Duration::from_secs(1))
                    .context("Timestamp map callback timeout")??;
                let values = ts.read.slice(..).get_mapped_range()?;
                let ticks: Vec<u64> = values
                    .as_chunks::<8>()
                    .0
                    .iter()
                    .copied()
                    .map(u64::from_le_bytes)
                    .collect();
                let period_ms = f64::from(buffer.queue().get_timestamp_period()) / 1_000_000.0;
                phases.insert(
                    if hybrid_timing {
                        "gpu_render_execution_ms"
                    } else {
                        "gpu_render_queue_interval_ms"
                    },
                    ticks[1].wrapping_sub(ticks[0]) as f64 * period_ms,
                );
                phases.insert(
                    "gpu_texture_copy_ms",
                    ticks[3].wrapping_sub(ticks[2]) as f64 * period_ms,
                );
                drop(values);
                ts.read.unmap();
            }
            if let Some(error) = pollster::block_on(scope.pop()) {
                bail!("GPU frame validation failed: {error}");
            }
            self.profile = phases;
            Ok(RenderTiming {
                raster_ms,
                transfer_ms: start.elapsed().as_secs_f64() * 1000.0,
            })
        })
    }
}

#[cfg(test)]
mod verification_tests {
    use super::verification_replays;
    #[test]
    fn replay_count_is_bounded_and_explicit() {
        assert_eq!(verification_replays(None).unwrap(), 0);
        assert_eq!(verification_replays(Some("0")).unwrap(), 0);
        assert_eq!(verification_replays(Some("3")).unwrap(), 3);
        assert!(verification_replays(Some("9")).is_err());
        assert!(verification_replays(Some("-1")).is_err());
        assert!(verification_replays(Some("not-a-number")).is_err());
    }
}
