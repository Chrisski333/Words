// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Stream filters of PDF (ISO 32000-1, 7.4): Flate, LZW, ASCII85, ASCIIHex, RunLength,
// predictors (PNG and TIFF), CCITT fax (ITU-T T.4 and T.6) and JBIG2 (jbig2.rs). DCT and JPX
// are left to the image decoder (images.rs).

use std::collections::HashMap;
use std::io::Read;
use std::sync::OnceLock;

use super::object::{is_white, Obj};

/// The longest decoded stream accepted (protects against decompression bombs).
pub const MAX_DECODED: usize = 512 * 1024 * 1024;

#[derive(Clone, Debug)]
pub struct Filter {
    pub name: String, // full name ("FlateDecode")
    pub parms: Obj,   // resolved decode parameters (dictionary or null)
}

#[derive(Clone, Debug, Default)]
pub struct Decoded {
    pub data: Vec<u8>,
    /// The image filter that remains to be applied ("DCTDecode", "JPXDecode"), else empty.
    pub image_filter: String,
    pub image_parms: Obj,
    /// false if a filter failed (data holds what could be decoded)
    pub ok: bool,
}

/// Expands abbreviated filter names of inline images ("Fl" -> "FlateDecode").
pub fn expand_name(name: &str) -> &str {
    match name {
        "AHx" => "ASCIIHexDecode",
        "A85" => "ASCII85Decode",
        "LZW" => "LZWDecode",
        "Fl" => "FlateDecode",
        "RL" => "RunLengthDecode",
        "CCF" => "CCITTFaxDecode",
        "DCT" => "DCTDecode",
        n => n,
    }
}

pub fn flate(data: &[u8]) -> (Vec<u8>, bool) {
    // zlib header (RFC 1950), unless the stream is raw deflate.
    let mut start = 0;
    if data.len() >= 2 {
        let (cmf, flg) = (data[0] as u32, data[1] as u32);
        if cmf & 0x0F == 8 && ((cmf << 8) | flg) % 31 == 0 {
            start = if flg & 0x20 != 0 { 6 } else { 2 };
        }
    }
    let mut decoder = flate2::read::DeflateDecoder::new(&data[start.min(data.len())..]);
    let mut out = Vec::new();
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        match decoder.read(&mut buf) {
            Ok(0) => return (out, true),
            Ok(n) => {
                out.extend_from_slice(&buf[..n]);
                if out.len() > MAX_DECODED {
                    return (out, false);
                }
            }
            // Truncated or damaged at the end: keep what was decoded (as viewers do).
            Err(_) => {
                let ok = !out.is_empty();
                return (out, ok);
            }
        }
    }
}

pub fn flate_encode(data: &[u8]) -> Vec<u8> {
    use std::io::Write;
    let mut e = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::new(6));
    let _ = e.write_all(data);
    e.finish().unwrap_or_default()
}

pub fn lzw(data: &[u8], early_change: i64) -> (Vec<u8>, bool) {
    let mut out = Vec::new();
    let mut table: Vec<Vec<u8>> = Vec::with_capacity(4096);
    let reset = |table: &mut Vec<Vec<u8>>| {
        table.clear();
        for i in 0..256 {
            table.push(vec![i as u8]);
        }
        table.push(Vec::new());
        table.push(Vec::new());
    };
    reset(&mut table);
    let mut code_length = 9;
    let mut buffer: u32 = 0;
    let mut bits = 0;
    let mut pos = 0;
    let mut previous: Vec<u8> = Vec::new();
    let mut ok = true;
    loop {
        while bits < code_length {
            if pos >= data.len() {
                return (out, ok);
            }
            buffer = (buffer << 8) | data[pos] as u32;
            pos += 1;
            bits += 8;
        }
        let code = ((buffer >> (bits - code_length)) & ((1 << code_length) - 1)) as usize;
        bits -= code_length;
        if code == 256 {
            reset(&mut table);
            code_length = 9;
            previous.clear();
            continue;
        }
        if code == 257 {
            break;
        }
        let entry;
        if code < table.len() {
            entry = table[code].clone();
            if !previous.is_empty() {
                let mut e = previous.clone();
                e.push(entry[0]);
                table.push(e);
            }
        } else if code == table.len() && !previous.is_empty() {
            let mut e = previous.clone();
            e.push(previous[0]);
            entry = e.clone();
            table.push(e);
        } else {
            ok = !out.is_empty();
            break;
        }
        out.extend_from_slice(&entry);
        if out.len() > MAX_DECODED {
            ok = false;
            break;
        }
        previous = entry;
        let size = table.len() as i64 + early_change;
        code_length = if size >= 2048 {
            12
        } else if size >= 1024 {
            11
        } else if size >= 512 {
            10
        } else {
            9
        };
        if table.len() >= 4096 {
            table.truncate(4095);
        }
    }
    (out, ok)
}

