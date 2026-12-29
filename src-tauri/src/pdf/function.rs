// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// PDF functions (ISO 32000-1, 7.10): sampled (type 0), exponential (2), stitching (3) and
// PostScript calculator (4).

use std::sync::Arc;

use super::document::Document;
use super::object::{Lexer, Obj};

pub const MAX_COMPONENTS: usize = 32;

pub fn numbers(doc: &Document, array: &Obj) -> Vec<f64> {
    let a = doc.resolve(array);
    (0..a.len()).map(|i| doc.resolve(a.at(i)).as_f64(0.0)).collect()
}

#[derive(Clone)]
enum PsOp {
    Number(f64),
    Op(Vec<u8>),
    If(Vec<PsOp>),
    IfElse(Vec<PsOp>, Vec<PsOp>),
}

enum Body {
    Sampled { inputs: usize, outputs: usize, size: Vec<usize>, encode: Vec<f64>, decode: Vec<f64>, samples: Vec<f64> },
    Exponential { c0: Vec<f64>, c1: Vec<f64>, n: f64 },
    Stitching { functions: Vec<Arc<Function>>, bounds: Vec<f64>, encode: Vec<f64> },
    PostScript { code: Vec<PsOp> },
}

pub struct Function {
    domain: Vec<f64>,
    range: Vec<f64>,
    body: Body,
}

impl Function {
    pub fn load(doc: &Document, object: &Obj) -> Option<Arc<Function>> {
        Self::load_depth(doc, object, 0)
    }

    fn load_depth(doc: &Document, object: &Obj, depth: usize) -> Option<Arc<Function>> {
        let o = doc.resolve(object);
        if !o.is_dict() || depth > 8 {
            return None;
        }
        let domain = numbers(doc, o.get("Domain"));
        let range = numbers(doc, o.get("Range"));
        let body = match doc.get(&o, "FunctionType").as_int(-1) {
            0 if o.is_stream() => {
                let size = numbers(doc, o.get("Size"));
                let inputs = domain.len() / 2;
                let outputs = range.len() / 2;
                if !(1..=8).contains(&inputs) || !(1..=MAX_COMPONENTS).contains(&outputs) || size.len() < inputs {
                    return None;
                }
                let size: Vec<usize> = size[..inputs].iter().map(|s| (*s as i64).max(1) as usize).collect();
                let bits = doc.get(&o, "BitsPerSample").as_int(8).clamp(1, 32) as u32;
                let mut encode = numbers(doc, o.get("Encode"));
                if encode.len() < 2 * inputs {
                    encode = size.iter().flat_map(|s| [0.0, (*s - 1) as f64]).collect();
                }
                let mut decode = numbers(doc, o.get("Decode"));
                if decode.len() < 2 * outputs {
                    decode = range.clone();
                }
                let data = doc.stream_data(&o);
                let mut total = outputs;
                for s in &size {
                    total = total.saturating_mul(*s);
                    if total > 16 * 1024 * 1024 {
                        return None;
                    }
                }
                let max_value = (2f64).powi(bits as i32) - 1.0;
                let mut samples = Vec::with_capacity(total);
                let mut bit_pos = 0usize;
                for _ in 0..total {
                    let mut v: u64 = 0;
                    for b in 0..bits as usize {
                        let p = bit_pos + b;
                        let bit = data.get(p / 8).map(|&byte| (byte >> (7 - p % 8)) & 1).unwrap_or(0);
                        v = (v << 1) | bit as u64;
                    }
                    bit_pos += bits as usize;
                    samples.push(if max_value > 0.0 { v as f64 / max_value } else { 0.0 });
                }
                Body::Sampled { inputs, outputs, size, encode, decode, samples }
            }
            2 => {
                let mut c0 = numbers(doc, o.get("C0"));
                let mut c1 = numbers(doc, o.get("C1"));
                if c0.is_empty() {
                    c0 = vec![0.0];
                }
                if c1.is_empty() {
                    c1 = vec![1.0];
                }
                if c0.len() != c1.len() || c0.len() > MAX_COMPONENTS {
                    return None;
                }
                Body::Exponential { c0, c1, n: doc.get(&o, "N").as_f64(1.0) }
            }
            3 => {
                let fs = doc.get(&o, "Functions");
                let mut functions = Vec::new();
                for i in 0..fs.len() {
                    functions.push(Self::load_depth(doc, fs.at(i), depth + 1)?);
                }
                let bounds = numbers(doc, o.get("Bounds"));
                let encode = numbers(doc, o.get("Encode"));
                if functions.is_empty() || bounds.len() + 1 != functions.len() || encode.len() < 2 * functions.len() || domain.len() < 2 {
                    return None;
                }
                Body::Stitching { functions, bounds, encode }
            }
            4 if o.is_stream() => {
                let program = doc.stream_data(&o);
                let mut lexer = Lexer::new(&program, 0);
                if !lexer.token().is_op_of("{") || range.is_empty() {
                    return None;
                }
                let mut code = Vec::new();
                if !parse_ps(&mut lexer, &mut code, 0) {
                    return None;
                }
                Body::PostScript { code }
            }
            _ => return None,
        };
        Some(Arc::new(Function { domain, range, body }))
    }

