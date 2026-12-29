// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// PDF/A (ISO 19005-1 to -4): the level a file claims (XMP), a check of the main requirements
// (after editing, or for files that were made PDF/A by the export), the sRGB output intent
// profile and the XMP metadata packet.
//
// The check covers what most often breaks PDF/A files: header version, encryption, XMP
// identification, output intent, embedded fonts (and ToUnicode for levels a and u),
// transparency in PDF/A-1, LZW and JPEG 2000 in PDF/A-1, forbidden actions (JavaScript,
// Launch, sound, movie), annotations without appearance or print flag, NeedAppearances, XFA,
// optional content in PDF/A-1, embedded files, and the structure tree and language for level a.
// The problems are returned as "code|detail" for the page (pdf-view.js translates the codes).

use std::collections::HashSet;

use super::document::Document;
use super::object::Obj;

/// The PDF/A level that the XMP metadata of a document claims ("1B", "2A", "4", …), or "".
pub fn claimed_level(doc: &Document) -> String {
    let metadata = doc.get(&doc.catalog(), "Metadata");
    if !metadata.is_stream() {
        return String::new();
    }
    let xmp = String::from_utf8_lossy(&doc.stream_data(&metadata)).into_owned();
    let value = |name: &str| -> Option<String> {
        // Element form <pdfaid:part>2</pdfaid:part> or attribute form pdfaid:part="2".
        if let Some(i) = xmp.find(&format!("<pdfaid:{name}>")) {
            let rest = &xmp[i + name.len() + 9..];
            return rest.find('<').map(|e| rest[..e].trim().to_string());
        }
        if let Some(i) = xmp.find(&format!("pdfaid:{name}=")) {
            let rest = &xmp[i + name.len() + 8..];
            let q = rest.chars().next()?;
            let rest = &rest[1..];
            return rest.find(q).map(|e| rest[..e].trim().to_string());
        }
        None
    };
    match value("part") {
        Some(part) if !part.is_empty() => format!("{}{}", part, value("conformance").unwrap_or_default().to_uppercase()),
        _ => String::new(),
    }
}

/// An sRGB ICC profile, version 2 (PDF/A-1 does not allow later versions).
pub fn srgb_icc_profile() -> Vec<u8> {
    fn be32(o: &mut Vec<u8>, v: u32) {
        o.extend_from_slice(&v.to_be_bytes());
    }
    fn s15(o: &mut Vec<u8>, v: f64) {
        be32(o, (v * 65536.0).round() as i32 as u32);
    }
    fn xyz(x: f64, y: f64, z: f64) -> Vec<u8> {
        let mut t = b"XYZ ".to_vec();
        be32(&mut t, 0);
        s15(&mut t, x);
        s15(&mut t, y);
        s15(&mut t, z);
        t
    }
    let mut desc = b"desc".to_vec();
    be32(&mut desc, 0);
    let name = b"sRGB IEC61966-2.1";
    be32(&mut desc, name.len() as u32 + 1);
    desc.extend_from_slice(name);
    desc.push(0);
    be32(&mut desc, 0); // Unicode language
    be32(&mut desc, 0); // Unicode count
    desc.extend_from_slice(&[0, 0, 0]); // ScriptCode code and count
    desc.extend_from_slice(&[0; 67]);
    let mut copyright = b"text".to_vec();
    be32(&mut copyright, 0);
    copyright.extend_from_slice(b"No copyright, use freely\0");
    let mut curve = b"curv".to_vec();
    be32(&mut curve, 0);
    const POINTS: usize = 1024;
    be32(&mut curve, POINTS as u32);
    for i in 0..POINTS {
        let v = i as f64 / (POINTS - 1) as f64;
        let linear = if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) };
        curve.extend_from_slice(&((linear * 65535.0).round() as u16).to_be_bytes());
    }
    let tags: Vec<(&[u8; 4], Vec<u8>)> = vec![
        (b"desc", desc),
        (b"cprt", copyright),
        (b"wtpt", xyz(0.9642, 1.0, 0.8249)),
        (b"rXYZ", xyz(0.4361, 0.2225, 0.0139)),
        (b"gXYZ", xyz(0.3851, 0.7169, 0.0971)),
        (b"bXYZ", xyz(0.1431, 0.0606, 0.7141)),
        (b"rTRC", curve.clone()),
        (b"gTRC", curve.clone()),
        (b"bTRC", curve),
    ];
    let mut table = Vec::new();
    be32(&mut table, tags.len() as u32);
    let mut data = Vec::new();
    let data_start = 128 + 4 + tags.len() as u32 * 12;
    let mut curve_offset = 0;
    for (sig, d) in &tags {
        let trc = sig.ends_with(b"TRC");
        let offset = if trc && curve_offset != 0 {
            curve_offset
        } else {
            let o = data_start + data.len() as u32;
            data.extend_from_slice(d);
            while data.len() % 4 != 0 {
                data.push(0);
            }
            if trc {
                curve_offset = o;
            }
            o
        };
        table.extend_from_slice(*sig);
        be32(&mut table, offset);
        be32(&mut table, d.len() as u32);
    }
    let mut header = Vec::new();
    be32(&mut header, (128 + table.len() + data.len()) as u32);
    be32(&mut header, 0); // CMM
    be32(&mut header, 0x0210_0000); // version 2.1
    header.extend_from_slice(b"mntrRGB XYZ ");
    for v in [2026u16, 1, 1, 0, 0, 0] {
        header.extend_from_slice(&v.to_be_bytes());
    }
    header.extend_from_slice(b"acsp");
    for _ in 0..7 {
        be32(&mut header, 0); // platform, flags, manufacturer, model, attributes (2), intent
    }
    s15(&mut header, 0.9642);
    s15(&mut header, 1.0);
    s15(&mut header, 0.8249);
    be32(&mut header, 0); // creator
    header.resize(128, 0);
    header.extend(table);
    header.extend(data);
    header
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

