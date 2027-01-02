// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// AUTEVICO Bureau Words – the program around the page (app/renderer). The page has no direct
// access to the system; it calls the commands below through the bridge (bridge.js, window.ws).

mod clipboard;
mod files;
mod fonts;
mod pdfview;
pub mod pdf;
mod printing;
#[cfg(desktop)]
mod recorder;
mod settings;
mod speech;
mod spell;
mod irregular;
mod stem;
mod thesaurus;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, Manager, RunEvent, Runtime, State, WebviewWindow, WindowEvent};
use tauri_plugin_opener::OpenerExt;

use files::{Access, Chosen, Filter};
use settings::Settings;
use spell::Spelling;
use thesaurus::Thesaurus;

#[derive(Default)]
struct Shared {
    settings: Mutex<Option<Settings>>,
    pending: Mutex<Vec<String>>, // files to open once the page is ready
    ready: AtomicBool,
    close_confirmed: AtomicBool,
}

impl Shared {
    fn with<T>(&self, f: impl FnOnce(&mut Settings) -> T) -> T {
        let mut guard = self.settings.lock().unwrap();
        f(guard.get_or_insert_with(|| Settings::load(None)))
    }
}

type Result<T> = std::result::Result<T, String>;

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T> { tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string()) }

// ---------------------------------------------------------------------------
// Program
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    version: String,
    platform: &'static str,
    locale: String,
    system_locale: String,
    user_name: String,
    mobile: bool,
}

fn platform() -> &'static str {
    if cfg!(target_os = "windows") {
        "win32"
    } else if cfg!(target_os = "macos") {
        "darwin"
    } else if cfg!(target_os = "android") {
        "android"
    } else if cfg!(target_os = "ios") {
        "ios"
    } else {
        "linux"
    }
}

#[tauri::command]
fn app_info<R: Runtime>(app: AppHandle<R>) -> AppInfo {
    let locale = sys_locale::get_locale().unwrap_or_else(|| "en-US".into());
    let user_name = std::env::var("USERNAME").or_else(|_| std::env::var("USER")).unwrap_or_default();
    AppInfo {
        version: app.package_info().version.to_string(),
        platform: platform(),
        system_locale: locale.clone(),
        locale,
        user_name,
        mobile: cfg!(mobile),
    }
}

#[tauri::command]
fn app_ready(shared: State<'_, Shared>) -> Vec<String> {
    shared.ready.store(true, Ordering::SeqCst);
    std::mem::take(&mut *shared.pending.lock().unwrap())
}

// Files that the system asks the program to open (command line of a second start, "open with").
#[cfg_attr(target_os = "android", allow(dead_code))]
fn open_paths<R: Runtime>(app: &AppHandle<R>, paths: Vec<String>) {
    if paths.is_empty() {
        return;
    }
    let shared = app.state::<Shared>();
    let access = app.state::<Access>();
    for p in &paths {
        access.allow_read(p);
    }
    if shared.ready.load(Ordering::SeqCst) {
        for p in paths {
            let _ = app.emit_to("main", "open-path", p);
        }
    } else {
        shared.pending.lock().unwrap().extend(paths);
    }
}

// ---------------------------------------------------------------------------
// Settings and recent files
// ---------------------------------------------------------------------------

#[tauri::command]
fn settings_get(shared: State<'_, Shared>) -> Value {
    shared.with(|s| Value::Object(s.values.clone()))
}

#[tauri::command]
fn settings_set(shared: State<'_, Shared>, patch: Map<String, Value>) -> Value {
    shared.with(|s| {
        s.patch(patch);
        Value::Object(s.values.clone())
    })
}

#[tauri::command]
fn recent_list(shared: State<'_, Shared>) -> Vec<String> {
    shared.with(|s| s.recent())
}

