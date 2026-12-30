// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Base forms of inflected words ("schnellere" -> "schnell", "houses" -> "house") with the affix
// rules of a Hunspell dictionary (.aff: PFX/SFX, .dic: words with their flags), as Hunspell's
// stem() does for the thesaurus of LibreOffice. Handled: suffixes, prefixes, prefix and suffix
// together (cross product), two suffixes (continuation flags), flag aliases (AF), the flag types
// of FLAG (char, UTF-8, long, num). Not handled: compounds and irregular forms ("ging"), which
// Hunspell dictionaries list as words of their own.

use std::collections::HashMap;
use std::path::Path;

use crate::spell::{aff_encoding, read_text};

type Flag = u64;

#[derive(Clone, Copy, PartialEq)]
enum FlagMode {
    Char,
    Long,
    Num,
}

enum Cond {
    Any,
    Char(char),
    Set(bool, Vec<char>), // negated, characters
}

impl Cond {
    fn matches(&self, c: char) -> bool {
        match self {
            Cond::Any => true,
            Cond::Char(x) => *x == c,
            Cond::Set(neg, set) => set.contains(&c) != *neg,
        }
    }
}

fn parse_condition(text: &str) -> Vec<Cond> {
    let mut out = Vec::new();
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        match c {
            '.' => out.push(Cond::Any),
            '[' => {
                let mut set = Vec::new();
                let mut neg = false;
                let mut first = true;
                for d in chars.by_ref() {
                    if d == ']' {
                        break;
                    }
                    if first && d == '^' {
                        neg = true;
                    } else {
                        set.push(d);
                    }
                    first = false;
                }
                out.push(Cond::Set(neg, set));
            }
            _ => out.push(Cond::Char(c)),
        }
    }
    if text == "." {
        out.clear();
    }
    out
}

struct Rule {
    flag: Flag,
    cross: bool,
    strip: String,
    add: String,
    cont: Vec<Flag>,
    cond: Vec<Cond>,
}

impl Rule {
    // The condition at the end (suffix) or the start (prefix) of the stem.
    fn condition_ok(&self, stem: &str, suffix: bool) -> bool {
        let chars: Vec<char> = stem.chars().collect();
        if self.cond.len() > chars.len() {
            return false;
        }
        let part = if suffix { &chars[chars.len() - self.cond.len()..] } else { &chars[..self.cond.len()] };
        self.cond.iter().zip(part).all(|(c, &ch)| c.matches(ch))
    }
}

pub struct Affixes {
    mode: FlagMode,
    aliases: Vec<Vec<Flag>>,
    suffixes: HashMap<String, Vec<Rule>>, // by the added text
    prefixes: HashMap<String, Vec<Rule>>,
    words: HashMap<Box<str>, Box<str>>, // word -> its flags (as written, parsed when needed)
    forbidden: Option<Flag>,
    max_suffix: usize,
    max_prefix: usize,
}

impl Affixes {
    pub fn load(aff: &Path, dic: &Path) -> Option<Affixes> {
        let encoding = aff_encoding(aff);
        let aff = read_text(aff, encoding)?;
        let dic = read_text(dic, encoding)?;
        Some(Affixes::parse(&aff, &dic))
    }

