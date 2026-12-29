// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// The PDF reader: reads all PDF versions (1.0 to 2.0), cross-reference tables and streams,
// hybrid files, incremental updates, object streams, encrypted files (standard security
// handler) and repairs damaged files by scanning for objects. It gives access to the objects,
// the decoded streams, the pages and the outline (ISO 32000-2, chapter 7 and 12.3).

use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap, HashSet};

use super::crypt::SecurityHandler;
use super::filters::{self, Decoded, Filter};
use super::geom::Rect;
use super::object::{find, find_last, is_delimiter, is_white, Dict, Lexer, Obj, Ref};

const MAX_OBJECT_NUMBER: i64 = 8_388_607;
const MAX_PAGES: usize = 100_000;
const MAX_RESOLVE_DEPTH: usize = 32;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum XrefKind {
    Free,
    Offset,
    Compressed,
}

#[derive(Clone, Copy, Debug)]
pub struct XrefEntry {
    pub kind: XrefKind,
    pub offset: i64, // file offset, or the object stream number for compressed objects
    pub gen: i32,    // generation, or the index in the object stream
}

#[derive(Clone, Debug)]
pub struct Page {
    pub r#ref: Ref,
    pub dict: Obj,
    pub resources: Obj,
    pub media_box: Rect,
    pub crop_box: Rect,
    pub rotate: i32, // 0, 90, 180 or 270
}

impl Page {
    /// The visible area: the crop box clipped to the media box.
    pub fn bbox(&self) -> Rect {
        let r = self.crop_box.intersect(&self.media_box);
        if r.is_empty() {
            self.media_box
        } else {
            r
        }
    }
    /// The size as shown (rotation applied), in points.
    pub fn display_size(&self) -> (f64, f64) {
        let b = self.bbox();
        if self.rotate == 90 || self.rotate == 270 {
            (b.height(), b.width())
        } else {
            (b.width(), b.height())
        }
    }
}

#[derive(Clone, Debug, Default, serde::Serialize)]
pub struct OutlineItem {
    pub title: String,
    pub page: i32,  // target page, -1 if none
    pub top: f64,   // target position from the top of the page in points, -1 if unknown
    pub uri: String,
    pub open: bool,
    pub children: Vec<OutlineItem>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Ok,
    NeedsPassword,
    Damaged,
    Unsupported,
    Empty,
}

pub fn rect_of(array: &Obj, fallback: Rect) -> Rect {
    if !array.is_array() || array.len() < 4 {
        return fallback;
    }
    let r = Rect::new(array.at(0).as_f64(0.0), array.at(1).as_f64(0.0), array.at(2).as_f64(0.0), array.at(3).as_f64(0.0));
    if r.is_empty() {
        fallback
    } else {
        r
    }
}

pub struct Document {
    data: Vec<u8>,
    pub status: Status,
    pub error: String,
    header_version: String,
    xref: BTreeMap<i32, XrefEntry>,
    trailer: Obj,
    size: i32,
    start_xref: i64,
    xref_streams: bool,
    repaired: bool,
    security: Option<SecurityHandler>,
    encrypt_ref: Ref,
    cache: RefCell<HashMap<i32, Obj>>,
    object_streams: RefCell<HashMap<i32, HashMap<i64, Obj>>>,
    loading: RefCell<Vec<i32>>,
    pages: Vec<Page>,
    page_index: HashMap<i32, usize>,
    changed: BTreeMap<i32, Obj>,
    /// ICC profiles read so far (by object number; -1: the CMYK profile of the output intent)
    pub(crate) profiles: RefCell<HashMap<i32, Option<std::sync::Arc<super::icc::Icc>>>>,
}

impl Default for Document {
    fn default() -> Document {
        Document {
            data: Vec::new(),
            status: Status::Empty,
            error: String::new(),
            header_version: String::new(),
            xref: BTreeMap::new(),
            trailer: Obj::Null,
            size: 0,
            start_xref: 0,
            xref_streams: false,
            repaired: false,
            security: None,
            encrypt_ref: Ref::new(-1, 0),
            cache: RefCell::new(HashMap::new()),
            object_streams: RefCell::new(HashMap::new()),
            loading: RefCell::new(Vec::new()),
            pages: Vec::new(),
            page_index: HashMap::new(),
            changed: BTreeMap::new(),
            profiles: RefCell::new(HashMap::new()),
        }
    }
}

