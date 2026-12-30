// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Spelling with Hunspell dictionaries (spellbook, in Rust, the same on every system). The
// dictionaries come from the folder "dictionaries" of the program, from the folder of the user
// (<data folder>/dictionaries) and, on Linux, from the system (/usr/share/hunspell, ...).
// A dictionary is loaded when a word of its language is checked for the first time. Words that
// the user adds go to a personal word list (<data folder>/words.dic, one word per line).

#![allow(clippy::needless_range_loop)]

use spellbook::Dictionary;
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

const MAX_WORDS: usize = 20_000; // per request
const MAX_WORD_LEN: usize = 100;

struct Source {
    aff: PathBuf,
    dic: PathBuf,
    loaded: OnceLock<Option<Arc<Dictionary>>>,
}

pub struct Spelling {
    sources: BTreeMap<String, Source>, // "de-DE" -> files
    personal: Mutex<HashSet<String>>,
    personal_file: Option<PathBuf>,
}

// "de_DE_frami" -> "de-DE", "en_US" -> "en-US", "fr" -> "fr"
pub(crate) fn code_of(stem: &str) -> Option<String> {
    let mut parts = stem.split(['_', '-']);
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

// Reads a dictionary file in the encoding that its .aff file names (SET ...).
pub(crate) fn read_text(path: &Path, encoding: Option<&'static encoding_rs::Encoding>) -> Option<String> {
    let bytes = std::fs::read(path).ok()?;
    let enc = encoding.unwrap_or(encoding_rs::UTF_8);
    let (text, _, _) = enc.decode(&bytes);
    Some(text.into_owned())
}

pub(crate) fn aff_encoding(path: &Path) -> Option<&'static encoding_rs::Encoding> {
    let bytes = std::fs::read(path).ok()?;
    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(8192)]);
    for line in head.lines() {
        if let Some(rest) = line.trim().strip_prefix("SET ") {
            let label = rest.trim();
            let label = match label.to_ascii_uppercase().as_str() {
                "MICROSOFT-CP1251" => "windows-1251",
                "ISCII-DEVANAGARI" => "utf-8",
                _ => label,
            };
            return encoding_rs::Encoding::for_label(label.as_bytes());
        }
    }
    None
}

fn load(source: &Source) -> Option<Arc<Dictionary>> {
    let encoding = aff_encoding(&source.aff);
    let aff = read_text(&source.aff, encoding)?;
    // spellbook expects UTF-8 text: the SET line no longer applies after the conversion
    let aff: String = aff
        .lines()
        .map(|l| if l.trim_start().starts_with("SET ") { "SET UTF-8" } else { l })
        .collect::<Vec<_>>()
        .join("\n");
    let dic = read_text(&source.dic, encoding)?;
    match Dictionary::new(&aff, &dic) {
        Ok(d) => Some(Arc::new(d)),
        Err(err) => {
            eprintln!("Cannot load the dictionary {}: {err}", source.dic.display());
            None
        }
    }
}

impl Spelling {
    pub fn new(folders: &[PathBuf], personal_file: Option<PathBuf>) -> Self {
        let mut sources = BTreeMap::new();
        for folder in folders {
            let Ok(entries) = std::fs::read_dir(folder) else { continue };
            let mut files: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
            files.sort();
            for dic in files {
                if dic.extension().and_then(|e| e.to_str()) != Some("dic") {
                    continue;
                }
                let aff = dic.with_extension("aff");
                if !aff.is_file() {
                    continue;
                }
                let Some(stem) = dic.file_stem().and_then(|s| s.to_str()) else { continue };
                if stem.starts_with("hyph") || stem.starts_with("th_") {
                    continue;
                }
                let Some(code) = code_of(stem) else { continue };
                // the first folder wins (the program's own dictionaries before the system's)
                sources.entry(code).or_insert(Source { aff, dic, loaded: OnceLock::new() });
            }
        }
        let personal = personal_file
            .as_ref()
            .and_then(|f| std::fs::read_to_string(f).ok())
            .map(|s| s.lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect())
            .unwrap_or_default();
        Spelling { sources, personal: Mutex::new(personal), personal_file }
    }

    pub fn languages(&self) -> Vec<String> {
        self.sources.keys().cloned().collect()
    }

    // The dictionary of a language: exact ("de-DE"), else the same language ("de" -> "de-DE",
    // "de-AT" -> "de-DE").
    fn dictionary(&self, lang: &str) -> Option<Arc<Dictionary>> {
        let lang = lang.replace('_', "-");
        let primary = lang.split('-').next().unwrap_or("").to_ascii_lowercase();
        let key = self
            .sources
            .keys()
            .find(|k| k.eq_ignore_ascii_case(&lang))
            .or_else(|| self.sources.keys().find(|k| k.split('-').next() == Some(primary.as_str())))?;
        let source = &self.sources[key];
        source.loaded.get_or_init(|| load(source)).clone()
    }

    fn dictionaries(&self, langs: &[String]) -> Vec<Arc<Dictionary>> {
        let mut out: Vec<Arc<Dictionary>> = Vec::new();
        for l in langs.iter().take(8) {
            if let Some(d) = self.dictionary(l) {
                if !out.iter().any(|o| Arc::ptr_eq(o, &d)) {
                    out.push(d);
                }
            }
        }
        out
    }

