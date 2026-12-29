// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// A font of a PDF page as the renderer uses it. It turns the bytes of a text string into glyphs
// (codes, widths, Unicode text) and gives their outlines: from the embedded font program, from
// the content streams of a Type 3 font, or from a system font that stands in for a font that is
// not embedded (the 14 standard fonts and others). CMaps (character code -> CID, ToUnicode) are
// read here as well. Reference: ISO 32000-1, 9.5 to 9.10.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

use super::document::Document;
use super::font::{FontProgram, Kind};
use super::geom::{Matrix, Point};
use super::object::{Lexer, Obj};
use super::path::Path;
use super::tables::{self, NamedEncoding};

fn code_value(bytes: &[u8]) -> u32 {
    bytes.iter().fold(0u32, |v, &c| (v << 8) | c as u32)
}

fn utf16be(bytes: &[u8]) -> String {
    if bytes.len() == 1 {
        return (bytes[0] as char).to_string();
    }
    let units: Vec<u16> = bytes.chunks_exact(2).map(|c| (c[0] as u16) << 8 | c[1] as u16).collect();
    String::from_utf16_lossy(&units)
}

/// Adds n to the last character of a string (bfrange).
fn incremented(start: &str, n: u32) -> String {
    let mut chars: Vec<char> = start.chars().collect();
    if let Some(last) = chars.pop() {
        chars.push(char::from_u32(last as u32 + n).unwrap_or('\u{FFFD}'));
    }
    chars.into_iter().collect()
}

pub fn unicode_for_glyph_name(name: &[u8]) -> String {
    std::str::from_utf8(name).ok().and_then(tables::glyph_unicode).unwrap_or_default()
}

// ---------------------------------------------------------------------------------------------
// CMap

#[derive(Clone)]
struct CidRange {
    low: u32,
    high: u32,
    length: usize,
    cid: u32,
}

#[derive(Clone)]
struct UnicodeRange {
    low: u32,
    high: u32,
    length: usize,
    start: String,
    strings: Vec<String>,
}

#[derive(Clone, Default)]
pub struct CMap {
    codespace: Vec<(Vec<u8>, Vec<u8>)>,
    cid_single: HashMap<u64, u32>,
    cid_ranges: Vec<CidRange>,
    unicode_single: HashMap<u64, String>,
    unicode_ranges: Vec<UnicodeRange>,
    vertical: bool,
    identity: bool,
    unicode_codes: bool,
}

fn key(code: u32, length: usize) -> u64 {
    ((length as u64) << 32) | code as u64
}

impl CMap {
    /// A predefined CMap by name ("Identity-H", "UniJIS-UCS2-H", ...); false if unknown.
    pub fn load_predefined(&mut self, name: &[u8]) -> bool {
        let name = String::from_utf8_lossy(name);
        self.vertical = name.ends_with("-V");
        if name == "Identity-H" || name == "Identity-V" {
            self.identity = true;
            self.codespace.push((vec![0, 0], vec![0xFF, 0xFF]));
            return true;
        }
        if name.contains("-UCS2-") || name.contains("-UTF16-") {
            self.unicode_codes = true;
            self.codespace.push((vec![0, 0], vec![0xFF, 0xFF]));
            if name.contains("UTF16") {
                self.codespace.push((vec![0xD8, 0, 0xDC, 0], vec![0xDB, 0xFF, 0xDF, 0xFF]));
            }
            return true;
        }
        if name.contains("-UTF8-") {
            self.unicode_codes = true;
            self.codespace.push((vec![0], vec![0x7F]));
            self.codespace.push((vec![0xC2, 0x80], vec![0xDF, 0xBF]));
            self.codespace.push((vec![0xE0, 0x80, 0x80], vec![0xEF, 0xBF, 0xBF]));
            self.codespace.push((vec![0xF0, 0x80, 0x80, 0x80], vec![0xF4, 0xBF, 0xBF, 0xBF]));
            return true;
        }
        false
    }

