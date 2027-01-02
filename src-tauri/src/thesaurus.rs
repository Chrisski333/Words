// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Thesaurus: synonyms from the MyThes files of LibreOffice (th_<lang>.dat, also compressed as
// .dat.gz). They are found in the same folders as the spelling dictionaries. A file is read when a
// word of its language is looked up for the first time; an index (word -> entries) is built then.
//
// The format: the first line names the encoding; then each entry is "word|count", followed by
// count lines "(part of speech)|synonym|synonym|...".
//
// A word that is not in the thesaurus is looked up by its base forms ("schnellere" -> "schnell"),
// found with the affix rules of the Hunspell dictionary of the same language (stem.rs).

use std::collections::{BTreeMap, HashMap};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

use serde::Serialize;

use crate::stem::Affixes;

const MAX_WORD_LEN: usize = 100;
const MAX_FILE: u64 = 200 * 1024 * 1024;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Meaning {
    pub pos: String,         // the part of speech ("Nom", "noun"), may be empty
    pub terms: Vec<String>,  // synonyms (and related terms)
    // the base form the meaning belongs to, when a word has several ("casas": casa, casar)
    #[serde(skip_serializing_if = "String::is_empty")]
    pub base: String,
}

#[derive(Serialize, Debug, Default)]
pub struct Lookup {
    pub lang: String,             // the thesaurus that was used ("" when there is none)
    pub word: String,             // the word that was found (its case in the thesaurus)
    pub from: String,             // the inflected word, when its base form was found ("" otherwise)
    pub bases: Vec<String>,       // the base forms found (when from is set)
    pub meanings: Vec<Meaning>,
    pub nearby: Vec<String>,      // words of the thesaurus near the word (when it was not found)
}

struct Data {
    text: String,
    index: HashMap<String, Vec<usize>>, // lower case word -> offsets of its entries
    sorted: Vec<String>,                // all words, lower case, sorted (for "nearby")
}

struct Source {
    path: PathBuf,
    loaded: OnceLock<Option<Arc<Data>>>,
}

struct AffixSource {
    aff: PathBuf,
    dic: PathBuf,
    loaded: OnceLock<Option<Arc<Affixes>>>,
}

pub struct Thesaurus {
    sources: BTreeMap<String, Source>,
    affixes: BTreeMap<String, AffixSource>, // "de-DE" -> the Hunspell dictionary
}

// The key of a language in a map: exact ("de-DE"), else the same language ("de-AT" -> "de-DE").
fn key_for<'a, V>(map: &'a BTreeMap<String, V>, lang: &str) -> Option<&'a String> {
    let lang = lang.replace('_', "-");
    let primary = lang.split('-').next().unwrap_or("").to_ascii_lowercase();
    map.keys()
        .find(|k| k.eq_ignore_ascii_case(&lang))
        .or_else(|| map.keys().find(|k| k.split('-').next() == Some(primary.as_str())))
}

// "th_de_DE_v2" -> "de-DE", "thes_fr" -> "fr", "th_pt_BR" -> "pt-BR"
fn code_of(file_name: &str) -> Option<String> {
    let stem = file_name.strip_suffix(".gz").unwrap_or(file_name).strip_suffix(".dat")?;
    let rest = stem.strip_prefix("th_").or_else(|| stem.strip_prefix("thes_"))?;
    let mut parts = rest.split(['_', '-']);
    let lang = parts.next()?.to_ascii_lowercase();
    if !(2..=3).contains(&lang.len()) || !lang.chars().all(|c| c.is_ascii_alphabetic()) {
        return None;
    }
    match parts.next() {
        Some(region) if region.len() == 2 && region.chars().all(|c| c.is_ascii_alphabetic()) => {
            Some(format!("{lang}-{}", region.to_ascii_uppercase()))
        }
        _ => Some(lang),
    }
}

fn read_file(path: &Path) -> Option<Vec<u8>> {
    let file = std::fs::File::open(path).ok()?;
    let mut bytes = Vec::new();
    if path.extension().and_then(|e| e.to_str()) == Some("gz") {
        flate2::read::GzDecoder::new(file).take(MAX_FILE).read_to_end(&mut bytes).ok()?;
    } else {
        file.take(MAX_FILE).read_to_end(&mut bytes).ok()?;
    }
    Some(bytes)
}

