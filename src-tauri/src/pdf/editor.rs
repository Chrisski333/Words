// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Editing PDF pages. All changes are made to the objects of a Document (as changed or new
// objects) and written by the saver, by default as an incremental update.
//
// - Text: deleting characters keeps the layout of the rest (the deleted glyphs become gaps of
//   the same width in a TJ operator); changing a text run deletes it and writes the new text
//   at the same place, size and colour in a similar font; new text can be added anywhere. New
//   text is written with embedded system fonts (embed.rs), so all characters can be used.
// - Annotations: highlight, underline and strike out text, notes, removing annotations. Every
//   new annotation gets an appearance stream.
// - Pictures: inserting (with transparency, JPEG kept as it is), moving, scaling, removing.
// - Forms: filling text fields, check boxes, radio buttons and choice fields (with new
//   appearance streams).
// - Pages: rotating, deleting, inserting blank pages, moving.
// - Document information: title, author, subject, keywords.
// Every change can be undone.

use std::collections::{BTreeMap, BTreeSet};

use super::document::Document;
use super::embed::{add_resource, families_like, TextWriter};
use super::filters::flate_encode;
use super::geom::{Matrix, Point, Rect};
use super::object::{fmt_num, serialize, Dict, Obj, Ref};
use super::render::{rect_of, Renderer, TextRun};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Markup {
    Highlight,
    Underline,
    StrikeOut,
}

pub enum ImageData {
    /// Straight (not premultiplied) RGBA pixels.
    Rgba { width: u32, height: u32, pixels: Vec<u8> },
    /// A JPEG file, embedded as it is.
    Jpeg { width: u32, height: u32, components: u8, data: Vec<u8> },
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct FormField {
    /// The object number of the widget annotation.
    pub id: i32,
    pub name: String,
    /// "text", "checkbox", "radio", "combo", "list", "button" or "signature".
    pub kind: String,
    /// The widget rectangle in page coordinates.
    pub rect: Rect,
    pub value: String,
    pub checked: bool,
    pub options: Vec<String>,
    pub multiline: bool,
    pub read_only: bool,
}

fn n(v: f64) -> String {
    fmt_num(v)
}

fn matrix_ops(m: &Matrix) -> String {
    format!("{} {} {} {} {} {}", n(m.a), n(m.b), n(m.c), n(m.d), n(m.e), n(m.f))
}

fn color_ops(c: [u8; 4], stroke: bool) -> String {
    format!("{} {} {} {}\n", n(c[0] as f64 / 255.0), n(c[1] as f64 / 255.0), n(c[2] as f64 / 255.0), if stroke { "RG" } else { "rg" })
}

fn rect_obj(r: &Rect) -> Obj {
    Obj::array(vec![Obj::num(r.x0), Obj::num(r.y0), Obj::num(r.x1), Obj::num(r.y1)])
}

fn color_array(c: [u8; 4]) -> Obj {
    Obj::array((0..3).map(|i| Obj::num(c[i] as f64 / 255.0)).collect())
}

fn compressed(mut dict: Dict, data: &[u8]) -> Obj {
    dict.insert(b"Filter".to_vec(), Obj::name("FlateDecode"));
    Obj::stream(dict, flate_encode(data))
}

fn r(num: i32) -> Obj {
    Obj::reference(Ref::new(num, 0))
}

/// The current time as a PDF date (UTC).
pub fn pdf_date() -> Obj {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    let (days, rest) = (secs.div_euclid(86400), secs.rem_euclid(86400));
    // Civil date from days since 1970-01-01 (H. Hinnant's algorithm).
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    Obj::str(format!("D:{y:04}{m:02}{d:02}{:02}{:02}{:02}Z", rest / 3600, rest / 60 % 60, rest % 60))
}

/// Rebuilds a text operator with some glyphs replaced by gaps of the same width.
fn rebuild_run(run: &TextRun, removed: &BTreeSet<usize>) -> Vec<u8> {
    let scale = run.font_size * if run.vertical { 1.0 } else { run.h_scale };
    let mut parts: Vec<String> = Vec::new();
    for (i, g) in run.glyphs.iter().enumerate() {
        if g.before.abs() > 1e-9 {
            parts.push(n(g.before));
        }
        if removed.contains(&i) {
            let gap = if scale != 0.0 { -g.displacement * 1000.0 / scale } else { 0.0 };
            parts.push(n(gap));
        } else {
            let hex: String = g.code.iter().map(|b| format!("{b:02X}")).collect();
            parts.push(format!("<{hex}>"));
        }
    }
    if run.after.abs() > 1e-9 {
        parts.push(n(run.after));
    }
    let array = format!("[{}] TJ", parts.join(" "));
    match run.op.as_slice() {
        b"'" => format!("T* {array}"),
        b"\"" => format!("{} Tw {} Tc T* {array}", n(run.word_spacing), n(run.char_spacing)),
        _ => array,
    }
    .into_bytes()
}

fn splice(content: &mut Vec<u8>, start: usize, end: usize, with: &[u8]) -> bool {
    if start >= end || end > content.len() {
        return false;
    }
    content.splice(start..end, with.iter().copied());
    true
}

pub struct Editor {
    undo: Vec<BTreeMap<i32, Obj>>,
    redo: Vec<BTreeMap<i32, Obj>>,
    saved: BTreeMap<i32, Obj>,
}

impl Editor {
    pub fn new(doc: &Document) -> Editor {
        Editor { undo: Vec::new(), redo: Vec::new(), saved: doc.changed_objects().clone() }
    }

    fn checkpoint(&mut self, doc: &Document) {
        self.undo.push(doc.changed_objects().clone());
        if self.undo.len() > 100 {
            self.undo.remove(0);
        }
        self.redo.clear();
    }

