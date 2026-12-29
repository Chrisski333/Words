// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Converts a PDF file into a text document (HTML for the editor): the characters of each page
// are put together into lines and paragraphs (with font, size, weight, slant and colour),
// centred and indented paragraphs are recognised, hyphens at line ends are removed, pictures
// are placed between the paragraphs, and pages without text (scans) become pictures. Text
// columns become column sections and tables become tables (layout.rs).

use super::document::Document;
use super::graphics::decode_image;
use super::layout::{analyse, Block};
use super::render::{RenderOptions, Renderer, TextChar};

const MAX_PAGES: usize = 2000;
const IMAGE_DPI: f64 = 150.0;
const PX_PER_POINT: f64 = 96.0 / 72.0;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Converted {
    pub html: String,
    /// The size of the first page in millimetres.
    pub page_width: f64,
    pub page_height: f64,
}

#[derive(Clone)]
pub(crate) struct Line {
    pub(crate) chars: Vec<TextChar>,
    pub(crate) left: f64,
    pub(crate) right: f64,
    pub(crate) baseline: f64,
    pub(crate) size: f64,
    pub(crate) text: String,
}

enum Item {
    Paragraph { top: f64, lines: Vec<Line> },
    Image { top: f64, png: Vec<u8>, width: f64, height: f64 },
    /// Ready HTML (a column section or a table).
    Html { top: f64, html: String },
}

impl Item {
    fn top(&self) -> f64 {
        match self {
            Item::Paragraph { top, .. } | Item::Image { top, .. } | Item::Html { top, .. } => *top,
        }
    }
}

pub fn base64(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = (b[0] as u32) << 16 | (b[1] as u32) << 8 | b[2] as u32;
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    out
}

fn escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// "LiberationSans" -> "Liberation Sans"; drops "MT" and "PS" suffixes; standard fonts are
/// replaced by their usual system counterparts.
fn family_for(c: &TextChar) -> String {
    let Some(font) = &c.font else { return String::new() };
    let raw = font.family_name();
    let name = raw.trim_end_matches("PSMT").trim_end_matches("MT").trim_end_matches("PS");
    let mut spaced = String::new();
    let mut prev_lower = false;
    for ch in name.chars() {
        if ch.is_uppercase() && prev_lower {
            spaced.push(' ');
        }
        prev_lower = ch.is_lowercase();
        spaced.push(ch);
    }
    if let Some(installed) = crate::fonts::installed_family(name) {
        return installed;
    }
    match spaced.as_str() {
        "Helvetica" => "Arial".into(),
        "Times" => "Times New Roman".into(),
        "Courier" => "Courier New".into(),
        _ => spaced,
    }
}

fn style_for(c: &TextChar) -> String {
    let mut style = String::new();
    let family = family_for(c);
    if !family.is_empty() {
        style.push_str(&format!("font-family: '{}'; ", family.replace(['\'', '"', ';', '<', '>'], "")));
    }
    if c.font_size > 0.5 {
        style.push_str(&format!("font-size: {}pt; ", (c.font_size * 2.0).round() / 2.0));
    }
    if let Some(f) = &c.font {
        if f.bold {
            style.push_str("font-weight: bold; ");
        }
        if f.italic {
            style.push_str("font-style: italic; ");
        }
    }
    if c.color[0] as u32 + c.color[1] as u32 + c.color[2] as u32 > 30 {
        style.push_str(&format!("color: #{:02x}{:02x}{:02x}; ", c.color[0], c.color[1], c.color[2]));
    }
    style.trim_end().to_string()
}

fn same_format(a: &TextChar, b: &TextChar) -> bool {
    let same_font = match (&a.font, &b.font) {
        (Some(x), Some(y)) => std::sync::Arc::ptr_eq(x, y),
        (None, None) => true,
        _ => false,
    };
    same_font && (a.font_size - b.font_size).abs() < 0.25 && a.color == b.color
}

