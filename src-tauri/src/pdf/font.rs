// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Font programs embedded in PDF files: TrueType and OpenType (glyf or CFF outlines), CFF (also
// CID-keyed, Type 2 charstrings) and Type 1 (PFA and PFB, Type 1 charstrings with flex and seac).
// References: OpenType specification, Adobe Technical Notes 5176 (CFF) and 5177 (Type 2
// charstrings), Adobe Type 1 Font Format.

use std::collections::HashMap;

use super::geom::{Matrix, Point};
use super::object::{find, is_white, Lexer, Obj};
use super::path::{Path, Seg};
use super::tables::{self, NamedEncoding};

fn u32_at(d: &[u8], p: usize) -> u32 {
    if p.checked_add(4).is_none_or(|e| e > d.len()) {
        return 0;
    }
    u32::from_be_bytes([d[p], d[p + 1], d[p + 2], d[p + 3]])
}
fn u16_at(d: &[u8], p: usize) -> u32 {
    if p.checked_add(2).is_none_or(|e| e > d.len()) {
        return 0;
    }
    (d[p] as u32) << 8 | d[p + 1] as u32
}
fn s16_at(d: &[u8], p: usize) -> i32 {
    u16_at(d, p) as u16 as i16 as i32
}
fn u8_at(d: &[u8], p: usize) -> u32 {
    d.get(p).copied().unwrap_or(0) as u32
}
fn slice(d: &[u8], start: usize, len: usize) -> &[u8] {
    let s = start.min(d.len());
    let e = start.saturating_add(len).min(d.len());
    &d[s..e]
}

fn standard_name(code: i64) -> Option<&'static str> {
    if !(0..256).contains(&code) {
        return None;
    }
    tables::encoding(NamedEncoding::Standard).and_then(|e| e[code as usize])
}

/// The 258 standard Macintosh glyph names of the TrueType post table.
const MAC_GLYPH_NAMES: [&str; 258] = [
    ".notdef", ".null", "nonmarkingreturn", "space", "exclam", "quotedbl", "numbersign", "dollar", "percent", "ampersand",
    "quotesingle", "parenleft", "parenright", "asterisk", "plus", "comma", "hyphen", "period", "slash", "zero", "one", "two",
    "three", "four", "five", "six", "seven", "eight", "nine", "colon", "semicolon", "less", "equal", "greater", "question",
    "at", "A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M", "N", "O", "P", "Q", "R", "S", "T", "U", "V", "W",
    "X", "Y", "Z", "bracketleft", "backslash", "bracketright", "asciicircum", "underscore", "grave", "a", "b", "c", "d", "e",
    "f", "g", "h", "i", "j", "k", "l", "m", "n", "o", "p", "q", "r", "s", "t", "u", "v", "w", "x", "y", "z", "braceleft",
    "bar", "braceright", "asciitilde", "Adieresis", "Aring", "Ccedilla", "Eacute", "Ntilde", "Odieresis", "Udieresis",
    "aacute", "agrave", "acircumflex", "adieresis", "atilde", "aring", "ccedilla", "eacute", "egrave", "ecircumflex",
    "edieresis", "iacute", "igrave", "icircumflex", "idieresis", "ntilde", "oacute", "ograve", "ocircumflex", "odieresis",
    "otilde", "uacute", "ugrave", "ucircumflex", "udieresis", "dagger", "degree", "cent", "sterling", "section", "bullet",
    "paragraph", "germandbls", "registered", "copyright", "trademark", "acute", "dieresis", "notequal", "AE", "Oslash",
    "infinity", "plusminus", "lessequal", "greaterequal", "yen", "mu", "partialdiff", "summation", "product", "pi",
    "integral", "ordfeminine", "ordmasculine", "Omega", "ae", "oslash", "questiondown", "exclamdown", "logicalnot",
    "radical", "florin", "approxequal", "Delta", "guillemotleft", "guillemotright", "ellipsis", "nonbreakingspace",
    "Agrave", "Atilde", "Otilde", "OE", "oe", "endash", "emdash", "quotedblleft", "quotedblright", "quoteleft",
    "quoteright", "divide", "lozenge", "ydieresis", "Ydieresis", "fraction", "currency", "guilsinglleft",
    "guilsinglright", "fi", "fl", "daggerdbl", "periodcentered", "quotesinglbase", "quotedblbase", "perthousand",
    "Acircumflex", "Ecircumflex", "Aacute", "Edieresis", "Egrave", "Iacute", "Icircumflex", "Idieresis", "Igrave", "Oacute",
    "Ocircumflex", "apple", "Ograve", "Uacute", "Ucircumflex", "Ugrave", "dotlessi", "circumflex", "tilde", "macron",
    "breve", "dotaccent", "ring", "cedilla", "hungarumlaut", "ogonek", "caron", "Lslash", "lslash", "Scaron", "scaron",
    "Zcaron", "zcaron", "brokenbar", "Eth", "eth", "Yacute", "yacute", "Thorn", "thorn", "minus", "multiply",
    "onesuperior", "twosuperior", "threesuperior", "onehalf", "onequarter", "threequarters", "franc", "Gbreve", "gbreve",
    "Idotaccent", "Scedilla", "scedilla", "Cacute", "cacute", "Ccaron", "ccaron", "dcroat",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    TrueType,
    Cff,
    Type1,
}

/// A parsed font program.
pub enum FontProgram {
    TrueType(Box<TrueTypeFont>),
    Cff(Box<CffFont>),
    Type1(Box<Type1Font>),
}

impl FontProgram {
    /// Reads a font program; the kind is guessed from the data (the hint decides for data
    /// without a clear signature).
    pub fn load(data: &[u8], hint: Kind) -> Option<FontProgram> {
        Self::load_face(data, 0, hint)
    }

    /// Like load, with the index of the face in a font collection (TTC).
    pub fn load_face(data: &[u8], index: u32, hint: Kind) -> Option<FontProgram> {
        if data.len() < 4 {
            return None;
        }
        let tag = u32_at(data, 0);
        if matches!(tag, 0x0001_0000 | 0x7472_7565 | 0x4F54_544F | 0x7474_6366 | 0x0002_0000) {
            return TrueTypeFont::parse(data, index).map(|f| FontProgram::TrueType(Box::new(f)));
        }
        if data.starts_with(b"%!") || data[0] == 0x80 || hint == Kind::Type1 {
            if let Some(f) = Type1Font::parse(data) {
                return Some(FontProgram::Type1(Box::new(f)));
            }
        }
        if data[0] == 1 {
            if let Some(f) = CffFont::parse(data) {
                return Some(FontProgram::Cff(Box::new(f)));
            }
        }
        if hint == Kind::TrueType {
            return TrueTypeFont::parse(data, 0).map(|f| FontProgram::TrueType(Box::new(f)));
        }
        None
    }

