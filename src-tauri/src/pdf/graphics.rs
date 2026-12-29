// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Colour spaces, images and shadings of the PDF renderer (ISO 32000-1, 8.6, 8.7.4.5 and 8.9).
// Images and shadings come out as tiny-skia pixmaps (premultiplied RGBA).

#![allow(clippy::needless_range_loop)]

use std::collections::HashMap;
use std::sync::{Arc, OnceLock};

use tiny_skia::Pixmap;

use super::document::Document;
use super::function::{numbers, FunctionSet, MAX_COMPONENTS};
use super::geom::{Matrix, Point};
use super::icc::Icc;
use super::object::Obj;

/// A colour as non-premultiplied RGBA.
pub type Rgba = [u8; 4];

fn clamp01(v: f64) -> f64 {
    if v.is_nan() {
        0.0
    } else {
        v.clamp(0.0, 1.0)
    }
}

fn to8(v: f64) -> u8 {
    (clamp01(v) * 255.0 + 0.5) as u8
}

pub fn premultiply(c: Rgba) -> [u8; 4] {
    let a = c[3] as u32;
    let m = |v: u8| ((v as u32 * a + 127) / 255) as u8;
    [m(c[0]), m(c[1]), m(c[2]), c[3]]
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CsKind {
    Gray,
    Rgb,
    Cmyk,
    Lab,
    Indexed,
    Separation,
    DeviceN,
    Pattern,
}

pub struct ColorSpace {
    pub kind: CsKind,
    pub components: usize,
    /// Indexed, Separation, DeviceN alternate, Pattern underlying space.
    pub base: Option<Arc<ColorSpace>>,
    lookup: Vec<u8>,
    hival: i64,
    tint: FunctionSet,
    none: bool,
    white_point: [f64; 3],
    range: [f64; 4],
    /// the ICC profile of a CMYK space (ICCBased or the output intent), else the simple formula
    icc: Option<Arc<Icc>>,
}

// An ICC profile of the file (read once per stream).
fn profile(doc: &Document, reference: &Obj, stream: &Obj, n: usize) -> Option<Arc<Icc>> {
    let key = reference.as_ref().map(|r| r.num);
    if let Some(k) = key {
        if let Some(cached) = doc.profiles.borrow().get(&k) {
            return cached.clone();
        }
    }
    let icc = if stream.is_stream() { Icc::parse(&doc.stream_data(stream), n).map(Arc::new) } else { None };
    if let Some(k) = key {
        doc.profiles.borrow_mut().insert(k, icc.clone());
    }
    icc
}

// The CMYK profile of the output intent (DestOutputProfile of /OutputIntents), if any.
fn output_profile(doc: &Document) -> Option<Arc<Icc>> {
    if let Some(cached) = doc.profiles.borrow().get(&-1) {
        return cached.clone();
    }
    let intents = doc.get(&doc.catalog(), "OutputIntents");
    let mut found = None;
    if intents.is_array() {
        for i in 0..intents.len().min(8) {
            let intent = doc.resolve(intents.at(i));
            let dest = intent.get("DestOutputProfile");
            let stream = doc.resolve(dest);
            if !stream.is_stream() {
                continue;
            }
            let data = doc.stream_data(&stream);
            if data.get(16..20) == Some(b"CMYK") {
                found = Icc::parse(&data, 4).map(Arc::new);
                if found.is_some() {
                    break;
                }
            }
        }
    }
    doc.profiles.borrow_mut().insert(-1, found.clone());
    found
}

impl ColorSpace {
    fn new(kind: CsKind, components: usize) -> ColorSpace {
        ColorSpace {
            kind,
            components,
            base: None,
            lookup: Vec::new(),
            hival: 0,
            tint: FunctionSet::default(),
            none: false,
            white_point: [0.9505, 1.0, 1.089],
            range: [-100.0, 100.0, -100.0, 100.0],
            icc: None,
        }
    }
    pub fn gray() -> Arc<ColorSpace> {
        static S: OnceLock<Arc<ColorSpace>> = OnceLock::new();
        S.get_or_init(|| Arc::new(ColorSpace::new(CsKind::Gray, 1))).clone()
    }
    pub fn rgb() -> Arc<ColorSpace> {
        static S: OnceLock<Arc<ColorSpace>> = OnceLock::new();
        S.get_or_init(|| Arc::new(ColorSpace::new(CsKind::Rgb, 3))).clone()
    }
    pub fn cmyk() -> Arc<ColorSpace> {
        static S: OnceLock<Arc<ColorSpace>> = OnceLock::new();
        S.get_or_init(|| Arc::new(ColorSpace::new(CsKind::Cmyk, 4))).clone()
    }

    /// DeviceCMYK: with the CMYK profile of the output intent of the file (PDF/A, PDF/X), if any.
    pub fn device_cmyk(doc: &Document) -> Arc<ColorSpace> {
        match output_profile(doc) {
            Some(icc) => {
                let mut s = ColorSpace::new(CsKind::Cmyk, 4);
                s.icc = Some(icc);
                Arc::new(s)
            }
            None => Self::cmyk(),
        }
    }

    pub fn load(doc: &Document, input: &Obj, resources: &Obj) -> Option<Arc<ColorSpace>> {
        Self::load_depth(doc, input, resources, 0)
    }

    fn load_depth(doc: &Document, input: &Obj, resources: &Obj, depth: usize) -> Option<Arc<ColorSpace>> {
        let object = doc.resolve(input);
        if depth > 8 {
            return Some(Self::gray());
        }
        if object.is_name() {
            return match object.name_str() {
                "DeviceGray" | "G" | "CalGray" => Some(Self::gray()),
                "DeviceRGB" | "RGB" | "CalRGB" => Some(Self::rgb()),
                "DeviceCMYK" | "CMYK" => Some(Self::device_cmyk(doc)),
                "Pattern" => Some(Arc::new(ColorSpace::new(CsKind::Pattern, 0))),
                name => {
                    let named = doc.get(&doc.get(resources, "ColorSpace"), name);
                    if named.is_null() {
                        None
                    } else {
                        Self::load_depth(doc, &named, resources, depth + 1)
                    }
                }
            };
        }
        if !object.is_array() || object.is_empty() {
            return None;
        }
        let family = doc.resolve(object.at(0));
        match family.name_str() {
            "DeviceGray" | "CalGray" | "G" => Some(Self::gray()),
            "DeviceRGB" | "CalRGB" | "RGB" => Some(Self::rgb()),
            "DeviceCMYK" | "CMYK" => Some(Self::device_cmyk(doc)),
            "Lab" => {
                let dict = doc.resolve(object.at(1));
                let mut s = ColorSpace::new(CsKind::Lab, 3);
                let white = numbers(doc, dict.get("WhitePoint"));
                if white.len() >= 3 {
                    s.white_point.copy_from_slice(&white[..3]);
                }
                let range = numbers(doc, dict.get("Range"));
                if range.len() >= 4 {
                    s.range.copy_from_slice(&range[..4]);
                }
                Some(Arc::new(s))
            }
            "ICCBased" => {
                let stream = doc.resolve(object.at(1));
                // a CMYK profile converts the colours; grey and RGB profiles are close enough to sRGB
                if doc.get(&stream, "N").as_int(3) == 4 {
                    if let Some(icc) = profile(doc, object.at(1), &stream, 4) {
                        let mut s = ColorSpace::new(CsKind::Cmyk, 4);
                        s.icc = Some(icc);
                        return Some(Arc::new(s));
                    }
                }
                let alternate = doc.get(&stream, "Alternate");
                if !alternate.is_null() {
                    if let Some(a) = Self::load_depth(doc, &alternate, resources, depth + 1) {
                        return Some(a);
                    }
                }
                Some(match doc.get(&stream, "N").as_int(3) {
                    1 => Self::gray(),
                    4 => Self::cmyk(),
                    _ => Self::rgb(),
                })
            }
            "Indexed" | "I" => {
                let mut s = ColorSpace::new(CsKind::Indexed, 1);
                s.base = Some(Self::load_depth(doc, object.at(1), resources, depth + 1).unwrap_or_else(Self::rgb));
                s.hival = doc.resolve(object.at(2)).as_int(0).clamp(0, 255);
                let lookup = doc.resolve(object.at(3));
                s.lookup = if lookup.is_stream() { doc.stream_data(&lookup) } else { lookup.bytes().to_vec() };
                Some(Arc::new(s))
            }
            f @ ("Separation" | "DeviceN") => {
                let separation = f == "Separation";
                let names = doc.resolve(object.at(1));
                let mut s = ColorSpace::new(
                    if separation { CsKind::Separation } else { CsKind::DeviceN },
                    if separation { 1 } else { names.len().clamp(1, MAX_COMPONENTS) },
                );
                let all_none = names.is_array() && !names.is_empty() && (0..names.len()).all(|i| doc.resolve(names.at(i)).is_name_of("None"));
                s.none = names.is_name_of("None") || all_none;
                if names.is_name_of("All") {
                    // The tint applies to all colourants: shown as grey (tint 1 = black).
                    s.base = Some(Self::gray());
                    return Some(Arc::new(s));
                }
                s.base = Some(Self::load_depth(doc, object.at(2), resources, depth + 1).unwrap_or_else(Self::gray));
                s.tint = FunctionSet::load(doc, object.at(3));
                Some(Arc::new(s))
            }
            "Pattern" => {
                let mut s = ColorSpace::new(CsKind::Pattern, 0);
                if object.len() > 1 {
                    s.base = Self::load_depth(doc, object.at(1), resources, depth + 1);
                }
                Some(Arc::new(s))
            }
            _ => None,
        }
    }

    /// The initial colour (ISO 32000-1, 8.6.5).
    pub fn initial_color(&self) -> Vec<f64> {
        match self.kind {
            CsKind::Cmyk => vec![0.0, 0.0, 0.0, 1.0],
            CsKind::Lab => vec![0.0, 0f64.clamp(self.range[0], self.range[1].max(self.range[0])), 0f64.clamp(self.range[2], self.range[3].max(self.range[2]))],
            CsKind::Separation | CsKind::DeviceN => vec![1.0; self.components],
            CsKind::Pattern => Vec::new(),
            _ => vec![0.0; self.components.max(1)],
        }
    }

    /// The default decode array for images with the given bits per component.
    pub fn default_decode(&self, bits: u32) -> Vec<f64> {
        if self.kind == CsKind::Indexed {
            return vec![0.0, ((1u64 << bits) - 1) as f64];
        }
        let mut d = Vec::new();
        for i in 0..self.components {
            if self.kind == CsKind::Lab && i > 0 {
                d.push(self.range[(i - 1) * 2]);
                d.push(self.range[(i - 1) * 2 + 1]);
            } else if self.kind == CsKind::Lab {
                d.extend_from_slice(&[0.0, 100.0]);
            } else {
                d.extend_from_slice(&[0.0, 1.0]);
            }
        }
        d
    }

    pub fn to_rgb(&self, c: &[f64]) -> Rgba {
        let at = |i: usize| c.get(i).copied().unwrap_or(0.0);
        match self.kind {
            CsKind::Gray => {
                let v = to8(at(0));
                [v, v, v, 255]
            }
            CsKind::Rgb => [to8(at(0)), to8(at(1)), to8(at(2)), 255],
            CsKind::Cmyk => {
                if let Some(icc) = &self.icc {
                    let [r, g, b] = icc.to_srgb(&[at(0), at(1), at(2), at(3)]);
                    return [to8(r), to8(g), to8(b), 255];
                }
                let k = clamp01(at(3));
                [to8((1.0 - clamp01(at(0))) * (1.0 - k)), to8((1.0 - clamp01(at(1))) * (1.0 - k)), to8((1.0 - clamp01(at(2))) * (1.0 - k)), 255]
            }
            CsKind::Lab => {
                let l = at(0).clamp(0.0, 100.0);
                let a = at(1).clamp(self.range[0], self.range[1].max(self.range[0]));
                let b = at(2).clamp(self.range[2], self.range[3].max(self.range[2]));
                let m = (l + 16.0) / 116.0;
                let ll = m + a / 500.0;
                let n = m - b / 200.0;
                let g = |x: f64| if x >= 6.0 / 29.0 { x * x * x } else { 108.0 / 841.0 * (x - 4.0 / 29.0) };
                let x = self.white_point[0] * g(ll);
                let y = self.white_point[1] * g(m);
                let z = self.white_point[2] * g(n);
                let gamma = |v: f64| {
                    let v = clamp01(v);
                    if v <= 0.0031308 {
                        12.92 * v
                    } else {
                        1.055 * v.powf(1.0 / 2.4) - 0.055
                    }
                };
                [
                    to8(gamma(3.2406 * x - 1.5372 * y - 0.4986 * z)),
                    to8(gamma(-0.9689 * x + 1.8758 * y + 0.0415 * z)),
                    to8(gamma(0.0557 * x - 0.2040 * y + 1.0570 * z)),
                    255,
                ]
            }
            CsKind::Indexed => {
                let Some(base) = &self.base else { return [0, 0, 0, 255] };
                let index = (at(0).round() as i64).clamp(0, self.hival) as usize;
                let n = base.components.min(MAX_COMPONENTS);
                let mut values = [0f64; MAX_COMPONENTS];
                for (i, v) in values.iter_mut().enumerate().take(n) {
                    *v = self.lookup.get(index * n + i).map(|&b| b as f64 / 255.0).unwrap_or(0.0);
                }
                if base.kind == CsKind::Lab {
                    values[0] *= 100.0;
                    values[1] = base.range[0] + values[1] * (base.range[1] - base.range[0]);
                    values[2] = base.range[2] + values[2] * (base.range[3] - base.range[2]);
                }
                base.to_rgb(&values[..n])
            }
            CsKind::Separation | CsKind::DeviceN => {
                if self.none {
                    return [0, 0, 0, 0];
                }
                let Some(base) = &self.base else { return [0, 0, 0, 255] };
                if self.tint.is_empty() {
                    let v = to8(1.0 - clamp01(at(0)));
                    return [v, v, v, 255];
                }
                let mut out = [0f64; MAX_COMPONENTS];
                let n = base.components.clamp(1, MAX_COMPONENTS);
                self.tint.evaluate(&c[..c.len().min(self.components)], &mut out[..n]);
                base.to_rgb(&out[..n])
            }
            CsKind::Pattern => [0, 0, 0, 255],
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Images

struct SampleReader<'a> {
    data: &'a [u8],
    bits: u32,
    pos: usize,
}

impl SampleReader<'_> {
    fn set_row(&mut self, byte_offset: usize) {
        self.pos = byte_offset * 8;
    }
    fn next(&mut self) -> u32 {
        match self.bits {
            8 => {
                let p = self.pos / 8;
                self.pos += 8;
                self.data.get(p).copied().unwrap_or(0) as u32
            }
            16 => {
                let p = self.pos / 8;
                self.pos += 16;
                if p + 1 < self.data.len() {
                    (self.data[p] as u32) << 8 | self.data[p + 1] as u32
                } else {
                    0
                }
            }
            _ => {
                let mut v = 0;
                for _ in 0..self.bits {
                    let p = self.pos / 8;
                    let bit = self.data.get(p).map(|&b| (b >> (7 - self.pos % 8)) & 1).unwrap_or(0);
                    v = (v << 1) | bit as u32;
                    self.pos += 1;
                }
                v
            }
        }
    }
}

/// An 8-bit single channel image.
struct Gray8 {
    width: usize,
    height: usize,
    data: Vec<u8>,
}

/// Resamples interleaved 8-bit pixels (channels per pixel) to another size (bilinear).
fn resample(data: &[u8], w: usize, h: usize, channels: usize, nw: usize, nh: usize) -> Vec<u8> {
    if w == nw && h == nh {
        return data.to_vec();
    }
    let mut out = vec![0u8; nw * nh * channels];
    if w == 0 || h == 0 {
        return out;
    }
    for y in 0..nh {
        let sy = ((y as f64 + 0.5) * h as f64 / nh as f64 - 0.5).clamp(0.0, (h - 1) as f64);
        let y0 = sy.floor() as usize;
        let y1 = (y0 + 1).min(h - 1);
        let fy = sy - y0 as f64;
        for x in 0..nw {
            let sx = ((x as f64 + 0.5) * w as f64 / nw as f64 - 0.5).clamp(0.0, (w - 1) as f64);
            let x0 = sx.floor() as usize;
            let x1 = (x0 + 1).min(w - 1);
            let fx = sx - x0 as f64;
            for c in 0..channels {
                let p = |xx: usize, yy: usize| data.get((yy * w + xx) * channels + c).copied().unwrap_or(0) as f64;
                let v = (p(x0, y0) * (1.0 - fx) + p(x1, y0) * fx) * (1.0 - fy) + (p(x0, y1) * (1.0 - fx) + p(x1, y1) * fx) * fy;
                out[(y * nw + x) * channels + c] = (v + 0.5) as u8;
            }
        }
    }
    out
}

/// A decoded JPEG or JPEG 2000 image: interleaved 8-bit samples.
pub struct RasterImage {
    pub width: usize,
    pub height: usize,
    /// 1 (grey), 3 (RGB) or 4 (CMYK, not inverted).
    pub channels: usize,
    pub data: Vec<u8>,
}

fn adobe_transform(data: &[u8]) -> Option<u8> {
    let mut p = 2;
    while p + 4 <= data.len() {
        if data[p] != 0xFF {
            return None;
        }
        let marker = data[p + 1];
        if marker == 0xDA || marker == 0xD9 {
            return None;
        }
        let length = (data[p + 2] as usize) << 8 | data[p + 3] as usize;
        if marker == 0xEE && length >= 12 && data.get(p + 4..p + 9) == Some(b"Adobe") {
            return data.get(p + 15).copied();
        }
        p += 2 + length;
    }
    None
}

pub fn decode_jpeg(data: &[u8]) -> Option<RasterImage> {
    use zune_jpeg::zune_core::bytestream::ZCursor;
    use zune_jpeg::zune_core::colorspace::ColorSpace as ZCs;
    use zune_jpeg::zune_core::options::DecoderOptions;
    let mut probe = zune_jpeg::JpegDecoder::new(ZCursor::new(data));
    probe.decode_headers().ok()?;
    let input = probe.input_colorspace()?;
    let (out_cs, channels) = match input {
        ZCs::Luma => (ZCs::Luma, 1),
        ZCs::CMYK | ZCs::YCCK => (ZCs::CMYK, 4),
        _ => (ZCs::RGB, 3),
    };
    let options = DecoderOptions::default().jpeg_set_out_colorspace(out_cs).set_strict_mode(false).set_max_width(1 << 16).set_max_height(1 << 16);
    let mut decoder = zune_jpeg::JpegDecoder::new_with_options(ZCursor::new(data), options);
    let mut pixels = decoder.decode().ok()?;
    let info = decoder.info()?;
    if channels == 4 {
        // Adobe stores CMYK (and YCCK, whose conversion yields inverted C, M and Y) inverted.
        if adobe_transform(data).is_some() {
            pixels.iter_mut().for_each(|v| *v = 255 - *v);
        }
    }
    let (width, height) = (info.width as usize, info.height as usize);
    if pixels.len() < width * height * channels {
        return None;
    }
    Some(RasterImage { width, height, channels, data: pixels })
}

pub fn decode_jpx(data: &[u8]) -> Option<RasterImage> {
    let settings = hayro_jpeg2000::DecodeSettings { resolve_palette_indices: true, strict: false, target_resolution: None, cancel: None };
    let image = hayro_jpeg2000::Image::new(data, &settings).ok()?;
    let (width, height) = (image.width() as usize, image.height() as usize);
    if width * height > 64 * 1024 * 1024 {
        return None;
    }
    let has_alpha = image.has_alpha();
    let color_channels = image.color_space().num_channels() as usize;
    let mut ctx = hayro_jpeg2000::DecoderContext::default();
    let decoded = image.decode(&mut ctx).ok()?;
    let bytes = decoded.data_u8().ok()?;
    let total = color_channels + has_alpha as usize;
    if total == 0 || bytes.len() < width * height * total {
        return None;
    }
    let channels = match color_channels {
        1 | 2 => 1,
        4 => 4,
        _ => 3,
    };
    let mut out = Vec::with_capacity(width * height * channels);
    for px in bytes.chunks_exact(total).take(width * height) {
        out.extend_from_slice(&px[..channels.min(px.len())]);
    }
    Some(RasterImage { width, height, channels, data: out })
}

fn image_entry(doc: &Document, image: &Obj, full: &str, abbreviation: &str, inline: bool) -> Obj {
    let v = doc.get(image, full);
    if v.is_null() && inline && !abbreviation.is_empty() {
        return doc.get(image, abbreviation);
    }
    v
}

/// Decodes a (soft) mask image to 8-bit alpha of the given size.
fn decode_alpha(doc: &Document, mask: &Obj, width: usize, height: usize, stencil: bool) -> Option<Gray8> {
    let w = doc.get(mask, "Width").as_int(0);
    let h = doc.get(mask, "Height").as_int(0);
    if w <= 0 || h <= 0 || w * h > 64 * 1024 * 1024 {
        return None;
    }
    let (w, h) = (w as usize, h as usize);
    let decoded = doc.decode_stream(mask);
    let mut alpha = vec![0u8; w * h];
    if !decoded.image_filter.is_empty() {
        let raster = if decoded.image_filter == "JPXDecode" { decode_jpx(&decoded.data) } else { decode_jpeg(&decoded.data) }?;
        let grey: Vec<u8> = raster.data.chunks_exact(raster.channels).map(|p| p[0]).collect();
        alpha = resample(&grey, raster.width, raster.height, 1, w, h);
    } else {
        let bits = if stencil { 1 } else { doc.get(mask, "BitsPerComponent").as_int(8) as u32 };
        if ![1, 2, 4, 8, 16].contains(&bits) {
            return None;
        }
        let decode = numbers(doc, mask.get("Decode"));
        let (d0, d1) = if decode.len() >= 2 { (decode[0], decode[1]) } else { (0.0, 1.0) };
        let row_bytes = (w * bits as usize).div_ceil(8);
        let max_value = ((1u32 << bits) - 1) as f64;
        let mut reader = SampleReader { data: &decoded.data, bits, pos: 0 };
        for y in 0..h {
            reader.set_row(row_bytes * y);
            for x in 0..w {
                let v = d0 + reader.next() as f64 / max_value * (d1 - d0);
                // Stencil masks: sample 1 (after decoding) masks out.
                let a = if stencil {
                    if v >= 0.5 {
                        0.0
                    } else {
                        1.0
                    }
                } else {
                    clamp01(v)
                };
                alpha[y * w + x] = (a * 255.0 + 0.5) as u8;
            }
        }
    }
    let data = resample(&alpha, w, h, 1, width, height);
    Some(Gray8 { width, height, data })
}

/// A decoded image, ready to be drawn.
pub struct DecodedImage {
    pub pixmap: Pixmap,
    /// Stencil mask: painted with the fill colour.
    pub is_mask: bool,
}

/// Decodes an image XObject or inline image; fill is used for image masks.
pub fn decode_image(doc: &Document, image: &Obj, resources: &Obj, fill: Rgba, inline: bool, max_pixels: usize) -> Option<DecodedImage> {
    let width = image_entry(doc, image, "Width", "W", inline).as_int(0);
    let height = image_entry(doc, image, "Height", "H", inline).as_int(0);
    if width <= 0 || height <= 0 || (width * height) as usize > max_pixels {
        return None;
    }
    let (width, height) = (width as usize, height as usize);
    let image_mask = image_entry(doc, image, "ImageMask", "IM", inline).as_bool(false);
    let bits = image_entry(doc, image, "BitsPerComponent", "BPC", inline).as_int(if image_mask { 1 } else { 8 }) as u32;
    let decode_array = numbers(doc, &image_entry(doc, image, "Decode", "D", inline));
    let decoded = doc.decode_stream(image);
    let mut pixmap = Pixmap::new(width as u32, height as u32)?;

    if image_mask {
        let inverted = decode_array.len() >= 2 && decode_array[0] > decode_array[1];
        let row_bytes = width.div_ceil(8);
        let color = premultiply(fill);
        let out = pixmap.data_mut();
        for y in 0..height {
            for x in 0..width {
                let p = row_bytes * y + x / 8;
                let bit = decoded.data.get(p).map(|&b| (b >> (7 - x % 8)) & 1).unwrap_or(1);
                if (bit == 0) != inverted {
                    out[(y * width + x) * 4..(y * width + x) * 4 + 4].copy_from_slice(&color);
                }
            }
        }
        return Some(DecodedImage { pixmap, is_mask: true });
    }

    let cs_object = image_entry(doc, image, "ColorSpace", "CS", inline);
    let mut space = if cs_object.is_null() { None } else { ColorSpace::load(doc, &cs_object, resources) };
    let mut rgba = vec![0u8; width * height * 4];

    if decoded.image_filter == "DCTDecode" || decoded.image_filter == "JPXDecode" {
        let raster = if decoded.image_filter == "DCTDecode" { decode_jpeg(&decoded.data) } else { decode_jpx(&decoded.data) }?;
        if space.is_none() {
            space = Some(match raster.channels {
                1 => ColorSpace::gray(),
                4 => ColorSpace::cmyk(),
                _ => ColorSpace::rgb(),
            });
        }
        let cs = space.clone().unwrap_or_else(ColorSpace::rgb);
        // Decode [1 0 ...] inverts the samples; for CMYK JPEGs it accompanies the inverted
        // storage of Adobe JPEGs, which decode_jpeg already undoes.
        let invert = raster.channels != 4 && decode_array.len() >= 2 && decode_array[0] > decode_array[1];
        let mut cache: HashMap<u32, Rgba> = HashMap::new();
        let mut converted = vec![0u8; raster.width * raster.height * 4];
        for (i, px) in raster.data.chunks_exact(raster.channels).enumerate() {
            let c: Rgba = match (raster.channels, cs.kind) {
                (3, _) => {
                    let v = |b: u8| if invert { 255 - b } else { b };
                    [v(px[0]), v(px[1]), v(px[2]), 255]
                }
                (1, CsKind::Gray | CsKind::Rgb | CsKind::Cmyk) => {
                    let v = if invert { 255 - px[0] } else { px[0] };
                    [v, v, v, 255]
                }
                _ => {
                    let key = px.iter().fold(0u32, |k, &b| (k << 8) | b as u32);
                    *cache.entry(key).or_insert_with(|| {
                        let comps: Vec<f64> = px
                            .iter()
                            .map(|&b| {
                                let b = if invert { 255 - b } else { b };
                                if cs.kind == CsKind::Indexed {
                                    b as f64
                                } else {
                                    b as f64 / 255.0
                                }
                            })
                            .collect();
                        if raster.channels == 4 && cs.components != 4 {
                            ColorSpace::cmyk().to_rgb(&comps)
                        } else {
                            cs.to_rgb(&comps)
                        }
                    })
                }
            };
            converted[i * 4..i * 4 + 4].copy_from_slice(&premultiply(c));
        }
        rgba = resample(&converted, raster.width, raster.height, 4, width, height);
    } else {
        if !decoded.ok && decoded.data.is_empty() {
            return None;
        }
        let cs = space.clone().unwrap_or_else(ColorSpace::gray);
        space = Some(cs.clone());
        if ![1, 2, 4, 8, 16].contains(&bits) {
            return None;
        }
        let n = cs.components.clamp(1, MAX_COMPONENTS);
        let mut decode = decode_array.clone();
        if decode.len() < 2 * n {
            decode = cs.default_decode(bits);
        }
        while decode.len() < 2 * n {
            decode.extend_from_slice(&[0.0, 1.0]);
        }
        let max_value = ((1u64 << bits) - 1) as f64;
        let row_bytes = (width * n * bits as usize).div_ceil(8);
        let mask_object = image_entry(doc, image, "Mask", "", inline);
        let color_key = if mask_object.is_array() { numbers(doc, &mask_object) } else { Vec::new() };
        let use_key = color_key.len() >= 2 * n;
        let fast_rgb8 = bits == 8 && cs.kind == CsKind::Rgb && decode[..6] == [0.0, 1.0, 0.0, 1.0, 0.0, 1.0];
        let lookup: Vec<[u8; 4]> = if n == 1 && bits <= 8 {
            (0..(1u32 << bits)).map(|v| premultiply(cs.to_rgb(&[decode[0] + v as f64 * (decode[1] - decode[0]) / max_value]))).collect()
        } else {
            Vec::new()
        };
        let mut cache: HashMap<u64, [u8; 4]> = HashMap::new();
        let mut reader = SampleReader { data: &decoded.data, bits, pos: 0 };
        let mut raw = [0u32; MAX_COMPONENTS];
        let mut comps = [0f64; MAX_COMPONENTS];
        let d = &decoded.data;
        for y in 0..height {
            reader.set_row(row_bytes * y);
            for x in 0..width {
                let o = (y * width + x) * 4;
                if fast_rgb8 && !use_key {
                    let q = row_bytes * y + x * 3;
                    if q + 2 < d.len() {
                        rgba[o..o + 4].copy_from_slice(&[d[q], d[q + 1], d[q + 2], 255]);
                    } else {
                        rgba[o..o + 4].copy_from_slice(&[0, 0, 0, 255]);
                    }
                    continue;
                }
                for r in raw.iter_mut().take(n) {
                    *r = reader.next();
                }
                let px = if !lookup.is_empty() {
                    lookup[(raw[0] as usize).min(lookup.len() - 1)]
                } else {
                    let cacheable = n <= 4 && bits <= 8;
                    let key = raw[..n].iter().fold(0u64, |k, &v| (k << 8) | v as u64);
                    match cacheable.then(|| cache.get(&key).copied()).flatten() {
                        Some(c) => c,
                        None => {
                            for c in 0..n {
                                comps[c] = decode[2 * c] + raw[c] as f64 * (decode[2 * c + 1] - decode[2 * c]) / max_value;
                            }
                            let c = premultiply(cs.to_rgb(&comps[..n]));
                            if cacheable && cache.len() < 65536 {
                                cache.insert(key, c);
                            }
                            c
                        }
                    }
                };
                let masked = use_key && (0..n).all(|c| raw[c] as f64 >= color_key[2 * c] && raw[c] as f64 <= color_key[2 * c + 1]);
                rgba[o..o + 4].copy_from_slice(if masked { &[0, 0, 0, 0] } else { &px });
            }
        }
    }

    // Soft mask or stencil mask stream.
    let smask = doc.get(image, "SMask");
    let alpha = if smask.is_stream() {
        let alpha = decode_alpha(doc, &smask, width, height, false);
        // Matte: the colours were pre-blended with the matte colour.
        let matte = numbers(doc, smask.get("Matte"));
        if let (Some(a), Some(cs)) = (&alpha, &space) {
            if matte.len() >= cs.components.max(1) {
                let m = cs.to_rgb(&matte);
                for (i, &av) in a.data.iter().enumerate() {
                    if av == 0 {
                        continue;
                    }
                    let f = 255.0 / av as f64;
                    for c in 0..3 {
                        let v = rgba[i * 4 + c] as f64;
                        rgba[i * 4 + c] = (m[c] as f64 + (v - m[c] as f64) * f).round().clamp(0.0, 255.0) as u8;
                    }
                }
            }
        }
        alpha
    } else {
        let mask = doc.get(image, "Mask");
        if mask.is_stream() {
            decode_alpha(doc, &mask, width, height, true)
        } else {
            None
        }
    };
    if let Some(a) = alpha {
        debug_assert_eq!((a.width, a.height), (width, height));
        for (i, &av) in a.data.iter().enumerate() {
            let px = &mut rgba[i * 4..i * 4 + 4];
            for v in px.iter_mut() {
                *v = ((*v as u32 * av as u32 + 127) / 255) as u8;
            }
        }
    }
    pixmap.data_mut().copy_from_slice(&rgba);
    Some(DecodedImage { pixmap, is_mask: false })
}

// ---------------------------------------------------------------------------------------------
// Shadings

struct BitStream<'a> {
    data: &'a [u8],
    pos: usize,
}

impl BitStream<'_> {
    fn at_end(&self) -> bool {
        self.pos >= self.data.len() * 8
    }
    fn read(&mut self, bits: u32) -> u64 {
        let mut v = 0u64;
        for _ in 0..bits {
            let p = self.pos / 8;
            let bit = self.data.get(p).map(|&b| (b >> (7 - self.pos % 8)) & 1).unwrap_or(0);
            v = (v << 1) | bit as u64;
            self.pos += 1;
        }
        v
    }
}

