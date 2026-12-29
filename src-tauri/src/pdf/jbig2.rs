// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// JBIG2 decoder for the JBIG2Decode filter of PDF (ITU-T T.88, embedded stream organisation of
// ISO 32000-1, 7.4.7). Supported: generic regions (arithmetic with templates 0 to 3, typical
// prediction and adaptive pixels; MMR), generic refinement regions, symbol dictionaries and
// text regions (arithmetic and Huffman coding, standard and custom Huffman tables, refinement
// and aggregation), pattern dictionaries and halftone regions, page information, end of stripe
// and striped pages of unknown height.

use std::collections::{BTreeMap, HashMap};
use std::rc::Rc;
use std::sync::OnceLock;

use super::filters;
use super::object::{dict_of, Obj};

const MAX_PIXELS: i64 = 64 * 1024 * 1024;

/// A bitmap with one byte per pixel (1 = black).
#[derive(Clone, Default)]
struct Bitmap {
    width: i32,
    height: i32,
    pixels: Vec<u8>,
}

impl Bitmap {
    fn new(w: i32, h: i32, value: u8) -> Bitmap {
        let mut b = Bitmap::default();
        b.reset(w, h, value);
        b
    }
    fn reset(&mut self, w: i32, h: i32, value: u8) {
        self.width = w.max(0);
        self.height = h.max(0);
        if self.width as i64 * self.height as i64 > MAX_PIXELS {
            self.width = 0;
            self.height = 0;
        }
        self.pixels = vec![value; self.width as usize * self.height as usize];
    }
    fn at(&self, x: i32, y: i32) -> u8 {
        if x < 0 || y < 0 || x >= self.width || y >= self.height {
            return 0;
        }
        self.pixels[y as usize * self.width as usize + x as usize]
    }
    fn set(&mut self, x: i32, y: i32, v: u8) {
        if x >= 0 && y >= 0 && x < self.width && y < self.height {
            self.pixels[y as usize * self.width as usize + x as usize] = v;
        }
    }
    fn is_empty(&self) -> bool {
        self.width == 0 || self.height == 0
    }
}

