// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// macOS and iOS: WKWebView makes a PDF of one page for each rectangle of the print document
// (createPDFWithConfiguration); the pages are joined and scaled to PDF points (pdfmerge).
// Printing: macOS prints that PDF file through PDFKit with the print panel of the system,
// iOS through UIPrintInteractionController.

use super::{Geometry, PrintResult, PrintWindow};
use block2::RcBlock;
use objc2::MainThreadMarker;
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_foundation::{NSData, NSError};
use objc2::runtime::AnyObject;
use objc2::msg_send;
use objc2_web_kit::WKPDFConfiguration;
use std::sync::mpsc;
use std::time::Duration;
use tauri::{Runtime, WebviewWindow};

const PX_TO_PT: f32 = 0.75;

pub fn pdf<R: Runtime>(window: &WebviewWindow<R>, geo: &Geometry) -> Result<Vec<u8>, String> {
    let (tx, rx) = mpsc::channel::<(usize, Result<Vec<u8>, String>)>();
    let geo = *geo;
    window
        .with_webview(move |wv| {
            let mtm = MainThreadMarker::new().expect("main thread");
            // the WKWebView (objc2-web-kit declares it for macOS only, so it is called by name)
            let view: &AnyObject = unsafe { &*(wv.inner() as *const AnyObject) };
            let (w, h) = (geo.width_px(), geo.step_px());
            for i in 0..geo.pages {
                let tx = tx.clone();
                let block = RcBlock::new(move |data: *mut NSData, error: *mut NSError| {
                    let result = if let Some(data) = unsafe { data.as_ref() } {
                        Ok(data.to_vec())
                    } else if let Some(error) = unsafe { error.as_ref() } {
                        Err(error.localizedDescription().to_string())
                    } else {
                        Err("No PDF data".into())
                    };
                    let _ = tx.send((i, result));
                });
                unsafe {
                    let config = WKPDFConfiguration::new(mtm);
                    config.setRect(CGRect::new(CGPoint::new(0.0, h * i as f64), CGSize::new(w, h)));
                    let config: &WKPDFConfiguration = &config;
                    let block: &block2::DynBlock<dyn Fn(*mut NSData, *mut NSError)> = &block;
                    let _: () = msg_send![view, createPDFWithConfiguration: config, completionHandler: block];
                }
            }
        })
        .map_err(|e| e.to_string())?;
    let mut parts: Vec<Option<Vec<u8>>> = vec![None; geo.pages];
    for _ in 0..geo.pages {
        let (i, result) = rx.recv_timeout(Duration::from_secs(120)).map_err(|_| "The PDF file was not made in time.".to_string())?;
        parts[i] = Some(result?);
    }
    let parts: Vec<Vec<u8>> = parts.into_iter().flatten().collect();
    let fallback = [0.0, 0.0, geo.width_px() as f32, geo.height_px() as f32];
    super::pdfmerge::merge(&parts, PX_TO_PT, fallback)
}

#[cfg(target_os = "macos")]
pub fn print<R: Runtime>(win: PrintWindow<R>, main: Option<&WebviewWindow<R>>, geo: &Geometry) -> Result<PrintResult, String> {
    use objc2::AllocAnyThread;
    use objc2_app_kit::NSPrintInfo;
    use objc2_pdf_kit::{PDFDocument, PDFPrintScalingMode};

    let bytes = pdf(&win.window, geo)?;
    drop(win);
    let main = main.ok_or("No window")?.clone();
    let (tx, rx) = mpsc::channel::<bool>();
    main.run_on_main_thread(move || {
        let mtm = MainThreadMarker::new().expect("main thread");
        let data = NSData::from_vec(bytes);
        let ok = unsafe {
            match PDFDocument::initWithData(PDFDocument::alloc(), &data) {
                Some(doc) => {
                    let info = NSPrintInfo::sharedPrintInfo();
                    match doc.printOperationForPrintInfo_scalingMode_autoRotate(Some(&info), PDFPrintScalingMode::PageScaleDownToFit, true, mtm) {
                        Some(op) => {
                            op.setShowsPrintPanel(true);
                            op.setShowsProgressPanel(true);
                            op.runOperation()
                        }
                        None => false,
                    }
                }
                None => false,
            }
        };
        let _ = tx.send(ok);
    })
    .map_err(|e| e.to_string())?;
    let ok = rx.recv().unwrap_or(false);
    Ok(if ok {
        PrintResult { success: true, reason: String::new() }
    } else {
        PrintResult { success: false, reason: "cancelled".into() }
    })
}

#[cfg(target_os = "ios")]
pub fn print<R: Runtime>(win: PrintWindow<R>, main: Option<&WebviewWindow<R>>, geo: &Geometry) -> Result<PrintResult, String> {
    use objc2_ui_kit::UIPrintInteractionController;

    let bytes = pdf(&win.window, geo)?;
    drop(win);
    let main = main.ok_or("No window")?.clone();
    let (tx, rx) = mpsc::channel::<PrintResult>();
    main.run_on_main_thread(move || {
        let mtm = MainThreadMarker::new().expect("main thread");
        let data = NSData::from_vec(bytes);
        let controller = UIPrintInteractionController::sharedPrintController(mtm);
        let tx2 = tx.clone();
        let done = RcBlock::new(move |_c: std::ptr::NonNull<UIPrintInteractionController>, completed: objc2::runtime::Bool, error: *mut NSError| {
            let result = if let Some(error) = unsafe { error.as_ref() } {
                PrintResult { success: false, reason: error.localizedDescription().to_string() }
            } else if completed.as_bool() {
                PrintResult { success: true, reason: String::new() }
            } else {
                PrintResult { success: false, reason: "cancelled".into() }
            };
            let _ = tx2.send(result);
        });
        unsafe {
            let item: &objc2::runtime::AnyObject = &data;
            controller.setPrintingItem(Some(item));
            if !controller.presentAnimated_completionHandler(true, RcBlock::as_ptr(&done)) {
                let _ = tx.send(PrintResult { success: false, reason: "Printing is not available.".into() });
            }
        }
    })
    .map_err(|e| e.to_string())?;
    rx.recv().map_err(|e| e.to_string())
}