    pub fn kind(&self) -> Kind {
        match self {
            FontProgram::TrueType(f) if f.cff.is_some() => Kind::Cff,
            FontProgram::TrueType(_) => Kind::TrueType,
            FontProgram::Cff(_) => Kind::Cff,
            FontProgram::Type1(_) => Kind::Type1,
        }
    }
    pub fn glyph_count(&self) -> usize {
        match self {
            FontProgram::TrueType(f) => f.glyph_count(),
            FontProgram::Cff(f) => f.char_strings.len(),
            FontProgram::Type1(f) => f.names.len(),
        }
    }
    /// The outline of a glyph in glyph space: 1.0 is one unit of text space (the font matrix
    /// is applied), y points up.
    pub fn glyph_path(&self, glyph: i32) -> Path {
        match self {
            FontProgram::TrueType(f) => f.glyph_path(glyph),
            FontProgram::Cff(f) => f.glyph_path(glyph),
            FontProgram::Type1(f) => f.glyph_path(glyph),
        }
    }
    /// The advance width in the same units, None if unknown.
    pub fn advance(&self, glyph: i32) -> Option<f64> {
        match self {
            FontProgram::TrueType(f) => f.advance(glyph),
            FontProgram::Cff(f) => f.advance(glyph),
            FontProgram::Type1(f) => f.advance(glyph),
        }
    }
    pub fn glyph_for_name(&self, name: &[u8]) -> Option<i32> {
        match self {
            FontProgram::TrueType(f) => f.post_names.get(name).copied().or_else(|| f.cff.as_ref().and_then(|c| c.glyph_for_name(name))),
            FontProgram::Cff(f) => f.glyph_for_name(name),
            FontProgram::Type1(f) => f.name_to_glyph.get(name).copied(),
        }
    }
    /// A code through the font's own encoding (Type 1, CFF) or its symbol or Mac cmap.
    pub fn glyph_for_code(&self, code: u32) -> Option<i32> {
        match self {
            FontProgram::TrueType(f) => f.glyph_for_code(code),
            FontProgram::Cff(f) => f.glyph_for_code(code),
            FontProgram::Type1(f) => f.encoding.get(&code).and_then(|n| f.name_to_glyph.get(n.as_slice()).copied()),
        }
    }
    pub fn glyph_for_unicode(&self, c: u32) -> Option<i32> {
        match self {
            FontProgram::TrueType(f) => f.unicode.get(&c).copied().or_else(|| f.cff.as_ref().and_then(|cf| cf.glyph_for_unicode(c))),
            FontProgram::Cff(f) => f.glyph_for_unicode(c),
            FontProgram::Type1(f) => {
                let name = char::from_u32(c).and_then(tables::glyph_name_of)?;
                f.name_to_glyph.get(name.as_bytes()).copied()
            }
        }
    }
    /// For CID-keyed CFF fonts the glyph of a CID; other fonts use the CID as glyph number.
    pub fn glyph_for_cid(&self, cid: u32) -> Option<i32> {
        match self {
            FontProgram::TrueType(f) => match &f.cff {
                Some(c) => c.glyph_for_cid(cid),
                None => Some(cid as i32),
            },
            FontProgram::Cff(f) => f.glyph_for_cid(cid),
            FontProgram::Type1(_) => Some(cid as i32),
        }
    }
    pub fn is_cid_keyed(&self) -> bool {
        match self {
            FontProgram::TrueType(f) => f.cff.as_ref().is_some_and(|c| c.cid),
            FontProgram::Cff(f) => f.cid,
            FontProgram::Type1(_) => false,
        }
    }
    /// The built-in encoding (code -> glyph name) of Type 1 and CFF fonts.
    pub fn builtin_encoding(&self) -> HashMap<u32, Vec<u8>> {
        match self {
            FontProgram::TrueType(_) => HashMap::new(),
            FontProgram::Cff(f) => f.encoding.clone(),
            FontProgram::Type1(f) => f.encoding.clone(),
        }
    }
    pub fn has_unicode_cmap(&self) -> bool {
        matches!(self, FontProgram::TrueType(f) if !f.unicode.is_empty())
    }
    pub fn has_symbol_cmap(&self) -> bool {
        matches!(self, FontProgram::TrueType(f) if !f.symbol.is_empty())
    }
    pub fn has_mac_cmap(&self) -> bool {
        matches!(self, FontProgram::TrueType(f) if !f.mac.is_empty())
    }
    pub fn glyph_for_mac_code(&self, code: u32) -> Option<i32> {
        match self {
            FontProgram::TrueType(f) => f.mac.get(&code).copied(),
            _ => None,
        }
    }
}

// ---------------------------------------------------------------------------------------------
// CFF

#[derive(Clone, Default)]
struct CffPrivate {
    subrs: Vec<Vec<u8>>,
    default_width: f64,
    nominal_width: f64,
    matrix: Option<Matrix>,
}

pub struct CffFont {
    data: Vec<u8>,
    char_strings: Vec<Vec<u8>>,
    strings: Vec<Vec<u8>>,
    global_subrs: Vec<Vec<u8>>,
    privates: Vec<CffPrivate>,
    fd_select: Vec<u8>,
    name_to_glyph: HashMap<Vec<u8>, i32>,
    cid_to_glyph: HashMap<u32, i32>,
    encoding: HashMap<u32, Vec<u8>>,
    code_to_glyph: HashMap<u32, i32>,
    matrix: Matrix,
    cid: bool,
}

type DictMap = HashMap<u32, Vec<f64>>;

fn read_index(d: &[u8], pos: usize) -> (Vec<Vec<u8>>, usize) {
    let count = u16_at(d, pos) as usize;
    if count == 0 {
        return (Vec::new(), pos + 2);
    }
    let off_size = u8_at(d, pos + 2) as usize;
    if !(1..=4).contains(&off_size) {
        return (Vec::new(), d.len());
    }
    let offsets = pos + 3;
    let base = offsets + (count + 1) * off_size - 1;
    let offset_at = |i: usize| -> usize {
        let mut v = 0usize;
        for k in 0..off_size {
            v = (v << 8) | u8_at(d, offsets + i * off_size + k) as usize;
        }
        v
    };
    let mut items = Vec::with_capacity(count.min(65536));
    for i in 0..count {
        let start = base + offset_at(i);
        let end = base + offset_at(i + 1);
        if end < start || end > d.len() {
            items.push(Vec::new());
        } else {
            items.push(d[start..end].to_vec());
        }
    }
    (items, base + offset_at(count))
}

fn read_dict(dict: &[u8]) -> DictMap {
    let mut result = DictMap::new();
    let mut operands: Vec<f64> = Vec::new();
    let mut p = 0;
    while p < dict.len() {
        let b0 = dict[p] as i32;
        if b0 <= 21 {
            let mut op = b0 as u32;
            p += 1;
            if b0 == 12 {
                op = 1200 + u8_at(dict, p);
                p += 1;
            }
            result.insert(op, std::mem::take(&mut operands));
        } else if b0 == 28 {
            operands.push(s16_at(dict, p + 1) as f64);
            p += 3;
        } else if b0 == 29 {
            operands.push(u32_at(dict, p + 1) as i32 as f64);
            p += 5;
        } else if b0 == 30 {
            let mut text = String::new();
            p += 1;
            let mut done = false;
            while p < dict.len() && !done {
                let byte = dict[p];
                p += 1;
                for nibble in [byte >> 4, byte & 0x0F] {
                    match nibble {
                        0..=9 => text.push((b'0' + nibble) as char),
                        0xA => text.push('.'),
                        0xB => text.push('E'),
                        0xC => text.push_str("E-"),
                        0xE => text.push('-'),
                        0xF => {
                            done = true;
                            break;
                        }
                        _ => {}
                    }
                }
            }
            operands.push(text.parse().unwrap_or(0.0));
        } else if (32..=246).contains(&b0) {
            operands.push((b0 - 139) as f64);
            p += 1;
        } else if (247..=250).contains(&b0) {
            operands.push(((b0 - 247) * 256 + u8_at(dict, p + 1) as i32 + 108) as f64);
            p += 2;
        } else if (251..=254).contains(&b0) {
            operands.push((-(b0 - 251) * 256 - u8_at(dict, p + 1) as i32 - 108) as f64);
            p += 2;
        } else {
            p += 1;
        }
    }
    result
}

fn dv(d: &DictMap, op: u32, i: usize, fallback: f64) -> f64 {
    d.get(&op).and_then(|v| v.get(i)).copied().unwrap_or(fallback)
}

fn matrix_of(v: &[f64]) -> Matrix {
    Matrix::new(v[0], v[1], v[2], v[3], v[4], v[5])
}

fn subr_bias(count: usize) -> i64 {
    if count < 1240 {
        107
    } else if count < 33900 {
        1131
    } else {
        32768
    }
}

struct CffState {
    path: Path,
    width: f64,
    stack: Vec<f64>,
    width_done: bool,
    stems: usize,
    open: bool,
    pt: Point,
    ended: bool,
}