/// Groups the characters of a page into lines (in the order of the content).
fn lines_of(chars: &[TextChar]) -> Vec<Line> {
    let mut lines: Vec<Line> = Vec::new();
    for c in chars {
        if c.text.is_empty() {
            continue;
        }
        if let Some(line) = lines.last_mut() {
            let p = line.chars.last().unwrap();
            let size = c.font_size.max(p.font_size).max(1.0);
            let same_line = (c.origin.y - p.origin.y).abs() < size * 0.5
                && c.angle.abs() < 1.0
                && c.origin.x > p.origin.x - size * 0.5
                && c.origin.x - (p.origin.x + p.advance) < size * 3.0;
            if same_line {
                let gap = c.origin.x - (p.origin.x + p.advance);
                if gap > size * 0.2 && !line.text.ends_with(' ') && !c.text.starts_with(' ') {
                    let mut space = p.clone();
                    space.text = " ".into();
                    space.origin.x = p.origin.x + p.advance;
                    space.advance = gap;
                    line.chars.push(space);
                    line.text.push(' ');
                }
                line.chars.push(c.clone());
                line.text.push_str(&c.text);
                line.right = line.right.max(c.origin.x + c.advance);
                line.size = line.size.max(c.font_size);
                continue;
            }
        }
        lines.push(Line { chars: vec![c.clone()], left: c.origin.x, right: c.origin.x + c.advance, baseline: c.origin.y, size: c.font_size, text: c.text.clone() });
    }
    lines.retain(|l| !l.text.trim().is_empty());
    lines
}

fn starts_item(text: &str) -> bool {
    let t: Vec<char> = text.trim().chars().collect();
    if t.is_empty() {
        return false;
    }
    if "•‣◦▪–-*·".contains(t[0]) && t.len() > 1 && t[1].is_whitespace() {
        return true;
    }
    let digits = t.iter().take_while(|c| c.is_ascii_digit()).count();
    digits > 0 && digits < 4 && digits + 1 < t.len() && (t[digits] == '.' || t[digits] == ')') && t[digits + 1].is_whitespace()
}

/// Puts lines together into paragraphs.
fn paragraphs_of(lines: Vec<Line>, text_left: f64, text_right: f64) -> Vec<Item> {
    let width = (text_right - text_left).max(1.0);
    let mut items: Vec<Item> = Vec::new();
    for line in lines {
        if let Some(Item::Paragraph { lines: para, .. }) = items.last_mut() {
            let previous = para.last().unwrap();
            let gap = line.baseline - previous.baseline;
            let size = previous.size.max(line.size);
            let join = gap > 0.0
                && gap < size * 1.7
                && (previous.size - line.size).abs() < 1.0
                && previous.right > text_left + width * 0.75
                && !starts_item(&line.text)
                && (line.left - para[0].left).abs() < size * 3.0;
            if join {
                para.push(line);
                continue;
            }
        }
        items.push(Item::Paragraph { top: line.baseline - line.size, lines: vec![line] });
    }
    items
}