impl Document {
    /// Reads a file. A password is only needed for files that cannot be opened with the empty
    /// user password.
    pub fn load(data: Vec<u8>, password: &[u8]) -> Document {
        let mut doc = Document { status: Status::Damaged, ..Default::default() };
        let Some(header) = find(&data, b"%PDF-", 0).filter(|&h| h <= 1024) else {
            doc.error = "not a PDF file".into();
            return doc;
        };
        doc.header_version = String::from_utf8_lossy(&data[header + 5..(header + 8).min(data.len())]).into_owned();
        // Some files have garbage before the header; offsets are then relative to it.
        doc.data = if header > 0 { data[header..].to_vec() } else { data };

        let mut ok = false;
        if let Some(startxref) = find_last(&doc.data, b"startxref") {
            let mut lexer = Lexer::new(&doc.data, startxref + 9);
            if let Some(offset) = lexer.read_int() {
                if offset > 0 && (offset as usize) < doc.data.len() {
                    doc.start_xref = offset;
                    ok = doc.read_xref(offset);
                }
            }
        }
        if ok {
            let root = doc.resolve(doc.trailer.get("Root"));
            ok = root.is_dict() && doc.resolve(root.get("Pages")).is_dict();
        }
        if !ok {
            doc.xref.clear();
            doc.cache.borrow_mut().clear();
            doc.object_streams.borrow_mut().clear();
            if !doc.reconstruct() {
                doc.error = "damaged file (no catalog found)".into();
                return doc;
            }
            doc.repaired = true;
        }

        let encrypt_entry = doc.trailer.get("Encrypt").clone();
        if !encrypt_entry.is_null() {
            if let Some(r) = encrypt_entry.as_ref() {
                doc.encrypt_ref = r;
            }
            let encrypt = doc.resolve(&encrypt_entry);
            let file_id = doc.resolve(doc.trailer.get("ID")).at(0).bytes().to_vec();
            let Some(mut handler) = SecurityHandler::new(&encrypt, &file_id) else {
                doc.status = Status::Unsupported;
                doc.error = "unsupported encryption".into();
                return doc;
            };
            if !handler.authenticate(password) && !handler.authenticate(b"") {
                doc.status = Status::NeedsPassword;
                doc.error = "protected by a password".into();
                return doc;
            }
            doc.security = Some(handler);
            // Objects read so far (the encryption dictionary and the root) were not decrypted.
            let keep = doc.cache.borrow().get(&doc.encrypt_ref.num).cloned();
            doc.cache.borrow_mut().clear();
            doc.object_streams.borrow_mut().clear();
            if let Some(k) = keep {
                doc.cache.borrow_mut().insert(doc.encrypt_ref.num, k);
            }
        }

        doc.build_pages();
        if doc.pages.is_empty() {
            // A broken page tree: take the page objects in the order of the file.
            let nums: Vec<i32> = doc.xref.iter().filter(|(_, e)| e.kind != XrefKind::Free).map(|(n, _)| *n).collect();
            for num in nums {
                let o = doc.object(num);
                if o.is_dict() && o.get("Type").is_name_of("Page") {
                    let media = rect_of(&doc.resolve(o.get("MediaBox")), Rect::new(0.0, 0.0, 612.0, 792.0));
                    let page = Page {
                        r#ref: Ref::new(num, 0),
                        resources: doc.resolve(o.get("Resources")),
                        media_box: media,
                        crop_box: rect_of(&doc.resolve(o.get("CropBox")), media),
                        rotate: ((doc.resolve(o.get("Rotate")).as_int(0) % 360 + 360) % 360 / 90 * 90) as i32,
                        dict: o,
                    };
                    doc.page_index.insert(num, doc.pages.len());
                    doc.pages.push(page);
                }
            }
        }
        if doc.pages.is_empty() {
            doc.error = "no pages".into();
            return doc;
        }
        doc.status = Status::Ok;
        doc
    }

    /// The version from the header, or from /Version of the catalog if that is later.
    pub fn version(&self) -> String {
        let mut v = self.header_version.clone();
        let cv = self.resolve(self.catalog().get("Version"));
        if cv.is_name() && cv.name_str() > v.as_str() {
            v = cv.name_str().to_string();
        }
        v
    }

    pub fn was_repaired(&self) -> bool {
        self.repaired
    }
    pub fn is_encrypted(&self) -> bool {
        self.security.is_some()
    }
    pub fn security(&self) -> Option<&SecurityHandler> {
        self.security.as_ref()
    }
    pub fn encrypt_ref(&self) -> Ref {
        self.encrypt_ref
    }
    pub fn data(&self) -> &[u8] {
        &self.data
    }
    /// The trailer dictionary (with the changes of set_trailer_entry).
    pub fn trailer(&self) -> Obj {
        self.changed.get(&0).cloned().unwrap_or_else(|| self.trailer.clone())
    }
    pub fn set_trailer_entry(&mut self, key: &str, value: Obj) {
        let mut t = self.trailer();
        t.set(key, value);
        self.changed.insert(0, t);
    }
    pub fn catalog(&self) -> Obj {
        self.resolve(self.trailer().get("Root"))
    }
    pub fn info(&self) -> Obj {
        self.resolve(self.trailer().get("Info"))
    }
    pub fn xref(&self) -> &BTreeMap<i32, XrefEntry> {
        &self.xref
    }
    pub fn object_count(&self) -> i32 {
        self.size
    }
    pub fn last_xref_offset(&self) -> i64 {
        self.start_xref
    }
    pub fn uses_xref_streams(&self) -> bool {
        self.xref_streams
    }