fn parse(bytes: &[u8]) -> Data {
    let first_line = bytes.split(|&b| b == b'\n').next().unwrap_or_default();
    let label = String::from_utf8_lossy(first_line).trim().to_string();
    let label = match label.to_ascii_uppercase().as_str() {
        "ISO8859-1" | "ISO-8859-1" => "iso-8859-1".to_string(),
        "ISO8859-15" | "ISO-8859-15" => "iso-8859-15".to_string(),
        "KOI8-R" => "koi8-r".to_string(),
        _ => label,
    };
    let encoding = encoding_rs::Encoding::for_label(label.as_bytes()).unwrap_or(encoding_rs::UTF_8);
    let (text, _, _) = encoding.decode(bytes);
    let text = text.into_owned();
    let mut index: HashMap<String, Vec<usize>> = HashMap::new();
    let mut offset = 0;
    let mut lines = text.split_inclusive('\n');
    // the encoding
    if let Some(l) = lines.next() {
        offset += l.len();
    }
    let mut skip = 0usize;
    for line in lines {
        let start = offset;
        offset += line.len();
        if skip > 0 {
            skip -= 1;
            continue;
        }
        let line = line.trim_end_matches(['\n', '\r']);
        let Some((word, count)) = line.rsplit_once('|') else { continue };
        let Ok(count) = count.trim().parse::<usize>() else { continue };
        skip = count;
        let word = word.trim();
        if word.is_empty() {
            continue;
        }
        index.entry(word.to_lowercase()).or_default().push(start);
    }
    let mut sorted: Vec<String> = index.keys().cloned().collect();
    sorted.sort();
    Data { text, index, sorted }
}

// The meanings of the entry that starts at an offset.
fn entry_at(text: &str, start: usize) -> (String, Vec<Meaning>) {
    let mut lines = text[start..].lines();
    let head = lines.next().unwrap_or_default();
    let (word, count) = head.rsplit_once('|').unwrap_or((head, "0"));
    let word = word.trim().to_string();
    let count = count.trim().parse::<usize>().unwrap_or(0).min(500);
    let mut meanings = Vec::new();
    for line in lines.take(count) {
        let mut fields = line.split('|');
        let first = fields.next().unwrap_or_default().trim();
        // "(noun)", "-", "(-)", "(Sinônimo)anexar": the part of speech is in parentheses
        let (pos, label) = match first.strip_prefix('(').and_then(|r| r.split_once(')')) {
            Some((p, rest)) => (p.trim(), rest.trim()),
            None => ("", if first == "-" { "" } else { first }),
        };
        let pos = if pos == "-" { "" } else { pos };
        let mut terms: Vec<String> = Vec::new();
        for t in std::iter::once(label).chain(fields) {
            let t = t.trim();
            // the word itself, also with a note ("schnell (Hauptform)")
            if t.is_empty() || without_notes(t).eq_ignore_ascii_case(&word) || terms.iter().any(|x| x == t) {
                continue;
            }
            terms.push(t.to_string());
        }
        if !terms.is_empty() {
            meanings.push(Meaning { pos: pos.to_string(), terms, base: String::new() });
        }
    }
    (word, meanings)
}

