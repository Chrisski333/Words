// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// The objects of a PDF file as the PDF reader sees them (ISO 32000, 7.3), and the lexer and
// parser that read them from the file and from content streams.
//
// An Obj is a small value: null, boolean, integer, real, string, name, array, dictionary,
// stream or a reference to an indirect object. Arrays, dictionaries and streams are shared
// (cloning an Obj does not copy them; changing one through the *_mut functions copies it first
// if it is shared).

use std::collections::BTreeMap;
use std::sync::Arc;

use super::tables;

pub type Dict = BTreeMap<Vec<u8>, Obj>; // keys are names without the slash
pub type Array = Vec<Obj>;

const MAX_DEPTH: usize = 64;

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug, Default)]
pub struct Ref {
    pub num: i32,
    pub gen: i32,
}

impl Ref {
    pub fn new(num: i32, gen: i32) -> Ref {
        Ref { num, gen }
    }
}

/// A stream: its dictionary and the data as stored in the file (still encoded, but already
/// decrypted).
#[derive(Clone, Debug, Default)]
pub struct Stream {
    pub dict: Dict,
    pub data: Vec<u8>,
}

#[derive(Clone, Debug, Default)]
pub enum Obj {
    #[default]
    Null,
    Bool(bool),
    Int(i64),
    Real(f64),
    Str(Arc<[u8]>, bool), // bytes, written as hex
    Name(Arc<[u8]>),
    Array(Arc<Array>),
    Dict(Arc<Dict>),
    Stream(Arc<Stream>),
    Ref(Ref),
    Op(Arc<[u8]>), // keywords and operators of content streams
    End,           // end of input
}

pub static NULL: Obj = Obj::Null;
static EMPTY_DICT: Dict = BTreeMap::new();

impl Obj {
    pub fn int(v: i64) -> Obj {
        Obj::Int(v)
    }
    pub fn real(v: f64) -> Obj {
        Obj::Real(v)
    }
    /// A number: an integer if it is one.
    pub fn num(v: f64) -> Obj {
        if (v - v.round()).abs() < 1e-9 && v.abs() < 1e15 {
            Obj::Int(v.round() as i64)
        } else {
            Obj::Real(v)
        }
    }
    pub fn str(b: impl AsRef<[u8]>) -> Obj {
        Obj::Str(Arc::from(b.as_ref()), false)
    }
    pub fn hex(b: impl AsRef<[u8]>) -> Obj {
        Obj::Str(Arc::from(b.as_ref()), true)
    }
    pub fn name(n: impl AsRef<[u8]>) -> Obj {
        Obj::Name(Arc::from(n.as_ref()))
    }
    pub fn op(n: impl AsRef<[u8]>) -> Obj {
        Obj::Op(Arc::from(n.as_ref()))
    }
    pub fn array(a: Array) -> Obj {
        Obj::Array(Arc::new(a))
    }
    pub fn dict(d: Dict) -> Obj {
        Obj::Dict(Arc::new(d))
    }
    pub fn stream(dict: Dict, data: Vec<u8>) -> Obj {
        Obj::Stream(Arc::new(Stream { dict, data }))
    }
    pub fn reference(r: Ref) -> Obj {
        Obj::Ref(r)
    }
    /// A text string: PDFDocEncoding if possible, else UTF-16BE with a byte order mark.
    pub fn text(s: &str) -> Obj {
        Obj::str(encode_text(s))
    }