    fn add_entry(&mut self, num: i64, entry: XrefEntry) {
        if num <= 0 || num > MAX_OBJECT_NUMBER {
            return;
        }
        // The newest section is read first: older entries do not replace it.
        self.xref.entry(num as i32).or_insert(entry);
    }

    fn read_xref(&mut self, mut offset: i64) -> bool {
        let mut visited: Vec<i64> = Vec::new();
        let mut first = true;
        while offset > 0 && (offset as usize) < self.data.len() && !visited.contains(&offset) && visited.len() < 1000 {
            visited.push(offset);
            let mut lexer = Lexer::new(&self.data, offset as usize);
            lexer.skip_white();
            let pos = lexer.pos;
            let (ok, trailer) = if self.data[pos..].starts_with(b"xref") {
                let (ok, trailer) = self.read_xref_table(pos);
                if ok {
                    if let Obj::Int(stm) = trailer.get("XRefStm") {
                        // Hybrid file: the stream holds the compressed objects of this section.
                        self.read_xref_stream(*stm);
                    }
                }
                (ok, trailer)
            } else {
                let (ok, trailer) = self.read_xref_stream(pos as i64);
                if ok {
                    self.xref_streams = true;
                }
                (ok, trailer)
            };
            if !ok {
                return !first && self.trailer.is_dict();
            }
            if first {
                self.size = trailer.get("Size").as_int(0) as i32;
                self.trailer = trailer.clone();
                first = false;
            }
            let prev = trailer.get("Prev");
            offset = if prev.is_number() { prev.as_int(0) } else { 0 };
        }
        self.trailer.is_dict()
    }

    fn read_xref_table(&mut self, offset: usize) -> (bool, Obj) {
        let data = std::mem::take(&mut self.data);
        let mut lexer = Lexer::new(&data, offset + 4);
        let mut entries = Vec::new();
        let mut ok = true;
        loop {
            let before = lexer.pos;
            let Some(start) = lexer.read_int() else {
                lexer.pos = before;
                break;
            };
            let count = lexer.read_int();
            let Some(count) = count.filter(|&c| start >= 0 && (0..=MAX_OBJECT_NUMBER).contains(&c)) else {
                ok = false;
                break;
            };
            for i in 0..count {
                let (Some(off), Some(gen)) = (lexer.read_int(), lexer.read_int()) else {
                    ok = false;
                    break;
                };
                let kind = lexer.token();
                if !kind.is_op() {
                    ok = false;
                    break;
                }
                let num = start + i;
                let mut entry = XrefEntry { kind: XrefKind::Free, offset: 0, gen: 0 };
                if kind.bytes() == b"n" && off > 0 {
                    entry = XrefEntry { kind: XrefKind::Offset, offset: off, gen: gen as i32 };
                }
                if num == 0 && entry.kind == XrefKind::Offset {
                    continue;
                }
                entries.push((num, entry));
            }
            if !ok {
                break;
            }
        }
        let mut trailer = Obj::Null;
        if ok {
            let keyword = lexer.token();
            if keyword.is_op_of("trailer") {
                trailer = lexer.object(true);
            }
        }
        self.data = data;
        if !ok || !trailer.is_dict() {
            return (false, Obj::Null);
        }
        for (num, e) in entries {
            self.add_entry(num, e);
        }
        (true, trailer)
    }

    fn read_xref_stream(&mut self, offset: i64) -> (bool, Obj) {
        let stream = self.parse_indirect(offset, -1, -1, false);
        if !stream.is_stream() || !stream.get("Type").is_name_of("XRef") {
            return (false, Obj::Null);
        }
        let data = self.stream_data(&stream);
        let w = stream.get("W");
        if w.len() < 3 {
            return (false, Obj::Null);
        }
        let ws: Vec<i64> = (0..3).map(|i| w.at(i).as_int(0)).collect();
        if ws.iter().any(|&x| !(0..=8).contains(&x)) || ws.iter().sum::<i64>() == 0 {
            return (false, Obj::Null);
        }
        let entry_size = ws.iter().sum::<i64>() as usize;
        let mut index = stream.get("Index").clone();
        if !index.is_array() {
            index = Obj::array(vec![Obj::Int(0), stream.get("Size").clone()]);
        }
        let mut pos = 0usize;
        let field = |pos: &mut usize, width: i64| -> i64 {
            let mut v: i64 = 0;
            for _ in 0..width {
                if *pos < data.len() {
                    v = v << 8 | data[*pos] as i64;
                    *pos += 1;
                }
            }
            v
        };
        let mut i = 0;
        while i + 1 < index.len() {
            let start = index.at(i).as_int(0);
            let count = index.at(i + 1).as_int(0);
            let mut k = 0;
            while k < count && pos + entry_size <= data.len() {
                let kind = if ws[0] == 0 { 1 } else { field(&mut pos, ws[0]) };
                let f2 = field(&mut pos, ws[1]);
                let f3 = field(&mut pos, ws[2]);
                let entry = match kind {
                    1 => XrefEntry { kind: XrefKind::Offset, offset: f2, gen: f3 as i32 },
                    2 => XrefEntry { kind: XrefKind::Compressed, offset: f2, gen: f3 as i32 },
                    _ => XrefEntry { kind: XrefKind::Free, offset: 0, gen: 0 },
                };
                self.add_entry(start + k, entry);
                k += 1;
            }
            i += 2;
        }
        (true, Obj::dict(stream.dict_items().clone()))
    }

