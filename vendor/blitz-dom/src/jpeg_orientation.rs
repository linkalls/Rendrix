//! Rendrix local patch. JPEG APP1 Orientation is applied to the cached raster.
//! Keep the supported prefix and tag contract aligned with the Bun size probe.

use image::metadata::Orientation;

pub(crate) fn jpeg_orientation(bytes: &[u8]) -> Orientation {
    Orientation::from_exif(read_orientation(&bytes[..bytes.len().min(64 * 1024)]).unwrap_or(1))
        .unwrap_or(Orientation::NoTransforms)
}

fn read_orientation(bytes: &[u8]) -> Option<u8> {
    if !bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return None;
    }
    let mut pos = 2;
    let mut frame = false;
    let mut orientation = None;
    while bytes.get(pos) == Some(&0xff) {
        pos += 1;
        while bytes.get(pos) == Some(&0xff) {
            pos += 1;
        }
        let marker = *bytes.get(pos)?;
        pos += 1;
        let len = usize::from(u16::from_be_bytes(
            bytes.get(pos..pos + 2)?.try_into().ok()?,
        ));
        if len < 2 {
            return None;
        }
        let data = bytes.get(pos + 2..pos + len)?;
        match marker {
            0xda => return frame.then_some(orientation.unwrap_or(1)),
            0xc0..=0xc2 => {
                let depth = *data.first()?;
                let component_count = usize::from(*data.get(5)?);
                if frame
                    || !(depth == 8 || (marker != 0xc0 && depth == 12))
                    || data.get(1..3)? == [0, 0]
                    || data.get(3..5)? == [0, 0]
                    || !(1..=4).contains(&component_count)
                    || len != 8 + 3 * component_count
                {
                    return None;
                }
                frame = true;
            }
            0xe0..=0xef | 0xfe | 0xc4 | 0xcc | 0xdb | 0xdd => {
                if marker == 0xe1
                    && orientation.is_none()
                    && let Some(exif) = data.strip_prefix(b"Exif\0\0")
                {
                    orientation = Some(tiff_orientation(exif).unwrap_or(1));
                }
            }
            _ => return None,
        }
        pos += len;
    }
    None
}

fn tiff_orientation(tiff: &[u8]) -> Option<u8> {
    let little = match tiff.get(..2)? {
        b"II" => true,
        b"MM" => false,
        _ => return None,
    };
    let u16_at = |offset: usize| {
        let bytes = tiff.get(offset..offset.checked_add(2)?)?.try_into().ok()?;
        Some(if little {
            u16::from_le_bytes(bytes)
        } else {
            u16::from_be_bytes(bytes)
        })
    };
    let u32_at = |offset: usize| {
        let bytes = tiff.get(offset..offset.checked_add(4)?)?.try_into().ok()?;
        Some(if little {
            u32::from_le_bytes(bytes)
        } else {
            u32::from_be_bytes(bytes)
        })
    };
    if u16_at(2)? != 42 {
        return None;
    }
    let first = usize::try_from(u32_at(4)?).ok()?;
    if first < 8 {
        return None;
    }
    let count = usize::from(u16_at(first)?);
    let entries = first.checked_add(2)?;
    let end = entries.checked_add(count * 12)?;
    tiff.get(end..end.checked_add(4)?)?;
    let mut orientation = None;
    for pos in (entries..end).step_by(12) {
        if u16_at(pos)? != 0x0112 {
            continue;
        }
        if orientation.is_some() || u16_at(pos + 2)? != 3 || u32_at(pos + 4)? != 1 {
            return None;
        }
        let value = u8::try_from(u16_at(pos + 8)?).ok()?;
        if !(1..=8).contains(&value) {
            return None;
        }
        orientation = Some(value);
    }
    orientation
}