pub struct XmpInfo<'a> {
    pub title: &'a str,
    pub author: &'a str,
    pub subject: &'a str,
    pub keywords: &'a str,
    pub creator: &'a str,
    pub producer: &'a str,
    /// ISO 8601 date and time.
    pub date: &'a str,
    pub lang: &'a str,
    /// "1A", "2B", "4", "4F", … or "" for none.
    pub level: &'a str,
}

/// The XMP metadata packet (ISO 16684-1) with the PDF/A identification.
pub fn xmp(info: &XmpInfo) -> Vec<u8> {
    let lang = if info.lang.is_empty() { "x-default".to_string() } else { xml_escape(info.lang) };
    let mut out = String::from(
        "<?xpacket begin=\"\u{FEFF}\" id=\"W5M0MpCehiHzreSzNTczkc9d\"?>\n<x:xmpmeta xmlns:x=\"adobe:ns:meta/\">\n<rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\">\n<rdf:Description rdf:about=\"\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:pdf=\"http://ns.adobe.com/pdf/1.3/\" xmlns:xmp=\"http://ns.adobe.com/xap/1.0/\" xmlns:pdfaid=\"http://www.aiim.org/pdfa/ns/id/\">\n<dc:format>application/pdf</dc:format>\n",
    );
    if !info.title.is_empty() {
        out.push_str(&format!("<dc:title><rdf:Alt><rdf:li xml:lang=\"x-default\">{}</rdf:li></rdf:Alt></dc:title>\n", xml_escape(info.title)));
    }
    if !info.author.is_empty() {
        out.push_str(&format!("<dc:creator><rdf:Seq><rdf:li>{}</rdf:li></rdf:Seq></dc:creator>\n", xml_escape(info.author)));
    }
    if !info.subject.is_empty() {
        out.push_str(&format!("<dc:description><rdf:Alt><rdf:li xml:lang=\"x-default\">{}</rdf:li></rdf:Alt></dc:description>\n", xml_escape(info.subject)));
    }
    if !info.lang.is_empty() {
        out.push_str(&format!("<dc:language><rdf:Bag><rdf:li>{lang}</rdf:li></rdf:Bag></dc:language>\n"));
    }
    if !info.keywords.is_empty() {
        out.push_str(&format!("<pdf:Keywords>{}</pdf:Keywords>\n", xml_escape(info.keywords)));
    }
    out.push_str(&format!("<pdf:Producer>{}</pdf:Producer>\n", xml_escape(info.producer)));
    out.push_str(&format!("<xmp:CreatorTool>{}</xmp:CreatorTool>\n", xml_escape(info.creator)));
    out.push_str(&format!("<xmp:CreateDate>{0}</xmp:CreateDate>\n<xmp:ModifyDate>{0}</xmp:ModifyDate>\n<xmp:MetadataDate>{0}</xmp:MetadataDate>\n", info.date));
    if !info.level.is_empty() {
        let part = &info.level[..1];
        out.push_str(&format!("<pdfaid:part>{part}</pdfaid:part>\n"));
        if part == "4" {
            out.push_str("<pdfaid:rev>2020</pdfaid:rev>\n");
        }
        if info.level.len() > 1 {
            out.push_str(&format!("<pdfaid:conformance>{}</pdfaid:conformance>\n", &info.level[1..]));
        }
    }
    out.push_str("</rdf:Description>\n</rdf:RDF>\n</x:xmpmeta>\n");
    // Room for changes by other programs, as the XMP specification suggests.
    out.push_str(&" ".repeat(2000));
    out.push_str("\n<?xpacket end=\"w\"?>");
    out.into_bytes()
}