    /// Reads a CMap stream (also ToUnicode CMaps).
    pub fn parse(&mut self, data: &[u8], depth: usize) {
        let mut lexer = Lexer::new(data, 0);
        let mut operands: Vec<Obj> = Vec::new();
        loop {
            let t = lexer.token();
            if t.is_end() {
                break;
            }
            if !t.is_op() {
                operands.push(t);
                if operands.len() > 100 {
                    operands.remove(0);
                }
                continue;
            }
            let op = t.bytes();
            match op {
                b"usecmap" => {
                    if let Some(last) = operands.last().filter(|o| o.is_name()) {
                        if depth == 0 {
                            let n = last.bytes().to_vec();
                            self.load_predefined(&n);
                        }
                    }
                }
                b"def" => {
                    let n = operands.len();
                    if n >= 2 && operands[n - 2].is_name_of("WMode") {
                        self.vertical = operands[n - 1].as_int(0) == 1;
                    }
                }
                b"begincodespacerange" => loop {
                    let low = lexer.token();
                    if !low.is_string() {
                        break;
                    }
                    let high = lexer.token();
                    let (l, h) = (low.bytes(), high.bytes());
                    if high.is_string() && h.len() == l.len() && !l.is_empty() && l.len() <= 4 {
                        self.codespace.push((l.to_vec(), h.to_vec()));
                    }
                },
                b"begincidrange" | b"beginnotdefrange" => {
                    let notdef = op == b"beginnotdefrange";
                    loop {
                        let low = lexer.token();
                        if !low.is_string() {
                            break;
                        }
                        let high = lexer.token();
                        let cid = lexer.token();
                        if high.is_string() && cid.is_int() && !notdef {
                            self.cid_ranges.push(CidRange {
                                low: code_value(low.bytes()),
                                high: code_value(high.bytes()),
                                length: low.bytes().len(),
                                cid: cid.as_int(0).max(0) as u32,
                            });
                        }
                    }
                }
                b"begincidchar" => loop {
                    let code = lexer.token();
                    if !code.is_string() {
                        break;
                    }
                    let cid = lexer.token();
                    if cid.is_int() {
                        self.cid_single.insert(key(code_value(code.bytes()), code.bytes().len()), cid.as_int(0).max(0) as u32);
                    }
                },
                b"beginbfchar" => loop {
                    let code = lexer.token();
                    if !code.is_string() {
                        break;
                    }
                    let dst = lexer.token();
                    let text = if dst.is_string() {
                        utf16be(dst.bytes())
                    } else if dst.is_name() {
                        unicode_for_glyph_name(dst.bytes())
                    } else {
                        String::new()
                    };
                    self.unicode_single.insert(key(code_value(code.bytes()), code.bytes().len()), text);
                },
                b"beginbfrange" => loop {
                    let low = lexer.token();
                    if !low.is_string() {
                        break;
                    }
                    let high = lexer.token();
                    let dst = lexer.token();
                    let mut range = UnicodeRange {
                        low: code_value(low.bytes()),
                        high: code_value(high.bytes()),
                        length: low.bytes().len(),
                        start: String::new(),
                        strings: Vec::new(),
                    };
                    if dst.is_string() {
                        range.start = utf16be(dst.bytes());
                    } else if dst.is_op_of("[") {
                        loop {
                            let item = lexer.token();
                            if !item.is_string() {
                                break;
                            }
                            range.strings.push(utf16be(item.bytes()));
                        }
                    } else {
                        continue;
                    }
                    if range.high >= range.low && range.high - range.low < 65536 {
                        self.unicode_ranges.push(range);
                    }
                },
                _ => {}
            }
            operands.clear();
        }
    }

    /// The length in bytes of the code at pos (1 to 4).
    pub fn code_length(&self, s: &[u8], pos: usize) -> usize {
        if self.codespace.is_empty() {
            return 1;
        }
        for length in 1..=4 {
            if pos + length > s.len() {
                break;
            }
            for (low, high) in &self.codespace {
                if low.len() == length && (0..length).all(|i| s[pos + i] >= low[i] && s[pos + i] <= high[i]) {
                    return length;
                }
            }
        }
        // No match: the shortest code length (ISO 32000-1, 9.7.6.3).
        self.codespace.iter().map(|r| r.0.len()).min().unwrap_or(1).clamp(1, 4)
    }

    /// The CID of a code; None if not mapped.
    pub fn cid(&self, code: u32, length: usize) -> Option<u32> {
        if self.identity {
            return Some(code);
        }
        if let Some(&c) = self.cid_single.get(&key(code, length)) {
            return Some(c);
        }
        self.cid_ranges.iter().find(|r| r.length == length && code >= r.low && code <= r.high).map(|r| r.cid + (code - r.low))
    }

    /// The Unicode text of a code (ToUnicode CMaps); None if not mapped.
    pub fn unicode(&self, code: u32, length: usize) -> Option<String> {
        if let Some(t) = self.unicode_single.get(&key(code, length)) {
            return Some(t.clone());
        }
        for r in &self.unicode_ranges {
            if r.length == length && code >= r.low && code <= r.high {
                if !r.strings.is_empty() {
                    return r.strings.get((code - r.low) as usize).cloned();
                }
                return Some(incremented(&r.start, code - r.low));
            }
        }
        // Codes that differ only in length (one-byte codes with two-byte maps).
        if length == 1 {
            return self.unicode_single.get(&key(code, 2)).cloned();
        }
        None
    }

    pub fn is_vertical(&self) -> bool {
        self.vertical
    }
    pub fn codes_are_unicode(&self) -> bool {
        self.unicode_codes
    }
}

// ---------------------------------------------------------------------------------------------
// System fonts that stand in for fonts that are not embedded

struct SystemFonts {
    db: fontdb::Database,
    loaded: Mutex<HashMap<fontdb::ID, Option<Arc<FontProgram>>>>,
}

fn system_fonts() -> &'static SystemFonts {
    static FONTS: OnceLock<SystemFonts> = OnceLock::new();
    FONTS.get_or_init(|| {
        let mut db = fontdb::Database::new();
        db.load_system_fonts();
        SystemFonts { db, loaded: Mutex::new(HashMap::new()) }
    })
}

/// A system font by family names (the first that exists), weight and style.
pub fn system_font(families: &[&str], bold: bool, italic: bool) -> Option<Arc<FontProgram>> {
    let fonts = system_fonts();
    let names: Vec<fontdb::Family> = families.iter().map(|f| fontdb::Family::Name(f)).collect();
    let query = fontdb::Query {
        families: &names,
        weight: if bold { fontdb::Weight::BOLD } else { fontdb::Weight::NORMAL },
        style: if italic { fontdb::Style::Italic } else { fontdb::Style::Normal },
        stretch: fontdb::Stretch::Normal,
    };
    let id = fonts.db.query(&query)?;
    let mut loaded = fonts.loaded.lock().ok()?;
    if let Some(p) = loaded.get(&id) {
        return p.clone();
    }
    let program = fonts
        .db
        .with_face_data(id, |data, index| FontProgram::load_face(data, index, Kind::TrueType))
        .flatten()
        .map(Arc::new);
    loaded.insert(id, program.clone());
    program
}

