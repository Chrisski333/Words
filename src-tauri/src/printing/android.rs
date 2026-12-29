// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Android: printing through the PrintManager of the system (PrintPlugin.kt in src-tauri/android).
// Its dialog also saves the pages as a PDF file; a PDF file of the program's own (version, PDF/A)
// is not available on Android, because a WebView cannot write a PDF file without the dialog.

use super::{Geometry, PrintResult};
use serde::Serialize;
use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
use tauri::{AppHandle, Manager, Runtime};

struct Printer<R: Runtime>(PluginHandle<R>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PrintArgs<'a> {
    html: &'a str,
    name: &'a str,
    width_mils: i32,
    height_mils: i32,
}

/// The plugin that connects the Kotlin class (registered in lib.rs).
pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("wsprint")
        .setup(|app, api| {
            let handle = api.register_android_plugin("com.autevico.bureau.words", "PrintPlugin")?;
            app.manage(Printer(handle));
            Ok(())
        })
        .build()
}

pub fn print<R: Runtime>(app: &AppHandle<R>, html: &str, geo: &Geometry) -> Result<PrintResult, String> {
    let printer = app.try_state::<Printer<R>>().ok_or("NOT_AVAILABLE")?;
    let name = super::title_of(html);
    let mils = |mm: f64| (mm / 25.4 * 1000.0).round() as i32;
    printer
        .0
        .run_mobile_plugin::<PrintResult>(
            "print",
            PrintArgs { html, name: &name, width_mils: mils(geo.width_mm), height_mils: mils(geo.height_mm) },
        )
        .map_err(|e| e.to_string())
}
