// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Android: printing and PDF export are not available yet (they need the PrintManager of the
// system, see README "Noch offen").

use super::{Geometry, PrintResult, PrintWindow};
use tauri::{Runtime, WebviewWindow};

pub fn pdf<R: Runtime>(_window: &WebviewWindow<R>, _geo: &Geometry) -> Result<Vec<u8>, String> {
    Err("NOT_AVAILABLE".into())
}

pub fn print<R: Runtime>(_win: PrintWindow<R>, _main: Option<&WebviewWindow<R>>, _geo: &Geometry) -> Result<PrintResult, String> {
    Err("NOT_AVAILABLE".into())
}