    pub fn is_null(&self) -> bool {
        matches!(self, Obj::Null)
    }
    pub fn is_bool(&self) -> bool {
        matches!(self, Obj::Bool(_))
    }
    pub fn is_int(&self) -> bool {
        matches!(self, Obj::Int(_))
    }
    pub fn is_number(&self) -> bool {
        matches!(self, Obj::Int(_) | Obj::Real(_))
    }
    pub fn is_string(&self) -> bool {
        matches!(self, Obj::Str(..))
    }
    pub fn is_name(&self) -> bool {
        matches!(self, Obj::Name(_))
    }
    pub fn is_name_of(&self, n: &str) -> bool {
        matches!(self, Obj::Name(b) if &**b == n.as_bytes())
    }
    pub fn is_array(&self) -> bool {
        matches!(self, Obj::Array(_))
    }
    pub fn is_dict(&self) -> bool {
        matches!(self, Obj::Dict(_) | Obj::Stream(_))
    }
    pub fn is_stream(&self) -> bool {
        matches!(self, Obj::Stream(_))
    }
    pub fn is_ref(&self) -> bool {
        matches!(self, Obj::Ref(_))
    }
    pub fn is_op(&self) -> bool {
        matches!(self, Obj::Op(_))
    }
    pub fn is_op_of(&self, n: &str) -> bool {
        matches!(self, Obj::Op(b) if &**b == n.as_bytes())
    }
    pub fn is_end(&self) -> bool {
        matches!(self, Obj::End)
    }
    pub fn is_hex(&self) -> bool {
        matches!(self, Obj::Str(_, true))
    }

    pub fn as_bool(&self, fallback: bool) -> bool {
        match self {
            Obj::Bool(b) => *b,
            _ => fallback,
        }
    }
    pub fn as_int(&self, fallback: i64) -> i64 {
        match self {
            Obj::Int(v) => *v,
            Obj::Real(r) if r.is_finite() && r.abs() < 9e18 => r.round() as i64,
            _ => fallback,
        }
    }
    pub fn as_f64(&self, fallback: f64) -> f64 {
        match self {
            Obj::Real(r) if r.is_finite() => *r,
            Obj::Int(v) => *v as f64,
            _ => fallback,
        }
    }
    /// The bytes of a string, name or operator (empty for other objects).
    pub fn bytes(&self) -> &[u8] {
        match self {
            Obj::Str(b, _) | Obj::Name(b) | Obj::Op(b) => b,
            _ => &[],
        }
    }
    /// A name as text ("" for other objects).
    pub fn name_str(&self) -> &str {
        match self {
            Obj::Name(b) => std::str::from_utf8(b).unwrap_or(""),
            _ => "",
        }
    }
    pub fn as_ref(&self) -> Option<Ref> {
        match self {
            Obj::Ref(r) => Some(*r),
            _ => None,
        }
    }

    /// A text string (PDFDocEncoding, UTF-16BE or UTF-8 with byte order mark) as Unicode.
    pub fn to_text(&self) -> String {
        match self {
            Obj::Name(b) => String::from_utf8_lossy(b).into_owned(),
            Obj::Str(b, _) => decode_text(b),
            _ => String::new(),
        }
    }

    pub fn array_items(&self) -> &[Obj] {
        match self {
            Obj::Array(a) => a,
            _ => &[],
        }
    }
    pub fn len(&self) -> usize {
        self.array_items().len()
    }
    pub fn is_empty(&self) -> bool {
        self.array_items().is_empty()
    }
    pub fn at(&self, i: usize) -> &Obj {
        self.array_items().get(i).unwrap_or(&NULL)
    }
    pub fn array_mut(&mut self) -> Option<&mut Array> {
        match self {
            Obj::Array(a) => Some(Arc::make_mut(a)),
            _ => None,
        }
    }