impl CffFont {
    fn parse(data: &[u8]) -> Option<CffFont> {
        if data.len() < 4 || data[0] != 1 {
            return None;
        }
        let header_size = data[2] as usize;
        let (_, names_end) = read_index(data, header_size);
        let (tops, tops_end) = read_index(data, names_end);
        let (strings, strings_end) = read_index(data, tops_end);
        let (global_subrs, _) = read_index(data, strings_end);
        let top = read_dict(tops.first()?);
        let mut font = CffFont {
            data: data.to_vec(),
            char_strings: Vec::new(),
            strings,
            global_subrs,
            privates: Vec::new(),
            fd_select: Vec::new(),
            name_to_glyph: HashMap::new(),
            cid_to_glyph: HashMap::new(),
            encoding: HashMap::new(),
            code_to_glyph: HashMap::new(),
            matrix: Matrix::new(0.001, 0.0, 0.0, 0.001, 0.0, 0.0),
            cid: top.contains_key(&1230),
        };
        if let Some(m) = top.get(&1207).filter(|m| m.len() >= 6) {
            font.matrix = matrix_of(m);
        }
        let cs_offset = dv(&top, 17, 0, 0.0) as usize;
        if cs_offset == 0 {
            return None;
        }
        font.char_strings = read_index(data, cs_offset).0;
        let glyphs = font.char_strings.len();
        if font.cid {
            let (fd_array, _) = read_index(data, dv(&top, 1236, 0, 0.0) as usize);
            for fd in &fd_array {
                let p = font.read_private(&read_dict(fd));
                font.privates.push(p);
            }
            if font.privates.is_empty() {
                font.privates.push(CffPrivate::default());
            }
            font.fd_select = vec![0; glyphs];
            let fs = dv(&top, 1237, 0, 0.0) as usize;
            if fs > 0 {
                match u8_at(data, fs) {
                    0 => {
                        for g in 0..glyphs {
                            font.fd_select[g] = u8_at(data, fs + 1 + g) as u8;
                        }
                    }
                    3 => {
                        let ranges = u16_at(data, fs + 1) as usize;
                        for r in 0..ranges {
                            let p = fs + 3 + r * 3;
                            let first = u16_at(data, p) as usize;
                            let fd = u8_at(data, p + 2) as u8;
                            let next = u16_at(data, p + 3) as usize;
                            for g in first..next.min(glyphs) {
                                font.fd_select[g] = fd;
                            }
                        }
                    }
                    _ => {}
                }
            }
        } else {
            let p = font.read_private(&top);
            font.privates.push(p);
        }
        // Charset: glyph -> SID (or CID).
        let mut charset: Vec<u32> = (0..glyphs as u32).collect();
        let cs = dv(&top, 15, 0, 0.0) as usize;
        if cs > 2 {
            charset = vec![0; glyphs];
            let format = u8_at(data, cs);
            let mut p = cs + 1;
            let mut g = 1;
            if format == 0 {
                while g < glyphs {
                    charset[g] = u16_at(data, p);
                    p += 2;
                    g += 1;
                }
            } else if format == 1 || format == 2 {
                while g < glyphs && p < data.len() {
                    let first = u16_at(data, p);
                    let left = if format == 1 { u8_at(data, p + 2) } else { u16_at(data, p + 2) };
                    p += if format == 1 { 3 } else { 4 };
                    let mut k = 0;
                    while k <= left && g < glyphs {
                        charset[g] = first + k;
                        g += 1;
                        k += 1;
                    }
                }
            }
        }
        for (g, &sid) in charset.iter().enumerate() {
            if font.cid {
                font.cid_to_glyph.insert(sid, g as i32);
            } else {
                let name = font.string_for(sid as usize);
                if !name.is_empty() {
                    font.name_to_glyph.entry(name).or_insert(g as i32);
                }
            }
        }
        if !font.cid {
            let enc = dv(&top, 16, 0, 0.0) as usize;
            if enc == 0 {
                for code in 0..256 {
                    if let Some(n) = standard_name(code) {
                        font.encoding.insert(code as u32, n.as_bytes().to_vec());
                    }
                }
            } else if enc > 1 {
                let format = u8_at(data, enc);
                let mut p = enc + 1;
                if format & 0x7F == 0 {
                    let count = u8_at(data, p) as usize;
                    p += 1;
                    for i in 1..=count {
                        if i < glyphs {
                            font.code_to_glyph.insert(u8_at(data, p), i as i32);
                        }
                        p += 1;
                    }
                } else if format & 0x7F == 1 {
                    let ranges = u8_at(data, p);
                    p += 1;
                    let mut g = 1;
                    for _ in 0..ranges {
                        let first = u8_at(data, p);
                        let left = u8_at(data, p + 1);
                        p += 2;
                        let mut k = 0;
                        while k <= left && g < glyphs {
                            font.code_to_glyph.insert(first + k, g as i32);
                            g += 1;
                            k += 1;
                        }
                    }
                }
                if format & 0x80 != 0 {
                    let supplements = u8_at(data, p);
                    p += 1;
                    for _ in 0..supplements {
                        let code = u8_at(data, p);
                        let sid = u16_at(data, p + 1);
                        p += 3;
                        let name = font.string_for(sid as usize);
                        font.encoding.insert(code, name);
                    }
                }
                let pairs: Vec<(u32, i32)> = font.code_to_glyph.iter().map(|(&c, &g)| (c, g)).collect();
                for (code, g) in pairs {
                    if !font.encoding.contains_key(&code) {
                        let name = font.string_for(charset[g as usize] as usize);
                        font.encoding.insert(code, name);
                    }
                }
            }
        }
        if glyphs > 0 {
            Some(font)
        } else {
            None
        }
    }

    fn read_private(&self, top: &DictMap) -> CffPrivate {
        let mut p = CffPrivate::default();
        if let Some(entry) = top.get(&18).filter(|e| e.len() >= 2) {
            let size = entry[0].max(0.0) as usize;
            let offset = entry[1].max(0.0) as usize;
            if offset > 0 && offset + size <= self.data.len() {
                let dict = read_dict(&self.data[offset..offset + size]);
                p.default_width = dv(&dict, 20, 0, 0.0);
                p.nominal_width = dv(&dict, 21, 0, 0.0);
                if dict.contains_key(&19) {
                    let subrs = offset as i64 + dv(&dict, 19, 0, 0.0) as i64;
                    if subrs > 0 {
                        p.subrs = read_index(&self.data, subrs as usize).0;
                    }
                }
            }
        }
        if let Some(m) = top.get(&1207).filter(|m| m.len() >= 6) {
            p.matrix = Some(matrix_of(m));
        }
        p
    }

    fn string_for(&self, sid: usize) -> Vec<u8> {
        if let Some(s) = tables::cff_string(sid) {
            return s.as_bytes().to_vec();
        }
        let standard = 391;
        self.strings.get(sid.wrapping_sub(standard)).cloned().unwrap_or_default()
    }

    fn glyph_for_name(&self, name: &[u8]) -> Option<i32> {
        self.name_to_glyph.get(name).copied()
    }
    fn glyph_for_code(&self, code: u32) -> Option<i32> {
        if let Some(name) = self.encoding.get(&code).filter(|n| !n.is_empty()) {
            return self.glyph_for_name(name);
        }
        self.code_to_glyph.get(&code).copied()
    }
    fn glyph_for_cid(&self, cid: u32) -> Option<i32> {
        if !self.cid {
            return Some(cid as i32);
        }
        self.cid_to_glyph.get(&cid).copied().or(if cid == 0 { Some(0) } else { None })
    }
    fn glyph_for_unicode(&self, c: u32) -> Option<i32> {
        if let Some(name) = char::from_u32(c).and_then(tables::glyph_name_of) {
            if let Some(g) = self.glyph_for_name(name.as_bytes()) {
                return Some(g);
            }
        }
        self.glyph_for_name(format!("uni{:04X}", c).as_bytes())
    }

    fn private_of(&self, glyph: usize) -> &CffPrivate {
        let fd = if self.cid { self.fd_select.get(glyph).copied().unwrap_or(0) as usize } else { 0 };
        &self.privates[fd.min(self.privates.len() - 1)]
    }

    fn execute(&self, glyph: usize) -> Option<(CffState, &CffPrivate)> {
        let code = self.char_strings.get(glyph)?;
        let private = self.private_of(glyph);
        let mut st = CffState {
            path: Path::new(),
            width: private.default_width,
            stack: Vec::new(),
            width_done: false,
            stems: 0,
            open: false,
            pt: Point::default(),
            ended: false,
        };
        self.run(code, private, &mut st, 0);
        if st.open {
            st.path.close();
        }
        Some((st, private))
    }

    fn glyph_path(&self, glyph: i32) -> Path {
        if glyph < 0 {
            return Path::new();
        }
        let Some((st, private)) = self.execute(glyph as usize) else { return Path::new() };
        let m = match private.matrix {
            Some(pm) => pm.then(&self.matrix).then(&Matrix::scale(1000.0, 1000.0)),
            None => self.matrix,
        };
        st.path.transformed(&m)
    }

    fn advance(&self, glyph: i32) -> Option<f64> {
        if glyph < 0 {
            return None;
        }
        let (st, _) = self.execute(glyph as usize)?;
        Some(self.matrix.apply_vector(st.width, 0.0).x)
    }