// ---------------------------------------------------------------------------------------------
// Check

struct Checker<'a> {
    doc: &'a Document,
    part: u8,
    conformance: char,
    problems: Vec<String>,
    seen: HashSet<i32>,
    reported: HashSet<String>,
}

impl Checker<'_> {
    fn report(&mut self, code: &str, detail: &str) {
        let entry = format!("{code}|{detail}");
        if self.reported.insert(entry.clone()) {
            self.problems.push(entry);
        }
    }

    /// Visits an object once (by its number) and its dictionaries, arrays and streams.
    fn walk(&mut self, o: &Obj, depth: usize) {
        if depth > 64 {
            return;
        }
        if let Some(r) = o.as_ref() {
            if !self.seen.insert(r.num) || self.seen.len() > 200_000 {
                return;
            }
            let resolved = self.doc.object(r.num);
            self.walk(&resolved, depth + 1);
            return;
        }
        match o {
            Obj::Array(a) => {
                for item in a.iter() {
                    self.walk(item, depth + 1);
                }
            }
            Obj::Dict(_) | Obj::Stream(_) => {
                self.check_dict(o);
                for v in o.dict_items().values() {
                    self.walk(v, depth + 1);
                }
            }
            _ => {}
        }
    }

    fn check_dict(&mut self, d: &Obj) {
        let doc = self.doc;
        let get = |k: &str| doc.get(d, k);
        // Filters.
        if d.is_stream() {
            let filter = get("Filter");
            let names: Vec<String> = if filter.is_array() { filter.array_items().iter().map(|f| doc.resolve(f).name_str().to_string()).collect() } else { vec![filter.name_str().to_string()] };
            for name in names {
                if name == "LZWDecode" {
                    self.report("lzw", "");
                }
                if name == "JPXDecode" && self.part == 1 {
                    self.report("jpx", "");
                }
            }
            if d.has("F") || d.has("FFilter") {
                self.report("external-stream", "");
            }
        }
        // Actions.
        let action = get("S");
        if action.is_name() && (get("Type").is_name_of("Action") || d.has("Next") || action.is_name_of("JavaScript")) {
            let s = action.name_str();
            if ["JavaScript", "Launch", "Sound", "Movie", "ResetForm", "ImportData", "Hide", "SetOCGState", "Rendition", "Trans", "GoTo3DView"].contains(&s) {
                self.report("action", s);
            }
        }
        if d.has("JS") && get("S").is_name_of("JavaScript") {
            self.report("action", "JavaScript");
        }
        // Transparency in PDF/A-1.
        if self.part == 1 {
            let smask = get("SMask");
            if (smask.is_stream() || smask.is_dict()) && !smask.is_name_of("None") {
                self.report("transparency", "SMask");
            }
            for key in ["CA", "ca"] {
                if get(key).is_number() && get(key).as_f64(1.0) < 1.0 {
                    self.report("transparency", key);
                }
            }
            let bm = get("BM");
            let bm_name = if bm.is_array() { doc.resolve(bm.at(0)) } else { bm };
            if bm_name.is_name() && !bm_name.is_name_of("Normal") && !bm_name.is_name_of("Compatible") {
                self.report("transparency", "BM");
            }
            let group = get("Group");
            if group.is_dict() && doc.get(&group, "S").is_name_of("Transparency") {
                self.report("transparency", "Group");
            }
        }
        // Fonts.
        if get("Type").is_name_of("Font") {
            self.check_font(d);
        }
        // Annotations.
        if get("Type").is_name_of("Annot") || (d.has("Subtype") && d.has("Rect") && (d.has("P") || d.has("AP") || d.has("F"))) {
            self.check_annotation(d);
        }
    }

    fn check_font(&mut self, font: &Obj) {
        let doc = self.doc;
        let subtype = doc.get(font, "Subtype");
        let name = doc.get(font, "BaseFont").name_str().to_string();
        if subtype.is_name_of("Type3") {
            return;
        }
        let target = if subtype.is_name_of("Type0") { doc.resolve(doc.get(font, "DescendantFonts").at(0)) } else { font.clone() };
        let descriptor = doc.get(&target, "FontDescriptor");
        let embedded = ["FontFile", "FontFile2", "FontFile3"].iter().any(|k| doc.get(&descriptor, k).is_stream());
        if !embedded {
            self.report("font-not-embedded", &name);
        }
        if (self.conformance == 'A' || self.conformance == 'U') && !doc.get(font, "ToUnicode").is_stream() {
            // Fonts with standard encodings can be mapped without ToUnicode.
            let encoding = doc.get(font, "Encoding");
            let standard = ["WinAnsiEncoding", "MacRomanEncoding", "StandardEncoding"].iter().any(|e| encoding.is_name_of(e) || doc.get(&encoding, "BaseEncoding").is_name_of(e));
            let symbolic = doc.get(&descriptor, "Flags").as_int(0) & 4 != 0;
            if !standard || symbolic && !subtype.is_name_of("TrueType") {
                self.report("no-unicode", &name);
            }
        }
    }

    fn check_annotation(&mut self, annot: &Obj) {
        let doc = self.doc;
        let subtype = doc.get(annot, "Subtype");
        let s = subtype.name_str().to_string();
        if ["Sound", "Movie", "FileAttachment", "3D", "RichMedia", "Screen"].contains(&s.as_str()) && !(s == "FileAttachment" && self.part >= 3) {
            self.report("annotation-type", &s);
            return;
        }
        if s == "Popup" {
            return;
        }
        let flags = doc.get(annot, "F").as_int(0);
        if flags & 4 == 0 || flags & (1 | 2 | 32) != 0 {
            self.report("annotation-flags", &s);
        }
        if s != "Link" && !doc.get(annot, "AP").is_dict() && (self.part > 1 || s == "Widget") {
            let rect = doc.get(annot, "Rect");
            let empty = rect.len() >= 4 && (doc.resolve(rect.at(0)).as_f64(0.0) == doc.resolve(rect.at(2)).as_f64(0.0) || doc.resolve(rect.at(1)).as_f64(0.0) == doc.resolve(rect.at(3)).as_f64(0.0));
            if !empty {
                self.report("annotation-appearance", &s);
            }
        }
    }
}