pub fn ascii85(data: &[u8]) -> (Vec<u8>, bool) {
    let mut out = Vec::new();
    let mut tuple: u32 = 0;
    let mut count = 0;
    let mut ok = true;
    let mut i = if data.starts_with(b"<~") { 2 } else { 0 };
    while i < data.len() {
        let c = data[i];
        i += 1;
        if c == b'~' {
            break;
        }
        if is_white(c) {
            continue;
        }
        if c == b'z' && count == 0 {
            out.extend_from_slice(&[0; 4]);
            continue;
        }
        if !(b'!'..=b'u').contains(&c) {
            ok = false;
            break;
        }
        tuple = tuple.wrapping_mul(85).wrapping_add((c - b'!') as u32);
        count += 1;
        if count == 5 {
            out.extend_from_slice(&tuple.to_be_bytes());
            tuple = 0;
            count = 0;
        }
    }
    if count > 1 {
        for _ in count..5 {
            tuple = tuple.wrapping_mul(85).wrapping_add(84);
        }
        out.extend_from_slice(&tuple.to_be_bytes()[..count - 1]);
    }
    (out, ok)
}

pub fn ascii_hex(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut high: Option<u8> = None;
    for &c in data {
        if c == b'>' {
            break;
        }
        let v = match c {
            b'0'..=b'9' => c - b'0',
            b'a'..=b'f' => c - b'a' + 10,
            b'A'..=b'F' => c - b'A' + 10,
            _ => continue,
        };
        match high {
            None => high = Some(v),
            Some(h) => {
                out.push(h << 4 | v);
                high = None;
            }
        }
    }
    if let Some(h) = high {
        out.push(h << 4);
    }
    out
}

pub fn run_length(data: &[u8]) -> (Vec<u8>, bool) {
    let mut out = Vec::new();
    let mut i = 0;
    while i < data.len() {
        let length = data[i] as usize;
        i += 1;
        if length == 128 {
            break;
        }
        if length < 128 {
            let n = (length + 1).min(data.len() - i);
            out.extend_from_slice(&data[i..i + n]);
            i += n;
        } else if i < data.len() {
            out.extend(std::iter::repeat_n(data[i], 257 - length));
            i += 1;
        }
        if out.len() > MAX_DECODED {
            return (out, false);
        }
    }
    (out, true)
}

