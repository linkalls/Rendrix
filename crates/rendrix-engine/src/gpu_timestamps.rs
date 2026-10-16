//! Optional diagnostic timestamps. Queue render interval includes submission gaps;
//! only the copy interval brackets commands in one encoder.
pub struct Timestamps {
    pub queries: wgpu::QuerySet,
    resolve: wgpu::Buffer,
    pub read: wgpu::Buffer,
}
impl Timestamps {
    pub fn new(device: &wgpu::Device) -> Self {
        Self {
            queries: device.create_query_set(&wgpu::QuerySetDescriptor {
                label: Some("Rendrix diagnostic timestamps"),
                ty: wgpu::QueryType::Timestamp,
                count: 3,
            }),
            resolve: device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("Rendrix timestamp resolve"),
                size: 24,
                usage: wgpu::BufferUsages::QUERY_RESOLVE | wgpu::BufferUsages::COPY_SRC,
                mapped_at_creation: false,
            }),
            read: device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("Rendrix timestamp read"),
                size: 24,
                usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            }),
        }
    }
    pub fn resolve(&self, encoder: &mut wgpu::CommandEncoder) {
        encoder.resolve_query_set(&self.queries, 0..3, &self.resolve, 0);
        encoder.copy_buffer_to_buffer(&self.resolve, 0, &self.read, 0, 24);
    }
}