    fn run(&self, code: &[u8], private: &CffPrivate, st: &mut CffState, depth: usize) -> bool {
        if depth > 10 {
            return false;
        }
        fn take_width(st: &mut CffState, private: &CffPrivate, even_args: bool) {
            // The first stack-clearing operator may carry the width as an extra first operand.
            if !st.width_done {
                st.width_done = true;
                let has_width = if even_args { st.stack.len() % 2 == 1 } else { st.stack.len() >= 2 };
                if has_width && !st.stack.is_empty() {
                    st.width = private.nominal_width + st.stack.remove(0);
                } else {
                    st.width = private.default_width;
                }
            }
        }
        fn move_to(st: &mut CffState, dx: f64, dy: f64) {
            if st.open {
                st.path.close();
            }
            st.pt = Point::new(st.pt.x + dx, st.pt.y + dy);
            st.path.move_to(st.pt.x, st.pt.y);
            st.open = true;
        }
        fn line_to(st: &mut CffState, dx: f64, dy: f64) {
            st.pt = Point::new(st.pt.x + dx, st.pt.y + dy);
            st.path.line_to(st.pt.x, st.pt.y);
        }
        fn curve_to(st: &mut CffState, dxa: f64, dya: f64, dxb: f64, dyb: f64, dxc: f64, dyc: f64) {
            let a = Point::new(st.pt.x + dxa, st.pt.y + dya);
            let b = Point::new(a.x + dxb, a.y + dyb);
            st.pt = Point::new(b.x + dxc, b.y + dyc);
            st.path.cubic_to(a.x, a.y, b.x, b.y, st.pt.x, st.pt.y);
        }
        let mut p = 0;
        while p < code.len() {
            let b0 = code[p] as i32;
            p += 1;
            if b0 >= 32 || b0 == 28 {
                let v = if b0 == 28 {
                    p += 2;
                    s16_at(code, p - 2) as f64
                } else if b0 <= 246 {
                    (b0 - 139) as f64
                } else if b0 <= 250 {
                    p += 1;
                    ((b0 - 247) * 256 + u8_at(code, p - 1) as i32 + 108) as f64
                } else if b0 <= 254 {
                    p += 1;
                    (-(b0 - 251) * 256 - u8_at(code, p - 1) as i32 - 108) as f64
                } else {
                    p += 4;
                    u32_at(code, p - 4) as i32 as f64 / 65536.0
                };
                if st.stack.len() < 513 {
                    st.stack.push(v);
                }
                continue;
            }
            match b0 {
                1 | 3 | 18 | 23 => {
                    take_width(st, private, true);
                    st.stems += st.stack.len() / 2;
                    st.stack.clear();
                }
                19 | 20 => {
                    take_width(st, private, true);
                    st.stems += st.stack.len() / 2;
                    st.stack.clear();
                    p += st.stems.div_ceil(8);
                }
                21 => {
                    take_width(st, private, true);
                    let n = st.stack.len();
                    if n >= 2 {
                        let (x, y) = (st.stack[n - 2], st.stack[n - 1]);
                        move_to(st, x, y);
                    }
                    st.stack.clear();
                }
                22 | 4 => {
                    take_width(st, private, false);
                    if let Some(&v) = st.stack.last() {
                        if b0 == 22 {
                            move_to(st, v, 0.0);
                        } else {
                            move_to(st, 0.0, v);
                        }
                    }
                    st.stack.clear();
                }
                5 => {
                    let s = std::mem::take(&mut st.stack);
                    for c in s.chunks_exact(2) {
                        line_to(st, c[0], c[1]);
                    }
                }
                6 | 7 => {
                    let s = std::mem::take(&mut st.stack);
                    let mut horizontal = b0 == 6;
                    for v in s {
                        if horizontal {
                            line_to(st, v, 0.0);
                        } else {
                            line_to(st, 0.0, v);
                        }
                        horizontal = !horizontal;
                    }
                }
                8 => {
                    let s = std::mem::take(&mut st.stack);
                    for c in s.chunks_exact(6) {
                        curve_to(st, c[0], c[1], c[2], c[3], c[4], c[5]);
                    }
                }
                24 => {
                    let s = std::mem::take(&mut st.stack);
                    let mut i = 0;
                    while s.len() >= 8 && i + 8 <= s.len() {
                        curve_to(st, s[i], s[i + 1], s[i + 2], s[i + 3], s[i + 4], s[i + 5]);
                        i += 6;
                    }
                    if i + 1 < s.len() {
                        line_to(st, s[i], s[i + 1]);
                    }
                }
                25 => {
                    let s = std::mem::take(&mut st.stack);
                    let mut i = 0;
                    while s.len() >= 8 && i + 8 <= s.len() {
                        line_to(st, s[i], s[i + 1]);
                        i += 2;
                    }
                    if i + 5 < s.len() {
                        curve_to(st, s[i], s[i + 1], s[i + 2], s[i + 3], s[i + 4], s[i + 5]);
                    }
                }
                26 | 27 => {
                    let s = std::mem::take(&mut st.stack);
                    let mut i = 0;
                    let mut d1 = 0.0;
                    if s.len() % 4 == 1 {
                        d1 = s[0];
                        i = 1;
                    }
                    while i + 3 < s.len() {
                        if b0 == 26 {
                            curve_to(st, d1, s[i], s[i + 1], s[i + 2], 0.0, s[i + 3]);
                        } else {
                            curve_to(st, s[i], d1, s[i + 1], s[i + 2], s[i + 3], 0.0);
                        }
                        d1 = 0.0;
                        i += 4;
                    }
                }
                30 | 31 => {
                    let s = std::mem::take(&mut st.stack);
                    let mut horizontal = b0 == 31;
                    let mut i = 0;
                    while i + 3 < s.len() {
                        let last = s.len() - i == 5;
                        let extra = if last { s[i + 4] } else { 0.0 };
                        if horizontal {
                            curve_to(st, s[i], 0.0, s[i + 1], s[i + 2], extra, s[i + 3]);
                        } else {
                            curve_to(st, 0.0, s[i], s[i + 1], s[i + 2], s[i + 3], extra);
                        }
                        i += if last { 5 } else { 4 };
                        horizontal = !horizontal;
                    }
                }
                10 | 29 => {
                    let Some(v) = st.stack.pop() else { return false };
                    let subrs = if b0 == 10 { &private.subrs } else { &self.global_subrs };
                    let index = v as i64 + subr_bias(subrs.len());
                    if index < 0 || index as usize >= subrs.len() {
                        return false;
                    }
                    if !self.run(&subrs[index as usize], private, st, depth + 1) {
                        return false;
                    }
                    if st.ended {
                        return true;
                    }
                }
                11 => return true,
                14 => {
                    take_width(st, private, true);
                    let n = st.stack.len();
                    if n >= 4 {
                        // seac: adx ady bchar achar.
                        let (adx, ady) = (st.stack[n - 4], st.stack[n - 3]);
                        let base = standard_name(st.stack[n - 2] as i64).and_then(|nm| self.glyph_for_name(nm.as_bytes()));
                        let accent = standard_name(st.stack[n - 1] as i64).and_then(|nm| self.glyph_for_name(nm.as_bytes()));
                        let inv = self.matrix.invert().unwrap_or(Matrix::IDENTITY);
                        if let Some(b) = base {
                            st.path.append(&self.glyph_path(b).transformed(&inv));
                        }
                        if let Some(a) = accent {
                            st.path.append(&self.glyph_path(a).transformed(&inv.then(&Matrix::translate(adx, ady))));
                        }
                    }
                    if st.open {
                        st.path.close();
                        st.open = false;
                    }
                    st.stack.clear();
                    st.ended = true;
                    return true;
                }
                12 => {
                    let b1 = u8_at(code, p);
                    p += 1;
                    let s = &mut st.stack;
                    let binary = |s: &mut Vec<f64>, f: &dyn Fn(f64, f64) -> f64| {
                        if s.len() >= 2 {
                            let b = s.pop().unwrap_or(0.0);
                            let a = s.last_mut().unwrap();
                            *a = f(*a, b);
                        }
                    };
                    match b1 {
                        35 => {
                            let s = std::mem::take(&mut st.stack);
                            if s.len() >= 12 {
                                curve_to(st, s[0], s[1], s[2], s[3], s[4], s[5]);
                                curve_to(st, s[6], s[7], s[8], s[9], s[10], s[11]);
                            }
                        }
                        34 => {
                            let s = std::mem::take(&mut st.stack);
                            if s.len() >= 7 {
                                let y = st.pt.y;
                                curve_to(st, s[0], 0.0, s[1], s[2], s[3], 0.0);
                                let dy = y - st.pt.y;
                                curve_to(st, s[4], 0.0, s[5], dy, s[6], 0.0);
                            }
                        }
                        36 => {
                            let s = std::mem::take(&mut st.stack);
                            if s.len() >= 9 {
                                let y = st.pt.y;
                                curve_to(st, s[0], s[1], s[2], s[3], s[4], 0.0);
                                let dy = y - st.pt.y - s[7];
                                curve_to(st, s[5], 0.0, s[6], s[7], s[8], dy);
                            }
                        }
                        37 => {
                            let s = std::mem::take(&mut st.stack);
                            if s.len() >= 11 {
                                let start = st.pt;
                                let (mut dx, mut dy) = (0.0, 0.0);
                                for i in (0..10).step_by(2) {
                                    dx += s[i];
                                    dy += s[i + 1];
                                }
                                curve_to(st, s[0], s[1], s[2], s[3], s[4], s[5]);
                                let a = Point::new(st.pt.x + s[6], st.pt.y + s[7]);
                                let b = Point::new(a.x + s[8], a.y + s[9]);
                                let end = if f64::abs(dx) > f64::abs(dy) { Point::new(b.x + s[10], start.y) } else { Point::new(start.x, b.y + s[10]) };
                                st.path.cubic_to(a.x, a.y, b.x, b.y, end.x, end.y);
                                st.pt = end;
                            }
                        }
                        3 => binary(s, &|a, b| if a != 0.0 && b != 0.0 { 1.0 } else { 0.0 }),
                        4 => binary(s, &|a, b| if a != 0.0 || b != 0.0 { 1.0 } else { 0.0 }),
                        5 => {
                            if let Some(v) = s.last_mut() {
                                *v = if *v == 0.0 { 1.0 } else { 0.0 };
                            }
                        }
                        9 => {
                            if let Some(v) = s.last_mut() {
                                *v = v.abs();
                            }
                        }
                        10 => binary(s, &|a, b| a + b),
                        11 => binary(s, &|a, b| a - b),
                        12 => binary(s, &|a, b| if b != 0.0 { a / b } else { 0.0 }),
                        14 => {
                            if let Some(v) = s.last_mut() {
                                *v = -*v;
                            }
                        }
                        15 => binary(s, &|a, b| if a == b { 1.0 } else { 0.0 }),
                        18 => {
                            s.pop();
                        }
                        24 => binary(s, &|a, b| a * b),
                        26 => {
                            if let Some(v) = s.last_mut() {
                                *v = v.max(0.0).sqrt();
                            }
                        }
                        27 => {
                            if let Some(&v) = s.last() {
                                s.push(v);
                            }
                        }
                        28 => {
                            let n = s.len();
                            if n >= 2 {
                                s.swap(n - 1, n - 2);
                            }
                        }
                        23 => s.push(0.5),
                        _ => s.clear(),
                    }
                }
                _ => st.stack.clear(),
            }
        }
        true
    }
}