    pub fn dict_items(&self) -> &Dict {
        match self {
            Obj::Dict(d) => d,
            Obj::Stream(s) => &s.dict,
            _ => &EMPTY_DICT,
        }
    }
    pub fn get(&self, key: &str) -> &Obj {
        self.dict_items().get(key.as_bytes()).unwrap_or(&NULL)
    }
    pub fn has(&self, key: &str) -> bool {
        self.dict_items().contains_key(key.as_bytes())
    }
    pub fn dict_mut(&mut self) -> Option<&mut Dict> {
        match self {
            Obj::Dict(d) => Some(Arc::make_mut(d)),
            Obj::Stream(s) => Some(&mut Arc::make_mut(s).dict),
            _ => None,
        }
    }
    /// Sets an entry of a dictionary or stream (removes it for null).
    pub fn set(&mut self, key: &str, value: Obj) {
        if let Some(d) = self.dict_mut() {
            if value.is_null() {
                d.remove(key.as_bytes());
            } else {
                d.insert(key.as_bytes().to_vec(), value);
            }
        }
    }
    pub fn remove(&mut self, key: &str) {
        if let Some(d) = self.dict_mut() {
            d.remove(key.as_bytes());
        }
    }
    pub fn stream_ref(&self) -> Option<&Stream> {
        match self {
            Obj::Stream(s) => Some(s),
            _ => None,
        }
    }
    pub fn stream_mut(&mut self) -> Option<&mut Stream> {
        match self {
            Obj::Stream(s) => Some(Arc::make_mut(s)),
            _ => None,
        }
    }
}

/// Builds a dictionary from (key, value) pairs.
pub fn dict_of<const N: usize>(items: [(&str, Obj); N]) -> Dict {
    let mut d = Dict::new();
    for (k, v) in items {
        if !v.is_null() {
            d.insert(k.as_bytes().to_vec(), v);
        }
    }
    d
}

pub fn decode_text(b: &[u8]) -> String {
    if b.len() >= 2 && b[0] == 0xFE && b[1] == 0xFF {
        let units: Vec<u16> = b[2..].chunks_exact(2).map(|c| (c[0] as u16) << 8 | c[1] as u16).collect();
        return String::from_utf16_lossy(&units).replace('\0', "");
    }
    if b.len() >= 3 && b[0] == 0xEF && b[1] == 0xBB && b[2] == 0xBF {
        return String::from_utf8_lossy(&b[3..]).into_owned();
    }
    let mut text = String::with_capacity(b.len());
    for &code in b {
        match tables::PDF_DOC[code as usize].and_then(tables::glyph_text) {
            Some(t) => text.push_str(t),
            None if code >= 0x20 || code == b'\n' || code == b'\r' || code == b'\t' => text.push(code as char),
            None => {}
        }
    }
    text
}

pub fn encode_text(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len());
    for c in s.chars() {
        let code = c as u32;
        if (0x20..0x7F).contains(&code) || c == '\n' || c == '\r' || c == '\t' {
            out.push(code as u8);
            continue;
        }
        // Only the plain ASCII part is shared by all readers; anything else as UTF-16.
        let mut utf16 = vec![0xFE, 0xFF];
        for u in s.encode_utf16() {
            utf16.push((u >> 8) as u8);
            utf16.push(u as u8);
        }
        return utf16;
    }
    out
}

fn hex_value(c: u8) -> Option<u8> {
    match c {
        b'0'..=b'9' => Some(c - b'0'),
        b'a'..=b'f' => Some(c - b'a' + 10),
        b'A'..=b'F' => Some(c - b'A' + 10),
        _ => None,
    }
}

pub fn is_white(c: u8) -> bool {
    matches!(c, b' ' | b'\n' | b'\r' | b'\t' | 0x0C | 0)
}

pub fn is_delimiter(c: u8) -> bool {
    matches!(c, b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'{' | b'}' | b'/' | b'%')
}

/// Reads the tokens and objects of PDF syntax from a buffer.
pub struct Lexer<'a> {
    pub data: &'a [u8],
    pub pos: usize,
}

