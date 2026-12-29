// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// The PDF page renderer. It interprets the content streams of a page (graphics state, paths,
// clipping, text with all render modes, Type 3 fonts, images, inline images, form XObjects,
// transparency groups, soft masks, blend modes, tiling and shading patterns, shadings,
// optional content) and the appearance streams of annotations, and paints them with tiny-skia.
// While rendering it can collect the text (each glyph with position, font and colour), the
// text operators (for editing) and the pictures of the page.
// Reference: ISO 32000-1, chapters 8, 9, 11, 12.5 and 8.11.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use tiny_skia::{BlendMode, FillRule, FilterQuality, LineCap, LineJoin, Mask, MaskType, Paint, Pixmap, PixmapPaint, SpreadMode, Stroke, StrokeDash, Transform};

use super::document::{Document, Page};
use super::filters::expand_name;
use super::function::Function;
use super::geom::{Matrix, Point, Rect};
use super::graphics::{decode_image, render_shading, ColorSpace, CsKind, Rgba};
use super::loaded_font::{FontType, Glyph, LoadedFont};
use super::object::{is_delimiter, is_white, Dict, Lexer, Obj};
use super::path::{Path, Seg};

const MAX_DEPTH: usize = 24;
const MAX_OPERATORS: u64 = 20_000_000;
const MAX_LAYER_PIXELS: i64 = 6000 * 6000;

pub fn matrix_of(doc: &Document, array: &Obj) -> Option<Matrix> {
    let a = doc.resolve(array);
    if a.len() < 6 {
        return None;
    }
    let v: Vec<f64> = (0..6).map(|i| doc.resolve(a.at(i)).as_f64(0.0)).collect();
    Some(Matrix::new(v[0], v[1], v[2], v[3], v[4], v[5]))
}

pub fn rect_of(doc: &Document, array: &Obj) -> Option<Rect> {
    let a = doc.resolve(array);
    if a.len() < 4 {
        return None;
    }
    let v: Vec<f64> = (0..4).map(|i| doc.resolve(a.at(i)).as_f64(0.0)).collect();
    let r = Rect::new(v[0], v[1], v[2], v[3]);
    if r.is_empty() {
        None
    } else {
        Some(r)
    }
}

fn transform(m: &Matrix) -> Transform {
    Transform::from_row(m.a as f32, m.b as f32, m.c as f32, m.d as f32, m.e as f32, m.f as f32)
}

fn blend_mode(name: &str) -> BlendMode {
    match name {
        "Multiply" => BlendMode::Multiply,
        "Screen" => BlendMode::Screen,
        "Overlay" => BlendMode::Overlay,
        "Darken" => BlendMode::Darken,
        "Lighten" => BlendMode::Lighten,
        "ColorDodge" => BlendMode::ColorDodge,
        "ColorBurn" => BlendMode::ColorBurn,
        "HardLight" => BlendMode::HardLight,
        "SoftLight" => BlendMode::SoftLight,
        "Difference" => BlendMode::Difference,
        "Exclusion" => BlendMode::Exclusion,
        "Hue" => BlendMode::Hue,
        "Saturation" => BlendMode::Saturation,
        "Color" => BlendMode::Color,
        "Luminosity" => BlendMode::Luminosity,
        _ => BlendMode::SourceOver,
    }
}

/// Converts a path (with a matrix applied) to a tiny-skia path.
fn skia_path(path: &Path, m: &Matrix) -> Option<tiny_skia::Path> {
    let mut b = tiny_skia::PathBuilder::new();
    let t = |p: &Point| {
        let q = m.apply(p.x, p.y);
        (q.x as f32, q.y as f32)
    };
    let mut open = false;
    for s in &path.segs {
        match s {
            Seg::Move(p) => {
                let (x, y) = t(p);
                b.move_to(x, y);
                open = true;
            }
            Seg::Line(p) => {
                let (x, y) = t(p);
                if open {
                    b.line_to(x, y)
                } else {
                    b.move_to(x, y);
                    open = true;
                }
            }
            Seg::Quad(a, p) => {
                let ((ax, ay), (x, y)) = (t(a), t(p));
                b.quad_to(ax, ay, x, y);
            }
            Seg::Cubic(a, c, p) => {
                let ((ax, ay), (cx, cy), (x, y)) = (t(a), t(c), t(p));
                b.cubic_to(ax, ay, cx, cy, x, y);
            }
            Seg::Close => b.close(),
        }
    }
    b.finish()
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct TextChar {
    pub text: String,
    /// Baseline start in page coordinates (points, top left origin, rotation applied).
    pub origin: Point,
    pub bbox: Rect,
    pub advance: f64,
    pub font_size: f64,
    /// Degrees, counter-clockwise.
    pub angle: f64,
    pub color: Rgba,
    #[serde(skip)]
    pub font: Option<Arc<LoadedFont>>,
    /// The index into runs (the text operator), -1 if none.
    pub run: i64,
    /// The index of the glyph in the run.
    pub glyph: i64,
}

#[derive(Clone, Debug, Default)]
pub struct RunGlyph {
    pub code: Vec<u8>,
    /// TJ adjustment before the glyph (thousandths of text space).
    pub before: f64,
    /// The advance in text space units (with Tc and Tw).
    pub displacement: f64,
}

/// A text operator (Tj, TJ, ' or ") of the page content, for editing.
#[derive(Clone)]
pub struct TextRun {
    pub op_start: usize,
    pub op_end: usize,
    pub op: Vec<u8>,
    pub glyphs: Vec<RunGlyph>,
    pub after: f64,
    pub text_to_user: Matrix,
    pub font_name: Vec<u8>,
    pub font: Option<Arc<LoadedFont>>,
    pub font_size: f64,
    pub h_scale: f64,
    pub rise: f64,
    pub char_spacing: f64,
    pub word_spacing: f64,
    pub color: Rgba,
    pub vertical: bool,
    /// In the page content itself (not in a form, pattern or Type 3 glyph).
    pub editable: bool,
    pub text: String,
}

#[derive(Clone)]
pub struct PageImage {
    pub bbox: Rect,
    /// Image unit square -> page coordinates.
    pub transform: Matrix,
    pub width: u32,
    pub height: u32,
    pub op_start: usize,
    pub op_end: usize,
    pub editable: bool,
    /// The image XObject (or inline image) itself.
    pub object: Obj,
}

impl std::fmt::Debug for LoadedFont {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "LoadedFont({})", self.base_font)
    }
}

#[derive(Clone)]
pub struct RenderOptions {
    pub annotations: bool,
    /// Annotations: the Print flag instead of NoView.
    pub printing: bool,
    pub collect_text: bool,
    pub collect_images: bool,
    pub paint: bool,
    pub paper: Rgba,
}

impl Default for RenderOptions {
    fn default() -> Self {
        RenderOptions { annotations: true, printing: false, collect_text: false, collect_images: false, paint: true, paper: [255, 255, 255, 255] }
    }
}

#[derive(Clone)]
struct GState {
    ctm: Matrix,
    fill_space: Arc<ColorSpace>,
    stroke_space: Arc<ColorSpace>,
    fill_color: Vec<f64>,
    stroke_color: Vec<f64>,
    fill_pattern: Obj,
    stroke_pattern: Obj,
    line_width: f64,
    cap: LineCap,
    join: LineJoin,
    miter_limit: f64,
    dash: Vec<f64>,
    dash_phase: f64,
    fill_alpha: f64,
    stroke_alpha: f64,
    blend: BlendMode,
    soft_mask: Obj,
    soft_mask_ctm: Matrix,
    soft_mask_cache: Option<Arc<Mask>>,
    font: Option<Arc<LoadedFont>>,
    font_name: Vec<u8>,
    font_size: f64,
    char_spacing: f64,
    word_spacing: f64,
    h_scale: f64,
    leading: f64,
    rise: f64,
    render_mode: i64,
    /// Device space clip (None: not clipped) and its bounds.
    clip: Option<Arc<Mask>>,
    clip_bounds: Rect,
}

impl GState {
    fn new(device: Rect) -> GState {
        GState {
            ctm: Matrix::IDENTITY,
            fill_space: ColorSpace::gray(),
            stroke_space: ColorSpace::gray(),
            fill_color: vec![0.0],
            stroke_color: vec![0.0],
            fill_pattern: Obj::Null,
            stroke_pattern: Obj::Null,
            line_width: 1.0,
            cap: LineCap::Butt,
            join: LineJoin::Miter,
            miter_limit: 10.0,
            dash: Vec::new(),
            dash_phase: 0.0,
            fill_alpha: 1.0,
            stroke_alpha: 1.0,
            blend: BlendMode::SourceOver,
            soft_mask: Obj::Null,
            soft_mask_ctm: Matrix::IDENTITY,
            soft_mask_cache: None,
            font: None,
            font_name: Vec::new(),
            font_size: 0.0,
            char_spacing: 0.0,
            word_spacing: 0.0,
            h_scale: 1.0,
            leading: 0.0,
            rise: 0.0,
            render_mode: 0,
            clip: None,
            clip_bounds: device,
        }
    }
}