fn paragraph_html(lines: &[Line], text_left: f64, text_right: f64, page_break: bool) -> String {
    let head = &lines[0];
    let left_margin = head.left - text_left;
    let right_margin = text_right - head.right;
    let mut style = String::new();
    if page_break {
        style.push_str("page-break-before: always; ");
    }
    if lines.len() <= 3 && left_margin > 20.0 && (left_margin - right_margin).abs() < 12.0 {
        style.push_str("text-align: center; ");
    } else if left_margin > 8.0 {
        style.push_str(&format!("margin-left: {}px; ", (left_margin * PX_PER_POINT).round()));
    }
    let mut html = if style.is_empty() { "<p>".to_string() } else { format!("<p style=\"{}\">", style.trim_end()) };
    for (l, line) in lines.iter().enumerate() {
        let mut chars = line.chars.clone();
        if l + 1 < lines.len() {
            // Joined lines: remove a hyphen at the end ("Wort-" + "trennung"), else a space.
            let next = lines[l + 1].text.trim().chars().next();
            let n = chars.len();
            let hyphen = n > 1
                && chars[n - 1].text == "-"
                && chars[n - 2].text.chars().count() == 1
                && chars[n - 2].text.chars().next().is_some_and(char::is_alphabetic)
                && next.is_some_and(char::is_lowercase);
            if hyphen {
                chars.pop();
            } else if !line.text.ends_with(' ') {
                let mut space = chars[n - 1].clone();
                space.text = " ".into();
                chars.push(space);
            }
        }
        let mut start = 0;
        while start < chars.len() {
            let mut end = start + 1;
            while end < chars.len() && same_format(&chars[start], &chars[end]) {
                end += 1;
            }
            let text: String = chars[start..end].iter().map(|c| c.text.as_str()).collect::<String>().replace('\u{200B}', "");
            let style = style_for(&chars[start]);
            if style.is_empty() {
                html.push_str(&escape(&text));
            } else {
                html.push_str(&format!("<span style=\"{style}\">{}</span>", escape(&text)));
            }
            start = end;
        }
    }
    html.push_str("</p>");
    html
}

/// The paragraphs of some lines (a column or a table cell) as HTML.
fn lines_html(lines: Vec<Line>) -> String {
    if lines.is_empty() {
        return "<p><br></p>".into();
    }
    let left = lines.iter().map(|l| l.left).fold(f64::INFINITY, f64::min);
    let right = lines.iter().map(|l| l.right).fold(0.0, f64::max);
    paragraphs_of(lines, left, right)
        .iter()
        .map(|item| match item {
            Item::Paragraph { lines, .. } => paragraph_html(lines, left, right, false),
            _ => String::new(),
        })
        .collect()
}

fn block_item(block: Block) -> Item {
    match block {
        Block::Columns { top, columns, widths, gap } => {
            let total: f64 = widths.iter().sum::<f64>().max(1.0);
            let shares: Vec<String> = widths.iter().map(|w| format!("{:.2}", w * 100.0 / total)).collect();
            let mut html = format!(
                "<div class=\"ws-columns\" data-columns=\"TPCOL1|{}|{}|{:.2}|0|1\">",
                columns.len(),
                shares.join(","),
                (gap * 25.4 / 72.0).clamp(0.0, 50.0)
            );
            for column in columns {
                html.push_str(&lines_html(column));
            }
            html.push_str("</div>");
            Item::Html { top, html }
        }
        Block::Table { top, rows, widths } => {
            let total: f64 = widths.iter().sum::<f64>().max(1.0);
            let mut html = String::from("<table style=\"width: 100%; border-collapse: collapse\"><colgroup>");
            for w in &widths {
                html.push_str(&format!("<col style=\"width: {:.2}%\">", w * 100.0 / total));
            }
            html.push_str("</colgroup><tbody>");
            for row in rows {
                html.push_str("<tr>");
                for cell in row {
                    html.push_str("<td style=\"border: 1px solid #000000; padding: 2px 4px; vertical-align: top\">");
                    html.push_str(&lines_html(cell));
                    html.push_str("</td>");
                }
                html.push_str("</tr>");
            }
            html.push_str("</tbody></table>");
            Item::Html { top, html }
        }
        Block::Plain(_) => Item::Html { top: 0.0, html: String::new() },
    }
}

fn image_html(png: &[u8], width_px: f64, height_px: f64, page_break: bool) -> String {
    let style = if page_break { " style=\"page-break-before: always\"" } else { "" };
    format!(
        "<p{style}><img src=\"data:image/png;base64,{}\" width=\"{}\" height=\"{}\" alt=\"\"></p>",
        base64(png),
        width_px.round(),
        height_px.round()
    )
}