/// The file data of a system font (for embedding new text): data, face index, PostScript name.
pub fn system_font_face(families: &[&str], bold: bool, italic: bool) -> Option<(Arc<Vec<u8>>, u32, String)> {
    static CACHE: OnceLock<Mutex<HashMap<fontdb::ID, Arc<Vec<u8>>>>> = OnceLock::new();
    let fonts = system_fonts();
    let names: Vec<fontdb::Family> = families.iter().map(|f| fontdb::Family::Name(f)).collect();
    let query = fontdb::Query {
        families: &names,
        weight: if bold { fontdb::Weight::BOLD } else { fontdb::Weight::NORMAL },
        style: if italic { fontdb::Style::Italic } else { fontdb::Style::Normal },
        stretch: fontdb::Stretch::Normal,
    };
    let id = fonts.db.query(&query)?;
    let face = fonts.db.face(id)?;
    let name = face.post_script_name.clone();
    let index = face.index;
    let mut cache = CACHE.get_or_init(|| Mutex::new(HashMap::new())).lock().ok()?;
    if let Some(d) = cache.get(&id) {
        return Some((d.clone(), index, name));
    }
    let data = Arc::new(fonts.db.with_face_data(id, |data, _| data.to_vec())?);
    cache.insert(id, data.clone());
    Some((data, index, name))
}

/// The family names to try for a font that is not embedded.
fn substitute_families(base_name: &str, serif: bool, fixed: bool, symbolic: bool) -> Vec<&'static str> {
    let lower = base_name.to_lowercase();
    if lower.contains("courier") || lower.contains("mono") || fixed {
        vec!["Courier New", "Liberation Mono", "Nimbus Mono PS", "DejaVu Sans Mono", "Menlo", "Droid Sans Mono"]
    } else if lower.contains("times")
        || lower.contains("roman")
        || lower.contains("georgia")
        || lower.contains("garamond")
        || (lower.contains("serif") && !lower.contains("sans"))
        || lower.contains("cambria")
        || lower.contains("minion")
    {
        vec!["Times New Roman", "Liberation Serif", "Nimbus Roman", "DejaVu Serif", "Times", "Noto Serif"]
    } else if lower.contains("symbol") {
        vec!["Symbol", "Segoe UI Symbol", "DejaVu Sans", "Apple Symbols"]
    } else if lower.contains("dingbat") {
        vec!["Segoe UI Symbol", "DejaVu Sans", "Zapf Dingbats"]
    } else if serif && !symbolic {
        vec!["Times New Roman", "Liberation Serif", "DejaVu Serif", "Times", "Noto Serif"]
    } else {
        vec!["Arial", "Liberation Sans", "Nimbus Sans", "Helvetica", "DejaVu Sans", "Roboto", "Noto Sans"]
    }
}

fn fallback_fonts() -> &'static Vec<Arc<FontProgram>> {
    static FALLBACKS: OnceLock<Vec<Arc<FontProgram>>> = OnceLock::new();
    FALLBACKS.get_or_init(|| {
        [
            "DejaVu Sans",
            "Segoe UI Symbol",
            "Noto Sans CJK SC",
            "Microsoft YaHei",
            "MS Gothic",
            "PingFang SC",
            "Hiragino Sans",
            "Noto Sans Symbols",
            "Arial Unicode MS",
        ]
        .iter()
        .filter_map(|f| {
            let fonts = system_fonts();
            let families = [fontdb::Family::Name(f)];
            let q = fontdb::Query { families: &families, ..Default::default() };
            let id = fonts.db.query(&q)?;
            // only the named family itself, not a default
            let face = fonts.db.face(id)?;
            if face.families.iter().any(|(n, _)| n.eq_ignore_ascii_case(f)) {
                system_font(&[f], false, false)
            } else {
                None
            }
        })
        .collect()
    })
}

// ---------------------------------------------------------------------------------------------
// LoadedFont

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FontType {
    Type1,
    TrueType,
    Type3,
    CidType0,
    CidType2,
}

#[derive(Clone, Debug, Default)]
pub struct Glyph {
    pub code: u32,
    /// The bytes of the code.
    pub length: usize,
    /// The glyph number in the font program (or substitute font; fallback fonts in bits 24+).
    pub glyph: i32,
    pub text: String,
    /// The horizontal advance in text space units (1/1000 already applied).
    pub width: f64,
    /// The vertical advance (vertical writing), negative = down.
    pub vertical: f64,
    /// Vertical writing: the position vector (subtracted from the origin).
    pub origin: Point,
    /// Single-byte code 32: word spacing applies.
    pub word_space: bool,
}

pub struct LoadedFont {
    pub font_type: FontType,
    pub base_font: String,
    program: Option<Arc<FontProgram>>,
    cmap: CMap,
    to_unicode: CMap,
    has_to_unicode: bool,
    names: Vec<Vec<u8>>,
    glyphs: [i32; 256],
    widths: [f64; 256],
    symbolic: bool,
    builtin_unicode: u8,
    cid_widths: HashMap<u32, f64>,
    default_width: f64,
    cid_vertical: HashMap<u32, (f64, Point)>,
    default_vertical: [f64; 2],
    cid_to_gid: Option<Vec<u16>>,
    pub type3_matrix: Matrix,
    char_procs: Obj,
    pub type3_resources: Obj,
    missing_width: f64,
    pub ascent: f64,
    pub descent: f64,
    pub bold: bool,
    pub italic: bool,
    pub fixed_pitch: bool,
    pub serif: bool,
    flags: i64,
    substitute: Option<Arc<FontProgram>>,
    standard_font: Option<&'static tables::CoreFont>,
    path_cache: Mutex<HashMap<i32, Arc<Path>>>,
}