/// The state shared by all interpreters of one page: caches and the collected results.
pub struct Renderer<'d> {
    doc: &'d Document,
    fonts: HashMap<i32, Option<Arc<LoadedFont>>>,
    hidden_groups: Option<HashSet<i32>>,
    pub text: Vec<TextChar>,
    pub images: Vec<PageImage>,
    pub runs: Vec<TextRun>,
}

impl<'d> Renderer<'d> {
    pub fn new(doc: &'d Document) -> Renderer<'d> {
        Renderer { doc, fonts: HashMap::new(), hidden_groups: None, text: Vec::new(), images: Vec::new(), runs: Vec::new() }
    }

    /// Maps the default user space of a page (points) to output coordinates: top left origin,
    /// the page rotation applied, scaled by scale (pixels per point).
    pub fn page_transform(page: &Page, scale: f64) -> Matrix {
        let b = page.bbox();
        let (w, h) = (b.width(), b.height());
        let mut t = Matrix::translate(-b.x0, -b.y0).then(&Matrix::new(1.0, 0.0, 0.0, -1.0, 0.0, h));
        t = match page.rotate {
            90 => t.then(&Matrix::new(0.0, 1.0, -1.0, 0.0, h, 0.0)),
            180 => t.then(&Matrix::new(-1.0, 0.0, 0.0, -1.0, w, h)),
            270 => t.then(&Matrix::new(0.0, -1.0, 1.0, 0.0, 0.0, w)),
            _ => t,
        };
        t.then(&Matrix::scale(scale, scale))
    }

    /// The content of a page as one stream (several streams are joined with a line break).
    pub fn page_content(doc: &Document, page: &Page) -> Vec<u8> {
        let contents = doc.get(&page.dict, "Contents");
        let mut data = Vec::new();
        if contents.is_array() {
            for i in 0..contents.len() {
                data.extend_from_slice(&doc.stream_data(&doc.resolve(contents.at(i))));
                data.push(b'\n');
            }
        } else if contents.is_stream() {
            data = doc.stream_data(&contents);
        }
        data
    }

    pub fn font(&mut self, font_ref: &Obj) -> Option<Arc<LoadedFont>> {
        if let Some(r) = font_ref.as_ref() {
            if let Some(f) = self.fonts.get(&r.num) {
                return f.clone();
            }
            let f = LoadedFont::load(self.doc, &self.doc.resolve(font_ref)).map(Arc::new);
            self.fonts.insert(r.num, f.clone());
            return f;
        }
        LoadedFont::load(self.doc, &self.doc.resolve(font_ref)).map(Arc::new)
    }

    fn load_optional_content(&mut self) -> &HashSet<i32> {
        if self.hidden_groups.is_none() {
            let doc = self.doc;
            let mut hidden = HashSet::new();
            let properties = doc.get(&doc.catalog(), "OCProperties");
            if properties.is_dict() {
                let config = doc.get(&properties, "D");
                let groups = doc.get(&properties, "OCGs");
                let refs = |a: &Obj| -> Vec<i32> { (0..a.len()).filter_map(|i| a.at(i).as_ref().map(|r| r.num)).collect() };
                if doc.get(&config, "BaseState").is_name_of("OFF") {
                    hidden.extend(refs(&groups));
                    for n in refs(&doc.get(&config, "ON")) {
                        hidden.remove(&n);
                    }
                } else {
                    hidden.extend(refs(&doc.get(&config, "OFF")));
                }
            }
            self.hidden_groups = Some(hidden);
        }
        self.hidden_groups.as_ref().unwrap()
    }

    pub fn is_hidden(&mut self, optional_content: &Obj) -> bool {
        let doc = self.doc;
        let hidden = self.load_optional_content();
        if hidden.is_empty() {
            return false;
        }
        let ref_num = optional_content.as_ref().map(|r| r.num);
        let oc = doc.resolve(optional_content);
        if !oc.is_dict() {
            return false;
        }
        if doc.get(&oc, "Type").is_name_of("OCMD") {
            let groups = oc.get("OCGs");
            let visible: Vec<bool> = if groups.is_array() {
                (0..groups.len()).map(|i| !groups.at(i).as_ref().is_some_and(|r| hidden.contains(&r.num))).collect()
            } else if let Some(r) = groups.as_ref() {
                vec![!hidden.contains(&r.num)]
            } else {
                Vec::new()
            };
            if visible.is_empty() {
                return false;
            }
            let any_on = visible.contains(&true);
            let all_on = !visible.contains(&false);
            return match doc.get(&oc, "P").name_str() {
                "AllOn" => !all_on,
                "AnyOff" => all_on,
                "AllOff" => any_on,
                _ => !any_on,
            };
        }
        ref_num.is_some_and(|n| hidden.contains(&n))
    }

    /// Paints a page into a pixmap (or, without one, only collects text and images); base maps
    /// page coordinates (points, page_transform with scale 1) to the pixmap.
    pub fn paint(&mut self, target: Option<Pixmap>, page_index: usize, base: &Matrix, options: &RenderOptions) -> Option<Pixmap> {
        self.text.clear();
        self.images.clear();
        self.runs.clear();
        if page_index >= self.doc.page_count() {
            return target;
        }
        let doc = self.doc;
        let page = doc.page(page_index).clone();
        let page_base = Self::page_transform(&page, 1.0);
        let device = page_base.then(base);
        let painting = target.is_some() && options.paint;
        let layer = target.unwrap_or_else(|| Pixmap::new(1, 1).unwrap());
        let mut it = Interpreter::new(self, layer, painting, device, page_base, options.clone(), true);
        if painting {
            let mut clip = Path::new();
            let b = page.bbox();
            clip.rect(b.x0, b.y0, b.width(), b.height());
            it.clip_with(&clip, FillRule::Winding);
        }
        it.top_level = true;
        it.run(&Self::page_content(doc, &page), &page.resources);
        it.top_level = false;
        if options.annotations && painting {
            it.draw_annotations(&page);
        }
        let result = it.layers.pop();
        if painting {
            result
        } else {
            None
        }
    }

    /// Renders a page at scale pixels per point onto paper of the given colour.
    pub fn render(&mut self, page_index: usize, scale: f64, options: &RenderOptions) -> Option<Pixmap> {
        if page_index >= self.doc.page_count() {
            return None;
        }
        let (w, h) = self.doc.page(page_index).display_size();
        let pw = ((w * scale).ceil() as i64).max(1);
        let ph = ((h * scale).ceil() as i64).max(1);
        if pw * ph > 200 * 1024 * 1024 / 4 {
            return None;
        }
        let mut pixmap = Pixmap::new(pw as u32, ph as u32)?;
        let p = options.paper;
        pixmap.fill(tiny_skia::Color::from_rgba8(p[0], p[1], p[2], p[3]));
        self.paint(Some(pixmap), page_index, &Matrix::scale(scale, scale), options)
    }

    /// The text of a page, glyph by glyph (also fills runs).
    pub fn extract_text(&mut self, page_index: usize) -> Vec<TextChar> {
        let options = RenderOptions { paint: false, collect_text: true, annotations: false, ..Default::default() };
        self.paint(None, page_index, &Matrix::IDENTITY, &options);
        std::mem::take(&mut self.text)
    }

    pub fn extract_images(&mut self, page_index: usize) -> Vec<PageImage> {
        let options = RenderOptions { paint: false, collect_images: true, annotations: false, ..Default::default() };
        self.paint(None, page_index, &Matrix::IDENTITY, &options);
        std::mem::take(&mut self.images)
    }
}

/// One content stream interpreter (pages, forms, patterns and soft masks have their own).
struct Interpreter<'r, 'd> {
    renderer: &'r mut Renderer<'d>,
    doc: &'d Document,
    layers: Vec<Pixmap>,
    painting: bool,
    device: Rect,
    /// Default user space of the page -> device.
    base: Matrix,
    /// Default user space -> page coordinates (points).
    page_base: Matrix,
    options: RenderOptions,
    collect: bool,
    gs: GState,
    stack: Vec<GState>,
    path: Path,
    pending_clip: u8,
    tm: Matrix,
    tlm: Matrix,
    text_clip: Path,
    text_clip_active: bool,
    resources: Obj,
    stream_base: Matrix,
    depth: usize,
    forms: Vec<i32>,
    marked_depth: i64,
    hidden_depth: i64,
    type3_uncolored: bool,
    forced_color: Option<Rgba>,
    operators: u64,
    run: Option<usize>,
    recording_run: bool,
    run_depth: usize,
    pending_adjust: f64,
    op_start: usize,
    op_end: usize,
    top_level: bool,
}

impl<'r, 'd> Interpreter<'r, 'd> {
    fn new(renderer: &'r mut Renderer<'d>, target: Pixmap, painting: bool, base: Matrix, page_base: Matrix, options: RenderOptions, collect: bool) -> Self {
        let doc = renderer.doc;
        let device = Rect::new(0.0, 0.0, target.width() as f64, target.height() as f64);
        Interpreter {
            renderer,
            doc,
            layers: vec![target],
            painting,
            device,
            base,
            page_base,
            options,
            collect,
            gs: GState::new(device),
            stack: Vec::new(),
            path: Path::new(),
            pending_clip: 0,
            tm: Matrix::IDENTITY,
            tlm: Matrix::IDENTITY,
            text_clip: Path::new(),
            text_clip_active: false,
            resources: Obj::Null,
            stream_base: Matrix::IDENTITY,
            depth: 0,
            forms: Vec::new(),
            marked_depth: 0,
            hidden_depth: -1,
            type3_uncolored: false,
            forced_color: None,
            operators: 0,
            run: None,
            recording_run: false,
            run_depth: 0,
            pending_adjust: 0.0,
            op_start: 0,
            op_end: 0,
            top_level: false,
        }
    }

