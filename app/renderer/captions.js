// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Captions (Word's and Writer's "Insert Caption", Pages' captions): a paragraph in the style
// "Caption" with a label and a number that counts the captions of its kind through the document:
//   <p data-style="caption">Table <span class="ws-seq" data-seq="table">1</span>: Text</p>
// data-seq is table, figure or equation; data-seq-format a number format of numbering.js
// (numbering.js: arabic, upper, lower, roman, lowerRoman). The numbers are set again with every renumbering of the editor; the
// formats write them as SEQ fields (DOCX, RTF) and sequences (ODT) with the number as result.
// A table of figures lists the captions of one kind: <p data-toc="figure"> entries.

import { formatNumber } from './numbering.js';

export const SEQ_KINDS = ['figure', 'table', 'equation'];
export const SEQ_FORMATS = ['arabic', 'upper', 'lower', 'roman', 'lowerRoman'];
// the names of the SEQ fields in Word (English, as Word writes them in every language)
export const SEQ_NAMES = { figure: 'Figure', table: 'Table', equation: 'Equation' };

export function seqKindOf(name) {
  const n = String(name || '').trim().toLowerCase();
  if (/^(figure|abbildung|figura|figuur|afbeelding|illustration|image|bild)$/.test(n)) return 'figure';
  if (/^(table|tabelle|tableau|tabella|tabel|tabela|tabla)$/.test(n)) return 'table';
  if (/^(equation|formel|gleichung|équation|equazione|vergelijking|formule|equação|ecuación)$/.test(n)) return 'equation';
  return SEQ_KINDS.includes(n) ? n : null;
}

export function createSeq(kind, format = '') {
  const span = document.createElement('span');
  span.className = 'ws-seq';
  span.contentEditable = 'false';
  span.dataset.seq = kind;
  if (format && format !== 'arabic') span.dataset.seqFormat = format;
  span.textContent = '1';
  return span;
}

// A caption paragraph: label, number, separator and text.
export function createCaption(kind, label, text = '', { format = '', separator = ': ', excludeLabel = false } = {}) {
  const p = document.createElement('p');
  p.dataset.style = 'caption';
  if (!excludeLabel && label) p.append(document.createTextNode(`${label} `));
  p.append(createSeq(kind, format));
  p.append(document.createTextNode(text ? `${separator}${text}` : separator.trimEnd() ? separator : ''));
  if (!text && !separator.trim()) p.append(document.createElement('br'));
  return p;
}

// Numbers all sequence fields of the document in their order.
export function numberCaptions(root) {
  const counters = {};
  let changed = false;
  for (const span of root.querySelectorAll('span.ws-seq[data-seq]')) {
    if (span.closest('sup.ws-note, .ws-textbox [data-note]')) continue;
    const kind = span.dataset.seq;
    counters[kind] = (counters[kind] || 0) + 1;
    const text = formatNumber(counters[kind], span.dataset.seqFormat || 'arabic');
    if (span.textContent !== text) {
      span.textContent = text;
      changed = true;
    }
  }
  return changed;
}

// The captions of a kind: [{caption (the paragraph), text}].
export function captionsOf(root, kind) {
  return [...root.querySelectorAll(`span.ws-seq[data-seq="${kind}"]`)].map((span) => {
    const caption = span.closest('p, h1, h2, h3, h4, h5, h6, li, td, th') || span.parentElement;
    return { caption, text: caption.textContent.replace(/\s+/g, ' ').trim() };
  });
}

// The table, picture or equation a caption belongs to: the element before or after it.
export function captionTarget(caption) {
  const isTarget = (n) => n && (n.nodeName === 'TABLE' || n.querySelector?.(':scope > img, :scope > .ws-math') || n.classList?.contains('ws-textbox'));
  if (isTarget(caption.previousElementSibling)) return caption.previousElementSibling;
  if (isTarget(caption.nextElementSibling)) return caption.nextElementSibling;
  return null;
}

// ---------------------------------------------------------------------------
// Field instructions (DOCX, RTF): SEQ for caption numbers, = for formulas in table cells
// ---------------------------------------------------------------------------

const SEQ_SWITCH = { arabic: 'ARABIC', upper: 'ALPHABETIC', lower: 'alphabetic', roman: 'ROMAN', lowerRoman: 'roman' };

// The field instruction of a caption number or formula span (null for other elements).
export function fieldInstruction(span) {
  if (span?.dataset?.seq && SEQ_KINDS.includes(span.dataset.seq)) {
    return `SEQ ${SEQ_NAMES[span.dataset.seq]} \\* ${SEQ_SWITCH[span.dataset.seqFormat] || 'ARABIC'}`;
  }
  if (span?.dataset?.formula) {
    const f = span.dataset.formula.replace(/["\\]/g, '');
    const format = (span.dataset.numberFormat || '').replace(/["\\]/g, '');
    return `${f.startsWith('=') ? f : `=${f}`}${format ? ` \\# "${format}"` : ''}`;
  }
  return null;
}

// A span for a field instruction (with the result text), or null for other fields.
export function fieldSpan(instr, result = '') {
  const text = String(instr || '').trim();
  const seq = /^SEQ\s+("?)([^\s"\\]+)\1(.*)$/i.exec(text);
  if (seq) {
    const kind = seqKindOf(seq[2]);
    if (!kind) return null;
    const sw = /\\\*\s*(\w+)/.exec(seq[3])?.[1];
    const format = Object.keys(SEQ_SWITCH).find((k) => SEQ_SWITCH[k] === sw) || '';
    const span = createSeq(kind, format);
    span.textContent = result || '1';
    return span;
  }
  if (text.startsWith('=')) {
    const m = /^(=[^\\]*?)\s*(?:\\#\s*"?([^"\\]*)"?)?\s*$/.exec(text);
    if (!m) return null;
    const span = document.createElement('span');
    span.className = 'ws-formula';
    span.contentEditable = 'false';
    span.dataset.formula = m[1].trim().slice(0, 500);
    if (m[2]?.trim()) span.dataset.numberFormat = m[2].trim().slice(0, 20);
    span.textContent = result;
    return span;
  }
  return null;
}