const ALIASES: [(&str, &str); 25] = [
    ("Arial", "Helvetica"),
    ("Arial,Bold", "Helvetica-Bold"),
    ("Arial,Italic", "Helvetica-Oblique"),
    ("Arial,BoldItalic", "Helvetica-BoldOblique"),
    ("ArialMT", "Helvetica"),
    ("Arial-BoldMT", "Helvetica-Bold"),
    ("Arial-ItalicMT", "Helvetica-Oblique"),
    ("Arial-BoldItalicMT", "Helvetica-BoldOblique"),
    ("TimesNewRoman", "Times-Roman"),
    ("TimesNewRomanPSMT", "Times-Roman"),
    ("TimesNewRoman,Bold", "Times-Bold"),
    ("TimesNewRomanPS-BoldMT", "Times-Bold"),
    ("TimesNewRoman,Italic", "Times-Italic"),
    ("TimesNewRomanPS-ItalicMT", "Times-Italic"),
    ("TimesNewRoman,BoldItalic", "Times-BoldItalic"),
    ("TimesNewRomanPS-BoldItalicMT", "Times-BoldItalic"),
    ("CourierNew", "Courier"),
    ("CourierNewPSMT", "Courier"),
    ("CourierNew,Bold", "Courier-Bold"),
    ("CourierNew,Italic", "Courier-Oblique"),
    ("CourierNew,BoldItalic", "Courier-BoldOblique"),
    ("Helvetica,Bold", "Helvetica-Bold"),
    ("Helvetica,Italic", "Helvetica-Oblique"),
    ("Times", "Times-Roman"),
    ("Symbol,Bold", "Symbol"),
];

fn strip_subset(name: &str) -> &str {
    match name.find('+') {
        Some(6) => &name[7..],
        _ => name,
    }
}

impl LoadedFont {
    fn empty() -> LoadedFont {
        LoadedFont {
            font_type: FontType::Type1,
            base_font: String::new(),
            program: None,
            cmap: CMap::default(),
            to_unicode: CMap::default(),
            has_to_unicode: false,
            names: vec![Vec::new(); 256],
            glyphs: [-1; 256],
            widths: [-1.0; 256],
            symbolic: false,
            builtin_unicode: 0,
            cid_widths: HashMap::new(),
            default_width: 1000.0,
            cid_vertical: HashMap::new(),
            default_vertical: [880.0, -1000.0],
            cid_to_gid: None,
            type3_matrix: Matrix::new(0.001, 0.0, 0.0, 0.001, 0.0, 0.0),
            char_procs: Obj::Null,
            type3_resources: Obj::Null,
            missing_width: 0.0,
            ascent: 800.0,
            descent: -200.0,
            bold: false,
            italic: false,
            fixed_pitch: false,
            serif: false,
            flags: 0,
            substitute: None,
            standard_font: None,
            path_cache: Mutex::new(HashMap::new()),
        }
    }

    pub fn load(doc: &Document, font_dict: &Obj) -> Option<LoadedFont> {
        if !font_dict.is_dict() {
            return None;
        }
        let mut font = LoadedFont::empty();
        let subtype = doc.get(font_dict, "Subtype");
        font.base_font = String::from_utf8_lossy(doc.get(font_dict, "BaseFont").bytes()).into_owned();
        let to_unicode = doc.get(font_dict, "ToUnicode");
        if to_unicode.is_stream() {
            font.to_unicode.parse(&doc.stream_data(&to_unicode), 0);
            font.has_to_unicode = true;
        } else if to_unicode.is_name() {
            font.has_to_unicode = font.to_unicode.load_predefined(to_unicode.bytes());
        }
        if subtype.is_name_of("Type0") {
            font.load_composite(doc, font_dict);
        } else {
            font.font_type = if subtype.is_name_of("TrueType") {
                FontType::TrueType
            } else if subtype.is_name_of("Type3") {
                FontType::Type3
            } else {
                FontType::Type1
            };
            font.load_simple(doc, font_dict);
        }
        Some(font)
    }

    pub fn is_vertical(&self) -> bool {
        self.cmap.is_vertical()
    }
    pub fn is_embedded(&self) -> bool {
        self.program.is_some()
    }
    pub fn is_composite(&self) -> bool {
        matches!(self.font_type, FontType::CidType0 | FontType::CidType2)
    }

    /// The family name without subset prefix and style suffixes.
    pub fn family_name(&self) -> String {
        let mut name = strip_subset(&self.base_font);
        if let Some(c) = name.find(',').filter(|&c| c > 0) {
            name = &name[..c];
        }
        if let Some(d) = name.find('-').filter(|&d| d > 0) {
            name = &name[..d];
        }
        name.to_string()
    }

