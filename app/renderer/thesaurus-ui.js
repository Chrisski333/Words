// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// The thesaurus pane (as in Word: Review > Thesaurus, Shift+F7): the meanings of a word with
// their synonyms, from the MyThes thesauri (src-tauri/src/thesaurus.rs). A click on a synonym
// looks it up, "Insert" puts it in place of the word in the text. The language is the language
// of the text at the word (textlang.js), and it can be changed in the pane.

import { el, icon } from './ui.js';
import { t } from './i18n.js';

// A synonym as it goes into the text: without the notes in parentheses ("Fest (ugs.)" -> "Fest"),
// with a capital first letter when the replaced word has one.
export function termText(term, like = '') {
  let text = term.replace(/\s*\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text || /^\.\.\.$/.test(text)) return '';
  const first = like.charAt(0);
  if (first && first !== first.toLowerCase() && first === first.toUpperCase() && like.length > 1 && like !== like.toUpperCase()) {
    text = text.charAt(0).toUpperCase() + text.slice(1);
  } else if (like.length > 1 && like === like.toUpperCase() && /\p{L}/u.test(like)) {
    text = text.toUpperCase();
  }
  return text;
}

// The word at a range: the selected text (one line), else the word around the cursor.
// Returns {word, range} or null.
export function wordAt(range) {
  if (!range) return null;
  if (!range.collapsed) {
    const text = range.toString();
    if (!text.trim() || text.length > 100 || /\n/.test(text)) return null;
    const r = range.cloneRange();
    return { word: text.trim(), range: r };
  }
  let node = range.startContainer;
  let offset = range.startOffset;
  if (node.nodeType !== Node.TEXT_NODE) {
    const before = node.childNodes[offset - 1];
    const after = node.childNodes[offset];
    if (before?.nodeType === Node.TEXT_NODE) {
      node = before;
      offset = before.length;
    } else if (after?.nodeType === Node.TEXT_NODE) {
      node = after;
      offset = 0;
    } else return null;
  }
  const text = node.data;
  const letter = /[\p{L}\p{N}'’\-]/u;
  let start = offset;
  let end = offset;
  while (start > 0 && letter.test(text[start - 1])) start--;
  while (end < text.length && letter.test(text[end])) end++;
  // no hyphens or apostrophes at the ends
  while (start < end && /['’\-]/.test(text[start])) start++;
  while (end > start && /['’\-]/.test(text[end - 1])) end--;
  if (start === end) return null;
  const r = document.createRange();
  r.setStart(node, start);
  r.setEnd(node, end);
  return { word: text.slice(start, end), range: r };
}

export class ThesaurusPane {
  // options: lookup(lang, word) -> Promise<{lang, word, meanings, nearby}>; languages() ->
  // Promise<string[]>; languageName(code); insert(text, target) (target: {word, range});
  // onClose()
  constructor(host, options) {
    this.host = host;
    this.options = options;
    this.visible = false;
    this.history = [];
    this.target = null;
    this.lang = '';
    this.requestId = 0;
    this.input = el('input', { type: 'search', class: 'th-input', 'aria-label': t('Search for'), onkeydown: (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.search(this.input.value, true);
      }
    } });
    this.back = el('button', { type: 'button', class: 'th-icon', title: t('Back'), disabled: true, onclick: () => this.goBack() }, icon('back', 16));
    this.langSelect = el('select', { class: 'th-lang', 'aria-label': t('Language'), onchange: () => {
      this.lang = this.langSelect.value;
      this.search(this.input.value, false);
    } });
    this.results = el('div', { class: 'th-results', role: 'list' });
    this.status = el('div', { class: 'th-status' });
    host.append(
      el('div', { class: 'th-head' }, el('span', { class: 'th-title' }, t('Thesaurus')),
        el('button', { type: 'button', class: 'th-icon th-close', title: t('Close'), onclick: () => this.close() }, '✕')),
      el('div', { class: 'th-search' }, this.back, this.input,
        el('button', { type: 'button', class: 'th-icon', title: t('Search'), onclick: () => this.search(this.input.value, true) }, icon('find', 16))),
      this.langSelect, this.status, this.results);
  }

  show(on) {
    this.visible = on;
    this.host.hidden = !on;
  }

  close() {
    this.show(false);
    this.options.onClose?.();
  }

  // Opens the pane for a word of the text (target: {word, range}) in a language.
  async open(target, lang) {
    this.target = target;
    this.lang = lang;
    this.history = [];
    this.show(true);
    await this.fillLanguages();
    this.search(target?.word || '', false);
    this.input.focus({ preventScroll: true });
  }

  async fillLanguages() {
    const available = await this.options.languages().catch(() => []);
    const codes = [...new Set([this.lang, ...available].filter(Boolean))];
    const primary = (c) => c.split('-')[0].toLowerCase();
    // the language of the text, else the thesaurus of the same language
    const chosen = available.find((c) => c.toLowerCase() === this.lang.toLowerCase()) ||
      available.find((c) => primary(c) === primary(this.lang)) || this.lang;
    this.langSelect.replaceChildren(...codes.filter((c) => c === chosen || available.includes(c))
      .map((c) => el('option', { value: c, selected: c === chosen }, this.options.languageName(c))));
    this.lang = chosen;
    this.available = available;
  }

  goBack() {
    this.history.pop();
    const previous = this.history.pop();
    if (previous !== undefined) this.search(previous, true);
    this.back.disabled = this.history.length < 1;
  }

  async search(word, remember) {
    word = String(word || '').trim();
    this.input.value = word;
    if (remember && this.history[this.history.length - 1] !== word) this.history.push(word);
    else if (!this.history.length && word) this.history.push(word);
    this.back.disabled = this.history.length < 2;
    this.results.replaceChildren();
    if (!word) {
      this.status.textContent = t('Type a word to find its synonyms.');
      return;
    }
    if (!this.available?.length || !this.available.some((c) => c.split('-')[0] === this.lang.split('-')[0])) {
      this.status.textContent = t('There is no thesaurus for this language.');
      return;
    }
    const id = ++this.requestId;
    this.status.textContent = t('Searching...');
    const result = await this.options.lookup(this.lang, word).catch(() => null);
    if (id !== this.requestId) return;
    this.render(word, result);
  }

  render(word, result) {
    this.results.replaceChildren();
    if (!result || !result.lang) {
      this.status.textContent = t('There is no thesaurus for this language.');
      return;
    }
    if (!result.meanings.length) {
      this.status.textContent = t('No results for "%1".', word);
      if (result.nearby?.length) {
        this.results.append(el('div', { class: 'th-pos' }, t('Alphabetical list')),
          ...result.nearby.map((w) => this.termRow(w, false)));
      }
      return;
    }
    // an inflected word: its base forms were looked up ("schnellere" -> "schnell")
    this.status.textContent = result.from ? t('Base form of "%1": %2', result.from, result.bases.join(', ')) : '';
    for (const m of result.meanings) {
      const group = el('div', { class: 'th-group', role: 'group' });
      const label = [m.base, m.pos, termText(m.terms[0])].filter(Boolean).join(': ');
      group.append(el('div', { class: 'th-pos' }, label));
      for (const term of m.terms) group.append(this.termRow(term, true));
      this.results.append(group);
    }
  }

  termRow(term, insertable) {
    const text = termText(term);
    const notes = term.slice(term.indexOf('(')).trim();
    const row = el('div', { class: 'th-term', role: 'listitem' },
      el('button', { type: 'button', class: 'th-word', title: t('Look up'), onclick: () => text && this.search(text, true) },
        text || term, term.includes('(') && text ? el('span', { class: 'th-note' }, ` ${notes}`) : null));
    if (insertable && text && this.target) {
      row.append(el('button', { type: 'button', class: 'th-insert', title: t('Insert'), onclick: () => {
        this.options.insert(termText(term, this.target.word), this.target);
      } }, t('Insert')));
    }
    return row;
  }
}