    fn reconstruct(&mut self) -> bool {
        let d = &self.data;
        let mut found: BTreeMap<i32, XrefEntry> = BTreeMap::new();
        let mut last_trailer = Obj::Null;
        let mut pos = 0;
        while let Some(p0) = find(d, b"obj", pos) {
            let end = p0 + 3;
            if end < d.len() && !is_white(d[end]) && !is_delimiter(d[end]) {
                pos = end;
                continue;
            }
            let mut p = p0 as isize - 1;
            while p >= 0 && is_white(d[p as usize]) {
                p -= 1;
            }
            let gen_end = p + 1;
            while p >= 0 && d[p as usize].is_ascii_digit() {
                p -= 1;
            }
            let gen_start = p + 1;
            while p >= 0 && is_white(d[p as usize]) {
                p -= 1;
            }
            let num_end = p + 1;
            while p >= 0 && d[p as usize].is_ascii_digit() {
                p -= 1;
            }
            let num_start = p + 1;
            if gen_start < gen_end && num_start < num_end && gen_start > num_end {
                let num = std::str::from_utf8(&d[num_start as usize..num_end as usize]).ok().and_then(|s| s.parse::<i64>().ok());
                let gen = std::str::from_utf8(&d[gen_start as usize..gen_end as usize]).ok().and_then(|s| s.parse::<i32>().ok());
                if let (Some(num), Some(gen)) = (num, gen) {
                    if num > 0 && num <= MAX_OBJECT_NUMBER {
                        found.insert(num as i32, XrefEntry { kind: XrefKind::Offset, offset: num_start as i64, gen });
                    }
                }
            }
            pos = end;
        }
        let mut t = 0;
        while let Some(p) = find(d, b"trailer", t) {
            let mut lexer = Lexer::new(d, p + 7);
            let trailer = lexer.object(true);
            if trailer.is_dict() && trailer.has("Root") {
                last_trailer = trailer;
            }
            t = p + 7;
        }
        self.xref = found.clone();
        self.cache.borrow_mut().clear();
        self.object_streams.borrow_mut().clear();
        let mut streams = Vec::new();
        for (num, e) in &found {
            let o = self.parse_indirect(e.offset, *num, -1, false);
            if o.is_stream() && o.get("Type").is_name_of("ObjStm") {
                streams.push(*num);
            } else if o.is_stream() && o.get("Type").is_name_of("XRef") && o.has("Root") && !last_trailer.is_dict() {
                last_trailer = Obj::dict(o.dict_items().clone());
            }
        }
        for stream_num in streams {
            let stream = self.object(stream_num);
            let data = self.stream_data(&stream);
            let mut lexer = Lexer::new(&data, 0);
            let n = stream.get("N").as_int(0);
            for i in 0..n.min(100_000) {
                let (Some(num), Some(_off)) = (lexer.read_int(), lexer.read_int()) else { break };
                if num > 0 && num <= MAX_OBJECT_NUMBER && !found.contains_key(&(num as i32)) {
                    self.xref.insert(num as i32, XrefEntry { kind: XrefKind::Compressed, offset: stream_num as i64, gen: i as i32 });
                }
            }
        }
        self.trailer = if last_trailer.is_dict() { last_trailer } else { Obj::dict(Dict::new()) };
        let root = self.resolve(self.trailer.get("Root"));
        if !root.is_dict() || !self.resolve(root.get("Pages")).is_dict() {
            let nums: Vec<(i32, XrefEntry)> = self.xref.iter().map(|(k, v)| (*k, *v)).collect();
            for (num, e) in nums {
                let o = self.object(num);
                if o.is_dict() && o.get("Type").is_name_of("Catalog") && self.resolve(o.get("Pages")).is_dict() {
                    let gen = if e.kind == XrefKind::Offset { e.gen } else { 0 };
                    self.trailer.set("Root", Obj::Ref(Ref::new(num, gen)));
                    break;
                }
            }
        }
        self.size = self.xref.keys().next_back().map(|k| k + 1).unwrap_or(0);
        self.resolve(self.trailer.get("Root")).is_dict()
    }

