// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Access to files. The page can only read files that the user chose (open dialog, recent
// list, command line, "open with") and write files that the user chose in a save dialog or
// opened before. Paths are strings: a path of the file system on desktop systems, or a URI
// (content://, file://) that the system file picker returns on Android and iOS.

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_dialog::{DialogExt, FilePath};
use tauri_plugin_fs::{FsExt, OpenOptions};

pub const MAX_FILE_SIZE: u64 = 64 * 1024 * 1024; // 64 MiB, as before
pub const MAX_WRITE_SIZE: usize = 4 * MAX_FILE_SIZE as usize;

#[derive(Default)]
pub struct Access {
    read: Mutex<HashSet<String>>,
    write: Mutex<HashSet<String>>,
    picked: Mutex<HashSet<String>>,
}

impl Access {
    pub fn allow_read(&self, path: &str) {
        self.read.lock().unwrap().insert(path.to_string());
    }

    pub fn allow_write(&self, path: &str) {
        self.write.lock().unwrap().insert(path.to_string());
        self.allow_read(path);
    }

    pub fn allow_pick(&self, path: &str) {
        self.picked.lock().unwrap().insert(path.to_string());
    }

    pub fn may_read(&self, path: &str) -> bool {
        self.read.lock().unwrap().contains(path)
    }

    pub fn may_write(&self, path: &str) -> bool {
        self.write.lock().unwrap().contains(path)
    }

    // A picked file (a picture to insert, a source list) may be read once.
    pub fn take_pick(&self, path: &str) -> bool {
        self.picked.lock().unwrap().remove(path)
    }
}

#[derive(Deserialize, Clone)]
pub struct Filter {
    pub name: String,
    pub extensions: Vec<String>,
}

#[derive(Serialize)]
pub struct Chosen {
    pub path: String,
    pub name: String,
}

// The normal form of a path: absolute on desktop systems, the URI as it is otherwise.
pub fn normalize(path: &str) -> String {
    if is_uri(path) {
        return path.to_string();
    }
    let p = Path::new(path);
    let absolute = std::path::absolute(p).unwrap_or_else(|_| p.to_path_buf());
    absolute.to_string_lossy().into_owned()
}

fn is_uri(path: &str) -> bool {
    path.starts_with("content://") || path.starts_with("file://") || path.starts_with("asset://")
}

pub fn file_path_string(fp: &FilePath) -> String {
    match fp {
        FilePath::Path(p) => normalize(&p.to_string_lossy()),
        FilePath::Url(u) => {
            if u.scheme() == "file" {
                if let Ok(p) = u.to_file_path() {
                    if !cfg!(target_os = "ios") {
                        return normalize(&p.to_string_lossy());
                    }
                }
            }
            u.to_string()
        }
    }
}

fn to_file_path(path: &str) -> FilePath {
    if is_uri(path) {
        FilePath::from_str(path).unwrap_or_else(|_| FilePath::Path(PathBuf::from(path)))
    } else {
        FilePath::Path(PathBuf::from(path))
    }
}

// The name of a file for the title bar (the last part of a path or URI).
pub fn display_name(path: &str) -> String {
    let decoded = percent_encoding::percent_decode_str(path).decode_utf8_lossy().into_owned();
    let trimmed = decoded.trim_end_matches(['/', '\\']);
    let name = trimmed.rsplit(['/', '\\', ':']).next().unwrap_or(trimmed);
    if name.is_empty() { "document".into() } else { name.to_string() }
}

fn dialog_with_filters<R: Runtime>(app: &AppHandle<R>, filters: &Option<Vec<Filter>>) -> tauri_plugin_dialog::FileDialogBuilder<R> {
    let mut builder = app.dialog().file();
    if let Some(window) = app.get_webview_window("main") {
        #[cfg(desktop)]
        {
            builder = builder.set_parent(&window);
        }
        let _ = window;
    }
    for f in filters.iter().flatten().take(30) {
        let exts: Vec<&str> = f.extensions.iter().map(|s| s.as_str()).filter(|e| !e.is_empty() && *e != "*").collect();
        if !exts.is_empty() {
            builder = builder.add_filter(&f.name, &exts);
        }
    }
    builder
}

pub fn open_dialog<R: Runtime>(app: &AppHandle<R>, filters: Option<Vec<Filter>>) -> Option<Chosen> {
    let fp = dialog_with_filters(app, &filters).blocking_pick_file()?;
    let path = file_path_string(&fp);
    Some(Chosen { name: display_name(&path), path })
}

pub fn save_dialog<R: Runtime>(app: &AppHandle<R>, default: Option<String>, filters: Option<Vec<Filter>>) -> Option<String> {
    let mut builder = dialog_with_filters(app, &filters);
    if let Some(default) = default.filter(|d| !d.is_empty()) {
        if is_uri(&default) {
            builder = builder.set_file_name(display_name(&default));
        } else {
            let p = PathBuf::from(&default);
            match (p.parent(), p.file_name()) {
                (Some(dir), Some(name)) if !dir.as_os_str().is_empty() && dir.is_dir() => {
                    builder = builder.set_directory(dir).set_file_name(name.to_string_lossy());
                }
                _ => builder = builder.set_file_name(display_name(&default)),
            }
        }
    }
    let fp = builder.blocking_save_file()?;
    Some(file_path_string(&fp))
}

pub fn read<R: Runtime>(app: &AppHandle<R>, path: &str) -> Result<Vec<u8>, String> {
    if !is_uri(path) {
        let meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
        if !meta.is_file() {
            return Err("Not a file".into());
        }
        if meta.len() > MAX_FILE_SIZE {
            return Err("TOO_LARGE".into());
        }
    }
    let file = app.fs().open(to_file_path(path), OpenOptions::new().read(true).clone()).map_err(|e| e.to_string())?;
    let mut data = Vec::new();
    file.take(MAX_FILE_SIZE + 1).read_to_end(&mut data).map_err(|e| e.to_string())?;
    if data.len() as u64 > MAX_FILE_SIZE {
        return Err("TOO_LARGE".into());
    }
    Ok(data)
}

// Writes a file. On desktop systems atomically: a temporary file next to the target, then a rename.
pub fn write<R: Runtime>(app: &AppHandle<R>, path: &str, data: &[u8]) -> Result<(), String> {
    if data.len() > MAX_WRITE_SIZE {
        return Err("TOO_LARGE".into());
    }
    if !is_uri(path) {
        return write_atomic(Path::new(path), data).map_err(|e| e.to_string());
    }
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    let mut file = app.fs().open(to_file_path(path), options).map_err(|e| e.to_string())?;
    file.write_all(data).map_err(|e| e.to_string())?;
    file.flush().map_err(|e| e.to_string())
}

pub fn write_atomic(full: &Path, data: &[u8]) -> std::io::Result<()> {
    let dir = full.parent().unwrap_or(Path::new("."));
    let name = full.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let tmp = dir.join(format!(".{name}.{}.tmp", std::process::id()));
    std::fs::write(&tmp, data)?;
    if let Err(err) = std::fs::rename(&tmp, full) {
        let _ = std::fs::remove_file(&tmp);
        return Err(err);
    }
    Ok(())
}

// The documents among the arguments of the command line (the program itself and options are not).
#[cfg(desktop)]
pub fn files_from_args(args: &[String]) -> Vec<String> {
    args.iter()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .filter(|a| Path::new(a).is_file())
        .map(|a| normalize(a))
        .collect()
}
