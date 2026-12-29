// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// The commands of the PDF view (app/renderer/pdf-view.js): opening PDF files with the own PDF
// engine (pdf/), rendering pages, the text, links, annotations, pictures and form fields of a
// page, editing, undo, saving and the conversion into a text document. The page sends the file
// it has read (file_read) and receives the bytes to save, which it writes with file_write; so
// the access rules of files.rs stay in one place.

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};

use serde::{Deserialize, Serialize};
use tauri::ipc::{InvokeBody, Request, Response};

use crate::pdf::document::{Document, OutlineItem, Status};
use crate::pdf::editor::{Editor, FormField, ImageData, Markup};
use crate::pdf::geom::{Point, Rect};
use crate::pdf::render::{rect_of, RenderOptions, Renderer, TextChar};
use crate::pdf::saver::{save, SaveMode};

type Result<T> = std::result::Result<T, String>;

struct Session {
    doc: Document,
    editor: Editor,
    password: Vec<u8>,
    text: HashMap<usize, Arc<Vec<TextChar>>>,
    /// The bytes of the last save, until the page reports them written.
    pending: Option<Vec<u8>>,
}

static SESSIONS: LazyLock<Mutex<HashMap<u32, Arc<Mutex<Session>>>>> = LazyLock::new(|| Mutex::new(HashMap::new()));
static NEXT_ID: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(1);

fn session(id: u32) -> Result<Arc<Mutex<Session>>> {
    SESSIONS.lock().unwrap().get(&id).cloned().ok_or_else(|| "No document".to_string())
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())
}

fn header(request: &Request<'_>, name: &str) -> Option<String> {
    let value = request.headers().get(name)?.to_str().ok()?;
    Some(percent_encoding::percent_decode_str(value).decode_utf8_lossy().into_owned())
}