    fn stream_bytes(&self, lexer: &mut Lexer, dict: &Obj) -> Vec<u8> {
        let d = &self.data;
        let mut pos = lexer.pos;
        if pos < d.len() && d[pos] == b'\r' {
            pos += 1;
        }
        if pos < d.len() && d[pos] == b'\n' {
            pos += 1;
        }
        let length_obj = dict.get("Length");
        let mut length: i64 = match length_obj {
            Obj::Int(v) => *v,
            Obj::Ref(_) => self.resolve(length_obj).as_int(-1),
            _ => -1,
        };
        let mut valid = length >= 0 && pos as i64 + length <= d.len() as i64;
        if valid {
            let mut e = pos + length as usize;
            while e < d.len() && is_white(d[e]) {
                e += 1;
            }
            valid = d[e..].starts_with(b"endstream");
        }
        if !valid {
            match find(d, b"endstream", pos) {
                None => length = (d.len() - pos) as i64,
                Some(end) => {
                    let mut e = end;
                    if e > pos && d[e - 1] == b'\n' {
                        e -= 1;
                    }
                    if e > pos && d[e - 1] == b'\r' {
                        e -= 1;
                    }
                    length = (e - pos) as i64;
                }
            }
        }
        let end = (pos + length as usize).min(d.len());
        lexer.pos = end;
        d[pos.min(end)..end].to_vec()
    }

    fn decrypt_object(&self, o: &mut Obj, num: i32, gen: i32) {
        let Some(sec) = &self.security else { return };
        match o {
            Obj::Str(b, hex) => {
                let h = *hex;
                *o = Obj::Str(sec.decrypt_string(b, num, gen).into(), h);
            }
            Obj::Array(_) => {
                for item in o.array_mut().unwrap() {
                    self.decrypt_object(item, num, gen);
                }
            }
            Obj::Dict(_) | Obj::Stream(_) => {
                for value in o.dict_mut().unwrap().values_mut() {
                    self.decrypt_object(value, num, gen);
                }
            }
            _ => {}
        }
    }

    fn parse_indirect(&self, offset: i64, expected_num: i32, expected_gen: i32, decrypt: bool) -> Obj {
        if offset < 0 || offset as usize >= self.data.len() {
            return Obj::Null;
        }
        let mut lexer = Lexer::new(&self.data, offset as usize);
        let (Some(num), Some(gen)) = (lexer.read_int(), lexer.read_int()) else { return Obj::Null };
        if (expected_num >= 0 && num != expected_num as i64) || (expected_gen >= 0 && gen != expected_gen as i64 && expected_num < 0) {
            return Obj::Null;
        }
        if !lexer.token().is_op_of("obj") {
            return Obj::Null;
        }
        let mut value = lexer.object(true);
        let next = lexer.token();
        let (num, gen) = (num as i32, gen as i32);
        if next.is_op_of("stream") && value.is_dict() {
            let mut data = self.stream_bytes(&mut lexer, &value);
            if decrypt {
                if let Some(sec) = &self.security {
                    if !value.get("Type").is_name_of("XRef") {
                        let filter = self.resolve(value.get("Filter"));
                        let mut identity = filter.is_name_of("Crypt") || (filter.is_array() && filter.at(0).is_name_of("Crypt"));
                        if value.get("Type").is_name_of("Metadata") && !sec.encrypt_metadata {
                            identity = true;
                        }
                        if !identity {
                            data = sec.decrypt_stream(&data, num, gen);
                        }
                    }
                }
            }
            let mut stream = Obj::stream(value.dict_items().clone(), data);
            if decrypt {
                self.decrypt_object(&mut stream, num, gen);
            }
            return stream;
        }
        if decrypt {
            self.decrypt_object(&mut value, num, gen);
        }
        value
    }

    fn load_compressed(&self, stream_num: i32, index: i32, num: i32) -> Obj {
        if !self.object_streams.borrow().contains_key(&stream_num) {
            self.object_streams.borrow_mut().insert(stream_num, HashMap::new()); // guard against loops
            let mut objects: HashMap<i64, Obj> = HashMap::new();
            let stream = self.object(stream_num);
            if stream.is_stream() {
                let data = self.stream_data(&stream);
                let n = stream.get("N").as_int(0).clamp(0, 1_000_000);
                let first = stream.get("First").as_int(0).max(0) as usize;
                let mut header = Lexer::new(&data, 0);
                let mut entries = Vec::new();
                for _ in 0..n {
                    let (Some(obj_num), Some(off)) = (header.read_int(), header.read_int()) else { break };
                    entries.push((obj_num, off));
                }
                for (i, (obj_num, off)) in entries.iter().enumerate() {
                    let mut lexer = Lexer::new(&data, first + (*off).max(0) as usize);
                    let value = lexer.object(true);
                    objects.insert(i as i64, value.clone());
                    objects.insert(-1 - obj_num, value);
                }
            }
            self.object_streams.borrow_mut().insert(stream_num, objects);
        }
        let streams = self.object_streams.borrow();
        let objects = &streams[&stream_num];
        if let Some(o) = objects.get(&(-1 - num as i64)) {
            if !o.is_null() {
                return o.clone();
            }
        }
        objects.get(&(index as i64)).cloned().unwrap_or(Obj::Null)
    }