pub fn predictor(data: Vec<u8>, parms: &Obj) -> (Vec<u8>, bool) {
    let predictor = parms.get("Predictor").as_int(1);
    if predictor <= 1 {
        return (data, true);
    }
    let colors = parms.get("Colors").as_int(1).clamp(1, 32) as usize;
    let bpc = parms.get("BitsPerComponent").as_int(8).clamp(1, 16) as usize;
    let columns = parms.get("Columns").as_int(1).clamp(1, 1 << 24) as usize;
    let bpp = ((colors * bpc).div_ceil(8)).max(1);
    let row_bytes = (colors * bpc * columns).div_ceil(8);
    if predictor == 2 {
        let mut out = data;
        let mut row = 0;
        while row + row_bytes <= out.len() {
            let p = &mut out[row..row + row_bytes];
            if bpc == 8 {
                for i in colors..row_bytes {
                    p[i] = p[i].wrapping_add(p[i - colors]);
                }
            } else if bpc == 16 {
                let mut i = 2 * colors;
                while i + 1 < row_bytes {
                    let v = (((p[i] as u32) << 8 | p[i + 1] as u32) + ((p[i - 2 * colors] as u32) << 8 | p[i - 2 * colors + 1] as u32)) & 0xFFFF;
                    p[i] = (v >> 8) as u8;
                    p[i + 1] = v as u8;
                    i += 2;
                }
            } else {
                let mask = (1u32 << bpc) - 1;
                let mut previous = vec![0u32; colors];
                for s in 0..columns * colors {
                    let bit = s * bpc;
                    let shift = 8 - bpc - bit % 8;
                    let byte = &mut p[bit / 8];
                    let sample = ((*byte as u32 >> shift) & mask).wrapping_add(previous[s % colors]) & mask;
                    previous[s % colors] = sample;
                    *byte = ((*byte as u32 & !(mask << shift)) | (sample << shift)) as u8;
                }
            }
            row += row_bytes;
        }
        return (out, true);
    }
    // PNG predictors: each row starts with its filter type.
    let mut out = Vec::with_capacity(data.len());
    let mut prior = vec![0u8; row_bytes];
    let mut pos = 0;
    while pos < data.len() {
        let kind = data[pos];
        pos += 1;
        let end = (pos + row_bytes).min(data.len());
        let mut r = data[pos..end].to_vec();
        r.resize(row_bytes, 0);
        pos += row_bytes;
        for i in 0..row_bytes {
            let left = if i >= bpp { r[i - bpp] as i32 } else { 0 };
            let above = prior[i] as i32;
            let upper_left = if i >= bpp { prior[i - bpp] as i32 } else { 0 };
            r[i] = match kind {
                1 => r[i].wrapping_add(left as u8),
                2 => r[i].wrapping_add(above as u8),
                3 => r[i].wrapping_add(((left + above) / 2) as u8),
                4 => {
                    let p = left + above - upper_left;
                    let (pa, pb, pc) = ((p - left).abs(), (p - above).abs(), (p - upper_left).abs());
                    let pred = if pa <= pb && pa <= pc { left } else if pb <= pc { above } else { upper_left };
                    r[i].wrapping_add(pred as u8)
                }
                _ => r[i],
            };
        }
        out.extend_from_slice(&r);
        prior = r;
        if out.len() > MAX_DECODED {
            return (out, false);
        }
    }
    (out, true)
}

// ---------------------------------------------------------------------------------------------
// CCITT fax