#[derive(Clone, Copy)]
struct Vertex {
    point: Point,
    color: [f64; MAX_COMPONENTS],
}

impl Default for Vertex {
    fn default() -> Self {
        Vertex { point: Point::default(), color: [0.0; MAX_COMPONENTS] }
    }
}

struct ShadingContext<'a> {
    space: Arc<ColorSpace>,
    function: FunctionSet,
    components: usize,
    image: &'a mut [u8],
    width: i64,
    height: i64,
    origin: (i64, i64),
}

impl ShadingContext<'_> {
    fn rgb(&self, c: &[f64]) -> Rgba {
        if !self.function.is_empty() {
            let mut out = [0f64; MAX_COMPONENTS];
            let n = self.space.components.max(1);
            self.function.evaluate(&c[..1], &mut out[..n]);
            return self.space.to_rgb(&out[..n]);
        }
        self.space.to_rgb(c)
    }

    /// A Gouraud-shaded triangle.
    fn triangle(&mut self, a: &Vertex, b: &Vertex, c: &Vertex) {
        let (ap, bp, cp) = (a.point, b.point, c.point);
        let x0 = ap.x.min(bp.x).min(cp.x);
        let x1 = ap.x.max(bp.x).max(cp.x);
        let y0 = ap.y.min(bp.y).min(cp.y);
        let y1 = ap.y.max(bp.y).max(cp.y);
        if !(x0.is_finite() && x1.is_finite() && y0.is_finite() && y1.is_finite()) {
            return;
        }
        let ix0 = (x0.floor() as i64 - self.origin.0).max(0);
        let ix1 = (x1.ceil() as i64 - self.origin.0).min(self.width - 1);
        let iy0 = (y0.floor() as i64 - self.origin.1).max(0);
        let iy1 = (y1.ceil() as i64 - self.origin.1).min(self.height - 1);
        let det = (bp.y - cp.y) * (ap.x - cp.x) + (cp.x - bp.x) * (ap.y - cp.y);
        if det.abs() < 1e-12 || ix0 > ix1 || iy0 > iy1 {
            return;
        }
        let eps = -1e-6;
        let mut comps = [0f64; MAX_COMPONENTS];
        for y in iy0..=iy1 {
            let py = (y + self.origin.1) as f64 + 0.5;
            for x in ix0..=ix1 {
                let px = (x + self.origin.0) as f64 + 0.5;
                let l1 = ((bp.y - cp.y) * (px - cp.x) + (cp.x - bp.x) * (py - cp.y)) / det;
                let l2 = ((cp.y - ap.y) * (px - cp.x) + (ap.x - cp.x) * (py - cp.y)) / det;
                let l3 = 1.0 - l1 - l2;
                if l1 < eps || l2 < eps || l3 < eps {
                    continue;
                }
                for k in 0..self.components {
                    comps[k] = l1 * a.color[k] + l2 * b.color[k] + l3 * c.color[k];
                }
                let color = premultiply(self.rgb(&comps[..self.components]));
                let o = ((y * self.width + x) * 4) as usize;
                self.image[o..o + 4].copy_from_slice(&color);
            }
        }
    }
}