/// Checks a document against a PDF/A level ("1B", "2U", "4F", …); None: the claimed level.
pub fn check(doc: &Document, level: Option<&str>) -> Vec<String> {
    let claimed = claimed_level(doc);
    let level = level.map(str::to_uppercase).unwrap_or_else(|| claimed.clone());
    if level.is_empty() {
        return vec!["not-pdfa|".into()];
    }
    let part = level.as_bytes()[0].wrapping_sub(b'0');
    let conformance = level.chars().nth(1).unwrap_or(' ');
    let mut c = Checker { doc, part, conformance, problems: Vec::new(), seen: HashSet::new(), reported: HashSet::new() };
    if claimed.is_empty() {
        c.report("no-identification", "");
    } else if claimed != level {
        c.report("other-level", &claimed);
    }
    // Header version.
    let version = doc.version();
    let ok = match part {
        1 => version.as_str() <= "1.4",
        2 | 3 => version.as_str() <= "1.7",
        4 => version.starts_with('2'),
        _ => true,
    };
    if !ok {
        c.report("version", &version);
    }
    if doc.is_encrypted() {
        c.report("encrypted", "");
    }
    if doc.trailer().get("ID").is_null() {
        c.report("no-id", "");
    }
    let catalog = doc.catalog();
    // Output intent.
    let intents = doc.get(&catalog, "OutputIntents");
    let has_intent = (0..intents.len()).any(|i| {
        let intent = doc.resolve(intents.at(i));
        doc.get(&intent, "DestOutputProfile").is_stream() || doc.get(&intent, "DestOutputProfileRef").is_dict()
    });
    if !has_intent {
        c.report("no-output-intent", "");
    }
    // Forms.
    let form = doc.get(&catalog, "AcroForm");
    if form.is_dict() {
        if doc.get(&form, "NeedAppearances").as_bool(false) {
            c.report("need-appearances", "");
        }
        if form.has("XFA") {
            c.report("xfa", "");
        }
    }
    if part == 1 && catalog.has("OCProperties") {
        c.report("optional-content", "");
    }
    if catalog.has("AA") {
        c.report("action", "AA");
    }
    let names = doc.get(&catalog, "Names");
    if doc.get(&names, "JavaScript").is_dict() {
        c.report("action", "JavaScript");
    }
    if doc.get(&names, "EmbeddedFiles").is_dict() && part < 3 {
        c.report("embedded-files", "");
    }
    // Level a: structure.
    if conformance == 'A' {
        if !doc.get(&doc.get(&catalog, "MarkInfo"), "Marked").as_bool(false) {
            c.report("not-marked", "");
        }
        if !doc.get(&catalog, "StructTreeRoot").is_dict() {
            c.report("no-structure", "");
        }
        if doc.get(&catalog, "Lang").to_text().is_empty() {
            c.report("no-language", "");
        }
    }
    // All objects of the pages.
    let root = doc.trailer().get("Root").clone();
    c.walk(&root, 0);
    c.problems
}