// ---------------------------------------------------------------------------------------------
// TrueType

pub struct TrueTypeFont {
    data: Vec<u8>,
    units_per_em: f64,
    num_glyphs: usize,
    long_loca: bool,
    loca: Option<(usize, usize)>,
    glyf: Option<(usize, usize)>,
    num_hmetrics: usize,
    hmtx: Option<usize>,
    unicode: HashMap<u32, i32>,
    symbol: HashMap<u32, i32>,
    mac: HashMap<u32, i32>,
    post_names: HashMap<Vec<u8>, i32>,
    cff: Option<Box<CffFont>>,
}

impl TrueTypeFont {
    fn parse(input: &[u8], index: u32) -> Option<TrueTypeFont> {
        let base = if input.starts_with(b"ttcf") { u32_at(input, 12 + 4 * index as usize) as usize } else { 0 };
        let version = u32_at(input, base);
        if !matches!(version, 0x0001_0000 | 0x7472_7565 | 0x4F54_544F | 0x0002_0000) {
            return None;
        }
        let mut tables: HashMap<[u8; 4], (usize, usize)> = HashMap::new();
        let count = u16_at(input, base + 4) as usize;
        for i in 0..count {
            let p = base + 12 + i * 16;
            if p + 16 > input.len() {
                break;
            }
            let tag = [input[p], input[p + 1], input[p + 2], input[p + 3]];
            let offset = u32_at(input, p + 8) as usize;
            let length = u32_at(input, p + 12) as usize;
            if offset < input.len() {
                tables.insert(tag, (offset, length.min(input.len() - offset)));
            }
        }
        let table = |tag: &[u8; 4]| tables.get(tag).copied();
        let mut f = TrueTypeFont {
            data: input.to_vec(),
            units_per_em: 1000.0,
            num_glyphs: 0,
            long_loca: false,
            loca: table(b"loca"),
            glyf: table(b"glyf"),
            num_hmetrics: 0,
            hmtx: table(b"hmtx").map(|t| t.0),
            unicode: HashMap::new(),
            symbol: HashMap::new(),
            mac: HashMap::new(),
            post_names: HashMap::new(),
            cff: None,
        };
        if let Some((head, _)) = table(b"head") {
            let upm = u16_at(input, head + 18);
            if (16..=16384).contains(&upm) {
                f.units_per_em = upm as f64;
            }
            f.long_loca = s16_at(input, head + 50) != 0;
        }
        if let Some((maxp, _)) = table(b"maxp") {
            f.num_glyphs = u16_at(input, maxp + 4) as usize;
        }
        if let Some((hhea, _)) = table(b"hhea") {
            f.num_hmetrics = u16_at(input, hhea + 34) as usize;
        }
        if let Some((_, size)) = f.loca {
            if f.num_glyphs == 0 {
                f.num_glyphs = (size / if f.long_loca { 4 } else { 2 }).saturating_sub(1);
            }
        }
        if let Some((off, len)) = table(b"CFF ") {
            f.cff = CffFont::parse(slice(input, off, len)).map(Box::new);
        }
        if let Some((cmap, _)) = table(b"cmap") {
            let count = u16_at(input, cmap + 2) as usize;
            for i in 0..count {
                let p = cmap + 4 + i * 8;
                let platform = u16_at(input, p);
                let encoding = u16_at(input, p + 2);
                let offset = cmap + u32_at(input, p + 4) as usize;
                if platform == 3 && (encoding == 1 || encoding == 10) {
                    if f.unicode.is_empty() || encoding == 10 {
                        f.unicode = read_cmap(input, offset);
                    }
                } else if platform == 0 && f.unicode.is_empty() {
                    f.unicode = read_cmap(input, offset);
                } else if platform == 3 && encoding == 0 {
                    f.symbol = read_cmap(input, offset);
                } else if platform == 1 && encoding == 0 {
                    f.mac = read_cmap(input, offset);
                }
            }
        }
        if let Some((post, post_len)) = table(b"post") {
            if u32_at(input, post) == 0x0002_0000 {
                let count = u16_at(input, post + 32) as usize;
                let indexes: Vec<usize> = (0..count).map(|i| u16_at(input, post + 34 + i * 2) as usize).collect();
                let max_index = indexes.iter().copied().max().unwrap_or(0);
                let mut names: Vec<Vec<u8>> = Vec::new();
                let mut p = post + 34 + count * 2;
                let end = (post + post_len).min(input.len());
                while p < end && names.len() + 258 <= max_index {
                    let length = input[p] as usize;
                    names.push(slice(input, p + 1, length).to_vec());
                    p += 1 + length;
                }
                for (g, &index) in indexes.iter().enumerate() {
                    let name: Vec<u8> = if index >= 258 {
                        names.get(index - 258).cloned().unwrap_or_default()
                    } else {
                        MAC_GLYPH_NAMES[index].as_bytes().to_vec()
                    };
                    if !name.is_empty() {
                        f.post_names.entry(name).or_insert(g as i32);
                    }
                }
            }
        }
        if f.cff.is_some() || (f.glyf.is_some() && f.loca.is_some()) {
            Some(f)
        } else {
            None
        }
    }

    fn glyph_count(&self) -> usize {
        match &self.cff {
            Some(c) => c.char_strings.len(),
            None => self.num_glyphs,
        }
    }

    fn glyph_for_code(&self, code: u32) -> Option<i32> {
        // Symbol cmap (3,0): codes are often in the range 0xF000 to 0xF0FF.
        if !self.symbol.is_empty() {
            for base in [0, 0xF000, 0xF100, 0xF200] {
                if let Some(&g) = self.symbol.get(&(base + code)) {
                    if g > 0 {
                        return Some(g);
                    }
                }
            }
        }
        if let Some(&g) = self.mac.get(&code) {
            if g > 0 {
                return Some(g);
            }
        }
        self.unicode.get(&code).copied()
    }

