// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// ICC colour profiles (ICC.1:2010, version 2 and 4) for the colours of PDF files: ICCBased colour
// spaces and the output intent of a file (PDF/A, PDF/X). A profile converts the colours of a
// device (grey, RGB, CMYK, ...) into the profile connection space (CIE XYZ or L*a*b*, D50), which
// is then converted into sRGB. Supported: matrix/TRC profiles (grey and RGB) and the lookup
// tables lut8 (mft1), lut16 (mft2) and lutAtoB (mAB). The relative colorimetric table (A2B1) is
// used if there is one, else the perceptual one (A2B0).
//
// The file is never trusted: every offset and size is checked, and a profile that cannot be read
// is ignored (the colour space then uses its simple formula).

#![allow(clippy::needless_range_loop)]

const MAX_PROFILE: usize = 16 << 20;
const MAX_CLUT: usize = 4 << 20;
const MAX_CHANNELS: usize = 8;

#[derive(Clone, Debug)]
enum Curve {
    Identity,
    Gamma(f64),
    Table(Vec<f64>),
    Parametric(u16, [f64; 7]),
}

impl Curve {
    fn eval(&self, x: f64) -> f64 {
        let x = x.clamp(0.0, 1.0);
        match self {
            Curve::Identity => x,
            Curve::Gamma(g) => x.powf(*g),
            Curve::Table(t) => {
                if t.is_empty() {
                    return x;
                }
                if t.len() == 1 {
                    return t[0];
                }
                let p = x * (t.len() - 1) as f64;
                let i = (p.floor() as usize).min(t.len() - 2);
                let f = p - i as f64;
                t[i] + (t[i + 1] - t[i]) * f
            }
            Curve::Parametric(kind, p) => {
                let [g, a, b, c, d, e, f] = *p;
                let v = match kind {
                    0 => x.powf(g),
                    1 => {
                        if a != 0.0 && x >= -b / a {
                            (a * x + b).max(0.0).powf(g)
                        } else {
                            0.0
                        }
                    }
                    2 => {
                        if a != 0.0 && x >= -b / a {
                            (a * x + b).max(0.0).powf(g) + c
                        } else {
                            c
                        }
                    }
                    3 => {
                        if x >= d {
                            (a * x + b).max(0.0).powf(g)
                        } else {
                            c * x
                        }
                    }
                    _ => {
                        if x >= d {
                            (a * x + b).max(0.0).powf(g) + e
                        } else {
                            c * x + f
                        }
                    }
                };
                if v.is_finite() {
                    v.clamp(0.0, 1.0)
                } else {
                    0.0
                }
            }
        }
    }
}

/// A multi-dimensional lookup table with multilinear interpolation.
#[derive(Clone, Debug)]
struct Clut {
    grid: Vec<usize>,
    outputs: usize,
    data: Vec<f64>,
}

impl Clut {
    fn eval(&self, input: &[f64], out: &mut [f64]) {
        let n = self.grid.len();
        let mut base = [0usize; MAX_CHANNELS];
        let mut frac = [0f64; MAX_CHANNELS];
        for i in 0..n {
            let g = self.grid[i];
            let p = input.get(i).copied().unwrap_or(0.0).clamp(0.0, 1.0) * (g - 1) as f64;
            let b = (p.floor() as usize).min(g.saturating_sub(2));
            base[i] = b;
            frac[i] = if g > 1 { p - b as f64 } else { 0.0 };
        }
        for o in out.iter_mut().take(self.outputs) {
            *o = 0.0;
        }
        // the 2^n corners of the cell around the point
        for corner in 0..(1usize << n) {
            let mut weight = 1.0;
            let mut index = 0usize;
            for i in 0..n {
                let up = (corner >> (n - 1 - i)) & 1 == 1;
                let g = self.grid[i];
                let coordinate = if up && g > 1 { base[i] + 1 } else { base[i] };
                weight *= if up { frac[i] } else { 1.0 - frac[i] };
                index = index * g + coordinate;
            }
            if weight == 0.0 {
                continue;
            }
            let at = index * self.outputs;
            for o in 0..self.outputs.min(out.len()) {
                out[o] += weight * self.data.get(at + o).copied().unwrap_or(0.0);
            }
        }
    }
}