    pub fn can_undo(&self) -> bool {
        !self.undo.is_empty()
    }
    pub fn can_redo(&self) -> bool {
        !self.redo.is_empty()
    }
    pub fn undo(&mut self, doc: &mut Document) {
        if let Some(state) = self.undo.pop() {
            self.redo.push(doc.changed_objects().clone());
            doc.set_changed_objects(state);
        }
    }
    pub fn redo(&mut self, doc: &mut Document) {
        if let Some(state) = self.redo.pop() {
            self.undo.push(doc.changed_objects().clone());
            doc.set_changed_objects(state);
        }
    }
    pub fn is_modified(&self, doc: &Document) -> bool {
        let now = doc.changed_objects();
        now.len() != self.saved.len() || now.iter().any(|(k, v)| self.saved.get(k).is_none_or(|s| serialize(s) != serialize(v)))
    }
    pub fn set_saved(&mut self, doc: &Document) {
        self.saved = doc.changed_objects().clone();
    }

    // -----------------------------------------------------------------------------------------
    // Helpers

    fn valid(doc: &Document, page: usize) -> bool {
        page < doc.page_count() && doc.page(page).r#ref.num > 0
    }

    fn set_page(doc: &mut Document, page: usize, dict: Obj) {
        let num = doc.page(page).r#ref.num;
        doc.set_object(num, dict);
        doc.refresh_pages();
    }

    fn user_to_page(doc: &Document, page: usize) -> Matrix {
        Renderer::page_transform(doc.page(page), 1.0)
    }

    fn page_to_user(doc: &Document, page: usize) -> Matrix {
        Self::user_to_page(doc, page).invert().unwrap_or(Matrix::IDENTITY)
    }

    fn set_page_content(doc: &mut Document, page: usize, content: &[u8]) {
        let num = doc.add_object(compressed(Dict::new(), content));
        let mut dict = doc.page(page).dict.clone();
        dict.set("Contents", r(num));
        Self::set_page(doc, page, dict);
    }

    fn own_resources(doc: &Document, page: usize) -> Obj {
        let res = doc.resolve(&doc.page(page).resources);
        Obj::dict(res.dict_items().clone())
    }

    /// Sets the resources of a page and appends operators to its content (the old content is
    /// wrapped in q … Q so that its state does not affect the new operators).
    fn append(doc: &mut Document, page: usize, resources: Obj, ops: &[u8]) {
        let mut dict = doc.page(page).dict.clone();
        dict.set("Resources", resources);
        Self::set_page(doc, page, dict);
        let mut content = b"q\n".to_vec();
        content.extend(Renderer::page_content(doc, doc.page(page)));
        content.extend_from_slice(b"\nQ\n");
        content.extend_from_slice(ops);
        Self::set_page_content(doc, page, &content);
    }

    fn runs(doc: &Document, page: usize) -> Vec<TextRun> {
        let mut renderer = Renderer::new(doc);
        renderer.extract_text(page);
        std::mem::take(&mut renderer.runs)
    }

    fn add_annotation(doc: &mut Document, page: usize, annot: Dict) {
        let num = doc.add_object(Obj::dict(annot));
        let mut dict = doc.page(page).dict.clone();
        let mut annots = doc.resolve(dict.get("Annots")).array_items().to_vec();
        annots.push(r(num));
        dict.set("Annots", Obj::array(annots));
        Self::set_page(doc, page, dict);
    }

    // -----------------------------------------------------------------------------------------
    // Text

    /// Deletes characters, given as (run, glyph) pairs of the text of the page.
    pub fn delete_text(&mut self, doc: &mut Document, page: usize, glyphs: &[(usize, usize)]) -> bool {
        if !Self::valid(doc, page) || glyphs.is_empty() {
            return false;
        }
        let runs = Self::runs(doc, page);
        let mut by_run: BTreeMap<usize, BTreeSet<usize>> = BTreeMap::new();
        for &(run, glyph) in glyphs {
            if runs.get(run).is_some_and(|r| r.editable) {
                by_run.entry(run).or_default().insert(glyph);
            }
        }
        if by_run.is_empty() {
            return false;
        }
        let mut content = Renderer::page_content(doc, doc.page(page));
        // From the end, so that the earlier byte ranges stay valid.
        let mut order: Vec<usize> = by_run.keys().copied().collect();
        order.sort_by_key(|i| std::cmp::Reverse(runs[*i].op_start));
        for i in order {
            let run = &runs[i];
            splice(&mut content, run.op_start, run.op_end, &rebuild_run(run, &by_run[&i]));
        }
        self.checkpoint(doc);
        Self::set_page_content(doc, page, &content);
        true
    }

    /// Replaces the text of a run with new text at the same place, size and colour.
    pub fn replace_run(&mut self, doc: &mut Document, page: usize, run_index: usize, text: &str) -> bool {
        if !Self::valid(doc, page) {
            return false;
        }
        let runs = Self::runs(doc, page);
        let Some(run) = runs.get(run_index).filter(|r| r.editable).cloned() else { return false };
        let mut content = Renderer::page_content(doc, doc.page(page));
        let all: BTreeSet<usize> = (0..run.glyphs.len()).collect();
        if !splice(&mut content, run.op_start, run.op_end, &rebuild_run(&run, &all)) {
            return false;
        }
        self.checkpoint(doc);
        let mut resources = Self::own_resources(doc, page);
        let mut ops = Vec::new();
        if !text.is_empty() {
            let (family, bold, italic, serif, fixed) = match &run.font {
                Some(f) => (f.family_name(), f.bold, f.italic, f.serif, f.fixed_pitch),
                None => (String::new(), false, false, false, false),
            };
            let mut writer = TextWriter::new(&families_like(&family, serif, fixed), bold, italic);
            let show = writer.show(text, run.font_size);
            let mut head = format!("q\n{} cm\n{}BT\n", matrix_ops(&run.text_to_user), color_ops(run.color, false));
            if (run.h_scale - 1.0).abs() > 1e-6 {
                head.push_str(&format!("{} Tz\n", n(run.h_scale * 100.0)));
            }
            if run.rise.abs() > 1e-6 {
                head.push_str(&format!("{} Ts\n", n(run.rise)));
            }
            ops = head.into_bytes();
            ops.extend(show);
            ops.extend_from_slice(b"ET\nQ\n");
            writer.finish(doc, &mut resources, &mut ops);
        }
        let mut dict = doc.page(page).dict.clone();
        dict.set("Resources", resources);
        Self::set_page(doc, page, dict);
        let mut all_content = b"q\n".to_vec();
        all_content.extend(content);
        all_content.extend_from_slice(b"\nQ\n");
        all_content.extend(ops);
        Self::set_page_content(doc, page, &all_content);
        true
    }