    fn glyph_path(&self, glyph: i32) -> Path {
        if let Some(c) = &self.cff {
            return c.glyph_path(glyph);
        }
        let mut path = Path::new();
        self.append_glyph(glyph, &Matrix::IDENTITY, &mut path, 0);
        let s = 1.0 / self.units_per_em;
        path.transformed(&Matrix::scale(s, s))
    }

    fn advance(&self, glyph: i32) -> Option<f64> {
        if let (Some(c), None) = (&self.cff, self.hmtx) {
            return c.advance(glyph);
        }
        let hmtx = self.hmtx?;
        if self.num_hmetrics == 0 || glyph < 0 {
            return None;
        }
        let index = (glyph as usize).min(self.num_hmetrics - 1);
        Some(u16_at(&self.data, hmtx + index * 4) as f64 / self.units_per_em)
    }

    fn append_glyph(&self, glyph: i32, transform: &Matrix, path: &mut Path, depth: usize) {
        let (Some((loca, _)), Some((glyf, glyf_size))) = (self.loca, self.glyf) else { return };
        if glyph < 0 || glyph as usize >= self.num_glyphs || depth > 8 {
            return;
        }
        let d = &self.data;
        let g = glyph as usize;
        let (start, end) = if self.long_loca {
            (u32_at(d, loca + g * 4) as usize, u32_at(d, loca + (g + 1) * 4) as usize)
        } else {
            (u16_at(d, loca + g * 2) as usize * 2, u16_at(d, loca + (g + 1) * 2) as usize * 2)
        };
        if end <= start || start >= glyf_size {
            return;
        }
        let g = glyf + start;
        let contours = s16_at(d, g);
        if contours >= 0 {
            let contours = contours as usize;
            let end_points: Vec<usize> = (0..contours).map(|c| u16_at(d, g + 10 + c * 2) as usize).collect();
            let points = end_points.iter().map(|e| e + 1).max().unwrap_or(0);
            let instruction_length = u16_at(d, g + 10 + contours * 2) as usize;
            let mut p = g + 12 + contours * 2 + instruction_length;
            let mut flags: Vec<u8> = Vec::with_capacity(points);
            while flags.len() < points && p < d.len() {
                let flag = d[p];
                p += 1;
                flags.push(flag);
                if flag & 8 != 0 {
                    let mut repeat = u8_at(d, p);
                    p += 1;
                    while repeat > 0 && flags.len() < points {
                        flags.push(flag);
                        repeat -= 1;
                    }
                }
            }
            flags.resize(points, 0);
            let mut xs = vec![0.0; points];
            let mut ys = vec![0.0; points];
            let mut value = 0i32;
            for i in 0..points {
                let f = flags[i];
                if f & 2 != 0 {
                    let dx = u8_at(d, p) as i32;
                    p += 1;
                    value += if f & 16 != 0 { dx } else { -dx };
                } else if f & 16 == 0 {
                    value += s16_at(d, p);
                    p += 2;
                }
                xs[i] = value as f64;
            }
            value = 0;
            for i in 0..points {
                let f = flags[i];
                if f & 4 != 0 {
                    let dy = u8_at(d, p) as i32;
                    p += 1;
                    value += if f & 32 != 0 { dy } else { -dy };
                } else if f & 32 == 0 {
                    value += s16_at(d, p);
                    p += 2;
                }
                ys[i] = value as f64;
            }
            let mut first = 0;
            for &last in &end_points {
                if last < first || last >= points {
                    break;
                }
                let n = last - first + 1;
                let pt = |i: usize| transform.apply(xs[first + i % n], ys[first + i % n]);
                let on = |i: usize| flags[first + i % n] & 1 != 0;
                let mid = |a: Point, b: Point| Point::new((a.x + b.x) / 2.0, (a.y + b.y) / 2.0);
                match (0..n).find(|&i| on(i)) {
                    None => {
                        let s = mid(pt(0), pt(1));
                        path.move_to(s.x, s.y);
                        for k in 0..n {
                            let c = pt(k);
                            let next = mid(pt(k), pt(k + 1));
                            path.quad_to(c.x, c.y, next.x, next.y);
                        }
                    }
                    Some(si) => {
                        let s = pt(si);
                        path.move_to(s.x, s.y);
                        let mut control: Option<Point> = None;
                        for k in 1..=n {
                            let i = si + k;
                            let q = pt(i);
                            if on(i) {
                                match control.take() {
                                    Some(c) => path.quad_to(c.x, c.y, q.x, q.y),
                                    None => path.line_to(q.x, q.y),
                                }
                            } else {
                                if let Some(c) = control {
                                    let m = mid(c, q);
                                    path.quad_to(c.x, c.y, m.x, m.y);
                                }
                                control = Some(q);
                            }
                        }
                        if let Some(c) = control {
                            path.quad_to(c.x, c.y, s.x, s.y);
                        }
                    }
                }
                path.close();
                first = last + 1;
            }
            return;
        }
        // Composite glyph.
        let mut p = g + 10;
        for _ in 0..64 {
            let flags = u16_at(d, p);
            let component = u16_at(d, p + 2) as i32;
            p += 4;
            let (mut dx, mut dy);
            if flags & 1 != 0 {
                dx = s16_at(d, p) as f64;
                dy = s16_at(d, p + 2) as f64;
                p += 4;
            } else {
                dx = u8_at(d, p) as u8 as i8 as f64;
                dy = u8_at(d, p + 1) as u8 as i8 as f64;
                p += 2;
            }
            if flags & 2 == 0 {
                dx = 0.0; // point matching is not supported
                dy = 0.0;
            }
            let (mut a, mut b, mut c, mut dd) = (1.0, 0.0, 0.0, 1.0);
            let f2 = |p: usize| s16_at(d, p) as f64 / 16384.0;
            if flags & 8 != 0 {
                a = f2(p);
                dd = a;
                p += 2;
            } else if flags & 0x40 != 0 {
                a = f2(p);
                dd = f2(p + 2);
                p += 4;
            } else if flags & 0x80 != 0 {
                a = f2(p);
                b = f2(p + 2);
                c = f2(p + 4);
                dd = f2(p + 6);
                p += 8;
            }
            let local = Matrix::new(a, b, c, dd, dx, dy);
            self.append_glyph(component, &local.then(transform), path, depth + 1);
            if flags & 0x20 == 0 {
                break;
            }
        }
    }
}

fn read_cmap(d: &[u8], offset: usize) -> HashMap<u32, i32> {
    let mut map = HashMap::new();
    match u16_at(d, offset) {
        0 => {
            for c in 0..256 {
                map.insert(c, u8_at(d, offset + 6 + c as usize) as i32);
            }
        }
        4 => {
            let segments = u16_at(d, offset + 6) as usize / 2;
            let ends = offset + 14;
            let starts = ends + segments * 2 + 2;
            let deltas = starts + segments * 2;
            let range_offsets = deltas + segments * 2;
            for s in 0..segments {
                let end = u16_at(d, ends + s * 2);
                let start = u16_at(d, starts + s * 2);
                let delta = s16_at(d, deltas + s * 2);
                let range_offset = u16_at(d, range_offsets + s * 2) as usize;
                if start > end {
                    continue;
                }
                for c in start..=end {
                    if c == 0xFFFF {
                        break;
                    }
                    let glyph = if range_offset == 0 {
                        (c as i32 + delta) & 0xFFFF
                    } else {
                        let p = range_offsets + s * 2 + range_offset + (c - start) as usize * 2;
                        let g = u16_at(d, p) as i32;
                        if g != 0 {
                            (g + delta) & 0xFFFF
                        } else {
                            0
                        }
                    };
                    if glyph != 0 {
                        map.insert(c, glyph);
                    }
                }
            }
        }
        6 => {
            let first = u16_at(d, offset + 6);
            let count = u16_at(d, offset + 8);
            for i in 0..count {
                map.insert(first + i, u16_at(d, offset + 10 + i as usize * 2) as i32);
            }
        }
        12 => {
            let groups = u32_at(d, offset + 12).min(100_000) as usize;
            for g in 0..groups {
                let p = offset + 16 + g * 12;
                let start = u32_at(d, p);
                let end = u32_at(d, p + 4);
                let glyph = u32_at(d, p + 8);
                let mut c = start;
                while c <= end && c - start < 100_000 {
                    map.insert(c, (glyph + (c - start)) as i32);
                    c += 1;
                }
            }
        }
        _ => {}
    }
    map
}

// ---------------------------------------------------------------------------------------------
// Type 1

