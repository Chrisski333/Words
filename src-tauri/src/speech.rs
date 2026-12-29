// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Speech: reading aloud with a speech program of the system and starting the dictation of the
// system.
//
// Reading aloud normally uses the speech output of the web view (speechSynthesis). WebKitGTK
// (Linux) often has no voices; then the text goes to speech-dispatcher (spd-say), espeak-ng or
// espeak, whichever is installed.
//
// Dictation types into the editor through the system:
// - Windows: voice typing (Windows key + H),
// - macOS: the dictation of the system (startDictation:),
// - Linux: nerd-dictation (offline, with a VOSK model) if it is installed,
// - Android, iOS: the microphone key of the on-screen keyboard (nothing to start here).

use serde::Serialize;
#[cfg(target_os = "linux")]
use std::process::{Child, Command, Stdio};
#[cfg(target_os = "linux")]
use std::sync::Mutex;
use tauri::{AppHandle, Runtime};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechInfo {
    /// The speech program for reading aloud ("" if none).
    pub engine: String,
    /// How dictation works here: "windows", "macos", "nerd-dictation", "keyboard" or "".
    pub dictation: String,
}

#[cfg(target_os = "linux")]
static SPEAKING: Mutex<Option<(String, Child)>> = Mutex::new(None);
#[cfg(target_os = "linux")]
static DICTATING: Mutex<Option<Child>> = Mutex::new(None);

/// A program in the search path.
#[cfg(target_os = "linux")]
fn find(program: &str) -> bool {
    std::env::var_os("PATH")
        .map(|paths| std::env::split_paths(&paths).any(|dir| dir.join(program).is_file()))
        .unwrap_or(false)
}

#[cfg(target_os = "linux")]
fn engine() -> Option<&'static str> {
    ["spd-say", "espeak-ng", "espeak"].into_iter().find(|p| find(p))
}

#[tauri::command]
pub fn speech_info() -> SpeechInfo {
    #[cfg(target_os = "linux")]
    {
        SpeechInfo {
            engine: engine().unwrap_or_default().into(),
            dictation: if find("nerd-dictation") { "nerd-dictation".into() } else { String::new() },
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        let dictation = if cfg!(windows) {
            "windows"
        } else if cfg!(target_os = "macos") {
            "macos"
        } else if cfg!(mobile) {
            "keyboard"
        } else {
            ""
        };
        SpeechInfo { engine: String::new(), dictation: dictation.into() }
    }
}

/// The language for the speech programs: "de", "en", "pt" ...
#[cfg(target_os = "linux")]
fn voice(lang: &str) -> String {
    let primary: String = lang.split(['-', '_']).next().unwrap_or("").chars().filter(|c| c.is_ascii_alphabetic()).take(3).collect();
    if primary.is_empty() {
        "en".into()
    } else {
        primary.to_ascii_lowercase()
    }
}

#[tauri::command]
pub fn speech_speak(text: String, lang: String) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        speech_stop();
        let program = engine().ok_or("no speech program")?;
        let text: String = text.chars().take(32000).collect();
        let voice = voice(&lang);
        let mut command = Command::new(program);
        match program {
            // spd-say: the text as an argument (it ends with --), waits until it has been spoken
            "spd-say" => command.args(["--wait", "--language", &voice, "--"]).arg(&text),
            // espeak: the text from standard input
            _ => command.args(["-v", &voice]),
        };
        command.stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null());
        let mut child = command.spawn().map_err(|e| e.to_string())?;
        if program != "spd-say" {
            if let Some(mut stdin) = child.stdin.take() {
                use std::io::Write;
                std::thread::spawn(move || {
                    let _ = stdin.write_all(text.as_bytes());
                });
            }
        }
        *SPEAKING.lock().unwrap() = Some((program.into(), child));
        Ok(())
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (text, lang);
        Err("no speech program".into())
    }
}

#[tauri::command]
pub fn speech_stop() {
    #[cfg(target_os = "linux")]
    if let Some((program, mut child)) = SPEAKING.lock().unwrap().take() {
        let _ = child.kill();
        let _ = child.wait();
        if program == "spd-say" {
            // the message is spoken by the speech-dispatcher service: cancel it there
            let _ = Command::new("spd-say").arg("--cancel").stdout(Stdio::null()).stderr(Stdio::null()).status();
        }
    }
}

#[tauri::command]
pub fn speech_speaking() -> bool {
    #[cfg(target_os = "linux")]
    {
        let mut speaking = SPEAKING.lock().unwrap();
        let running = speaking.as_mut().is_some_and(|(_, child)| matches!(child.try_wait(), Ok(None)));
        if !running {
            *speaking = None;
        }
        running
    }
    #[cfg(not(target_os = "linux"))]
    false
}

/// Starts (or ends) the dictation of the system. Returns whether dictation runs now as far as the
/// program knows (Windows and macOS show and end their own dictation).
#[tauri::command]
pub fn dictation_toggle<R: Runtime>(app: AppHandle<R>) -> Result<bool, String> {
    #[cfg(windows)]
    {
        let _ = app;
        windows_voice_typing()?;
        Ok(true)
    }
    #[cfg(target_os = "macos")]
    {
        app.run_on_main_thread(|| unsafe {
            use objc2::runtime::AnyObject;
            use objc2::{class, msg_send, sel};
            let ns_app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            if !ns_app.is_null() {
                let none: *const AnyObject = std::ptr::null();
                let _: bool = msg_send![ns_app, sendAction: sel!(startDictation:), to: none, from: none];
            }
        })
        .map_err(|e| e.to_string())?;
        Ok(true)
    }
    #[cfg(target_os = "linux")]
    {
        let _ = app;
        let mut dictating = DICTATING.lock().unwrap();
        if let Some(mut child) = dictating.take() {
            if matches!(child.try_wait(), Ok(None)) {
                // ends the dictation and types the rest
                let _ = Command::new("nerd-dictation").arg("end").stdout(Stdio::null()).stderr(Stdio::null()).status();
                let _ = child.wait();
                return Ok(false);
            }
        }
        if !find("nerd-dictation") {
            return Err("nerd-dictation".into());
        }
        let child = Command::new("nerd-dictation")
            .args(["begin", "--full-sentence", "--punctuate-from-previous-timeout=2"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        *dictating = Some(child);
        Ok(true)
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        let _ = app;
        Err("keyboard".into())
    }
}

// Windows key + H: opens voice typing, which types into the focused field (the editor).
#[cfg(windows)]
fn windows_voice_typing() -> Result<(), String> {
    use windows::Win32::UI::Input::KeyboardAndMouse::{SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP, VIRTUAL_KEY, VK_H, VK_LWIN};
    let key = |vk: VIRTUAL_KEY, up: bool| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT { wVk: vk, wScan: 0, dwFlags: if up { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) }, time: 0, dwExtraInfo: 0 },
        },
    };
    let inputs = [key(VK_LWIN, false), key(VK_H, false), key(VK_H, true), key(VK_LWIN, true)];
    let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
    if sent as usize == inputs.len() {
        Ok(())
    } else {
        Err("SendInput".into())
    }
}