impl<'a> Lexer<'a> {
    pub fn new(data: &'a [u8], pos: usize) -> Lexer<'a> {
        Lexer { data, pos }
    }

    pub fn skip_white(&mut self) {
        let d = self.data;
        while self.pos < d.len() {
            let c = d[self.pos];
            if is_white(c) {
                self.pos += 1;
            } else if c == b'%' {
                while self.pos < d.len() && d[self.pos] != b'\n' && d[self.pos] != b'\r' {
                    self.pos += 1;
                }
            } else {
                break;
            }
        }
    }

    pub fn at_end(&mut self) -> bool {
        self.skip_white();
        self.pos >= self.data.len()
    }

    /// Reads an integer at the current position (for xref tables).
    pub fn read_int(&mut self) -> Option<i64> {
        self.skip_white();
        let d = self.data;
        let mut p = self.pos;
        let mut negative = false;
        if p < d.len() && (d[p] == b'-' || d[p] == b'+') {
            negative = d[p] == b'-';
            p += 1;
        }
        if p >= d.len() || !d[p].is_ascii_digit() {
            return None;
        }
        let mut v: i64 = 0;
        while p < d.len() && d[p].is_ascii_digit() {
            if v < 100_000_000_000_000 {
                v = v * 10 + (d[p] - b'0') as i64;
            }
            p += 1;
        }
        self.pos = p;
        Some(if negative { -v } else { v })
    }

    fn literal_string(&mut self) -> Obj {
        let d = self.data;
        let mut out = Vec::new();
        let mut nesting = 1;
        while self.pos < d.len() {
            let c = d[self.pos];
            self.pos += 1;
            match c {
                b'\\' => {
                    if self.pos >= d.len() {
                        break;
                    }
                    let e = d[self.pos];
                    self.pos += 1;
                    match e {
                        b'n' => out.push(b'\n'),
                        b'r' => out.push(b'\r'),
                        b't' => out.push(b'\t'),
                        b'b' => out.push(8),
                        b'f' => out.push(12),
                        b'\r' => {
                            if self.pos < d.len() && d[self.pos] == b'\n' {
                                self.pos += 1;
                            }
                        }
                        b'\n' => {}
                        b'0'..=b'7' => {
                            let mut value = (e - b'0') as u32;
                            for _ in 0..2 {
                                if self.pos < d.len() && (b'0'..=b'7').contains(&d[self.pos]) {
                                    value = value * 8 + (d[self.pos] - b'0') as u32;
                                    self.pos += 1;
                                }
                            }
                            out.push(value as u8);
                        }
                        _ => out.push(e),
                    }
                }
                b'(' => {
                    nesting += 1;
                    out.push(c);
                }
                b')' => {
                    nesting -= 1;
                    if nesting == 0 {
                        break;
                    }
                    out.push(c);
                }
                b'\r' => {
                    if self.pos < d.len() && d[self.pos] == b'\n' {
                        self.pos += 1;
                    }
                    out.push(b'\n');
                }
                _ => out.push(c),
            }
        }
        Obj::str(out)
    }

    fn hex_string(&mut self) -> Obj {
        let d = self.data;
        let mut out = Vec::new();
        let mut high: Option<u8> = None;
        while self.pos < d.len() {
            let c = d[self.pos];
            self.pos += 1;
            if c == b'>' {
                break;
            }
            if let Some(v) = hex_value(c) {
                match high {
                    None => high = Some(v),
                    Some(h) => {
                        out.push(h << 4 | v);
                        high = None;
                    }
                }
            }
        }
        if let Some(h) = high {
            out.push(h << 4);
        }
        Obj::hex(out)
    }

    fn name(&mut self) -> Obj {
        let d = self.data;
        let mut out = Vec::new();
        while self.pos < d.len() {
            let c = d[self.pos];
            if is_white(c) || is_delimiter(c) {
                break;
            }
            self.pos += 1;
            if c == b'#' && self.pos + 1 < d.len() {
                if let (Some(h), Some(l)) = (hex_value(d[self.pos]), hex_value(d[self.pos + 1])) {
                    out.push(h << 4 | l);
                    self.pos += 2;
                    continue;
                }
            }
            out.push(c);
        }
        Obj::name(out)
    }

    fn number(&mut self) -> Obj {
        let d = self.data;
        let start = self.pos;
        let mut real = false;
        let mut negative = false;
        while self.pos < d.len() && (d[self.pos] == b'+' || d[self.pos] == b'-') {
            negative ^= d[self.pos] == b'-';
            self.pos += 1;
        }
        let mut int_part: i64 = 0;
        let mut value = 0.0f64;
        let mut scale = 0.1;
        let mut digits = false;
        let mut overflow = false;
        while self.pos < d.len() {
            let c = d[self.pos];
            if c.is_ascii_digit() {
                digits = true;
                if real {
                    value += (c - b'0') as f64 * scale;
                    scale *= 0.1;
                } else if int_part > 100_000_000_000_000_000 {
                    overflow = true;
                } else {
                    int_part = int_part * 10 + (c - b'0') as i64;
                }
            } else if c == b'.' && !real {
                real = true;
                value = int_part as f64;
            } else if c == b'-' || c == b'+' {
                self.pos += 1;
                continue;
            } else {
                break;
            }
            self.pos += 1;
        }
        if !digits {
            if self.pos == start {
                self.pos += 1;
            }
            return Obj::Int(0);
        }
        if real || overflow {
            if !real {
                value = int_part as f64;
            }
            return Obj::Real(if negative { -value } else { value });
        }
        Obj::Int(if negative { -int_part } else { int_part })
    }

    /// The next token: numbers, strings, names, booleans, null, the delimiters "[", "]", "<<",
    /// ">>", "{", "}" and keywords (obj, R, stream, operators) as Op.
    pub fn token(&mut self) -> Obj {
        self.skip_white();
        let d = self.data;
        if self.pos >= d.len() {
            return Obj::End;
        }
        let c = d[self.pos];
        match c {
            b'(' => {
                self.pos += 1;
                return self.literal_string();
            }
            b'<' => {
                if self.pos + 1 < d.len() && d[self.pos + 1] == b'<' {
                    self.pos += 2;
                    return Obj::op("<<");
                }
                self.pos += 1;
                return self.hex_string();
            }
            b'>' => {
                if self.pos + 1 < d.len() && d[self.pos + 1] == b'>' {
                    self.pos += 2;
                    return Obj::op(">>");
                }
                self.pos += 1;
                return Obj::op(">");
            }
            b'[' | b']' | b'{' | b'}' | b')' => {
                self.pos += 1;
                return Obj::op([c]);
            }
            b'/' => {
                self.pos += 1;
                return self.name();
            }
            _ => {}
        }
        if c.is_ascii_digit() || c == b'+' || c == b'-' || c == b'.' {
            return self.number();
        }
        let start = self.pos;
        while self.pos < d.len() && !is_white(d[self.pos]) && !is_delimiter(d[self.pos]) {
            self.pos += 1;
        }
        if self.pos == start {
            self.pos += 1;
            return Obj::op([c]);
        }
        match &d[start..self.pos] {
            b"true" => Obj::Bool(true),
            b"false" => Obj::Bool(false),
            b"null" => Obj::Null,
            w => Obj::op(w),
        }
    }

    /// The next complete object. With refs, "1 0 R" becomes a reference.
    pub fn object(&mut self, refs: bool) -> Obj {
        self.object_at(refs, 0)
    }

    fn object_at(&mut self, refs: bool, depth: usize) -> Obj {
        let t = self.token();
        if t.is_op_of("[") {
            let mut array = Array::new();
            if depth > MAX_DEPTH {
                return Obj::array(array);
            }
            loop {
                let before = self.pos;
                let item = self.object_at(refs, depth + 1);
                if item.is_end() || item.is_op_of("]") {
                    break;
                }
                if item.is_op() {
                    if matches!(item.bytes(), b"endobj" | b"stream" | b">>") {
                        self.pos = before;
                        break;
                    }
                    continue;
                }
                array.push(item);
            }
            return Obj::array(array);
        }
        if t.is_op_of("<<") {
            let mut dict = Dict::new();
            if depth > MAX_DEPTH {
                return Obj::dict(dict);
            }
            loop {
                let before = self.pos;
                let key = self.object_at(refs, depth + 1);
                if key.is_end() || key.is_op_of(">>") {
                    break;
                }
                if !key.is_name() {
                    if key.is_op() && matches!(key.bytes(), b"endobj" | b"stream" | b"]") {
                        self.pos = before;
                        break;
                    }
                    continue;
                }
                let before_value = self.pos;
                let value = self.object_at(refs, depth + 1);
                if value.is_end() {
                    break;
                }
                if value.is_op_of(">>") {
                    break;
                }
                if value.is_op() {
                    if matches!(value.bytes(), b"endobj" | b"stream") {
                        self.pos = before_value;
                        break;
                    }
                    continue;
                }
                if !value.is_null() {
                    dict.insert(key.bytes().to_vec(), value);
                }
            }
            return Obj::dict(dict);
        }
        if refs {
            if let Obj::Int(num) = t {
                if num >= 0 {
                    let save = self.pos;
                    if let Some(gen) = self.read_int() {
                        if (0..65536).contains(&gen) {
                            self.skip_white();
                            let d = self.data;
                            if self.pos < d.len()
                                && d[self.pos] == b'R'
                                && (self.pos + 1 >= d.len() || is_white(d[self.pos + 1]) || is_delimiter(d[self.pos + 1]))
                            {
                                self.pos += 1;
                                if num < (1 << 31) {
                                    return Obj::Ref(Ref::new(num as i32, gen as i32));
                                }
                                return Obj::Null;
                            }
                        }
                    }
                    self.pos = save;
                }
            }
        }
        t
    }
}

/// A number as PDF writes it (no exponent, at most 6 decimals).
pub fn fmt_num(value: f64) -> String {
    if !value.is_finite() {
        return "0".into();
    }
    if (value - value.round()).abs() < 1e-9 && value.abs() < 1e15 {
        return format!("{}", value.round() as i64);
    }
    let mut text = format!("{:.6}", value);
    while text.ends_with('0') {
        text.pop();
    }
    if text.ends_with('.') {
        text.pop();
    }
    if text == "-0" {
        text = "0".into();
    }
    text
}

fn write_name(name: &[u8], out: &mut Vec<u8>) {
    out.push(b'/');
    for &c in name {
        if !(0x21..=0x7E).contains(&c) || c == b'#' || is_delimiter(c) {
            out.extend_from_slice(format!("#{:02X}", c).as_bytes());
        } else {
            out.push(c);
        }
    }
}

pub fn write_string(b: &[u8], hex: bool, out: &mut Vec<u8>) {
    if hex {
        out.push(b'<');
        for c in b {
            out.extend_from_slice(format!("{:02x}", c).as_bytes());
        }
        out.push(b'>');
        return;
    }
    out.push(b'(');
    for &c in b {
        match c {
            b'(' | b')' | b'\\' => {
                out.push(b'\\');
                out.push(c);
            }
            b'\r' => out.extend_from_slice(b"\\r"),
            b'\n' => out.extend_from_slice(b"\\n"),
            _ => out.push(c),
        }
    }
    out.push(b')');
}

pub fn serialize_to(o: &Obj, out: &mut Vec<u8>, depth: usize) {
    if depth > MAX_DEPTH {
        out.extend_from_slice(b"null");
        return;
    }
    match o {
        Obj::Null | Obj::End => out.extend_from_slice(b"null"),
        Obj::Bool(b) => out.extend_from_slice(if *b { b"true" } else { b"false" }),
        Obj::Int(v) => out.extend_from_slice(v.to_string().as_bytes()),
        Obj::Real(r) => out.extend_from_slice(fmt_num(*r).as_bytes()),
        Obj::Str(b, hex) => write_string(b, *hex, out),
        Obj::Name(n) => write_name(n, out),
        Obj::Array(a) => {
            out.push(b'[');
            for (i, item) in a.iter().enumerate() {
                if i > 0 {
                    out.push(b' ');
                }
                serialize_to(item, out, depth + 1);
            }
            out.push(b']');
        }
        Obj::Dict(_) | Obj::Stream(_) => {
            out.extend_from_slice(b"<<");
            let stream = o.stream_ref();
            for (k, v) in o.dict_items() {
                if stream.is_some() && k == b"Length" {
                    continue;
                }
                out.push(b' ');
                write_name(k, out);
                out.push(b' ');
                serialize_to(v, out, depth + 1);
            }
            if let Some(s) = stream {
                out.extend_from_slice(format!(" /Length {}", s.data.len()).as_bytes());
            }
            out.extend_from_slice(b" >>");
            if let Some(s) = stream {
                out.extend_from_slice(b"\nstream\n");
                out.extend_from_slice(&s.data);
                out.extend_from_slice(b"\nendstream");
            }
        }
        Obj::Ref(r) => out.extend_from_slice(format!("{} {} R", r.num, r.gen).as_bytes()),
        Obj::Op(b) => out.extend_from_slice(b),
    }
}

/// An object in PDF syntax. Streams are written with their data as stored.
pub fn serialize(o: &Obj) -> Vec<u8> {
    let mut out = Vec::new();
    serialize_to(o, &mut out, 0);
    out
}

/// Reads an object from its PDF syntax, also a stream ("<< ... >> stream ... endstream").
pub fn parse_object(bytes: &[u8]) -> Obj {
    let mut lexer = Lexer::new(bytes, 0);
    let value = lexer.object(true);
    let next = lexer.token();
    if !next.is_op_of("stream") || !value.is_dict() {
        return value;
    }
    let mut pos = lexer.pos;
    if pos < bytes.len() && bytes[pos] == b'\r' {
        pos += 1;
    }
    if pos < bytes.len() && bytes[pos] == b'\n' {
        pos += 1;
    }
    let mut length = value.get("Length").as_int(-1);
    if length < 0 || pos as i64 + length > bytes.len() as i64 {
        let end = find_last(bytes, b"endstream").unwrap_or(bytes.len());
        let mut l = end.saturating_sub(pos);
        while l > 0 && (bytes[pos + l - 1] == b'\n' || bytes[pos + l - 1] == b'\r') {
            l -= 1;
        }
        length = l as i64;
    }
    Obj::stream(value.dict_items().clone(), bytes[pos..pos + length as usize].to_vec())
}

pub fn find(hay: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if needle.is_empty() || from >= hay.len() {
        return None;
    }
    hay[from..].windows(needle.len()).position(|w| w == needle).map(|p| p + from)
}

pub fn find_last(hay: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.len() > hay.len() {
        return None;
    }
    hay.windows(needle.len()).rposition(|w| w == needle)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_objects() {
        let o = parse_object(b"<< /Type /Page /Kids [1 0 R 2 0 R] /S (a\\(b\\)\\101) /H <4142> /N -1.5 /F#20x true >>");
        assert!(o.get("Type").is_name_of("Page"));
        assert_eq!(o.get("Kids").len(), 2);
        assert_eq!(o.get("Kids").at(1).as_ref(), Some(Ref::new(2, 0)));
        assert_eq!(o.get("S").bytes(), b"a(b)A");
        assert_eq!(o.get("H").bytes(), b"AB");
        assert_eq!(o.get("N").as_f64(0.0), -1.5);
        assert!(o.get("F x").as_bool(false));
        let s = parse_object(b"<< /Length 5 >> stream\nhello\nendstream");
        assert_eq!(s.stream_ref().unwrap().data, b"hello");
        let back = parse_object(&serialize(&o));
        assert_eq!(serialize(&back), serialize(&o));
    }

    #[test]
    fn texts() {
        assert_eq!(decode_text(b"\xFE\xFF\x00A\x00\xE4"), "Aä");
        assert_eq!(decode_text(b"Gr\xF6\xDFe \x84"), "Größe \u{2014}");
        assert_eq!(decode_text(&encode_text("Größe")), "Größe");
    }
}