fn tensor_point(p: &[[Point; 4]; 4], u: f64, v: f64) -> Point {
    let bernstein = |i: usize, t: f64| {
        let s = 1.0 - t;
        match i {
            0 => s * s * s,
            1 => 3.0 * t * s * s,
            2 => 3.0 * t * t * s,
            _ => t * t * t,
        }
    };
    let mut r = Point::default();
    for (i, row) in p.iter().enumerate() {
        let bu = bernstein(i, u);
        for (j, q) in row.iter().enumerate() {
            let w = bu * bernstein(j, v);
            r.x += q.x * w;
            r.y += q.y * w;
        }
    }
    r
}

fn draw_patch(ctx: &mut ShadingContext, p: &[[Point; 4]; 4], colors: &[[f64; MAX_COMPONENTS]; 4], steps: usize) {
    // colors: c00, c03, c33, c30 (u, v).
    let mut grid = vec![Vertex::default(); (steps + 1) * (steps + 1)];
    for i in 0..=steps {
        let u = i as f64 / steps as f64;
        for j in 0..=steps {
            let v = j as f64 / steps as f64;
            let vertex = &mut grid[i * (steps + 1) + j];
            vertex.point = tensor_point(p, u, v);
            for k in 0..ctx.components {
                vertex.color[k] = (1.0 - u) * (1.0 - v) * colors[0][k] + (1.0 - u) * v * colors[1][k] + u * v * colors[2][k] + u * (1.0 - v) * colors[3][k];
            }
        }
    }
    for i in 0..steps {
        for j in 0..steps {
            let a = grid[i * (steps + 1) + j];
            let b = grid[(i + 1) * (steps + 1) + j];
            let c = grid[(i + 1) * (steps + 1) + j + 1];
            let d = grid[i * (steps + 1) + j + 1];
            ctx.triangle(&a, &b, &c);
            ctx.triangle(&a, &c, &d);
        }
    }
}

