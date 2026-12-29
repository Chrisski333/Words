// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Finishes the PDF that the web view prints (printing/): document information, bookmarks
// from the headings, links, the PDF version (1.4 to 2.0) and PDF/A (1a, 1b, 2a, 2b, 2u, 3a,
// 3b, 3u, 4, 4e, 4f): XMP identification, sRGB output intent, file identifier, print flags of
// annotations, the source document as an embedded file (PDF/A-3 and 4f), and for level a the
// structure tree: the page tells where its paragraphs, headings and pictures are, and every
// text and picture operator of the page content is marked with the element it belongs to
// (the rest becomes an artifact). The file is then written anew (saver.rs).

use std::collections::BTreeMap;

use serde::Deserialize;

use super::document::{Document, Status};
use super::editor::pdf_date;
use super::filters::flate_encode;
use super::geom::Rect;
use super::object::{Dict, Obj, Ref};
use super::pdfa::{srgb_icc_profile, xmp, XmpInfo};
use super::render::Renderer;
use super::saver::{save, SaveMode};

#[derive(Deserialize, Default, Clone)]
#[serde(default, rename_all = "camelCase")]
pub struct OutlineEntry {
    pub title: String,
    /// 1 to 9.
    pub level: u32,
    pub page: usize,
    /// From the top of the page, in points.
    pub top: f64,
}

#[derive(Deserialize, Default, Clone)]
#[serde(default, rename_all = "camelCase")]
pub struct LinkEntry {
    pub page: usize,
    /// x0, y0, x1, y1 in points from the top left corner of the page.
    pub rect: [f64; 4],
    pub uri: String,
    /// An internal target: page and position (-1: none).
    pub target_page: i64,
    pub target_top: f64,
}

#[derive(Deserialize, Default, Clone)]
#[serde(default, rename_all = "camelCase")]
pub struct BlockEntry {
    pub page: usize,
    pub rect: [f64; 4],
    /// P, H1 … H6, Figure, …
    pub tag: String,
    pub alt: String,
}

#[derive(Deserialize, Default, Clone)]
#[serde(default, rename_all = "camelCase")]
pub struct ExportOptions {
    /// "1.4" … "2.0"; empty keeps the version of the web view.
    pub version: String,
    /// "", "1a", "1b", "2a", "2b", "2u", "3a", "3b", "3u", "4", "4e", "4f".
    pub pdfa: String,
    pub title: String,
    pub author: String,
    pub subject: String,
    pub keywords: String,
    pub lang: String,
    pub outline: Vec<OutlineEntry>,
    pub links: Vec<LinkEntry>,
    pub blocks: Vec<BlockEntry>,
    /// The source document (PDF/A-3 and 4f): file name and content.
    pub source_name: String,
    pub source: String,
}

const PRODUCER: &str = concat!("AUTEVICO Bureau Words ", env!("CARGO_PKG_VERSION"));

fn r(num: i32) -> Obj {
    Obj::reference(Ref::new(num, 0))
}

fn name(s: &str) -> Obj {
    Obj::name(s)
}

fn compressed(mut dict: Dict, data: &[u8]) -> Obj {
    dict.insert(b"Filter".to_vec(), name("FlateDecode"));
    Obj::stream(dict, flate_encode(data))
}

fn iso_date() -> String {
    // "D:YYYYMMDDHHmmSSZ" -> ISO 8601
    let d = pdf_date().to_text();
    let d = d.trim_start_matches("D:");
    if d.len() < 14 {
        return "2026-01-01T00:00:00Z".into();
    }
    format!("{}-{}-{}T{}:{}:{}Z", &d[0..4], &d[4..6], &d[6..8], &d[8..10], &d[10..12], &d[12..14])
}

/// A rectangle given from the top left of a page (points) in default user space.
fn user_rect(doc: &Document, page: usize, rc: &[f64; 4]) -> Option<Rect> {
    let to_user = Renderer::page_transform(doc.page(page), 1.0).invert()?;
    let r = Rect::new(rc[0].min(rc[2]), rc[1].min(rc[3]), rc[0].max(rc[2]), rc[1].max(rc[3]));
    Some(to_user.map_rect(&r))
}