    fn load_descriptor(&mut self, doc: &Document, descriptor: &Obj) {
        self.flags = doc.get(descriptor, "Flags").as_int(0);
        self.symbolic = self.flags & 4 != 0 && self.flags & 32 == 0;
        self.fixed_pitch = self.flags & 1 != 0;
        self.serif = self.flags & 2 != 0;
        self.italic = self.flags & 64 != 0 || doc.get(descriptor, "ItalicAngle").as_f64(0.0) != 0.0;
        self.bold = self.flags & (1 << 18) != 0 || doc.get(descriptor, "FontWeight").as_f64(400.0) >= 600.0;
        self.missing_width = doc.get(descriptor, "MissingWidth").as_f64(0.0);
        let ascent = doc.get(descriptor, "Ascent").as_f64(0.0);
        let descent = doc.get(descriptor, "Descent").as_f64(0.0);
        if ascent > 0.0 {
            self.ascent = ascent;
        }
        if descent < 0.0 {
            self.descent = descent;
        }
        let lower = self.base_font.to_lowercase();
        if ["bold", "black", "heavy", "semibold"].iter().any(|w| lower.contains(w)) {
            self.bold = true;
        }
        if lower.contains("italic") || lower.contains("oblique") {
            self.italic = true;
        }
        for (key, kind) in [("FontFile", Kind::Type1), ("FontFile2", Kind::TrueType), ("FontFile3", Kind::Cff)] {
            let file = doc.get(descriptor, key);
            if file.is_stream() {
                if let Some(p) = FontProgram::load(&doc.stream_data(&file), kind) {
                    self.program = Some(Arc::new(p));
                    break;
                }
            }
        }
    }

    fn load_substitute(&mut self) {
        let mut standard = strip_subset(&self.base_font).to_string();
        if let Some((_, to)) = ALIASES.iter().find(|(from, _)| *from == standard) {
            standard = to.to_string();
        }
        if let Some(core) = tables::core_font(&standard) {
            self.standard_font = Some(core);
            if standard.contains("Bold") {
                self.bold = true;
            }
            if standard.contains("Italic") || standard.contains("Oblique") {
                self.italic = true;
            }
            if standard.starts_with("Times") {
                self.serif = true;
            }
            if standard.starts_with("Courier") {
                self.fixed_pitch = true;
            }
            if standard == "Symbol" {
                self.builtin_unicode = 1;
            } else if standard == "ZapfDingbats" {
                self.builtin_unicode = 2;
            }
            self.ascent = core.ascent;
            self.descent = core.descent;
        }
        // The system font: first the name itself (with spaces between words), then similar fonts.
        let name = self.family_name();
        let mut spaced = name.trim_end_matches("PSMT").trim_end_matches("MT").trim_end_matches("PS").to_string();
        let mut with_spaces = String::new();
        let chars: Vec<char> = spaced.chars().collect();
        for (i, c) in chars.iter().enumerate() {
            if i > 0 && c.is_uppercase() && chars[i - 1].is_lowercase() {
                with_spaces.push(' ');
            }
            with_spaces.push(*c);
        }
        spaced = with_spaces;
        let mut families: Vec<&str> = vec![&name, &spaced];
        let more = substitute_families(&self.base_font, self.serif, self.fixed_pitch, self.symbolic);
        families.extend(more.iter());
        self.substitute = system_font(&families, self.bold, self.italic);
    }