/// Renders a shading into a device area (pixel rectangle x, y, w, h). ctm maps shading space to
/// device space. Pixels outside the shading stay transparent.
pub fn render_shading(doc: &Document, shading: &Obj, ctm: &Matrix, area: (i64, i64, i64, i64), use_background: bool) -> Option<Pixmap> {
    let shading = doc.resolve(shading);
    let (ax, ay, aw, ah) = area;
    if !shading.is_dict() || aw <= 0 || ah <= 0 || aw * ah > 64 * 1024 * 1024 {
        return None;
    }
    let kind = doc.get(&shading, "ShadingType").as_int(0);
    let space = ColorSpace::load(doc, shading.get("ColorSpace"), &Obj::Null)?;
    if space.kind == CsKind::Pattern {
        return None;
    }
    let function = FunctionSet::load(doc, shading.get("Function"));
    let components = if function.is_empty() { space.components.clamp(1, MAX_COMPONENTS) } else { 1 };
    let mut pixmap = Pixmap::new(aw as u32, ah as u32)?;
    if use_background {
        let background = numbers(doc, shading.get("Background"));
        if background.len() >= space.components {
            let c = premultiply(space.to_rgb(&background));
            for px in pixmap.data_mut().chunks_exact_mut(4) {
                px.copy_from_slice(&c);
            }
        }
    }
    let inverse = ctm.invert()?;
    let mut ctx = ShadingContext { space: space.clone(), function, components, image: pixmap.data_mut(), width: aw, height: ah, origin: (ax, ay) };

    match kind {
        1 => {
            let mut domain = numbers(doc, shading.get("Domain"));
            if domain.len() < 4 {
                domain = vec![0.0, 1.0, 0.0, 1.0];
            }
            let m = numbers(doc, shading.get("Matrix"));
            let matrix = if m.len() >= 6 { Matrix::new(m[0], m[1], m[2], m[3], m[4], m[5]) } else { Matrix::IDENTITY };
            let to_domain = matrix.then(ctm).invert()?;
            let mut comps = [0f64; MAX_COMPONENTS];
            for y in 0..ah {
                for x in 0..aw {
                    let p = to_domain.apply((x + ax) as f64 + 0.5, (y + ay) as f64 + 0.5);
                    if p.x < domain[0] || p.x > domain[1] || p.y < domain[2] || p.y > domain[3] {
                        continue;
                    }
                    let n = ctx.function.evaluate(&[p.x, p.y], &mut comps);
                    if n > 0 {
                        let c = premultiply(space.to_rgb(&comps[..n]));
                        let o = ((y * aw + x) * 4) as usize;
                        ctx.image[o..o + 4].copy_from_slice(&c);
                    }
                }
            }
        }
        2 | 3 => {
            let coords = numbers(doc, shading.get("Coords"));
            let mut domain = numbers(doc, shading.get("Domain"));
            if domain.len() < 2 {
                domain = vec![0.0, 1.0];
            }
            let extend = doc.get(&shading, "Extend");
            let extend0 = doc.resolve(extend.at(0)).as_bool(false);
            let extend1 = doc.resolve(extend.at(1)).as_bool(false);
            if (kind == 2 && coords.len() < 4) || (kind == 3 && coords.len() < 6) {
                return Some(pixmap);
            }
            const SAMPLES: usize = 1024;
            let samples: Vec<[u8; 4]> = (0..=SAMPLES)
                .map(|i| {
                    let t = domain[0] + (domain[1] - domain[0]) * i as f64 / SAMPLES as f64;
                    let mut comps = [0f64; MAX_COMPONENTS];
                    let n = if ctx.function.is_empty() { space.components } else { ctx.function.evaluate(&[t], &mut comps) };
                    premultiply(space.to_rgb(&comps[..n.max(space.components).min(MAX_COMPONENTS)]))
                })
                .collect();
            for y in 0..ah {
                for x in 0..aw {
                    let p = inverse.apply((x + ax) as f64 + 0.5, (y + ay) as f64 + 0.5);
                    let mut s;
                    if kind == 2 {
                        let dx = coords[2] - coords[0];
                        let dy = coords[3] - coords[1];
                        let len = dx * dx + dy * dy;
                        s = if len > 0.0 { ((p.x - coords[0]) * dx + (p.y - coords[1]) * dy) / len } else { 0.0 };
                    } else {
                        let cdx = coords[3] - coords[0];
                        let cdy = coords[4] - coords[1];
                        let dr = coords[5] - coords[2];
                        let pdx = p.x - coords[0];
                        let pdy = p.y - coords[1];
                        let r0 = coords[2];
                        let a = cdx * cdx + cdy * cdy - dr * dr;
                        let b = pdx * cdx + pdy * cdy + r0 * dr;
                        let c = pdx * pdx + pdy * pdy - r0 * r0;
                        let accept = |cand: f64| -> Option<f64> {
                            if r0 + cand * dr < 0.0 {
                                return None;
                            }
                            if (0.0..=1.0).contains(&cand) || (cand > 1.0 && extend1) || (cand < 0.0 && extend0) {
                                Some(cand)
                            } else {
                                None
                            }
                        };
                        let found = if a.abs() < 1e-9 {
                            if b.abs() > 1e-12 {
                                accept(c / (2.0 * b))
                            } else {
                                None
                            }
                        } else {
                            let disc = b * b - a * c;
                            if disc >= 0.0 {
                                let root = disc.sqrt();
                                let s1 = (b + root) / a;
                                let s2 = (b - root) / a;
                                accept(s1.max(s2)).or_else(|| accept(s1.min(s2)))
                            } else {
                                None
                            }
                        };
                        let Some(v) = found else { continue };
                        s = v;
                    }
                    if s < 0.0 {
                        if !extend0 {
                            continue;
                        }
                        s = 0.0;
                    } else if s > 1.0 {
                        if !extend1 {
                            continue;
                        }
                        s = 1.0;
                    }
                    if !s.is_finite() {
                        continue;
                    }
                    let o = ((y * aw + x) * 4) as usize;
                    ctx.image[o..o + 4].copy_from_slice(&samples[(s * SAMPLES as f64).round() as usize]);
                }
            }
        }
        4..=7 if shading.is_stream() => {
            let data = doc.stream_data(&shading);
            let mut input = BitStream { data: &data, pos: 0 };
            let bits_coord = doc.get(&shading, "BitsPerCoordinate").as_int(16);
            let bits_comp = doc.get(&shading, "BitsPerComponent").as_int(8);
            let bits_flag = doc.get(&shading, "BitsPerFlag").as_int(8).clamp(0, 32) as u32;
            let decode = numbers(doc, shading.get("Decode"));
            let n = ctx.components;
            if decode.len() < 4 + 2 * n || !(1..=32).contains(&bits_coord) || !(1..=16).contains(&bits_comp) {
                return Some(pixmap);
            }
            let (bits_coord, bits_comp) = (bits_coord as u32, bits_comp as u32);
            let coord_max = 2f64.powi(bits_coord as i32) - 1.0;
            let comp_max = 2f64.powi(bits_comp as i32) - 1.0;
            let read_point = |input: &mut BitStream| {
                let x = decode[0] + input.read(bits_coord) as f64 * (decode[1] - decode[0]) / coord_max;
                let y = decode[2] + input.read(bits_coord) as f64 * (decode[3] - decode[2]) / coord_max;
                ctm.apply(x, y)
            };
            let read_color = |input: &mut BitStream, color: &mut [f64; MAX_COMPONENTS]| {
                for (k, c) in color.iter_mut().enumerate().take(n) {
                    let d = 4 + 2 * k;
                    *c = decode[d] + input.read(bits_comp) as f64 * (decode[d + 1] - decode[d]) / comp_max;
                }
            };
            let mut guard = 0;
            match kind {
                4 => {
                    // Free-form triangles: flag 0 starts a new triangle; 1 shares (vb, vc), 2 (va, vc).
                    let mut pending: Vec<Vertex> = Vec::new();
                    let (mut va, mut vb, mut vc) = (Vertex::default(), Vertex::default(), Vertex::default());
                    let mut have = false;
                    while !input.at_end() && guard < 1_000_000 {
                        guard += 1;
                        let flag = input.read(bits_flag);
                        let mut v = Vertex { point: read_point(&mut input), ..Default::default() };
                        read_color(&mut input, &mut v.color);
                        if !pending.is_empty() || flag == 0 || !have {
                            pending.push(v);
                        } else {
                            if flag == 1 {
                                va = vb;
                            }
                            vb = vc;
                            vc = v;
                            ctx.triangle(&va, &vb, &vc);
                            continue;
                        }
                        if pending.len() == 3 {
                            va = pending[0];
                            vb = pending[1];
                            vc = pending[2];
                            ctx.triangle(&va, &vb, &vc);
                            have = true;
                            pending.clear();
                        }
                    }
                }
                5 => {
                    let per_row = doc.get(&shading, "VerticesPerRow").as_int(2);
                    if !(2..=100_000).contains(&per_row) {
                        return Some(pixmap);
                    }
                    let per_row = per_row as usize;
                    let mut previous: Vec<Vertex> = Vec::new();
                    while !input.at_end() && guard < 100_000 {
                        guard += 1;
                        let mut row = Vec::with_capacity(per_row);
                        for _ in 0..per_row {
                            let mut v = Vertex { point: read_point(&mut input), ..Default::default() };
                            read_color(&mut input, &mut v.color);
                            row.push(v);
                        }
                        if !previous.is_empty() {
                            for k in 0..per_row - 1 {
                                ctx.triangle(&previous[k], &previous[k + 1], &row[k]);
                                ctx.triangle(&previous[k + 1], &row[k + 1], &row[k]);
                            }
                        }
                        previous = row;
                    }
                }
                _ => {
                    // Coons (6) and tensor-product (7) patches.
                    const ORDER: [(usize, usize); 12] = [(0, 0), (0, 1), (0, 2), (0, 3), (1, 3), (2, 3), (3, 3), (3, 2), (3, 1), (3, 0), (2, 0), (1, 0)];
                    let mut prev = [[Point::default(); 4]; 4];
                    let mut prev_colors = [[0f64; MAX_COMPONENTS]; 4];
                    let mut has_previous = false;
                    let steps = (aw.max(ah) / 24).clamp(6, 24) as usize;
                    while !input.at_end() && guard < 100_000 {
                        guard += 1;
                        let flag = input.read(bits_flag);
                        if input.at_end() {
                            break;
                        }
                        let mut p = [[Point::default(); 4]; 4];
                        let mut colors = [[0f64; MAX_COMPONENTS]; 4];
                        let mut first = 0;
                        let mut first_color = 0;
                        if flag != 0 && has_previous {
                            let (shared, sc) = match flag {
                                1 => ([prev[0][3], prev[1][3], prev[2][3], prev[3][3]], [prev_colors[1], prev_colors[2]]),
                                2 => ([prev[3][3], prev[3][2], prev[3][1], prev[3][0]], [prev_colors[2], prev_colors[3]]),
                                _ => ([prev[3][0], prev[2][0], prev[1][0], prev[0][0]], [prev_colors[3], prev_colors[0]]),
                            };
                            for i in 0..4 {
                                p[ORDER[i].0][ORDER[i].1] = shared[i];
                            }
                            colors[0] = sc[0];
                            colors[1] = sc[1];
                            first = 4;
                            first_color = 2;
                        }
                        for o in ORDER.iter().skip(first) {
                            p[o.0][o.1] = read_point(&mut input);
                        }
                        if kind == 7 {
                            p[1][1] = read_point(&mut input);
                            p[1][2] = read_point(&mut input);
                            p[2][2] = read_point(&mut input);
                            p[2][1] = read_point(&mut input);
                        }
                        for c in colors.iter_mut().skip(first_color) {
                            read_color(&mut input, c);
                        }
                        if kind == 6 {
                            // Interior points of a Coons patch (ISO 32000-1, 8.7.4.5.7).
                            let f = |a: Point, b: Point, c: Point, d: Point, e: Point, g: Point, h: Point, i: Point| {
                                // (-4a + 6(b + c) - 2(d + e) + 3(g + h) - i) / 9
                                Point::new(
                                    (-4.0 * a.x + 6.0 * (b.x + c.x) - 2.0 * (d.x + e.x) + 3.0 * (g.x + h.x) - i.x) / 9.0,
                                    (-4.0 * a.y + 6.0 * (b.y + c.y) - 2.0 * (d.y + e.y) + 3.0 * (g.y + h.y) - i.y) / 9.0,
                                )
                            };
                            p[1][1] = f(p[0][0], p[0][1], p[1][0], p[0][3], p[3][0], p[3][1], p[1][3], p[3][3]);
                            p[1][2] = f(p[0][3], p[0][2], p[1][3], p[0][0], p[3][3], p[3][2], p[1][0], p[3][0]);
                            p[2][1] = f(p[3][0], p[3][1], p[2][0], p[3][3], p[0][0], p[0][1], p[2][3], p[0][3]);
                            p[2][2] = f(p[3][3], p[3][2], p[2][3], p[3][0], p[0][3], p[0][2], p[2][0], p[0][0]);
                        }
                        draw_patch(&mut ctx, &p, &colors, steps);
                        prev = p;
                        prev_colors = colors;
                        has_previous = true;
                    }
                }
            }
        }
        _ => {}
    }
    Some(pixmap)
}
