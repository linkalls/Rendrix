//! Bounded local CSS text measurement, independent of rasterization.
use anyhow::{Context, Result, ensure};
use blitz_dom::{BaseDocument, DocumentConfig};
use blitz_html::DocumentHtmlParser;
use blitz_traits::shell::{ColorScheme, Viewport};
use parley::{FontContext, fontique::FontInfoOverride};
use serde::{Deserialize, Serialize};
use std::{
    fs::File,
    io::{self, Read, Write},
    path::PathBuf,
};

const LIMIT_REQUEST: usize = 32 * 1024;
const LIMIT_FONT: usize = 32 * 1024 * 1024;

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Transform {
    #[default]
    None,
    Uppercase,
    Lowercase,
    Capitalize,
}
impl Transform {
    fn css(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Uppercase => "uppercase",
            Self::Lowercase => "lowercase",
            Self::Capitalize => "capitalize",
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Request {
    text: String,
    font: Option<PathBuf>,
    font_size: f64,
    letter_spacing: f64,
    line_height: Option<f64>,
    #[serde(default)]
    text_transform: Transform,
}

#[derive(Debug, Serialize)]
struct Measurement {
    width: f64,
    height: f64,
}

fn valid_number(x: f64, min: f64, max: f64) -> bool {
    x.is_finite() && (min..=max).contains(&x)
}

fn read_font(path: PathBuf) -> Result<Vec<u8>> {
    ensure!(path.is_absolute(), "Expected an absolute local font path");
    #[cfg(windows)]
    ensure!(
        matches!(
            path.components().next(),
            Some(std::path::Component::Prefix(prefix))
                if matches!(prefix.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_))
        ),
        "Expected a font path on a local drive"
    );
    ensure!(
        path.metadata().is_ok_and(|status| status.is_file()),
        "Expected an ordinary local font file"
    );
    let file = File::open(&path).context("Could not open the local measurement font")?;
    let metadata = file.metadata()?;
    ensure!(
        metadata.is_file() && metadata.len() <= LIMIT_FONT as u64,
        "Expected a local font file of at most 32 MiB"
    );
    let mut bytes = Vec::new();
    file.take((LIMIT_FONT + 1) as u64).read_to_end(&mut bytes)?;
    ensure!(
        bytes.len() <= LIMIT_FONT
            && (bytes.starts_with(b"\x00\x01\x00\x00") || bytes.starts_with(b"OTTO")),
        "Expected a local TrueType or OpenType font of at most 32 MiB"
    );
    Ok(bytes)
}

fn escape_text(text: &str) -> String {
    let mut escaped = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '&' => escaped.push_str("&amp;"),
            '<' => escaped.push_str("&lt;"),
            '>' => escaped.push_str("&gt;"),
            _ => escaped.push(ch),
        }
    }
    escaped
}

fn measure(request: Request) -> Result<Measurement> {
    ensure!(
        request.text.chars().count() <= 4096
            && request
                .text
                .bytes()
                .filter(|&b| b == b'\n' || b == b'\r')
                .count()
                <= 128
            && !request.text.contains(['\t', '\0']),
        "Text metrics supports up to 4096 characters and 128 line breaks, with no tabs or NUL"
    );
    ensure!(
        valid_number(request.font_size, 1.0, 512.0)
            && valid_number(request.letter_spacing, -64.0, 64.0)
            && request
                .line_height
                .is_none_or(|h| valid_number(h, 0.0, 2048.0)),
        "Text metrics received an unsupported CSS pixel value"
    );
    if request.text.is_empty() {
        return Ok(Measurement {
            width: 0.0,
            height: 0.0,
        });
    }
    let face = match request.font {
        Some(path) => read_font(path)?,
        None => include_bytes!("../../../assets/Roboto.ttf").to_vec(),
    };
    let mut fonts = FontContext::new();
    let registered = fonts.collection.register_fonts(
        face.into(),
        Some(FontInfoOverride {
            family_name: Some("RendrixMeasurementFont"),
            ..Default::default()
        }),
    );
    ensure!(!registered.is_empty(), "No usable measurement font");
    let mut doc = BaseDocument::new(DocumentConfig {
        viewport: Some(Viewport::new(4096, 4096, 1.0, ColorScheme::Light)),
        font_ctx: Some(fonts),
        ..Default::default()
    });
    let line_height = request
        .line_height
        .map_or_else(|| "normal".into(), |h| format!("{h}px"));
    // Only validated numbers and a fixed keyword become CSS. Text cannot
    // add nodes, styles or resource requests to this measurement document.
    let html = format!(
        "<!doctype html><body><span id='measure' style='position:absolute;display:inline-block;white-space:pre;font-family:RendrixMeasurementFont;font-size:{}px;letter-spacing:{}px;line-height:{};text-transform:{}'>{}</span>",
        request.font_size,
        request.letter_spacing,
        line_height,
        request.text_transform.css(),
        escape_text(&request.text),
    );
    DocumentHtmlParser::parse_into_mutator(&mut doc.mutate(), &html);
    doc.resolve(0.0);
    doc.resolve(0.0);
    let id = doc
        .get_element_by_id("measure")
        .context("No text measurement node")?;
    let rectangle = doc
        .get_client_bounding_rect(id)
        .context("No text measurement layout box")?;
    let text_layout = doc
        .get_node(id)
        .and_then(|node| node.element_data())
        .and_then(|element| element.inline_layout_data.as_ref())
        .context("No inline text measurement layout")?;
    // The block's shrink-to-fit width is rounded up to a whole pixel.
    // Use the glyph advances instead, including preserved trailing spaces.
    let width = (f64::from(text_layout.layout.full_width()) * 64.0).round() / 64.0;
    let height = rectangle.height;
    ensure!(
        width.is_finite() && width >= 0.0 && height.is_finite() && height >= 0.0,
        "Invalid text measurement"
    );
    Ok(Measurement { width, height })
}

pub(crate) fn run() -> Result<()> {
    let mut data = Vec::new();
    io::stdin()
        .lock()
        .take((LIMIT_REQUEST + 1) as u64)
        .read_to_end(&mut data)?;
    ensure!(
        data.len() <= LIMIT_REQUEST,
        "Text measurement request exceeds 32 KiB"
    );
    let request: Request =
        serde_json::from_slice(&data).context("Invalid text measurement request")?;
    let metrics = measure(request)?;
    let mut stdout = io::stdout().lock();
    serde_json::to_writer(&mut stdout, &metrics)?;
    writeln!(stdout)?;
    Ok(())
}