    pub fn object(&self, num: i32) -> Obj {
        if num > 0 {
            if let Some(o) = self.changed.get(&num) {
                return o.clone();
            }
        }
        if let Some(o) = self.cache.borrow().get(&num) {
            return o.clone();
        }
        let Some(e) = self.xref.get(&num).copied() else { return Obj::Null };
        if e.kind == XrefKind::Free || self.loading.borrow().contains(&num) || self.loading.borrow().len() > 64 {
            return Obj::Null;
        }
        self.loading.borrow_mut().push(num);
        let mut value;
        if e.kind == XrefKind::Offset {
            value = self.parse_indirect(e.offset, num, e.gen, num != self.encrypt_ref.num);
            if value.is_null() && !self.repaired {
                // Wrong offset: look for the object near the offset.
                let pattern = format!("{} {} obj", num, e.gen);
                if let Some(near) = find(&self.data, pattern.as_bytes(), (e.offset - 64).max(0) as usize) {
                    if (near as i64) < e.offset + 1024 {
                        value = self.parse_indirect(near as i64, num, e.gen, num != self.encrypt_ref.num);
                    }
                }
            }
        } else {
            value = self.load_compressed(e.offset as i32, e.gen, num);
        }
        self.loading.borrow_mut().pop();
        self.cache.borrow_mut().insert(num, value.clone());
        value
    }

    /// Follows references (also chains); returns other objects unchanged.
    pub fn resolve(&self, o: &Obj) -> Obj {
        let mut current = o.clone();
        for _ in 0..MAX_RESOLVE_DEPTH {
            match current {
                Obj::Ref(r) => current = self.object(r.num),
                _ => return current,
            }
        }
        if current.is_ref() {
            Obj::Null
        } else {
            current
        }
    }

    /// resolve(dict.get(key))
    pub fn get(&self, dict: &Obj, key: &str) -> Obj {
        self.resolve(dict.get(key))
    }

    pub fn filters_of(&self, stream: &Obj) -> Vec<Filter> {
        let mut filters = Vec::new();
        let filter = self.resolve(stream.get("Filter"));
        let mut parms = self.resolve(stream.get("DecodeParms"));
        if parms.is_null() {
            parms = self.resolve(stream.get("DP"));
        }
        if filter.is_name() {
            let p = if parms.is_array() { self.resolve(parms.at(0)) } else { parms };
            filters.push(Filter { name: filter.name_str().to_string(), parms: p });
        } else if filter.is_array() {
            for i in 0..filter.len() {
                let name = self.resolve(filter.at(i));
                if name.is_name() {
                    let p = if parms.is_array() {
                        self.resolve(parms.at(i))
                    } else if i == 0 {
                        parms.clone()
                    } else {
                        Obj::Null
                    };
                    filters.push(Filter { name: name.name_str().to_string(), parms: p });
                }
            }
        }
        filters
    }

    pub fn decode_stream(&self, stream: &Obj) -> Decoded {
        let Some(s) = stream.stream_ref() else { return Decoded::default() };
        let filters = self.filters_of(stream);
        let mut globals = Vec::new();
        for f in &filters {
            if f.name == "JBIG2Decode" {
                let g = self.resolve(f.parms.get("JBIG2Globals"));
                if g.is_stream() {
                    globals = self.stream_data(&g);
                }
            }
        }
        filters::decode(&s.data, &filters, &globals)
    }

    /// The decoded data of a stream (empty on error).
    pub fn stream_data(&self, stream: &Obj) -> Vec<u8> {
        self.decode_stream(stream).data
    }

    // Pages -----------------------------------------------------------------------------------

    fn build_pages(&mut self) {
        self.pages.clear();
        self.page_index.clear();
        let root = self.resolve(self.catalog().get("Pages"));
        let mut seen = HashSet::new();
        self.collect_pages(&root, Obj::Null, Rect::new(0.0, 0.0, 612.0, 792.0), Rect::default(), 0, 0, &mut seen);
    }

    pub fn refresh_pages(&mut self) {
        self.build_pages();
    }