pub fn to_html(doc: &Document) -> Converted {
    let mut html = String::new();
    let (mut page_width, mut page_height) = (210.0, 297.0);
    if doc.page_count() > 0 {
        let (w, h) = doc.page(0).display_size();
        if w > 28.0 && h > 28.0 {
            page_width = w * 25.4 / 72.0;
            page_height = h * 25.4 / 72.0;
        }
    }
    let content_px = ((page_width - 50.0) / 25.4 * 96.0).max(200.0);
    let mut renderer = Renderer::new(doc);
    for i in 0..doc.page_count().min(MAX_PAGES) {
        let options = RenderOptions { paint: false, collect_text: true, collect_images: true, annotations: false, ..Default::default() };
        renderer.paint(None, i, &super::geom::Matrix::IDENTITY, &options);
        let chars = std::mem::take(&mut renderer.text);
        let images = std::mem::take(&mut renderer.images);
        let page = doc.page(i);
        let (pw, ph) = page.display_size();
        let mut page_break = i > 0;
        if chars.iter().all(|c| c.text.trim().is_empty()) {
            // A page without text (a scan): the page as a picture, as wide as the text area.
            if let Some(png) = renderer.render(i, IMAGE_DPI / 72.0, &RenderOptions::default()).and_then(|p| p.encode_png().ok()) {
                let width = content_px.min(pw * 96.0 / 72.0);
                html.push_str(&image_html(&png, width, width * ph / pw.max(1.0), page_break));
            } else if page_break {
                html.push_str("<hr class=\"ws-page-break\">");
            }
            continue;
        }
        let lines = lines_of(&chars);
        let text_left = lines.iter().map(|l| l.left).fold(pw, f64::min);
        let text_right = lines.iter().map(|l| l.right).fold(0.0, f64::max);
        let mut items = Vec::new();
        for block in analyse(lines) {
            match block {
                Block::Plain(lines) => items.extend(paragraphs_of(lines, text_left, text_right)),
                other => items.push(block_item(other)),
            }
        }
        // Pictures (not tiny ones, not full-page backgrounds behind text).
        for image in &images {
            let b = image.bbox;
            if b.width() < 8.0 || b.height() < 8.0 || (b.width() > pw * 0.9 && b.height() > ph * 0.9) {
                continue;
            }
            let Some(decoded) = decode_image(doc, &image.object, &page.resources, [0, 0, 0, 255], false, 16 * 1024 * 1024) else { continue };
            let Ok(png) = decoded.pixmap.encode_png() else { continue };
            let position = items.iter().position(|it| !matches!(it, Item::Image { .. }) && it.top() > b.y0).unwrap_or(items.len());
            items.insert(position, Item::Image { top: b.y0, png, width: b.width(), height: b.height() });
        }
        for item in &items {
            match item {
                Item::Paragraph { lines, .. } => html.push_str(&paragraph_html(lines, text_left, text_right, page_break)),
                Item::Image { png, width, height, .. } => {
                    let w = content_px.min(width * PX_PER_POINT);
                    html.push_str(&image_html(png, w, w * height / width.max(1.0), page_break));
                }
                Item::Html { html: block, .. } => {
                    if page_break {
                        html.push_str("<hr class=\"ws-page-break\">");
                    }
                    html.push_str(block);
                }
            }
            page_break = false;
        }
    }
    if html.is_empty() {
        html.push_str("<p><br></p>");
    }
    Converted { html, page_width, page_height }
}

#[cfg(test)]
mod tests {
    // WORDS_CONVERT_TEST=<file.pdf>: prints the HTML of the conversion (to look at by hand).
    #[test]
    fn convert_file() {
        let Ok(path) = std::env::var("WORDS_CONVERT_TEST") else { return };
        let doc = super::Document::load(std::fs::read(path).unwrap(), b"");
        println!("HTML {}", super::to_html(&doc).html);
    }
}