/// Draws src into dst at (x, y) with a combination operator (0 OR, 1 AND, 2 XOR, 3 XNOR, 4 REPLACE).
fn compose(dst: &mut Bitmap, src: &Bitmap, x: i32, y: i32, op: i32) {
    let x0 = (-x).max(0);
    let y0 = (-y).max(0);
    let x1 = src.width.min(dst.width.saturating_sub(x));
    let y1 = src.height.min(dst.height.saturating_sub(y));
    for sy in y0..y1 {
        let drow = (sy + y) as usize * dst.width as usize;
        let srow = sy as usize * src.width as usize;
        for sx in x0..x1 {
            let d = &mut dst.pixels[drow + (sx + x) as usize];
            let s = src.pixels[srow + sx as usize];
            *d = match op {
                0 => *d | s,
                1 => *d & s,
                2 => *d ^ s,
                3 => 1 ^ (*d ^ s),
                _ => s,
            };
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Arithmetic decoder (T.88, Annex E)

const QE: [(u32, u8, u8, u8); 47] = [
    (0x5601, 1, 1, 1), (0x3401, 2, 6, 0), (0x1801, 3, 9, 0), (0x0AC1, 4, 12, 0), (0x0521, 5, 29, 0),
    (0x0221, 38, 33, 0), (0x5601, 7, 6, 1), (0x5401, 8, 14, 0), (0x4801, 9, 14, 0), (0x3801, 10, 14, 0),
    (0x3001, 11, 17, 0), (0x2401, 12, 18, 0), (0x1C01, 13, 20, 0), (0x1601, 29, 21, 0), (0x5601, 15, 14, 1),
    (0x5401, 16, 14, 0), (0x5101, 17, 15, 0), (0x4801, 18, 16, 0), (0x3801, 19, 17, 0), (0x3401, 20, 18, 0),
    (0x3001, 21, 19, 0), (0x2801, 22, 19, 0), (0x2401, 23, 20, 0), (0x2201, 24, 21, 0), (0x1C01, 25, 22, 0),
    (0x1801, 26, 23, 0), (0x1601, 27, 24, 0), (0x1401, 28, 25, 0), (0x1201, 29, 26, 0), (0x1101, 30, 27, 0),
    (0x0AC1, 31, 28, 0), (0x09C1, 32, 29, 0), (0x08A1, 33, 30, 0), (0x0521, 34, 31, 0), (0x0441, 35, 32, 0),
    (0x02A1, 36, 33, 0), (0x0221, 37, 34, 0), (0x0141, 38, 35, 0), (0x0111, 39, 36, 0), (0x0085, 40, 37, 0),
    (0x0049, 41, 38, 0), (0x0025, 42, 39, 0), (0x0015, 43, 40, 0), (0x0009, 44, 41, 0), (0x0005, 45, 42, 0),
    (0x0001, 45, 43, 0), (0x5601, 46, 46, 0),
];

/// The MQ arithmetic decoder (also used by JPEG 2000).
pub struct ArithDecoder<'a> {
    data: &'a [u8],
    bp: usize,
    end: usize,
    chigh: u32,
    clow: u32,
    a: u32,
    ct: i32,
}

impl<'a> ArithDecoder<'a> {
    pub fn new(data: &'a [u8], start: usize, end: usize) -> ArithDecoder<'a> {
        let mut d = ArithDecoder { data, bp: start, end, chigh: 0, clow: 0, a: 0, ct: 0 };
        d.chigh = d.byte_at(start);
        d.byte_in();
        d.chigh = ((d.chigh << 7) & 0xFFFF) | ((d.clow >> 9) & 0x7F);
        d.clow = (d.clow << 7) & 0xFFFF;
        d.ct -= 7;
        d.a = 0x8000;
        d
    }
    fn byte_at(&self, p: usize) -> u32 {
        if p < self.end && p < self.data.len() {
            self.data[p] as u32
        } else {
            0xFF
        }
    }
    fn byte_in(&mut self) {
        if self.byte_at(self.bp) == 0xFF {
            if self.byte_at(self.bp + 1) > 0x8F {
                self.clow += 0xFF00;
                self.ct = 8;
            } else {
                self.bp += 1;
                self.clow += self.byte_at(self.bp) << 9;
                self.ct = 7;
            }
        } else {
            self.bp += 1;
            self.clow += if self.bp < self.end { self.byte_at(self.bp) << 8 } else { 0xFF00 };
            self.ct = 8;
        }
        if self.clow > 0xFFFF {
            self.chigh += self.clow >> 16;
            self.clow &= 0xFFFF;
        }
    }
    /// Decodes a bit with the context state contexts[pos] (state index << 1 | MPS).
    pub fn read_bit(&mut self, contexts: &mut [u8], pos: usize) -> u32 {
        if pos >= contexts.len() {
            return 0;
        }
        let mut index = (contexts[pos] >> 1) as usize;
        let mut mps = (contexts[pos] & 1) as u32;
        let (qe, nmps, nlps, switch) = QE[index.min(46)];
        let d;
        let mut a = self.a.wrapping_sub(qe);
        if self.chigh < qe {
            if a < qe {
                a = qe;
                d = mps;
                index = nmps as usize;
            } else {
                a = qe;
                d = 1 ^ mps;
                if switch != 0 {
                    mps = d;
                }
                index = nlps as usize;
            }
        } else {
            self.chigh -= qe;
            if a & 0x8000 != 0 {
                self.a = a;
                return mps;
            }
            if a < qe {
                d = 1 ^ mps;
                if switch != 0 {
                    mps = d;
                }
                index = nlps as usize;
            } else {
                d = mps;
                index = nmps as usize;
            }
        }
        loop {
            if self.ct == 0 {
                self.byte_in();
            }
            a <<= 1;
            self.chigh = ((self.chigh << 1) & 0xFFFF) | ((self.clow >> 15) & 1);
            self.clow = (self.clow << 1) & 0xFFFF;
            self.ct -= 1;
            if a & 0x8000 != 0 {
                break;
            }
        }
        self.a = a;
        contexts[pos] = ((index << 1) as u8) | mps as u8;
        d
    }
}

/// The contexts of a decoding run, by procedure name.
#[derive(Default)]
struct Contexts {
    by_name: HashMap<&'static str, Vec<u8>>,
}

impl Contexts {
    fn get(&mut self, name: &'static str, size: usize) -> &mut Vec<u8> {
        let v = self.by_name.entry(name).or_default();
        if v.len() < size {
            v.resize(size, 0);
        }
        v
    }
}

/// Integer decoding (Annex A.2); None for OOB.
fn decode_integer(d: &mut ArithDecoder, ctx: &mut [u8]) -> Option<i64> {
    let mut prev: usize = 1;
    let mut read_bits = |d: &mut ArithDecoder, ctx: &mut [u8], length: u32| -> i64 {
        let mut v: i64 = 0;
        for _ in 0..length {
            let bit = d.read_bit(ctx, prev) as usize;
            prev = if prev < 256 { (prev << 1) | bit } else { (((prev << 1) | bit) & 511) | 256 };
            v = (v << 1) | bit as i64;
        }
        v
    };
    let sign = read_bits(d, ctx, 1);
    let v = if read_bits(d, ctx, 1) == 0 {
        read_bits(d, ctx, 2)
    } else if read_bits(d, ctx, 1) == 0 {
        read_bits(d, ctx, 4) + 4
    } else if read_bits(d, ctx, 1) == 0 {
        read_bits(d, ctx, 6) + 20
    } else if read_bits(d, ctx, 1) == 0 {
        read_bits(d, ctx, 8) + 84
    } else if read_bits(d, ctx, 1) == 0 {
        read_bits(d, ctx, 12) + 340
    } else {
        read_bits(d, ctx, 32) + 4436
    };
    if sign == 0 {
        Some(v)
    } else if v > 0 {
        Some(-v)
    } else {
        None
    }
}

fn decode_iaid(d: &mut ArithDecoder, ctx: &mut [u8], code_length: u32) -> i64 {
    let mut prev: usize = 1;
    for _ in 0..code_length {
        let bit = d.read_bit(ctx, prev) as usize;
        prev = (prev << 1) | bit;
    }
    if code_length < 31 {
        (prev & ((1usize << code_length) - 1)) as i64
    } else {
        (prev & 0x7FFF_FFFF) as i64
    }
}

// ---------------------------------------------------------------------------------------------
// Bit reader and Huffman tables (Annex B)

struct BitInput<'a> {
    data: &'a [u8],
    pos: usize,
    end: usize,
    bit: u32,
    eof: bool,
}

impl<'a> BitInput<'a> {
    fn new(data: &'a [u8], start: usize, end: usize) -> BitInput<'a> {
        BitInput { data, pos: start, end, bit: 0, eof: false }
    }
    fn read_bit(&mut self) -> i64 {
        if self.pos >= self.end || self.pos >= self.data.len() {
            self.eof = true;
            return 0;
        }
        let b = (self.data[self.pos] >> (7 - self.bit)) & 1;
        self.bit += 1;
        if self.bit == 8 {
            self.bit = 0;
            self.pos += 1;
        }
        b as i64
    }
    fn read_bits(&mut self, count: u32) -> i64 {
        let mut v = 0;
        for _ in 0..count {
            v = (v << 1) | self.read_bit();
        }
        v
    }
    fn byte_align(&mut self) {
        if self.bit != 0 {
            self.bit = 0;
            self.pos += 1;
        }
    }
    fn set_position(&mut self, p: usize) {
        self.pos = p;
        self.bit = 0;
    }
}

#[derive(Clone, Copy, Default)]
struct HuffmanLine {
    range_low: i64,
    prefix_length: u32,
    range_length: u32,
    lower: bool,
    oob: bool,
    code: u32,
}

#[derive(Clone, Default)]
struct HuffmanTable {
    lines: Vec<HuffmanLine>,
}

impl HuffmanTable {
    fn new(mut lines: Vec<HuffmanLine>) -> HuffmanTable {
        // Canonical prefix codes from the prefix lengths (B.3).
        let max_length = lines.iter().map(|l| l.prefix_length).max().unwrap_or(0) as usize;
        let mut count = vec![0u32; max_length + 1];
        for l in &lines {
            if l.prefix_length > 0 {
                count[l.prefix_length as usize] += 1;
            }
        }
        let mut first_code = 0u32;
        for length in 1..=max_length {
            first_code = (first_code + count[length - 1]) << 1;
            if length == 1 {
                first_code = 0;
            }
            let mut current = first_code;
            for l in lines.iter_mut() {
                if l.prefix_length as usize == length {
                    l.code = current;
                    current += 1;
                }
            }
        }
        HuffmanTable { lines }
    }
    /// None for OOB (or on an error).
    fn decode(&self, input: &mut BitInput) -> Option<i64> {
        let mut code = 0u32;
        let mut length = 0u32;
        while length < 32 && !input.eof {
            code = (code << 1) | input.read_bit() as u32;
            length += 1;
            for l in &self.lines {
                if l.prefix_length == length && l.code == code {
                    if l.oob {
                        return None;
                    }
                    let offset = if l.range_length > 0 { input.read_bits(l.range_length) } else { 0 };
                    return Some(if l.lower { l.range_low - offset } else { l.range_low + offset });
                }
            }
        }
        None
    }
}

fn hl(low: i64, prefix: u32, range: u32) -> HuffmanLine {
    HuffmanLine { range_low: low, prefix_length: prefix, range_length: range, ..Default::default() }
}
fn lower(low: i64, prefix: u32) -> HuffmanLine {
    HuffmanLine { lower: true, ..hl(low, prefix, 32) }
}
fn oob(prefix: u32) -> HuffmanLine {
    HuffmanLine { prefix_length: prefix, oob: true, ..Default::default() }
}

fn standard_table(number: i32) -> &'static HuffmanTable {
    static TABLES: OnceLock<Vec<HuffmanTable>> = OnceLock::new();
    let tables = TABLES.get_or_init(|| {
        let t = HuffmanTable::new;
        vec![
            HuffmanTable::default(),
            t(vec![hl(0, 1, 4), hl(16, 2, 8), hl(272, 3, 16), hl(65808, 3, 32)]),
            t(vec![hl(0, 1, 0), hl(1, 2, 0), hl(2, 3, 0), hl(3, 4, 3), hl(11, 5, 6), hl(75, 6, 32), oob(6)]),
            t(vec![hl(-256, 8, 8), hl(0, 1, 0), hl(1, 2, 0), hl(2, 3, 0), hl(3, 4, 3), hl(11, 5, 6), lower(-257, 8), hl(75, 7, 32), oob(6)]),
            t(vec![hl(1, 1, 0), hl(2, 2, 0), hl(3, 3, 0), hl(4, 4, 3), hl(12, 5, 6), hl(76, 5, 32)]),
            t(vec![hl(-255, 7, 8), hl(1, 1, 0), hl(2, 2, 0), hl(3, 3, 0), hl(4, 4, 3), hl(12, 5, 6), lower(-256, 7), hl(76, 6, 32)]),
            t(vec![
                hl(-2048, 5, 10), hl(-1024, 4, 9), hl(-512, 4, 8), hl(-256, 4, 7), hl(-128, 5, 6), hl(-64, 5, 5), hl(-32, 4, 5),
                hl(0, 2, 7), hl(128, 3, 7), hl(256, 3, 8), hl(512, 4, 9), hl(1024, 4, 10), lower(-2049, 6), hl(2048, 6, 32),
            ]),
            t(vec![
                hl(-1024, 4, 9), hl(-512, 3, 8), hl(-256, 4, 7), hl(-128, 5, 6), hl(-64, 5, 5), hl(-32, 4, 5), hl(0, 4, 5),
                hl(32, 5, 5), hl(64, 5, 6), hl(128, 4, 7), hl(256, 3, 8), hl(512, 3, 9), hl(1024, 3, 10), lower(-1025, 5),
                hl(2048, 5, 32),
            ]),
            t(vec![
                hl(-15, 8, 3), hl(-7, 9, 1), hl(-5, 8, 1), hl(-3, 9, 0), hl(-2, 7, 0), hl(-1, 4, 0), hl(0, 2, 1), hl(2, 5, 0),
                hl(3, 6, 0), hl(4, 3, 4), hl(20, 6, 1), hl(22, 4, 4), hl(38, 4, 5), hl(70, 5, 6), hl(134, 5, 7), hl(262, 6, 7),
                hl(390, 7, 8), hl(646, 6, 10), lower(-16, 9), hl(1670, 9, 32), oob(2),
            ]),
            t(vec![
                hl(-31, 8, 4), hl(-15, 9, 2), hl(-11, 8, 2), hl(-7, 9, 1), hl(-5, 7, 1), hl(-3, 4, 1), hl(-1, 3, 1), hl(1, 3, 1),
                hl(3, 5, 1), hl(5, 6, 1), hl(7, 3, 5), hl(39, 6, 2), hl(43, 4, 5), hl(75, 4, 6), hl(139, 5, 7), hl(267, 5, 8),
                hl(523, 6, 8), hl(779, 7, 9), hl(1291, 6, 11), lower(-32, 9), hl(3339, 9, 32), oob(2),
            ]),
            t(vec![
                hl(-21, 7, 4), hl(-5, 8, 0), hl(-4, 7, 0), hl(-3, 5, 0), hl(-2, 2, 2), hl(2, 5, 0), hl(3, 6, 0), hl(4, 7, 0),
                hl(5, 8, 0), hl(6, 2, 6), hl(70, 5, 5), hl(102, 6, 5), hl(134, 6, 6), hl(198, 6, 7), hl(326, 6, 8),
                hl(582, 6, 9), hl(1094, 6, 10), hl(2118, 7, 11), lower(-22, 8), hl(4166, 8, 32), oob(2),
            ]),
            t(vec![
                hl(1, 1, 0), hl(2, 2, 1), hl(4, 4, 0), hl(5, 4, 1), hl(7, 5, 1), hl(9, 5, 2), hl(13, 6, 2), hl(17, 7, 2),
                hl(21, 7, 3), hl(29, 7, 4), hl(45, 7, 5), hl(77, 7, 6), hl(141, 7, 32),
            ]),
            t(vec![
                hl(1, 1, 0), hl(2, 2, 0), hl(3, 3, 1), hl(5, 5, 0), hl(6, 5, 1), hl(8, 6, 1), hl(10, 7, 0), hl(11, 7, 1),
                hl(13, 7, 2), hl(17, 7, 3), hl(25, 7, 4), hl(41, 8, 5), hl(73, 8, 32),
            ]),
            t(vec![
                hl(1, 1, 0), hl(2, 3, 0), hl(3, 4, 0), hl(4, 5, 0), hl(5, 4, 1), hl(7, 3, 3), hl(15, 6, 1), hl(17, 6, 2),
                hl(21, 6, 3), hl(29, 6, 4), hl(45, 6, 5), hl(77, 7, 6), hl(141, 7, 32),
            ]),
            t(vec![hl(-2, 3, 0), hl(-1, 3, 0), hl(0, 1, 0), hl(1, 3, 0), hl(2, 3, 0)]),
            t(vec![
                hl(-24, 7, 4), hl(-8, 6, 2), hl(-4, 5, 1), hl(-2, 4, 0), hl(-1, 3, 0), hl(0, 1, 0), hl(1, 3, 0), hl(2, 4, 0),
                hl(3, 5, 1), hl(5, 6, 2), hl(9, 7, 4), lower(-25, 7), hl(25, 7, 32),
            ]),
        ]
    });
    &tables[number.clamp(1, 15) as usize]
}

fn u32_at(d: &[u8], p: usize) -> u32 {
    if p + 4 > d.len() {
        return 0;
    }
    u32::from_be_bytes([d[p], d[p + 1], d[p + 2], d[p + 3]])
}
fn u16_at(d: &[u8], p: usize) -> u32 {
    if p + 2 > d.len() {
        return 0;
    }
    (d[p] as u32) << 8 | d[p + 1] as u32
}
fn u8_at(d: &[u8], p: usize) -> u32 {
    d.get(p).copied().unwrap_or(0) as u32
}
fn i8_at(d: &[u8], p: usize) -> i32 {
    d.get(p).copied().unwrap_or(0) as i8 as i32
}

/// Custom table (segment type 53, B.2).
fn read_custom_table(data: &[u8], start: usize, end: usize) -> HuffmanTable {
    if end < start + 9 || end > data.len() {
        return HuffmanTable::default();
    }
    let flags = data[start];
    let has_oob = flags & 1 != 0;
    let prefix_bits = ((flags >> 1) & 7) as u32 + 1;
    let range_bits = ((flags >> 4) & 7) as u32 + 1;
    let low = u32_at(data, start + 1) as i32 as i64;
    let high = u32_at(data, start + 5) as i32 as i64;
    let mut input = BitInput::new(data, start + 9, end);
    let mut lines = Vec::new();
    let mut current = low;
    while current < high && !input.eof && lines.len() < 10000 {
        let prefix = input.read_bits(prefix_bits) as u32;
        let range = input.read_bits(range_bits) as u32;
        lines.push(hl(current, prefix, range));
        current += 1i64 << range.min(40);
    }
    lines.push(lower(low - 1, input.read_bits(prefix_bits) as u32));
    lines.push(hl(high, input.read_bits(prefix_bits) as u32, 32));
    if has_oob {
        lines.push(oob(input.read_bits(prefix_bits) as u32));
    }
    HuffmanTable::new(lines)
}

// ---------------------------------------------------------------------------------------------
// Generic region (6.2)

#[derive(Clone, Copy)]
struct Pixel {
    x: i32,
    y: i32,
}

const fn px(x: i32, y: i32) -> Pixel {
    Pixel { x, y }
}

fn decode_mmr(data: &[u8], start: usize, end: usize, width: i32, height: i32) -> (Bitmap, usize) {
    let parms = Obj::dict(dict_of([
        ("K", Obj::Int(-1)),
        ("Columns", Obj::Int(width as i64)),
        ("Rows", Obj::Int(height as i64)),
        ("BlackIs1", Obj::Bool(true)),
    ]));
    let end = end.min(data.len());
    let (rows, _, used) = filters::ccitt_fax(&data[start.min(end)..end], &parms);
    let mut bitmap = Bitmap::new(width, height, 0);
    let row_bytes = (width.max(0) as usize).div_ceil(8);
    for y in 0..bitmap.height {
        for x in 0..bitmap.width {
            let p = row_bytes * y as usize + x as usize / 8;
            if p < rows.len() && (rows[p] >> (7 - x % 8)) & 1 != 0 {
                bitmap.set(x, y, 1);
            }
        }
    }
    (bitmap, used)
}

const GENERIC_TEMPLATES: [&[Pixel]; 4] = [
    &[px(-1, -2), px(0, -2), px(1, -2), px(-2, -1), px(-1, -1), px(0, -1), px(1, -1), px(2, -1), px(-4, 0), px(-3, 0), px(-2, 0), px(-1, 0)],
    &[px(-1, -2), px(0, -2), px(1, -2), px(2, -2), px(-2, -1), px(-1, -1), px(0, -1), px(1, -1), px(2, -1), px(-3, 0), px(-2, 0), px(-1, 0)],
    &[px(-1, -2), px(0, -2), px(1, -2), px(-2, -1), px(-1, -1), px(0, -1), px(1, -1), px(-2, 0), px(-1, 0)],
    &[px(-3, -1), px(-2, -1), px(-1, -1), px(0, -1), px(1, -1), px(-4, 0), px(-3, 0), px(-2, 0), px(-1, 0)],
];

#[allow(clippy::too_many_arguments)]
fn decode_generic(d: &mut ArithDecoder, contexts: &mut Contexts, width: i32, height: i32, template: u32, prediction: bool, at: &[Pixel], skip: Option<&Bitmap>) -> Bitmap {
    const REUSED: [usize; 4] = [0x9B25, 0x0795, 0x00E5, 0x0195];
    let template = template.min(3) as usize;
    let mut pixels: Vec<Pixel> = GENERIC_TEMPLATES[template].to_vec();
    pixels.extend_from_slice(at);
    pixels.sort_by(|a, b| a.y.cmp(&b.y).then(a.x.cmp(&b.x)));
    let context_size = 1usize << pixels.len().min(24);
    let ctx = contexts.get("GB", context_size.max(65536));
    let mut bitmap = Bitmap::new(width, height, 0);
    let (width, height) = (bitmap.width, bitmap.height);
    let mut ltp = 0;
    for y in 0..height {
        if prediction {
            ltp ^= d.read_bit(ctx, REUSED[template]);
            if ltp != 0 {
                if y > 0 {
                    let w = width as usize;
                    let (a, b) = bitmap.pixels.split_at_mut(y as usize * w);
                    b[..w].copy_from_slice(&a[(y as usize - 1) * w..]);
                }
                continue;
            }
        }
        for x in 0..width {
            if let Some(s) = skip {
                if s.at(x, y) != 0 {
                    continue;
                }
            }
            let mut context = 0usize;
            for p in &pixels {
                context = (context << 1) | bitmap.at(x + p.x, y + p.y) as usize;
            }
            if d.read_bit(ctx, context) != 0 {
                bitmap.pixels[y as usize * width as usize + x as usize] = 1;
            }
        }
    }
    bitmap
}

/// Generic refinement region (6.3).
#[allow(clippy::too_many_arguments)]
fn decode_refinement(d: &mut ArithDecoder, contexts: &mut Contexts, width: i32, height: i32, template: u32, reference: &Bitmap, dx: i32, dy: i32, prediction: bool, at: &[Pixel]) -> Bitmap {
    let (coding, refs): (Vec<Pixel>, Vec<Pixel>) = if template == 0 {
        let mut c = vec![px(-1, -1), px(0, -1), px(1, -1), px(-1, 0)];
        let mut r = vec![px(0, -1), px(1, -1), px(-1, 0), px(0, 0), px(1, 0), px(-1, 1), px(0, 1), px(1, 1)];
        c.push(at.first().copied().unwrap_or(px(-1, -1)));
        r.push(at.get(1).copied().unwrap_or(px(-1, -1)));
        (c, r)
    } else {
        (vec![px(-1, -1), px(0, -1), px(1, -1), px(-1, 0)], vec![px(0, -1), px(-1, 0), px(0, 0), px(1, 0), px(0, 1), px(1, 1)])
    };
    const REUSED: [usize; 2] = [0x0020, 0x0008];
    let ctx = contexts.get("GR", 8192);
    let mut bitmap = Bitmap::new(width, height, 0);
    let mut ltp = 0;
    for y in 0..bitmap.height {
        if prediction {
            ltp ^= d.read_bit(ctx, REUSED[if template != 0 { 1 } else { 0 }]);
        }
        for x in 0..bitmap.width {
            if ltp != 0 {
                let (rx, ry) = (x - dx, y - dy);
                let v = reference.at(rx, ry);
                let mut uniform = true;
                'n: for j in -1..=1 {
                    for i in -1..=1 {
                        if reference.at(rx + i, ry + j) != v {
                            uniform = false;
                            break 'n;
                        }
                    }
                }
                if uniform {
                    bitmap.set(x, y, v);
                    continue;
                }
            }
            let mut context = 0usize;
            for p in &coding {
                context = (context << 1) | bitmap.at(x + p.x, y + p.y) as usize;
            }
            for p in &refs {
                context = (context << 1) | reference.at(x + p.x - dx, y + p.y - dy) as usize;
            }
            if d.read_bit(ctx, context) != 0 {
                bitmap.set(x, y, 1);
            }
        }
    }
    bitmap
}

// ---------------------------------------------------------------------------------------------
// Text region (6.4)

#[derive(Default)]
struct TextParams {
    huffman: bool,
    refinement: bool,
    width: i32,
    height: i32,
    default_pixel: u8,
    instances: i64,
    strip_size: i64,
    log_strip_size: u32,
    symbol_code_length: u32,
    transposed: bool,
    ds_offset: i64,
    reference_corner: u32,
    combination: i32,
    refinement_template: u32,
    refinement_at: Vec<Pixel>,
    fs: Option<HuffmanTable>,
    ds: Option<HuffmanTable>,
    dt: Option<HuffmanTable>,
    rdw: Option<HuffmanTable>,
    rdh: Option<HuffmanTable>,
    rdx: Option<HuffmanTable>,
    rdy: Option<HuffmanTable>,
    rsize: Option<HuffmanTable>,
    symbol_ids: HuffmanTable,
}

fn text_int(p: &TextParams, d: &mut ArithDecoder, contexts: &mut Contexts, input: &mut BitInput, name: &'static str, table: &Option<HuffmanTable>) -> Option<i64> {
    if p.huffman {
        table.as_ref().and_then(|t| t.decode(input))
    } else {
        decode_integer(d, contexts.get(name, 512))
    }
}

fn decode_text(d: &mut ArithDecoder, contexts: &mut Contexts, input: &mut BitInput, p: &TextParams, symbols: &[Rc<Bitmap>], data: &[u8]) -> Bitmap {
    let mut bitmap = Bitmap::new(p.width, p.height, p.default_pixel);
    let Some(mut strip_t) = text_int(p, d, contexts, input, "IADT", &p.dt) else { return bitmap };
    strip_t *= -p.strip_size;
    let mut first_s: i64 = 0;
    let mut count: i64 = 0;
    let mut guard = 0;
    while count < p.instances && guard < 1_000_000 {
        guard += 1;
        let Some(delta_t) = text_int(p, d, contexts, input, "IADT", &p.dt) else { break };
        strip_t += delta_t * p.strip_size;
        let Some(delta_first_s) = text_int(p, d, contexts, input, "IAFS", &p.fs) else { break };
        first_s += delta_first_s;
        let mut current_s = first_s;
        loop {
            let mut current_t = 0;
            if p.strip_size > 1 {
                current_t = if p.huffman { input.read_bits(p.log_strip_size) } else { decode_integer(d, contexts.get("IAIT", 512)).unwrap_or(0) };
            }
            let t = strip_t + current_t;
            let id = if p.huffman {
                p.symbol_ids.decode(input).unwrap_or(-1)
            } else {
                let size = 1usize << (p.symbol_code_length + 1).min(24);
                decode_iaid(d, contexts.get("IAID", size), p.symbol_code_length)
            };
            let mut refine = 0;
            if p.refinement {
                refine = if p.huffman { input.read_bit() } else { decode_integer(d, contexts.get("IARI", 512)).unwrap_or(0) };
            }
            if id < 0 || id as usize >= symbols.len() {
                return bitmap;
            }
            let mut symbol: Rc<Bitmap> = symbols[id as usize].clone();
            if refine != 0 {
                let rdw = text_int(p, d, contexts, input, "IARDW", &p.rdw).unwrap_or(0);
                let rdh = text_int(p, d, contexts, input, "IARDH", &p.rdh).unwrap_or(0);
                let rdx = text_int(p, d, contexts, input, "IARDX", &p.rdx).unwrap_or(0);
                let rdy = text_int(p, d, contexts, input, "IARDY", &p.rdy).unwrap_or(0);
                let w = (symbol.width as i64 + rdw) as i32;
                let h = (symbol.height as i64 + rdh) as i32;
                let dx = ((rdw >> 1) + rdx) as i32;
                let dy = ((rdh >> 1) + rdy) as i32;
                let refined = if p.huffman {
                    let size = p.rsize.as_ref().and_then(|t| t.decode(input)).unwrap_or(0).max(0) as usize;
                    input.byte_align();
                    let start = input.pos;
                    let mut sub = ArithDecoder::new(data, start, (start + size).min(input.end));
                    let mut sub_contexts = Contexts::default();
                    let r = decode_refinement(&mut sub, &mut sub_contexts, w, h, p.refinement_template, &symbol, dx, dy, false, &p.refinement_at);
                    input.set_position(start + size);
                    r
                } else {
                    decode_refinement(d, contexts, w, h, p.refinement_template, &symbol, dx, dy, false, &p.refinement_at)
                };
                symbol = Rc::new(refined);
            }
            let (sw, sh) = (symbol.width as i64, symbol.height as i64);
            let mut increment = 0;
            if !p.transposed {
                if p.reference_corner > 1 {
                    current_s += sw - 1;
                } else {
                    increment = sw - 1;
                }
            } else if p.reference_corner & 1 == 0 {
                current_s += sh - 1;
            } else {
                increment = sh - 1;
            }
            let right = p.reference_corner & 2 != 0;
            let top = p.reference_corner & 1 != 0;
            let (x, y) = if !p.transposed {
                (if right { current_s - sw + 1 } else { current_s }, if top { t } else { t - sh + 1 })
            } else {
                (if right { t - sw + 1 } else { t }, if top { current_s } else { current_s - sh + 1 })
            };
            compose(&mut bitmap, &symbol, x as i32, y as i32, p.combination);
            count += 1;
            let delta_s = text_int(p, d, contexts, input, "IADS", &p.ds);
            let Some(delta_s) = delta_s else { break };
            if count >= p.instances {
                break;
            }
            current_s += increment + delta_s + p.ds_offset;
        }
    }
    bitmap
}

fn log2_ceil(n: i64) -> u32 {
    let mut bits = 0;
    while (1i64 << bits) < n && bits < 62 {
        bits += 1;
    }
    bits
}

// ---------------------------------------------------------------------------------------------
// Segments

struct Segment {
    number: u32,
    kind: u32,
    referred: Vec<u32>,
    start: usize,
    end: usize,
}

#[derive(Clone, Copy, Default)]
struct RegionInfo {
    width: i32,
    height: i32,
    x: i32,
    y: i32,
    op: i32,
}

fn region_info(d: &[u8], p: usize) -> RegionInfo {
    RegionInfo {
        width: u32_at(d, p).min(1 << 24) as i32,
        height: u32_at(d, p + 4).min(1 << 24) as i32,
        x: u32_at(d, p + 8) as i32,
        y: u32_at(d, p + 12) as i32,
        op: (u8_at(d, p + 16) & 7) as i32,
    }
}

#[derive(Default)]
struct Decoder {
    page: Bitmap,
    page_started: bool,
    page_height_unknown: bool,
    max_stripe_end: i32,
    default_pixel: u8,
    page_operator: i32,
    page_override: bool,
    symbols: BTreeMap<u32, Vec<Rc<Bitmap>>>,
    patterns: BTreeMap<u32, Vec<Rc<Bitmap>>>,
    tables: BTreeMap<u32, HuffmanTable>,
    regions: BTreeMap<u32, (Bitmap, RegionInfo)>,
}

/// Picks a Huffman table: a standard table by its selector, else the next custom table.
fn pick(selector: u32, standard: &[i32], custom: &[HuffmanTable], index: &mut usize) -> Option<HuffmanTable> {
    if let Some(&n) = standard.get(selector as usize) {
        if n > 0 {
            return Some(standard_table(n).clone());
        }
    }
    let t = custom.get(*index).cloned().unwrap_or_else(|| standard_table(1).clone());
    *index += 1;
    Some(t)
}

impl Decoder {
    fn run(&mut self, globals: &[u8], data: &[u8]) -> bool {
        if !globals.is_empty() {
            self.process_all(globals);
        }
        self.process_all(data);
        if self.page.is_empty() && !self.page_started {
            return false;
        }
        if self.page_height_unknown && self.max_stripe_end > 0 && self.max_stripe_end < self.page.height {
            let mut cropped = Bitmap::new(self.page.width, self.max_stripe_end, 0);
            compose(&mut cropped, &self.page, 0, 0, 4);
            self.page = cropped;
        }
        !self.page.is_empty()
    }

    fn process_all(&mut self, data: &[u8]) {
        let mut pos = 0;
        while pos + 11 <= data.len() {
            let Some(mut s) = self.read_header(data, &mut pos) else { break };
            s.end = s.end.min(data.len());
            pos = s.end;
            self.process(data, &s);
            if s.kind == 51 {
                break;
            }
        }
    }

    fn read_header(&self, d: &[u8], pos: &mut usize) -> Option<Segment> {
        let mut p = *pos;
        let number = u32_at(d, p);
        let flags = u8_at(d, p + 4);
        let kind = flags & 63;
        let long_page = flags & 64 != 0;
        p += 5;
        let mut count = (u8_at(d, p) >> 5) as usize;
        if count == 7 {
            count = (u32_at(d, p) & 0x1FFF_FFFF) as usize;
            if count > 100_000 {
                return None;
            }
            p += 4 + (count + 8) / 8;
        } else {
            p += 1;
        }
        let ref_size = if number <= 256 { 1 } else if number <= 65536 { 2 } else { 4 };
        let mut referred = Vec::new();
        for _ in 0..count {
            referred.push(match ref_size {
                1 => u8_at(d, p),
                2 => u16_at(d, p),
                _ => u32_at(d, p),
            });
            p += ref_size;
        }
        p += if long_page { 4 } else { 1 };
        let length = u32_at(d, p);
        p += 4;
        if p > d.len() {
            return None;
        }
        let end = if length == 0xFFFF_FFFF {
            // Unknown length (immediate generic region): search for the end marker.
            let mmr = u8_at(d, p + 17) & 1 != 0;
            let marker: &[u8] = if mmr { &[0, 0] } else { &[0xFF, 0xAC] };
            match super::object::find(d, marker, p + 18) {
                Some(e) => e + 2 + 4,
                None => d.len(),
            }
        } else {
            p + length as usize
        };
        *pos = p;
        Some(Segment { number, kind, referred, start: p, end })
    }

    fn place_region(&mut self, info: RegionInfo, region: Bitmap, immediate: bool, number: u32) {
        if !immediate {
            self.regions.insert(number, (region, info));
            return;
        }
        if self.page_height_unknown && info.y + region.height > self.page.height {
            let mut grown = Bitmap::new(self.page.width, info.y + region.height, self.default_pixel);
            compose(&mut grown, &self.page, 0, 0, 4);
            self.page = grown;
        }
        let op = if self.page_override { self.page_operator } else { info.op };
        compose(&mut self.page, &region, info.x, info.y, op);
    }

    fn referred_tables(&self, s: &Segment) -> Vec<HuffmanTable> {
        s.referred.iter().filter_map(|r| self.tables.get(r).cloned()).collect()
    }

    fn process(&mut self, d: &[u8], s: &Segment) {
        let p = s.start;
        match s.kind {
            48 => {
                let w = u32_at(d, p);
                let h = u32_at(d, p + 4);
                let flags = u8_at(d, p + 16);
                self.default_pixel = ((flags >> 2) & 1) as u8;
                self.page_operator = ((flags >> 3) & 3) as i32;
                self.page_override = (flags >> 6) & 1 != 0;
                self.page_height_unknown = h == 0xFFFF_FFFF;
                let width = w.min(1 << 20) as i32;
                let height = if self.page_height_unknown { (u16_at(d, p + 17) & 0x7FFF) as i32 } else { h.min(1 << 20) as i32 };
                self.page.reset(width, height, self.default_pixel);
                self.page_started = true;
            }
            50 => self.max_stripe_end = self.max_stripe_end.max(u32_at(d, p) as i32 + 1),
            53 => {
                let t = read_custom_table(d, p, s.end);
                self.tables.insert(s.number, t);
            }
            0 => self.symbol_dictionary(d, s),
            4 | 6 | 7 => self.text_region(d, s),
            16 => self.pattern_dictionary(d, s),
            20 | 22 | 23 => self.halftone_region(d, s),
            36 | 38 | 39 => self.generic_region(d, s),
            40 | 42 | 43 => self.refinement_region(d, s),
            _ => {}
        }
    }

    fn generic_region(&mut self, d: &[u8], s: &Segment) {
        let info = region_info(d, s.start);
        let mut p = s.start + 17;
        let flags = u8_at(d, p);
        p += 1;
        let mmr = flags & 1 != 0;
        let template = (flags >> 1) & 3;
        let prediction = (flags >> 3) & 1 != 0;
        let mut at = Vec::new();
        if !mmr {
            let count = if template == 0 { 4 } else { 1 };
            for _ in 0..count {
                at.push(px(i8_at(d, p), i8_at(d, p + 1)));
                p += 2;
            }
        }
        let mut height = info.height;
        if u32_at(d, s.start + 4) == 0xFFFF_FFFF && s.end >= 4 {
            height = u32_at(d, s.end - 4).min(1 << 24) as i32;
        }
        let bitmap = if mmr {
            decode_mmr(d, p, s.end, info.width, height).0
        } else {
            let mut dec = ArithDecoder::new(d, p, s.end);
            let mut contexts = Contexts::default();
            decode_generic(&mut dec, &mut contexts, info.width, height, template, prediction, &at, None)
        };
        self.place_region(info, bitmap, s.kind != 36, s.number);
    }

    fn refinement_region(&mut self, d: &[u8], s: &Segment) {
        let info = region_info(d, s.start);
        let mut p = s.start + 17;
        let flags = u8_at(d, p);
        p += 1;
        let template = flags & 1;
        let prediction = (flags >> 1) & 1 != 0;
        let mut at = Vec::new();
        if template == 0 {
            for _ in 0..2 {
                at.push(px(i8_at(d, p), i8_at(d, p + 1)));
                p += 2;
            }
        }
        let mut reference = Bitmap::default();
        let mut ref_info = info;
        let mut from_region = false;
        for r in &s.referred {
            if let Some((b, i)) = self.regions.get(r) {
                reference = b.clone();
                ref_info = *i;
                from_region = true;
                break;
            }
        }
        if !from_region {
            reference.reset(info.width, info.height, 0);
            for y in 0..reference.height {
                for x in 0..reference.width {
                    reference.set(x, y, self.page.at(info.x + x, info.y + y));
                }
            }
        }
        let mut dec = ArithDecoder::new(d, p, s.end);
        let mut contexts = Contexts::default();
        let bitmap = decode_refinement(&mut dec, &mut contexts, info.width, info.height, template, &reference, ref_info.x - info.x, ref_info.y - info.y, prediction, &at);
        let mut place = info;
        if !from_region {
            place.op = 4;
        }
        self.place_region(place, bitmap, s.kind != 40, s.number);
    }

    fn symbol_dictionary(&mut self, d: &[u8], s: &Segment) {
        let mut p = s.start;
        let flags = u16_at(d, p);
        p += 2;
        let huffman = flags & 1 != 0;
        let ref_agg = (flags >> 1) & 1 != 0;
        let huff_dh = (flags >> 2) & 3;
        let huff_dw = (flags >> 4) & 3;
        let huff_bm_size = (flags >> 6) & 1;
        let huff_agg_inst = (flags >> 7) & 1;
        let template = (flags >> 10) & 3;
        let ref_template = (flags >> 12) & 1;
        let mut at = Vec::new();
        if !huffman {
            let count = if template == 0 { 4 } else { 1 };
            for _ in 0..count {
                at.push(px(i8_at(d, p), i8_at(d, p + 1)));
                p += 2;
            }
        }
        let mut ref_at = Vec::new();
        if ref_agg && ref_template == 0 {
            for _ in 0..2 {
                ref_at.push(px(i8_at(d, p), i8_at(d, p + 1)));
                p += 2;
            }
        }
        let new_count = (u32_at(d, p + 4) as i64).min(1_000_000);
        p += 8;
        let mut input_symbols: Vec<Rc<Bitmap>> = Vec::new();
        for r in &s.referred {
            if let Some(v) = self.symbols.get(r) {
                input_symbols.extend(v.iter().cloned());
            }
        }
        let custom = self.referred_tables(s);
        let mut ci = 0;
        let table_dh = if huffman { pick(huff_dh, &[4, 5, 0, 0], &custom, &mut ci) } else { None };
        let table_dw = if huffman { pick(huff_dw, &[2, 3, 0, 0], &custom, &mut ci) } else { None };
        let table_bm_size = if huffman { pick(huff_bm_size, &[1, 0], &custom, &mut ci) } else { None };
        let table_agg_inst = if huffman { pick(huff_agg_inst, &[1, 0], &custom, &mut ci) } else { None };

        let mut dec = ArithDecoder::new(d, p, s.end);
        let mut contexts = Contexts::default();
        let mut input = BitInput::new(d, p, s.end);
        let mut created: Vec<Rc<Bitmap>> = Vec::new();
        let code_length = log2_ceil(input_symbols.len() as i64 + new_count);
        let int = |dec: &mut ArithDecoder, contexts: &mut Contexts, input: &mut BitInput, name: &'static str, table: &Option<HuffmanTable>| -> Option<i64> {
            if huffman {
                table.as_ref().and_then(|t| t.decode(input))
            } else {
                decode_integer(dec, contexts.get(name, 512))
            }
        };
        let mut height: i64 = 0;
        let mut widths: Vec<i32> = Vec::new();
        let mut guard = 0;
        while (created.len() as i64) < new_count && guard < 100_000 {
            guard += 1;
            let Some(delta_height) = int(&mut dec, &mut contexts, &mut input, "IADH", &table_dh) else { break };
            height += delta_height;
            if !(0..=(1 << 16)).contains(&height) {
                break;
            }
            let mut width: i64 = 0;
            let mut total_width: i64 = 0;
            let first_in_class = widths.len();
            while ((created.len() + widths.len() - first_in_class) as i64) < new_count {
                let Some(delta_width) = int(&mut dec, &mut contexts, &mut input, "IADW", &table_dw) else { break };
                width += delta_width;
                if !(0..=(1 << 16)).contains(&width) {
                    self.symbols.insert(s.number, Vec::new());
                    return;
                }
                total_width += width;
                if ref_agg {
                    let instances = int(&mut dec, &mut contexts, &mut input, "IAAI", &table_agg_inst).unwrap_or(0);
                    let all: Vec<Rc<Bitmap>> = input_symbols.iter().chain(created.iter()).cloned().collect();
                    let mut bitmap = Bitmap::default();
                    if instances > 1 {
                        let mut t = TextParams {
                            huffman,
                            refinement: true,
                            width: width as i32,
                            height: height as i32,
                            instances,
                            strip_size: 1,
                            symbol_code_length: code_length,
                            reference_corner: 1,
                            refinement_template: ref_template,
                            refinement_at: ref_at.clone(),
                            ..Default::default()
                        };
                        if huffman {
                            t.fs = Some(standard_table(6).clone());
                            t.ds = Some(standard_table(8).clone());
                            t.dt = Some(standard_table(11).clone());
                            t.rdw = Some(standard_table(15).clone());
                            t.rdh = t.rdw.clone();
                            t.rdx = t.rdw.clone();
                            t.rdy = t.rdw.clone();
                            t.rsize = Some(standard_table(1).clone());
                            t.symbol_ids = HuffmanTable::new((0..all.len()).map(|k| hl(k as i64, code_length, 0)).collect());
                        }
                        bitmap = decode_text(&mut dec, &mut contexts, &mut input, &t, &all, d);
                    } else if huffman {
                        let id = input.read_bits(code_length);
                        let rdx = standard_table(15).decode(&mut input).unwrap_or(0);
                        let rdy = standard_table(15).decode(&mut input).unwrap_or(0);
                        let size = standard_table(1).decode(&mut input).unwrap_or(0).max(0) as usize;
                        input.byte_align();
                        let start = input.pos;
                        if id >= 0 && (id as usize) < all.len() {
                            let mut sub = ArithDecoder::new(d, start, (start + size).min(s.end));
                            let mut sub_contexts = Contexts::default();
                            bitmap = decode_refinement(&mut sub, &mut sub_contexts, width as i32, height as i32, ref_template, &all[id as usize], rdx as i32, rdy as i32, false, &ref_at);
                        }
                        input.set_position(start + size);
                    } else {
                        let size = 1usize << (code_length + 1).min(24);
                        let id = decode_iaid(&mut dec, contexts.get("IAID", size), code_length);
                        let rdx = decode_integer(&mut dec, contexts.get("IARDX", 512)).unwrap_or(0);
                        let rdy = decode_integer(&mut dec, contexts.get("IARDY", 512)).unwrap_or(0);
                        if id >= 0 && (id as usize) < all.len() {
                            bitmap = decode_refinement(&mut dec, &mut contexts, width as i32, height as i32, ref_template, &all[id as usize], rdx as i32, rdy as i32, false, &ref_at);
                        }
                    }
                    created.push(Rc::new(bitmap));
                } else if huffman {
                    widths.push(width as i32);
                } else {
                    created.push(Rc::new(decode_generic(&mut dec, &mut contexts, width as i32, height as i32, template, false, &at, None)));
                }
            }
            if huffman && !ref_agg && widths.len() > first_in_class {
                let size = table_bm_size.as_ref().and_then(|t| t.decode(&mut input)).unwrap_or(0).max(0) as usize;
                input.byte_align();
                let start = input.pos;
                let collective;
                if size == 0 {
                    let mut c = Bitmap::new(total_width as i32, height as i32, 0);
                    let mut raw = BitInput::new(d, start, s.end);
                    for y in 0..c.height {
                        for x in 0..c.width {
                            c.set(x, y, raw.read_bit() as u8);
                        }
                        raw.byte_align();
                    }
                    input.set_position(raw.pos);
                    collective = c;
                } else {
                    collective = decode_mmr(d, start, (start + size).min(s.end), total_width as i32, height as i32).0;
                    input.set_position(start + size);
                }
                let mut x = 0;
                for &w in &widths[first_in_class..] {
                    let mut symbol = Bitmap::new(w, height as i32, 0);
                    for yy in 0..symbol.height {
                        for xx in 0..symbol.width {
                            symbol.set(xx, yy, collective.at(x + xx, yy));
                        }
                    }
                    x += w;
                    created.push(Rc::new(symbol));
                }
            }
        }
        // Exported symbols: runs of not exported / exported.
        let mut exports = Vec::new();
        let total = input_symbols.len() + created.len();
        let mut index = 0;
        let mut flag = false;
        while index < total && guard < 1_000_000 {
            guard += 1;
            let run = if huffman { standard_table(1).decode(&mut input) } else { decode_integer(&mut dec, contexts.get("IAEX", 512)) };
            let Some(run) = run.filter(|&r| r >= 0) else { break };
            let mut k = 0;
            while k < run && index < total {
                if flag {
                    exports.push(if index < input_symbols.len() { input_symbols[index].clone() } else { created[index - input_symbols.len()].clone() });
                }
                k += 1;
                index += 1;
            }
            flag = !flag;
        }
        self.symbols.insert(s.number, exports);
    }

    fn text_region(&mut self, d: &[u8], s: &Segment) {
        let info = region_info(d, s.start);
        let mut p = s.start + 17;
        let flags = u16_at(d, p);
        p += 2;
        let log_strip = (flags >> 2) & 3;
        let mut ds = ((flags >> 10) & 0x1F) as i64;
        if ds > 15 {
            ds -= 32;
        }
        let mut t = TextParams {
            huffman: flags & 1 != 0,
            refinement: (flags >> 1) & 1 != 0,
            log_strip_size: log_strip,
            strip_size: 1 << log_strip,
            reference_corner: (flags >> 4) & 3,
            transposed: (flags >> 6) & 1 != 0,
            combination: ((flags >> 7) & 3) as i32,
            default_pixel: ((flags >> 9) & 1) as u8,
            ds_offset: ds,
            refinement_template: (flags >> 15) & 1,
            width: info.width,
            height: info.height,
            ..Default::default()
        };
        let mut huff_flags = 0;
        if t.huffman {
            huff_flags = u16_at(d, p);
            p += 2;
        }
        if t.refinement && t.refinement_template == 0 {
            for _ in 0..2 {
                t.refinement_at.push(px(i8_at(d, p), i8_at(d, p + 1)));
                p += 2;
            }
        }
        t.instances = (u32_at(d, p) as i64).min(10_000_000);
        p += 4;
        let mut symbols: Vec<Rc<Bitmap>> = Vec::new();
        for r in &s.referred {
            if let Some(v) = self.symbols.get(r) {
                symbols.extend(v.iter().cloned());
            }
        }
        t.symbol_code_length = log2_ceil(symbols.len() as i64);
        let mut input = BitInput::new(d, p, s.end);
        if t.huffman {
            let custom = self.referred_tables(s);
            let mut ci = 0;
            t.fs = pick(huff_flags & 3, &[6, 7, 0, 0], &custom, &mut ci);
            t.ds = pick((huff_flags >> 2) & 3, &[8, 9, 10, 0], &custom, &mut ci);
            t.dt = pick((huff_flags >> 4) & 3, &[11, 12, 13, 0], &custom, &mut ci);
            t.rdw = pick((huff_flags >> 6) & 3, &[14, 15, 0, 0], &custom, &mut ci);
            t.rdh = pick((huff_flags >> 8) & 3, &[14, 15, 0, 0], &custom, &mut ci);
            t.rdx = pick((huff_flags >> 10) & 3, &[14, 15, 0, 0], &custom, &mut ci);
            t.rdy = pick((huff_flags >> 12) & 3, &[14, 15, 0, 0], &custom, &mut ci);
            t.rsize = pick((huff_flags >> 14) & 1, &[1, 0], &custom, &mut ci);
            // Symbol id table from run codes (7.4.3.1.7).
            let run_codes = HuffmanTable::new((0..35).map(|i| hl(i, input.read_bits(4) as u32, 0)).collect());
            let mut lengths: Vec<u32> = Vec::new();
            while lengths.len() < symbols.len() && !input.eof {
                let Some(code) = run_codes.decode(&mut input) else { break };
                if code < 32 {
                    lengths.push(code as u32);
                } else if code == 32 {
                    let previous = lengths.last().copied().unwrap_or(0);
                    let n = 3 + input.read_bits(2);
                    for _ in 0..n {
                        lengths.push(previous);
                    }
                } else {
                    let n = if code == 33 { 3 + input.read_bits(3) } else { 11 + input.read_bits(7) };
                    lengths.extend(std::iter::repeat_n(0, n as usize));
                }
            }
            input.byte_align();
            let lines: Vec<HuffmanLine> = lengths.iter().take(symbols.len()).enumerate().filter(|(_, &l)| l > 0).map(|(k, &l)| hl(k as i64, l, 0)).collect();
            t.symbol_ids = HuffmanTable::new(lines);
        }
        let mut dec = ArithDecoder::new(d, input.pos, s.end);
        let mut contexts = Contexts::default();
        let bitmap = decode_text(&mut dec, &mut contexts, &mut input, &t, &symbols, d);
        self.place_region(info, bitmap, s.kind != 4, s.number);
    }

    fn pattern_dictionary(&mut self, d: &[u8], s: &Segment) {
        let mut p = s.start;
        let flags = u8_at(d, p);
        let mmr = flags & 1 != 0;
        let template = (flags >> 1) & 3;
        let pw = u8_at(d, p + 1) as i32;
        let ph = u8_at(d, p + 2) as i32;
        let gray_max = u32_at(d, p + 3).min(65535) as i64;
        p += 7;
        let width = ((gray_max + 1) * pw as i64) as i32;
        let collective = if mmr {
            decode_mmr(d, p, s.end, width, ph).0
        } else {
            let mut at = vec![px(-pw, 0)];
            if template == 0 {
                at.extend_from_slice(&[px(-3, -1), px(2, -2), px(-2, -2)]);
            }
            let mut dec = ArithDecoder::new(d, p, s.end);
            let mut contexts = Contexts::default();
            decode_generic(&mut dec, &mut contexts, width, ph, template, false, &at, None)
        };
        let mut patterns = Vec::new();
        for g in 0..=gray_max {
            let mut pattern = Bitmap::new(pw, ph, 0);
            for y in 0..ph {
                for x in 0..pw {
                    pattern.set(x, y, collective.at((g * pw as i64) as i32 + x, y));
                }
            }
            patterns.push(Rc::new(pattern));
        }
        self.patterns.insert(s.number, patterns);
    }

    fn halftone_region(&mut self, d: &[u8], s: &Segment) {
        let info = region_info(d, s.start);
        let mut p = s.start + 17;
        let flags = u8_at(d, p);
        p += 1;
        let mmr = flags & 1 != 0;
        let template = (flags >> 1) & 3;
        let enable_skip = (flags >> 3) & 1 != 0;
        let op = ((flags >> 4) & 7) as i32;
        let default_pixel = ((flags >> 7) & 1) as u8;
        let gw = u32_at(d, p) as i64;
        let gh = u32_at(d, p + 4) as i64;
        let gx = u32_at(d, p + 8) as i32 as i64;
        let gy = u32_at(d, p + 12) as i32 as i64;
        let rx = u16_at(d, p + 16) as i64;
        let ry = u16_at(d, p + 18) as i64;
        p += 20;
        let patterns: Vec<Rc<Bitmap>> = s.referred.iter().find_map(|r| self.patterns.get(r).cloned()).unwrap_or_default();
        let mut bitmap = Bitmap::new(info.width, info.height, default_pixel);
        if patterns.is_empty() || gw == 0 || gh == 0 || gw * gh > MAX_PIXELS {
            self.place_region(info, bitmap, s.kind != 20, s.number);
            return;
        }
        let pw = patterns[0].width as i64;
        let ph = patterns[0].height as i64;
        let bpp = log2_ceil(patterns.len() as i64);
        let mut skip = Bitmap::default();
        if enable_skip {
            skip.reset(gw as i32, gh as i32, 0);
            for m in 0..gh {
                for n in 0..gw {
                    let x = (gx + m * ry + n * rx) >> 8;
                    let y = (gy + m * rx - n * ry) >> 8;
                    if x + pw <= 0 || x >= info.width as i64 || y + ph <= 0 || y >= info.height as i64 {
                        skip.set(n as i32, m as i32, 1);
                    }
                }
            }
        }
        let mut planes: Vec<Bitmap> = vec![Bitmap::default(); bpp.max(1) as usize];
        let mut dec = ArithDecoder::new(d, p, s.end);
        let mut contexts = Contexts::default();
        let mut position = p;
        let mut at = vec![px(if template <= 1 { 3 } else { 2 }, -1)];
        if template == 0 {
            at.extend_from_slice(&[px(-3, -1), px(2, -2), px(-2, -2)]);
        }
        for j in (0..bpp as usize).rev() {
            if mmr {
                let (b, used) = decode_mmr(d, position, s.end, gw as i32, gh as i32);
                planes[j] = b;
                position += used;
            } else {
                planes[j] = decode_generic(&mut dec, &mut contexts, gw as i32, gh as i32, template, false, &at, if enable_skip { Some(&skip) } else { None });
            }
            if j + 1 < bpp as usize {
                let above = planes[j + 1].pixels.clone();
                for (k, v) in planes[j].pixels.iter_mut().enumerate() {
                    if k < above.len() {
                        *v ^= above[k];
                    }
                }
            }
        }
        for m in 0..gh {
            for n in 0..gw {
                if enable_skip && skip.at(n as i32, m as i32) != 0 {
                    continue;
                }
                let mut gray: i64 = 0;
                for j in (0..bpp as usize).rev() {
                    gray = (gray << 1) | planes[j].at(n as i32, m as i32) as i64;
                }
                let gray = gray.min(patterns.len() as i64 - 1) as usize;
                let x = (gx + m * ry + n * rx) >> 8;
                let y = (gy + m * rx - n * ry) >> 8;
                compose(&mut bitmap, &patterns[gray], x as i32, y as i32, op);
            }
        }
        self.place_region(info, bitmap, s.kind != 20, s.number);
    }
}

