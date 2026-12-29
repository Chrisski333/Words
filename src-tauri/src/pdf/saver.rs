// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Writes a PDF file that was opened with Document and changed with the editor. By default the
// changes are appended to the original file as an incremental update (ISO 32000-1, 7.5.6): the
// original bytes stay unchanged, so signatures and everything the editor does not touch are
// kept. A full rewrite writes all objects anew (for repaired files, to drop older revisions or
// to change the version). Encrypted files stay encrypted with the same key; new and changed
// objects are encrypted as they are written.

use std::collections::BTreeMap;

use super::crypt::{md5, SecurityHandler};
use super::document::{Document, Status, XrefKind};
use super::filters::flate_encode;
use super::object::{serialize, Dict, Obj};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum SaveMode {
    Incremental,
    Rewrite,
}

/// Encrypts the strings of an object (and the data of a stream) for writing.
fn encrypt_object(security: &SecurityHandler, o: &Obj, num: i32, gen: i32, stream_data: bool, depth: usize) -> Obj {
    if depth > 64 {
        return o.clone();
    }
    match o {
        Obj::Str(b, hex) => Obj::Str(security.encrypt_string(b, num, gen).into(), *hex),
        Obj::Array(a) => Obj::array(a.iter().map(|i| encrypt_object(security, i, num, gen, false, depth + 1)).collect()),
        Obj::Dict(d) => Obj::dict(d.iter().map(|(k, v)| (k.clone(), encrypt_object(security, v, num, gen, false, depth + 1))).collect()),
        Obj::Stream(s) => {
            let dict: Dict = s.dict.iter().map(|(k, v)| (k.clone(), encrypt_object(security, v, num, gen, false, depth + 1))).collect();
            let metadata = s.dict.get(b"Type".as_slice()).is_some_and(|t| t.is_name_of("Metadata")) && !security.encrypt_metadata;
            let data = if stream_data && !metadata { security.encrypt_stream(&s.data, num, gen) } else { s.data.clone() };
            Obj::stream(dict, data)
        }
        _ => o.clone(),
    }
}

fn object_bytes(doc: &Document, num: i32, gen: i32, o: &Obj, encrypt_num: i32, out: &mut Vec<u8>) {
    let security = if encrypt_num == -2 { None } else { doc.security() };
    let value = match security {
        Some(s) if num != encrypt_num => encrypt_object(s, o, num, gen, true, 0),
        _ => o.clone(),
    };
    out.extend_from_slice(format!("{num} {gen} obj\n").as_bytes());
    out.extend_from_slice(&serialize(&value));
    out.extend_from_slice(b"\nendobj\n");
}

fn now_bytes() -> Vec<u8> {
    let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    t.to_string().into_bytes()
}

/// Recompresses a stream with Flate after decoding it (image codecs and filter chains that
/// cannot be decoded are kept as they are).
pub fn recompressed(doc: &Document, value: &Obj) -> Obj {
    if !value.is_stream() {
        return value.clone();
    }
    let decoded = doc.decode_stream(value);
    let filter = doc.get(value, "Filter");
    let keep = !decoded.ok
        || !decoded.image_filter.is_empty()
        || filter.is_name_of("JBIG2Decode")
        || filter.is_name_of("CCITTFaxDecode")
        || (filter.is_array() && filter.len() > 1);
    if keep {
        return value.clone();
    }
    let mut dict = value.dict_items().clone();
    dict.remove(b"Filter".as_slice());
    dict.remove(b"DecodeParms".as_slice());
    dict.remove(b"DL".as_slice());
    let mut bytes = decoded.data;
    if bytes.len() > 64 {
        bytes = flate_encode(&bytes);
        dict.insert(b"Filter".to_vec(), Obj::name("FlateDecode"));
    }
    Obj::stream(dict, bytes)
}

/// Produces the bytes of the saved file. version: the header version of a rewritten file
/// (None keeps the version of the document).
pub fn save(doc: &Document, mode: SaveMode, version: Option<&str>) -> Result<Vec<u8>, String> {
    save_with(doc, mode, version, false)
}