    #[allow(clippy::too_many_arguments)]
    fn collect_pages(&mut self, node: &Obj, mut resources: Obj, mut media: Rect, mut crop: Rect, mut rotate: i64, depth: usize, seen: &mut HashSet<i32>) {
        if !node.is_dict() || depth > 64 || self.pages.len() >= MAX_PAGES {
            return;
        }
        if node.has("Resources") {
            resources = self.resolve(node.get("Resources"));
        }
        if node.has("MediaBox") {
            media = rect_of(&self.resolve(node.get("MediaBox")), media);
        }
        if node.has("CropBox") {
            crop = rect_of(&self.resolve(node.get("CropBox")), crop);
        }
        if node.has("Rotate") {
            rotate = self.resolve(node.get("Rotate")).as_int(0);
        }
        let kids = self.resolve(node.get("Kids"));
        let is_page = node.get("Type").is_name_of("Page") || (!kids.is_array() && !node.get("Type").is_name_of("Pages"));
        if is_page {
            return;
        }
        for i in 0..kids.len() {
            let kid_ref = kids.at(i).clone();
            if let Some(r) = kid_ref.as_ref() {
                if !seen.insert(r.num) {
                    continue;
                }
            }
            let kid = self.resolve(&kid_ref);
            if !kid.is_dict() {
                continue;
            }
            let kid_kids = self.resolve(kid.get("Kids"));
            let kid_is_page = kid.get("Type").is_name_of("Page") || (!kid_kids.is_array() && !kid.get("Type").is_name_of("Pages"));
            if kid_is_page {
                let page_media = if kid.has("MediaBox") { rect_of(&self.resolve(kid.get("MediaBox")), media) } else { media };
                let c = if kid.has("CropBox") { rect_of(&self.resolve(kid.get("CropBox")), crop) } else { crop };
                let r = if kid.has("Rotate") { self.resolve(kid.get("Rotate")).as_int(0) } else { rotate };
                let page = Page {
                    r#ref: kid_ref.as_ref().unwrap_or(Ref::new(-1, 0)),
                    resources: if kid.has("Resources") { self.resolve(kid.get("Resources")) } else { resources.clone() },
                    media_box: page_media,
                    crop_box: if c.is_empty() { page_media } else { c },
                    rotate: (((r % 360) + 360) % 360 / 90 * 90) as i32,
                    dict: kid,
                };
                if page.r#ref.num >= 0 {
                    self.page_index.insert(page.r#ref.num, self.pages.len());
                }
                self.pages.push(page);
            } else {
                self.collect_pages(&kid, resources.clone(), media, crop, rotate, depth + 1, seen);
            }
        }
    }

    pub fn page_count(&self) -> usize {
        self.pages.len()
    }
    pub fn page(&self, i: usize) -> &Page {
        &self.pages[i]
    }
    pub fn pages(&self) -> &[Page] {
        &self.pages
    }
    pub fn page_index(&self, r: Ref) -> Option<usize> {
        self.page_index.get(&r.num).copied()
    }

    // Navigation ------------------------------------------------------------------------------

    pub fn lookup_name(&self, tree: &Obj, name: &[u8], depth: usize) -> Obj {
        if !tree.is_dict() || depth > 32 {
            return Obj::Null;
        }
        let names = self.resolve(tree.get("Names"));
        let mut i = 0;
        while i + 1 < names.len() {
            if self.resolve(names.at(i)).bytes() == name {
                return self.resolve(names.at(i + 1));
            }
            i += 2;
        }
        let kids = self.resolve(tree.get("Kids"));
        for i in 0..kids.len() {
            let kid = self.resolve(kids.at(i));
            let limits = self.resolve(kid.get("Limits"));
            if limits.len() >= 2 {
                let low = self.resolve(limits.at(0));
                let high = self.resolve(limits.at(1));
                if name < low.bytes() || name > high.bytes() {
                    continue;
                }
            }
            let found = self.lookup_name(&kid, name, depth + 1);
            if !found.is_null() {
                return found;
            }
        }
        Obj::Null
    }

    /// All (name, value) pairs of a name tree.
    pub fn name_tree_entries(&self, tree: &Obj) -> Vec<(Vec<u8>, Obj)> {
        let mut out = Vec::new();
        self.collect_names(tree, 0, &mut out);
        out
    }

    fn collect_names(&self, tree: &Obj, depth: usize, out: &mut Vec<(Vec<u8>, Obj)>) {
        if !tree.is_dict() || depth > 32 || out.len() > 100_000 {
            return;
        }
        let names = self.resolve(tree.get("Names"));
        let mut i = 0;
        while i + 1 < names.len() {
            out.push((self.resolve(names.at(i)).bytes().to_vec(), names.at(i + 1).clone()));
            i += 2;
        }
        let kids = self.resolve(tree.get("Kids"));
        for i in 0..kids.len() {
            self.collect_names(&self.resolve(kids.at(i)), depth + 1, out);
        }
    }