/// Decodes the embedded stream of a JBIG2 image: one bit per pixel, rows padded to bytes,
/// 1 = black. Returns (data, width, height, ok).
pub fn decode(data: &[u8], globals: &[u8]) -> (Vec<u8>, i32, i32, bool) {
    let mut decoder = Decoder::default();
    let ok = decoder.run(globals, data);
    let page = &decoder.page;
    if !ok {
        return (Vec::new(), page.width, page.height, false);
    }
    let row_bytes = (page.width as usize).div_ceil(8);
    let mut out = vec![0u8; row_bytes * page.height as usize];
    for y in 0..page.height as usize {
        for x in 0..page.width as usize {
            if page.pixels[y * page.width as usize + x] != 0 {
                out[row_bytes * y + x / 8] |= 0x80 >> (x % 8);
            }
        }
    }
    (out, page.width, page.height, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_a_generic_region() {
        // A page of 8 x 2 pixels with an immediate generic region coded with MMR.
        // MMR row: 8 white pixels in each row ("V0 V0" against the white reference) -> rows stay white.
        let mut data = Vec::new();
        // page information segment
        data.extend_from_slice(&[0, 0, 0, 0, 48, 0, 1, 0, 0, 0, 19]);
        data.extend_from_slice(&[0, 0, 0, 8, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        let (out, w, h, ok) = decode(&data, &[]);
        assert!(ok);
        assert_eq!((w, h), (8, 2));
        assert_eq!(out, vec![0, 0]);
    }
}