#[tauri::command]
fn recent_clear(shared: State<'_, Shared>) -> Vec<String> {
    shared.with(|s| s.clear_recent());
    Vec::new()
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

#[tauri::command]
async fn file_open_dialog<R: Runtime>(app: AppHandle<R>, filters: Option<Vec<Filter>>) -> Result<Option<Chosen>> {
    let a = app.clone();
    let chosen = blocking(move || files::open_dialog(&a, filters)).await?;
    if let Some(c) = &chosen {
        app.state::<Access>().allow_read(&c.path);
    }
    Ok(chosen)
}

// Picks a file to insert (picture, media, sources): it may be read once, it is not remembered.
#[tauri::command]
async fn file_pick<R: Runtime>(app: AppHandle<R>, filters: Option<Vec<Filter>>) -> Result<Option<Chosen>> {
    let a = app.clone();
    let chosen = blocking(move || files::open_dialog(&a, filters)).await?;
    if let Some(c) = &chosen {
        app.state::<Access>().allow_pick(&c.path);
    }
    Ok(chosen)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReadArgs {
    path: String,
    #[serde(default)]
    picked: bool,
}

#[tauri::command]
async fn file_read<R: Runtime>(app: AppHandle<R>, args: ReadArgs) -> Result<Response> {
    let path = files::normalize(&args.path);
    let access = app.state::<Access>();
    let shared = app.state::<Shared>();
    let allowed = if args.picked {
        access.take_pick(&path)
    } else {
        access.may_read(&path) || shared.with(|s| s.recent().contains(&path))
    };
    if !allowed {
        return Err("Access denied".into());
    }
    let a = app.clone();
    let p = path.clone();
    let data = blocking(move || files::read(&a, &p)).await??;
    if !args.picked {
        // the user opened it, so "Save" may write it back
        access.allow_write(&path);
        shared.with(|s| s.add_recent(&path));
    }
    Ok(Response::new(data))
}

#[tauri::command]
async fn file_save_dialog<R: Runtime>(
    app: AppHandle<R>,
    default_path: Option<String>,
    filters: Option<Vec<Filter>>,
) -> Result<Option<String>> {
    let a = app.clone();
    let path = blocking(move || files::save_dialog(&a, default_path, filters)).await?;
    if let Some(p) = &path {
        app.state::<Access>().allow_write(p);
    }
    Ok(path)
}

fn header(request: &Request<'_>, name: &str) -> Option<String> {
    let value = request.headers().get(name)?.to_str().ok()?;
    Some(percent_encoding::percent_decode_str(value).decode_utf8_lossy().into_owned())
}

// The content is sent as raw bytes; the path (URL-encoded) and "remember" as headers.
#[tauri::command]
async fn file_write<R: Runtime>(app: AppHandle<R>, request: Request<'_>) -> Result<bool> {
    let path = files::normalize(&header(&request, "x-path").ok_or("No path")?);
    let remember = header(&request, "x-remember").as_deref() != Some("0");
    if !app.state::<Access>().may_write(&path) {
        return Err("Access denied".into());
    }
    let data = match request.body() {
        InvokeBody::Raw(bytes) => bytes.clone(),
        InvokeBody::Json(Value::String(s)) => s.clone().into_bytes(),
        _ => return Err("Invalid data".into()),
    };
    let a = app.clone();
    let p = path.clone();
    blocking(move || files::write(&a, &p, &data)).await??;
    if remember {
        app.state::<Shared>().with(|s| s.add_recent(&path));
    }
    Ok(true)
}

// ---------------------------------------------------------------------------
// PDF and printing
// ---------------------------------------------------------------------------

#[tauri::command]
async fn pdf_export<R: Runtime>(
    app: AppHandle<R>,
    html: String,
    path: String,
    options: Option<pdf::export::ExportOptions>,
) -> Result<bool> {
    let path = files::normalize(&path);
    if !app.state::<Access>().may_write(&path) {
        return Err("Access denied".into());
    }
    let a = app.clone();
    blocking(move || printing::export_pdf(&a, html, &path, options.as_ref())).await??;
    Ok(true)
}

#[tauri::command]
async fn print_document<R: Runtime>(app: AppHandle<R>, html: String) -> Result<printing::PrintResult> {
    let a = app.clone();
    blocking(move || printing::print(&a, html)).await?
}

// ---------------------------------------------------------------------------
// System
// ---------------------------------------------------------------------------

// ---- recording audio (recorder.rs; desktop only, the page records itself on mobile) ----

#[cfg(desktop)]
type AudioRecorder = recorder::Recorder;
#[cfg(not(desktop))]
#[derive(Default)]
struct AudioRecorder;

#[tauri::command]
async fn audio_record_start<R: Runtime>(app: AppHandle<R>) -> Result<()> {
    #[cfg(desktop)]
    let result = blocking(move || app.state::<AudioRecorder>().start()).await?;
    #[cfg(not(desktop))]
    let result = {
        let _ = app;
        Err("unsupported".into())
    };
    result
}

#[tauri::command]
fn audio_record_level<R: Runtime>(app: AppHandle<R>) -> serde_json::Value {
    #[cfg(desktop)]
    let level = serde_json::to_value(app.state::<AudioRecorder>().level()).unwrap_or_default();
    #[cfg(not(desktop))]
    let level = {
        let _ = app;
        serde_json::json!({ "level": 0, "seconds": 0, "recording": false, "full": false })
    };
    level
}

#[tauri::command]
async fn audio_record_stop<R: Runtime>(app: AppHandle<R>) -> Result<Response> {
    #[cfg(desktop)]
    let data = blocking(move || app.state::<AudioRecorder>().stop()).await?;
    #[cfg(not(desktop))]
    let data = {
        let _ = app;
        Vec::new()
    };
    Ok(Response::new(data))
}

#[tauri::command]
fn open_external<R: Runtime>(app: AppHandle<R>, url: String) {
    let Ok(parsed) = tauri::Url::parse(&url) else { return };
    if matches!(parsed.scheme(), "http" | "https" | "mailto") {
        let _ = app.opener().open_url(parsed.as_str(), None::<&str>);
    }
}

#[tauri::command]
fn window_title<R: Runtime>(window: WebviewWindow<R>, title: String, modified: bool) {
    let _ = window.set_title(&title);
    #[cfg(target_os = "macos")]
    set_document_edited(&window, modified);
    let _ = modified;
}

#[cfg(target_os = "macos")]
fn set_document_edited<R: Runtime>(window: &WebviewWindow<R>, modified: bool) {
    if let Ok(ptr) = window.ns_window() {
        let ptr = ptr as usize;
        let _ = window.run_on_main_thread(move || unsafe {
            let ns: &objc2::runtime::AnyObject = &*(ptr as *const objc2::runtime::AnyObject);
            let _: () = objc2::msg_send![ns, setDocumentEdited: modified];
        });
    }
}

#[tauri::command]
fn window_close_confirmed<R: Runtime>(window: WebviewWindow<R>, shared: State<'_, Shared>) {
    shared.close_confirmed.store(true, Ordering::SeqCst);
    let _ = window.close();
}

// "Quit" in the program: the same as closing the window (the page asks about unsaved changes).
#[tauri::command]
fn window_request_close<R: Runtime>(window: WebviewWindow<R>) {
    let _ = window.close();
}

#[tauri::command]
fn spell_languages(spelling: State<'_, Arc<Spelling>>) -> Vec<String> {
    spelling.languages()
}

#[tauri::command]
async fn spell_check(spelling: State<'_, Arc<Spelling>>, langs: Vec<String>, words: Vec<String>) -> Result<Vec<bool>> {
    let s = Arc::clone(&spelling);
    blocking(move || s.check(&langs, &words)).await
}

#[tauri::command]
async fn spell_suggest(spelling: State<'_, Arc<Spelling>>, langs: Vec<String>, word: String) -> Result<Vec<String>> {
    let s = Arc::clone(&spelling);
    blocking(move || s.suggest(&langs, &word)).await
}

#[tauri::command]
fn spell_add(spelling: State<'_, Arc<Spelling>>, word: String) {
    spelling.add(&word);
}

#[tauri::command]
fn thesaurus_languages(thesaurus: State<'_, Arc<Thesaurus>>) -> Vec<String> {
    thesaurus.languages()
}

#[tauri::command]
async fn thesaurus_lookup(thesaurus: State<'_, Arc<Thesaurus>>, lang: String, word: String) -> Result<thesaurus::Lookup> {
    let t = Arc::clone(&thesaurus);
    blocking(move || t.lookup(&lang, &word)).await
}

#[tauri::command]
async fn font_families() -> Result<Vec<String>> {
    blocking(fonts::families).await
}

#[tauri::command]
async fn clipboard_read() -> Result<clipboard::Content> {
    blocking(clipboard::read).await
}

// ---------------------------------------------------------------------------
// Main window
// ---------------------------------------------------------------------------

#[cfg(desktop)]
#[derive(Serialize, Deserialize, Clone, Copy)]
struct Bounds {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    #[serde(default)]
    maximized: bool,
}

fn create_main_window<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<WebviewWindow<R>> {
    let builder = tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::App("index.html".into()))
        .disable_drag_drop_handler();
    #[cfg(desktop)]
    let builder = {
        let bounds: Option<Bounds> = app
            .state::<Shared>()
            .with(|s| s.values.get("window").cloned())
            .and_then(|v| serde_json::from_value(v).ok());
        let mut b = builder
            .title("AUTEVICO Bureau Words")
            .min_inner_size(640.0, 420.0)
            .inner_size(1280.0, 860.0)
            .visible(false);
        if let Some(bounds) = bounds.filter(|b| b.width >= 400 && b.height >= 300) {
            b = b.inner_size(bounds.width as f64, bounds.height as f64).position(bounds.x as f64, bounds.y as f64);
            if bounds.maximized {
                b = b.maximized(true);
            }
        } else {
            b = b.center();
        }
        b
    };
    let window = builder.build()?;
    #[cfg(desktop)]
    {
        let _ = window.show();
    }
    Ok(window)
}

#[cfg(desktop)]
fn save_bounds<R: Runtime>(window: &tauri::Window<R>) {
    let maximized = window.is_maximized().unwrap_or(false);
    let factor = window.scale_factor().unwrap_or(1.0);
    let shared = window.state::<Shared>();
    let previous: Option<Bounds> = shared.with(|s| s.values.get("window").cloned()).and_then(|v| serde_json::from_value(v).ok());
    let bounds = if maximized {
        previous.map(|b| Bounds { maximized: true, ..b })
    } else {
        match (window.outer_position(), window.inner_size()) {
            (Ok(p), Ok(s)) => {
                let p = p.to_logical::<f64>(factor);
                let s = s.to_logical::<f64>(factor);
                Some(Bounds { x: p.x as i32, y: p.y as i32, width: s.width as u32, height: s.height as u32, maximized: false })
            }
            _ => None,
        }
    };
    if let Some(b) = bounds {
        shared.with(|s| {
            s.values.insert("window".into(), serde_json::to_value(b).unwrap_or(Value::Null));
            s.save();
        });
    }
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = {
        builder.plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let paths: Vec<String> = argv
                .iter()
                .skip(1)
                .filter(|a| !a.starts_with('-'))
                .map(|a| {
                    let p = std::path::Path::new(a);
                    if p.is_absolute() { p.to_path_buf() } else { std::path::Path::new(&cwd).join(p) }
                })
                .filter(|p| p.is_file())
                .map(|p| files::normalize(&p.to_string_lossy()))
                .collect();
            open_paths(app, paths);
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
    };
    // printing on Android (Kotlin, printing/android.rs)
    #[cfg(target_os = "android")]
    let builder = builder.plugin(printing::android_plugin());
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .manage(Shared::default())
        .manage(Access::default())
        .manage(printing::PrintStore::default())
        .manage(AudioRecorder::default())
        .register_asynchronous_uri_scheme_protocol(printing::SCHEME, |ctx, request, responder| {
            responder.respond(printing::protocol(ctx, request));
        })
        .setup(|app| {
            let handle = app.handle();
            let config_dir = handle.path().app_config_dir().ok();
            let data_dir = handle.path().app_data_dir().ok();
            let resource_dir = handle.path().resource_dir().ok();
            *handle.state::<Shared>().settings.lock().unwrap() =
                Some(Settings::load(config_dir.map(|d| d.join("settings.json"))));
            let folders = spell::dictionary_folders(resource_dir, data_dir.clone());
            handle.manage(Arc::new(Spelling::new(&folders, data_dir.map(|d| d.join("words.dic")))));
            handle.manage(Arc::new(Thesaurus::new(&folders)));
            fonts::preload();
            #[cfg(desktop)]
            {
                let args: Vec<String> = std::env::args().collect();
                open_paths(handle, files::files_from_args(&args));
            }
            create_main_window(handle)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                let shared = window.state::<Shared>();
                #[cfg(desktop)]
                save_bounds(window);
                // the page asks about unsaved changes first, then confirms
                if shared.ready.load(Ordering::SeqCst) && !shared.close_confirmed.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.emit_to("main", "close-requested", ());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            app_ready,
            settings_get,
            settings_set,
            recent_list,
            recent_clear,
            file_open_dialog,
            file_pick,
            file_read,
            file_save_dialog,
            file_write,
            pdf_export,
            pdfview::pdf_open,
            pdfview::pdf_close,
            pdfview::pdf_info,
            pdfview::pdf_render,
            pdfview::pdf_page_png,
            pdfview::pdf_page,
            pdfview::pdf_edit,
            pdfview::pdf_insert_image,
            pdfview::pdf_save,
            pdfview::pdf_saved,
            pdfview::pdf_convert,
            pdfview::pdf_to_html,
            pdfview::pdf_check,
            print_document,
            open_external,
            audio_record_start,
            audio_record_level,
            audio_record_stop,
            window_title,
            window_close_confirmed,
            window_request_close,
            spell_languages,
            spell_check,
            spell_suggest,
            spell_add,
            thesaurus_languages,
            thesaurus_lookup,
            font_families,
            clipboard_read,
            speech::speech_info,
            speech::speech_speak,
            speech::speech_stop,
            speech::speech_speaking,
            speech::dictation_toggle,
        ])
        .build(tauri::generate_context!())
        .expect("error while starting AUTEVICO Bureau Words")
        .run(|app, event| {
            #[cfg(any(target_os = "macos", target_os = "ios"))]
            if let RunEvent::Opened { urls } = &event {
                let paths = urls
                    .iter()
                    .map(|u| match u.to_file_path() {
                        Ok(p) if cfg!(target_os = "macos") => files::normalize(&p.to_string_lossy()),
                        _ => u.to_string(),
                    })
                    .collect();
                open_paths(app, paths);
            }
            let _ = (app, &event);
            #[allow(clippy::needless_return)]
            if let RunEvent::ExitRequested { .. } = event {
                return;
            }
        });
}
