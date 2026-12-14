//! Bounded local CSS text measurement, independent of rasterization.
use anyhow::{Context, Result, ensure};
use blitz_dom::{BaseDocument, DocumentConfig, NodeId};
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
const LIMIT_FONT_STACK: usize = 64 * 1024 * 1024;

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

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum NumericSpacing {
    #[default]
    Normal,
    TabularNums,
    ProportionalNums,
}
impl NumericSpacing {
    fn css(self) -> &'static str {
        match self {
            Self::Normal => "normal",
            Self::TabularNums => "tabular-nums",
            Self::ProportionalNums => "proportional-nums",
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Request {
    text: String,
    font: Option<PathBuf>,
    font_stack: Option<Vec<Option<PathBuf>>>,
    font_size: f64,
    letter_spacing: f64,
    line_height: Option<f64>,
    #[serde(default)]
    text_transform: Transform,
    #[serde(default)]
    font_variant_numeric: NumericSpacing,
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

fn validate(request: &Request, min: f64, max: f64) -> Result<()> {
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
        valid_number(request.font_size, min, max)
            && valid_number(request.letter_spacing, -64.0, 64.0)
            && request
                .line_height
                .is_none_or(|h| valid_number(h, 0.0, 2048.0)),
        "Text metrics received an unsupported CSS pixel value"
    );
    ensure!(
        request
            .font_stack
            .as_ref()
            .is_none_or(|stack| request.font.is_none() && (2..=4).contains(&stack.len())),
        "Expected two to four fallback fonts instead of the single font field"
    );
    Ok(())
}

fn measure(request: Request) -> Result<Measurement> {
    validate(&request, 1.0, 512.0)?;
    if request.text.is_empty() {
        return Ok(Measurement {
            width: 0.0,
            height: 0.0,
        });
    }
    let fonts = prepare_fonts(&request)?;
    measure_span(&request.text, request.font_size, &request, &fonts)
}

struct PreparedFonts {
    context: FontContext,
    family_css: String,
}

fn prepare_fonts(request: &Request) -> Result<PreparedFonts> {
    let fallback = [request.font.clone()];
    let stack = request.font_stack.as_deref().unwrap_or(&fallback);
    let mut fonts = FontContext::new();
    let mut names = Vec::with_capacity(stack.len());
    let mut total_bytes = 0;
    for (index, path) in stack.iter().enumerate() {
        let face = match path {
            Some(path) => read_font(path.clone())?,
            None => include_bytes!("../../../assets/Roboto.ttf").to_vec(),
        };
        total_bytes += face.len();
        ensure!(
            total_bytes <= LIMIT_FONT_STACK,
            "Local font stack exceeds 64 MiB"
        );
        // Generate aliases rather than inserting filenames or family names into CSS.
        let name = if index == 0 {
            "RendrixMeasurementFont".to_string()
        } else {
            format!("RendrixMeasurementFont{index}")
        };
        let registered = fonts.collection.register_fonts(
            face.into(),
            Some(FontInfoOverride {
                family_name: Some(&name),
                ..Default::default()
            }),
        );
        ensure!(!registered.is_empty(), "No usable measurement font");
        names.push(name);
    }
    Ok(PreparedFonts {
        context: fonts,
        family_css: names.join(","),
    })
}

fn measure_span(
    text: &str,
    font_size: f64,
    request: &Request,
    fonts: &PreparedFonts,
) -> Result<Measurement> {
    if text.is_empty() {
        return Ok(Measurement {
            width: 0.0,
            height: 0.0,
        });
    }
    let mut doc = BaseDocument::new(DocumentConfig {
        viewport: Some(Viewport::new(4096, 4096, 1.0, ColorScheme::Light)),
        font_ctx: Some(fonts.context.clone()),
        ..Default::default()
    });
    let line_height = request
        .line_height
        .map_or_else(|| "normal".into(), |h| format!("{h}px"));
    // Only validated numbers and a fixed keyword become CSS. Text cannot
    // add nodes, styles or resource requests to this measurement document.
    let html = format!(
        "<!doctype html><body><span id='measure' style='position:absolute;display:inline-block;white-space:pre;font-family:{};font-size:{}px;letter-spacing:{}px;line-height:{};text-transform:{};font-variant-numeric:{}'>{}</span>",
        fonts.family_css,
        font_size,
        request.letter_spacing,
        line_height,
        request.text_transform.css(),
        request.font_variant_numeric.css(),
        escape_text(text),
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
    let width = inline_span_width(&doc, id)?;
    let height = rectangle.height;
    ensure!(height.is_finite() && height >= 0.0, "Invalid text height");
    Ok(Measurement { width, height })
}

fn inline_span_width(doc: &BaseDocument, id: NodeId) -> Result<f64> {
    let text_layout = doc
        .get_node(id)
        .and_then(|node| node.element_data())
        .and_then(|element| element.inline_layout_data.as_ref())
        .context("No inline text measurement layout")?;
    // The block's shrink-to-fit width is rounded up to a whole pixel.
    // Use the glyph advances instead, including preserved trailing spaces.
    let width = (f64::from(text_layout.layout.full_width()) * 64.0).round() / 64.0;
    ensure!(width.is_finite() && width >= 0.0, "Invalid text width");
    Ok(width)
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

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Fit {
    text: String,
    font: Option<PathBuf>,
    font_stack: Option<Vec<Option<PathBuf>>>,
    max_font_size: f64,
    max_box_width: f64,
    max_lines: usize,
    japanese_parts: Option<Vec<Vec<String>>>,
    letter_spacing: f64,
    line_height: Option<f64>,
    #[serde(default)]
    text_transform: Transform,
    #[serde(default)]
    font_variant_numeric: NumericSpacing,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FitResult {
    font_size: f64,
    lines: Vec<String>,
}

// String.trimStart/End use ECMAScript whitespace, not Unicode White_Space.
fn js_trim_space(c: char) -> bool {
    matches!(
        c,
        '\u{0009}'..='\u{000d}' | ' ' | '\u{00a0}' | '\u{1680}'
            | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}'
            | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}'
    )
}

// Quantize downward without losing a centipixel to floating-point multiplication.
fn font_units(size: f64) -> u32 {
    let nearest = (size * 100.0).round() as u32;
    if f64::from(nearest) / 100.0 > size {
        nearest - 1
    } else {
        nearest
    }
}

fn measure_fit_spans<'a>(
    paragraphs: &'a [Vec<String>],
    style: &Request,
    font: &PreparedFonts,
    size: f64,
) -> Result<std::collections::HashMap<&'a str, f64>> {
    use std::fmt::Write as _;
    let mut widths = std::collections::HashMap::<&str, f64>::new();
    widths.insert("", 0.0);
    let mut parts = Vec::new();
    for word in paragraphs.iter().flatten() {
        for token in [word.as_str(), word.trim_start_matches(js_trim_space)] {
            if let std::collections::hash_map::Entry::Vacant(entry) = widths.entry(token) {
                entry.insert(0.0);
                parts.push(token);
            }
        }
    }
    if parts.is_empty() {
        return Ok(widths);
    }
    let mut html = format!(
        "<!doctype html><head><style>span{{position:absolute;display:inline-block;white-space:pre;font-family:{};font-size:{size}px;letter-spacing:{}px;line-height:{};text-transform:{};font-variant-numeric:{}}}</style></head><body>",
        font.family_css,
        style.letter_spacing,
        style
            .line_height
            .map_or_else(|| "normal".into(), |h| format!("{h}px")),
        style.text_transform.css(),
        style.font_variant_numeric.css(),
    );
    for (i, token) in parts.iter().enumerate() {
        write!(html, "<span id='m{i}'>{}</span>", escape_text(token))?;
    }
    let mut doc = BaseDocument::new(DocumentConfig {
        viewport: Some(Viewport::new(4096, 4096, 1.0, ColorScheme::Light)),
        font_ctx: Some(font.context.clone()),
        ..Default::default()
    });
    DocumentHtmlParser::parse_into_mutator(&mut doc.mutate(), &html);
    doc.resolve(0.0);
    doc.resolve(0.0);
    for (i, token) in parts.into_iter().enumerate() {
        let id = doc
            .get_element_by_id(&format!("m{i}"))
            .context("No fit measurement node")?;
        let width = inline_span_width(&doc, id)?;
        widths.insert(token, width);
    }
    Ok(widths)
}

fn layout_lines(
    paragraphs: &[Vec<String>],
    style: &Request,
    font: &PreparedFonts,
    size: f64,
    max_width: f64,
    max_lines: usize,
    japanese: bool,
) -> Result<Option<Vec<String>>> {
    // Isolate tokens as absolutely positioned spans in one native document
    // per candidate size. This preserves separate advances and amortizes
    // styling and font/layout setup without joining neighboring words.
    let widths = measure_fit_spans(paragraphs, style, font, size)?;
    let width = |token| {
        widths
            .get(token)
            .copied()
            .context("Missing fit token width")
    };
    let mut lines = Vec::new();
    for words in paragraphs {
        if lines.len() >= max_lines {
            return Ok(None);
        }
        let mut line = String::new();
        let mut advance = 0.0;
        for token in words {
            let token = token.as_str();
            let current = width(token)?;
            if (advance + current).ceil() <= max_width {
                line.push_str(token);
                advance += current;
                continue;
            }
            if lines.len() + 1 >= max_lines || (japanese && line.is_empty()) {
                return Ok(None);
            }
            let trimmed = token.trim_start_matches(js_trim_space);
            let measured = width(trimmed)?;
            if measured.ceil() > max_width {
                return Ok(None);
            }
            lines.push(line.trim_end_matches(js_trim_space).to_owned());
            line.clear();
            line.push_str(trimmed);
            advance = measured;
        }
        lines.push(line.trim_end_matches(js_trim_space).to_owned());
    }
    Ok(Some(lines))
}

fn fit(req: Fit) -> Result<FitResult> {
    ensure!(
        req.max_box_width.is_finite() && req.max_box_width >= 0.0,
        "Invalid box width"
    );
    ensure!((1..=4096).contains(&req.max_lines), "Invalid line limit");
    let style = Request {
        text: req.text,
        font: req.font,
        font_stack: req.font_stack,
        font_size: req.max_font_size,
        letter_spacing: req.letter_spacing,
        line_height: req.line_height,
        text_transform: req.text_transform,
        font_variant_numeric: req.font_variant_numeric,
    };
    validate(&style, 0.1, 2000.0)?;
    let japanese = req.japanese_parts.is_some();
    let paragraphs = if let Some(parts) = req.japanese_parts {
        let count: usize = parts.iter().map(Vec::len).sum();
        ensure!(
            (1..=96).contains(&count)
                && parts.iter().all(|p| !p.is_empty())
                && parts.iter().flatten().all(|p| !p.contains(['\r', '\n'])),
            "Invalid Japanese wrap parts"
        );
        let joined = parts
            .iter()
            .map(|line| line.concat())
            .collect::<Vec<_>>()
            .join("\n");
        ensure!(
            joined == style.text.replace("\r\n", "\n").replace('\r', "\n"),
            "Japanese wrap parts do not match the input text"
        );
        parts
    } else {
        let words: Vec<String> = style
            .text
            .split(' ')
            .enumerate()
            .map(|(index, token)| {
                if index == 0 {
                    token.to_owned()
                } else {
                    format!(" {token}")
                }
            })
            .collect();
        ensure!(words.len() <= 96, "Too many text parts for bounded fit");
        vec![words]
    };
    let cap = font_units(style.font_size);
    if style.text.is_empty() {
        return Ok(FitResult {
            font_size: f64::from(cap) / 100.0,
            lines: vec![String::new()],
        });
    }
    let font = prepare_fonts(&style)?;
    let layout = |size| {
        layout_lines(
            &paragraphs,
            &style,
            &font,
            size,
            req.max_box_width,
            req.max_lines,
            japanese,
        )
    };
    let cap_size = f64::from(cap) / 100.0;
    if let Some(lines) = layout(cap_size)? {
        return Ok(FitResult {
            font_size: cap_size,
            lines,
        });
    }
    let mut lo = 10;
    let mut hi = cap - 1;
    let mut best = FitResult {
        font_size: 0.1,
        lines: Vec::new(),
    };
    while lo <= hi {
        let mid = lo + (hi - lo) / 2;
        let size = f64::from(mid) / 100.0;
        if let Some(lines) = layout(size)? {
            best = FitResult {
                font_size: size,
                lines,
            };
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    Ok(best)
}

pub(crate) fn run_fit() -> Result<()> {
    let mut data = Vec::new();
    io::stdin()
        .lock()
        .take((LIMIT_REQUEST + 1) as u64)
        .read_to_end(&mut data)?;
    ensure!(data.len() <= LIMIT_REQUEST, "Request exceeds 32 KiB");
    let res = fit(serde_json::from_slice(&data)?)?;
    let stdout = io::stdout();
    serde_json::to_writer(stdout.lock(), &res)?;
    Ok(())
}
