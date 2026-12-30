// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Spelling while typing. The words of the paragraphs are checked by the program (Hunspell
// dictionaries, ws.spellCheck) and the wrong ones are marked with the CSS Custom Highlight API
// (::highlight(ws-spell)), so the document itself is not changed. The results are kept per
// language and word, so only new words are sent.

import { BLOCK_TAGS } from './editor.js';
import { blockText, positionIn } from './grammar.js';

const HIGHLIGHT = 'ws-spell';
const WORD = /[\p{L}\p{M}](?:[\p{L}\p{M}]|['’](?=[\p{L}\p{M}]))*/gu;
const MAX_CACHE = 200_000;

// Words that are not checked: single letters, words with digits (around them), addresses, all capitals.
function skip(text, m) {
  const word = m[0];
  if (word.length < 2) return true;
  const before = text[m.index - 1] || '';
  const after = text[m.index + word.length] || '';
  if (/[\p{N}_@/\\.]/u.test(before) && before !== '.') return true;
  if (/[\p{N}_@/\\]/u.test(after)) return true;
  if (after === '.' && /[\p{L}\p{N}]/u.test(text[m.index + word.length + 1] || '')) return true; // www.example
  if (word === word.toUpperCase() && word.length <= 6) return true; // abbreviations
  return false;
}

export class SpellChecker {
  // options: language(block) → language code; enabled() → whether to check;
  // check(langs, words) → Promise<bool[]>; languages() → the default languages
  constructor(root, options = {}) {
    this.root = root;
    this.options = options;
    this.words = [];  // {range, word, lang}
    this.cache = new Map(); // lang → Map(word → bool)
    this.timer = 0;
    this.running = false;
    this.again = false;
    this.supported = typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight !== 'undefined';
  }

  schedule(delay = 500) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.check(), delay);
  }

  clear() {
    this.words = [];
    if (this.supported) CSS.highlights.delete(HIGHLIGHT);
  }

  // Forgets the results (after a word was added to the dictionary or the language changed).
  reset() {
    this.cache.clear();
    this.schedule(0);
  }

  known(lang, word) {
    return this.cache.get(lang)?.get(word);
  }

  async check() {
    clearTimeout(this.timer);
    if (!this.supported) return;
    if (this.options.enabled && !this.options.enabled()) {
      this.clear();
      return;
    }
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    try {
      // the words of all paragraphs, with their language
      const found = [];
      const unknown = new Map(); // lang → Set(words)
      for (const block of this.root.querySelectorAll([...BLOCK_TAGS].join(','))) {
        const off = block.closest('[spellcheck="false"], [lang="zxx"], .ws-toc, .ws-bibliography');
        if (off && off !== this.root) continue;
        const { text, nodes } = blockText(block);
        if (!text.trim()) continue;
        const blockLang = (this.options.language ? this.options.language(block) : '') || 'en';
        const hasLangs = !!block.querySelector('[lang], [spellcheck="false"]');
        for (const m of text.matchAll(WORD)) {
          if (skip(text, m)) continue;
          const word = m[0];
          // the language of the word itself (a span with lang inside the paragraph), or no check
          let lang = blockLang;
          if (hasLangs) {
            const at = nodes.findLast((n) => n.start <= m.index)?.node.parentElement;
            const marked = at?.closest('[lang], [spellcheck="false"]');
            if (marked && block.contains(marked) && marked !== block) {
              if (marked.getAttribute('spellcheck') === 'false' || marked.getAttribute('lang') === 'zxx') continue;
              lang = (this.options.language ? this.options.language(marked) : marked.lang) || blockLang;
            }
          }
          found.push({ nodes, start: m.index, end: m.index + word.length, word, lang });
          if (this.known(lang, word) === undefined) {
            if (!unknown.has(lang)) unknown.set(lang, new Set());
            unknown.get(lang).add(word);
          }
        }
      }
      for (const [lang, set] of unknown) {
        const list = [...set];
        for (let i = 0; i < list.length; i += 5000) {
          const part = list.slice(i, i + 5000);
          const results = await this.options.check([lang], part);
          if (!this.cache.has(lang)) this.cache.set(lang, new Map());
          const map = this.cache.get(lang);
          if (map.size > MAX_CACHE) map.clear();
          part.forEach((w, n) => map.set(w, results[n] !== false));
        }
      }
      const wrong = [];
      for (const f of found) {
        if (this.known(f.lang, f.word) !== false) continue;
        const a = positionIn(f.nodes, f.start, false);
        const b = positionIn(f.nodes, f.end, true);
        if (!a || !b || !a.node.isConnected || !b.node.isConnected) continue;
        const range = document.createRange();
        try {
          range.setStart(a.node, a.offset);
          range.setEnd(b.node, b.offset);
        } catch {
          continue;
        }
        if (range.toString() !== f.word) continue; // changed while checking
        wrong.push({ range, word: f.word, lang: f.lang });
      }
      this.words = wrong;
      if (this.options.enabled && !this.options.enabled()) this.clear();
      else CSS.highlights.set(HIGHLIGHT, new Highlight(...wrong.map((w) => w.range)));
    } catch {
      // no spelling (no dictionary or no connection to the program)
    } finally {
      this.running = false;
      if (this.again) {
        this.again = false;
        this.schedule(100);
      }
    }
  }

  // The wrong word at a point of the window (for the context menu).
  wordAtPoint(x, y) {
    for (const w of this.words) {
      if (!w.range.startContainer.isConnected) continue;
      for (const rect of w.range.getClientRects()) {
        if (x >= rect.left - 1 && x <= rect.right + 1 && y >= rect.top - 1 && y <= rect.bottom + 1) return w;
      }
    }
    return null;
  }

  // After "Add to dictionary": the word is right in every language now.
  accept(word) {
    for (const map of this.cache.values()) map.set(word, true);
    this.words = this.words.filter((w) => w.word !== word);
    if (this.supported) CSS.highlights.set(HIGHLIGHT, new Highlight(...this.words.map((w) => w.range)));
  }
}