    pub fn outputs(&self) -> usize {
        match &self.body {
            Body::Sampled { outputs, .. } => *outputs,
            Body::Exponential { c0, .. } => c0.len(),
            Body::Stitching { functions, .. } => functions.first().map(|f| f.outputs()).unwrap_or(0),
            Body::PostScript { .. } => self.range.len() / 2,
        }
    }

    fn clip_input(&self, v: f64, i: usize) -> f64 {
        if 2 * i + 1 < self.domain.len() {
            let (a, b) = (self.domain[2 * i], self.domain[2 * i + 1]);
            if a <= b {
                return v.clamp(a, b);
            }
        }
        v
    }

    fn clip_output(&self, out: &mut [f64]) {
        for (i, o) in out.iter_mut().enumerate() {
            if 2 * i + 1 < self.range.len() {
                let (a, b) = (self.range[2 * i], self.range[2 * i + 1]);
                if a <= b {
                    *o = o.clamp(a, b);
                }
            }
        }
    }

    /// Evaluates the function; out receives min(out.len(), outputs()) values.
    pub fn evaluate(&self, input: &[f64], out: &mut [f64]) {
        let n = out.len().min(self.outputs());
        let out = &mut out[..n];
        match &self.body {
            Body::Sampled { inputs, outputs, size, encode, decode, samples } => {
                let mut low = [0usize; 8];
                let mut frac = [0f64; 8];
                for i in 0..*inputs {
                    let x = self.clip_input(input.get(i).copied().unwrap_or(0.0), i);
                    let (d0, d1) = (self.domain[2 * i], self.domain[2 * i + 1]);
                    let (e0, e1) = (encode[2 * i], encode[2 * i + 1]);
                    let mut e = if d1 != d0 { e0 + (x - d0) * (e1 - e0) / (d1 - d0) } else { e0 };
                    e = e.clamp(0.0, (size[i] - 1) as f64);
                    if !e.is_finite() {
                        e = 0.0;
                    }
                    low[i] = (e.floor() as usize).min(size[i] - 1);
                    frac[i] = e - low[i] as f64;
                }
                for (o, value_out) in out.iter_mut().enumerate() {
                    let mut value = 0.0;
                    for corner in 0..(1usize << inputs) {
                        let mut weight = 1.0;
                        let mut index = 0usize;
                        let mut stride = 1usize;
                        for i in 0..*inputs {
                            let up = (corner >> i) & 1 == 1;
                            let position = (low[i] + up as usize).min(size[i] - 1);
                            weight *= if up { frac[i] } else { 1.0 - frac[i] };
                            index += position * stride;
                            stride *= size[i];
                        }
                        if weight != 0.0 {
                            value += weight * samples.get(index * outputs + o).copied().unwrap_or(0.0);
                        }
                    }
                    *value_out = decode[2 * o] + value * (decode[2 * o + 1] - decode[2 * o]);
                }
            }
            Body::Exponential { c0, c1, n } => {
                let x = self.clip_input(input.first().copied().unwrap_or(0.0), 0);
                let p = if *n == 1.0 { x } else { x.max(0.0).powf(*n) };
                for (i, o) in out.iter_mut().enumerate() {
                    *o = c0[i] + p * (c1[i] - c0[i]);
                }
            }
            Body::Stitching { functions, bounds, encode } => {
                let x = self.clip_input(input.first().copied().unwrap_or(0.0), 0);
                let mut k = 0;
                while k < bounds.len() && x >= bounds[k] {
                    k += 1;
                }
                let low = if k == 0 { self.domain[0] } else { bounds[k - 1] };
                let high = if k == bounds.len() { self.domain[1] } else { bounds[k] };
                let (e0, e1) = (encode[2 * k], encode[2 * k + 1]);
                let t = if high != low { e0 + (x - low) * (e1 - e0) / (high - low) } else { e0 };
                functions[k].evaluate(&[t], out);
            }
            Body::PostScript { code } => {
                let mut stack: Vec<f64> = Vec::with_capacity(64);
                for i in 0..self.domain.len() / 2 {
                    stack.push(self.clip_input(input.get(i).copied().unwrap_or(0.0), i));
                }
                run_ps(code, &mut stack, 0);
                let count = self.range.len() / 2;
                let start = stack.len() as i64 - count as i64;
                for (i, o) in out.iter_mut().enumerate() {
                    let index = start + i as i64;
                    *o = if index >= 0 { stack[index as usize] } else { 0.0 };
                }
            }
        }
        self.clip_output(out);
    }
}