    /// A sub-interpreter that paints into its own pixmap (tiles, soft masks).
    fn sub(&mut self, target: Pixmap, base: Matrix) -> Interpreter<'_, 'd> {
        let mut options = self.options.clone();
        options.collect_text = false;
        options.collect_images = false;
        let mut s = Interpreter::new(self.renderer, target, true, base, self.page_base, options, false);
        s.depth = self.depth + 1;
        s.forms = self.forms.clone();
        s
    }

    fn hidden(&self) -> bool {
        self.hidden_depth >= 0
    }

    fn resource(&self, category: &str, name: &[u8]) -> Obj {
        let n = String::from_utf8_lossy(name);
        self.doc.get(&self.doc.get(&self.resources, category), &n)
    }

    fn device_matrix(&self) -> Matrix {
        self.gs.ctm.then(&self.base)
    }

    // -----------------------------------------------------------------------------------------
    // Content stream

    fn run(&mut self, content: &[u8], resources: &Obj) {
        let saved_resources = std::mem::replace(&mut self.resources, resources.clone());
        let mut lexer = Lexer::new(content, 0);
        let mut args: Vec<Obj> = Vec::with_capacity(16);
        let stack_depth = self.stack.len();
        loop {
            let before = lexer.pos;
            let t = lexer.object(false);
            if t.is_end() {
                break;
            }
            if args.is_empty() {
                let mut skip = Lexer::new(content, before);
                skip.skip_white();
                self.op_start = skip.pos;
            }
            if t.is_op() {
                self.op_end = lexer.pos;
                let op = t.bytes().to_vec();
                if matches!(op.as_slice(), b"]" | b">>" | b"}" | b"{") {
                    args.clear();
                    continue;
                }
                self.operators += 1;
                if self.operators > MAX_OPERATORS {
                    break;
                }
                self.execute(&op, &args, Some(&mut lexer));
                args.clear();
            } else if args.len() < 64 {
                args.push(t);
            }
        }
        // Unbalanced q: restore the states the stream left open.
        while self.stack.len() > stack_depth {
            if let Some(g) = self.stack.pop() {
                self.gs = g;
            }
        }
        self.resources = saved_resources;
    }

    fn execute(&mut self, op: &[u8], args: &[Obj], lexer: Option<&mut Lexer>) {
        let num = |i: usize| args.get(i).map(|a| a.as_f64(0.0)).unwrap_or(0.0);
        let n = args.len();
        match op {
            b"q" => {
                if self.stack.len() < 256 {
                    self.stack.push(self.gs.clone());
                }
            }
            b"Q" => {
                if let Some(g) = self.stack.pop() {
                    self.gs = g;
                }
            }
            b"cm" if n >= 6 => {
                self.gs.ctm = Matrix::new(num(0), num(1), num(2), num(3), num(4), num(5)).then(&self.gs.ctm);
            }
            b"m" if n >= 2 => self.path.move_to(num(0), num(1)),
            b"l" if n >= 2 => {
                if self.path.segs.is_empty() {
                    self.path.move_to(num(0), num(1));
                } else {
                    self.path.line_to(num(0), num(1));
                }
            }
            b"c" if n >= 6 => self.path.cubic_to(num(0), num(1), num(2), num(3), num(4), num(5)),
            b"v" if n >= 4 => {
                let c = self.path.current().unwrap_or_default();
                self.path.cubic_to(c.x, c.y, num(0), num(1), num(2), num(3));
            }
            b"y" if n >= 4 => self.path.cubic_to(num(0), num(1), num(2), num(3), num(2), num(3)),
            b"h" => self.path.close(),
            b"re" if n >= 4 => self.path.rect(num(0), num(1), num(2), num(3)),
            b"S" | b"s" | b"f" | b"F" | b"f*" | b"B" | b"B*" | b"b" | b"b*" | b"n" => {
                if matches!(op, b"s" | b"b" | b"b*") {
                    self.path.close();
                }
                let rule = if op.ends_with(b"*") { FillRule::EvenOdd } else { FillRule::Winding };
                let fill = !matches!(op, b"S" | b"s" | b"n");
                let stroke = matches!(op, b"S" | b"s" | b"B" | b"B*" | b"b" | b"b*");
                let path = std::mem::take(&mut self.path);
                if (fill || stroke) && !self.hidden() {
                    self.fill_path(&path, rule, stroke, fill);
                }
                if self.pending_clip != 0 {
                    let r = if self.pending_clip == 2 { FillRule::EvenOdd } else { FillRule::Winding };
                    self.clip_with(&path, r);
                    self.pending_clip = 0;
                }
            }
            b"W" => self.pending_clip = 1,
            b"W*" => self.pending_clip = 2,
            b"w" if n >= 1 => self.gs.line_width = num(0).abs(),
            b"J" if n >= 1 => self.gs.cap = cap_of(num(0) as i64),
            b"j" if n >= 1 => self.gs.join = join_of(num(0) as i64),
            b"M" if n >= 1 => self.gs.miter_limit = num(0),
            b"d" if n >= 2 => self.set_dash(&args[0], num(1)),
            b"gs" if n >= 1 && args[0].is_name() => {
                let gs = self.resource("ExtGState", args[0].bytes());
                self.set_ext_gstate(&gs);
            }
            b"i" | b"ri" | b"d0" => {}
            b"d1" => self.type3_uncolored = true,
            b"CS" if n >= 1 => self.set_color_space(true, &args[0]),
            b"cs" if n >= 1 => self.set_color_space(false, &args[0]),
            b"SC" | b"SCN" | b"sc" | b"scn" => self.set_color(op[0] == b'S', args, op.len() == 3),
            b"G" | b"g" | b"RG" | b"rg" | b"K" | b"k" => {
                if self.type3_uncolored {
                    return;
                }
                let (space, count) = match op {
                    b"G" | b"g" => (ColorSpace::gray(), 1),
                    b"RG" | b"rg" => (ColorSpace::rgb(), 3),
                    _ => (ColorSpace::device_cmyk(self.doc), 4),
                };
                if n < count {
                    return;
                }
                let values: Vec<f64> = (0..count).map(num).collect();
                if op[0].is_ascii_uppercase() {
                    self.gs.stroke_space = space;
                    self.gs.stroke_color = values;
                    self.gs.stroke_pattern = Obj::Null;
                } else {
                    self.gs.fill_space = space;
                    self.gs.fill_color = values;
                    self.gs.fill_pattern = Obj::Null;
                }
            }
            b"BT" => {
                self.tm = Matrix::IDENTITY;
                self.tlm = Matrix::IDENTITY;
                self.text_clip = Path::new();
                self.text_clip_active = false;
            }
            b"ET" => {
                if self.text_clip_active {
                    // Text render modes 4 to 7: the glyphs become the clip (device space path).
                    let p = std::mem::take(&mut self.text_clip);
                    self.clip_device(&p, FillRule::Winding);
                    self.text_clip_active = false;
                }
            }
            b"Tf" if n >= 2 => {
                if args[0].is_name() {
                    let r = self.doc.get(&self.resources, "Font").get(args[0].name_str()).clone();
                    self.gs.font = self.renderer.font(&r);
                    self.gs.font_name = args[0].bytes().to_vec();
                }
                self.gs.font_size = num(1);
            }
            b"Tc" if n >= 1 => self.gs.char_spacing = num(0),
            b"Tw" if n >= 1 => self.gs.word_spacing = num(0),
            b"Tz" if n >= 1 => self.gs.h_scale = num(0) / 100.0,
            b"TL" if n >= 1 => self.gs.leading = num(0),
            b"Ts" if n >= 1 => self.gs.rise = num(0),
            b"Tr" if n >= 1 => self.gs.render_mode = num(0) as i64,
            b"Td" if n >= 2 => {
                self.tlm = Matrix::translate(num(0), num(1)).then(&self.tlm);
                self.tm = self.tlm;
            }
            b"TD" if n >= 2 => {
                self.gs.leading = -num(1);
                self.tlm = Matrix::translate(num(0), num(1)).then(&self.tlm);
                self.tm = self.tlm;
            }
            b"Tm" if n >= 6 => {
                self.tlm = Matrix::new(num(0), num(1), num(2), num(3), num(4), num(5));
                self.tm = self.tlm;
            }
            b"T*" => self.next_line(),
            b"Tj" if n >= 1 => {
                self.begin_run(op);
                self.show_text(args[0].bytes());
                self.end_run();
            }
            b"TJ" if n >= 1 => {
                self.begin_run(op);
                self.show_text_array(&args[0]);
                self.end_run();
            }
            b"'" if n >= 1 => {
                self.next_line();
                self.begin_run(op);
                self.show_text(args[0].bytes());
                self.end_run();
            }
            b"\"" if n >= 3 => {
                self.gs.word_spacing = num(0);
                self.gs.char_spacing = num(1);
                self.next_line();
                self.begin_run(op);
                self.show_text(args[2].bytes());
                self.end_run();
            }
            b"Do" if n >= 1 && args[0].is_name() => {
                if !self.hidden() {
                    self.do_xobject(args[0].bytes());
                }
            }
            b"BI" => {
                if let Some(l) = lexer {
                    self.inline_image(l);
                }
            }
            b"sh" if n >= 1 && args[0].is_name() => {
                if !self.hidden() && self.painting {
                    let shading = self.resource("Shading", args[0].bytes());
                    let m = self.device_matrix();
                    self.shade(&shading, None, &m, false);
                }
            }
            b"BMC" if n >= 1 => self.begin_marked_content(args[0].bytes(), &Obj::Null),
            b"BDC" if n >= 2 => {
                let mut properties = args[1].clone();
                if properties.is_name() {
                    // Keep the reference: optional content groups are identified by it.
                    properties = self.doc.get(&self.resources, "Properties").get(properties.name_str()).clone();
                }
                self.begin_marked_content(args[0].bytes(), &properties);
            }
            b"EMC" => {
                if self.hidden_depth == self.marked_depth {
                    self.hidden_depth = -1;
                }
                self.marked_depth = (self.marked_depth - 1).max(0);
            }
            _ => {}
        }
    }