#[derive(Clone, Debug)]
struct Lut {
    a_curves: Vec<Curve>,
    clut: Option<Clut>,
    m_curves: Vec<Curve>,
    matrix: Option<[f64; 12]>,
    b_curves: Vec<Curve>,
    outputs: usize,
    /// lut16 in a version 2 profile: L*a*b* in the legacy 16-bit encoding
    legacy_lab: bool,
}

#[derive(Clone, Debug)]
enum Transform {
    Gray(Curve),
    Matrix([Curve; 3], [[f64; 3]; 3]),
    Lut(Lut),
}

/// A parsed profile that converts device colours into sRGB.
#[derive(Clone, Debug)]
pub struct Icc {
    pub components: usize,
    pcs_lab: bool,
    transform: Transform,
}

fn u16_at(d: &[u8], at: usize) -> Option<u16> {
    d.get(at..at + 2).map(|b| u16::from_be_bytes([b[0], b[1]]))
}

fn u32_at(d: &[u8], at: usize) -> Option<u32> {
    d.get(at..at + 4).map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
}

fn s15_at(d: &[u8], at: usize) -> Option<f64> {
    d.get(at..at + 4).map(|b| i32::from_be_bytes([b[0], b[1], b[2], b[3]]) as f64 / 65536.0)
}

impl Icc {
    /// Reads a profile. n: the number of components that the PDF colour space has.
    pub fn parse(data: &[u8], n: usize) -> Option<Icc> {
        if data.len() < 132 || data.len() > MAX_PROFILE || data.get(36..40)? != b"acsp" {
            return None;
        }
        let version = data[8];
        let space = data.get(16..20)?;
        let components = match space {
            b"GRAY" => 1,
            b"RGB " => 3,
            b"CMYK" => 4,
            b"CMY " | b"Lab " | b"XYZ " => 3,
            _ => {
                // nCLR (2CLR .. FCLR)
                let c = space[0];
                if space[1..] == *b"CLR" && c.is_ascii_hexdigit() {
                    (c as char).to_digit(16)? as usize
                } else {
                    return None;
                }
            }
        };
        if components != n || components == 0 || components > MAX_CHANNELS {
            return None;
        }
        let pcs_lab = match data.get(20..24)? {
            b"Lab " => true,
            b"XYZ " => false,
            _ => return None,
        };
        // the tag table
        let count = u32_at(data, 128)? as usize;
        if count > 1000 {
            return None;
        }
        let mut tags: Vec<([u8; 4], usize, usize)> = Vec::new();
        for i in 0..count {
            let at = 132 + i * 12;
            let sig = data.get(at..at + 4)?;
            let offset = u32_at(data, at + 4)? as usize;
            let size = u32_at(data, at + 8)? as usize;
            if offset.checked_add(size)? > data.len() || size < 8 {
                continue;
            }
            tags.push(([sig[0], sig[1], sig[2], sig[3]], offset, size));
        }
        let tag = |sig: &[u8; 4]| tags.iter().find(|t| &t.0 == sig).map(|t| &data[t.1..t.1 + t.2]);
        for sig in [b"A2B1", b"A2B0"] {
            if let Some(t) = tag(sig) {
                if let Some(lut) = parse_lut(t, components, version) {
                    return Some(Icc { components, pcs_lab, transform: Transform::Lut(lut) });
                }
            }
        }
        if components == 1 {
            let curve = parse_curve(tag(b"kTRC")?)?.0;
            return Some(Icc { components, pcs_lab, transform: Transform::Gray(curve) });
        }
        if components == 3 && space == b"RGB " {
            let xyz = |sig: &[u8; 4]| -> Option<[f64; 3]> {
                let t = tag(sig)?;
                if t.get(0..4)? != b"XYZ " {
                    return None;
                }
                Some([s15_at(t, 8)?, s15_at(t, 12)?, s15_at(t, 16)?])
            };
            let (r, g, b) = (xyz(b"rXYZ")?, xyz(b"gXYZ")?, xyz(b"bXYZ")?);
            let m = [[r[0], g[0], b[0]], [r[1], g[1], b[1]], [r[2], g[2], b[2]]];
            let curves = [parse_curve(tag(b"rTRC")?)?.0, parse_curve(tag(b"gTRC")?)?.0, parse_curve(tag(b"bTRC")?)?.0];
            return Some(Icc { components, pcs_lab: false, transform: Transform::Matrix(curves, m) });
        }
        None
    }