    /// Adds text; baseline is the start of the first line in page coordinates.
    #[allow(clippy::too_many_arguments)]
    pub fn add_text(&mut self, doc: &mut Document, page: usize, baseline: Point, text: &str, families: &[String], bold: bool, italic: bool, size: f64, color: [u8; 4]) -> bool {
        if !Self::valid(doc, page) || text.trim().is_empty() || size <= 0.0 {
            return false;
        }
        self.checkpoint(doc);
        let mut resources = Self::own_resources(doc, page);
        let to_user = Self::page_to_user(doc, page);
        let mut writer = TextWriter::new(families, bold, italic);
        let mut ops = Vec::new();
        for (i, line) in text.split('\n').enumerate() {
            if line.is_empty() {
                continue;
            }
            let origin = Point::new(baseline.x, baseline.y + i as f64 * size * 1.2);
            let text_to_user = Matrix::new(1.0, 0.0, 0.0, -1.0, origin.x, origin.y).then(&to_user);
            ops.extend_from_slice(format!("q\n{} cm\n{}BT\n", matrix_ops(&text_to_user), color_ops(color, false)).as_bytes());
            ops.extend(writer.show(line, size));
            ops.extend_from_slice(b"ET\nQ\n");
        }
        writer.finish(doc, &mut resources, &mut ops);
        Self::append(doc, page, resources, &ops);
        true
    }

    // -----------------------------------------------------------------------------------------
    // Annotations