    fn next_line(&mut self) {
        self.tlm = Matrix::translate(0.0, -self.gs.leading).then(&self.tlm);
        self.tm = self.tlm;
    }

    fn begin_marked_content(&mut self, tag: &[u8], properties: &Obj) {
        self.marked_depth += 1;
        if self.hidden_depth < 0 && tag == b"OC" && self.renderer.is_hidden(properties) {
            self.hidden_depth = self.marked_depth;
        }
    }

    fn set_dash(&mut self, array: &Obj, phase: f64) {
        let mut dash: Vec<f64> = array.array_items().iter().map(|v| v.as_f64(0.0).max(0.0)).collect();
        if dash.iter().all(|d| *d <= 0.0) {
            dash.clear();
        }
        if dash.len() % 2 == 1 {
            dash.extend(dash.clone());
        }
        self.gs.dash = dash;
        self.gs.dash_phase = phase;
    }

    fn set_ext_gstate(&mut self, gs: &Obj) {
        if !gs.is_dict() {
            return;
        }
        let doc = self.doc;
        for (key, value) in gs.dict_items().iter() {
            let value = doc.resolve(value);
            match key.as_slice() {
                b"LW" => self.gs.line_width = value.as_f64(1.0).abs(),
                b"LC" => self.gs.cap = cap_of(value.as_int(0)),
                b"LJ" => self.gs.join = join_of(value.as_int(0)),
                b"ML" => self.gs.miter_limit = value.as_f64(10.0),
                b"D" if value.len() >= 2 => {
                    let a = doc.resolve(value.at(0));
                    self.set_dash(&a, doc.resolve(value.at(1)).as_f64(0.0));
                }
                b"CA" => self.gs.stroke_alpha = value.as_f64(1.0).clamp(0.0, 1.0),
                b"ca" => self.gs.fill_alpha = value.as_f64(1.0).clamp(0.0, 1.0),
                b"BM" => {
                    let name = if value.is_array() { doc.resolve(value.at(0)) } else { value.clone() };
                    self.gs.blend = blend_mode(name.name_str());
                }
                b"SMask" => {
                    if value.is_dict() {
                        self.gs.soft_mask = value.clone();
                        self.gs.soft_mask_ctm = self.gs.ctm;
                    } else {
                        self.gs.soft_mask = Obj::Null;
                    }
                    self.gs.soft_mask_cache = None;
                }
                b"Font" if value.len() >= 2 => {
                    self.gs.font = self.renderer.font(value.at(0));
                    self.gs.font_size = doc.resolve(value.at(1)).as_f64(0.0);
                }
                _ => {}
            }
        }
    }

    fn set_color_space(&mut self, stroke: bool, name: &Obj) {
        if self.type3_uncolored {
            return;
        }
        let space = ColorSpace::load(self.doc, name, &self.resources).unwrap_or_else(ColorSpace::gray);
        let initial = space.initial_color();
        if stroke {
            self.gs.stroke_space = space;
            self.gs.stroke_color = initial;
            self.gs.stroke_pattern = Obj::Null;
        } else {
            self.gs.fill_space = space;
            self.gs.fill_color = initial;
            self.gs.fill_pattern = Obj::Null;
        }
    }

    fn set_color(&mut self, stroke: bool, args: &[Obj], named: bool) {
        if self.type3_uncolored {
            return;
        }
        let mut values = Vec::new();
        let mut pattern = Obj::Null;
        for a in args {
            if a.is_number() {
                values.push(a.as_f64(0.0));
            } else if a.is_name() && named {
                pattern = self.resource("Pattern", a.bytes());
            }
        }
        let space = if stroke { self.gs.stroke_space.clone() } else { self.gs.fill_space.clone() };
        if space.kind == CsKind::Pattern {
            if stroke {
                self.gs.stroke_pattern = pattern;
                self.gs.stroke_color = values;
            } else {
                self.gs.fill_pattern = pattern;
                self.gs.fill_color = values;
            }
            return;
        }
        let (space, values) = if values.len() >= space.components {
            values.truncate(space.components);
            (space, values)
        } else if !values.is_empty() {
            // Wrong number of operands: guess the space from the count (as other viewers do).
            let guessed = match values.len() {
                1 => ColorSpace::gray(),
                3 => ColorSpace::rgb(),
                4 => ColorSpace::device_cmyk(self.doc),
                _ => return,
            };
            (guessed, values)
        } else {
            return;
        };
        if stroke {
            self.gs.stroke_space = space;
            self.gs.stroke_color = values;
        } else {
            self.gs.fill_space = space;
            self.gs.fill_color = values;
        }
    }

    fn color_of(&self, stroke: bool) -> Rgba {
        if let Some(c) = self.forced_color {
            return c;
        }
        let (space, color) = if stroke { (&self.gs.stroke_space, &self.gs.stroke_color) } else { (&self.gs.fill_space, &self.gs.fill_color) };
        if space.kind == CsKind::Pattern {
            return [0, 0, 0, 255];
        }
        space.to_rgb(color)
    }

    // -----------------------------------------------------------------------------------------
    // Clipping and painting

    fn new_mask(&self) -> Option<Mask> {
        let t = self.layers.last()?;
        Mask::new(t.width(), t.height())
    }

    /// Intersects the clip with a path in device space.
    fn clip_device(&mut self, path: &Path, rule: FillRule) {
        let bounds = path.bounds();
        let Some(mut mask) = (match &self.gs.clip {
            Some(m) => Some((**m).clone()),
            None => self.new_mask().map(|mut m| {
                m.data_mut().fill(255);
                m
            }),
        }) else {
            return;
        };
        match skia_path(path, &Matrix::IDENTITY) {
            Some(p) => mask.intersect_path(&p, rule, true, Transform::identity()),
            None => mask.clear(),
        }
        self.gs.clip = Some(Arc::new(mask));
        self.gs.clip_bounds = self.gs.clip_bounds.intersect(&bounds);
    }

    fn clip_with(&mut self, user_path: &Path, rule: FillRule) {
        if !self.painting {
            return;
        }
        let device = user_path.transformed(&self.device_matrix());
        self.clip_device(&device, rule);
    }

    /// The mask to paint with: the clip, combined with the soft mask of the state.
    fn paint_mask(&mut self) -> Option<Arc<Mask>> {
        if self.gs.soft_mask.is_null() {
            return self.gs.clip.clone();
        }
        let soft = self.soft_mask();
        match (&self.gs.clip, soft) {
            (Some(c), Some(s)) => {
                let mut m = (**c).clone();
                for (a, b) in m.data_mut().iter_mut().zip(s.data().iter()) {
                    *a = ((*a as u32 * *b as u32 + 127) / 255) as u8;
                }
                Some(Arc::new(m))
            }
            (None, Some(s)) => Some(s),
            (c, None) => c.clone(),
        }
    }

