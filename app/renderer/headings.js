// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Numbered headings: Word's multilevel lists linked to the heading styles, LibreOffice Writer's
// chapter (heading) numbering and the numbered headings of Pages. The definition is a list
// definition of nine levels (lists.js); level n applies to the headings of level n + 1 (h1-h6).
// It belongs to the document (page.headingNumbering, null without numbering). numberHeadings()
// writes the number of every heading to data-hn (drawn by the style sheet, removed by
// cleanForSave); a heading with data-nonum has no number and does not count.

import { MAX_LEVELS, cleanLevel, markerText } from './lists.js';

const HEADINGS = 'h1, h2, h3, h4, h5, h6';

const range = (l) => Array.from({ length: l + 1 }, (_, i) => `%${i + 1}`);

// The schemes of the library (as Word's multilevel lists with headings).
export const HEADING_SCHEMES = {
  decimal: (l) => ({ format: 'decimal', text: range(l).join('.') }),
  'decimal-dot': (l) => ({ format: 'decimal', text: `${range(l).join('.')}.` }),
  outline: (l) => ({ format: ['upper-roman', 'upper-alpha', 'decimal', 'lower-alpha', 'lower-roman'][l % 5], text: `%${l + 1}.` }),
  chapter: (l) => (l === 0 ? { format: 'decimal', text: 'Chapter %1' } : { format: 'decimal', text: range(l).join('.') }),
  article: (l) => (l === 0 ? { format: 'upper-roman', text: 'Article %1.' }
    : l === 1 ? { format: 'decimal-leading-zero', text: 'Section %1.%2', legal: true } : { format: 'lower-alpha', text: `(%${l + 1})` }),
};

// A definition of a scheme ("chapter" and "article" with the word of the given language).
export function headingScheme(name, words = {}) {
  const make = HEADING_SCHEMES[name] || HEADING_SCHEMES.decimal;
  return Array.from({ length: MAX_LEVELS }, (_, l) => {
    const level = { ...make(l), start: 1, pos: 0, indent: 0, follow: 'space', restart: l };
    if (words.chapter) level.text = level.text.replace('Chapter', words.chapter);
    if (words.article) level.text = level.text.replace('Article', words.article).replace('Section', words.section || 'Section');
    return cleanLevel(level, l);
  });
}

// A checked definition, or null.
export function cleanHeadingNumbering(raw) {
  if (!Array.isArray(raw) || !raw.length) return null;
  return Array.from({ length: MAX_LEVELS }, (_, l) => cleanLevel(raw[l] ?? raw[raw.length - 1], l));
}

export function headingLevel(node) {
  return /^H[1-6]$/.test(node?.nodeName || '') ? Number(node.nodeName[1]) : 0;
}

// The numbers of the headings in "root" (or none without a definition).
export function numberHeadings(root, levels, lang) {
  const headings = root.querySelectorAll(HEADINGS);
  if (!levels) {
    for (const h of headings) if (h.hasAttribute('data-hn')) h.removeAttribute('data-hn');
    return;
  }
  const counters = [];
  for (const h of headings) {
    if (h.closest('.ws-note-text, .ws-textbox, td, th')) continue;
    const level = headingLevel(h) - 1;
    let text = '';
    if (!h.hasAttribute('data-nonum')) {
      counters[level] = (counters[level] ?? levels[level].start - 1) + 1;
      // the deeper levels start again (after a heading of their restart level or higher)
      for (let l = level + 1; l < MAX_LEVELS; l++) if (levels[l].restart && level + 1 <= levels[l].restart) counters[l] = undefined;
      for (let l = 0; l < level; l++) counters[l] ??= levels[l].start;
      text = levels[level].format === 'none' ? '' : markerText(levels, level, counters, lang);
    }
    if (text) {
      if (h.getAttribute('data-hn') !== text) h.setAttribute('data-hn', text);
      h.classList.toggle('ws-hn-tab', levels[level].follow === 'tab');
    } else if (h.hasAttribute('data-hn')) {
      h.removeAttribute('data-hn');
    }
  }
}