    /// A device colour (components 0..1) as sRGB (0..1).
    pub fn to_srgb(&self, c: &[f64]) -> [f64; 3] {
        let at = |i: usize| c.get(i).copied().unwrap_or(0.0).clamp(0.0, 1.0);
        match &self.transform {
            Transform::Gray(curve) => {
                let y = curve.eval(at(0));
                let v = gamma(y);
                [v, v, v]
            }
            Transform::Matrix(curves, m) => {
                let lin = [curves[0].eval(at(0)), curves[1].eval(at(1)), curves[2].eval(at(2))];
                let xyz = [
                    m[0][0] * lin[0] + m[0][1] * lin[1] + m[0][2] * lin[2],
                    m[1][0] * lin[0] + m[1][1] * lin[1] + m[1][2] * lin[2],
                    m[2][0] * lin[0] + m[2][1] * lin[1] + m[2][2] * lin[2],
                ];
                xyz_d50_to_srgb(xyz)
            }
            Transform::Lut(lut) => {
                let mut v = [0f64; MAX_CHANNELS];
                for i in 0..self.components {
                    v[i] = at(i);
                }
                let mut n = self.components;
                if !lut.a_curves.is_empty() {
                    for i in 0..n.min(lut.a_curves.len()) {
                        v[i] = lut.a_curves[i].eval(v[i]);
                    }
                }
                if let Some(clut) = &lut.clut {
                    let mut out = [0f64; MAX_CHANNELS];
                    clut.eval(&v[..n], &mut out);
                    n = clut.outputs;
                    v = out;
                }
                for i in 0..n.min(lut.m_curves.len()) {
                    v[i] = lut.m_curves[i].eval(v[i]);
                }
                if let Some(m) = &lut.matrix {
                    let x = [v[0], v[1], v[2]];
                    for r in 0..3 {
                        v[r] = (m[r * 3] * x[0] + m[r * 3 + 1] * x[1] + m[r * 3 + 2] * x[2] + m[9 + r]).clamp(0.0, 1.0);
                    }
                }
                for i in 0..n.min(lut.b_curves.len()) {
                    v[i] = lut.b_curves[i].eval(v[i]);
                }
                let _ = lut.outputs;
                if self.pcs_lab {
                    let scale = if lut.legacy_lab { 65535.0 / 65280.0 } else { 1.0 };
                    let l = v[0] * 100.0 * scale;
                    let a = v[1] * 255.0 * scale - 128.0;
                    let b = v[2] * 255.0 * scale - 128.0;
                    xyz_d50_to_srgb(lab_to_xyz(l, a, b))
                } else {
                    // u1Fixed15: 1.0 is 32768/65535 of the range
                    let s = 65535.0 / 32768.0;
                    xyz_d50_to_srgb([v[0] * s, v[1] * s, v[2] * s])
                }
            }
        }
    }
}