    // For each word: whether it is spelled correctly in one of the languages. Without a
    // dictionary every word counts as correct.
    pub fn check(&self, langs: &[String], words: &[String]) -> Vec<bool> {
        let dicts = self.dictionaries(langs);
        let personal = self.personal.lock().unwrap().clone();
        words
            .iter()
            .take(MAX_WORDS)
            .map(|w| {
                if dicts.is_empty() || w.chars().count() > MAX_WORD_LEN || personal.contains(w) {
                    return true;
                }
                let w = w.replace('’', "'");
                dicts.iter().any(|d| d.check(&w))
            })
            .collect()
    }

    pub fn suggest(&self, langs: &[String], word: &str) -> Vec<String> {
        if word.chars().count() > MAX_WORD_LEN {
            return Vec::new();
        }
        let mut out: Vec<String> = Vec::new();
        for d in self.dictionaries(langs) {
            let mut list = Vec::new();
            d.suggest(&word.replace('’', "'"), &mut list);
            for s in list {
                if !out.contains(&s) {
                    out.push(s);
                }
            }
        }
        // the closest first (spellbook keeps the order of Hunspell's methods)
        let lower = word.to_lowercase();
        let first = lower.chars().next();
        let mut ranked: Vec<(usize, bool, usize, String)> = out
            .into_iter()
            .enumerate()
            .map(|(i, s)| {
                let l = s.to_lowercase();
                (distance(&lower, &l), l.chars().next() != first, i, s)
            })
            .collect();
        ranked.sort();
        ranked.into_iter().map(|r| r.3).take(8).collect()
    }

    pub fn add(&self, word: &str) {
        let word = word.trim();
        if word.is_empty() || word.chars().count() > MAX_WORD_LEN || word.contains(['\n', '\r']) {
            return;
        }
        let mut personal = self.personal.lock().unwrap();
        if !personal.insert(word.to_string()) {
            return;
        }
        if let Some(file) = &self.personal_file {
            let mut list: Vec<&String> = personal.iter().collect();
            list.sort();
            let text: String = list.iter().map(|w| format!("{w}\n")).collect();
            if let Some(dir) = file.parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            if let Err(err) = crate::files::write_atomic(file, text.as_bytes()) {
                eprintln!("Cannot save the word list: {err}");
            }
        }
    }
}

// The edit distance with swapped neighbours (Damerau-Levenshtein, optimal string alignment).
fn distance(a: &str, b: &str) -> usize {
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    let mut d = vec![vec![0usize; b.len() + 1]; a.len() + 1];
    for (i, row) in d.iter_mut().enumerate() {
        row[0] = i;
    }
    for j in 0..=b.len() {
        d[0][j] = j;
    }
    for i in 1..=a.len() {
        for j in 1..=b.len() {
            let cost = usize::from(a[i - 1] != b[j - 1]);
            d[i][j] = (d[i - 1][j] + 1).min(d[i][j - 1] + 1).min(d[i - 1][j - 1] + cost);
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                d[i][j] = d[i][j].min(d[i - 2][j - 2] + 1);
            }
        }
    }
    d[a.len()][b.len()]
}

// The folders with dictionaries, the program's own first.
pub fn dictionary_folders(resource_dir: Option<PathBuf>, data_dir: Option<PathBuf>) -> Vec<PathBuf> {
    let mut folders = Vec::new();
    if let Some(r) = resource_dir {
        folders.push(r.join("dictionaries"));
    }
    if let Some(d) = data_dir {
        folders.push(d.join("dictionaries"));
    }
    if cfg!(target_os = "linux") {
        for f in ["/usr/share/hunspell", "/usr/share/myspell/dicts", "/usr/share/myspell", "/usr/share/mythes"] {
            folders.push(PathBuf::from(f));
        }
    }
    if cfg!(target_os = "macos") {
        if let Some(home) = std::env::var_os("HOME") {
            folders.push(PathBuf::from(home).join("Library/Spelling"));
        }
    }
    folders
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn distances() {
        assert_eq!(distance("tset", "test"), 1);
        assert_eq!(distance("thiss", "this"), 1);
        assert_eq!(distance("kitten", "sitting"), 3);
    }

    #[test]
    fn codes() {
        assert_eq!(code_of("de_DE_frami").as_deref(), Some("de-DE"));
        assert_eq!(code_of("en_US").as_deref(), Some("en-US"));
        assert_eq!(code_of("fr").as_deref(), Some("fr"));
        assert_eq!(code_of("hyph_de"), None);
    }

    #[test]
    fn small_dictionary() {
        let dir = std::env::temp_dir().join(format!("words-spell-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("xx_XX.aff"), "SET ISO8859-1\nTRY esianrtolcdugmphbyfvkwz\n").unwrap();
        std::fs::write(dir.join("xx_XX.dic"), b"3\nhallo\nwelt\nstra\xdfe\n").unwrap();
        let s = Spelling::new(std::slice::from_ref(&dir), None);
        assert_eq!(s.languages(), vec!["xx-XX".to_string()]);
        let langs = vec!["xx".to_string()];
        let words: Vec<String> = ["hallo", "Welt", "hallp", "straße"].iter().map(|w| w.to_string()).collect();
        assert_eq!(s.check(&langs, &words), vec![true, true, false, true]);
        assert!(s.suggest(&langs, "hallp").contains(&"hallo".to_string()));
        s.add("hallp");
        assert_eq!(s.check(&langs, &["hallp".to_string()]), vec![true]);
        std::fs::remove_dir_all(dir).ok();
    }
}