    fn soft_mask(&mut self) -> Option<Arc<Mask>> {
        if let Some(m) = &self.gs.soft_mask_cache {
            return Some(m.clone());
        }
        let doc = self.doc;
        let mask = self.gs.soft_mask.clone();
        let group = doc.get(&mask, "G");
        let target = self.layers.last()?;
        let (w, h) = (target.width(), target.height());
        if w as i64 * h as i64 > MAX_LAYER_PIXELS {
            return None;
        }
        let mut result = Mask::new(w, h)?;
        if group.is_stream() && self.depth < MAX_DEPTH {
            let luminosity = !doc.get(&mask, "S").is_name_of("Alpha");
            let mut canvas = Pixmap::new(w, h)?;
            if luminosity {
                let bc = doc.get(&mask, "BC");
                let group_dict = doc.get(&group, "Group");
                let mut backdrop = [0u8, 0, 0, 255];
                if let Some(space) = ColorSpace::load(doc, group_dict.get("CS"), &self.resources) {
                    if bc.is_array() && bc.len() >= space.components {
                        let comps: Vec<f64> = (0..bc.len()).map(|i| doc.resolve(bc.at(i)).as_f64(0.0)).collect();
                        backdrop = space.to_rgb(&comps);
                    }
                }
                canvas.fill(tiny_skia::Color::from_rgba8(backdrop[0], backdrop[1], backdrop[2], 255));
            }
            let ctm = self.gs.soft_mask_ctm;
            let resources = self.resources.clone();
            let group_ref = mask.get("G").clone();
            let canvas = {
                let mut sub = self.sub(canvas, self.base);
                sub.gs.ctm = ctm;
                sub.stream_base = ctm;
                sub.run_form(&group_ref, &resources, false);
                sub.layers.pop()?
            };
            let transfer = doc.get(&mask, "TR");
            let transfer = if transfer.is_dict() { Function::load(doc, &transfer) } else { None };
            let table: Vec<u8> = (0..256)
                .map(|i| {
                    let mut out = [i as f64 / 255.0];
                    if let Some(f) = &transfer {
                        f.evaluate(&[i as f64 / 255.0], &mut out);
                    }
                    (out[0].clamp(0.0, 1.0) * 255.0 + 0.5) as u8
                })
                .collect();
            let m = Mask::from_pixmap(canvas.as_ref(), if luminosity { MaskType::Luminance } else { MaskType::Alpha });
            for (o, v) in result.data_mut().iter_mut().zip(m.data().iter()) {
                *o = table[*v as usize];
            }
        }
        let result = Arc::new(result);
        self.gs.soft_mask_cache = Some(result.clone());
        Some(result)
    }

    fn solid_paint(&self, color: Rgba, alpha: f64) -> Paint<'static> {
        let mut paint = Paint::default();
        paint.set_color_rgba8(color[0], color[1], color[2], ((color[3] as f64) * alpha).round().clamp(0.0, 255.0) as u8);
        paint.blend_mode = self.gs.blend;
        paint.anti_alias = true;
        paint
    }

    fn stroke_style(&self) -> Stroke {
        let device = self.device_matrix();
        let scale = device.det().abs().sqrt();
        let mut width = self.gs.line_width;
        // Lines thinner than a pixel are drawn one pixel wide (as all viewers do).
        if width * scale < 1.0 && scale > 0.0 {
            width = 1.0 / scale;
        }
        let mut stroke = Stroke { width: width as f32, miter_limit: self.gs.miter_limit.max(1.0) as f32, line_cap: self.gs.cap, line_join: self.gs.join, dash: None };
        if !self.gs.dash.is_empty() {
            let pattern: Vec<f32> = self.gs.dash.iter().map(|d| d.max(0.001) as f32).collect();
            stroke.dash = StrokeDash::new(pattern, self.gs.dash_phase as f32);
        }
        stroke
    }

    fn fill_path(&mut self, path: &Path, rule: FillRule, stroke: bool, fill: bool) {
        if !self.painting {
            return;
        }
        let device = self.device_matrix();
        if fill {
            if self.gs.fill_space.kind == CsKind::Pattern && self.forced_color.is_none() {
                let pattern = self.gs.fill_pattern.clone();
                let dp = path.transformed(&device);
                self.fill_with_pattern(&dp, rule, &pattern, false);
            } else if let Some(sp) = skia_path(path, &device) {
                let paint = self.solid_paint(self.color_of(false), self.gs.fill_alpha);
                let mask = self.paint_mask();
                if let Some(t) = self.layers.last_mut() {
                    t.fill_path(&sp, &paint, rule, Transform::identity(), mask.as_deref());
                }
            }
        }
        if stroke {
            let style = self.stroke_style();
            let Some(sp) = skia_path(path, &Matrix::IDENTITY) else { return };
            if self.gs.stroke_space.kind == CsKind::Pattern && self.forced_color.is_none() {
                // Stroke with a pattern: fill the outline of the stroke.
                if let Some(outline) = sp.stroke(&style, device.scale_factor().max(1.0) as f32) {
                    let mut p = Path::new();
                    for seg in outline.segments() {
                        match seg {
                            tiny_skia::PathSegment::MoveTo(a) => p.move_to(a.x as f64, a.y as f64),
                            tiny_skia::PathSegment::LineTo(a) => p.line_to(a.x as f64, a.y as f64),
                            tiny_skia::PathSegment::QuadTo(a, b) => p.quad_to(a.x as f64, a.y as f64, b.x as f64, b.y as f64),
                            tiny_skia::PathSegment::CubicTo(a, b, c) => p.cubic_to(a.x as f64, a.y as f64, b.x as f64, b.y as f64, c.x as f64, c.y as f64),
                            tiny_skia::PathSegment::Close => p.close(),
                        }
                    }
                    let pattern = self.gs.stroke_pattern.clone();
                    self.fill_with_pattern(&p.transformed(&device), FillRule::Winding, &pattern, true);
                }
                return;
            }
            let paint = self.solid_paint(self.color_of(true), self.gs.stroke_alpha);
            let mask = self.paint_mask();
            if let Some(t) = self.layers.last_mut() {
                t.stroke_path(&sp, &paint, &style, transform(&device), mask.as_deref());
            }
        }
    }

    /// Renders one cell of a tiling pattern; returns the tile and the pixel -> pattern matrix.
    fn render_tile(&mut self, pattern: &Obj, device: &Matrix) -> Option<(Pixmap, Matrix)> {
        let doc = self.doc;
        let x_step = doc.get(pattern, "XStep").as_f64(0.0).abs();
        let y_step = doc.get(pattern, "YStep").as_f64(0.0).abs();
        let bbox = rect_of(doc, pattern.get("BBox"))?;
        if x_step <= 0.0 || y_step <= 0.0 || self.depth >= MAX_DEPTH {
            return None;
        }
        let ex = device.apply_vector(x_step, 0.0);
        let ey = device.apply_vector(0.0, y_step);
        let w = (ex.x.hypot(ex.y).ceil() as i64).clamp(1, 2048) as u32;
        let h = (ey.x.hypot(ey.y).ceil() as i64).clamp(1, 2048) as u32;
        let pattern_to_pixel = Matrix::scale(w as f64 / x_step, h as f64 / y_step);
        let pixel_to_pattern = pattern_to_pixel.invert()?;
        let uncolored = doc.get(pattern, "PaintType").as_int(1) == 2;
        let content = doc.stream_data(pattern);
        let resources = {
            let r = doc.get(pattern, "Resources");
            if r.is_null() {
                self.resources.clone()
            } else {
                r
            }
        };
        let forced = if uncolored {
            Some(match &self.gs.fill_space.base {
                Some(base) => base.to_rgb(&self.gs.fill_color),
                None => [0, 0, 0, 255],
            })
        } else {
            None
        };
        let mut tile = Pixmap::new(w, h)?;
        // The content is drawn at the neighbouring cells too, for boxes larger than a cell.
        for i in -1..=1 {
            for j in -1..=1 {
                let cell = Rect::new(bbox.x0 + i as f64 * x_step, bbox.y0 + j as f64 * y_step, bbox.x1 + i as f64 * x_step, bbox.y1 + j as f64 * y_step);
                if !cell.intersects(&Rect::new(0.0, 0.0, x_step, y_step)) {
                    continue;
                }
                let mut sub = self.sub(tile, pattern_to_pixel);
                sub.gs.ctm = Matrix::translate(i as f64 * x_step, j as f64 * y_step);
                sub.stream_base = sub.gs.ctm;
                sub.forced_color = forced;
                let mut clip = Path::new();
                clip.rect(bbox.x0, bbox.y0, bbox.width(), bbox.height());
                sub.clip_with(&clip, FillRule::Winding);
                sub.run(&content, &resources);
                tile = sub.layers.pop()?;
            }
        }
        Some((tile, pixel_to_pattern))
    }