    /// Resolves a destination (array, name or string) to a page and a position from the top.
    pub fn resolve_destination(&self, destination: &Obj) -> Option<(usize, f64)> {
        let mut dest = self.resolve(destination);
        if dest.is_name() || dest.is_string() {
            let mut found = Obj::Null;
            if dest.is_name() {
                found = self.resolve(self.resolve(self.catalog().get("Dests")).get(dest.name_str()));
            }
            if found.is_null() {
                found = self.lookup_name(&self.resolve(self.resolve(self.catalog().get("Names")).get("Dests")), dest.bytes(), 0);
            }
            dest = found;
            if dest.is_dict() {
                dest = self.resolve(dest.get("D"));
            }
        }
        if !dest.is_array() || dest.is_empty() {
            return None;
        }
        let target = dest.at(0);
        let index = match target {
            Obj::Ref(r) => self.page_index(*r)?,
            Obj::Int(i) if *i >= 0 => *i as usize,
            _ => return None,
        };
        if index >= self.page_count() {
            return None;
        }
        let kind = self.resolve(dest.at(1));
        let kind = kind.name_str();
        let num = |i: usize| {
            let v = self.resolve(dest.at(i));
            if v.is_number() {
                Some(v.as_f64(0.0))
            } else {
                None
            }
        };
        let y = match kind {
            "XYZ" => num(3),
            "FitH" | "FitBH" => num(2),
            "FitR" => num(3).zip(num(5)).map(|(a, b)| a.max(b)),
            _ => None,
        };
        let top = match y {
            Some(y) => (self.pages[index].bbox().y1 - y).max(0.0),
            None => -1.0,
        };
        Some((index, top))
    }

    fn outline_level(&self, first: &Obj, depth: usize, seen: &mut HashSet<i32>, count: &mut usize) -> Vec<OutlineItem> {
        let mut items = Vec::new();
        let mut r = first.clone();
        while !r.is_null() && depth < 32 && *count < 100_000 {
            if let Some(rr) = r.as_ref() {
                if !seen.insert(rr.num) {
                    break;
                }
            }
            let item = self.resolve(&r);
            if !item.is_dict() {
                break;
            }
            *count += 1;
            let mut entry = OutlineItem {
                title: self.resolve(item.get("Title")).to_text(),
                open: self.resolve(item.get("Count")).as_int(0) > 0,
                page: -1,
                top: -1.0,
                ..Default::default()
            };
            let mut dest = item.get("Dest").clone();
            let action = self.resolve(item.get("A"));
            if dest.is_null() && action.is_dict() {
                match self.resolve(action.get("S")).name_str() {
                    "GoTo" => dest = action.get("D").clone(),
                    "URI" => entry.uri = String::from_utf8_lossy(self.resolve(action.get("URI")).bytes()).into_owned(),
                    _ => {}
                }
            }
            if !dest.is_null() {
                if let Some((p, t)) = self.resolve_destination(&dest) {
                    entry.page = p as i32;
                    entry.top = t;
                }
            }
            entry.children = self.outline_level(item.get("First"), depth + 1, seen, count);
            items.push(entry);
            r = item.get("Next").clone();
        }
        items
    }

    pub fn outline(&self) -> Vec<OutlineItem> {
        let outlines = self.resolve(self.catalog().get("Outlines"));
        let mut seen = HashSet::new();
        let mut count = 0;
        self.outline_level(outlines.get("First"), 0, &mut seen, &mut count)
    }

    pub fn title(&self) -> String {
        self.resolve(self.info().get("Title")).to_text()
    }

    // Editing ---------------------------------------------------------------------------------

    /// Replaces an object in memory (editing); the saver writes these objects.
    pub fn set_object(&mut self, num: i32, o: Obj) {
        self.changed.insert(num, o);
        self.cache.borrow_mut().remove(&num);
    }

    pub fn add_object(&mut self, o: Obj) -> i32 {
        let mut num = self.size.max(1);
        if let Some(k) = self.xref.keys().next_back() {
            num = num.max(k + 1);
        }
        if let Some(k) = self.changed.keys().next_back() {
            num = num.max(k + 1);
        }
        self.changed.insert(num, o);
        self.size = self.size.max(num + 1);
        num
    }

    pub fn changed_objects(&self) -> &BTreeMap<i32, Obj> {
        &self.changed
    }

    /// Restores an earlier state of the changes (undo).
    pub fn set_changed_objects(&mut self, changed: BTreeMap<i32, Obj>) {
        {
            let mut cache = self.cache.borrow_mut();
            for k in self.changed.keys() {
                cache.remove(k);
            }
            for k in changed.keys() {
                cache.remove(k);
            }
        }
        self.changed = changed;
        if let Some(k) = self.changed.keys().next_back() {
            self.size = self.size.max(k + 1);
        }
        self.build_pages();
    }

    pub fn is_modified(&self) -> bool {
        !self.changed.is_empty()
    }

    /// The generation number of an object (0 for new and compressed objects).
    pub fn generation(&self, num: i32) -> i32 {
        match self.xref.get(&num) {
            Some(e) if e.kind == XrefKind::Offset => e.gen,
            _ => 0,
        }
    }

    /// All object numbers that exist (in the file or changed).
    pub fn object_numbers(&self) -> Vec<i32> {
        let mut nums: Vec<i32> = self.xref.iter().filter(|(_, e)| e.kind != XrefKind::Free).map(|(n, _)| *n).collect();
        for k in self.changed.keys() {
            if *k > 0 && !self.xref.contains_key(k) {
                nums.push(*k);
            }
        }
        nums.sort_unstable();
        nums
    }
}