    pub fn add_markup(&mut self, doc: &mut Document, page: usize, rects: &[Rect], kind: Markup, color: [u8; 4]) -> bool {
        if !Self::valid(doc, page) || rects.is_empty() {
            return false;
        }
        self.checkpoint(doc);
        let to_user = Self::page_to_user(doc, page);
        let mut quads = Vec::new();
        let mut bounds: Option<Rect> = None;
        let mut appearance = String::new();
        for rc in rects {
            // QuadPoints: upper left, upper right, lower left, lower right (user space).
            let ul = to_user.apply(rc.x0, rc.y0);
            let ur = to_user.apply(rc.x1, rc.y0);
            let ll = to_user.apply(rc.x0, rc.y1);
            let lr = to_user.apply(rc.x1, rc.y1);
            for p in [ul, ur, ll, lr] {
                quads.push(Obj::num(p.x));
                quads.push(Obj::num(p.y));
            }
            let user = to_user.map_rect(rc);
            bounds = Some(bounds.map_or(user, |b| b.union(&user)));
            if kind == Markup::Highlight {
                appearance.push_str(&format!(
                    "{} {} m {} {} l {} {} l {} {} l h f\n",
                    n(ul.x), n(ul.y), n(ur.x), n(ur.y), n(lr.x), n(lr.y), n(ll.x), n(ll.y)
                ));
            } else {
                // A line along the bottom (underline) or through the middle (strike out).
                let t = if kind == Markup::Underline { 0.08 } else { 0.45 };
                let a = Point::new(ll.x + (ul.x - ll.x) * t, ll.y + (ul.y - ll.y) * t);
                let b = Point::new(lr.x + (ur.x - lr.x) * t, lr.y + (ur.y - lr.y) * t);
                let width = ((ul.x - ll.x).hypot(ul.y - ll.y) / 14.0).max(0.5);
                appearance.push_str(&format!("{} w {} {} m {} {} l S\n", n(width), n(a.x), n(a.y), n(b.x), n(b.y)));
            }
        }
        let bounds = bounds.unwrap().adjusted(1.0);
        let mut form = Dict::new();
        form.insert(b"Type".to_vec(), Obj::name("XObject"));
        form.insert(b"Subtype".to_vec(), Obj::name("Form"));
        form.insert(b"BBox".to_vec(), rect_obj(&bounds));
        let content = if kind == Markup::Highlight {
            let mut gs = Dict::new();
            gs.insert(b"Type".to_vec(), Obj::name("ExtGState"));
            gs.insert(b"BM".to_vec(), Obj::name("Multiply"));
            let mut states = Dict::new();
            states.insert(b"GS0".to_vec(), Obj::dict(gs));
            let mut res = Dict::new();
            res.insert(b"ExtGState".to_vec(), Obj::dict(states));
            form.insert(b"Resources".to_vec(), Obj::dict(res));
            format!("/GS0 gs\n{}{appearance}", color_ops(color, false))
        } else {
            format!("{}{appearance}", color_ops(color, true))
        };
        let form = doc.add_object(compressed(form, content.as_bytes()));
        let subtype = match kind {
            Markup::Highlight => "Highlight",
            Markup::Underline => "Underline",
            Markup::StrikeOut => "StrikeOut",
        };
        let mut annot = Dict::new();
        annot.insert(b"Type".to_vec(), Obj::name("Annot"));
        annot.insert(b"Subtype".to_vec(), Obj::name(subtype));
        annot.insert(b"Rect".to_vec(), rect_obj(&bounds));
        annot.insert(b"QuadPoints".to_vec(), Obj::array(quads));
        annot.insert(b"C".to_vec(), color_array(color));
        annot.insert(b"F".to_vec(), Obj::int(4));
        annot.insert(b"M".to_vec(), pdf_date());
        annot.insert(b"P".to_vec(), Obj::reference(doc.page(page).r#ref));
        let mut ap = Dict::new();
        ap.insert(b"N".to_vec(), r(form));
        annot.insert(b"AP".to_vec(), Obj::dict(ap));
        Self::add_annotation(doc, page, annot);
        true
    }

    /// Adds a note (a text annotation with an icon) at a position in page coordinates.
    pub fn add_note(&mut self, doc: &mut Document, page: usize, position: Point, text: &str, author: &str) -> bool {
        if !Self::valid(doc, page) {
            return false;
        }
        self.checkpoint(doc);
        let corner = Self::page_to_user(doc, page).apply(position.x, position.y);
        let rect = Rect::new(corner.x, corner.y - 20.0, corner.x + 20.0, corner.y);
        let mut form = Dict::new();
        form.insert(b"Type".to_vec(), Obj::name("XObject"));
        form.insert(b"Subtype".to_vec(), Obj::name("Form"));
        form.insert(b"BBox".to_vec(), rect_obj(&Rect::new(0.0, 0.0, 20.0, 20.0)));
        let icon = b"1 0.85 0.2 rg 0.35 0.3 0 RG 0.8 w 0.5 0.5 19 19 re B\n0.35 0.3 0 RG 1 w 4 14.5 m 16 14.5 l S 4 10.5 m 16 10.5 l S 4 6.5 m 12 6.5 l S\n";
        let form = doc.add_object(compressed(form, icon));
        let mut annot = Dict::new();
        annot.insert(b"Type".to_vec(), Obj::name("Annot"));
        annot.insert(b"Subtype".to_vec(), Obj::name("Text"));
        annot.insert(b"Rect".to_vec(), rect_obj(&rect));
        annot.insert(b"Contents".to_vec(), Obj::text(text));
        if !author.is_empty() {
            annot.insert(b"T".to_vec(), Obj::text(author));
        }
        annot.insert(b"Name".to_vec(), Obj::name("Comment"));
        annot.insert(b"C".to_vec(), color_array([255, 217, 51, 255]));
        annot.insert(b"F".to_vec(), Obj::int(4 | 8 | 16)); // Print, NoZoom, NoRotate
        annot.insert(b"M".to_vec(), pdf_date());
        annot.insert(b"P".to_vec(), Obj::reference(doc.page(page).r#ref));
        let mut ap = Dict::new();
        ap.insert(b"N".to_vec(), r(form));
        annot.insert(b"AP".to_vec(), Obj::dict(ap));
        Self::add_annotation(doc, page, annot);
        true
    }

    /// The annotation of the page at a position, None if none (popups, links and form fields
    /// are skipped).
    pub fn annotation_at(doc: &Document, page: usize, position: Point) -> Option<usize> {
        if page >= doc.page_count() {
            return None;
        }
        let to_page = Self::user_to_page(doc, page);
        let annots = doc.get(&doc.page(page).dict, "Annots");
        (0..annots.len()).rev().find(|&i| {
            let annot = doc.resolve(annots.at(i));
            let subtype = doc.get(&annot, "Subtype");
            if ["Popup", "Link", "Widget"].iter().any(|s| subtype.is_name_of(s)) {
                return false;
            }
            rect_of(doc, annot.get("Rect")).is_some_and(|rc| to_page.map_rect(&rc).adjusted(2.0).contains(position))
        })
    }

    pub fn remove_annotation(&mut self, doc: &mut Document, page: usize, index: usize) -> bool {
        if !Self::valid(doc, page) {
            return false;
        }
        let mut dict = doc.page(page).dict.clone();
        let mut annots = doc.resolve(dict.get("Annots")).array_items().to_vec();
        if index >= annots.len() {
            return false;
        }
        self.checkpoint(doc);
        let annot = doc.resolve(&annots[index]);
        let popup = annot.get("Popup").as_ref();
        annots.remove(index);
        if let Some(p) = popup {
            annots.retain(|a| a.as_ref() != Some(p));
        }
        dict.set("Annots", Obj::array(annots));
        Self::set_page(doc, page, dict);
        true
    }

    // -----------------------------------------------------------------------------------------
    // Pictures

    /// Inserts a picture into a rectangle in page coordinates.
    pub fn insert_image(&mut self, doc: &mut Document, page: usize, rect: Rect, image: ImageData) -> bool {
        if !Self::valid(doc, page) || rect.is_empty() {
            return false;
        }
        let mut dict = Dict::new();
        dict.insert(b"Type".to_vec(), Obj::name("XObject"));
        dict.insert(b"Subtype".to_vec(), Obj::name("Image"));
        dict.insert(b"BitsPerComponent".to_vec(), Obj::int(8));
        let image_num = match image {
            ImageData::Rgba { width, height, pixels } => {
                if width == 0 || height == 0 || pixels.len() < (width * height * 4) as usize {
                    return false;
                }
                self.checkpoint(doc);
                let mut rgb = Vec::with_capacity((width * height * 3) as usize);
                let mut alpha = Vec::with_capacity((width * height) as usize);
                for px in pixels.chunks_exact(4) {
                    rgb.extend_from_slice(&px[..3]);
                    alpha.push(px[3]);
                }
                dict.insert(b"Width".to_vec(), Obj::int(width as i64));
                dict.insert(b"Height".to_vec(), Obj::int(height as i64));
                dict.insert(b"ColorSpace".to_vec(), Obj::name("DeviceRGB"));
                if alpha.iter().any(|a| *a != 255) {
                    let mut mask = dict.clone();
                    mask.insert(b"ColorSpace".to_vec(), Obj::name("DeviceGray"));
                    let m = doc.add_object(compressed(mask, &alpha));
                    dict.insert(b"SMask".to_vec(), r(m));
                }
                doc.add_object(compressed(dict, &rgb))
            }
            ImageData::Jpeg { width, height, components, data } => {
                self.checkpoint(doc);
                dict.insert(b"Width".to_vec(), Obj::int(width as i64));
                dict.insert(b"Height".to_vec(), Obj::int(height as i64));
                let cs = match components {
                    1 => "DeviceGray",
                    4 => "DeviceCMYK",
                    _ => "DeviceRGB",
                };
                dict.insert(b"ColorSpace".to_vec(), Obj::name(cs));
                if components == 4 {
                    dict.insert(b"Decode".to_vec(), Obj::array([1, 0, 1, 0, 1, 0, 1, 0].iter().map(|v| Obj::int(*v)).collect()));
                }
                dict.insert(b"Filter".to_vec(), Obj::name("DCTDecode"));
                doc.add_object(Obj::stream(dict, data))
            }
        };
        let mut resources = Self::own_resources(doc, page);
        let name = add_resource(doc, &mut resources, "XObject", "WIm", r(image_num));
        let placement = Matrix::new(rect.width(), 0.0, 0.0, -rect.height(), rect.x0, rect.y1).then(&Self::page_to_user(doc, page));
        let ops = format!("q\n{} cm\n/{} Do\nQ\n", matrix_ops(&placement), String::from_utf8_lossy(&name));
        Self::append(doc, page, resources, ops.as_bytes());
        true
    }

    pub fn remove_image(&mut self, doc: &mut Document, page: usize, index: usize) -> bool {
        if !Self::valid(doc, page) {
            return false;
        }
        let images = Renderer::new(doc).extract_images(page);
        let Some(image) = images.get(index).filter(|i| i.editable) else { return false };
        let mut content = Renderer::page_content(doc, doc.page(page));
        if !splice(&mut content, image.op_start, image.op_end, b" ") {
            return false;
        }
        self.checkpoint(doc);
        Self::set_page_content(doc, page, &content);
        true
    }

    /// Moves and scales a picture of the page into a new rectangle (page coordinates).
    pub fn place_image(&mut self, doc: &mut Document, page: usize, index: usize, rect: Rect) -> bool {
        if !Self::valid(doc, page) || rect.is_empty() {
            return false;
        }
        let images = Renderer::new(doc).extract_images(page);
        let Some(image) = images.get(index).filter(|i| i.editable) else { return false };
        // The picture keeps its orientation: the old box is mapped onto the new one.
        let old = image.bbox;
        if old.is_empty() {
            return false;
        }
        let page_change = Matrix::translate(-old.x0, -old.y0)
            .then(&Matrix::scale(rect.width() / old.width(), rect.height() / old.height()))
            .then(&Matrix::translate(rect.x0, rect.y0));
        // The current transformation at the operator: unit square -> user space.
        let page_base = Self::user_to_page(doc, page);
        let Some(page_to_user) = page_base.invert() else { return false };
        let ctm = image.transform.then(&page_to_user);
        let new_ctm = image.transform.then(&page_change).then(&page_to_user);
        let Some(ctm_inverse) = ctm.invert() else { return false };
        // An operator X before Do with X * ctm = new_ctm.
        let x = new_ctm.then(&ctm_inverse);
        let mut content = Renderer::page_content(doc, doc.page(page));
        let Some(original) = content.get(image.op_start..image.op_end).map(<[u8]>::to_vec) else { return false };
        let mut replacement = format!("q {} cm ", matrix_ops(&x)).into_bytes();
        replacement.extend(original);
        replacement.extend_from_slice(b" Q");
        if !splice(&mut content, image.op_start, image.op_end, &replacement) {
            return false;
        }
        self.checkpoint(doc);
        Self::set_page_content(doc, page, &content);
        true
    }

    // -----------------------------------------------------------------------------------------
    // Pages

    pub fn rotate_page(&mut self, doc: &mut Document, page: usize, degrees: i32) -> bool {
        if !Self::valid(doc, page) {
            return false;
        }
        self.checkpoint(doc);
        let mut dict = doc.page(page).dict.clone();
        let rotate = (doc.page(page).rotate + degrees).rem_euclid(360);
        dict.set("Rotate", Obj::int(rotate as i64));
        Self::set_page(doc, page, dict);
        true
    }

    fn page_refs(doc: &Document) -> Vec<Ref> {
        doc.pages().iter().map(|p| p.r#ref).collect()
    }

    /// Replaces the page tree by a flat one with the given pages. Inherited attributes are
    /// copied into the pages.
    fn set_page_list(doc: &mut Document, pages: &[Ref]) -> bool {
        let Some(root) = doc.trailer().get("Root").as_ref() else { return false };
        let pages_num = doc.add_object(Obj::Null);
        let mut kids = Vec::new();
        for pr in pages {
            let mut dict = doc.resolve(&Obj::reference(*pr));
            if !dict.is_dict() {
                continue;
            }
            if let Some(i) = doc.page_index(*pr) {
                let info = doc.page(i).clone();
                if !dict.has("Resources") {
                    dict.set("Resources", if info.resources.is_null() { Obj::dict(Dict::new()) } else { info.resources.clone() });
                }
                if !dict.has("MediaBox") {
                    dict.set("MediaBox", rect_obj(&info.media_box));
                }
                if !dict.has("CropBox") && info.crop_box != info.media_box {
                    dict.set("CropBox", rect_obj(&info.crop_box));
                }
                if !dict.has("Rotate") && info.rotate != 0 {
                    dict.set("Rotate", Obj::int(info.rotate as i64));
                }
            }
            dict.set("Parent", r(pages_num));
            doc.set_object(pr.num, dict);
            kids.push(Obj::reference(*pr));
        }
        let mut pages_dict = Dict::new();
        pages_dict.insert(b"Type".to_vec(), Obj::name("Pages"));
        pages_dict.insert(b"Count".to_vec(), Obj::int(kids.len() as i64));
        pages_dict.insert(b"Kids".to_vec(), Obj::array(kids));
        doc.set_object(pages_num, Obj::dict(pages_dict));
        let mut catalog = doc.catalog();
        catalog.set("Pages", r(pages_num));
        doc.set_object(root.num, catalog);
        doc.refresh_pages();
        true
    }

    pub fn delete_page(&mut self, doc: &mut Document, page: usize) -> bool {
        if page >= doc.page_count() || doc.page_count() <= 1 {
            return false;
        }
        self.checkpoint(doc);
        let mut pages = Self::page_refs(doc);
        pages.remove(page);
        Self::set_page_list(doc, &pages)
    }

    pub fn insert_blank_page(&mut self, doc: &mut Document, before: usize, width: f64, height: f64) -> bool {
        self.checkpoint(doc);
        let content = doc.add_object(compressed(Dict::new(), b""));
        let mut dict = Dict::new();
        dict.insert(b"Type".to_vec(), Obj::name("Page"));
        dict.insert(b"MediaBox".to_vec(), rect_obj(&Rect::new(0.0, 0.0, width, height)));
        dict.insert(b"Resources".to_vec(), Obj::dict(Dict::new()));
        dict.insert(b"Contents".to_vec(), r(content));
        let num = doc.add_object(Obj::dict(dict));
        let mut pages = Self::page_refs(doc);
        pages.insert(before.min(pages.len()), Ref::new(num, 0));
        Self::set_page_list(doc, &pages)
    }

    pub fn move_page(&mut self, doc: &mut Document, from: usize, to: usize) -> bool {
        let count = doc.page_count();
        if from >= count || to >= count || from == to {
            return false;
        }
        self.checkpoint(doc);
        let mut pages = Self::page_refs(doc);
        let p = pages.remove(from);
        pages.insert(to, p);
        Self::set_page_list(doc, &pages)
    }

    // -----------------------------------------------------------------------------------------
    // Document information

    pub fn set_info(&mut self, doc: &mut Document, entries: &[(&str, &str)]) -> bool {
        self.checkpoint(doc);
        let info_ref = doc.trailer().get("Info").as_ref();
        let mut info = doc.info();
        if !info.is_dict() {
            info = Obj::dict(Dict::new());
        }
        for (key, value) in entries {
            if value.is_empty() {
                info.remove(key);
            } else {
                info.set(key, Obj::text(value));
            }
        }
        info.set("ModDate", pdf_date());
        match info_ref {
            Some(rf) => doc.set_object(rf.num, info),
            None => {
                let num = doc.add_object(info);
                doc.set_trailer_entry("Info", r(num));
            }
        }
        true
    }

    // -----------------------------------------------------------------------------------------
    // Forms

    /// An entry of a field, inherited from its parents.
    fn inherited(doc: &Document, field: &Obj, key: &str) -> Obj {
        let mut f = field.clone();
        for _ in 0..32 {
            let v = doc.get(&f, key);
            if !v.is_null() {
                return v;
            }
            f = doc.get(&f, "Parent");
            if !f.is_dict() {
                break;
            }
        }
        Obj::Null
    }

    /// The field that holds the value of a widget: the widget itself if it has a name or no
    /// parent, else its parent.
    fn field_of(doc: &Document, widget_num: i32) -> (i32, Obj) {
        let widget = doc.object(widget_num);
        if widget.has("T") || !widget.has("Parent") {
            return (widget_num, widget);
        }
        let parent = widget.get("Parent").clone();
        match parent.as_ref() {
            Some(p) => (p.num, doc.resolve(&parent)),
            None => (widget_num, widget),
        }
    }

    fn full_name(doc: &Document, field: &Obj) -> String {
        let mut parts = Vec::new();
        let mut f = field.clone();
        for _ in 0..32 {
            let t = doc.get(&f, "T");
            if t.is_string() {
                parts.push(t.to_text());
            }
            f = doc.get(&f, "Parent");
            if !f.is_dict() {
                break;
            }
        }
        parts.reverse();
        parts.join(".")
    }

    /// The "on" state of a check box or radio button widget.
    fn on_state(doc: &Document, widget: &Obj) -> String {
        let normal = doc.get(&doc.get(widget, "AP"), "N");
        normal.dict_items().keys().map(|k| String::from_utf8_lossy(k).to_string()).find(|k| k != "Off").unwrap_or_else(|| "Yes".into())
    }

    /// The form fields of a page.
    pub fn fields(doc: &Document, page: usize) -> Vec<FormField> {
        let mut out = Vec::new();
        if page >= doc.page_count() {
            return out;
        }
        let to_page = Self::user_to_page(doc, page);
        let annots = doc.get(&doc.page(page).dict, "Annots");
        for i in 0..annots.len() {
            let Some(rf) = annots.at(i).as_ref() else { continue };
            let widget = doc.object(rf.num);
            if !doc.get(&widget, "Subtype").is_name_of("Widget") {
                continue;
            }
            let Some(rect) = rect_of(doc, widget.get("Rect")) else { continue };
            let (_, field) = Self::field_of(doc, rf.num);
            let ft = Self::inherited(doc, &widget, "FT");
            let flags = Self::inherited(doc, &widget, "Ff").as_int(0);
            let value = Self::inherited(doc, &widget, "V");
            let kind = match ft.name_str() {
                "Tx" => "text",
                "Btn" if flags & (1 << 16) != 0 => "button",
                "Btn" if flags & (1 << 15) != 0 => "radio",
                "Btn" => "checkbox",
                "Ch" if flags & (1 << 17) != 0 => "combo",
                "Ch" => "list",
                "Sig" => "signature",
                _ => continue,
            };
            let options = doc
                .resolve(&Self::inherited(doc, &widget, "Opt"))
                .array_items()
                .iter()
                .map(|o| {
                    let o = doc.resolve(o);
                    if o.is_array() {
                        doc.resolve(o.at(1)).to_text()
                    } else {
                        o.to_text()
                    }
                })
                .collect();
            let checked = matches!(kind, "checkbox" | "radio") && {
                let state = doc.get(&widget, "AS");
                state.is_name() && !state.is_name_of("Off")
            };
            out.push(FormField {
                id: rf.num,
                name: Self::full_name(doc, &field),
                kind: kind.into(),
                rect: to_page.map_rect(&rect),
                value: if value.is_name() { value.name_str().to_string() } else { value.to_text() },
                checked,
                options,
                multiline: kind == "text" && flags & (1 << 12) != 0,
                read_only: flags & 1 != 0,
            });
        }
        out
    }

    /// Fills a field: the text of a text or choice field, or "on"/"off" for check boxes and
    /// radio buttons.
    pub fn set_field(&mut self, doc: &mut Document, widget_num: i32, value: &str) -> bool {
        let widget = doc.object(widget_num);
        if !doc.get(&widget, "Subtype").is_name_of("Widget") {
            return false;
        }
        let ft = Self::inherited(doc, &widget, "FT");
        let flags = Self::inherited(doc, &widget, "Ff").as_int(0);
        if flags & 1 != 0 {
            return false; // read only
        }
        self.checkpoint(doc);
        let (field_num, mut field) = Self::field_of(doc, widget_num);
        match ft.name_str() {
            "Btn" => {
                let on = value == "on" || value == "true";
                let radio = flags & (1 << 15) != 0;
                let state = Self::on_state(doc, &widget);
                // The widgets of the field: its kids, or the widget itself.
                let kids: Vec<i32> = if field_num == widget_num {
                    vec![widget_num]
                } else {
                    field.get("Kids").array_items().iter().filter_map(|k| k.as_ref().map(|r| r.num)).collect()
                };
                for k in kids {
                    let mut w = doc.object(k);
                    let own = Self::on_state(doc, &w);
                    let selected = if k == widget_num { on } else if radio { false } else { on && own == state };
                    w.set("AS", Obj::name(if selected { own.as_str() } else { "Off" }));
                    if k == field_num {
                        field = w.clone();
                    } else {
                        doc.set_object(k, w);
                    }
                }
                field.set("V", Obj::name(if on { state.as_str() } else { "Off" }));
                doc.set_object(field_num, field);
            }
            "Tx" | "Ch" => {
                field.set("V", Obj::text(value));
                doc.set_object(field_num, field);
                // A new appearance for every widget of the field.
                let field = doc.object(field_num);
                let kids: Vec<i32> = if field.has("Kids") {
                    field.get("Kids").array_items().iter().filter_map(|k| k.as_ref().map(|r| r.num)).collect()
                } else {
                    vec![field_num]
                };
                for k in kids {
                    Self::text_appearance(doc, k, value);
                }
            }
            _ => return false,
        }
        // Viewers that do not read our appearances should build their own.
        if let Some(rf) = doc.catalog().get("AcroForm").as_ref() {
            let mut form = doc.object(rf.num);
            form.set("NeedAppearances", Obj::Bool(true));
            doc.set_object(rf.num, form);
        } else {
            let mut catalog = doc.catalog();
            let mut form = doc.get(&catalog, "AcroForm");
            if form.is_dict() {
                form.set("NeedAppearances", Obj::Bool(true));
                catalog.set("AcroForm", form);
                if let Some(root) = doc.trailer().get("Root").as_ref() {
                    doc.set_object(root.num, catalog);
                }
            }
        }
        true
    }

    /// Writes the appearance stream of a text or choice field widget.
    fn text_appearance(doc: &mut Document, widget_num: i32, value: &str) {
        let mut widget = doc.object(widget_num);
        let Some(rect) = rect_of(doc, widget.get("Rect")) else { return };
        let (w, h) = (rect.width(), rect.height());
        // Font size and colour from the default appearance (DA).
        let da = Self::inherited(doc, &widget, "DA");
        let da = if da.is_null() { doc.get(&doc.get(&doc.catalog(), "AcroForm"), "DA") } else { da };
        let tokens: Vec<String> = da.to_text().split_whitespace().map(str::to_string).collect();
        let mut size = 0.0;
        let mut color = [0u8, 0, 0, 255];
        for (i, t) in tokens.iter().enumerate() {
            let arg = |k: usize| tokens.get(i.wrapping_sub(k)).and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0);
            match t.as_str() {
                "Tf" => size = arg(1),
                "g" => {
                    let v = (arg(1) * 255.0) as u8;
                    color = [v, v, v, 255];
                }
                "rg" => color = [(arg(3) * 255.0) as u8, (arg(2) * 255.0) as u8, (arg(1) * 255.0) as u8, 255],
                _ => {}
            }
        }
        let flags = Self::inherited(doc, &widget, "Ff").as_int(0);
        let multiline = flags & (1 << 12) != 0;
        let lines: Vec<&str> = if multiline { value.split('\n').collect() } else { vec![value.lines().next().unwrap_or("")] };
        let mut writer = TextWriter::new(&["Arial".into(), "Liberation Sans".into(), "Helvetica".into(), "DejaVu Sans".into()], false, false);
        if size <= 0.0 {
            // Automatic size: fit the height (and the width of one line).
            size = if multiline { 10.0 } else { (h * 0.7).clamp(4.0, 12.0) };
            if !multiline {
                let width = writer.width(lines[0]);
                if width > 0.0 {
                    size = size.min((w - 4.0) / width).max(4.0);
                }
            }
        }
        let quadding = Self::inherited(doc, &widget, "Q").as_int(0);
        let mut ops = format!("/Tx BMC\nq\n1 1 {} {} re W n\nBT\n{}", n(w - 2.0), n(h - 2.0), color_ops(color, false)).into_bytes();
        for (i, line) in lines.iter().enumerate() {
            let line_width = writer.width(line) * size;
            let x = match quadding {
                1 => (w - line_width) / 2.0,
                2 => w - 2.0 - line_width,
                _ => 2.0,
            };
            let y = if multiline { h - 2.0 - size * (i as f64 + 1.0) } else { (h - size * 0.75) / 2.0 };
            ops.extend_from_slice(format!("1 0 0 1 {} {} Tm\n", n(x), n(y)).as_bytes());
            ops.extend(writer.show(line, size));
        }
        ops.extend_from_slice(b"ET\nQ\nEMC\n");
        let mut resources = Obj::dict(Dict::new());
        writer.finish(doc, &mut resources, &mut ops);
        let mut form = Dict::new();
        form.insert(b"Type".to_vec(), Obj::name("XObject"));
        form.insert(b"Subtype".to_vec(), Obj::name("Form"));
        form.insert(b"BBox".to_vec(), rect_obj(&Rect::new(0.0, 0.0, w, h)));
        form.insert(b"Resources".to_vec(), resources);
        let form = doc.add_object(compressed(form, &ops));
        let mut ap = Dict::new();
        ap.insert(b"N".to_vec(), r(form));
        widget = doc.object(widget_num);
        widget.set("AP", Obj::dict(ap));
        doc.set_object(widget_num, widget);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pdf::saver::{save, SaveMode};

    fn sample() -> Document {
        let content = b"BT /F1 24 Tf 10 70 Td (Hello) Tj ET";
        let pdf = format!(
            "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[6 0 R]/DA(/Helv 0 Tf 0 g)>>>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>/Annots[6 0 R]>>endobj\n4 0 obj<</Length {}>>stream\n{}\nendstream endobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n6 0 obj<</Type/Annot/Subtype/Widget/FT/Tx/T(name)/Rect[100 10 190 30]/P 3 0 R>>endobj\ntrailer<</Root 1 0 R/Size 7>>\n%%EOF",
            content.len(),
            String::from_utf8_lossy(content)
        );
        Document::load(pdf.into_bytes(), b"")
    }

    fn text(doc: &Document, page: usize) -> String {
        Renderer::new(doc).extract_text(page).iter().map(|c| c.text.as_str()).collect()
    }

    #[test]
    fn edits_and_saves() {
        let mut doc = sample();
        let mut editor = Editor::new(&doc);
        assert_eq!(text(&doc, 0), "Hello");
        // Delete "ell": the "o" stays where it was.
        let before = Renderer::new(&doc).extract_text(0)[4].origin;
        assert!(editor.delete_text(&mut doc, 0, &[(0, 1), (0, 2), (0, 3)]));
        let chars = Renderer::new(&doc).extract_text(0);
        assert_eq!(chars.iter().map(|c| c.text.as_str()).collect::<String>(), "Ho");
        assert!((chars[1].origin.x - before.x).abs() < 0.01);
        // New text with an embedded system font (if the system has one).
        if crate::pdf::loaded_font::system_font_face(&["DejaVu Sans", "Liberation Sans", "Arial"], false, false).is_some() {
            assert!(editor.add_text(&mut doc, 0, Point::new(10.0, 90.0), "Grüße €", &["DejaVu Sans".into()], false, false, 12.0, [0, 0, 255, 255]));
            assert_eq!(text(&doc, 0), "HoGrüße €");
            assert!(editor.set_field(&mut doc, 6, "Anna"));
            let fields = Editor::fields(&doc, 0);
            assert_eq!((fields[0].name.as_str(), fields[0].value.as_str(), fields[0].kind.as_str()), ("name", "Anna", "text"));
        }
        assert!(editor.add_markup(&mut doc, 0, &[Rect::new(10.0, 10.0, 60.0, 30.0)], Markup::Highlight, [255, 255, 0, 255]));
        assert!(editor.add_note(&mut doc, 0, Point::new(150.0, 50.0), "Notiz", ""));
        assert_eq!(Editor::annotation_at(&doc, 0, Point::new(155.0, 55.0)), Some(2));
        assert!(editor.insert_blank_page(&mut doc, 1, 300.0, 400.0));
        assert!(editor.rotate_page(&mut doc, 1, 90));
        assert_eq!(doc.page_count(), 2);
        assert!(editor.insert_image(&mut doc, 1, Rect::new(10.0, 10.0, 50.0, 30.0), ImageData::Rgba { width: 2, height: 1, pixels: vec![255, 0, 0, 255, 0, 0, 255, 128] }));
        assert!(editor.place_image(&mut doc, 1, 0, Rect::new(100.0, 100.0, 180.0, 140.0)));
        let images = Renderer::new(&doc).extract_images(1);
        assert!((images[0].bbox.x0 - 100.0).abs() < 0.01 && (images[0].bbox.y1 - 140.0).abs() < 0.01, "{:?}", images[0].bbox);
        assert!(editor.set_info(&mut doc, &[("Title", "Prüfung")]));
        assert!(editor.is_modified(&doc));
        for mode in [SaveMode::Incremental, SaveMode::Rewrite] {
            let bytes = save(&doc, mode, None).unwrap();
            let again = Document::load(bytes, b"");
            assert_eq!(again.page_count(), 2);
            assert_eq!(again.page(1).rotate, 90);
            assert!(text(&again, 0).starts_with("Ho"));
            assert_eq!(again.title(), "Prüfung");
            assert!(!again.was_repaired());
        }
        // Undo everything.
        while editor.can_undo() {
            editor.undo(&mut doc);
        }
        assert_eq!(text(&doc, 0), "Hello");
        assert_eq!(doc.page_count(), 1);
        assert!(!editor.is_modified(&doc));
        editor.redo(&mut doc);
        assert_eq!(text(&doc, 0), "Ho");
    }
}
