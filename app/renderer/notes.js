// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Footnotes and endnotes. A note is marked in the text by a small element
//   <sup class="ws-note" data-kind="foot|end" data-note="<p>text of the note</p>" contenteditable="false">
// The text of the note travels with its mark: undo, copy and paste, and deleting the mark
// need no extra bookkeeping. The marks are numbered in the order of the text by noteLabels()
// (the layout writes the labels to data-label, which is not saved); a mark with data-custom shows
// that text instead and is not counted (Word's custom marks). Footnotes stand at the bottom of the
// page of their mark or below the text on it, endnotes after the end of the text (pages.js); both
// are edited there.
//
// The note options of a document (noteFormats): the number format of each kind (foot, end), the
// first numbers (footStart, endStart), footRestart ('continuous', or 'page': the footnotes start
// again on each page), footPos ('page': bottom of the page, 'text': below the text) and the
// separator line above the footnotes (ruleLength in % of the text width, ruleWidth in pt,
// ruleColor).

import { formatNumber } from './numbering.js';

export const NOTE_FORMATS = ['arabic', 'roman', 'lowerRoman', 'lower', 'upper', 'symbols'];

export function defaultNoteFormats() {
  return { foot: 'arabic', end: 'roman', footStart: 1, endStart: 1, footRestart: 'continuous', footPos: 'page', endPos: 'document', ruleLength: 33, ruleWidth: 0.75, ruleColor: '#000000' };
}

// The options with checked values (from a file, or of an older version with only foot and end).
export function cleanNoteFormats(raw) {
  const d = defaultNoteFormats();
  if (!raw || typeof raw !== 'object') return d;
  const num = (v, min, max, fallback) => (v !== '' && v !== null && v !== undefined && Number.isFinite(Number(v)) ? Math.min(max, Math.max(min, Number(v))) : fallback);
  return {
    foot: NOTE_FORMATS.includes(raw.foot) ? raw.foot : d.foot,
    end: NOTE_FORMATS.includes(raw.end) ? raw.end : d.end,
    footStart: Math.round(num(raw.footStart, 1, 9999, 1)),
    endStart: Math.round(num(raw.endStart, 1, 9999, 1)),
    footRestart: raw.footRestart === 'page' ? 'page' : 'continuous',
    footPos: raw.footPos === 'text' ? 'text' : 'page',
    endPos: raw.endPos === 'section' ? 'section' : 'document',
    ruleLength: Math.round(num(raw.ruleLength, 0, 100, 33)),
    ruleWidth: Math.round(num(raw.ruleWidth, 0, 6, 0.75) * 100) / 100,
    ruleColor: /^#[0-9a-f]{6}$/i.test(raw.ruleColor || '') ? raw.ruleColor.toLowerCase() : '#000000',
  };
}

// The options that differ from the defaults ({} if none).
export function changedNoteOptions(formats) {
  const f = cleanNoteFormats(formats);
  const d = defaultNoteFormats();
  return Object.fromEntries(Object.keys(d).filter((k) => f[k] !== d[k]).map((k) => [k, f[k]]));
}

// CSS of the marks (the labels come from the layout).
export function noteCss(scope, formats) {
  const f = cleanNoteFormats(formats);
  return `${scope} sup.ws-note::after { content: attr(data-label); }
${scope} sup.ws-note[data-custom]:not([data-label])::after { content: attr(data-custom); }`;
}

// The inline style of the separator line above the footnotes, for a text width in px.
export function ruleStyle(formats, textWidth) {
  const f = cleanNoteFormats(formats);
  return `width:${Math.round(textWidth * f.ruleLength) / 100}px;border-top:${f.ruleWidth}pt solid ${f.ruleColor}`;
}

export function noteMarks(root, kind = null) {
  const marks = [...root.querySelectorAll('sup.ws-note')];
  return kind ? marks.filter((m) => kindOf(m) === kind) : marks;
}

export function kindOf(mark) {
  return mark.dataset.kind === 'end' ? 'end' : 'foot';
}

// The custom mark of a note ('' if it is numbered).
export function customMark(mark) {
  return (mark.dataset.custom || '').slice(0, 10);
}

// The labels of all marks, in the order of the text. pageOf(mark) gives the page of a footnote,
// for footnotes that start again on each page.
export function noteLabels(root, formats, pageOf = null) {
  const f = cleanNoteFormats(formats);
  const labels = new Map();
  const count = { foot: f.footStart - 1, end: f.endStart - 1 };
  let page = -1;
  for (const mark of noteMarks(root)) {
    const kind = kindOf(mark);
    const custom = customMark(mark);
    if (custom) {
      labels.set(mark, custom);
      continue;
    }
    if (kind === 'foot' && f.footRestart === 'page' && pageOf) {
      const p = pageOf(mark);
      if (p !== page) {
        page = p;
        count.foot = f.footStart - 1;
      }
    }
    labels.set(mark, formatNumber(++count[kind], f[kind]));
  }
  return labels;
}

// Writes the labels to the marks (data-label; cleanForSave removes it).
export function labelMarks(labels) {
  for (const [mark, label] of labels) if (mark.getAttribute('data-label') !== label) mark.setAttribute('data-label', label);
}

export function createMark(kind, html = '', custom = '') {
  const mark = document.createElement('sup');
  mark.className = 'ws-note';
  mark.contentEditable = 'false';
  mark.dataset.kind = kind === 'end' ? 'end' : 'foot';
  mark.dataset.note = html;
  if (custom) mark.dataset.custom = String(custom).slice(0, 10);
  return mark;
}

export function noteHtml(mark) {
  return mark.dataset.note || '';
}

// Turns footnotes into endnotes or back: 'foot' converts the footnotes, 'end' the endnotes,
// 'swap' both. Returns the number of converted notes.
export function convertNotes(marks, which) {
  let n = 0;
  for (const mark of marks) {
    const from = kindOf(mark);
    if (which !== 'swap' && from !== which) continue;
    mark.dataset.kind = from === 'foot' ? 'end' : 'foot';
    n++;
  }
  return n;
}
