// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Windows: WebView2 writes the PDF file itself (PrintToPdf) with the paper size of the
// document, no margins, no header and footer of the browser and with backgrounds. Printing
// shows the print dialog of the system (ShowPrintUI).

use super::{Geometry, PrintResult, PrintWindow};
use std::sync::mpsc;
use std::time::Duration;
use tauri::{Runtime, WebviewWindow};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Environment6, ICoreWebView2_16, ICoreWebView2_7, COREWEBVIEW2_PRINT_DIALOG_KIND_SYSTEM,
    COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT,
};
use webview2_com::PrintToPdfCompletedHandler;
use windows::core::{Interface, HSTRING};

const MM_PER_INCH: f64 = 25.4;

pub fn pdf<R: Runtime>(window: &WebviewWindow<R>, geo: &Geometry) -> Result<Vec<u8>, String> {
    let file = super::temp_pdf();
    let path = HSTRING::from(file.as_os_str());
    let (tx, rx) = mpsc::channel::<Result<(), String>>();
    let geo = *geo;
    window
        .with_webview(move |wv| {
            let fail = tx.clone();
            let run = || -> windows::core::Result<()> {
                unsafe {
                    let core = wv.controller().CoreWebView2()?;
                    let core7: ICoreWebView2_7 = core.cast()?;
                    let env6: ICoreWebView2Environment6 = wv.environment().cast()?;
                    let settings = env6.CreatePrintSettings()?;
                    settings.SetOrientation(COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT)?;
                    settings.SetPageWidth(geo.width_mm / MM_PER_INCH)?;
                    settings.SetPageHeight(geo.height_mm / MM_PER_INCH)?;
                    settings.SetMarginTop(0.0)?;
                    settings.SetMarginBottom(0.0)?;
                    settings.SetMarginLeft(0.0)?;
                    settings.SetMarginRight(0.0)?;
                    settings.SetScaleFactor(1.0)?;
                    settings.SetShouldPrintBackgrounds(true)?;
                    settings.SetShouldPrintHeaderAndFooter(false)?;
                    settings.SetShouldPrintSelectionOnly(false)?;
                    let handler = PrintToPdfCompletedHandler::create(Box::new(move |result, ok| {
                        let _ = tx.send(match (result, ok) {
                            (Ok(()), true) => Ok(()),
                            (Err(e), _) => Err(e.message().to_string()),
                            (Ok(()), false) => Err("The PDF file could not be written.".into()),
                        });
                        Ok(())
                    }));
                    core7.PrintToPdf(&path, &settings, &handler)
                }
            };
            if let Err(e) = run() {
                let _ = fail.send(Err(e.message().to_string()));
            }
        })
        .map_err(|e| e.to_string())?;
    let result = rx.recv_timeout(Duration::from_secs(300)).map_err(|_| "The PDF file was not written in time.".to_string())?;
    let bytes = result.and_then(|_| std::fs::read(&file).map_err(|e| e.to_string()));
    let _ = std::fs::remove_file(&file);
    bytes
}

pub fn print<R: Runtime>(win: PrintWindow<R>, _main: Option<&WebviewWindow<R>>, _geo: &Geometry) -> Result<PrintResult, String> {
    let (tx, rx) = mpsc::channel::<Result<(), String>>();
    win.window
        .with_webview(move |wv| {
            let run = || -> windows::core::Result<()> {
                unsafe {
                    let core = wv.controller().CoreWebView2()?;
                    let core16: ICoreWebView2_16 = core.cast()?;
                    core16.ShowPrintUI(COREWEBVIEW2_PRINT_DIALOG_KIND_SYSTEM)
                }
            };
            let _ = tx.send(run().map_err(|e| e.message().to_string()));
        })
        .map_err(|e| e.to_string())?;
    let result = rx.recv_timeout(Duration::from_secs(60)).unwrap_or(Ok(()));
    // The dialog of the system has no completion event: the hidden window stays open while the
    // user prints (it is closed after ten minutes).
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(600));
        drop(win);
    });
    Ok(match result {
        Ok(()) => PrintResult { success: true, reason: String::new() },
        Err(reason) => PrintResult { success: false, reason },
    })
}
