// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Embeds system fonts for new text on PDF pages. Each font becomes a Type 0 font with
// Identity-H encoding (the codes are glyph numbers), a ToUnicode CMap (so the text can be
// copied and searched) and widths. TrueType fonts are subset: the glyphs that are not used
// are emptied, so the glyph numbers stay the same. OpenType fonts with CFF outlines are
// embedded whole. Characters that the chosen font lacks are taken from fallback fonts.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use super::document::Document;
use super::filters::flate_encode;
use super::font::{FontProgram, Kind};
use super::loaded_font::system_font_face;
use super::object::{Dict, Obj};

fn u16_at(d: &[u8], p: usize) -> u16 {
    d.get(p..p + 2).map(|b| u16::from_be_bytes([b[0], b[1]])).unwrap_or(0)
}
fn u32_at(d: &[u8], p: usize) -> u32 {
    d.get(p..p + 4).map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]])).unwrap_or(0)
}
fn i16_at(d: &[u8], p: usize) -> i16 {
    u16_at(d, p) as i16
}

/// The tables of an sfnt font (the face of a collection by index).
fn sfnt_tables(data: &[u8], index: u32) -> Option<BTreeMap<[u8; 4], &[u8]>> {
    let mut base = 0usize;
    if data.get(0..4) == Some(b"ttcf") {
        let count = u32_at(data, 8);
        if index >= count {
            return None;
        }
        base = u32_at(data, 12 + 4 * index as usize) as usize;
    }
    let n = u16_at(data, base + 4) as usize;
    let mut tables = BTreeMap::new();
    for i in 0..n {
        let r = base + 12 + 16 * i;
        let tag: [u8; 4] = data.get(r..r + 4)?.try_into().ok()?;
        let offset = u32_at(data, r + 8) as usize;
        let length = u32_at(data, r + 12) as usize;
        if let Some(t) = data.get(offset..offset.checked_add(length)?) {
            tables.insert(tag, t);
        }
    }
    Some(tables)
}

fn checksum(d: &[u8]) -> u32 {
    let mut sum = 0u32;
    for chunk in d.chunks(4) {
        let mut b = [0u8; 4];
        b[..chunk.len()].copy_from_slice(chunk);
        sum = sum.wrapping_add(u32::from_be_bytes(b));
    }
    sum
}

/// Writes an sfnt font from its tables.
fn build_sfnt(tables: &BTreeMap<[u8; 4], Vec<u8>>) -> Vec<u8> {
    let n = tables.len() as u16;
    let mut power = 1u16;
    let mut log = 0u16;
    while power * 2 <= n {
        power *= 2;
        log += 1;
    }
    let mut out = Vec::new();
    out.extend_from_slice(&0x0001_0000u32.to_be_bytes());
    out.extend_from_slice(&n.to_be_bytes());
    out.extend_from_slice(&(power * 16).to_be_bytes());
    out.extend_from_slice(&log.to_be_bytes());
    out.extend_from_slice(&(n * 16 - power * 16).to_be_bytes());
    let mut offset = 12 + 16 * tables.len();
    let mut body = Vec::new();
    let mut head_at = None;
    for (tag, data) in tables {
        out.extend_from_slice(tag);
        out.extend_from_slice(&checksum(data).to_be_bytes());
        out.extend_from_slice(&(offset as u32).to_be_bytes());
        out.extend_from_slice(&(data.len() as u32).to_be_bytes());
        if tag == b"head" {
            head_at = Some(offset);
        }
        body.extend_from_slice(data);
        while body.len() % 4 != 0 {
            body.push(0);
        }
        offset = 12 + 16 * tables.len() + body.len();
    }
    out.extend(body);
    if let Some(h) = head_at {
        let adjustment = 0xB1B0_AFBAu32.wrapping_sub(checksum(&out));
        out[h + 8..h + 12].copy_from_slice(&adjustment.to_be_bytes());
    }
    out
}