fn parse_ps(lexer: &mut Lexer, code: &mut Vec<PsOp>, depth: usize) -> bool {
    if depth > 32 {
        return false;
    }
    let mut blocks: Vec<Vec<PsOp>> = Vec::new();
    loop {
        let t = lexer.token();
        if t.is_end() {
            return false;
        }
        if t.is_op_of("}") {
            return true;
        }
        if t.is_op_of("{") {
            let mut block = Vec::new();
            if !parse_ps(lexer, &mut block, depth + 1) {
                return false;
            }
            blocks.push(block);
            continue;
        }
        let op = if t.is_number() {
            PsOp::Number(t.as_f64(0.0))
        } else if t.is_bool() {
            PsOp::Number(if t.as_bool(false) { 1.0 } else { 0.0 })
        } else if t.is_op_of("if") && !blocks.is_empty() {
            let a = blocks.pop().unwrap_or_default();
            blocks.clear();
            PsOp::If(a)
        } else if t.is_op_of("ifelse") && blocks.len() >= 2 {
            let b = blocks.pop().unwrap_or_default();
            let a = blocks.pop().unwrap_or_default();
            blocks.clear();
            PsOp::IfElse(a, b)
        } else if t.is_op() {
            PsOp::Op(t.bytes().to_vec())
        } else {
            continue;
        };
        code.push(op);
    }
}