    fn builtin_table(&self) -> Option<&'static [u16; 256]> {
        match self.builtin_unicode {
            1 => Some(&tables::SYMBOL),
            2 => Some(&tables::ZAPF_DINGBATS),
            _ => None,
        }
    }

    fn load_simple(&mut self, doc: &Document, dict: &Obj) {
        let descriptor = doc.get(dict, "FontDescriptor");
        self.load_descriptor(doc, &descriptor);
        if self.program.is_none() && self.font_type != FontType::Type3 {
            self.load_substitute();
        }
        if self.font_type == FontType::Type3 {
            let m = doc.get(dict, "FontMatrix");
            if m.len() >= 6 {
                let v: Vec<f64> = (0..6).map(|i| doc.resolve(m.at(i)).as_f64(0.0)).collect();
                self.type3_matrix = Matrix::new(v[0], v[1], v[2], v[3], v[4], v[5]);
            }
            self.char_procs = doc.get(dict, "CharProcs");
            self.type3_resources = doc.get(dict, "Resources");
        }
        let first_char = doc.get(dict, "FirstChar").as_int(0);
        let widths = doc.get(dict, "Widths");
        for i in 0..widths.len() {
            let code = first_char + i as i64;
            if (0..256).contains(&code) {
                self.widths[code as usize] = doc.resolve(widths.at(i)).as_f64(0.0);
            }
        }
        if self.font_type == FontType::Type3 {
            // Type 3 widths are in glyph space; convert to 1/1000 of text space.
            let m = self.type3_matrix;
            for w in self.widths.iter_mut().filter(|w| **w >= 0.0) {
                *w = m.apply_vector(*w, 0.0).x * 1000.0;
            }
        }
        // Encoding: base encoding and differences.
        let encoding = doc.get(dict, "Encoding");
        let mut base_name = Obj::Null;
        let mut differences = Obj::Null;
        if encoding.is_name() {
            base_name = encoding.clone();
        } else if encoding.is_dict() {
            base_name = doc.get(&encoding, "BaseEncoding");
            differences = doc.get(&encoding, "Differences");
        }
        let mut base = match base_name.name_str() {
            "WinAnsiEncoding" => tables::encoding(NamedEncoding::WinAnsi),
            "MacRomanEncoding" => tables::encoding(NamedEncoding::MacRoman),
            "StandardEncoding" => tables::encoding(NamedEncoding::Standard),
            "PDFDocEncoding" => tables::encoding(NamedEncoding::PdfDoc),
            _ => None,
        };
        let builtin = self.program.as_ref().map(|p| p.builtin_encoding()).unwrap_or_default();
        let nonsymbolic = self.flags & 32 != 0 || self.flags & 4 == 0;
        if base.is_none() && self.font_type != FontType::Type3 {
            let uses_builtin = self.program.as_ref().is_some_and(|p| p.kind() != Kind::TrueType) && !builtin.is_empty();
            if !uses_builtin && self.builtin_unicode == 0 && (nonsymbolic || self.program.is_none()) {
                base = tables::encoding(if self.font_type == FontType::TrueType { NamedEncoding::WinAnsi } else { NamedEncoding::Standard });
            }
        }
        for code in 0..256 {
            if let Some(b) = base {
                if let Some(n) = b[code] {
                    self.names[code] = n.as_bytes().to_vec();
                }
            } else if let Some(n) = builtin.get(&(code as u32)) {
                self.names[code] = n.clone();
            }
        }
        if differences.is_array() {
            let mut code: i64 = 0;
            for i in 0..differences.len() {
                let item = doc.resolve(differences.at(i));
                if item.is_number() {
                    code = item.as_int(0);
                } else if item.is_name() {
                    if (0..256).contains(&code) {
                        self.names[code as usize] = item.bytes().to_vec();
                    }
                    code += 1;
                }
            }
        }
        for code in 0..256 {
            self.glyphs[code] = self.glyph_for_simple_code(code as u32);
        }
    }

    fn glyph_for_simple_code(&self, code: u32) -> i32 {
        if self.font_type == FontType::Type3 {
            return -1;
        }
        let name = &self.names[code as usize];
        let Some(program) = self.program.as_deref() else {
            let text = self.unicode_for_code(code, 1);
            return self.substitute_glyph(&text);
        };
        let positive = |g: Option<i32>| g.filter(|&g| g > 0);
        if program.kind() == Kind::TrueType {
            let has_differences = !name.is_empty();
            if program.has_unicode_cmap() && (!self.symbolic || has_differences) {
                let text = unicode_for_glyph_name(name);
                if text.is_empty() && !name.is_empty() {
                    if let Some(g) = positive(program.glyph_for_name(name)) {
                        return g;
                    }
                }
                if let Some(c) = text.chars().next() {
                    if let Some(g) = positive(program.glyph_for_unicode(c as u32)) {
                        return g;
                    }
                }
            }
            if !name.is_empty() {
                if let Some(g) = positive(program.glyph_for_name(name)) {
                    return g;
                }
                if program.has_mac_cmap() && !program.has_symbol_cmap() {
                    // Name -> Mac Roman code -> (1,0) cmap.
                    if let Some(mac) = tables::encoding(NamedEncoding::MacRoman) {
                        for (c, n) in mac.iter().enumerate() {
                            if n.is_some_and(|n| n.as_bytes() == name.as_slice()) {
                                if let Some(g) = positive(program.glyph_for_mac_code(c as u32)) {
                                    return g;
                                }
                            }
                        }
                    }
                }
            }
            if let Some(g) = positive(program.glyph_for_code(code)) {
                return g;
            }
            if !program.has_unicode_cmap() && !program.has_symbol_cmap() && !program.has_mac_cmap() {
                return if (code as usize) < program.glyph_count() { code as i32 } else { -1 };
            }
            return -1;
        }
        // Type 1 and CFF.
        if !name.is_empty() {
            if let Some(g) = program.glyph_for_name(name) {
                return g;
            }
            if let Some(c) = unicode_for_glyph_name(name).chars().next() {
                if let Some(g) = program.glyph_for_unicode(c as u32) {
                    return g;
                }
            }
        }
        if let Some(g) = program.glyph_for_code(code) {
            return g;
        }
        if program.is_cid_keyed() || program.glyph_for_name(b".notdef").is_none() {
            return if (code as usize) < program.glyph_count() { code as i32 } else { -1 };
        }
        -1
    }

    fn substitute_glyph(&self, text: &str) -> i32 {
        let Some(c) = text.chars().next() else { return -1 };
        if let Some(s) = &self.substitute {
            if let Some(g) = s.glyph_for_unicode(c as u32).filter(|&g| g > 0) {
                return g;
            }
        }
        for (i, f) in fallback_fonts().iter().enumerate() {
            if let Some(g) = f.glyph_for_unicode(c as u32).filter(|&g| g > 0) {
                return g | ((i as i32 + 1) << 24);
            }
        }
        -1
    }

    fn substitute_program(&self, glyph: i32) -> Option<&Arc<FontProgram>> {
        let fallback = (glyph >> 24) as usize;
        if fallback == 0 {
            self.substitute.as_ref()
        } else {
            fallback_fonts().get(fallback - 1)
        }
    }

    fn simple_width(&self, code: u32) -> f64 {
        let c = code as usize;
        if c < 256 && self.widths[c] >= 0.0 {
            return self.widths[c];
        }
        if let Some(core) = self.standard_font {
            if let Some(ch) = self.unicode_for_code(code, 1).chars().next() {
                let mut w = core.width(ch);
                if w.is_none() {
                    if let Some(t) = self.builtin_table() {
                        w = char::from_u32(t[c & 0xFF] as u32).and_then(|u| core.width(u));
                    }
                }
                if let Some(w) = w {
                    return w as f64;
                }
            }
        }
        if self.missing_width > 0.0 {
            return self.missing_width;
        }
        if c < 256 && self.glyphs[c] >= 0 {
            if let Some(p) = &self.program {
                if let Some(a) = p.advance(self.glyphs[c]) {
                    return a * 1000.0;
                }
            } else if self.glyphs[c] >> 24 == 0 {
                if let Some(a) = self.substitute.as_ref().and_then(|s| s.advance(self.glyphs[c])) {
                    return a * 1000.0;
                }
            }
        }
        0.0
    }

    pub fn unicode_for_code(&self, code: u32, length: usize) -> String {
        if self.has_to_unicode {
            if let Some(t) = self.to_unicode.unicode(code, length).filter(|t| !t.is_empty()) {
                return t;
            }
        }
        if self.is_composite() {
            if self.cmap.codes_are_unicode() {
                if length == 4 {
                    return String::from_utf16_lossy(&[(code >> 16) as u16, (code & 0xFFFF) as u16]);
                }
                return char::from_u32(code).map(String::from).unwrap_or_default();
            }
            return String::new();
        }
        if code < 256 {
            let c = code as usize;
            let from_table = || self.builtin_table().and_then(|t| char::from_u32(t[c] as u32)).filter(|&ch| ch != '\0').map(String::from);
            if self.builtin_unicode != 0 && self.names[c].is_empty() {
                if let Some(t) = from_table() {
                    return t;
                }
            }
            let text = unicode_for_glyph_name(&self.names[c]);
            if !text.is_empty() {
                return text;
            }
            if let Some(t) = from_table() {
                return t;
            }
            if self.names[c].is_empty() && (32..127).contains(&code) {
                return (code as u8 as char).to_string();
            }
        }
        String::new()
    }

    fn load_composite(&mut self, doc: &Document, dict: &Obj) {
        let encoding = doc.get(dict, "Encoding");
        if encoding.is_name() {
            if !self.cmap.load_predefined(encoding.bytes()) {
                self.cmap.load_predefined(b"Identity-H");
            }
        } else if encoding.is_stream() {
            let use_cmap = doc.get(&encoding, "UseCMap");
            if use_cmap.is_name() {
                self.cmap.load_predefined(use_cmap.bytes());
            } else if use_cmap.is_stream() {
                self.cmap.parse(&doc.stream_data(&use_cmap), 1);
            }
            self.cmap.parse(&doc.stream_data(&encoding), 0);
            if doc.get(&encoding, "WMode").as_int(0) == 1 {
                self.cmap.vertical = true;
            }
        } else {
            self.cmap.load_predefined(b"Identity-H");
        }
        let descendants = doc.get(dict, "DescendantFonts");
        let cid_font = doc.resolve(if descendants.is_array() { descendants.at(0) } else { &descendants });
        self.font_type = if doc.get(&cid_font, "Subtype").is_name_of("CIDFontType2") { FontType::CidType2 } else { FontType::CidType0 };
        if self.base_font.is_empty() {
            self.base_font = String::from_utf8_lossy(doc.get(&cid_font, "BaseFont").bytes()).into_owned();
        }
        let descriptor = doc.get(&cid_font, "FontDescriptor");
        self.load_descriptor(doc, &descriptor);
        if self.program.is_none() {
            self.load_substitute();
        }
        self.default_width = doc.get(&cid_font, "DW").as_f64(1000.0);
        let w = doc.get(&cid_font, "W");
        let mut i = 0;
        while i < w.len() && self.cid_widths.len() < 1_000_000 {
            let first = doc.resolve(w.at(i));
            let second = doc.resolve(w.at(i + 1));
            if second.is_array() {
                let start = first.as_int(0).max(0) as u32;
                for k in 0..second.len() {
                    self.cid_widths.insert(start + k as u32, doc.resolve(second.at(k)).as_f64(0.0));
                }
                i += 2;
            } else {
                let low = first.as_int(0).max(0) as u32;
                let high = second.as_int(0).max(0) as u32;
                let width = doc.resolve(w.at(i + 2)).as_f64(0.0);
                let mut c = low;
                while c <= high && c - low < 65536 {
                    self.cid_widths.insert(c, width);
                    c += 1;
                }
                i += 3;
            }
        }
        let dw2 = doc.get(&cid_font, "DW2");
        if dw2.len() >= 2 {
            self.default_vertical = [doc.resolve(dw2.at(0)).as_f64(880.0), doc.resolve(dw2.at(1)).as_f64(-1000.0)];
        }
        let w2 = doc.get(&cid_font, "W2");
        let mut i = 0;
        while i < w2.len() {
            let first = doc.resolve(w2.at(i));
            let second = doc.resolve(w2.at(i + 1));
            if second.is_array() {
                let start = first.as_int(0).max(0) as u32;
                let mut k = 0;
                while k + 2 < second.len() {
                    let f = |j: usize| doc.resolve(second.at(j)).as_f64(0.0);
                    self.cid_vertical.insert(start + k as u32 / 3, (f(k), Point::new(f(k + 1), f(k + 2))));
                    k += 3;
                }
                i += 2;
            } else {
                let low = first.as_int(0).max(0) as u32;
                let high = second.as_int(0).max(0) as u32;
                let f = |j: usize| doc.resolve(w2.at(j)).as_f64(0.0);
                let entry = (f(i + 2), Point::new(f(i + 3), f(i + 4)));
                let mut c = low;
                while c <= high && c - low < 65536 {
                    self.cid_vertical.insert(c, entry);
                    c += 1;
                }
                i += 5;
            }
        }
        let cid_to_gid = doc.get(&cid_font, "CIDToGIDMap");
        if cid_to_gid.is_stream() {
            let map = doc.stream_data(&cid_to_gid);
            self.cid_to_gid = Some(map.chunks_exact(2).map(|c| (c[0] as u16) << 8 | c[1] as u16).collect());
        }
    }

    /// Splits a string into glyphs.
    pub fn decode(&self, s: &[u8]) -> Vec<Glyph> {
        let mut glyphs = Vec::with_capacity(s.len());
        let mut pos = 0;
        while pos < s.len() {
            let mut g = Glyph::default();
            if self.is_composite() {
                g.length = self.cmap.code_length(s, pos);
                if pos + g.length > s.len() {
                    break;
                }
                g.code = code_value(&s[pos..pos + g.length]);
                pos += g.length;
                let mut cid = self.cmap.cid(g.code, g.length);
                g.text = self.unicode_for_code(g.code, g.length);
                if cid.is_none() && !self.cmap.codes_are_unicode() {
                    cid = Some(0);
                }
                let width = cid.and_then(|c| self.cid_widths.get(&c).copied()).unwrap_or(self.default_width);
                g.width = width / 1000.0;
                if self.cmap.is_vertical() {
                    match cid.and_then(|c| self.cid_vertical.get(&c)) {
                        Some((w1, v)) => {
                            g.vertical = w1 / 1000.0;
                            g.origin = Point::new(v.x / 1000.0, v.y / 1000.0);
                        }
                        None => {
                            g.vertical = self.default_vertical[1] / 1000.0;
                            g.origin = Point::new(width / 2000.0, self.default_vertical[0] / 1000.0);
                        }
                    }
                }
                g.glyph = match &self.program {
                    Some(p) => match cid {
                        None => g.text.chars().next().and_then(|c| p.glyph_for_unicode(c as u32)).unwrap_or(-1),
                        Some(cid) if self.font_type == FontType::CidType2 || p.kind() == Kind::TrueType => match &self.cid_to_gid {
                            Some(map) => map.get(cid as usize).copied().unwrap_or(0) as i32,
                            None => p.glyph_for_cid(cid).unwrap_or(-1),
                        },
                        Some(cid) => p.glyph_for_cid(cid).unwrap_or(-1),
                    },
                    None => self.substitute_glyph(&g.text),
                };
                g.word_space = g.length == 1 && g.code == 32;
            } else {
                g.code = s[pos] as u32;
                pos += 1;
                g.length = 1;
                g.glyph = self.glyphs[g.code as usize];
                g.text = self.unicode_for_code(g.code, 1);
                g.width = self.simple_width(g.code) / 1000.0;
                g.word_space = g.code == 32;
                if self.program.is_none() && g.glyph < 0 && self.font_type != FontType::Type3 {
                    g.glyph = self.substitute_glyph(&g.text);
                }
            }
            glyphs.push(g);
        }
        glyphs
    }

    /// The outline of a glyph in glyph space (1.0 = one unit of text space), y up.
    pub fn path(&self, glyph: &Glyph) -> Arc<Path> {
        if glyph.glyph < 0 || self.font_type == FontType::Type3 {
            return Arc::new(Path::new());
        }
        if let Some(p) = self.path_cache.lock().ok().and_then(|c| c.get(&glyph.glyph).cloned()) {
            return p;
        }
        let path = if let Some(p) = &self.program {
            p.glyph_path(glyph.glyph)
        } else if let Some(sub) = self.substitute_program(glyph.glyph) {
            let id = glyph.glyph & 0xFF_FFFF;
            let mut path = sub.glyph_path(id);
            // Fit the substitute glyph to the width of the PDF font.
            if let Some(a) = sub.advance(id) {
                if a > 0.001 && glyph.width > 0.01 {
                    let ratio = glyph.width / a;
                    if (ratio - 1.0).abs() > 0.05 {
                        path = path.transformed(&Matrix::scale(ratio.clamp(0.6, 1.4), 1.0));
                    }
                }
            }
            path
        } else {
            Path::new()
        };
        let path = Arc::new(path);
        if let Ok(mut cache) = self.path_cache.lock() {
            if cache.len() < 4096 {
                cache.insert(glyph.glyph, path.clone());
            }
        }
        path
    }

    /// The content stream of a Type 3 glyph.
    pub fn char_proc(&self, code: u32) -> Obj {
        if code > 255 || self.names[code as usize].is_empty() {
            return Obj::Null;
        }
        let name = String::from_utf8_lossy(&self.names[code as usize]).into_owned();
        self.char_procs.get(&name).clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cmaps() {
        let mut m = CMap::default();
        m.parse(
            b"/CIDInit /ProcSet findresource begin 1 begincodespacerange <0000> <FFFF> endcodespacerange \
              2 beginbfchar <0003> <0020> <0024> <00660069> endbfchar \
              1 beginbfrange <0041> <0043> <0061> endbfrange \
              1 beginbfrange <0050> <0051> [<0058> <0059>] endbfrange end",
            0,
        );
        assert_eq!(m.code_length(b"\x00\x41", 0), 2);
        assert_eq!(m.unicode(0x24, 2).as_deref(), Some("fi"));
        assert_eq!(m.unicode(0x42, 2).as_deref(), Some("b"));
        assert_eq!(m.unicode(0x51, 2).as_deref(), Some("Y"));
        assert_eq!(m.unicode(0x99, 2), None);
    }
}