    /// Paints a shading into the device area, restricted to a device path.
    fn shade(&mut self, shading: &Obj, device_path: Option<(&Path, FillRule)>, shading_ctm: &Matrix, background: bool) {
        let doc = self.doc;
        let mut area = self.device.intersect(&self.gs.clip_bounds);
        if let Some((p, _)) = device_path {
            area = area.intersect(&p.bounds());
        }
        if let Some(bbox) = rect_of(doc, &doc.get(shading, "BBox")) {
            area = area.intersect(&shading_ctm.map_rect(&bbox));
        }
        if area.is_empty() {
            return;
        }
        let (x0, y0) = (area.x0.floor() as i64, area.y0.floor() as i64);
        let (x1, y1) = (area.x1.ceil() as i64, area.y1.ceil() as i64);
        let Some(image) = render_shading(doc, shading, shading_ctm, (x0, y0, x1 - x0, y1 - y0), background) else { return };
        let mut mask = self.paint_mask();
        if let Some((p, rule)) = device_path {
            let mut m = match &mask {
                Some(m) => (**m).clone(),
                None => match self.new_mask() {
                    Some(mut m) => {
                        m.data_mut().fill(255);
                        m
                    }
                    None => return,
                },
            };
            match skia_path(p, &Matrix::IDENTITY) {
                Some(sp) => m.intersect_path(&sp, rule, true, Transform::identity()),
                None => return,
            }
            mask = Some(Arc::new(m));
        }
        let paint = PixmapPaint { opacity: self.gs.fill_alpha as f32, blend_mode: self.gs.blend, quality: FilterQuality::Nearest };
        if let Some(t) = self.layers.last_mut() {
            t.draw_pixmap(x0 as i32, y0 as i32, image.as_ref(), &paint, Transform::identity(), mask.as_deref());
        }
    }

    /// Fills a device space path with a pattern.
    fn fill_with_pattern(&mut self, device_path: &Path, rule: FillRule, pattern: &Obj, stroke: bool) {
        let doc = self.doc;
        if !pattern.is_dict() {
            return;
        }
        let kind = doc.get(pattern, "PatternType").as_int(1);
        let matrix = matrix_of(doc, pattern.get("Matrix")).unwrap_or(Matrix::IDENTITY);
        let device = matrix.then(&self.stream_base).then(&self.base);
        if kind == 2 {
            let shading = doc.get(pattern, "Shading");
            self.shade(&shading, Some((device_path, rule)), &device, true);
            return;
        }
        let Some((tile, pixel_to_pattern)) = self.render_tile(pattern, &device) else { return };
        let Some(sp) = skia_path(device_path, &Matrix::IDENTITY) else { return };
        let alpha = if stroke { self.gs.stroke_alpha } else { self.gs.fill_alpha };
        let shader = tiny_skia::Pattern::new(tile.as_ref(), SpreadMode::Repeat, FilterQuality::Bilinear, alpha as f32, transform(&pixel_to_pattern.then(&device)));
        let paint = Paint { shader, blend_mode: self.gs.blend, anti_alias: true, ..Default::default() };
        let mask = self.paint_mask();
        if let Some(t) = self.layers.last_mut() {
            t.fill_path(&sp, &paint, rule, Transform::identity(), mask.as_deref());
        }
    }

    // -----------------------------------------------------------------------------------------
    // Text

    fn collect_char(&mut self, glyph: &Glyph, trm: &Matrix, advance: f64) {
        if !self.collect || !self.options.collect_text || self.hidden() {
            return;
        }
        let to_page = trm.then(&self.page_base);
        let origin = to_page.apply(0.0, 0.0);
        let font = self.gs.font.clone();
        let ascent = font.as_ref().map(|f| (f.ascent / 1000.0).clamp(0.5, 1.2)).unwrap_or(0.8);
        let descent = font.as_ref().map(|f| (f.descent / 1000.0).clamp(-0.5, 0.0)).unwrap_or(-0.2);
        let w = advance / if self.gs.font_size != 0.0 { self.gs.font_size } else { 1.0 };
        let bbox = to_page.map_rect(&Rect::new(0.0, descent, w, ascent));
        let end = to_page.apply(w, 0.0);
        let up = to_page.apply_vector(0.0, 1.0);
        let glyph_index = self.current_run().map(|r| r.glyphs.len() as i64 - 1).unwrap_or(-1);
        let c = TextChar {
            text: glyph.text.clone(),
            origin,
            bbox,
            advance: (end.x - origin.x).hypot(end.y - origin.y),
            font_size: up.x.hypot(up.y),
            angle: -(end.y - origin.y).atan2(end.x - origin.x).to_degrees(),
            color: self.color_of(false),
            font,
            run: if self.recording_run { self.run.map(|r| r as i64).unwrap_or(-1) } else { -1 },
            glyph: glyph_index,
        };
        self.renderer.text.push(c);
    }

    fn current_run(&mut self) -> Option<&mut TextRun> {
        if self.recording_run && self.run_depth == self.depth {
            let i = self.run?;
            self.renderer.runs.get_mut(i)
        } else {
            None
        }
    }

    fn begin_run(&mut self, op: &[u8]) {
        if !self.collect || !self.options.collect_text || self.recording_run {
            return;
        }
        let run = TextRun {
            op_start: self.op_start,
            op_end: self.op_end,
            op: op.to_vec(),
            glyphs: Vec::new(),
            after: 0.0,
            text_to_user: self.tm.then(&self.gs.ctm),
            font_name: self.gs.font_name.clone(),
            font: self.gs.font.clone(),
            font_size: self.gs.font_size,
            h_scale: self.gs.h_scale,
            rise: self.gs.rise,
            char_spacing: self.gs.char_spacing,
            word_spacing: self.gs.word_spacing,
            color: self.color_of(false),
            vertical: self.gs.font.as_ref().is_some_and(|f| f.is_vertical()),
            editable: self.top_level && self.depth == 0 && !self.hidden(),
            text: String::new(),
        };
        self.renderer.runs.push(run);
        self.run = Some(self.renderer.runs.len() - 1);
        self.recording_run = true;
        self.run_depth = self.depth;
        self.pending_adjust = 0.0;
    }

    fn end_run(&mut self) {
        if !self.recording_run || self.run_depth != self.depth {
            return;
        }
        let after = self.pending_adjust;
        if let Some(r) = self.current_run() {
            r.after = after;
        }
        self.recording_run = false;
        self.pending_adjust = 0.0;
    }

    fn show_text(&mut self, string: &[u8]) {
        let Some(font) = self.gs.font.clone() else { return };
        let glyphs = font.decode(string);
        let fs = self.gs.font_size;
        let th = self.gs.h_scale;
        let mode = self.gs.render_mode;
        let vertical = font.is_vertical();
        let type3 = font.font_type == FontType::Type3;
        let mut text_path = Path::new(); // user space
        let paint_text = self.painting && !self.hidden() && mode != 3 && mode != 7;
        let mut code_pos = 0;
        for glyph in &glyphs {
            let code_bytes = string[code_pos..(code_pos + glyph.length).min(string.len())].to_vec();
            code_pos += glyph.length;
            let text_to_user = self.tm.then(&self.gs.ctm);
            let mut glyph_to_text = Matrix::new(fs * th, 0.0, 0.0, fs, 0.0, self.gs.rise);
            if vertical {
                glyph_to_text = Matrix::translate(-glyph.origin.x, -glyph.origin.y).then(&glyph_to_text);
            }
            let trm = glyph_to_text.then(&text_to_user);
            if type3 {
                let proc = self.doc.resolve(&font.char_proc(glyph.code));
                if proc.is_stream() && paint_text && self.depth < MAX_DEPTH {
                    // Run the glyph procedure with its own state.
                    self.stack.push(self.gs.clone());
                    let saved_uncolored = self.type3_uncolored;
                    let (saved_tm, saved_tlm, saved_base) = (self.tm, self.tlm, self.stream_base);
                    self.gs.ctm = font.type3_matrix.then(&trm);
                    self.type3_uncolored = false;
                    self.depth += 1;
                    self.stream_base = self.gs.ctm;
                    let saved_path = std::mem::take(&mut self.path);
                    let resources = if font.type3_resources.is_null() { self.resources.clone() } else { font.type3_resources.clone() };
                    let data = self.doc.stream_data(&proc);
                    self.run(&data, &resources);
                    self.path = saved_path;
                    self.stream_base = saved_base;
                    self.depth -= 1;
                    self.type3_uncolored = saved_uncolored;
                    self.tm = saved_tm;
                    self.tlm = saved_tlm;
                    if let Some(g) = self.stack.pop() {
                        self.gs = g;
                    }
                }
            } else if paint_text || mode >= 4 {
                let gp = font.path(glyph);
                if !gp.segs.is_empty() {
                    text_path.append(&gp.transformed(&glyph_to_text.then(&self.tm)));
                }
            }
            let spacing = self.gs.char_spacing + if glyph.word_space { self.gs.word_spacing } else { 0.0 };
            let pending = self.pending_adjust;
            let mut used_adjust = false;
            if let Some(run) = self.current_run() {
                let displacement = if vertical { glyph.vertical * fs + spacing } else { (glyph.width * fs + spacing) * th };
                run.glyphs.push(RunGlyph { code: code_bytes, before: pending, displacement });
                run.text.push_str(&glyph.text);
                used_adjust = true;
            }
            if used_adjust {
                self.pending_adjust = 0.0;
            }
            if vertical {
                let ty = glyph.vertical * fs + spacing;
                self.collect_char(glyph, &trm, ty.abs());
                self.tm = Matrix::translate(0.0, ty).then(&self.tm);
            } else {
                let advance = (glyph.width * fs + spacing) * th;
                self.collect_char(glyph, &trm, glyph.width * fs * th);
                self.tm = Matrix::translate(advance, 0.0).then(&self.tm);
            }
        }
        if text_path.segs.is_empty() {
            return;
        }
        if paint_text {
            let fill = matches!(mode, 0 | 2 | 4 | 6);
            let stroke = matches!(mode, 1 | 2 | 5 | 6);
            self.fill_path(&text_path, FillRule::Winding, stroke, fill);
        }
        if mode >= 4 {
            let device = text_path.transformed(&self.device_matrix());
            self.text_clip.append(&device);
            self.text_clip_active = true;
        }
    }

