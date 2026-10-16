//! Inspect nominal glyph coverage; this does not replace a shaping/render test.
use anyhow::{Context, Result};
use skrifa::{FontRef, MetadataProvider};
fn main() -> Result<()> {
    let args: Vec<_> = std::env::args().collect();
    let path = args
        .get(1)
        .context("Usage: font-coverage FONT TEXT [FACE_INDEX]")?;
    let text = args
        .get(2)
        .context("Supply the text whose coverage should be checked")?;
    let index: u32 = args.get(3).map(|s| s.parse()).transpose()?.unwrap_or(0);
    let bytes = std::fs::read(path)?;
    let font = FontRef::from_index(&bytes, index)?;
    let charmap = font.charmap();
    let glyphs: Vec<_> = text
        .chars()
        .map(|ch| {
            serde_json::json!({"character":ch.to_string(),"codepoint":format!("U+{:04X}",ch as u32),
            "glyph_id":charmap.map(ch).map(|id| id.to_u32())})
        })
        .collect();
    let missing: String = text
        .chars()
        .filter(|ch| charmap.map(*ch).is_none())
        .collect();
    println!(
        "{}",
        serde_json::json!({"font":path,"face_index":index,"glyphs":glyphs,"missing":missing})
    );
    Ok(())
}