// A term without its notes in parentheses ("Fest (ugs.)" -> "Fest").
fn without_notes(term: &str) -> String {
    let mut out = String::new();
    let mut depth = 0usize;
    for c in term.chars() {
        match c {
            '(' => depth += 1,
            ')' if depth > 0 => depth -= 1,
            _ if depth == 0 => out.push(c),
            _ => {}
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

impl Data {
    fn lookup(&self, word: &str) -> Option<(String, Vec<Meaning>)> {
        let starts = self.index.get(&word.to_lowercase())?;
        // the entry with the same case first ("Ball" before "ball")
        let mut entries: Vec<(String, Vec<Meaning>)> = starts.iter().map(|&s| entry_at(&self.text, s)).collect();
        entries.sort_by_key(|(w, _)| w != word);
        // the word as it was asked for (the German thesaurus has its words in lower case: "kind")
        let found = word.to_string();
        let mut meanings: Vec<Meaning> = Vec::new();
        for (_, list) in entries {
            for m in list {
                if !meanings.contains(&m) {
                    meanings.push(m);
                }
            }
        }
        Some((found, meanings))
    }

    fn nearby(&self, word: &str, count: usize) -> Vec<String> {
        let key = word.to_lowercase();
        let at = self.sorted.partition_point(|w| w.as_str() < key.as_str());
        let from = at.saturating_sub(count / 2);
        self.sorted.iter().skip(from).take(count).cloned().collect()
    }
}

impl Thesaurus {
    pub fn new(folders: &[PathBuf]) -> Self {
        let mut sources = BTreeMap::new();
        let mut affixes = BTreeMap::new();
        for folder in folders {
            let Ok(entries) = std::fs::read_dir(folder) else { continue };
            let mut files: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
            files.sort();
            for path in files {
                let Some(name) = path.file_name().and_then(|n| n.to_str()) else { continue };
                // the Hunspell dictionaries (as in spell.rs), for the base forms
                if path.extension().and_then(|e| e.to_str()) == Some("dic") && path.with_extension("aff").is_file() {
                    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
                    if !stem.starts_with("hyph") && !stem.starts_with("th_") {
                        if let Some(code) = crate::spell::code_of(stem) {
                            affixes.entry(code).or_insert(AffixSource { aff: path.with_extension("aff"), dic: path.clone(), loaded: OnceLock::new() });
                        }
                    }
                    continue;
                }
                let Some(code) = code_of(name) else { continue };
                // the first folder wins (the program's own thesauri before the system's)
                sources.entry(code).or_insert(Source { path, loaded: OnceLock::new() });
            }
        }
        Thesaurus { sources, affixes }
    }

    pub fn languages(&self) -> Vec<String> {
        self.sources.keys().cloned().collect()
    }

    // The thesaurus of a language: exact ("de-DE"), else the same language ("de-AT" -> "de-DE").
    fn data(&self, lang: &str) -> Option<(String, Arc<Data>)> {
        let key = key_for(&self.sources, lang)?;
        let source = &self.sources[key];
        let data = source.loaded.get_or_init(|| read_file(&source.path).map(|b| Arc::new(parse(&b)))).clone()?;
        Some((key.clone(), data))
    }

    pub fn lookup(&self, lang: &str, word: &str) -> Lookup {
        let word = word.trim().replace('’', "'");
        if word.is_empty() || word.chars().count() > MAX_WORD_LEN {
            return Lookup::default();
        }
        let Some((code, data)) = self.data(lang) else { return Lookup::default() };
        if let Some((found, meanings)) = data.lookup(&word) {
            return Lookup { lang: code, word: found, meanings, ..Default::default() };
        }
        // the base forms of the word that are in the thesaurus, each with its meanings
        let found: Vec<(String, Vec<Meaning>)> = self.base_forms(&code, &word).iter().filter_map(|b| data.lookup(b)).collect();
        if !found.is_empty() {
            let several = found.len() > 1;
            let bases: Vec<String> = found.iter().map(|(w, _)| w.clone()).collect();
            let mut meanings = Vec::new();
            for (base, list) in found {
                for mut m in list {
                    if several {
                        m.base = base.clone();
                    }
                    meanings.push(m);
                }
            }
            return Lookup { lang: code, word: bases[0].clone(), from: word, bases, meanings, nearby: Vec::new() };
        }
        let nearby = data.nearby(&word, 12);
        Lookup { lang: code, word, nearby, ..Default::default() }
    }

    // The base forms of a word in a language; also of its lower case and capitalized form (a
    // word at the start of a sentence, a German noun).
    pub fn base_forms(&self, lang: &str, word: &str) -> Vec<String> {
        // irregular forms first (the affix rules cannot derive "ging" from "gehen")
        let mut out: Vec<String> = crate::irregular::base_forms(lang, word);
        let Some(key) = key_for(&self.affixes, lang) else { return out };
        let source = &self.affixes[key];
        let Some(affixes) = source.loaded.get_or_init(|| Affixes::load(&source.aff, &source.dic).map(Arc::new)).clone() else {
            return out;
        };
        let lower = word.to_lowercase();
        let mut capital = lower.clone();
        if let Some(first) = lower.chars().next() {
            capital = first.to_uppercase().collect::<String>() + &lower[first.len_utf8()..];
        }
        for variant in [word.to_string(), lower, capital] {
            for base in affixes.stems(&variant) {
                if !out.contains(&base) {
                    out.push(base);
                }
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "UTF-8\n|2\n-|(Jahreszahl)|anno\n-|x\nBall|2\n(Substantiv)|Kugel|Ball (Hauptform)|Ball\n-|Tanzveranstaltung|Fest\nball|1\n(noun)|sphere|globe\nhaus|1\n   (-) |Gebäude|Heim\nanexar|1\n(Sinônimo)juntar|juntar|unir|anexar\n";

    #[test]
    fn names() {
        assert_eq!(code_of("th_de_DE_v2.dat").as_deref(), Some("de-DE"));
        assert_eq!(code_of("thes_fr.dat").as_deref(), Some("fr"));
        assert_eq!(code_of("th_pt_BR.dat.gz").as_deref(), Some("pt-BR"));
        assert_eq!(code_of("th_de_DE_v2.idx"), None);
        assert_eq!(code_of("de_DE.dic"), None);
    }

    #[test]
    fn parse_and_lookup() {
        let data = parse(SAMPLE.as_bytes());
        let (word, meanings) = data.lookup("Ball").unwrap();
        assert_eq!(word, "Ball");
        assert_eq!(meanings[0], Meaning { pos: "Substantiv".into(), terms: vec!["Kugel".into()], base: String::new() });
        assert_eq!(meanings[1].terms, vec!["Tanzveranstaltung".to_string(), "Fest".to_string()]);
        // both entries (Ball, ball), the one with the same case first
        assert_eq!(meanings.len(), 3);
        let (word, meanings) = data.lookup("ball").unwrap();
        assert_eq!(word, "ball");
        assert_eq!(meanings[0].pos, "noun");
        let (_, meanings) = data.lookup("Haus").unwrap();
        assert_eq!(meanings[0], Meaning { pos: "".into(), terms: vec!["Gebäude".into(), "Heim".into()], base: String::new() });
        let (_, meanings) = data.lookup("anexar").unwrap();
        assert_eq!(meanings[0], Meaning { pos: "Sinônimo".into(), terms: vec!["juntar".into(), "unir".into()], base: String::new() });
        assert!(data.lookup("Baum").is_none());
        assert_eq!(data.nearby("bam", 2), vec!["ball".to_string(), "haus".to_string()]);
    }

    #[test]
    fn latin1_and_gzip() {
        let mut bytes = b"ISO8859-1\nal\xe1|1\n-|Dios|Jehov\xe1\n".to_vec();
        let data = parse(&bytes);
        assert_eq!(data.lookup("Alá").unwrap().1[0].terms, vec!["Dios".to_string(), "Jehová".to_string()]);
        let dir = std::env::temp_dir().join(format!("words-thes-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("th_es_ES.dat.gz");
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        std::io::Write::write_all(&mut gz, &bytes).unwrap();
        bytes = gz.finish().unwrap();
        std::fs::write(&path, &bytes).unwrap();
        let t = Thesaurus::new(std::slice::from_ref(&dir));
        assert_eq!(t.languages(), vec!["es-ES".to_string()]);
        let r = t.lookup("es-MX", "alá");
        assert_eq!(r.lang, "es-ES");
        assert_eq!(r.word, "alá");
        assert_eq!(r.meanings.len(), 1);
        let r = t.lookup("es", "zzz");
        assert!(r.meanings.is_empty());
        assert_eq!(r.nearby, vec!["alá".to_string()]);
        assert_eq!(t.lookup("de", "Haus").lang, "");
        let _ = std::fs::remove_dir_all(&dir);
    }

    // With the dictionaries and thesauri of `npm run dictionaries` (skipped without them).
    #[test]
    fn base_forms_with_the_real_dictionaries() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("dictionaries");
        if !dir.join("th_de_DE.dat.gz").is_file() || !dir.join("de_DE.dic").is_file() {
            eprintln!("skipped: no dictionaries");
            return;
        }
        let t = Thesaurus::new(std::slice::from_ref(&dir));
        for (lang, word, base) in [
            ("de-DE", "schnellere", "schnell"),
            ("de-DE", "Schnelleren", "schnell"),
            ("de-DE", "Kindern", "Kind"),
            ("en-US", "houses", "house"),
            ("en-US", "happier", "happy"),
            ("fr-FR", "maisons", "maison"),
            ("es-ES", "casas", "casa"),
            ("it-IT", "veloci", "veloce"),
            ("pt-PT", "rápidas", "rápido"),
            ("nl-NL", "woningen", "woning"),
        ] {
            if !dir.join(format!("{}.dic", lang.replace('-', "_"))).is_file() {
                continue;
            }
            let r = t.lookup(lang, word);
            assert_eq!(r.from, word, "{lang} {word}: {:?}", t.base_forms(lang, word));
            assert!(r.bases.iter().any(|b| b == base), "{lang} {word}: {:?}", r.bases);
            assert!(r.meanings.iter().any(|m| m.base.is_empty() || m.base == base));
        }
    }
}