fn body(request: &Request<'_>) -> Result<Vec<u8>> {
    match request.body() {
        InvokeBody::Raw(bytes) => Ok(bytes.clone()),
        _ => Err("Invalid data".into()),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageSize {
    width: f64,
    height: f64,
    rotate: i32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocInfo {
    id: u32,
    pages: Vec<PageSize>,
    title: String,
    author: String,
    subject: String,
    keywords: String,
    creator: String,
    producer: String,
    version: String,
    encrypted: bool,
    repaired: bool,
    modified: bool,
    can_undo: bool,
    can_redo: bool,
    outline: Vec<OutlineItem>,
    has_form: bool,
    pdfa: String,
}

fn info_of(id: u32, s: &Session) -> DocInfo {
    let doc = &s.doc;
    let info = doc.info();
    let text = |k: &str| doc.resolve(info.get(k)).to_text();
    let catalog = doc.catalog();
    DocInfo {
        id,
        pages: doc
            .pages()
            .iter()
            .map(|p| {
                let (w, h) = p.display_size();
                PageSize { width: w, height: h, rotate: p.rotate }
            })
            .collect(),
        title: text("Title"),
        author: text("Author"),
        subject: text("Subject"),
        keywords: text("Keywords"),
        creator: text("Creator"),
        producer: text("Producer"),
        version: doc.version(),
        encrypted: doc.is_encrypted(),
        repaired: doc.was_repaired(),
        modified: s.editor.is_modified(doc),
        can_undo: s.editor.can_undo(),
        can_redo: s.editor.can_redo(),
        outline: doc.outline(),
        has_form: !doc.get(&doc.get(&catalog, "AcroForm"), "Fields").is_empty(),
        pdfa: crate::pdf::pdfa::claimed_level(doc),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenResult {
    /// "ok", "password", "damaged", "unsupported" or "empty".
    status: String,
    info: Option<DocInfo>,
}

/// Opens a PDF file: the raw bytes as body, the password (URL-encoded) in the header x-password.
#[tauri::command]
pub async fn pdf_open(request: Request<'_>) -> Result<OpenResult> {
    let data = body(&request)?;
    let password = header(&request, "x-password").unwrap_or_default().into_bytes();
    blocking(move || {
        let doc = Document::load(data, &password);
        let status = match doc.status {
            Status::Ok => "ok",
            Status::NeedsPassword => "password",
            Status::Damaged => "damaged",
            Status::Unsupported => "unsupported",
            Status::Empty => "empty",
        };
        if doc.status != Status::Ok || doc.page_count() == 0 {
            return OpenResult { status: if doc.status == Status::Ok { "empty".into() } else { status.into() }, info: None };
        }
        let id = NEXT_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let editor = Editor::new(&doc);
        let s = Session { doc, editor, password, text: HashMap::new(), pending: None };
        let info = info_of(id, &s);
        SESSIONS.lock().unwrap().insert(id, Arc::new(Mutex::new(s)));
        OpenResult { status: "ok".into(), info: Some(info) }
    })
    .await
}

#[tauri::command]
pub fn pdf_close(id: u32) {
    SESSIONS.lock().unwrap().remove(&id);
}

#[tauri::command]
pub async fn pdf_info(id: u32) -> Result<DocInfo> {
    let s = session(id)?;
    blocking(move || info_of(id, &s.lock().unwrap())).await
}

/// Renders a page: 8 bytes (width and height, u32 little endian), then RGBA pixels (not
/// premultiplied). printing: annotations as printed.
#[tauri::command]
pub async fn pdf_render(id: u32, page: usize, scale: f64, printing: Option<bool>) -> Result<Response> {
    let s = session(id)?;
    let scale = scale.clamp(0.05, 16.0);
    blocking(move || {
        let s = s.lock().unwrap();
        let options = RenderOptions { printing: printing.unwrap_or(false), ..Default::default() };
        let pixmap = Renderer::new(&s.doc).render(page, scale, &options).ok_or("The page could not be rendered.")?;
        let (w, h) = (pixmap.width(), pixmap.height());
        let mut out = Vec::with_capacity(8 + (w * h * 4) as usize);
        out.extend_from_slice(&w.to_le_bytes());
        out.extend_from_slice(&h.to_le_bytes());
        out.extend(pixmap.take_demultiplied());
        Ok(Response::new(out))
    })
    .await?
}

/// A page as PNG (for printing).
#[tauri::command]
pub async fn pdf_page_png(id: u32, page: usize, scale: f64) -> Result<Response> {
    let s = session(id)?;
    let scale = scale.clamp(0.05, 8.0);
    blocking(move || {
        let s = s.lock().unwrap();
        let options = RenderOptions { printing: true, ..Default::default() };
        let pixmap = Renderer::new(&s.doc).render(page, scale, &options).ok_or("The page could not be rendered.")?;
        pixmap.encode_png().map(Response::new).map_err(|e| e.to_string())
    })
    .await?
}

/// One character: text, box (x0, y0, x1, y1 in page coordinates), run, glyph, font size, angle.
#[derive(Serialize)]
pub struct CharOut(String, f32, f32, f32, f32, i64, i64, f32, f32);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkOut {
    rect: Rect,
    uri: String,
    page: i64,
    top: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotOut {
    index: usize,
    rect: Rect,
    subtype: String,
    contents: String,
    author: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageOut {
    index: usize,
    rect: Rect,
    editable: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageData {
    chars: Vec<CharOut>,
    /// Editable text runs: the run index per character is in chars.
    editable_runs: Vec<usize>,
    links: Vec<LinkOut>,
    annotations: Vec<AnnotOut>,
    images: Vec<ImageOut>,
    fields: Vec<FormField>,
}

fn page_text(s: &mut Session, page: usize) -> (Arc<Vec<TextChar>>, Vec<usize>) {
    let mut renderer = Renderer::new(&s.doc);
    if let Some(t) = s.text.get(&page) {
        let t = t.clone();
        renderer.extract_text(page);
        let editable = renderer.runs.iter().enumerate().filter(|(_, r)| r.editable).map(|(i, _)| i).collect();
        return (t, editable);
    }
    let chars = Arc::new(renderer.extract_text(page));
    let editable = renderer.runs.iter().enumerate().filter(|(_, r)| r.editable).map(|(i, _)| i).collect();
    s.text.insert(page, chars.clone());
    (chars, editable)
}

#[tauri::command]
pub async fn pdf_page(id: u32, page: usize) -> Result<PageData> {
    let s = session(id)?;
    blocking(move || {
        let mut s = s.lock().unwrap();
        if page >= s.doc.page_count() {
            return Err("No page".to_string());
        }
        let (chars, editable_runs) = page_text(&mut s, page);
        let doc = &s.doc;
        let p = doc.page(page);
        let to_page = Renderer::page_transform(p, 1.0);
        let mut links = Vec::new();
        let mut annotations = Vec::new();
        let annots = doc.get(&p.dict, "Annots");
        for i in 0..annots.len() {
            let annot = doc.resolve(annots.at(i));
            let Some(r) = rect_of(doc, annot.get("Rect")) else { continue };
            let rect = to_page.map_rect(&r);
            let subtype = doc.get(&annot, "Subtype");
            if subtype.is_name_of("Link") {
                let mut link = LinkOut { rect, uri: String::new(), page: -1, top: -1.0 };
                let action = doc.get(&annot, "A");
                let mut dest = annot.get("Dest").clone();
                if action.is_dict() {
                    match doc.get(&action, "S").name_str() {
                        "URI" => link.uri = String::from_utf8_lossy(doc.get(&action, "URI").bytes()).into_owned(),
                        "GoTo" => dest = action.get("D").clone(),
                        "Named" => {
                            let last = doc.page_count() as i64 - 1;
                            link.page = match doc.get(&action, "N").name_str() {
                                "NextPage" => (page as i64 + 1).min(last),
                                "PrevPage" => (page as i64 - 1).max(0),
                                "FirstPage" => 0,
                                "LastPage" => last,
                                _ => -1,
                            };
                        }
                        _ => {}
                    }
                }
                if !dest.is_null() {
                    if let Some((target, top)) = doc.resolve_destination(&dest) {
                        link.page = target as i64;
                        link.top = top;
                    }
                }
                if !link.uri.is_empty() || link.page >= 0 {
                    links.push(link);
                }
                continue;
            }
            if subtype.is_name_of("Popup") || subtype.is_name_of("Widget") {
                continue;
            }
            annotations.push(AnnotOut {
                index: i,
                rect,
                subtype: subtype.name_str().to_string(),
                contents: doc.resolve(annot.get("Contents")).to_text(),
                author: doc.resolve(annot.get("T")).to_text(),
            });
        }
        let images = Renderer::new(doc)
            .extract_images(page)
            .iter()
            .enumerate()
            .map(|(index, im)| ImageOut { index, rect: im.bbox, editable: im.editable })
            .collect();
        let chars = chars
            .iter()
            .map(|c| CharOut(c.text.clone(), c.bbox.x0 as f32, c.bbox.y0 as f32, c.bbox.x1 as f32, c.bbox.y1 as f32, c.run, c.glyph, c.font_size as f32, c.angle as f32))
            .collect();
        Ok(PageData { chars, editable_runs, links, annotations, images, fields: Editor::fields(doc, page) })
    })
    .await?
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum EditOp {
    Undo,
    Redo,
    DeleteText { page: usize, glyphs: Vec<(usize, usize)> },
    ReplaceRun { page: usize, run: usize, text: String },
    AddText { page: usize, x: f64, y: f64, text: String, family: String, bold: bool, italic: bool, size: f64, color: [u8; 4] },
    Markup { page: usize, rects: Vec<[f64; 4]>, kind: String, color: [u8; 4] },
    Note { page: usize, x: f64, y: f64, text: String, author: String },
    AnnotationAt { page: usize, x: f64, y: f64 },
    RemoveAnnotation { page: usize, index: usize },
    RemoveImage { page: usize, index: usize },
    PlaceImage { page: usize, index: usize, rect: [f64; 4] },
    Rotate { page: usize, degrees: i32 },
    DeletePage { page: usize },
    InsertPage { before: usize, width: f64, height: f64 },
    MovePage { from: usize, to: usize },
    SetInfo { title: String, author: String, subject: String, keywords: String },
    SetField { id: i32, value: String },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditResult {
    ok: bool,
    /// The result of annotationAt.
    index: Option<usize>,
    info: DocInfo,
}

fn rect(r: &[f64; 4]) -> Rect {
    Rect::new(r[0].min(r[2]), r[1].min(r[3]), r[0].max(r[2]), r[1].max(r[3]))
}

#[tauri::command]
pub async fn pdf_edit(id: u32, edit: EditOp) -> Result<EditResult> {
    let s = session(id)?;
    blocking(move || {
        let mut guard = s.lock().unwrap();
        let s = &mut *guard;
        let (doc, editor) = (&mut s.doc, &mut s.editor);
        let mut index = None;
        let ok = match edit {
            EditOp::Undo => {
                editor.undo(doc);
                true
            }
            EditOp::Redo => {
                editor.redo(doc);
                true
            }
            EditOp::DeleteText { page, glyphs } => editor.delete_text(doc, page, &glyphs),
            EditOp::ReplaceRun { page, run, text } => editor.replace_run(doc, page, run, &text),
            EditOp::AddText { page, x, y, text, family, bold, italic, size, color } => {
                let families: Vec<String> = family.split(',').map(|f| f.trim().trim_matches(['"', '\'']).to_string()).filter(|f| !f.is_empty()).collect();
                editor.add_text(doc, page, Point::new(x, y), &text, &families, bold, italic, size, color)
            }
            EditOp::Markup { page, rects, kind, color } => {
                let kind = match kind.as_str() {
                    "underline" => Markup::Underline,
                    "strikeout" => Markup::StrikeOut,
                    _ => Markup::Highlight,
                };
                let rects: Vec<Rect> = rects.iter().map(rect).collect();
                editor.add_markup(doc, page, &rects, kind, color)
            }
            EditOp::Note { page, x, y, text, author } => editor.add_note(doc, page, Point::new(x, y), &text, &author),
            EditOp::AnnotationAt { page, x, y } => {
                index = Editor::annotation_at(doc, page, Point::new(x, y));
                true
            }
            EditOp::RemoveAnnotation { page, index } => editor.remove_annotation(doc, page, index),
            EditOp::RemoveImage { page, index } => editor.remove_image(doc, page, index),
            EditOp::PlaceImage { page, index, rect: r } => editor.place_image(doc, page, index, rect(&r)),
            EditOp::Rotate { page, degrees } => editor.rotate_page(doc, page, degrees),
            EditOp::DeletePage { page } => editor.delete_page(doc, page),
            EditOp::InsertPage { before, width, height } => editor.insert_blank_page(doc, before, width.clamp(10.0, 14400.0), height.clamp(10.0, 14400.0)),
            EditOp::MovePage { from, to } => editor.move_page(doc, from, to),
            EditOp::SetInfo { title, author, subject, keywords } => {
                editor.set_info(doc, &[("Title", &title), ("Author", &author), ("Subject", &subject), ("Keywords", &keywords)])
            }
            EditOp::SetField { id: field, value } => editor.set_field(doc, field, &value),
        };
        s.text.clear();
        Ok(EditResult { ok, index, info: info_of(id, s) })
    })
    .await?
}

/// Inserts a picture (PNG or JPEG file as body) into a rectangle of a page: headers x-id,
/// x-page and x-rect ("x0,y0,x1,y1" in page coordinates).
#[tauri::command]
pub async fn pdf_insert_image(request: Request<'_>) -> Result<EditResult> {
    let id: u32 = header(&request, "x-id").and_then(|v| v.parse().ok()).ok_or("No document")?;
    let page: usize = header(&request, "x-page").and_then(|v| v.parse().ok()).ok_or("No page")?;
    let r: Vec<f64> = header(&request, "x-rect").unwrap_or_default().split(',').filter_map(|v| v.trim().parse().ok()).collect();
    if r.len() != 4 {
        return Err("No rectangle".into());
    }
    let data = body(&request)?;
    let s = session(id)?;
    blocking(move || {
        let image = decode_insert(data).ok_or("The picture could not be read.")?;
        let mut guard = s.lock().unwrap();
        let s = &mut *guard;
        let ok = s.editor.insert_image(&mut s.doc, page, rect(&[r[0], r[1], r[2], r[3]]), image);
        s.text.clear();
        Ok(EditResult { ok, index: None, info: info_of(id, s) })
    })
    .await?
}

fn decode_insert(data: Vec<u8>) -> Option<ImageData> {
    if data.starts_with(&[0xFF, 0xD8]) {
        let mut probe = zune_jpeg::JpegDecoder::new(zune_jpeg::zune_core::bytestream::ZCursor::new(&data[..]));
        probe.decode_headers().ok()?;
        let info = probe.info()?;
        let components = match probe.input_colorspace()? {
            zune_jpeg::zune_core::colorspace::ColorSpace::Luma => 1,
            zune_jpeg::zune_core::colorspace::ColorSpace::CMYK | zune_jpeg::zune_core::colorspace::ColorSpace::YCCK => 4,
            _ => 3,
        };
        return Some(ImageData::Jpeg { width: info.width as u32, height: info.height as u32, components, data });
    }
    let pixmap = tiny_skia::Pixmap::decode_png(&data).ok()?;
    let (width, height) = (pixmap.width(), pixmap.height());
    Some(ImageData::Rgba { width, height, pixels: pixmap.take_demultiplied() })
}

/// The bytes of the saved file. mode: "incremental" or "rewrite"; version: "1.4" … "2.0" for
/// a rewrite with another version (None keeps it). The page writes them and then calls
/// pdf_saved.
#[tauri::command]
pub async fn pdf_save(id: u32, mode: String, version: Option<String>) -> Result<Response> {
    let s = session(id)?;
    blocking(move || {
        let mut s = s.lock().unwrap();
        let mode = if mode == "rewrite" { SaveMode::Rewrite } else { SaveMode::Incremental };
        let version = version.filter(|v| ["1.3", "1.4", "1.5", "1.6", "1.7", "2.0"].contains(&v.as_str()));
        let bytes = save(&s.doc, mode, version.as_deref())?;
        s.pending = Some(bytes.clone());
        Ok(Response::new(bytes))
    })
    .await?
}

/// The saved bytes were written: they become the document (later saves append to them).
#[tauri::command]
pub async fn pdf_saved(id: u32) -> Result<DocInfo> {
    let s = session(id)?;
    blocking(move || {
        let mut guard = s.lock().unwrap();
        let s = &mut *guard;
        if let Some(bytes) = s.pending.take() {
            let doc = Document::load(bytes, &s.password);
            if doc.status == Status::Ok {
                s.editor = Editor::new(&doc);
                s.doc = doc;
                s.text.clear();
            }
        }
        Ok(info_of(id, s))
    })
    .await?
}

/// The document as another PDF version or PDF/A level (for "Save as"): the bytes to write.
#[tauri::command]
pub async fn pdf_convert(id: u32, version: String, pdfa: String) -> Result<Response> {
    let s = session(id)?;
    blocking(move || {
        let mut s = s.lock().unwrap();
        let bytes = crate::pdf::export::convert(&s.doc, &version, &pdfa)?;
        s.pending = Some(bytes.clone());
        Ok(Response::new(bytes))
    })
    .await?
}

/// The pages as a text document (HTML) for editing in the word processor.
#[tauri::command]
pub async fn pdf_to_html(id: u32) -> Result<crate::pdf::convert::Converted> {
    let s = session(id)?;
    blocking(move || {
        let s = s.lock().unwrap();
        Ok(crate::pdf::convert::to_html(&s.doc))
    })
    .await?
}

/// Checks the document against PDF/A (the level it claims, or the given one).
#[tauri::command]
pub async fn pdf_check(id: u32, level: Option<String>) -> Result<Vec<String>> {
    let s = session(id)?;
    blocking(move || {
        let s = s.lock().unwrap();
        Ok(crate::pdf::pdfa::check(&s.doc, level.as_deref()))
    })
    .await?
}