/// A TrueType font with only the given glyphs (and the components of composite glyphs);
/// the other glyphs are empty. None for fonts without glyf outlines.
fn subset_truetype(data: &[u8], index: u32, used: &BTreeSet<u16>) -> Option<Vec<u8>> {
    let tables = sfnt_tables(data, index)?;
    let head = *tables.get(b"head")?;
    let glyf = *tables.get(b"glyf")?;
    let loca = *tables.get(b"loca")?;
    let num_glyphs = u16_at(tables.get(b"maxp")?, 4) as usize;
    let long = i16_at(head, 50) != 0;
    let offset = |g: usize| -> usize {
        if long {
            u32_at(loca, g * 4) as usize
        } else {
            u16_at(loca, g * 2) as usize * 2
        }
    };
    let glyph = |g: usize| -> &[u8] {
        if g >= num_glyphs {
            return &[];
        }
        let (a, b) = (offset(g), offset(g + 1));
        glyf.get(a..b.max(a)).unwrap_or(&[])
    };
    // Glyph 0 (.notdef) and the components of composite glyphs.
    let mut keep: BTreeSet<u16> = used.clone();
    keep.insert(0);
    let mut todo: Vec<u16> = keep.iter().copied().collect();
    while let Some(g) = todo.pop() {
        let d = glyph(g as usize);
        if d.len() < 10 || i16_at(d, 0) >= 0 {
            continue;
        }
        let mut p = 10;
        loop {
            let flags = u16_at(d, p);
            let component = u16_at(d, p + 2);
            if keep.insert(component) {
                todo.push(component);
            }
            p += 4 + if flags & 1 != 0 { 4 } else { 2 };
            if flags & 0x8 != 0 {
                p += 2;
            } else if flags & 0x40 != 0 {
                p += 4;
            } else if flags & 0x80 != 0 {
                p += 8;
            }
            if flags & 0x20 == 0 || p >= d.len() {
                break;
            }
        }
    }
    let mut new_glyf = Vec::new();
    let mut new_loca = Vec::with_capacity((num_glyphs + 1) * 4);
    for g in 0..num_glyphs {
        new_loca.extend_from_slice(&(new_glyf.len() as u32).to_be_bytes());
        if keep.contains(&(g as u16)) {
            new_glyf.extend_from_slice(glyph(g));
            while new_glyf.len() % 4 != 0 {
                new_glyf.push(0);
            }
        }
    }
    new_loca.extend_from_slice(&(new_glyf.len() as u32).to_be_bytes());
    let mut out: BTreeMap<[u8; 4], Vec<u8>> = BTreeMap::new();
    for tag in [b"cvt ", b"fpgm", b"prep", b"hhea", b"hmtx", b"maxp", b"OS/2", b"name"] {
        if let Some(t) = tables.get(tag) {
            out.insert(*tag, t.to_vec());
        }
    }
    let mut new_head = head.to_vec();
    if new_head.len() >= 54 {
        new_head[8..12].copy_from_slice(&[0; 4]);
        new_head[50..52].copy_from_slice(&1i16.to_be_bytes());
    }
    out.insert(*b"head", new_head);
    out.insert(*b"glyf", new_glyf);
    out.insert(*b"loca", new_loca);
    // A post table without glyph names.
    let mut post = tables.get(b"post").map(|p| p[..p.len().min(32)].to_vec()).unwrap_or_default();
    post.resize(32, 0);
    post[0..4].copy_from_slice(&0x0003_0000u32.to_be_bytes());
    out.insert(*b"post", post);
    Some(build_sfnt(&out))
}

/// One system font that is used for new text.
struct UsedFont {
    data: Arc<Vec<u8>>,
    index: u32,
    name: String,
    program: FontProgram,
    /// Glyph -> text (for ToUnicode).
    glyphs: BTreeMap<u16, String>,
    resource: Vec<u8>,
}

/// Lays out new text with system fonts and embeds them.
pub struct TextWriter {
    fonts: Vec<UsedFont>,
    families: Vec<String>,
    bold: bool,
    italic: bool,
    fallbacks_loaded: bool,
}

const FALLBACK_FAMILIES: &[&str] = &[
    "Arial", "Liberation Sans", "DejaVu Sans", "Noto Sans", "Segoe UI", "Helvetica", "Noto Sans CJK JP", "Noto Sans CJK SC",
    "Microsoft YaHei", "MS Gothic", "Hiragino Sans", "PingFang SC", "Noto Sans Arabic", "Noto Sans Hebrew", "Segoe UI Symbol",
    "Segoe UI Emoji", "Noto Color Emoji", "Noto Emoji", "Apple Color Emoji", "Symbola",
];