/// As save; decrypt: the file is written without encryption (a full rewrite).
pub fn save_with(doc: &Document, mut mode: SaveMode, version: Option<&str>, decrypt: bool) -> Result<Vec<u8>, String> {
    if doc.status != Status::Ok {
        return Err("no document".into());
    }
    if doc.was_repaired() || version.is_some() || decrypt {
        mode = SaveMode::Rewrite; // the old cross-reference data cannot be continued
    }
    let old_encrypt = doc.trailer().get("Encrypt").as_ref().map(|r| r.num).unwrap_or(-1);
    // -2: nothing is encrypted.
    let encrypt_num = if decrypt { -2 } else { old_encrypt };
    let mut written: BTreeMap<i32, (usize, i32)> = BTreeMap::new();
    let mut data: Vec<u8>;
    let mut size = doc.object_count().max(1);
    let changed = doc.changed_objects();

    if mode == SaveMode::Incremental {
        data = doc.data().to_vec();
        if !data.ends_with(b"\n") && !data.ends_with(b"\r") {
            data.push(b'\n');
        }
        for (&num, o) in changed.iter() {
            if num <= 0 {
                continue; // the trailer
            }
            let gen = doc.generation(num);
            written.insert(num, (data.len(), gen));
            object_bytes(doc, num, gen, o, encrypt_num, &mut data);
            size = size.max(num + 1);
        }
    } else {
        // Full rewrite: header, then every object (compressed objects as ordinary objects;
        // object streams and cross-reference streams are not written).
        let mut v = version.map(str::to_string).unwrap_or_else(|| doc.version());
        if v.len() != 3 {
            v = "1.7".into();
        }
        data = format!("%PDF-{v}\n%").into_bytes();
        data.extend_from_slice(&[0xE2, 0xE3, 0xCF, 0xD3, b'\n']);
        let mut numbers: Vec<i32> = doc.xref().iter().filter(|(_, e)| e.kind != XrefKind::Free).map(|(n, _)| *n).collect();
        numbers.extend(changed.keys().filter(|n| **n > 0));
        numbers.sort_unstable();
        numbers.dedup();
        // The size follows the objects that are written (object and xref streams are dropped).
        size = 1;
        for num in numbers {
            let o = doc.object(num);
            if o.is_stream() && (o.get("Type").is_name_of("ObjStm") || o.get("Type").is_name_of("XRef")) {
                continue;
            }
            if decrypt && num == old_encrypt {
                continue;
            }
            if o.is_null() && !changed.contains_key(&num) {
                continue; // could not be read
            }
            let value = recompressed(doc, &o);
            let gen = doc.generation(num);
            written.insert(num, (data.len(), gen));
            object_bytes(doc, num, gen, &value, encrypt_num, &mut data);
            size = size.max(num + 1);
        }
    }

    // Trailer entries.
    let mut trailer = Dict::new();
    let old = doc.trailer();
    for key in ["Root", "Info", "Encrypt", "ID"] {
        if decrypt && key == "Encrypt" {
            continue;
        }
        let v = old.get(key);
        if !v.is_null() {
            trailer.insert(key.as_bytes().to_vec(), v.clone());
        }
    }
    if !trailer.contains_key(b"ID".as_slice()) {
        let mut seed = data[..data.len().min(4096)].to_vec();
        seed.extend(now_bytes());
        let id = md5(&seed);
        trailer.insert(b"ID".to_vec(), Obj::array(vec![Obj::hex(&id), Obj::hex(&id)]));
    } else if mode == SaveMode::Incremental || (doc.security().is_some() && !decrypt) {
        // Keep the first identifier (the key of encrypted files depends on it); a new second one.
        let ids = doc.resolve(trailer.get(b"ID".as_slice()).unwrap());
        let first = doc.resolve(ids.at(0)).bytes().to_vec();
        let mut seed = first.clone();
        seed.extend(now_bytes());
        trailer.insert(b"ID".to_vec(), Obj::array(vec![Obj::hex(&first), Obj::hex(md5(&seed))]));
    }
    let xref_stream = mode == SaveMode::Incremental && doc.uses_xref_streams();
    if mode == SaveMode::Incremental {
        trailer.insert(b"Prev".to_vec(), Obj::int(doc.last_xref_offset()));
    }

    if xref_stream {
        let xref_num = size;
        size += 1;
        let offset = data.len();
        let mut all = written.clone();
        all.insert(xref_num, (offset, 0));
        let keys: Vec<i32> = all.keys().copied().collect();
        let mut index = Vec::new();
        let mut entries = Vec::new();
        let mut i = 0;
        while i < keys.len() {
            let mut j = i + 1;
            while j < keys.len() && keys[j] == keys[j - 1] + 1 {
                j += 1;
            }
            index.push(Obj::int(keys[i] as i64));
            index.push(Obj::int((j - i) as i64));
            for k in &keys[i..j] {
                let (off, gen) = all[k];
                entries.push(1);
                entries.extend_from_slice(&(off as u32).to_be_bytes());
                entries.extend_from_slice(&(gen as u16).to_be_bytes());
            }
            i = j;
        }
        let mut dict = trailer;
        dict.insert(b"Type".to_vec(), Obj::name("XRef"));
        dict.insert(b"Size".to_vec(), Obj::int(size as i64));
        dict.insert(b"W".to_vec(), Obj::array(vec![Obj::int(1), Obj::int(4), Obj::int(2)]));
        dict.insert(b"Index".to_vec(), Obj::array(index));
        // Cross-reference streams are never encrypted.
        data.extend_from_slice(format!("{xref_num} 0 obj\n").as_bytes());
        data.extend_from_slice(&serialize(&Obj::stream(dict, entries)));
        data.extend_from_slice(format!("\nendobj\nstartxref\n{offset}\n%%EOF\n").as_bytes());
    } else {
        let offset = data.len();
        let mut nums: Vec<i32> = written.keys().copied().collect();
        if mode == SaveMode::Rewrite {
            nums.insert(0, 0);
        }
        data.extend_from_slice(b"xref\n");
        let mut i = 0;
        while i < nums.len() {
            let mut j = i + 1;
            while j < nums.len() && nums[j] == nums[j - 1] + 1 {
                j += 1;
            }
            data.extend_from_slice(format!("{} {}\n", nums[i], j - i).as_bytes());
            for n in &nums[i..j] {
                if *n == 0 && mode == SaveMode::Rewrite {
                    data.extend_from_slice(b"0000000000 65535 f\r\n");
                } else {
                    let (off, gen) = written[n];
                    data.extend_from_slice(format!("{off:010} {gen:05} n\r\n").as_bytes());
                }
            }
            i = j;
        }
        trailer.insert(b"Size".to_vec(), Obj::int(size as i64));
        data.extend_from_slice(b"trailer\n");
        data.extend_from_slice(&serialize(&Obj::dict(trailer)));
        data.extend_from_slice(format!("\nstartxref\n{offset}\n%%EOF\n").as_bytes());
    }
    Ok(data)
}
