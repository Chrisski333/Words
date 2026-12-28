// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Reading the clipboard for "Paste" in the context menu and the ribbon (the web view does not
// let the page read it). HTML first, so that formatted text keeps its format.

use serde::Serialize;

#[derive(Serialize, Default)]
pub struct Content {
    pub text: String,
    pub html: String,
}

#[cfg(desktop)]
pub fn read() -> Content {
    let Ok(mut clipboard) = arboard::Clipboard::new() else { return Content::default() };
    let html = clipboard.get().html().unwrap_or_default();
    let text = clipboard.get().text().unwrap_or_default();
    Content { text, html }
}

#[cfg(mobile)]
pub fn read() -> Content {
    Content::default()
}