const WHITE_CODES: &[(&str, i32)] = &[
    ("00110101", 0), ("000111", 1), ("0111", 2), ("1000", 3), ("1011", 4), ("1100", 5), ("1110", 6), ("1111", 7),
    ("10011", 8), ("10100", 9), ("00111", 10), ("01000", 11), ("001000", 12), ("000011", 13), ("110100", 14),
    ("110101", 15), ("101010", 16), ("101011", 17), ("0100111", 18), ("0001100", 19), ("0001000", 20),
    ("0010111", 21), ("0000011", 22), ("0000100", 23), ("0101000", 24), ("0101011", 25), ("0010011", 26),
    ("0100100", 27), ("0011000", 28), ("00000010", 29), ("00000011", 30), ("00011010", 31), ("00011011", 32),
    ("00010010", 33), ("00010011", 34), ("00010100", 35), ("00010101", 36), ("00010110", 37), ("00010111", 38),
    ("00101000", 39), ("00101001", 40), ("00101010", 41), ("00101011", 42), ("00101100", 43), ("00101101", 44),
    ("00000100", 45), ("00000101", 46), ("00001010", 47), ("00001011", 48), ("01010010", 49), ("01010011", 50),
    ("01010100", 51), ("01010101", 52), ("00100100", 53), ("00100101", 54), ("01011000", 55), ("01011001", 56),
    ("01011010", 57), ("01011011", 58), ("01001010", 59), ("01001011", 60), ("00110010", 61), ("00110011", 62),
    ("00110100", 63), ("11011", 64), ("10010", 128), ("010111", 192), ("0110111", 256), ("00110110", 320),
    ("00110111", 384), ("01100100", 448), ("01100101", 512), ("01101000", 576), ("01100111", 640),
    ("011001100", 704), ("011001101", 768), ("011010010", 832), ("011010011", 896), ("011010100", 960),
    ("011010101", 1024), ("011010110", 1088), ("011010111", 1152), ("011011000", 1216), ("011011001", 1280),
    ("011011010", 1344), ("011011011", 1408), ("010011000", 1472), ("010011001", 1536), ("010011010", 1600),
    ("011000", 1664), ("010011011", 1728),
];

const BLACK_CODES: &[(&str, i32)] = &[
    ("0000110111", 0), ("010", 1), ("11", 2), ("10", 3), ("011", 4), ("0011", 5), ("0010", 6), ("00011", 7),
    ("000101", 8), ("000100", 9), ("0000100", 10), ("0000101", 11), ("0000111", 12), ("00000100", 13),
    ("00000111", 14), ("000011000", 15), ("0000010111", 16), ("0000011000", 17), ("0000001000", 18),
    ("00001100111", 19), ("00001101000", 20), ("00001101100", 21), ("00000110111", 22), ("00000101000", 23),
    ("00000010111", 24), ("00000011000", 25), ("000011001010", 26), ("000011001011", 27), ("000011001100", 28),
    ("000011001101", 29), ("000001101000", 30), ("000001101001", 31), ("000001101010", 32), ("000001101011", 33),
    ("000011010010", 34), ("000011010011", 35), ("000011010100", 36), ("000011010101", 37), ("000011010110", 38),
    ("000011010111", 39), ("000001101100", 40), ("000001101101", 41), ("000011011010", 42), ("000011011011", 43),
    ("000001010100", 44), ("000001010101", 45), ("000001010110", 46), ("000001010111", 47), ("000001100100", 48),
    ("000001100101", 49), ("000001010010", 50), ("000001010011", 51), ("000000100100", 52), ("000000110111", 53),
    ("000000111000", 54), ("000000100111", 55), ("000000101000", 56), ("000001011000", 57), ("000001011001", 58),
    ("000000101011", 59), ("000000101100", 60), ("000001011010", 61), ("000001100110", 62), ("000001100111", 63),
    ("0000001111", 64), ("000011001000", 128), ("000011001001", 192), ("000001011011", 256), ("000000110011", 320),
    ("000000110100", 384), ("000000110101", 448), ("0000001101100", 512), ("0000001101101", 576),
    ("0000001001010", 640), ("0000001001011", 704), ("0000001001100", 768), ("0000001001101", 832),
    ("0000001110010", 896), ("0000001110011", 960), ("0000001110100", 1024), ("0000001110101", 1088),
    ("0000001110110", 1152), ("0000001110111", 1216), ("0000001010010", 1280), ("0000001010011", 1344),
    ("0000001010100", 1408), ("0000001010101", 1472), ("0000001011010", 1536), ("0000001011011", 1600),
    ("0000001100100", 1664), ("0000001100101", 1728),
];

const EXTENDED_CODES: &[(&str, i32)] = &[
    ("00000001000", 1792), ("00000001100", 1856), ("00000001101", 1920), ("000000010010", 1984),
    ("000000010011", 2048), ("000000010100", 2112), ("000000010101", 2176), ("000000010110", 2240),
    ("000000010111", 2304), ("000000011100", 2368), ("000000011101", 2432), ("000000011110", 2496),
    ("000000011111", 2560),
];

