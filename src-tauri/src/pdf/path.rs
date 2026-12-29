// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Vector paths (glyph outlines, path construction of content streams).

use super::geom::{Matrix, Point, Rect};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Seg {
    Move(Point),
    Line(Point),
    Quad(Point, Point),
    Cubic(Point, Point, Point),
    Close,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Path {
    pub segs: Vec<Seg>,
}

impl Path {
    pub fn new() -> Path {
        Path::default()
    }
    pub fn is_empty(&self) -> bool {
        !self.segs.iter().any(|s| !matches!(s, Seg::Move(_) | Seg::Close))
    }
    pub fn move_to(&mut self, x: f64, y: f64) {
        self.segs.push(Seg::Move(Point::new(x, y)));
    }
    pub fn line_to(&mut self, x: f64, y: f64) {
        self.segs.push(Seg::Line(Point::new(x, y)));
    }
    pub fn quad_to(&mut self, x1: f64, y1: f64, x: f64, y: f64) {
        self.segs.push(Seg::Quad(Point::new(x1, y1), Point::new(x, y)));
    }
    pub fn cubic_to(&mut self, x1: f64, y1: f64, x2: f64, y2: f64, x: f64, y: f64) {
        self.segs.push(Seg::Cubic(Point::new(x1, y1), Point::new(x2, y2), Point::new(x, y)));
    }
    pub fn close(&mut self) {
        if !matches!(self.segs.last(), None | Some(Seg::Close)) {
            self.segs.push(Seg::Close);
        }
    }
    pub fn rect(&mut self, x: f64, y: f64, w: f64, h: f64) {
        self.move_to(x, y);
        self.line_to(x + w, y);
        self.line_to(x + w, y + h);
        self.line_to(x, y + h);
        self.close();
    }
    pub fn append(&mut self, other: &Path) {
        self.segs.extend_from_slice(&other.segs);
    }
    /// The current point (the end of the last segment).
    pub fn current(&self) -> Option<Point> {
        let mut start = None;
        let mut cur = None;
        for s in &self.segs {
            match s {
                Seg::Move(p) => {
                    start = Some(*p);
                    cur = Some(*p);
                }
                Seg::Line(p) | Seg::Quad(_, p) | Seg::Cubic(_, _, p) => cur = Some(*p),
                Seg::Close => cur = start,
            }
        }
        cur
    }
    pub fn transformed(&self, m: &Matrix) -> Path {
        let t = |p: &Point| m.apply(p.x, p.y);
        Path {
            segs: self
                .segs
                .iter()
                .map(|s| match s {
                    Seg::Move(p) => Seg::Move(t(p)),
                    Seg::Line(p) => Seg::Line(t(p)),
                    Seg::Quad(a, p) => Seg::Quad(t(a), t(p)),
                    Seg::Cubic(a, b, p) => Seg::Cubic(t(a), t(b), t(p)),
                    Seg::Close => Seg::Close,
                })
                .collect(),
        }
    }
    /// The bounding box of the points (control points included).
    pub fn bounds(&self) -> Rect {
        let mut r = Rect { x0: f64::MAX, y0: f64::MAX, x1: f64::MIN, y1: f64::MIN };
        let mut add = |p: &Point| {
            r.x0 = r.x0.min(p.x);
            r.y0 = r.y0.min(p.y);
            r.x1 = r.x1.max(p.x);
            r.y1 = r.y1.max(p.y);
        };
        for s in &self.segs {
            match s {
                Seg::Move(p) | Seg::Line(p) => add(p),
                Seg::Quad(a, p) => {
                    add(a);
                    add(p);
                }
                Seg::Cubic(a, b, p) => {
                    add(a);
                    add(b);
                    add(p);
                }
                Seg::Close => {}
            }
        }
        if r.x0 > r.x1 {
            Rect::default()
        } else {
            r
        }
    }
    /// Whether the path is a single axis-aligned rectangle (for fast clipping).
    pub fn as_rect(&self) -> Option<Rect> {
        let pts: Vec<Point> = self
            .segs
            .iter()
            .filter_map(|s| match s {
                Seg::Move(p) | Seg::Line(p) => Some(*p),
                Seg::Close => None,
                _ => Some(Point::new(f64::NAN, f64::NAN)),
            })
            .collect();
        let moves = self.segs.iter().filter(|s| matches!(s, Seg::Move(_))).count();
        if moves != 1 || !(pts.len() == 4 || (pts.len() == 5 && pts[0] == pts[4])) {
            return None;
        }
        let r = self.bounds();
        let on_edge = |p: &Point| (p.x == r.x0 || p.x == r.x1) && (p.y == r.y0 || p.y == r.y1);
        if pts.iter().all(on_edge) {
            Some(r)
        } else {
            None
        }
    }
}
