// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Printing and PDF export. The page (print.js) makes a complete HTML document without scripts in
// which every page of the document is a box of the size of the paper. That document is loaded
// into a hidden window (custom protocol "wsprint", no access to the commands of the program) and
// printed with the engine of the web view of the system:
//   Linux    WebKitGTK print operation (to a PDF file or with the print dialog)
//   Windows  WebView2 PrintToPdf / the print dialog of the system
//   macOS    WKWebView createPDF for each page, joined into one file; printing through PDFKit
//   iOS      WKWebView createPDF; printing through UIPrintInteractionController
//   Android  PrintManager of the system (its dialog also saves a PDF file); no PDF export of its own

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Mutex};
use std::time::Duration;
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Manager, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

#[cfg(any(target_os = "macos", target_os = "ios", test))]
pub mod pdfmerge;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
use linux as platform;

#[cfg(windows)]
mod windows;
#[cfg(windows)]
use self::windows as platform;

#[cfg(any(target_os = "macos", target_os = "ios"))]
mod apple;
#[cfg(any(target_os = "macos", target_os = "ios"))]
use apple as platform;

#[cfg(target_os = "android")]
mod android;
#[cfg(target_os = "android")]
use android as platform;
#[cfg(target_os = "android")]
pub use android::plugin as android_plugin;

pub const SCHEME: &str = "wsprint";

// Paper size and number of pages of a print document.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Geometry {
    pub width_mm: f64,
    pub height_mm: f64,
    pub pages: usize,
}

impl Geometry {
    #[cfg_attr(target_os = "android", allow(dead_code))]
    pub fn width_px(&self) -> f64 {
        self.width_mm / 25.4 * 96.0
    }
    pub fn height_px(&self) -> f64 {
        self.height_mm / 25.4 * 96.0
    }
    // The distance of the pages in the print document (print.js makes each page 1px shorter
    // than the paper, so that WebKit does not add an empty page after it).
    #[allow(dead_code)]
    pub fn step_px(&self) -> f64 {
        self.height_px() - 1.0
    }
}

// The title of the print document (the name of a print job).
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub fn title_of(html: &str) -> String {
    let title = html.find("<title>").and_then(|a| html[a + 7..].find("</title>").map(|b| &html[a + 7..a + 7 + b])).unwrap_or("");
    let title = title.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'").replace("&amp;", "&");
    if title.trim().is_empty() {
        "Document".into()
    } else {
        title.chars().take(100).collect()
    }
}

// Reads "@page { size: 210mm 297mm; ...}" and counts the pages (<div class="ws-page">).
pub fn geometry(html: &str) -> Geometry {
    let mut g = Geometry { width_mm: 210.0, height_mm: 297.0, pages: 1 };
    if let Some(at) = html.find("@page") {
        let rest = &html[at..html.len().min(at + 200)];
        if let Some(s) = rest.find("size:") {
            let values: Vec<f64> = rest[s + 5..]
                .split([';', '}'])
                .next()
                .unwrap_or("")
                .split_whitespace()
                .filter_map(|v| v.strip_suffix("mm").and_then(|n| n.parse().ok()))
                .collect();
            if values.len() == 2 && values.iter().all(|v| *v > 10.0 && *v < 5000.0) {
                g.width_mm = values[0];
                g.height_mm = values[1];
            }
        }
    }
    g.pages = html.matches("<div class=\"ws-page\"").count().max(1);
    g
}

#[derive(Serialize, Deserialize)]
pub struct PrintResult {
    pub success: bool,
    pub reason: String,
}

#[derive(Default)]
pub struct PrintStore {
    pages: Mutex<HashMap<String, String>>,
    next: AtomicU64,
}

// The custom protocol: serves the print document of a hidden window.
pub fn protocol<R: Runtime>(
    ctx: tauri::UriSchemeContext<'_, R>,
    request: tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    let id = request.uri().path().trim_start_matches('/').to_string();
    let html = ctx.app_handle().state::<PrintStore>().pages.lock().unwrap().get(&id).cloned();
    match html {
        Some(html) => tauri::http::Response::builder()
            .header("Content-Type", "text/html; charset=utf-8")
            .header("Content-Security-Policy", "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:")
            .body(html.into_bytes())
            .unwrap(),
        None => tauri::http::Response::builder().status(404).body(Vec::new()).unwrap(),
    }
}