    pub fn parse(aff: &str, dic: &str) -> Affixes {
        let mut a = Affixes {
            mode: FlagMode::Char,
            aliases: Vec::new(),
            suffixes: HashMap::new(),
            prefixes: HashMap::new(),
            words: HashMap::new(),
            forbidden: None,
            max_suffix: 0,
            max_prefix: 0,
        };
        // the flag type first: it decides how all other flags are read
        for line in aff.lines() {
            let mut f = line.split_whitespace();
            if f.next() == Some("FLAG") {
                a.mode = match f.next().unwrap_or("") {
                    "long" => FlagMode::Long,
                    "num" => FlagMode::Num,
                    _ => FlagMode::Char,
                };
            }
        }
        let mut cross: HashMap<(bool, Flag), bool> = HashMap::new();
        let mut af_count_read = false;
        for line in aff.lines() {
            let line = line.trim_start_matches('\u{feff}');
            let fields: Vec<&str> = line.split_whitespace().collect();
            match fields.as_slice() {
                // "AF <count>", then one line per alias (numbered from 1)
                ["AF", flags, ..] => {
                    if af_count_read {
                        let list = a.flags_of(flags);
                        a.aliases.push(list);
                    } else {
                        af_count_read = true;
                    }
                }
                ["FORBIDDENWORD", flag, ..] => a.forbidden = a.flags_of(flag).first().copied(),
                [kind @ ("SFX" | "PFX"), flag, cross_mark, count] if count.chars().all(|c| c.is_ascii_digit()) => {
                    if let Some(&f) = a.flags_of(flag).first() {
                        cross.insert((*kind == "SFX", f), *cross_mark == "Y");
                    }
                }
                [kind @ ("SFX" | "PFX"), flag, strip, add, rest @ ..] => {
                    let suffix = *kind == "SFX";
                    let Some(&flag) = a.flags_of(flag).first() else { continue };
                    let (add, cont) = match add.split_once('/') {
                        Some((text, flags)) => (text, a.continuation(flags)),
                        None => (*add, Vec::new()),
                    };
                    let rule = Rule {
                        flag,
                        cross: cross.get(&(suffix, flag)).copied().unwrap_or(false),
                        strip: if *strip == "0" { String::new() } else { (*strip).to_string() },
                        add: if add == "0" { String::new() } else { add.to_string() },
                        cont,
                        cond: parse_condition(rest.first().copied().unwrap_or(".")),
                    };
                    let len = rule.add.chars().count();
                    if suffix {
                        a.max_suffix = a.max_suffix.max(len);
                        a.suffixes.entry(rule.add.clone()).or_default().push(rule);
                    } else {
                        a.max_prefix = a.max_prefix.max(len);
                        a.prefixes.entry(rule.add.clone()).or_default().push(rule);
                    }
                }
                _ => {}
            }
        }
        for (i, line) in dic.lines().enumerate() {
            if i == 0 && line.trim_start_matches('\u{feff}').trim().chars().all(|c| c.is_ascii_digit()) {
                continue;
            }
            // "word/flags morphology"; "\/" is a slash in the word
            let entry = line.split(['\t']).next().unwrap_or("");
            let entry = entry.split(' ').next().unwrap_or("");
            let (word, flags) = split_entry(entry);
            if word.is_empty() {
                continue;
            }
            a.words
                .entry(word.into())
                .and_modify(|f| {
                    let mut joined = f.to_string();
                    if !flags.is_empty() {
                        if a.mode == FlagMode::Num && !joined.is_empty() {
                            joined.push(',');
                        }
                        joined.push_str(&flags);
                    }
                    *f = joined.into();
                })
                .or_insert_with(|| flags.into());
        }
        a
    }

    fn flags_of(&self, text: &str) -> Vec<Flag> {
        match self.mode {
            FlagMode::Char => text.chars().map(|c| c as Flag).collect(),
            FlagMode::Long => {
                let chars: Vec<char> = text.chars().collect();
                chars.chunks(2).map(|p| p.iter().fold(0, |acc, &c| acc * 0x11_0000 + c as Flag)).collect()
            }
            FlagMode::Num => text.split(',').filter_map(|n| n.trim().parse().ok()).collect(),
        }
    }

    // Flags of a word or of a continuation: with AF, a number stands for a list.
    fn continuation(&self, text: &str) -> Vec<Flag> {
        if !self.aliases.is_empty() && !text.is_empty() && text.chars().all(|c| c.is_ascii_digit()) {
            return text.parse::<usize>().ok().and_then(|i| self.aliases.get(i.wrapping_sub(1))).cloned().unwrap_or_default();
        }
        self.flags_of(text)
    }

    fn word_flags(&self, word: &str) -> Option<Vec<Flag>> {
        let flags = self.continuation(self.words.get(word)?);
        if self.forbidden.is_some_and(|f| flags.contains(&f)) {
            return None;
        }
        Some(flags)
    }