/// A curve (curv or para) and its size in bytes (padded to 4).
fn parse_curve(d: &[u8]) -> Option<(Curve, usize)> {
    match d.get(0..4)? {
        b"curv" => {
            let count = u32_at(d, 8)? as usize;
            let size = 12 + count * 2;
            let curve = match count {
                0 => Curve::Identity,
                1 => Curve::Gamma(u16_at(d, 12)? as f64 / 256.0),
                _ => {
                    if count > 65536 || d.len() < size {
                        return None;
                    }
                    Curve::Table((0..count).map(|i| u16_at(d, 12 + i * 2).unwrap_or(0) as f64 / 65535.0).collect())
                }
            };
            Some((curve, (size + 3) & !3))
        }
        b"para" => {
            let kind = u16_at(d, 8)?;
            let count = match kind {
                0 => 1,
                1 => 3,
                2 => 4,
                3 => 5,
                4 => 7,
                _ => return None,
            };
            let mut p = [0f64; 7];
            for (i, v) in p.iter_mut().enumerate().take(count) {
                *v = s15_at(d, 12 + i * 4)?;
            }
            Some((Curve::Parametric(kind, p), 12 + count * 4))
        }
        _ => None,
    }
}

fn parse_curves(d: &[u8], at: usize, count: usize) -> Option<Vec<Curve>> {
    let mut out = Vec::with_capacity(count);
    let mut pos = at;
    for _ in 0..count {
        let (curve, size) = parse_curve(d.get(pos..)?)?;
        out.push(curve);
        pos += size;
    }
    Some(out)
}

fn grid_size(grid: &[usize], outputs: usize) -> Option<usize> {
    let mut size = outputs;
    for &g in grid {
        if g == 0 {
            return None;
        }
        size = size.checked_mul(g)?;
    }
    (size <= MAX_CLUT).then_some(size)
}

fn parse_lut(d: &[u8], inputs: usize, version: u8) -> Option<Lut> {
    let sig = d.get(0..4)?;
    match sig {
        b"mft1" | b"mft2" => {
            let wide = sig == b"mft2";
            let (i, o, g) = (d[8] as usize, d[9] as usize, d[10] as usize);
            if i != inputs || !(3..=MAX_CHANNELS).contains(&o) || g < 2 {
                return None;
            }
            let (in_entries, out_entries, mut pos) = if wide {
                (u16_at(d, 48)? as usize, u16_at(d, 50)? as usize, 52)
            } else {
                (256, 256, 48)
            };
            if !(2..=4096).contains(&in_entries) || !(2..=4096).contains(&out_entries) {
                return None;
            }
            let bytes = if wide { 2 } else { 1 };
            let max = if wide { 65535.0 } else { 255.0 };
            let read = |at: usize| -> f64 {
                if wide {
                    u16_at(d, at).unwrap_or(0) as f64 / max
                } else {
                    d.get(at).copied().unwrap_or(0) as f64 / max
                }
            };
            let table = |entries: usize, count: usize, pos: &mut usize| -> Option<Vec<Curve>> {
                let mut curves = Vec::with_capacity(count);
                for _ in 0..count {
                    if d.len() < *pos + entries * bytes {
                        return None;
                    }
                    curves.push(Curve::Table((0..entries).map(|k| read(*pos + k * bytes)).collect()));
                    *pos += entries * bytes;
                }
                Some(curves)
            };
            let a_curves = table(in_entries, i, &mut pos)?;
            let grid = vec![g; i];
            let size = grid_size(&grid, o)?;
            if d.len() < pos + size * bytes {
                return None;
            }
            let data: Vec<f64> = (0..size).map(|k| read(pos + k * bytes)).collect();
            pos += size * bytes;
            let b_curves = table(out_entries, o, &mut pos)?;
            Some(Lut {
                a_curves,
                clut: Some(Clut { grid, outputs: o, data }),
                m_curves: Vec::new(),
                matrix: None,
                b_curves,
                outputs: o,
                legacy_lab: wide && version < 4,
            })
        }
        b"mAB " => {
            let (i, o) = (d[8] as usize, d[9] as usize);
            if i != inputs || o != 3 {
                return None;
            }
            let offset = |at: usize| u32_at(d, at).map(|v| v as usize);
            let (b_at, matrix_at, m_at, clut_at, a_at) = (offset(12)?, offset(16)?, offset(20)?, offset(24)?, offset(28)?);
            let b_curves = if b_at > 0 { parse_curves(d, b_at, o)? } else { return None };
            let matrix = if matrix_at > 0 {
                let mut m = [0f64; 12];
                for (k, v) in m.iter_mut().enumerate() {
                    *v = s15_at(d, matrix_at + k * 4)?;
                }
                Some(m)
            } else {
                None
            };
            let m_curves = if m_at > 0 { parse_curves(d, m_at, o)? } else { Vec::new() };
            let a_curves = if a_at > 0 { parse_curves(d, a_at, i)? } else { Vec::new() };
            let clut = if clut_at > 0 {
                let grid: Vec<usize> = (0..i).map(|k| d.get(clut_at + k).copied().unwrap_or(0) as usize).collect();
                let precision = *d.get(clut_at + 16)? as usize;
                if precision != 1 && precision != 2 {
                    return None;
                }
                let size = grid_size(&grid, o)?;
                let start = clut_at + 20;
                if d.len() < start + size * precision {
                    return None;
                }
                let data = (0..size)
                    .map(|k| {
                        if precision == 2 {
                            u16_at(d, start + k * 2).unwrap_or(0) as f64 / 65535.0
                        } else {
                            d[start + k] as f64 / 255.0
                        }
                    })
                    .collect();
                Some(Clut { grid, outputs: o, data })
            } else {
                None
            };
            if clut.is_none() && i != o {
                return None;
            }
            Some(Lut { a_curves, clut, m_curves, matrix, b_curves, outputs: o, legacy_lab: false })
        }
        _ => None,
    }
}