    fn show_text_array(&mut self, array: &Obj) {
        let vertical = self.gs.font.as_ref().is_some_and(|f| f.is_vertical());
        for item in array.array_items().to_vec() {
            if item.is_string() {
                self.show_text(item.bytes());
            } else if item.is_number() {
                let v = item.as_f64(0.0);
                self.pending_adjust += v;
                let adjust = v / 1000.0 * self.gs.font_size;
                self.tm = if vertical { Matrix::translate(0.0, -adjust) } else { Matrix::translate(-adjust * self.gs.h_scale, 0.0) }.then(&self.tm);
            }
        }
    }

    // -----------------------------------------------------------------------------------------
    // XObjects and images

    fn do_xobject(&mut self, name: &[u8]) {
        let r = self.doc.get(&self.resources, "XObject").get(&String::from_utf8_lossy(name)).clone();
        let xobject = self.doc.resolve(&r);
        if !xobject.is_stream() {
            return;
        }
        let oc = self.doc.get(&xobject, "OC");
        if !oc.is_null() && self.renderer.is_hidden(&oc) {
            return;
        }
        let subtype = self.doc.get(&xobject, "Subtype");
        if subtype.is_name_of("Image") {
            self.draw_image(&xobject, false);
        } else if subtype.is_name_of("Form") {
            let resources = self.resources.clone();
            self.run_form(&r, &resources, false);
        }
    }

    fn draw_image(&mut self, image: &Obj, inline: bool) {
        let want_paint = self.painting;
        let want_collect = self.collect && self.options.collect_images;
        if !want_paint && !want_collect {
            return;
        }
        let doc = self.doc;
        let unit_to_page = self.gs.ctm.then(&self.page_base);
        if want_collect && !doc.get(image, if inline { "IM" } else { "ImageMask" }).as_bool(false) {
            let w = doc.get(image, if inline { "W" } else { "Width" }).as_int(0).max(0) as u32;
            let h = doc.get(image, if inline { "H" } else { "Height" }).as_int(0).max(0) as u32;
            self.renderer.images.push(PageImage {
                bbox: unit_to_page.map_rect(&Rect::new(0.0, 0.0, 1.0, 1.0)),
                transform: unit_to_page,
                width: w,
                height: h,
                op_start: self.op_start,
                op_end: self.op_end,
                editable: self.top_level && self.depth == 0,
                object: image.clone(),
            });
        }
        if !want_paint {
            return;
        }
        let fill = self.color_of(false);
        let Some(decoded) = decode_image(doc, image, &self.resources, fill, inline, 64 * 1024 * 1024) else { return };
        let (w, h) = (decoded.pixmap.width() as f64, decoded.pixmap.height() as f64);
        let unit_to_image = Matrix::new(1.0 / w, 0.0, 0.0, -1.0 / h, 0.0, 1.0);
        let device = unit_to_image.then(&self.device_matrix());
        if decoded.is_mask && self.gs.fill_space.kind == CsKind::Pattern && self.forced_color.is_none() {
            // Stencil mask filled with a pattern: fill the image area.
            let mut area = Path::new();
            area.rect(0.0, 0.0, 1.0, 1.0);
            let pattern = self.gs.fill_pattern.clone();
            self.fill_with_pattern(&area.transformed(&self.device_matrix()), FillRule::Winding, &pattern, false);
            return;
        }
        let interpolate = doc.get(image, if inline { "I" } else { "Interpolate" }).as_bool(false);
        // Smooth when scaled down; sharp when scaled up a lot (scans of line art stay crisp).
        let scale = device.det().abs().sqrt();
        let quality = if interpolate || scale < 2.0 { FilterQuality::Bicubic } else { FilterQuality::Nearest };
        let paint = PixmapPaint { opacity: self.gs.fill_alpha as f32, blend_mode: self.gs.blend, quality };
        let mask = self.paint_mask();
        if let Some(t) = self.layers.last_mut() {
            t.draw_pixmap(0, 0, decoded.pixmap.as_ref(), &paint, transform(&device), mask.as_deref());
        }
    }

    fn inline_image(&mut self, lexer: &mut Lexer) {
        let mut dict = Dict::new();
        loop {
            let key = lexer.object(false);
            if key.is_end() {
                return;
            }
            if key.is_op_of("ID") {
                break;
            }
            if !key.is_name() {
                continue;
            }
            let value = lexer.object(false);
            if value.is_end() {
                return;
            }
            dict.insert(key.bytes().to_vec(), value);
        }
        let data = lexer.data;
        // One white-space character follows ID.
        let start = lexer.pos + 1;
        if start > data.len() {
            return;
        }
        fn value(dict: &Dict, a: &str, b: &str) -> Obj {
            dict.get(a.as_bytes()).or_else(|| dict.get(b.as_bytes())).cloned().unwrap_or(Obj::Null)
        }
        let filter = value(&dict, "Filter", "F");
        let mut end: Option<usize> = None;
        if filter.is_null() || (filter.is_array() && filter.is_empty()) {
            let w = value(&dict, "Width", "W").as_int(0);
            let h = value(&dict, "Height", "H").as_int(0);
            let mask = value(&dict, "ImageMask", "IM").as_bool(false);
            let bpc = if mask { 1 } else { value(&dict, "BitsPerComponent", "BPC").as_int(8) };
            let cs = value(&dict, "ColorSpace", "CS");
            let comps = match cs.name_str() {
                "RGB" | "DeviceRGB" | "CalRGB" => 3,
                "CMYK" | "DeviceCMYK" => 4,
                "G" | "DeviceGray" | "I" | "Indexed" | "" if !cs.is_array() => 1,
                _ => ColorSpace::load(self.doc, &cs, &self.resources).map(|s| s.components.max(1)).unwrap_or(1) as i64,
            };
            let length = (w * comps * bpc + 7) / 8 * h;
            if length > 0 && start + length as usize <= data.len() {
                end = Some(start + length as usize);
            }
        }
        let mut ei_pos = None;
        let mut search = end.unwrap_or(start);
        while let Some(found) = super::object::find(data, b"EI", search) {
            let before = found == 0 || is_white(data[found - 1]) || end == Some(found);
            let after = found + 2 >= data.len() || is_white(data[found + 2]) || is_delimiter(data[found + 2]);
            if before && after {
                ei_pos = Some(found);
                break;
            }
            search = found + 2;
        }
        let Some(ei) = ei_pos else {
            lexer.pos = data.len();
            return;
        };
        let end = end.unwrap_or_else(|| {
            let mut e = ei;
            while e > start && is_white(data[e - 1]) {
                e -= 1;
            }
            e
        });
        lexer.pos = ei + 2;
        self.op_end = ei + 2;
        // Expand abbreviations of filter names and colour spaces.
        let expand = |o: &Obj| Obj::name(expand_name(o.name_str()));
        if filter.is_name() {
            dict.insert(b"Filter".to_vec(), expand(&filter));
        } else if filter.is_array() {
            dict.insert(b"Filter".to_vec(), Obj::array(filter.array_items().iter().map(expand).collect()));
        }
        if let Some(dp) = dict.get(b"DP".as_slice()).cloned() {
            dict.insert(b"DecodeParms".to_vec(), dp);
        }
        let cs = value(&dict, "ColorSpace", "CS");
        if cs.is_name() {
            let full = match cs.name_str() {
                "G" => "DeviceGray",
                "RGB" => "DeviceRGB",
                "CMYK" => "DeviceCMYK",
                other => other,
            };
            dict.insert(b"CS".to_vec(), Obj::name(full));
        } else if cs.is_array() && !cs.is_empty() && cs.at(0).is_name_of("I") {
            let mut a = cs.array_items().to_vec();
            a[0] = Obj::name("Indexed");
            dict.insert(b"CS".to_vec(), Obj::array(a));
        }
        if self.hidden() {
            return;
        }
        let image = Obj::stream(dict, data[start.min(end)..end].to_vec());
        self.draw_image(&image, true);
    }