struct CodeTables {
    white: HashMap<u32, i32>,
    black: HashMap<u32, i32>,
}

fn code_key(length: u32, code: u32) -> u32 {
    length << 16 | code
}

fn code_tables() -> &'static CodeTables {
    static T: OnceLock<CodeTables> = OnceLock::new();
    T.get_or_init(|| {
        let add = |map: &mut HashMap<u32, i32>, (bits, run): (&str, i32)| {
            let code = bits.bytes().fold(0u32, |c, b| c << 1 | (b == b'1') as u32);
            map.insert(code_key(bits.len() as u32, code), run);
        };
        let mut t = CodeTables { white: HashMap::new(), black: HashMap::new() };
        for c in WHITE_CODES {
            add(&mut t.white, *c);
        }
        for c in BLACK_CODES {
            add(&mut t.black, *c);
        }
        for c in EXTENDED_CODES {
            add(&mut t.white, *c);
            add(&mut t.black, *c);
        }
        t
    })
}

pub struct BitReader<'a> {
    data: &'a [u8],
    pub pos: usize,
    end: bool,
}

impl<'a> BitReader<'a> {
    pub fn new(data: &'a [u8]) -> BitReader<'a> {
        BitReader { data, pos: 0, end: false }
    }
    pub fn bit(&mut self) -> u32 {
        if self.pos >= self.data.len() * 8 {
            self.end = true;
            return 0;
        }
        let v = (self.data[self.pos / 8] >> (7 - self.pos % 8)) & 1;
        self.pos += 1;
        v as u32
    }
    pub fn peek(&self, count: usize) -> u32 {
        let mut v = 0;
        for i in 0..count {
            let p = self.pos + i;
            let b = if p < self.data.len() * 8 { (self.data[p / 8] >> (7 - p % 8)) & 1 } else { 0 };
            v = v << 1 | b as u32;
        }
        v
    }
    pub fn skip(&mut self, n: usize) {
        self.pos += n;
    }
    pub fn align(&mut self) {
        self.pos = self.pos.div_ceil(8) * 8;
    }
    pub fn at_end(&self) -> bool {
        self.end || self.pos >= self.data.len() * 8
    }
}

fn read_run(r: &mut BitReader, black: bool) -> i32 {
    let map = if black { &code_tables().black } else { &code_tables().white };
    let mut total = 0;
    loop {
        let mut code = 0;
        let mut run = -1;
        for length in 1..=13 {
            code = code << 1 | r.bit();
            if r.at_end() {
                return -1;
            }
            if length >= 2 {
                if let Some(&v) = map.get(&code_key(length, code)) {
                    run = v;
                    break;
                }
            }
        }
        if run < 0 {
            return -1;
        }
        total += run;
        if run < 64 {
            return total;
        }
    }
}

#[derive(PartialEq, Clone, Copy)]
enum Mode {
    Pass,
    Horizontal,
    V(i32),
    Extension,
    Eol,
    Error,
}

fn read_mode(r: &mut BitReader) -> Mode {
    if r.bit() == 1 {
        return Mode::V(0);
    }
    if r.bit() == 1 {
        return if r.bit() == 1 { Mode::V(1) } else { Mode::V(-1) };
    }
    if r.bit() == 1 {
        return Mode::Horizontal;
    }
    if r.bit() == 1 {
        return Mode::Pass;
    }
    if r.bit() == 1 {
        return if r.bit() == 1 { Mode::V(2) } else { Mode::V(-2) };
    }
    if r.bit() == 1 {
        return if r.bit() == 1 { Mode::V(3) } else { Mode::V(-3) };
    }
    if r.bit() == 1 {
        r.skip(3);
        return Mode::Extension;
    }
    let mut zeros = 7;
    while !r.at_end() && zeros < 64 {
        if r.bit() == 1 {
            return if zeros >= 11 { Mode::Eol } else { Mode::Error };
        }
        zeros += 1;
    }
    Mode::Error
}

fn skip_eol(r: &mut BitReader) -> bool {
    let mut zeros = 0;
    while zeros < 64 && r.peek(zeros + 1) == 0 && !r.at_end() {
        zeros += 1;
    }
    if zeros >= 11 && r.peek(zeros + 1) == 1 {
        r.skip(zeros + 1);
        return true;
    }
    false
}

/// CCITT fax decoding; returns the rows (1 bit per pixel) and the bytes that were read.
pub fn ccitt_fax(data: &[u8], parms: &Obj) -> (Vec<u8>, bool, usize) {
    let k = parms.get("K").as_int(0);
    let columns = parms.get("Columns").as_int(1728).clamp(1, 1 << 20) as i32;
    let rows = parms.get("Rows").as_int(0);
    let byte_align = parms.get("EncodedByteAlign").as_bool(false);
    let black_is_1 = parms.get("BlackIs1").as_bool(false);
    let row_bytes = (columns as usize).div_ceil(8);
    let mut ok = true;
    let mut r = BitReader::new(data);
    let mut out = Vec::new();
    let mut reference: Vec<i32> = vec![columns, columns];
    let mut coding: Vec<i32> = Vec::new();
    let mut row: i64 = 0;
    while !r.at_end() && (rows <= 0 || row < rows) {
        if byte_align {
            r.align();
        }
        let mut two_d = k < 0;
        if k >= 0 {
            let mut eols = 0;
            while skip_eol(&mut r) {
                eols += 1;
            }
            if eols >= 2 && r.at_end() {
                break;
            }
            if k > 0 {
                two_d = r.bit() == 0;
            }
        }
        if r.at_end() {
            break;
        }
        coding.clear();
        let mut a0: i32 = -1;
        let mut color = 0usize;
        let mut error = false;
        let mut end_of_data = false;
        if two_d {
            let mut ref_index = 0usize;
            while a0 < columns {
                let mut i = ref_index;
                while i < reference.len() && (reference[i] <= a0 || i % 2 != color) {
                    i += 1;
                }
                if i >= reference.len() {
                    i = reference.len() - 1;
                }
                ref_index = i.saturating_sub(1);
                let b1 = reference[i];
                let b2 = if i + 1 < reference.len() { reference[i + 1] } else { columns };
                
                let a1 = match read_mode(&mut r) {
                    Mode::Pass => {
                        a0 = b2;
                        continue;
                    }
                    Mode::Horizontal => {
                        let start = a0.max(0);
                        let run1 = read_run(&mut r, color == 1);
                        let run2 = read_run(&mut r, color == 0);
                        if run1 < 0 || run2 < 0 {
                            error = true;
                            break;
                        }
                        let x1 = (start + run1).min(columns);
                        let x2 = (x1 + run2).min(columns);
                        coding.push(x1);
                        coding.push(x2);
                        a0 = x2;
                        continue;
                    }
                    Mode::V(d) => b1 + d,
                    Mode::Eol => {
                        end_of_data = true;
                        break;
                    }
                    Mode::Extension | Mode::Error => {
                        error = true;
                        break;
                    }
                };
                let a1 = a1.clamp(a0.max(0), columns);
                coding.push(a1);
                a0 = a1;
                color ^= 1;
            }
        } else {
            let mut position = 0;
            while position < columns {
                let run = read_run(&mut r, color == 1);
                if run < 0 {
                    error = true;
                    break;
                }
                position = (position + run).min(columns);
                coding.push(position);
                color ^= 1;
            }
        }
        if end_of_data && coding.is_empty() {
            break;
        }
        let mut line = vec![0u8; row_bytes];
        let fill = |line: &mut Vec<u8>, from: i32, to: i32, value: usize| {
            if value == 0 {
                return;
            }
            for p in from..to {
                line[p as usize / 8] |= 0x80 >> (p % 8);
            }
        };
        let mut x = 0;
        let mut c = 0usize;
        for &change in &coding {
            let to = change.clamp(x, columns);
            fill(&mut line, x, to, if black_is_1 { c } else { 1 - c });
            x = to;
            c ^= 1;
        }
        fill(&mut line, x, columns, if black_is_1 { c } else { 1 - c });
        out.extend_from_slice(&line);
        row += 1;
        reference.clear();
        reference.extend_from_slice(&coding);
        reference.push(columns);
        reference.push(columns);
        if error {
            ok = row > 0;
            break;
        }
        if end_of_data {
            break;
        }
        if out.len() > MAX_DECODED {
            ok = false;
            break;
        }
    }
    let consumed = r.pos.div_ceil(8);
    if rows > 0 && row < rows {
        let white = vec![if black_is_1 { 0 } else { 0xFF }; row_bytes];
        while row < rows {
            out.extend_from_slice(&white);
            row += 1;
        }
    }
    (out, ok, consumed)
}

/// Applies the filters in order. jbig2_globals is the decoded JBIG2Globals stream, if any.
pub fn decode(data: &[u8], filters: &[Filter], jbig2_globals: &[u8]) -> Decoded {
    let mut result = Decoded { data: data.to_vec(), ok: true, ..Default::default() };
    for f in filters {
        let name = expand_name(&f.name);
        let parms = &f.parms;
        let ok;
        let data = std::mem::take(&mut result.data);
        match name {
            "FlateDecode" | "LZWDecode" => {
                let (d, o) = if name == "FlateDecode" { flate(&data) } else { lzw(&data, parms.get("EarlyChange").as_int(1)) };
                if o {
                    let (d, o) = predictor(d, parms);
                    result.data = d;
                    ok = o;
                } else {
                    result.data = d;
                    ok = false;
                }
            }
            "ASCII85Decode" => {
                let (d, o) = ascii85(&data);
                result.data = d;
                ok = o;
            }
            "ASCIIHexDecode" => {
                result.data = ascii_hex(&data);
                ok = true;
            }
            "RunLengthDecode" => {
                let (d, o) = run_length(&data);
                result.data = d;
                ok = o;
            }
            "CCITTFaxDecode" => {
                let (d, o, _) = ccitt_fax(&data, parms);
                result.data = d;
                ok = o;
            }
            "JBIG2Decode" => {
                let (d, _, _, o) = super::jbig2::decode(&data, jbig2_globals);
                // JBIG2 uses 1 for black; PDF images use 0 for black (DeviceGray).
                result.data = d.into_iter().map(|b| !b).collect();
                ok = o;
            }
            "DCTDecode" | "JPXDecode" => {
                result.data = data;
                result.image_filter = name.to_string();
                result.image_parms = parms.clone();
                return result;
            }
            "Crypt" => {
                result.data = data;
                ok = true;
            }
            _ => {
                result.data = data;
                ok = false;
            }
        }
        if !ok {
            result.ok = false;
            return result;
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simple_filters() {
        assert_eq!(ascii_hex(b"48 65 6c6C6f>"), b"Hello");
        assert_eq!(ascii85(b"<~87cURD]i,\"Ebo80~>").0, b"Hello World!");
        assert_eq!(run_length(&[2, b'a', b'b', b'c', 254, b'x', 128]).0, b"abcxxx");
        let packed = flate_encode(b"abcabcabc");
        assert_eq!(flate(&packed).0, b"abcabcabc");
        // LZW example of the PDF reference: 45 45 45 45 45 65 45 45 45 66
        let (d, _) = lzw(&[0x80, 0x0B, 0x60, 0x50, 0x22, 0x0C, 0x0C, 0x85, 0x01], 1);
        assert_eq!(d, [45, 45, 45, 45, 45, 65, 45, 45, 45, 66]);
    }
}
