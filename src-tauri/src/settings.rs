// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// The settings: a JSON object in the configuration folder of the user ("settings.json"),
// written atomically. "recent" (the recently used files) and "window" (position and size of
// the main window) are kept by the program itself; the page may change every other key.

use serde_json::{Map, Value};
use std::path::PathBuf;

pub const MAX_RECENT: usize = 10;

pub struct Settings {
    file: Option<PathBuf>,
    pub values: Map<String, Value>,
}

impl Settings {
    pub fn load(file: Option<PathBuf>) -> Self {
        let mut values = file
            .as_ref()
            .and_then(|f| std::fs::read_to_string(f).ok())
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .and_then(|v| match v {
                Value::Object(m) => Some(m),
                _ => None,
            })
            .unwrap_or_default();
        let recent: Vec<Value> = match values.get("recent") {
            Some(Value::Array(a)) => a.iter().filter(|v| v.is_string()).take(MAX_RECENT).cloned().collect(),
            _ => Vec::new(),
        };
        values.insert("recent".into(), Value::Array(recent));
        Settings { file, values }
    }

    pub fn save(&self) {
        let Some(file) = &self.file else { return };
        let result = (|| -> std::io::Result<()> {
            if let Some(dir) = file.parent() {
                std::fs::create_dir_all(dir)?;
            }
            let tmp = file.with_extension("json.tmp");
            std::fs::write(&tmp, serde_json::to_string_pretty(&self.values).unwrap_or_default())?;
            std::fs::rename(&tmp, file)
        })();
        if let Err(err) = result {
            eprintln!("Cannot save settings: {err}");
        }
    }

    pub fn recent(&self) -> Vec<String> {
        match self.values.get("recent") {
            Some(Value::Array(a)) => a.iter().filter_map(|v| v.as_str().map(String::from)).collect(),
            _ => Vec::new(),
        }
    }

    pub fn add_recent(&mut self, path: &str) {
        let mut list: Vec<String> = self.recent().into_iter().filter(|p| p != path).collect();
        list.insert(0, path.to_string());
        list.truncate(MAX_RECENT);
        self.values.insert("recent".into(), Value::Array(list.into_iter().map(Value::String).collect()));
        self.save();
    }

    pub fn clear_recent(&mut self) {
        self.values.insert("recent".into(), Value::Array(Vec::new()));
        self.save();
    }

    // Applies the changes of the page; "recent" and "window" are not the page's business.
    pub fn patch(&mut self, patch: Map<String, Value>) {
        for (key, value) in patch {
            if key == "recent" || key == "window" {
                continue;
            }
            self.values.insert(key, value);
        }
        self.save();
    }
}