pub struct Type1Font {
    names: Vec<Vec<u8>>,
    char_strings: Vec<Vec<u8>>,
    subrs: Vec<Vec<u8>>,
    name_to_glyph: HashMap<Vec<u8>, i32>,
    encoding: HashMap<u32, Vec<u8>>,
    matrix: Matrix,
}

pub fn eexec_decrypt(data: &[u8], mut r: u16, skip: usize) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len());
    for &c in data {
        out.push(c ^ (r >> 8) as u8);
        r = ((c as u32 + r as u32).wrapping_mul(52845).wrapping_add(22719)) as u16;
    }
    out.split_off(skip.min(out.len()))
}

struct T1State {
    path: Path,
    stack: Vec<f64>,
    ps: Vec<f64>,
    pt: Point,
    sb: Point,
    flex: bool,
    flex_points: Vec<Point>,
    open: bool,
    width: f64,
}

fn read_charstring_number(code: &[u8], p: &mut usize, v: i32) -> f64 {
    if v <= 246 {
        (v - 139) as f64
    } else if v <= 250 {
        *p += 1;
        ((v - 247) * 256 + u8_at(code, *p - 1) as i32 + 108) as f64
    } else if v <= 254 {
        *p += 1;
        (-(v - 251) * 256 - u8_at(code, *p - 1) as i32 - 108) as f64
    } else {
        *p += 4;
        u32_at(code, *p - 4) as i32 as f64
    }
}

impl Type1Font {
    fn parse(input: &[u8]) -> Option<Type1Font> {
        let mut data = input.to_vec();
        // PFB: segments starting with 0x80.
        if data.len() > 6 && data[0] == 0x80 {
            let mut joined = Vec::new();
            let mut p = 0;
            while p + 6 <= data.len() && data[p] == 0x80 {
                if data[p + 1] == 3 {
                    break;
                }
                let length = u32::from_le_bytes([data[p + 2], data[p + 3], data[p + 4], data[p + 5]]) as usize;
                joined.extend_from_slice(slice(&data, p + 6, length));
                p += 6 + length;
            }
            data = joined;
        }
        let eexec = find(&data, b"eexec", 0)?;
        let clear = &data[..eexec];
        let mut start = eexec + 5;
        while start < data.len() && is_white(data[start]) {
            start += 1;
        }
        let mut encrypted: Vec<u8> = data[start..].to_vec();
        let hex = encrypted.len() >= 4 && encrypted[..4].iter().all(|c| c.is_ascii_hexdigit());
        if hex {
            let digits: Vec<u8> = encrypted.iter().copied().filter(|c| c.is_ascii_hexdigit()).collect();
            encrypted = digits
                .chunks(2)
                .map(|c| {
                    let h = |x: u8| (x as char).to_digit(16).unwrap_or(0) as u8;
                    (h(c[0]) << 4) | if c.len() > 1 { h(c[1]) } else { 0 }
                })
                .collect();
        }
        let private = eexec_decrypt(&encrypted, 55665, 4);
        let mut font = Type1Font {
            names: Vec::new(),
            char_strings: Vec::new(),
            subrs: Vec::new(),
            name_to_glyph: HashMap::new(),
            encoding: HashMap::new(),
            matrix: Matrix::new(0.001, 0.0, 0.0, 0.001, 0.0, 0.0),
        };
        if let Some(fm) = find(clear, b"/FontMatrix", 0) {
            let mut lexer = Lexer::new(clear, fm + 11);
            let m = lexer.object(false);
            let mut values: Vec<f64> = Vec::new();
            if m.is_array() {
                values = m.array_items().iter().map(|v| v.as_f64(0.0)).collect();
            } else if m.is_op_of("{") {
                let mut again = Lexer::new(clear, fm + 11);
                again.token();
                for _ in 0..6 {
                    values.push(again.token().as_f64(0.0));
                }
            }
            if values.len() >= 6 && values.iter().any(|v| *v != 0.0) {
                font.matrix = matrix_of(&values);
            }
        }
        if let Some(enc) = find(clear, b"/Encoding", 0) {
            let mut lexer = Lexer::new(clear, enc + 9);
            let first = lexer.token();
            if first.is_op_of("StandardEncoding") {
                for code in 0..256 {
                    if let Some(n) = standard_name(code) {
                        font.encoding.insert(code as u32, n.as_bytes().to_vec());
                    }
                }
            } else {
                // "dup code /name put" until "readonly def" or "def".
                while !lexer.at_end() {
                    let t = lexer.token();
                    if t.is_op_of("def") || t.is_op_of("readonly") || t.is_end() {
                        break;
                    }
                    if t.is_op_of("dup") {
                        let code = lexer.token();
                        let name = lexer.token();
                        let put = lexer.token();
                        if code.is_int() && name.is_name() && put.is_op_of("put") {
                            font.encoding.insert(code.as_int(0) as u32, name.bytes().to_vec());
                        }
                    }
                }
            }
        }
        let mut len_iv: i64 = 4;
        if let Some(p) = find(&private, b"/lenIV", 0) {
            let v = Lexer::new(&private, p + 6).token();
            if v.is_int() {
                len_iv = v.as_int(4);
            }
        }
        let read_binary = |pos: &mut usize, length: usize| -> Vec<u8> {
            // After the RD token there is exactly one space, then the binary data.
            let mut p = *pos;
            while p < private.len() && is_white(private[p]) {
                p += 1;
            }
            while p < private.len() && !is_white(private[p]) {
                p += 1;
            }
            p += 1;
            let bytes = slice(&private, p, length).to_vec();
            *pos = p + length;
            bytes
        };
        let decrypt = |b: Vec<u8>| if len_iv < 0 { b } else { eexec_decrypt(&b, 4330, len_iv as usize) };

        if let Some(subrs) = find(&private, b"/Subrs", 0) {
            let mut lexer = Lexer::new(&private, subrs + 6);
            let n = lexer.token().as_int(0).clamp(0, 65536) as usize;
            font.subrs = vec![Vec::new(); n];
            let mut pos = lexer.pos;
            let chars_pos = find(&private, b"/CharStrings", pos);
            for _ in 0..n {
                let Some(dup) = find(&private, b"dup", pos) else { break };
                if chars_pos.is_some_and(|c| dup > c) {
                    break;
                }
                let mut entry = Lexer::new(&private, dup + 3);
                let index = entry.token();
                let length = entry.token();
                if !index.is_int() || !length.is_int() || length.as_int(-1) < 0 {
                    break;
                }
                let mut p = entry.pos;
                let bytes = read_binary(&mut p, length.as_int(0) as usize);
                let i = index.as_int(-1);
                if (0..n as i64).contains(&i) {
                    font.subrs[i as usize] = decrypt(bytes);
                }
                pos = p;
            }
        }
        let chars = find(&private, b"/CharStrings", 0)?;
        let mut pos = find(&private, b"begin", chars)? + 5;
        while pos < private.len() {
            let mut entry = Lexer::new(&private, pos);
            let name = entry.token();
            if !name.is_name() {
                break;
            }
            let length = entry.token();
            if !length.is_int() || length.as_int(-1) < 0 {
                break;
            }
            let mut p = entry.pos;
            let bytes = read_binary(&mut p, length.as_int(0) as usize);
            font.name_to_glyph.insert(name.bytes().to_vec(), font.names.len() as i32);
            font.names.push(name.bytes().to_vec());
            font.char_strings.push(decrypt(bytes));
            let mut after = Lexer::new(&private, p);
            let end = after.token();
            if end.is_op_of("noaccess") {
                after.token();
            }
            pos = after.pos;
        }
        if font.names.is_empty() {
            None
        } else {
            Some(font)
        }
    }

    fn glyph_path(&self, glyph: i32) -> Path {
        let Some(code) = usize::try_from(glyph).ok().and_then(|g| self.char_strings.get(g)) else { return Path::new() };
        let mut st = T1State {
            path: Path::new(),
            stack: Vec::new(),
            ps: Vec::new(),
            pt: Point::default(),
            sb: Point::default(),
            flex: false,
            flex_points: Vec::new(),
            open: false,
            width: 0.0,
        };
        self.run(code, &mut st, 0);
        if st.open {
            st.path.close();
        }
        st.path.transformed(&self.matrix)
    }

    fn advance(&self, glyph: i32) -> Option<f64> {
        let code = self.char_strings.get(usize::try_from(glyph).ok()?)?;
        // hsbw (or sbw) is the first command of every char string.
        let mut s: Vec<f64> = Vec::new();
        let mut p = 0;
        while p < code.len() {
            let v = code[p] as i32;
            p += 1;
            if v >= 32 {
                s.push(read_charstring_number(code, &mut p, v));
                continue;
            }
            if v == 13 && s.len() >= 2 {
                return Some(self.matrix.apply_vector(s[1], 0.0).x);
            }
            if v == 12 && u8_at(code, p) == 7 && s.len() >= 3 {
                return Some(self.matrix.apply_vector(s[2], 0.0).x);
            }
            break;
        }
        None
    }