fn run_ps(code: &[PsOp], s: &mut Vec<f64>, depth: usize) {
    if depth > 32 {
        return;
    }
    fn pop(s: &mut Vec<f64>) -> f64 {
        s.pop().unwrap_or(0.0)
    }
    for op in code {
        if s.len() > 1000 {
            return;
        }
        let name: &[u8] = match op {
            PsOp::Number(v) => {
                s.push(*v);
                continue;
            }
            PsOp::If(a) => {
                if pop(s) != 0.0 {
                    run_ps(a, s, depth + 1);
                }
                continue;
            }
            PsOp::IfElse(a, b) => {
                let branch = if pop(s) != 0.0 { a } else { b };
                run_ps(branch, s, depth + 1);
                continue;
            }
            PsOp::Op(n) => n,
        };
        match name {
            b"add" | b"sub" | b"mul" | b"div" | b"exp" | b"atan" => {
                let b = pop(s);
                let a = pop(s);
                s.push(match name {
                    b"add" => a + b,
                    b"sub" => a - b,
                    b"mul" => a * b,
                    b"div" => {
                        if b != 0.0 {
                            a / b
                        } else {
                            0.0
                        }
                    }
                    b"exp" => a.powf(b),
                    _ => {
                        let mut r = a.atan2(b).to_degrees();
                        if r < 0.0 {
                            r += 360.0;
                        }
                        r
                    }
                });
            }
            b"idiv" | b"mod" | b"and" | b"or" | b"xor" => {
                let b = pop(s) as i64;
                let a = pop(s) as i64;
                s.push(match name {
                    b"idiv" => a.checked_div(b).unwrap_or(0) as f64,
                    b"mod" => a.checked_rem(b).unwrap_or(0) as f64,
                    b"and" => (a & b) as f64,
                    b"or" => (a | b) as f64,
                    _ => (a ^ b) as f64,
                });
            }
            b"neg" => {
                let v = pop(s);
                s.push(-v);
            }
            b"abs" => {
                let v = pop(s);
                s.push(v.abs());
            }
            b"ceiling" => {
                let v = pop(s);
                s.push(v.ceil());
            }
            b"floor" => {
                let v = pop(s);
                s.push(v.floor());
            }
            b"round" => {
                let v = pop(s);
                s.push((v + 0.5).floor());
            }
            b"truncate" | b"cvi" => {
                let v = pop(s);
                s.push(v.trunc());
            }
            b"cvr" => {}
            b"sqrt" => {
                let v = pop(s);
                s.push(v.max(0.0).sqrt());
            }
            b"sin" => {
                let v = pop(s);
                s.push(v.to_radians().sin());
            }
            b"cos" => {
                let v = pop(s);
                s.push(v.to_radians().cos());
            }
            b"ln" => {
                let v = pop(s);
                s.push(if v > 0.0 { v.ln() } else { 0.0 });
            }
            b"log" => {
                let v = pop(s);
                s.push(if v > 0.0 { v.log10() } else { 0.0 });
            }
            b"not" => {
                let v = pop(s);
                s.push(if v == 0.0 {
                    1.0
                } else if v == 1.0 {
                    0.0
                } else {
                    !(v as i64) as f64
                });
            }
            b"bitshift" => {
                let shift = pop(s) as i64;
                let v = pop(s) as i64;
                s.push(if shift >= 0 { (v << shift.min(62)) as f64 } else { (v >> (-shift).min(62)) as f64 });
            }
            b"eq" | b"ne" | b"gt" | b"ge" | b"lt" | b"le" => {
                let b = pop(s);
                let a = pop(s);
                let r = match name {
                    b"eq" => a == b,
                    b"ne" => a != b,
                    b"gt" => a > b,
                    b"ge" => a >= b,
                    b"lt" => a < b,
                    _ => a <= b,
                };
                s.push(if r { 1.0 } else { 0.0 });
            }
            b"true" => s.push(1.0),
            b"false" => s.push(0.0),
            b"dup" => {
                if let Some(&v) = s.last() {
                    s.push(v);
                }
            }
            b"pop" => {
                s.pop();
            }
            b"exch" => {
                let n = s.len();
                if n >= 2 {
                    s.swap(n - 1, n - 2);
                }
            }
            b"copy" => {
                let count = pop(s) as i64;
                if count > 0 && count as usize <= s.len() {
                    let start = s.len() - count as usize;
                    for i in 0..count as usize {
                        s.push(s[start + i]);
                    }
                }
            }
            b"index" => {
                let index = pop(s) as i64;
                if index >= 0 && (index as usize) < s.len() {
                    s.push(s[s.len() - 1 - index as usize]);
                }
            }
            b"roll" => {
                let j = pop(s) as i64;
                let count = pop(s) as i64;
                if count > 0 && count as usize <= s.len() {
                    let j = ((j % count) + count) % count;
                    let start = s.len() - count as usize;
                    s[start..].rotate_right(j as usize);
                }
            }
            _ => {}
        }
    }
}

/// Several functions with one output each, or one function (the Function entry of shadings
/// and colour spaces).
#[derive(Clone, Default)]
pub struct FunctionSet {
    functions: Vec<Arc<Function>>,
}

impl FunctionSet {
    pub fn load(doc: &Document, object: &Obj) -> FunctionSet {
        let o = doc.resolve(object);
        let functions = if o.is_array() {
            (0..o.len()).filter_map(|i| Function::load(doc, o.at(i))).collect()
        } else {
            Function::load(doc, &o).into_iter().collect()
        };
        FunctionSet { functions }
    }
    pub fn is_empty(&self) -> bool {
        self.functions.is_empty()
    }
    /// Evaluates for one or more inputs; returns the number of values written to out.
    pub fn evaluate(&self, input: &[f64], out: &mut [f64]) -> usize {
        if self.functions.len() == 1 {
            let n = self.functions[0].outputs().min(out.len());
            self.functions[0].evaluate(input, &mut out[..n]);
            return n;
        }
        let mut n = 0;
        for f in &self.functions {
            if n >= out.len() {
                break;
            }
            f.evaluate(input, &mut out[n..n + 1]);
            n += 1;
        }
        n
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn postscript() {
        let mut lexer = Lexer::new(b"{ 2 copy gt { exch } if pop 3 1 roll add 1 index }", 0);
        lexer.token();
        let mut code = Vec::new();
        assert!(parse_ps(&mut lexer, &mut code, 0));
        let mut s = vec![1.0, 2.0, 5.0, 4.0];
        run_ps(&code, &mut s, 0);
        // 5 4 -> keeps 4; stack 1 2 4 -> roll -> 4 1 2 -> add -> 4 3 -> index 1 -> 4 3 4
        assert_eq!(s, vec![4.0, 3.0, 4.0]);
    }
}