fn lab_to_xyz(l: f64, a: f64, b: f64) -> [f64; 3] {
    let fy = (l + 16.0) / 116.0;
    let fx = fy + a / 500.0;
    let fz = fy - b / 200.0;
    let g = |t: f64| if t > 6.0 / 29.0 { t * t * t } else { 3.0 * (6.0f64 / 29.0).powi(2) * (t - 4.0 / 29.0) };
    // the white point of the profile connection space (D50)
    [0.9642 * g(fx), g(fy), 0.8249 * g(fz)]
}

fn gamma(v: f64) -> f64 {
    let v = v.clamp(0.0, 1.0);
    if v <= 0.0031308 {
        12.92 * v
    } else {
        1.055 * v.powf(1.0 / 2.4) - 0.055
    }
}

/// XYZ (D50) to sRGB (D65, Bradford adaptation), companded and clamped.
fn xyz_d50_to_srgb(xyz: [f64; 3]) -> [f64; 3] {
    let [x, y, z] = xyz;
    [
        gamma(3.1338561 * x - 1.6168667 * y - 0.4906146 * z),
        gamma(-0.9787684 * x + 1.9161415 * y + 0.0334540 * z),
        gamma(0.0719453 * x - 0.2289914 * y + 1.4052427 * z),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    // A small CMYK profile with an A2B0 lut8 table (grid 2) into Lab: white paper, black ink and
    // pure process colours.
    fn cmyk_profile() -> Vec<u8> {
        let mut lut = Vec::new();
        lut.extend_from_slice(b"mft1\0\0\0\0");
        lut.extend_from_slice(&[4, 3, 2, 0]);
        for k in 0..9 {
            let v: i32 = if k % 4 == 0 { 65536 } else { 0 };
            lut.extend_from_slice(&v.to_be_bytes());
        }
        for _ in 0..4 {
            lut.extend((0..=255u8).collect::<Vec<_>>());
        }
        // CLUT: 2^4 points, Lab out (L 0..255 = 0..100, a/b 128 = 0)
        for c in 0..2 {
            for m in 0..2 {
                for y in 0..2 {
                    for k in 0..2 {
                        let lab: [u8; 3] = match (c, m, y, k) {
                            (_, _, _, 1) => [20, 128, 128],
                            (1, 0, 0, 0) => [140, 90, 80],
                            (0, 1, 0, 0) => [122, 200, 120],
                            (0, 0, 1, 0) => [242, 120, 220],
                            (0, 0, 0, 0) => [255, 128, 128],
                            _ => [60, 128, 128],
                        };
                        lut.extend_from_slice(&lab);
                    }
                }
            }
        }
        for _ in 0..3 {
            lut.extend((0..=255u8).collect::<Vec<_>>());
        }
        let mut p = vec![0u8; 128];
        p[8] = 2;
        p[12..16].copy_from_slice(b"prtr");
        p[16..20].copy_from_slice(b"CMYK");
        p[20..24].copy_from_slice(b"Lab ");
        p[36..40].copy_from_slice(b"acsp");
        p.extend_from_slice(&1u32.to_be_bytes());
        p.extend_from_slice(b"A2B0");
        p.extend_from_slice(&(144u32).to_be_bytes());
        p.extend_from_slice(&(lut.len() as u32).to_be_bytes());
        p.extend_from_slice(&lut);
        let size = p.len() as u32;
        p[0..4].copy_from_slice(&size.to_be_bytes());
        p
    }

    fn rgb8(c: [f64; 3]) -> [u8; 3] {
        [(c[0] * 255.0).round() as u8, (c[1] * 255.0).round() as u8, (c[2] * 255.0).round() as u8]
    }

    #[test]
    fn cmyk_lut8() {
        let icc = Icc::parse(&cmyk_profile(), 4).expect("profile");
        let white = rgb8(icc.to_srgb(&[0.0, 0.0, 0.0, 0.0]));
        assert!(white.iter().all(|&v| v >= 250), "{white:?}");
        let black = rgb8(icc.to_srgb(&[0.0, 0.0, 0.0, 1.0]));
        assert!(black.iter().all(|&v| v < 70), "{black:?}");
        let cyan = rgb8(icc.to_srgb(&[1.0, 0.0, 0.0, 0.0]));
        assert!(cyan[0] < cyan[1] && cyan[0] < cyan[2], "{cyan:?}");
        let magenta = rgb8(icc.to_srgb(&[0.0, 1.0, 0.0, 0.0]));
        assert!(magenta[1] < magenta[0] && magenta[1] < magenta[2], "{magenta:?}");
        // wrong number of components
        assert!(Icc::parse(&cmyk_profile(), 3).is_none());
        // damaged data
        let mut broken = cmyk_profile();
        broken.truncate(300);
        assert!(Icc::parse(&broken, 4).is_none());
    }

    // WORDS_ICC_TEST=<profile>: prints the sRGB colours of some CMYK values (to compare with
    // another colour management system).
    #[test]
    fn profile_from_file() {
        let Ok(path) = std::env::var("WORDS_ICC_TEST") else { return };
        let icc = Icc::parse(&std::fs::read(path).unwrap(), 4).expect("profile");
        for c in [[0.0, 0.0, 0.0, 0.0], [1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0], [0.0, 0.0, 0.0, 1.0],
            [0.5, 0.3, 0.1, 0.0], [0.2, 0.8, 0.6, 0.1], [1.0, 1.0, 1.0, 1.0], [0.0, 0.5, 1.0, 0.0]] {
            println!("ICC {:?} {:?}", c, rgb8(icc.to_srgb(&c)));
        }
    }

    #[test]
    fn lab_white_is_white() {
        let c = xyz_d50_to_srgb(lab_to_xyz(100.0, 0.0, 0.0));
        assert_eq!(rgb8(c), [255, 255, 255]);
    }
}