fn destination(doc: &Document, page: usize, top: f64) -> Obj {
    let p = doc.page(page);
    let b = p.bbox();
    let y = if top >= 0.0 { (b.y1 - top).clamp(b.y0, b.y1) } else { b.y1 };
    Obj::array(vec![Obj::reference(p.r#ref), name("XYZ"), Obj::num(b.x0), Obj::num(y), Obj::Null])
}

fn add_outline(doc: &mut Document, entries: &[OutlineEntry]) {
    let entries: Vec<&OutlineEntry> = entries.iter().filter(|e| e.page < doc.page_count() && !e.title.trim().is_empty()).collect();
    if entries.is_empty() || doc.catalog().has("Outlines") {
        return;
    }
    let root = doc.add_object(Obj::Null);
    let nums: Vec<i32> = entries.iter().map(|_| doc.add_object(Obj::Null)).collect();
    // Parents by level.
    let mut parent = vec![root; entries.len()];
    let mut stack: Vec<(u32, usize)> = Vec::new();
    for (i, e) in entries.iter().enumerate() {
        let level = e.level.clamp(1, 9);
        while stack.last().is_some_and(|(l, _)| *l >= level) {
            stack.pop();
        }
        parent[i] = stack.last().map_or(root, |(_, p)| nums[*p]);
        stack.push((level, i));
    }
    let children = |p: i32| -> Vec<usize> { (0..entries.len()).filter(|i| parent[*i] == p).collect() };
    let mut dicts: BTreeMap<i32, Dict> = BTreeMap::new();
    for (i, e) in entries.iter().enumerate() {
        let mut d = Dict::new();
        d.insert(b"Title".to_vec(), Obj::text(e.title.trim()));
        d.insert(b"Parent".to_vec(), r(parent[i]));
        d.insert(b"Dest".to_vec(), destination(doc, e.page, e.top));
        dicts.insert(nums[i], d);
    }
    let mut root_dict = Dict::new();
    root_dict.insert(b"Type".to_vec(), name("Outlines"));
    let link = |p: i32, d: &mut Dict, dicts: &mut BTreeMap<i32, Dict>| {
        let kids = children(p);
        if let (Some(first), Some(last)) = (kids.first(), kids.last()) {
            d.insert(b"First".to_vec(), r(nums[*first]));
            d.insert(b"Last".to_vec(), r(nums[*last]));
            d.insert(b"Count".to_vec(), Obj::int(kids.len() as i64));
            for (k, i) in kids.iter().enumerate() {
                let item = dicts.get_mut(&nums[*i]).unwrap();
                if k > 0 {
                    item.insert(b"Prev".to_vec(), r(nums[kids[k - 1]]));
                }
                if k + 1 < kids.len() {
                    item.insert(b"Next".to_vec(), r(nums[kids[k + 1]]));
                }
            }
        }
    };
    link(root, &mut root_dict, &mut dicts);
    for n in nums.clone() {
        let mut d = dicts.remove(&n).unwrap();
        link(n, &mut d, &mut dicts);
        dicts.insert(n, d);
    }
    for (n, d) in dicts {
        doc.set_object(n, Obj::dict(d));
    }
    doc.set_object(root, Obj::dict(root_dict));
    set_catalog(doc, "Outlines", r(root));
}

fn set_catalog(doc: &mut Document, key: &str, value: Obj) {
    let Some(root) = doc.trailer().get("Root").as_ref() else { return };
    let mut catalog = doc.catalog();
    catalog.set(key, value);
    doc.set_object(root.num, catalog);
}

fn set_page_entry(doc: &mut Document, page: usize, key: &str, value: Obj) {
    let mut dict = doc.page(page).dict.clone();
    dict.set(key, value);
    let num = doc.page(page).r#ref.num;
    doc.set_object(num, dict);
}

fn add_links(doc: &mut Document, links: &[LinkEntry]) {
    let mut by_page: BTreeMap<usize, Vec<&LinkEntry>> = BTreeMap::new();
    for l in links.iter().filter(|l| l.page < doc.page_count()) {
        by_page.entry(l.page).or_default().push(l);
    }
    for (page, links) in by_page {
        let annots = doc.get(&doc.page(page).dict, "Annots");
        // The web view may have written the links already.
        if (0..annots.len()).any(|i| doc.get(&doc.resolve(annots.at(i)), "Subtype").is_name_of("Link")) {
            continue;
        }
        let mut list = annots.array_items().to_vec();
        for l in links {
            let Some(rect) = user_rect(doc, page, &l.rect) else { continue };
            let mut a = Dict::new();
            a.insert(b"Type".to_vec(), name("Annot"));
            a.insert(b"Subtype".to_vec(), name("Link"));
            a.insert(b"Rect".to_vec(), Obj::array(vec![Obj::num(rect.x0), Obj::num(rect.y0), Obj::num(rect.x1), Obj::num(rect.y1)]));
            a.insert(b"Border".to_vec(), Obj::array(vec![Obj::int(0), Obj::int(0), Obj::int(0)]));
            a.insert(b"F".to_vec(), Obj::int(4));
            if !l.uri.is_empty() {
                let mut action = Dict::new();
                action.insert(b"S".to_vec(), name("URI"));
                action.insert(b"URI".to_vec(), Obj::str(l.uri.as_bytes()));
                a.insert(b"A".to_vec(), Obj::dict(action));
            } else if l.target_page >= 0 && (l.target_page as usize) < doc.page_count() {
                a.insert(b"Dest".to_vec(), destination(doc, l.target_page as usize, l.target_top));
            } else {
                continue;
            }
            list.push(r(doc.add_object(Obj::dict(a))));
        }
        set_page_entry(doc, page, "Annots", Obj::array(list));
    }
}

const STANDARD_TAGS: &[&str] = &["P", "H", "H1", "H2", "H3", "H4", "H5", "H6", "Figure", "Caption", "BlockQuote", "Code", "Note", "Quote", "Formula", "Lbl", "Span"];

/// The structure tree for PDF/A level a (see the comment at the top).
fn add_structure(doc: &mut Document, blocks: &[BlockEntry], lang: &str) {
    let root_num = doc.add_object(Obj::Null);
    let document_num = doc.add_object(Obj::Null);
    let mut document_kids = Vec::new();
    let mut parent_tree = Vec::new(); // (page index, [struct elements by MCID])
    for page in 0..doc.page_count() {
        let page_ref = doc.page(page).r#ref;
        let mut renderer = Renderer::new(doc);
        let chars = renderer.extract_text(page);
        let runs = std::mem::take(&mut renderer.runs);
        let images = Renderer::new(doc).extract_images(page);
        // The boxes of the runs (page coordinates).
        let mut run_boxes: Vec<Option<Rect>> = vec![None; runs.len()];
        for c in &chars {
            if c.run >= 0 {
                let b = &mut run_boxes[c.run as usize];
                *b = Some(b.map_or(c.bbox, |x| x.union(&c.bbox)));
            }
        }
        let page_blocks: Vec<&BlockEntry> = blocks.iter().filter(|b| b.page == page).collect();
        let block_of = |rect: Rect| -> Option<usize> {
            let c = rect.center();
            page_blocks
                .iter()
                .position(|b| Rect::new(b.rect[0], b.rect[1], b.rect[2], b.rect[3]).adjusted(1.0).contains(c))
        };
        // Operators to mark: (start, end, block or None for an artifact, is image).
        let mut ops: Vec<(usize, usize, Option<usize>, bool)> = Vec::new();
        for (i, run) in runs.iter().enumerate() {
            if !run.editable || run.op_end <= run.op_start {
                continue;
            }
            let block = run_boxes[i].and_then(block_of);
            ops.push((run.op_start, run.op_end, block, false));
        }
        for im in images.iter().filter(|im| im.editable && im.op_end > im.op_start) {
            ops.push((im.op_start, im.op_end, block_of(im.bbox), true));
        }
        ops.sort_by_key(|o| o.0);
        ops.dedup_by_key(|o| o.0);
        // Elements: one per block (in reading order) that has content, plus figures for
        // pictures outside the blocks.
        let mut element_of_block: BTreeMap<usize, usize> = BTreeMap::new();
        let mut elements: Vec<(String, String, Vec<i64>)> = Vec::new(); // tag, alt, MCIDs
        let mut mcid_elements = Vec::new();
        let mut marks: Vec<(usize, usize, Option<i64>, String)> = Vec::new();
        for (start, end, block, image) in &ops {
            let element = match block {
                Some(b) => Some(*element_of_block.entry(*b).or_insert_with(|| {
                    let blk = page_blocks[*b];
                    let tag = if STANDARD_TAGS.contains(&blk.tag.as_str()) { blk.tag.clone() } else { "P".into() };
                    elements.push((tag, blk.alt.clone(), Vec::new()));
                    elements.len() - 1
                })),
                None if *image => {
                    elements.push(("Figure".into(), String::new(), Vec::new()));
                    Some(elements.len() - 1)
                }
                None => None,
            };
            match element {
                Some(e) => {
                    let mcid = mcid_elements.len() as i64;
                    mcid_elements.push(e);
                    elements[e].2.push(mcid);
                    marks.push((*start, *end, Some(mcid), elements[e].0.clone()));
                }
                None => marks.push((*start, *end, None, String::new())),
            }
        }
        // Order of the elements: the order of the blocks on the page.
        let mut order: Vec<usize> = (0..elements.len()).collect();
        let block_index: BTreeMap<usize, usize> = element_of_block.iter().map(|(b, e)| (*e, *b)).collect();
        order.sort_by_key(|e| block_index.get(e).copied().unwrap_or(usize::MAX));
        let element_nums: Vec<i32> = elements.iter().map(|_| doc.add_object(Obj::Null)).collect();
        for e in order {
            let (tag, alt, mcids) = &elements[e];
            let mut d = Dict::new();
            d.insert(b"Type".to_vec(), name("StructElem"));
            d.insert(b"S".to_vec(), name(tag));
            d.insert(b"P".to_vec(), r(document_num));
            d.insert(b"Pg".to_vec(), Obj::reference(page_ref));
            d.insert(b"K".to_vec(), Obj::array(mcids.iter().map(|m| Obj::int(*m)).collect()));
            if tag == "Figure" {
                d.insert(b"Alt".to_vec(), Obj::text(if alt.is_empty() { "Picture" } else { alt }));
            }
            doc.set_object(element_nums[e], Obj::dict(d));
            document_kids.push(r(element_nums[e]));
        }
        // The content with the marks.
        let mut content = Renderer::page_content(doc, doc.page(page));
        for (start, end, mcid, tag) in marks.iter().rev() {
            if *end > content.len() {
                continue;
            }
            let (open, close) = match mcid {
                Some(m) => (format!("/{tag} <</MCID {m}>> BDC "), " EMC".to_string()),
                None => ("/Artifact BMC ".to_string(), " EMC".to_string()),
            };
            content.splice(*end..*end, close.bytes());
            content.splice(*start..*start, open.bytes());
        }
        let content_num = doc.add_object(compressed(Dict::new(), &content));
        let mut dict = doc.page(page).dict.clone();
        dict.set("Contents", r(content_num));
        dict.set("StructParents", Obj::int(page as i64));
        dict.set("Tabs", name("S"));
        doc.set_object(page_ref.num, dict);
        parent_tree.push((page, mcid_elements.iter().map(|e| r(element_nums[*e])).collect::<Vec<_>>()));
    }
    doc.refresh_pages();
    let mut document = Dict::new();
    document.insert(b"Type".to_vec(), name("StructElem"));
    document.insert(b"S".to_vec(), name("Document"));
    document.insert(b"P".to_vec(), r(root_num));
    document.insert(b"K".to_vec(), Obj::array(document_kids));
    if !lang.is_empty() {
        document.insert(b"Lang".to_vec(), Obj::text(lang));
    }
    doc.set_object(document_num, Obj::dict(document));
    let mut nums = Vec::new();
    let count = parent_tree.len();
    for (page, elements) in parent_tree {
        nums.push(Obj::int(page as i64));
        nums.push(Obj::array(elements));
    }
    let mut tree = Dict::new();
    tree.insert(b"Nums".to_vec(), Obj::array(nums));
    let tree = doc.add_object(Obj::dict(tree));
    let mut root = Dict::new();
    root.insert(b"Type".to_vec(), name("StructTreeRoot"));
    root.insert(b"K".to_vec(), Obj::array(vec![r(document_num)]));
    root.insert(b"ParentTree".to_vec(), r(tree));
    root.insert(b"ParentTreeNextKey".to_vec(), Obj::int(count as i64));
    doc.set_object(root_num, Obj::dict(root));
    set_catalog(doc, "StructTreeRoot", r(root_num));
    let mut mark = Dict::new();
    mark.insert(b"Marked".to_vec(), Obj::Bool(true));
    set_catalog(doc, "MarkInfo", Obj::dict(mark));
}

fn embed_source(doc: &mut Document, file_name: &str, content: &str) {
    let mut params = Dict::new();
    params.insert(b"Size".to_vec(), Obj::int(content.len() as i64));
    params.insert(b"ModDate".to_vec(), pdf_date());
    let mut d = Dict::new();
    d.insert(b"Type".to_vec(), name("EmbeddedFile"));
    d.insert(b"Subtype".to_vec(), name("application/xml"));
    d.insert(b"Params".to_vec(), Obj::dict(params));
    let file = doc.add_object(compressed(d, content.as_bytes()));
    let mut ef = Dict::new();
    ef.insert(b"F".to_vec(), r(file));
    ef.insert(b"UF".to_vec(), r(file));
    let mut spec = Dict::new();
    spec.insert(b"Type".to_vec(), name("Filespec"));
    spec.insert(b"F".to_vec(), Obj::str(file_name.chars().map(|c| if c.is_ascii() { c } else { '_' }).collect::<String>()));
    spec.insert(b"UF".to_vec(), Obj::text(file_name));
    spec.insert(b"Desc".to_vec(), Obj::text("Source document"));
    spec.insert(b"AFRelationship".to_vec(), name("Source"));
    spec.insert(b"EF".to_vec(), Obj::dict(ef));
    let spec = doc.add_object(Obj::dict(spec));
    let mut files = Dict::new();
    files.insert(b"Names".to_vec(), Obj::array(vec![Obj::text(file_name), r(spec)]));
    let mut names = doc.get(&doc.catalog(), "Names");
    if !names.is_dict() {
        names = Obj::dict(Dict::new());
    }
    names.set("EmbeddedFiles", Obj::dict(files));
    set_catalog(doc, "Names", names);
    set_catalog(doc, "AF", Obj::array(vec![r(spec)]));
}

/// Applies the options to a PDF file and writes it anew.
pub fn finish(bytes: Vec<u8>, options: &ExportOptions) -> Result<Vec<u8>, String> {
    let mut doc = Document::load(bytes, b"");
    if doc.status != Status::Ok || doc.page_count() == 0 {
        return Err("The PDF of the web view could not be read.".into());
    }
    let level = options.pdfa.to_uppercase();
    let part = level.chars().next().and_then(|c| c.to_digit(10)).unwrap_or(0);
    let conformance = level.chars().nth(1).unwrap_or(' ');
    // Document information.
    let date = pdf_date();
    let mut info = doc.info();
    if !info.is_dict() {
        info = Obj::dict(Dict::new());
    }
    for (key, value) in [("Title", &options.title), ("Author", &options.author), ("Subject", &options.subject), ("Keywords", &options.keywords)] {
        if value.trim().is_empty() {
            info.remove(key);
        } else {
            info.set(key, Obj::text(value.trim()));
        }
    }
    info.set("Creator", Obj::text("AUTEVICO Bureau Words"));
    info.set("Producer", Obj::text(PRODUCER));
    info.set("CreationDate", date.clone());
    info.set("ModDate", date);
    if part == 4 {
        // PDF 2.0 deprecates the Info dictionary except for the dates.
        for key in ["Title", "Author", "Subject", "Keywords", "Creator", "Producer"] {
            info.remove(key);
        }
    }
    match doc.trailer().get("Info").as_ref() {
        Some(rf) => doc.set_object(rf.num, info),
        None => {
            let n = doc.add_object(info);
            doc.set_trailer_entry("Info", r(n));
        }
    }
    add_outline(&mut doc, &options.outline);
    add_links(&mut doc, &options.links);
    if !options.lang.is_empty() {
        set_catalog(&mut doc, "Lang", Obj::text(&options.lang));
    }
    if !options.outline.is_empty() {
        set_catalog(&mut doc, "PageMode", name("UseOutlines"));
    }
    let mut version = options.version.clone();
    if part > 0 {
        version = match part {
            1 => "1.4",
            4 => "2.0",
            _ => "1.7",
        }
        .into();
        // Annotations must be printed and must not be hidden.
        for page in 0..doc.page_count() {
            let annots = doc.get(&doc.page(page).dict, "Annots");
            for i in 0..annots.len() {
                let Some(ar) = annots.at(i).as_ref() else { continue };
                let mut a = doc.object(ar.num);
                if !a.is_dict() {
                    continue;
                }
                let flags = doc.get(&a, "F").as_int(0);
                a.set("F", Obj::int((flags | 4) & !(1 | 2 | 32)));
                doc.set_object(ar.num, a);
            }
        }
        if conformance == 'A' || (part == 4 && !options.blocks.is_empty()) {
            add_structure(&mut doc, &options.blocks, &options.lang);
        }
        if (part == 3 || level == "4F") && !options.source.is_empty() {
            let file_name = if options.source_name.is_empty() { "source.wsd" } else { &options.source_name };
            embed_source(&mut doc, file_name, &options.source);
        }
        // Output intent with the sRGB profile.
        let mut profile = Dict::new();
        profile.insert(b"N".to_vec(), Obj::int(3));
        let profile = doc.add_object(compressed(profile, &srgb_icc_profile()));
        let mut intent = Dict::new();
        intent.insert(b"Type".to_vec(), name("OutputIntent"));
        intent.insert(b"S".to_vec(), name("GTS_PDFA1"));
        intent.insert(b"OutputConditionIdentifier".to_vec(), Obj::str("sRGB IEC61966-2.1"));
        intent.insert(b"RegistryName".to_vec(), Obj::str("http://www.color.org"));
        intent.insert(b"Info".to_vec(), Obj::str("sRGB IEC61966-2.1"));
        intent.insert(b"DestOutputProfile".to_vec(), r(profile));
        let intent = doc.add_object(Obj::dict(intent));
        set_catalog(&mut doc, "OutputIntents", Obj::array(vec![r(intent)]));
    }
    if part > 0 || version.starts_with('2') {
        let level_text = if part == 0 { String::new() } else { level.clone() };
        let packet = xmp(&XmpInfo {
            title: &options.title,
            author: &options.author,
            subject: &options.subject,
            keywords: &options.keywords,
            creator: "AUTEVICO Bureau Words",
            producer: PRODUCER,
            date: &iso_date(),
            lang: &options.lang,
            level: &level_text,
        });
        let mut d = Dict::new();
        d.insert(b"Type".to_vec(), name("Metadata"));
        d.insert(b"Subtype".to_vec(), name("XML"));
        let metadata = doc.add_object(Obj::stream(d, packet));
        set_catalog(&mut doc, "Metadata", r(metadata));
    }
    let version = if ["1.4", "1.5", "1.6", "1.7", "2.0"].contains(&version.as_str()) { Some(version.as_str()) } else { None };
    if part == 0 && version.is_none() {
        return save(&doc, SaveMode::Rewrite, None);
    }
    save(&doc, SaveMode::Rewrite, version)
}

/// Converts an opened PDF file into another version or PDF/A level (from the PDF view).
pub fn convert(doc: &Document, version: &str, pdfa: &str) -> Result<Vec<u8>, String> {
    if pdfa.is_empty() {
        // Only another version: encryption and everything else stay.
        let v = if ["1.4", "1.5", "1.6", "1.7", "2.0"].contains(&version) { Some(version) } else { None };
        return save(doc, SaveMode::Rewrite, v);
    }
    // PDF/A does not allow encryption.
    let bytes = super::saver::save_with(doc, SaveMode::Rewrite, None, true)?;
    let info = doc.info();
    let text = |k: &str| doc.resolve(info.get(k)).to_text();
    let options = ExportOptions {
        version: version.into(),
        pdfa: pdfa.into(),
        title: text("Title"),
        author: text("Author"),
        subject: text("Subject"),
        keywords: text("Keywords"),
        lang: doc.resolve(doc.catalog().get("Lang")).to_text(),
        ..Default::default()
    };
    // Level a needs the blocks of the pages: every line of text becomes a paragraph.
    let mut options = options;
    if pdfa.to_uppercase().ends_with('A') && !doc.catalog().has("StructTreeRoot") {
        for page in 0..doc.page_count() {
            let chars = Renderer::new(doc).extract_text(page);
            let mut lines: Vec<Rect> = Vec::new();
            for c in &chars {
                match lines.last_mut() {
                    Some(l) if (l.center().y - c.bbox.center().y).abs() < c.bbox.height() * 0.5 => *l = l.union(&c.bbox),
                    _ => lines.push(c.bbox),
                }
            }
            options.blocks.extend(lines.into_iter().map(|l| BlockEntry { page, rect: [l.x0, l.y0, l.x1, l.y1], tag: "P".into(), alt: String::new() }));
        }
    }
    let result = finish(bytes, &options)?;
    // Keep the structure of files that had one.
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pdf::pdfa::{check, claimed_level};

    fn sample() -> Vec<u8> {
        let content = b"BT /F1 24 Tf 10 70 Td (Hello) Tj ET";
        format!(
            "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n4 0 obj<</Length {}>>stream\n{}\nendstream endobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>endobj\ntrailer<</Root 1 0 R/Size 6>>\n%%EOF",
            content.len(),
            String::from_utf8_lossy(content)
        )
        .into_bytes()
    }

    #[test]
    fn makes_pdfa_with_structure() {
        let options = ExportOptions {
            pdfa: "2a".into(),
            title: "Probe".into(),
            lang: "de-DE".into(),
            outline: vec![OutlineEntry { title: "Kapitel".into(), level: 1, page: 0, top: 10.0 }],
            links: vec![LinkEntry { page: 0, rect: [10.0, 10.0, 50.0, 30.0], uri: "https://example.org".into(), target_page: -1, target_top: 0.0 }],
            blocks: vec![BlockEntry { page: 0, rect: [0.0, 0.0, 200.0, 40.0], tag: "H1".into(), alt: String::new() }],
            ..Default::default()
        };
        let bytes = finish(sample(), &options).unwrap();
        let doc = Document::load(bytes, b"");
        assert_eq!(doc.version(), "1.7");
        assert_eq!(claimed_level(&doc), "2A");
        assert_eq!(doc.outline()[0].title, "Kapitel");
        let content = Renderer::page_content(&doc, doc.page(0));
        assert!(String::from_utf8_lossy(&content).contains("/H1 <</MCID 0>> BDC (Hello) Tj EMC"));
        assert_eq!(Renderer::new(&doc).extract_text(0).iter().map(|c| c.text.as_str()).collect::<String>(), "Hello");
        // Only the font is a problem: Helvetica is not embedded.
        let problems = check(&doc, None);
        assert_eq!(problems, vec!["font-not-embedded|Helvetica".to_string()]);
        // Versions.
        let doc = Document::load(finish(sample(), &ExportOptions { version: "2.0".into(), ..Default::default() }).unwrap(), b"");
        assert_eq!(doc.version(), "2.0");
        assert_eq!(check(&doc, None), vec!["not-pdfa|".to_string()]);
    }
}

#[cfg(test)]
mod corpus {
    /// Converts the files in PDF_CORPUS to PDF/A-2a, 2.0 and HTML in PDF_OUT (for external checks).
    #[test]
    #[ignore]
    fn converts_corpus() {
        let (Ok(dir), Ok(out)) = (std::env::var("PDF_CORPUS"), std::env::var("PDF_OUT")) else { return };
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            let doc = super::Document::load(std::fs::read(&path).unwrap(), b"");
            if doc.status != super::Status::Ok {
                continue;
            }
            let name = path.file_stem().unwrap().to_string_lossy().to_string();
            for (suffix, version, level) in [("2a", "", "2a"), ("v20", "2.0", "")] {
                match super::convert(&doc, version, level) {
                    Ok(bytes) => std::fs::write(format!("{out}/{name}-{suffix}.pdf"), bytes).unwrap(),
                    Err(e) => println!("{name} {suffix}: {e}"),
                }
            }
            let html = crate::pdf::convert::to_html(&doc).html;
            std::fs::write(format!("{out}/{name}.html"), html).unwrap();
        }
    }
}
