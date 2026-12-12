use anyhow::{Context, Result, ensure};
use std::io::{self, Read, Write};

const MAX_FONT_BYTES: usize = 32 * 1024 * 1024;

fn unpack(bytes: &[u8]) -> Result<Vec<u8>> {
    // https://www.w3.org/TR/WOFF2/#woff20Header
    ensure!(
        (48..=MAX_FONT_BYTES).contains(&bytes.len()) && &bytes[..4] == b"wOF2",
        "Invalid WOFF2 header or input size"
    );
    let flavor = &bytes[4..8];
    ensure!(
        flavor == b"\0\x01\0\0" || flavor == b"OTTO",
        "WOFF2 needs a single TrueType or OpenType face"
    );
    let u32_at = |i| u32::from_be_bytes(bytes[i..i + 4].try_into().unwrap()) as usize;
    let table_count = u16::from_be_bytes([bytes[12], bytes[13]]) as usize;
    let declared = u32_at(16);
    ensure!(
        u32_at(8) == bytes.len()
            && (1..=256).contains(&table_count)
            && (12 + 16 * table_count..=MAX_FONT_BYTES).contains(&declared),
        "Invalid WOFF2 file length, table count or declared font size"
    );
    // The pinned wuff decoder checks compression ratio, decompression length
    // and glyph transforms. Its Brotli output buffer is bounded independently
    // of the file header; the reconstructed sfnt can differ from totalSfntSize.
    let sfnt = wuff::decompress_woff2(bytes).context("Invalid WOFF2 data")?;
    ensure!(
        (12..=MAX_FONT_BYTES).contains(&sfnt.len()) && &sfnt[..4] == flavor,
        "Invalid or oversized reconstructed WOFF2 face"
    );
    Ok(sfnt)
}

pub fn run() -> Result<()> {
    let mut bytes = Vec::new();
    io::stdin()
        .lock()
        .take((MAX_FONT_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .context("Reading WOFF2 from stdin")?;
    let sfnt = unpack(&bytes)?;
    io::stdout().lock().write_all(&sfnt)?;
    Ok(())
}
