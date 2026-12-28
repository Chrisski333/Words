// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Joins PDF files with one page each into one file and scales every page (WKWebView on macOS
// and iOS makes pages in CSS pixels; a CSS pixel is 0.75 PDF points).

use lopdf::{dictionary, Document, Object, ObjectId, Stream};

fn scale_box(obj: &Object, scale: f32) -> Option<Object> {
    let arr = obj.as_array().ok()?;
    let values: Vec<Object> = arr
        .iter()
        .map(|v| Object::Real((v.as_float().unwrap_or(0.0) * scale).into()))
        .collect();
    Some(Object::Array(values))
}

pub fn merge(parts: &[Vec<u8>], scale: f32, fallback_box: [f32; 4]) -> Result<Vec<u8>, String> {
    let mut out = Document::with_version("1.7");
    let pages_id = out.new_object_id();
    let mut kids: Vec<Object> = Vec::new();
    for part in parts {
        let mut doc = Document::load_mem(part).map_err(|e| e.to_string())?;
        doc.renumber_objects_with(out.max_id + 1);
        out.max_id = doc.max_id;
        let page_ids: Vec<ObjectId> = doc.get_pages().values().copied().collect();
        // inherited attributes of the page tree of the part
        let inherited_box = page_ids.first().and_then(|id| {
            let page = doc.get_dictionary(*id).ok()?;
            let parent = page.get(b"Parent").ok()?.as_reference().ok()?;
            doc.get_dictionary(parent).ok()?.get(b"MediaBox").ok().cloned()
        });
        let inherited_res = page_ids.first().and_then(|id| {
            let page = doc.get_dictionary(*id).ok()?;
            let parent = page.get(b"Parent").ok()?.as_reference().ok()?;
            doc.get_dictionary(parent).ok()?.get(b"Resources").ok().cloned()
        });
        for (id, obj) in std::mem::take(&mut doc.objects) {
            // the catalog and the page tree of the part are not needed
            if let Object::Dictionary(d) = &obj {
                if matches!(d.get(b"Type").and_then(|t| t.as_name()), Ok(b"Catalog") | Ok(b"Pages")) {
                    continue;
                }
            }
            out.objects.insert(id, obj);
        }
        for id in page_ids {
            let prefix = out.add_object(Stream::new(dictionary! {}, format!("q {scale} 0 0 {scale} 0 0 cm\n").into_bytes()));
            let suffix = out.add_object(Stream::new(dictionary! {}, b"\nQ".to_vec()));
            let Ok(page) = out.get_dictionary_mut(id) else { continue };
            let mut contents = vec![Object::Reference(prefix)];
            match page.get(b"Contents") {
                Ok(Object::Array(a)) => contents.extend(a.iter().cloned()),
                Ok(other) => contents.push(other.clone()),
                Err(_) => {}
            }
            contents.push(Object::Reference(suffix));
            page.set("Contents", Object::Array(contents));
            let media = page
                .get(b"MediaBox")
                .ok()
                .cloned()
                .or_else(|| inherited_box.clone())
                .unwrap_or_else(|| Object::Array(fallback_box.iter().map(|v| Object::Real((*v).into())).collect()));
            if let Some(b) = scale_box(&media, scale) {
                page.set("MediaBox", b);
            }
            for key in [&b"CropBox"[..], b"TrimBox", b"BleedBox", b"ArtBox"] {
                if let Some(b) = page.get(key).ok().and_then(|o| scale_box(o, scale)) {
                    page.set(key, b);
                }
            }
            if page.get(b"Resources").is_err() {
                if let Some(r) = &inherited_res {
                    page.set("Resources", r.clone());
                }
            }
            page.set("Parent", Object::Reference(pages_id));
            kids.push(Object::Reference(id));
        }
    }
    if kids.is_empty() {
        return Err("No pages".into());
    }
    let count = kids.len() as i64;
    out.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => kids, "Count" => count }),
    );
    let catalog = out.add_object(dictionary! { "Type" => "Catalog", "Pages" => Object::Reference(pages_id) });
    out.trailer.set("Root", Object::Reference(catalog));
    out.trailer.remove(b"Info");
    out.compress();
    let mut bytes = Vec::new();
    out.save_to(&mut bytes).map_err(|e| e.to_string())?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn one_page(text: &str) -> Vec<u8> {
        let mut doc = Document::with_version("1.4");
        let pages_id = doc.new_object_id();
        let content = doc.add_object(Stream::new(dictionary! {}, format!("BT ({text}) Tj ET").into_bytes()));
        let page = doc.add_object(dictionary! {
            "Type" => "Page", "Parent" => pages_id, "Contents" => content,
        });
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1,
                "MediaBox" => vec![0.into(), 0.into(), 800.into(), 1000.into()],
            }),
        );
        let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", catalog);
        let mut out = Vec::new();
        doc.save_to(&mut out).unwrap();
        out
    }

    #[test]
    fn joins_and_scales() {
        let merged = merge(&[one_page("a"), one_page("b"), one_page("c")], 0.75, [0.0; 4]).unwrap();
        let doc = Document::load_mem(&merged).unwrap();
        let pages = doc.get_pages();
        assert_eq!(pages.len(), 3);
        for id in pages.values() {
            let page = doc.get_dictionary(*id).unwrap();
            let mb: Vec<f32> = page.get(b"MediaBox").unwrap().as_array().unwrap().iter().map(|v| v.as_float().unwrap()).collect();
            assert_eq!(mb, vec![0.0, 0.0, 600.0, 750.0]);
            let text = String::from_utf8(doc.get_page_content(*id)).unwrap();
            assert!(text.starts_with("q 0.75 0 0 0.75 0 0 cm"), "{text}");
            assert!(text.trim_end().ends_with('Q'));
        }
    }
}