fn print_url(id: &str) -> tauri::Url {
    // Windows and Android serve custom protocols as http://<scheme>.localhost
    let text = if cfg!(any(windows, target_os = "android")) {
        format!("http://{SCHEME}.localhost/{id}")
    } else {
        format!("{SCHEME}://localhost/{id}")
    };
    tauri::Url::parse(&text).expect("valid print URL")
}

// A hidden window with the print document, once it has loaded.
#[cfg_attr(target_os = "android", allow(dead_code))]
pub struct PrintWindow<R: Runtime> {
    pub window: WebviewWindow<R>,
    id: String,
    app: AppHandle<R>,
}

#[cfg_attr(target_os = "android", allow(dead_code))]
impl<R: Runtime> PrintWindow<R> {
    pub fn open(app: &AppHandle<R>, html: String, geo: &Geometry) -> Result<Self, String> {
        let store = app.state::<PrintStore>();
        let n = store.next.fetch_add(1, Ordering::Relaxed) + 1;
        let id = format!("{n}");
        store.pages.lock().unwrap().insert(id.clone(), html);
        let (tx, rx) = mpsc::channel::<()>();
        let tx = Mutex::new(Some(tx));
        let url = print_url(&id);
        let builder = WebviewWindowBuilder::new(app, format!("print{n}"), WebviewUrl::External(url))
            .on_page_load(move |_, payload| {
                if payload.event() == PageLoadEvent::Finished {
                    if let Some(tx) = tx.lock().unwrap().take() {
                        let _ = tx.send(());
                    }
                }
            })
            .on_navigation(|url| {
                url.scheme() == SCHEME || url.host_str() == Some(&format!("{SCHEME}.localhost"))
            });
        #[cfg(desktop)]
        let builder = builder
            .visible(false)
            .skip_taskbar(true)
            .title("AUTEVICO Bureau Words")
            .inner_size(geo.width_px().ceil() + 40.0, geo.height_px().min(1200.0).ceil());
        let _ = geo;
        let window = builder.build().map_err(|e| e.to_string())?;
        let result = PrintWindow { window, id, app: app.clone() };
        rx.recv_timeout(Duration::from_secs(60)).map_err(|_| "The print document did not load.".to_string())?;
        // pictures in data: URIs are decoded after "load"; give them a moment
        std::thread::sleep(Duration::from_millis(300));
        Ok(result)
    }
}

impl<R: Runtime> Drop for PrintWindow<R> {
    fn drop(&mut self) {
        self.app.state::<PrintStore>().pages.lock().unwrap().remove(&self.id);
        let _ = self.window.destroy();
    }
}

// Writes the print document as a PDF file (path: a path or a URI from the save dialog).
pub fn export_pdf<R: Runtime>(
    app: &AppHandle<R>,
    html: String,
    target: &str,
    options: Option<&crate::pdf::export::ExportOptions>,
) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        let _ = (app, html, target, options);
        Err("NOT_AVAILABLE".into())
    }
    #[cfg(not(target_os = "android"))]
    {
        let geo = geometry(&html);
        let win = PrintWindow::open(app, html, &geo)?;
        let mut bytes = platform::pdf(&win.window, &geo)?;
        drop(win);
        // Version, PDF/A, bookmarks, links, metadata (pdf/export.rs).
        if let Some(options) = options {
            bytes = crate::pdf::export::finish(bytes, options)?;
        }
        crate::files::write(app, target, &bytes)
    }
}

// Prints the print document with the print dialog of the system.
pub fn print<R: Runtime>(app: &AppHandle<R>, html: String) -> Result<PrintResult, String> {
    let geo = geometry(&html);
    #[cfg(target_os = "android")]
    {
        platform::print(app, &html, &geo)
    }
    #[cfg(not(target_os = "android"))]
    {
        let win = PrintWindow::open(app, html, &geo)?;
        let main = app.get_webview_window("main");
        platform::print(win, main.as_ref(), &geo)
    }
}

// A temporary file name for the PDF of the engine.
#[allow(dead_code)]
pub fn temp_pdf() -> std::path::PathBuf {
    static N: AtomicU64 = AtomicU64::new(0);
    std::env::temp_dir().join(format!(
        "words-{}-{}.pdf",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_geometry() {
        let html = "<style>@page { size: 148mm 210mm; margin: 0; }</style><div class=\"ws-page\">a</div>\n<div class=\"ws-page\">b</div>";
        assert_eq!(geometry(html), Geometry { width_mm: 148.0, height_mm: 210.0, pages: 2 });
        assert_eq!(geometry("nothing"), Geometry { width_mm: 210.0, height_mm: 297.0, pages: 1 });
    }
}