    // Suffix rules whose added text ends the word: (rule, stem).
    fn suffix_matches<'a>(&'a self, word: &str) -> Vec<(&'a Rule, String)> {
        let chars: Vec<char> = word.chars().collect();
        let mut out = Vec::new();
        for len in 0..=self.max_suffix.min(chars.len().saturating_sub(1)) {
            let add: String = chars[chars.len() - len..].iter().collect();
            let Some(rules) = self.suffixes.get(&add) else { continue };
            let base: String = chars[..chars.len() - len].iter().collect();
            for rule in rules {
                let stem = format!("{base}{}", rule.strip);
                if rule.condition_ok(&stem, true) {
                    out.push((rule, stem));
                }
            }
        }
        out
    }

    fn prefix_matches<'a>(&'a self, word: &str) -> Vec<(&'a Rule, String)> {
        let chars: Vec<char> = word.chars().collect();
        let mut out = Vec::new();
        for len in 1..=self.max_prefix.min(chars.len().saturating_sub(1)) {
            let add: String = chars[..len].iter().collect();
            let Some(rules) = self.prefixes.get(&add) else { continue };
            let base: String = chars[len..].iter().collect();
            for rule in rules {
                let stem = format!("{}{base}", rule.strip);
                if rule.condition_ok(&stem, false) {
                    out.push((rule, stem));
                }
            }
        }
        out
    }

    fn has(&self, word: &str, flags: &[Flag]) -> bool {
        self.word_flags(word).is_some_and(|f| flags.iter().all(|x| f.contains(x)))
    }

    // The base forms of a word: the words of the dictionary that it is formed from, the nearest
    // first; the word itself is not in the list.
    pub fn stems(&self, word: &str) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        let push = |s: String, out: &mut Vec<String>| {
            if s != word && !out.contains(&s) {
                out.push(s);
            }
        };
        for (rule, stem) in self.suffix_matches(word) {
            if rule.add.is_empty() && rule.strip.is_empty() {
                continue;
            }
            // one suffix
            if self.has(&stem, &[rule.flag]) {
                push(stem.clone(), &mut out);
            }
            // two suffixes: the inner suffix allows the outer one (continuation flag)
            for (inner, base) in self.suffix_matches(&stem) {
                if inner.cont.contains(&rule.flag) && self.has(&base, &[inner.flag]) {
                    push(base, &mut out);
                }
            }
            // a prefix and a suffix
            if rule.cross {
                for (prefix, base) in self.prefix_matches(&stem) {
                    if prefix.cross && self.has(&base, &[rule.flag, prefix.flag]) {
                        push(base, &mut out);
                    }
                }
            }
        }
        for (prefix, stem) in self.prefix_matches(word) {
            if self.has(&stem, &[prefix.flag]) {
                push(stem, &mut out);
            }
        }
        out
    }

    #[cfg(test)]
    fn contains(&self, word: &str) -> bool {
        self.word_flags(word).is_some()
    }
}

// "word/flags" with "\/" for a slash in the word.
fn split_entry(entry: &str) -> (String, String) {
    let mut word = String::new();
    let mut chars = entry.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\\' if chars.peek() == Some(&'/') => {
                word.push('/');
                chars.next();
            }
            '/' => return (word, chars.collect()),
            _ => word.push(c),
        }
    }
    (word, String::new())
}

#[cfg(test)]
mod tests {
    use super::*;

    const AFF: &str = "SET UTF-8\nSFX C Y 3\nSFX C 0 ere [^e][lr]\nSFX C 0 en .\nSFX C el lere el\n\
        SFX S Y 2\nSFX S 0 s/T [^s]\nSFX S y ies [^aeiou]y\nSFX T Y 1\nSFX T 0 'n .\n\
        PFX U Y 1\nPFX U 0 un .\nFORBIDDENWORD !\n";
    const DIC: &str = "6\nschnell/C\ndunkel/C\nhouse/S\ncity/S\nhappy/U\nverboten/!C\n";

    #[test]
    fn suffixes_and_prefixes() {
        let a = Affixes::parse(AFF, DIC);
        assert_eq!(a.stems("schnellere"), vec!["schnell"]);
        assert_eq!(a.stems("dunklere"), vec!["dunkel"]);
        assert_eq!(a.stems("houses"), vec!["house"]);
        assert_eq!(a.stems("cities"), vec!["city"]);
        assert_eq!(a.stems("unhappy"), vec!["happy"]);
        // two suffixes: house + s + 'n
        assert_eq!(a.stems("houses'n"), vec!["house"]);
        // conditions and unknown words
        assert!(a.stems("schnelle").is_empty());
        assert!(a.stems("schnell").is_empty());
        assert!(a.stems("verbotenen").is_empty());
        assert!(a.contains("house") && !a.contains("verboten"));
    }

    #[test]
    fn long_and_numeric_flags() {
        let aff = "FLAG long\nSFX Aa Y 1\nSFX Aa 0 en .\nPFX Bb Y 1\nPFX Bb 0 ge .\n";
        let a = Affixes::parse(aff, "2\nhaus/AaBb\nlauf/Bb\n");
        assert_eq!(a.stems("hausen"), vec!["haus"]);
        assert_eq!(a.stems("gehausen"), vec!["haus"]);
        assert_eq!(a.stems("gelauf"), vec!["lauf"]);
        assert!(a.stems("laufen").is_empty());
        let aff = "FLAG num\nAF 2\nAF 101,7\nAF 7\nSFX 101 Y 1\nSFX 101 0 s .\n";
        let a = Affixes::parse(aff, "1\ncat/1\n");
        assert_eq!(a.stems("cats"), vec!["cat"]);
    }
}