impl TextWriter {
    pub fn new(families: &[String], bold: bool, italic: bool) -> TextWriter {
        let mut w = TextWriter { fonts: Vec::new(), families: families.to_vec(), bold, italic, fallbacks_loaded: false };
        let families = w.families.clone();
        let mut names: Vec<&str> = families.iter().map(String::as_str).collect();
        names.extend(["Arial", "Liberation Sans", "DejaVu Sans"]);
        w.add_font(&names);
        w
    }

    fn add_font(&mut self, families: &[&str]) -> bool {
        let Some((data, index, name)) = system_font_face(families, self.bold, self.italic) else { return false };
        if self.fonts.iter().any(|f| Arc::ptr_eq(&f.data, &data) && f.index == index) {
            return false;
        }
        let Some(program) = FontProgram::load_face(&data, index, Kind::TrueType) else { return false };
        self.fonts.push(UsedFont { data, index, name, program, glyphs: BTreeMap::new(), resource: Vec::new() });
        true
    }

    fn font_for(&mut self, c: char) -> Option<(usize, u16)> {
        for (i, f) in self.fonts.iter().enumerate() {
            if let Some(g) = f.program.glyph_for_unicode(c as u32).filter(|g| *g > 0) {
                return Some((i, g as u16));
            }
        }
        if !self.fallbacks_loaded {
            self.fallbacks_loaded = true;
            for family in FALLBACK_FAMILIES {
                self.add_font(&[family]);
            }
            return self.font_for(c);
        }
        None
    }

    /// The width of a text in text space units at size 1.
    pub fn width(&mut self, text: &str) -> f64 {
        let mut total = 0.0;
        for c in text.chars() {
            if let Some((f, g)) = self.font_for(c) {
                total += self.fonts[f].program.advance(g as i32).unwrap_or(0.5);
            }
        }
        total
    }

    /// The operators that show a text (inside BT … ET, from the current text position). The
    /// resource names are placeholders until finish().
    pub fn show(&mut self, text: &str, size: f64) -> Vec<u8> {
        let mut ops = Vec::new();
        let mut current: Option<usize> = None;
        let mut array = String::new();
        let flush = |ops: &mut Vec<u8>, array: &mut String| {
            if !array.is_empty() {
                ops.extend_from_slice(format!("[{array}] TJ\n").as_bytes());
                array.clear();
            }
        };
        for c in text.chars() {
            if c == '\n' || c == '\r' {
                continue;
            }
            let Some((f, g)) = self.font_for(c).or_else(|| self.fonts.first().map(|_| (0, 0))) else { continue };
            if current != Some(f) {
                flush(&mut ops, &mut array);
                ops.extend_from_slice(format!("/\u{1}{f}\u{1} {} Tf\n", super::object::fmt_num(size)).as_bytes());
                current = Some(f);
            }
            self.fonts[f].glyphs.entry(g).or_insert_with(|| c.to_string());
            array.push_str(&format!("<{g:04X}>"));
        }
        flush(&mut ops, &mut array);
        ops
    }

    /// Embeds the fonts, adds them to the resources (a resource dictionary) and replaces the
    /// placeholders in the operators.
    pub fn finish(&mut self, doc: &mut Document, resources: &mut Obj, ops: &mut Vec<u8>) {
        for (i, f) in self.fonts.iter_mut().enumerate() {
            if f.glyphs.is_empty() {
                continue;
            }
            if f.resource.is_empty() {
                let font = write_font(doc, f);
                f.resource = add_resource(doc, resources, "Font", "WF", Obj::reference(super::object::Ref::new(font, 0)));
            }
            let placeholder = format!("\u{1}{i}\u{1}").into_bytes();
            *ops = replace_all(ops, &placeholder, &f.resource);
        }
    }
}

fn replace_all(hay: &[u8], needle: &[u8], with: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(hay.len());
    let mut i = 0;
    while i < hay.len() {
        if hay[i..].starts_with(needle) {
            out.extend_from_slice(with);
            i += needle.len();
        } else {
            out.push(hay[i]);
            i += 1;
        }
    }
    out
}