    fn run(&self, code: &[u8], st: &mut T1State, depth: usize) -> bool {
        if depth > 10 {
            return false;
        }
        fn move_to(st: &mut T1State, p: Point) {
            if st.flex {
                st.flex_points.push(p);
                st.pt = p;
                return;
            }
            if st.open {
                st.path.close();
            }
            st.pt = p;
            st.path.move_to(p.x, p.y);
            st.open = true;
        }
        fn line_to(st: &mut T1State, p: Point) {
            st.pt = p;
            st.path.line_to(p.x, p.y);
        }
        fn curve_to(st: &mut T1State, a: Point, b: Point, c: Point) {
            st.pt = c;
            st.path.cubic_to(a.x, a.y, b.x, b.y, c.x, c.y);
        }
        let rel = |p: Point, dx: f64, dy: f64| Point::new(p.x + dx, p.y + dy);
        let mut p = 0;
        while p < code.len() {
            let v = code[p] as i32;
            p += 1;
            if v >= 32 {
                let value = read_charstring_number(code, &mut p, v);
                if st.stack.len() < 256 {
                    st.stack.push(value);
                }
                continue;
            }
            let s = std::mem::take(&mut st.stack);
            match v {
                13 => {
                    if s.len() >= 2 {
                        st.sb = Point::new(s[0], 0.0);
                        st.pt = st.sb;
                        st.width = s[1];
                    }
                }
                21 if s.len() >= 2 => move_to(st, rel(st.pt, s[0], s[1])),
                22 if !s.is_empty() => move_to(st, rel(st.pt, s[0], 0.0)),
                4 if !s.is_empty() => move_to(st, rel(st.pt, 0.0, s[0])),
                5 if s.len() >= 2 => line_to(st, rel(st.pt, s[0], s[1])),
                6 if !s.is_empty() => line_to(st, rel(st.pt, s[0], 0.0)),
                7 if !s.is_empty() => line_to(st, rel(st.pt, 0.0, s[0])),
                8 if s.len() >= 6 => {
                    let a = rel(st.pt, s[0], s[1]);
                    let b = rel(a, s[2], s[3]);
                    curve_to(st, a, b, rel(b, s[4], s[5]));
                }
                30 if s.len() >= 4 => {
                    let a = rel(st.pt, 0.0, s[0]);
                    let b = rel(a, s[1], s[2]);
                    curve_to(st, a, b, rel(b, s[3], 0.0));
                }
                31 if s.len() >= 4 => {
                    let a = rel(st.pt, s[0], 0.0);
                    let b = rel(a, s[1], s[2]);
                    curve_to(st, a, b, rel(b, 0.0, s[3]));
                }
                9 => {
                    if st.open {
                        st.path.close();
                        st.open = false;
                        st.path.move_to(st.pt.x, st.pt.y);
                    }
                }
                10 => {
                    let mut s = s;
                    let Some(index) = s.pop() else { return false };
                    st.stack = s;
                    let index = index as i64;
                    if index < 0 || index as usize >= self.subrs.len() {
                        return false;
                    }
                    if !self.run(&self.subrs[index as usize], st, depth + 1) {
                        return false;
                    }
                }
                11 => {
                    st.stack = s;
                    return true;
                }
                14 => {
                    if st.open {
                        st.path.close();
                        st.open = false;
                    }
                    return true;
                }
                12 => {
                    let e = u8_at(code, p);
                    p += 1;
                    match e {
                        6 => {
                            // seac: asb adx ady bchar achar
                            if s.len() >= 5 {
                                let (asb, adx, ady) = (s[0], s[1], s[2]);
                                let base = standard_name(s[3] as i64).and_then(|n| self.name_to_glyph.get(n.as_bytes()).copied());
                                let accent = standard_name(s[4] as i64).and_then(|n| self.name_to_glyph.get(n.as_bytes()).copied());
                                let inv = self.matrix.invert().unwrap_or(Matrix::IDENTITY);
                                if let Some(b) = base {
                                    st.path.append(&self.glyph_path(b).transformed(&inv));
                                }
                                if let Some(a) = accent {
                                    let shift = Matrix::translate(adx - asb + st.sb.x, ady);
                                    st.path.append(&self.glyph_path(a).transformed(&inv.then(&shift)));
                                }
                            }
                            return true;
                        }
                        7 => {
                            if s.len() >= 4 {
                                st.sb = Point::new(s[0], s[1]);
                                st.pt = st.sb;
                                st.width = s[2];
                            }
                        }
                        12 => {
                            let mut s = s;
                            if s.len() >= 2 {
                                let b = s.pop().unwrap_or(0.0);
                                let a = s.last_mut().unwrap();
                                *a = if b != 0.0 { *a / b } else { 0.0 };
                            }
                            st.stack = s;
                        }
                        16 => {
                            let mut s = s;
                            if s.len() >= 2 {
                                let other = s.pop().unwrap_or(0.0) as i64;
                                let n = s.pop().unwrap_or(0.0).max(0.0) as usize;
                                let mut args: Vec<f64> = Vec::new();
                                for _ in 0..n {
                                    match s.pop() {
                                        Some(v) => args.insert(0, v),
                                        None => break,
                                    }
                                }
                                st.stack = s;
                                match other {
                                    1 => {
                                        st.flex = true;
                                        st.flex_points.clear();
                                    }
                                    0 => {
                                        st.flex = false;
                                        if st.flex_points.len() >= 7 {
                                            let f = st.flex_points.clone();
                                            curve_to(st, f[1], f[2], f[3]);
                                            curve_to(st, f[4], f[5], f[6]);
                                        }
                                        st.ps.clear();
                                        if args.len() >= 3 {
                                            st.ps.push(args[2]);
                                            st.ps.push(args[1]);
                                        } else {
                                            st.ps.push(st.pt.y);
                                            st.ps.push(st.pt.x);
                                        }
                                    }
                                    3 => {
                                        st.ps.clear();
                                        st.ps.push(3.0);
                                    }
                                    2 => {
                                        st.ps.clear();
                                        st.ps.extend(args.iter().rev());
                                    }
                                    _ => {
                                        st.ps.clear();
                                        st.ps.extend(args.iter().rev());
                                    }
                                }
                            }
                        }
                        17 => {
                            let mut s = s;
                            s.push(st.ps.pop().unwrap_or(0.0));
                            st.stack = s;
                        }
                        33
                            if s.len() >= 2 => {
                                st.pt = Point::new(s[0], s[1]);
                            }
                        _ => {}
                    }
                }
                _ => {}
            }
        }
        true
    }
}

/// The value of a PostScript token as text, for diagnostics.
#[allow(dead_code)]
fn token_text(o: &Obj) -> String {
    String::from_utf8_lossy(o.bytes()).into_owned()
}

#[allow(dead_code)]
fn path_has_curves(p: &Path) -> bool {
    p.segs.iter().any(|s| matches!(s, Seg::Cubic(..) | Seg::Quad(..)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_system_fonts() {
        // Any TrueType or OpenType font of the system that parses must give glyph outlines.
        let dirs = ["/usr/share/fonts", "C:\\Windows\\Fonts", "/System/Library/Fonts"];
        let mut checked = 0;
        for dir in dirs {
            let Ok(walk) = std::fs::read_dir(dir) else { continue };
            let mut stack: Vec<std::path::PathBuf> = walk.flatten().map(|e| e.path()).collect();
            while let Some(p) = stack.pop() {
                if p.is_dir() {
                    if let Ok(w) = std::fs::read_dir(&p) {
                        stack.extend(w.flatten().map(|e| e.path()));
                    }
                    continue;
                }
                let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
                if !matches!(ext.as_str(), "ttf" | "otf") || checked >= 5 {
                    continue;
                }
                let Ok(data) = std::fs::read(&p) else { continue };
                let Some(font) = FontProgram::load(&data, Kind::TrueType) else { continue };
                let g = font.glyph_for_unicode('A' as u32).expect("glyph for A");
                assert!(path_has_curves(&font.glyph_path(g)) || !font.glyph_path(g).is_empty());
                assert!(font.advance(g).unwrap_or(0.0) > 0.2);
                checked += 1;
            }
        }
    }
}
