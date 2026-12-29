// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// A combo box of the ribbon (font and font size, as in Word): a text field and an arrow that opens
// a list. The list always shows all entries (a <datalist> would only show the entries that match
// the text in the field). Only the rows in view are built (virtual scrolling), so a list of
// hundreds of fonts, each shown in its own font, opens at once: the web view only loads the
// fonts of the rows that are seen.
//
//   const box = new ComboBox({ className, title, items: () => [...], commit: (value) => ..., fontRows });
//   box.element     the field with the arrow (for the ribbon)
//   box.value       the text in the field
//
// Keys in the field: Down/Alt+Down opens the list, Up/Down choose, Enter takes the entry (or the
// typed text), Escape closes. While the list is open, typing scrolls to the first entry that
// starts with the text.

import { el } from './ui.js';

const ROW = 24;          // height of a row (px)
const VISIBLE = 14;      // rows in view
const EXTRA = 4;         // rows built above and below the view

let openBox = null;

export class ComboBox {
  constructor({ className = '', title = '', items, commit, fontRows = false, inputmode, listWidth = 0 }) {
    this.items = items;
    this.commit = commit;
    this.fontRows = fontRows;
    this.listWidth = listWidth;
    this.input = el('input', {
      type: 'text', class: 'rb-combo-input', title, 'aria-label': title, spellcheck: 'false', autocomplete: 'off',
      ...(inputmode ? { inputmode } : {}),
      onkeydown: (e) => this.key(e),
      oninput: () => { if (this.list) this.find(this.input.value); },
      onblur: () => setTimeout(() => { if (openBox === this && !this.list?.matches(':hover')) this.close(); }, 150),
    });
    this.arrow = el('button', {
      type: 'button', class: 'rb-combo-arrow', tabindex: '-1', title, 'aria-label': `${title} ▾`,
      onmousedown: (e) => e.preventDefault(),
      onclick: () => (this.list ? this.close() : this.open()),
    }, '▾');
    this.element = el('span', { class: `rb-combo ${className}`.trim(), role: 'combobox' }, this.input, this.arrow);
  }

  get value() {
    return this.input.value;
  }

  set value(v) {
    this.input.value = v;
  }

  open() {
    if (openBox && openBox !== this) openBox.close();
    openBox = this;
    this.entries = this.items();
    const rows = el('div', { class: 'rb-combo-rows', style: { height: `${this.entries.length * ROW}px` } });
    this.list = el('div', {
      class: 'rb-combo-list', role: 'listbox',
      onmousedown: (e) => e.preventDefault(),
      onscroll: () => this.paint(),
    }, rows);
    this.rows = rows;
    document.body.append(this.list);
    const r = this.element.getBoundingClientRect();
    const height = Math.min(VISIBLE, Math.max(1, this.entries.length)) * ROW + 2;
    this.list.style.width = `${Math.max(r.width, this.listWidth)}px`;
    this.list.style.height = `${height}px`;
    this.list.style.left = `${Math.max(4, Math.min(r.left, window.innerWidth - Math.max(r.width, this.listWidth) - 4))}px`;
    this.list.style.top = `${r.bottom + height + 2 > window.innerHeight ? Math.max(4, r.top - height - 2) : r.bottom + 2}px`;
    this.active = this.indexOf(this.input.value);
    this.list.scrollTop = Math.max(0, (this.active - Math.floor(VISIBLE / 2)) * ROW);
    this.paint();
    this.outside = (e) => {
      if (!this.element.contains(e.target) && !this.list?.contains(e.target)) this.close();
    };
    document.addEventListener('mousedown', this.outside, true);
    this.input.focus();
    this.input.select();
  }

  close() {
    if (!this.list) return;
    this.list.remove();
    this.list = null;
    document.removeEventListener('mousedown', this.outside, true);
    if (openBox === this) openBox = null;
  }

  indexOf(text) {
    const t = String(text).trim().toLowerCase();
    if (!t) return -1;
    const exact = this.entries.findIndex((e) => String(e).toLowerCase() === t);
    return exact >= 0 ? exact : this.entries.findIndex((e) => String(e).toLowerCase().startsWith(t));
  }

  find(text) {
    const i = this.indexOf(text);
    if (i < 0) return;
    this.active = i;
    this.reveal();
  }

  reveal() {
    if (!this.list || this.active < 0) return;
    const top = this.active * ROW;
    if (top < this.list.scrollTop) this.list.scrollTop = top;
    else if (top + ROW > this.list.scrollTop + this.list.clientHeight) this.list.scrollTop = top + ROW - this.list.clientHeight;
    this.paint();
  }

  // builds the rows in view
  paint() {
    if (!this.list) return;
    const first = Math.max(0, Math.floor(this.list.scrollTop / ROW) - EXTRA);
    const last = Math.min(this.entries.length, first + VISIBLE + 2 * EXTRA);
    const rows = [];
    for (let i = first; i < last; i++) {
      const entry = String(this.entries[i]);
      rows.push(el('div', {
        class: 'rb-combo-row' + (i === this.active ? ' active' : ''), role: 'option',
        style: { top: `${i * ROW}px`, ...(this.fontRows ? { fontFamily: `"${entry.replace(/"/g, '')}", sans-serif` } : {}) },
        onclick: () => this.take(entry),
        onmousemove: () => {
          if (this.active === i) return;
          this.active = i;
          this.paint();
        },
      }, entry));
    }
    this.rows.replaceChildren(...rows);
  }

  take(value) {
    this.input.value = value;
    this.close();
    this.commit(value);
  }

  key(e) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!this.list) {
        this.open();
        return;
      }
      const n = this.entries.length;
      if (!n) return;
      this.active = e.key === 'ArrowDown' ? Math.min(n - 1, this.active + 1) : Math.max(0, this.active - 1);
      this.input.value = String(this.entries[this.active]);
      this.reveal();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      this.take(this.input.value);
    } else if (e.key === 'Escape') {
      if (this.list) {
        e.preventDefault();
        e.stopPropagation();
        this.close();
      }
    } else if (e.key === 'Tab') {
      this.close();
    }
  }
}