/// Adds an entry to a category of a resource dictionary under a new name; returns the name.
pub fn add_resource(doc: &Document, resources: &mut Obj, category: &str, prefix: &str, value: Obj) -> Vec<u8> {
    let mut sub = doc.resolve(resources.get(category)).dict_items().clone();
    let mut n = 1;
    let name = loop {
        let name = format!("{prefix}{n}").into_bytes();
        if !sub.contains_key(&name) {
            break name;
        }
        n += 1;
    };
    sub.insert(name.clone(), value);
    if !resources.is_dict() {
        *resources = Obj::dict(Dict::new());
    }
    resources.set(category, Obj::dict(sub));
    name
}

fn subset_tag(glyphs: &BTreeMap<u16, String>) -> String {
    let mut h: u32 = 2166136261;
    for g in glyphs.keys() {
        h = (h ^ *g as u32).wrapping_mul(16777619);
    }
    (0..6).map(|i| (b'A' + ((h >> (i * 5)) % 26) as u8) as char).collect()
}

fn to_unicode_cmap(glyphs: &BTreeMap<u16, String>) -> Vec<u8> {
    let mut s = String::from(
        "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n",
    );
    let entries: Vec<_> = glyphs.iter().collect();
    for chunk in entries.chunks(100) {
        s.push_str(&format!("{} beginbfchar\n", chunk.len()));
        for (g, text) in chunk {
            let hex: String = text.encode_utf16().map(|u| format!("{u:04X}")).collect();
            s.push_str(&format!("<{:04X}> <{hex}>\n", g));
        }
        s.push_str("endbfchar\n");
    }
    s.push_str("endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n");
    s.into_bytes()
}

fn stream(mut dict: Dict, data: &[u8]) -> Obj {
    dict.insert(b"Filter".to_vec(), Obj::name("FlateDecode"));
    Obj::stream(dict, flate_encode(data))
}

