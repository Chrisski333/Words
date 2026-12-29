// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Linux: the print operation of WebKitGTK. For a PDF file it prints to the "Print to File"
// printer of GTK with the paper size of the document and no margins (the pages carry their
// margins themselves); for printing it shows the print dialog of GTK.

use super::{Geometry, PrintResult, PrintWindow};
use std::cell::RefCell;
use std::sync::mpsc;
use std::time::Duration;
use tauri::{Runtime, WebviewWindow};
use webkit2gtk::{PrintOperation, PrintOperationExt, PrintOperationResponse};

thread_local! {
    // running print operations (kept alive until they finish)
    static RUNNING: RefCell<Vec<PrintOperation>> = const { RefCell::new(Vec::new()) };
}

fn page_setup(geo: &Geometry) -> gtk::PageSetup {
    let setup = gtk::PageSetup::new();
    let paper = gtk::PaperSize::new_custom("words", "Words", geo.width_mm, geo.height_mm, gtk::Unit::Mm);
    setup.set_paper_size(&paper);
    setup.set_orientation(gtk::PageOrientation::Portrait);
    {
        let unit = gtk::Unit::Mm;
        setup.set_top_margin(0.0, unit);
        setup.set_bottom_margin(0.0, unit);
        setup.set_left_margin(0.0, unit);
        setup.set_right_margin(0.0, unit);
    }
    setup
}

fn watch(op: &PrintOperation, tx: mpsc::Sender<Result<(), String>>) {
    let failed = tx.clone();
    op.connect_failed(move |_, err| {
        let _ = failed.send(Err(err.to_string()));
    });
    op.connect_finished(move |op| {
        let _ = tx.send(Ok(()));
        let op = op.clone();
        RUNNING.with(|r| r.borrow_mut().retain(|o| o != &op));
    });
    RUNNING.with(|r| r.borrow_mut().push(op.clone()));
}

pub fn pdf<R: Runtime>(window: &WebviewWindow<R>, geo: &Geometry) -> Result<Vec<u8>, String> {
    let file = super::temp_pdf();
    let uri = gtk::glib::filename_to_uri(&file, None).map_err(|e| e.to_string())?.to_string();
    let (tx, rx) = mpsc::channel();
    let geo = *geo;
    window
        .with_webview(move |wv| {
            let op = PrintOperation::new(&wv.inner());
            let settings = gtk::PrintSettings::new();
            settings.set_printer("Print to File");
            settings.set(gtk::PRINT_SETTINGS_OUTPUT_FILE_FORMAT, Some("pdf"));
            settings.set(gtk::PRINT_SETTINGS_OUTPUT_URI, Some(&uri));
            settings.set_use_color(true);
            op.set_print_settings(&settings);
            op.set_page_setup(&page_setup(&geo));
            watch(&op, tx);
            op.print();
        })
        .map_err(|e| e.to_string())?;
    let result = rx.recv_timeout(Duration::from_secs(300)).map_err(|_| "The PDF file was not written in time.".to_string())?;
    let bytes = result.and_then(|_| std::fs::read(&file).map_err(|e| e.to_string()));
    let _ = std::fs::remove_file(&file);
    bytes
}

pub fn print<R: Runtime>(win: PrintWindow<R>, main: Option<&WebviewWindow<R>>, geo: &Geometry) -> Result<PrintResult, String> {
    let (tx, rx) = mpsc::channel();
    let (answer_tx, answer_rx) = mpsc::channel();
    let main = main.cloned();
    let geo = *geo;
    win.window
        .with_webview(move |wv| {
            let op = PrintOperation::new(&wv.inner());
            op.set_page_setup(&page_setup(&geo));
            watch(&op, tx);
            let parent = main.and_then(|m| m.gtk_window().ok());
            let response = op.run_dialog(parent.as_ref());
            let _ = answer_tx.send(response);
        })
        .map_err(|e| e.to_string())?;
    // the dialog is modal: wait as long as the user needs
    let response = answer_rx.recv().map_err(|e| e.to_string())?;
    if response != PrintOperationResponse::Print {
        return Ok(PrintResult { success: false, reason: "cancelled".into() });
    }
    let result = rx.recv_timeout(Duration::from_secs(600)).unwrap_or(Ok(()));
    drop(win);
    Ok(match result {
        Ok(()) => PrintResult { success: true, reason: String::new() },
        Err(reason) => PrintResult { success: false, reason },
    })
}
