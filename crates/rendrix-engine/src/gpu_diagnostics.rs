//! Byte-exact, dependency-free diagnostics for native GPU output.
//!
//! The fingerprint is a reproducible FNV-1a diagnostic token, NOT a
//! cryptographic checksum. All correctness decisions compare byte slices.
use serde::Serialize;

#[derive(Default)]
pub struct Fingerprint64(u64);

impl Fingerprint64 {
    pub fn new() -> Self {
        Self(0xcbf29ce484222325)
    }

    pub fn bytes(&mut self, data: &[u8]) {
        for &byte in data {
            self.0 ^= u64::from(byte);
            self.0 = self.0.wrapping_mul(0x100000001b3);
        }
    }

    pub fn u64(&mut self, value: u64) {
        self.bytes(&value.to_le_bytes());
    }

    pub fn u32(&mut self, value: u32) {
        self.bytes(&value.to_le_bytes());
    }

    pub fn f32(&mut self, value: f32) {
        self.u32(value.to_bits());
    }

    pub fn finish(&self) -> String {
        format!("{:016x}", self.0)
    }
}

pub fn fingerprint_bytes(bytes: &[u8]) -> String {
    let mut hash = Fingerprint64::new();
    hash.bytes(bytes);
    hash.finish()
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PixelDifference {
    pub first_byte: usize,
    pub first_pixel: [u8; 4],
    pub other_pixel: [u8; 4],
    pub first_xy: [usize; 2],
    pub first_channel: &'static str,
    pub differing_bytes: usize,
    pub differing_pixels: usize,
    pub maximum_channel_delta: u8,
    pub bounds_xyxy: [usize; 4],
}

/// Pixel boundaries and channels include alpha; never hide a 1-LSB mismatch.
/// Returns an error for differing buffer sizes or a non-RGBA shape.
pub fn compare_rgba(
    reference: &[u8],
    current: &[u8],
    width: usize,
    height: usize,
) -> Result<Option<PixelDifference>, &'static str> {
    let expected = width
        .checked_mul(height)
        .and_then(|n| n.checked_mul(4))
        .ok_or("RGBA dimensions overflow")?;
    if width == 0 || height == 0 || reference.len() != expected || current.len() != expected {
        return Err("RGBA buffers have an invalid shape");
    }
    let mut first_byte = None;
    let mut changed_bytes = 0;
    let mut changed_pixels = 0;
    let mut maximum = 0;
    let mut bounds = [usize::MAX, usize::MAX, 0, 0];

    for (index, (a, b)) in reference
        .as_chunks::<4>()
        .0
        .iter()
        .zip(current.as_chunks::<4>().0)
        .enumerate()
    {
        let mut differs = false;
        for channel in 0..4 {
            if a[channel] != b[channel] {
                first_byte.get_or_insert(index * 4 + channel);
                differs = true;
                changed_bytes += 1;
                maximum = maximum.max(a[channel].abs_diff(b[channel]));
            }
        }
        if differs {
            changed_pixels += 1;
            let x = index % width;
            let y = index / width;
            bounds[0] = bounds[0].min(x);
            bounds[1] = bounds[1].min(y);
            bounds[2] = bounds[2].max(x);
            bounds[3] = bounds[3].max(y);
        }
    }
    let Some(byte) = first_byte else {
        return Ok(None);
    };
    let pixel = (byte / 4) * 4;
    Ok(Some(PixelDifference {
        first_byte: byte,
        first_pixel: reference[pixel..pixel + 4].try_into().unwrap(),
        other_pixel: current[pixel..pixel + 4].try_into().unwrap(),
        first_xy: [(byte / 4) % width, (byte / 4) / width],
        first_channel: ["R", "G", "B", "A"][byte % 4],
        differing_bytes: changed_bytes,
        differing_pixels: changed_pixels,
        maximum_channel_delta: maximum,
        bounds_xyxy: bounds,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fingerprints_are_stable_and_sensitive_to_single_bytes() {
        assert_eq!(fingerprint_bytes(b""), "cbf29ce484222325");
        assert_eq!(fingerprint_bytes(b"hello"), "a430d84680aabd0b");
        assert_ne!(fingerprint_bytes(b"hello"), fingerprint_bytes(b"hellp"));
    }

    #[test]
    fn byte_exact_rgba_diff_reports_pixel_channel_and_bounds() {
        let first = [
            10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160,
        ];
        let mut changed = first;
        changed[6] += 1; // One blue LSB, pixel (1,0).
        changed[12] += 2; // Red, pixel (1,1).
        let diff = compare_rgba(&first, &changed, 2, 2).unwrap().unwrap();
        assert_eq!(diff.first_byte, 6);
        assert_eq!(diff.first_xy, [1, 0]);
        assert_eq!(diff.first_channel, "B");
        assert_eq!(diff.first_pixel, [50, 60, 70, 80]);
        assert_eq!(diff.other_pixel, [50, 60, 71, 80]);
        assert_eq!(diff.differing_pixels, 2);
        assert_eq!(diff.differing_bytes, 2);
        assert_eq!(diff.maximum_channel_delta, 2);
        assert_eq!(diff.bounds_xyxy, [1, 0, 1, 1]);
    }

    #[test]
    fn diff_includes_alpha_and_rejects_truncated_buffers() {
        let a = [0, 0, 0, 0];
        let b = [0, 0, 0, 1];
        assert_eq!(compare_rgba(&a, &a, 1, 1), Ok(None));
        assert_eq!(
            compare_rgba(&a, &b, 1, 1).unwrap().unwrap().first_channel,
            "A"
        );
        assert!(compare_rgba(&a, &b, 2, 1).is_err());
        assert!(compare_rgba(&a, &b, usize::MAX, 1).is_err());
    }
}