    fn run_form(&mut self, form_ref: &Obj, parent_resources: &Obj, annotation: bool) {
        let doc = self.doc;
        let form = doc.resolve(form_ref);
        if !form.is_stream() || self.depth >= MAX_DEPTH {
            return;
        }
        let num = form_ref.as_ref().map(|r| r.num);
        if let Some(n) = num {
            if self.forms.contains(&n) {
                return; // a form that contains itself
            }
            self.forms.push(n);
        }
        let group = doc.get(&form, "Group");
        let transparency_group = group.is_dict() && doc.get(&group, "S").is_name_of("Transparency");
        let needs_layer = !annotation
            && transparency_group
            && self.painting
            && (self.gs.fill_alpha < 1.0 || self.gs.blend != BlendMode::SourceOver || !self.gs.soft_mask.is_null())
            && (self.device.width() * self.device.height()) as i64 <= MAX_LAYER_PIXELS;
        if needs_layer {
            // The group is painted as a whole, then composited with the alpha, blend mode and
            // soft mask of the state.
            let mask = self.paint_mask();
            let saved = self.gs.clone();
            let (w, h) = self.layers.last().map(|t| (t.width(), t.height())).unwrap_or((1, 1));
            if let Some(layer) = Pixmap::new(w, h) {
                self.layers.push(layer);
                self.gs.fill_alpha = 1.0;
                self.gs.stroke_alpha = 1.0;
                self.gs.blend = BlendMode::SourceOver;
                self.gs.soft_mask = Obj::Null;
                self.gs.soft_mask_cache = None;
                self.form_body(&form, parent_resources);
                let layer = self.layers.pop();
                self.gs = saved;
                if let (Some(layer), Some(t)) = (layer, self.layers.last_mut()) {
                    let paint = PixmapPaint { opacity: self.gs.fill_alpha as f32, blend_mode: self.gs.blend, quality: FilterQuality::Nearest };
                    t.draw_pixmap(0, 0, layer.as_ref(), &paint, Transform::identity(), mask.as_deref());
                }
            }
        } else {
            self.form_body(&form, parent_resources);
        }
        if let Some(n) = num {
            self.forms.retain(|f| *f != n);
        }
    }

    fn form_body(&mut self, form: &Obj, parent_resources: &Obj) {
        let doc = self.doc;
        self.stack.push(self.gs.clone());
        let saved_base = self.stream_base;
        let saved_path = std::mem::take(&mut self.path);
        let (saved_tm, saved_tlm, saved_marked) = (self.tm, self.tlm, self.marked_depth);
        if let Some(m) = matrix_of(doc, form.get("Matrix")) {
            self.gs.ctm = m.then(&self.gs.ctm);
        }
        if let Some(bbox) = rect_of(doc, form.get("BBox")) {
            let mut clip = Path::new();
            clip.rect(bbox.x0, bbox.y0, bbox.width(), bbox.height());
            self.clip_with(&clip, FillRule::Winding);
        }
        self.stream_base = self.gs.ctm;
        let mut resources = doc.get(form, "Resources");
        if resources.is_null() {
            resources = parent_resources.clone();
        }
        self.depth += 1;
        let data = doc.stream_data(form);
        self.run(&data, &resources);
        self.depth -= 1;
        self.marked_depth = saved_marked;
        self.path = saved_path;
        self.tm = saved_tm;
        self.tlm = saved_tlm;
        self.stream_base = saved_base;
        if let Some(g) = self.stack.pop() {
            self.gs = g;
        }
    }

    fn draw_annotations(&mut self, page: &Page) {
        let doc = self.doc;
        let annots = doc.get(&page.dict, "Annots");
        for i in 0..annots.len() {
            let annot = doc.resolve(annots.at(i));
            if !annot.is_dict() {
                continue;
            }
            let flags = doc.get(&annot, "F").as_int(0);
            if flags & 2 != 0 {
                continue; // Hidden
            }
            if if self.options.printing { flags & 4 == 0 } else { flags & 32 != 0 } {
                continue; // not printed / NoView
            }
            if doc.get(&annot, "Subtype").is_name_of("Popup") {
                continue;
            }
            let oc = doc.get(&annot, "OC");
            if !oc.is_null() && self.renderer.is_hidden(&oc) {
                continue;
            }
            let ap = doc.get(&annot, "AP");
            let mut normal_ref = ap.get("N").clone();
            let mut normal = doc.resolve(&normal_ref);
            if normal.is_dict() && !normal.is_stream() {
                let state = doc.get(&annot, "AS");
                normal_ref = normal.get(state.name_str()).clone();
                normal = doc.resolve(&normal_ref);
            }
            if !normal.is_stream() {
                continue;
            }
            let (Some(rect), Some(bbox)) = (rect_of(doc, annot.get("Rect")), rect_of(doc, normal.get("BBox"))) else { continue };
            let matrix = matrix_of(doc, normal.get("Matrix")).unwrap_or(Matrix::IDENTITY);
            let t = matrix.map_rect(&bbox);
            if t.width() <= 0.0 || t.height() <= 0.0 {
                continue;
            }
            // ISO 32000-1, 12.5.5: the transformed box is fitted into the rectangle.
            let fit = Matrix::translate(-t.x0, -t.y0).then(&Matrix::scale(rect.width() / t.width(), rect.height() / t.height())).then(&Matrix::translate(rect.x0, rect.y0));
            let saved = std::mem::replace(&mut self.gs, GState::new(self.device));
            self.gs.clip = saved.clip.clone();
            self.gs.clip_bounds = saved.clip_bounds;
            self.gs.ctm = fit;
            self.run_form(&normal_ref, &page.resources, true);
            self.gs = saved;
        }
    }
}

fn cap_of(v: i64) -> LineCap {
    match v {
        1 => LineCap::Round,
        2 => LineCap::Square,
        _ => LineCap::Butt,
    }
}

fn join_of(v: i64) -> LineJoin {
    match v {
        1 => LineJoin::Round,
        2 => LineJoin::Bevel,
        _ => LineJoin::Miter,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Renders a page with a filled rectangle, a stroked line and a text in a standard font.
    #[test]
    fn renders_a_simple_page() {
        let content = b"1 0 0 rg 10 10 50 50 re f 0 0 1 RG 4 w 0 100 m 100 0 l S BT /F1 24 Tf 10 70 Td (Hi) Tj ET";
        let pdf = format!(
            "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 100]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n4 0 obj<</Length {}>>stream\n{}\nendstream endobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF",
            content.len(),
            String::from_utf8_lossy(content)
        );
        let doc = Document::load(pdf.into_bytes(), b"");
        assert_eq!(doc.page_count(), 1);
        let mut r = Renderer::new(&doc);
        let pixmap = r.render(0, 2.0, &RenderOptions::default()).unwrap();
        assert_eq!((pixmap.width(), pixmap.height()), (200, 200));
        // The red square covers (10..60, 40..90) in points from the top.
        let p = pixmap.pixel(60, 150).unwrap();
        assert_eq!((p.red(), p.green(), p.blue()), (255, 0, 0));
        let p = pixmap.pixel(190, 10).unwrap();
        assert_eq!((p.red(), p.green(), p.blue()), (255, 255, 255));
        let text = r.extract_text(0);
        let s: String = text.iter().map(|c| c.text.as_str()).collect();
        assert_eq!(s, "Hi");
        assert!((text[0].origin.x - 10.0).abs() < 0.01 && (text[0].origin.y - 30.0).abs() < 0.01);
        assert_eq!(r.runs.len(), 1);
    }

    /// Renders every page of the PDF files in PDF_CORPUS to PNG files in PDF_OUT.
    #[test]
    #[ignore]
    fn renders_corpus() {
        let (Ok(dir), Ok(out)) = (std::env::var("PDF_CORPUS"), std::env::var("PDF_OUT")) else { return };
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            let doc = Document::load(std::fs::read(&path).unwrap(), b"");
            let name = path.file_stem().unwrap().to_string_lossy().to_string();
            let start = std::time::Instant::now();
            let mut r = Renderer::new(&doc);
            for i in 0..doc.page_count().min(3) {
                if let Some(p) = r.render(i, 1.0, &RenderOptions::default()) {
                    p.save_png(format!("{out}/{name}-{i}.png")).unwrap();
                }
                let text: String = r.extract_text(i).iter().map(|c| c.text.as_str()).take(60).collect();
                println!("{name} {i}: {:?}", text);
            }
            println!("{name}: {} pages, {:?}", doc.page_count(), start.elapsed());
        }
    }
}
