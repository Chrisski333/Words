// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// The font families installed on the system (for the font list of the ribbon). The fonts are
// read once, in the background, when the program starts.

use std::sync::OnceLock;

static FAMILIES: OnceLock<Vec<String>> = OnceLock::new();

pub fn families() -> Vec<String> {
    FAMILIES
        .get_or_init(|| {
            let mut db = fontdb::Database::new();
            db.load_system_fonts();
            let mut names: Vec<String> = db
                .faces()
                .filter_map(|f| {
                    // the English name if there is one
                    f.families
                        .iter()
                        .find(|(_, lang)| *lang == fontdb::Language::English_UnitedStates)
                        .or_else(|| f.families.first())
                        .map(|(name, _)| name.trim().to_string())
                })
                .filter(|n| !n.is_empty() && !n.starts_with('.'))
                .collect();
            names.sort_by_key(|n| n.to_lowercase());
            names.dedup();
            names
        })
        .clone()
}

pub fn preload() {
    std::thread::spawn(|| {
        families();
    });
}

/// The installed family whose name, without spaces and case, matches a PDF font name
/// ("DejaVuSans" -> "DejaVu Sans").
pub fn installed_family(name: &str) -> Option<String> {
    let key: String = name.chars().filter(|c| !c.is_whitespace() && *c != '-').flat_map(char::to_lowercase).collect();
    if key.is_empty() {
        return None;
    }
    families().into_iter().find(|f| f.chars().filter(|c| !c.is_whitespace() && *c != '-').flat_map(char::to_lowercase).collect::<String>() == key)
}