/// Writes the font objects; returns the number of the Type 0 font.
fn write_font(doc: &mut Document, f: &UsedFont) -> i32 {
    let tables = sfnt_tables(&f.data, f.index).unwrap_or_default();
    let upm = tables.get(b"head").map(|h| u16_at(h, 18)).filter(|u| *u > 0).unwrap_or(1000) as f64;
    let scale = 1000.0 / upm;
    let head = tables.get(b"head").copied().unwrap_or(&[]);
    let hhea = tables.get(b"hhea").copied().unwrap_or(&[]);
    let bbox: Vec<Obj> = (0..4).map(|i| Obj::int((i16_at(head, 36 + 2 * i) as f64 * scale).round() as i64)).collect();
    let ascent = (i16_at(hhea, 4) as f64 * scale).round() as i64;
    let descent = (i16_at(hhea, 6) as f64 * scale).round() as i64;
    let name: String = f.name.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    let base_font = format!("{}+{}", subset_tag(&f.glyphs), if name.is_empty() { "Font" } else { &name });
    let cff = tables.contains_key(b"CFF ") || tables.contains_key(b"CFF2");

    let used: BTreeSet<u16> = f.glyphs.keys().copied().collect();
    let mut descriptor = Dict::new();
    descriptor.insert(b"Type".to_vec(), Obj::name("FontDescriptor"));
    descriptor.insert(b"FontName".to_vec(), Obj::name(&base_font));
    descriptor.insert(b"Flags".to_vec(), Obj::int(4));
    descriptor.insert(b"FontBBox".to_vec(), Obj::array(bbox));
    descriptor.insert(b"ItalicAngle".to_vec(), Obj::int(0));
    descriptor.insert(b"Ascent".to_vec(), Obj::int(ascent));
    descriptor.insert(b"Descent".to_vec(), Obj::int(descent));
    descriptor.insert(b"CapHeight".to_vec(), Obj::int(ascent));
    descriptor.insert(b"StemV".to_vec(), Obj::int(80));
    let subset = if cff { None } else { subset_truetype(&f.data, f.index, &used) };
    match subset {
        Some(bytes) => {
            let mut d = Dict::new();
            d.insert(b"Length1".to_vec(), Obj::int(bytes.len() as i64));
            let file = doc.add_object(stream(d, &bytes));
            descriptor.insert(b"FontFile2".to_vec(), Obj::reference(super::object::Ref::new(file, 0)));
        }
        None => {
            // The whole face as an OpenType font (a single face of a collection is cut out).
            let whole: BTreeMap<[u8; 4], Vec<u8>> = tables.iter().map(|(k, v)| (*k, v.to_vec())).collect();
            let bytes = build_sfnt(&whole);
            let mut d = Dict::new();
            d.insert(b"Subtype".to_vec(), Obj::name("OpenType"));
            let file = doc.add_object(stream(d, &bytes));
            descriptor.insert(b"FontFile3".to_vec(), Obj::reference(super::object::Ref::new(file, 0)));
        }
    }
    let descriptor = doc.add_object(Obj::dict(descriptor));
    // Widths: one entry per glyph.
    let mut w = Vec::new();
    for g in &used {
        w.push(Obj::int(*g as i64));
        let width = f.program.advance(*g as i32).unwrap_or(0.5) * 1000.0;
        w.push(Obj::array(vec![Obj::int(width.round() as i64)]));
    }
    let mut cid = Dict::new();
    cid.insert(b"Type".to_vec(), Obj::name("Font"));
    cid.insert(b"Subtype".to_vec(), Obj::name(if cff { "CIDFontType0" } else { "CIDFontType2" }));
    cid.insert(b"BaseFont".to_vec(), Obj::name(&base_font));
    let mut info = Dict::new();
    info.insert(b"Registry".to_vec(), Obj::str("Adobe"));
    info.insert(b"Ordering".to_vec(), Obj::str("Identity"));
    info.insert(b"Supplement".to_vec(), Obj::int(0));
    cid.insert(b"CIDSystemInfo".to_vec(), Obj::dict(info));
    cid.insert(b"FontDescriptor".to_vec(), Obj::reference(super::object::Ref::new(descriptor, 0)));
    cid.insert(b"DW".to_vec(), Obj::int(1000));
    cid.insert(b"W".to_vec(), Obj::array(w));
    if !cff {
        cid.insert(b"CIDToGIDMap".to_vec(), Obj::name("Identity"));
    }
    let cid = doc.add_object(Obj::dict(cid));
    let to_unicode = doc.add_object(stream(Dict::new(), &to_unicode_cmap(&f.glyphs)));
    let mut font = Dict::new();
    font.insert(b"Type".to_vec(), Obj::name("Font"));
    font.insert(b"Subtype".to_vec(), Obj::name("Type0"));
    font.insert(b"BaseFont".to_vec(), Obj::name(&base_font));
    font.insert(b"Encoding".to_vec(), Obj::name("Identity-H"));
    font.insert(b"DescendantFonts".to_vec(), Obj::array(vec![Obj::reference(super::object::Ref::new(cid, 0))]));
    font.insert(b"ToUnicode".to_vec(), Obj::reference(super::object::Ref::new(to_unicode, 0)));
    doc.add_object(Obj::dict(font))
}

/// Families that resemble a PDF font (for replacing its text).
pub fn families_like(family: &str, serif: bool, fixed: bool) -> Vec<String> {
    let mut name = family.trim_end_matches("PSMT").trim_end_matches("MT").trim_end_matches("PS").to_string();
    // "TimesNewRoman" -> "Times New Roman"
    let mut spaced = String::new();
    let mut prev_lower = false;
    for c in name.chars() {
        if c.is_uppercase() && prev_lower {
            spaced.push(' ');
        }
        prev_lower = c.is_lowercase();
        spaced.push(c);
    }
    name = crate::fonts::installed_family(&name).unwrap_or(spaced);
    let mut families = vec![name];
    let extra: &[&str] = if fixed {
        &["Courier New", "Liberation Mono", "DejaVu Sans Mono", "Menlo"]
    } else if serif || families[0].contains("Times") {
        &["Times New Roman", "Liberation Serif", "DejaVu Serif", "Times"]
    } else {
        &["Arial", "Liberation Sans", "DejaVu Sans", "Helvetica"]
    };
    families.extend(extra.iter().map(|s| s.to_string()));
    families
}

