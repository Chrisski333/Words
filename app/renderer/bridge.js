// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// The bridge between the page and the program (Rust, src-tauri). Only these functions are
// available to the page (window.ws); the program checks every path against the files that the
// user chose. Binary data is sent and received as raw bytes.

// Script errors of the page, collected for the UI test (test/ui/run.mjs).
window.__errs = [];
window.addEventListener('error', (e) => window.__errs.push(`${e.message} ${e.filename}:${e.lineno}`));
window.addEventListener('unhandledrejection', (e) => window.__errs.push(`unhandled: ${e.reason?.stack || e.reason}`));
(() => {
  'use strict';

  const tauri = window.__TAURI__;
  const invoke = (cmd, args, options) => tauri.core.invoke(cmd, args, options);

  function on(event, callback) {
    let stop = null;
    let stopped = false;
    tauri.event.listen(event, (e) => callback(e.payload)).then((unlisten) => {
      if (stopped) unlisten();
      else stop = unlisten;
    });
    return () => {
      stopped = true;
      if (stop) stop();
    };
  }

  // The name of a file from its path or URI (content:// on Android, file:// on iOS).
  function fileName(path) {
    let p = String(path);
    try {
      if (/^[a-z]+:\/\//i.test(p)) p = decodeURIComponent(p);
    } catch {
      // keep the path as it is
    }
    p = p.replace(/[\\/]+$/, '');
    const name = p.split(/[\\/:]/).pop();
    return name || 'document';
  }

  async function read(path, picked) {
    const buffer = await invoke('file_read', { args: { path, picked: !!picked } });
    return new Uint8Array(buffer);
  }

  function bytes(data) {
    if (typeof data === 'string') return new TextEncoder().encode(data);
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    throw new Error('Invalid data');
  }

  window.ws = Object.freeze({
    info: () => invoke('app_info'),
    ready: () => invoke('app_ready'),
    getSettings: () => invoke('settings_get'),
    setSettings: (patch) => invoke('settings_set', { patch: patch && typeof patch === 'object' ? patch : {} }),
    recent: () => invoke('recent_list'),
    clearRecent: () => invoke('recent_clear'),

    // Asks for a document and reads it: {path, name, data} or null.
    async openDialog(filters) {
      const chosen = await invoke('file_open_dialog', { filters: Array.isArray(filters) ? filters : null });
      if (!chosen) return null;
      return { path: chosen.path, name: chosen.name || fileName(chosen.path), data: await read(chosen.path, false) };
    },
    // Picks a file to insert (pictures, media, sources): {name, data} or null.
    async pickFile(filters) {
      const chosen = await invoke('file_pick', { filters: Array.isArray(filters) ? filters : null });
      if (!chosen) return null;
      return { name: chosen.name || fileName(chosen.path), data: await read(chosen.path, true) };
    },
    async readFile(path) {
      const p = String(path);
      return { path: p, name: fileName(p), data: await read(p, false) };
    },
    saveDialog: (defaultPath, filters) =>
      invoke('file_save_dialog', {
        defaultPath: typeof defaultPath === 'string' ? defaultPath : null,
        filters: Array.isArray(filters) ? filters : null,
      }),
    writeFile: (path, data, remember) =>
      invoke('file_write', bytes(data), {
        headers: { 'x-path': encodeURIComponent(String(path)), 'x-remember': remember === false ? '0' : '1' },
      }),

    exportPdf: (html, path) => invoke('pdf_export', { html: String(html), path: String(path) }),
    print: (html) => invoke('print_document', { html: String(html) }),
    openExternal: (url) => invoke('open_external', { url: String(url) }),

    spellLanguages: () => invoke('spell_languages'),
    spellCheck: (langs, words) => invoke('spell_check', { langs, words }),
    spellSuggest: (langs, word) => invoke('spell_suggest', { langs, word: String(word) }),
    spellAdd: (word) => invoke('spell_add', { word: String(word) }),
    fontFamilies: () => invoke('font_families'),
    readClipboard: () => invoke('clipboard_read'),

    setTitle: (title, modified) => invoke('window_title', { title: String(title), modified: !!modified }),
    confirmClose: () => invoke('window_close_confirmed'),
    quit: () => invoke('window_request_close'),
    onOpenPath: (callback) => on('open-path', callback),
    onCloseRequested: (callback) => on('close-requested', callback),
  });
})();
