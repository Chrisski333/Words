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

    exportPdf: (html, path, options) => invoke('pdf_export', { html: String(html), path: String(path), options: options || null }),

    // PDF view (src-tauri/src/pdfview.rs). A document stays open in the program by its id.
    pdfOpen: (data, password) =>
      invoke('pdf_open', bytes(data), { headers: { 'x-password': encodeURIComponent(String(password || '')) } }),
    pdfClose: (id) => invoke('pdf_close', { id }),
    pdfInfo: (id) => invoke('pdf_info', { id }),
    // A page as ImageData at a scale (pixels per point).
    async pdfRender(id, page, scale, printing) {
      const buffer = await invoke('pdf_render', { id, page, scale, printing: !!printing });
      const view = new DataView(buffer);
      const width = view.getUint32(0, true);
      const height = view.getUint32(4, true);
      return new ImageData(new Uint8ClampedArray(buffer, 8, width * height * 4), width, height);
    },
    pdfPagePng: async (id, page, scale) => new Uint8Array(await invoke('pdf_page_png', { id, page, scale })),
    pdfPage: (id, page) => invoke('pdf_page', { id, page }),
    pdfEdit: (id, edit) => invoke('pdf_edit', { id, edit }),
    pdfInsertImage: (id, page, rect, data) =>
      invoke('pdf_insert_image', bytes(data), { headers: { 'x-id': String(id), 'x-page': String(page), 'x-rect': rect.join(',') } }),
    pdfSave: async (id, mode, version) => new Uint8Array(await invoke('pdf_save', { id, mode, version: version || null })),
    pdfConvert: async (id, version, pdfa) => new Uint8Array(await invoke('pdf_convert', { id, version: version || '', pdfa: pdfa || '' })),
    pdfSaved: (id) => invoke('pdf_saved', { id }),
    pdfToHtml: (id) => invoke('pdf_to_html', { id }),
    pdfCheck: (id, level) => invoke('pdf_check', { id, level: level || null }),
    print: (html) => invoke('print_document', { html: String(html) }),
    openExternal: (url) => invoke('open_external', { url: String(url) }),
    audioRecordStart: () => invoke('audio_record_start'),
    audioRecordLevel: () => invoke('audio_record_level'),
    audioRecordStop: async () => new Uint8Array(await invoke('audio_record_stop')),

    spellLanguages: () => invoke('spell_languages'),
    spellCheck: (langs, words) => invoke('spell_check', { langs, words }),
    spellSuggest: (langs, word) => invoke('spell_suggest', { langs, word: String(word) }),
    spellAdd: (word) => invoke('spell_add', { word: String(word) }),
    thesaurusLanguages: () => invoke('thesaurus_languages'),
    thesaurusLookup: (lang, word) => invoke('thesaurus_lookup', { lang: String(lang), word: String(word) }),
    fontFamilies: () => invoke('font_families'),
    readClipboard: () => invoke('clipboard_read'),
    speechInfo: () => invoke('speech_info'),
    speak: (text, lang) => invoke('speech_speak', { text: String(text), lang: String(lang || '') }),
    stopSpeaking: () => invoke('speech_stop'),
    speaking: () => invoke('speech_speaking'),
    dictate: () => invoke('dictation_toggle'),

    setTitle: (title, modified) => invoke('window_title', { title: String(title), modified: !!modified }),
    confirmClose: () => invoke('window_close_confirmed'),
    quit: () => invoke('window_request_close'),
    onOpenPath: (callback) => on('open-path', callback),
    onCloseRequested: (callback) => on('close-requested', callback),
  });
})();
