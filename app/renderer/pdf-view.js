// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// The PDF view: shows the pages of a PDF file that the program renders (src-tauri/src/pdf/,
// own reader without PDFium), and the tools to edit them on the page.
//   - Pages are drawn when they come into view, at the zoom and the pixel density of the screen.
//   - Each page has a layer on top of the picture: selected text, links, annotations, pictures
//     and form fields. Its coordinates are points from the top left corner of the shown page
//     (the program turns them into PDF coordinates, also for rotated pages).
//   - Tools: select text (copy, delete), edit a text run, add text, highlight, underline,
//     strike out, notes, remove annotations, move, scale and remove pictures, fill in forms.
// The document stays open in the program by its id; every edit returns the new document
// information (page sizes, undo state, outline).

import { t } from './i18n.js';
import { el, dialog, okCancel, prompt } from './ui.js';

const PX = 96 / 72;  // CSS pixels per point at 100 %
const MAX_PIXELS = 24e6;  // largest canvas of one page

const MARKUP_COLORS = {
  highlight: [255, 230, 0, 255],
  underline: [0, 133, 58, 255],
  strikeout: [209, 52, 56, 255],
};

export class PdfView {
  constructor(container, { onChange, onLink, onPage } = {}) {
    this.container = container;
    this.onChange = onChange || (() => {});
    this.onLink = onLink || (() => {});
    this.onPage = onPage || (() => {});
    this.id = 0;
    this.info = null;
    this.zoom = 1;
    this.tool = 'select';
    this.formMode = false;
    this.pages = [];        // {el, canvas, layer, rendered, data, loading}
    this.selection = null;  // {page, from, to}
    this.imageSelection = null;  // {page, index}
    this.match = null;      // last search result {page, from, to}
    this.busy = Promise.resolve();
    this.observer = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const p = this.pages[Number(e.target.dataset.page)];
        if (!p) continue;
        p.visible = e.isIntersecting;
        if (e.isIntersecting) this.drawPage(p.index);
      }
    }, { root: container, rootMargin: '100% 0px' });
    container.addEventListener('scroll', () => this.onPage(this.currentPage()));
    container.addEventListener('keydown', (e) => this.key(e));
    container.tabIndex = -1;
  }

  // Opens a file ({name, data}); asks for the password if one is needed. Returns false when the
  // file could not be opened (the reason is thrown) or the user cancelled.
  async open(file) {
    let password = '';
    for (;;) {
      const result = await ws.pdfOpen(file.data, password);
      if (result.status === 'ok') {
        this.close();
        this.id = result.info.id;
        this.setInfo(result.info, true);
        return true;
      }
      if (result.status === 'password') {
        const input = el('input', { type: 'password', autofocus: true });
        const ok = await dialog(t('Password'), el('div', null,
          el('p', { class: 'message' }, password ? t('The password is not correct.') : t('"%1" is protected by a password.', file.name)),
          el('label', { class: 'field' }, el('span', null, t('Password')), input)), okCancel());
        if (!ok) return false;
        password = input.value;
        continue;
      }
      throw new Error({
        damaged: t('The file is damaged and cannot be read.'),
        unsupported: t('The file uses a kind of encryption that is not supported.'),
        empty: t('The file has no pages.'),
      }[result.status] || t('The file is not a PDF document.'));
    }
  }

  close() {
    if (this.id) ws.pdfClose(this.id);
    this.id = 0;
    this.info = null;
    this.pages = [];
    this.selection = null;
    this.imageSelection = null;
    this.match = null;
    this.observer.disconnect();
    this.container.replaceChildren();
  }

  get modified() {
    return !!this.info?.modified;
  }

  // New document information: rebuilds the pages when their number or sizes changed.
  setInfo(info, rebuild = false) {
    const old = this.info;
    this.info = info;
    const same = old && !rebuild && old.pages.length === info.pages.length &&
      old.pages.every((p, i) => p.width === info.pages[i].width && p.height === info.pages[i].height);
    if (!same) this.build();
    else this.invalidate();
    this.onChange();
  }

  build() {
    const top = this.container.scrollTop;
    this.observer.disconnect();
    const column = el('div', { class: 'pdf-pages' });
    this.pages = this.info.pages.map((size, index) => {
      const canvas = el('canvas', { class: 'pdf-canvas' });
      const layer = el('div', { class: 'pdf-layer' });
      const node = el('div', { class: 'pdf-page', 'data-page': String(index) }, canvas, layer);
      this.pageEvents(node, index);
      column.append(node);
      return { index, el: node, canvas, layer, size, rendered: 0, data: null, visible: false };
    });
    this.container.replaceChildren(column);
    this.applyZoom();
    for (const p of this.pages) this.observer.observe(p.el);
    this.container.scrollTop = top;
  }

  // After an edit: the pictures and the text of all pages are read again.
  invalidate() {
    for (const p of this.pages) {
      p.rendered = 0;
      p.data = null;
      if (p.visible) this.drawPage(p.index);
    }
  }

  applyZoom() {
    const k = this.zoom * PX;
    for (const p of this.pages) {
      p.el.style.width = `${p.size.width * k}px`;
      p.el.style.height = `${p.size.height * k}px`;
      p.rendered = 0;
      if (p.visible) this.drawPage(p.index);
      else this.drawLayer(p.index);
    }
  }

  setZoom(zoom) {
    const page = this.currentPage();
    const within = this.pages[page] ? (this.container.scrollTop - this.pages[page].el.offsetTop) / (this.zoom || 1) : 0;
    this.zoom = Math.min(5, Math.max(0.1, zoom));
    this.applyZoom();
    if (this.pages[page]) this.container.scrollTop = this.pages[page].el.offsetTop + within * this.zoom;
  }

  fitWidth() {
    const widest = Math.max(...this.info.pages.map((p) => p.width), 100);
    this.setZoom((this.container.clientWidth - 48) / (widest * PX));
  }

  currentPage() {
    const y = this.container.scrollTop + this.container.clientHeight / 3;
    let current = 0;
    for (const p of this.pages) {
      if (p.el.offsetTop <= y) current = p.index;
      else break;
    }
    return current;
  }

  scrollTo(page, top = -1) {
    const p = this.pages[page];
    if (!p) return;
    const offset = top >= 0 ? top * this.zoom * PX - 24 : -12;
    this.container.scrollTop = p.el.offsetTop + Math.max(-12, offset);
  }

  // ---------------------------------------------------------------------------
  // Drawing

  async drawPage(index) {
    const p = this.pages[index];
    const k = this.zoom * PX;
    const ratio = Math.min(window.devicePixelRatio || 1, 3);
    let scale = k * ratio;
    const pixels = p.size.width * p.size.height * scale * scale;
    if (pixels > MAX_PIXELS) scale *= Math.sqrt(MAX_PIXELS / pixels);
    if (p.rendered === scale || p.pending === scale) return;
    p.pending = scale;
    const id = this.id;
    try {
      const image = await ws.pdfRender(id, index, scale);
      if (id !== this.id || this.pages[index] !== p || p.pending !== scale) return;
      p.canvas.width = image.width;
      p.canvas.height = image.height;
      p.canvas.getContext('2d').putImageData(image, 0, 0);
      p.rendered = scale;
    } catch (err) {
      console.warn('render', err);
    } finally {
      if (p.pending === scale) p.pending = 0;
    }
    if (!p.data) await this.pageData(index);
    this.drawLayer(index);
  }

  async pageData(index) {
    const p = this.pages[index];
    if (!p) return null;
    if (p.data) return p.data;
    if (!p.loading) {
      const id = this.id;
      p.loading = ws.pdfPage(id, index).then((data) => {
        if (id === this.id && this.pages[index] === p) p.data = prepare(data);
        p.loading = null;
        return p.data;
      }, () => {
        p.loading = null;
        return null;
      });
    }
    return p.loading;
  }

  // The layer: selection, search match, links, annotations, pictures, form fields.
  drawLayer(index) {
    const p = this.pages[index];
    if (!p) return;
    const k = this.zoom * PX;
    const box = (r, cls, attrs = {}) => el('div', {
      class: cls, ...attrs,
      style: `left:${r.x0 * k}px;top:${r.y0 * k}px;width:${(r.x1 - r.x0) * k}px;height:${(r.y1 - r.y0) * k}px`,
    });
    const items = [];
    const data = p.data;
    if (data) {
      for (const [sel, cls] of [[this.match, 'pdf-match'], [this.selection, 'pdf-selection']]) {
        if (sel && sel.page === index) for (const r of lineRects(data, sel.from, sel.to)) items.push(box(r, cls));
      }
      if (this.tool === 'select') {
        for (const link of data.links) {
          const node = box(link.rect, 'pdf-link', { title: link.uri || t('Page %1', link.page + 1) });
          node.addEventListener('click', (e) => {
            e.stopPropagation();
            if (link.uri) this.onLink(link.uri);
            else this.scrollTo(link.page, link.top);
          });
          node.addEventListener('mousedown', (e) => e.stopPropagation());
          items.push(node);
        }
      }
      for (const a of data.annotations) {
        if (a.contents) items.push(box(a.rect, 'pdf-annotation', { title: [a.author, a.contents].filter(Boolean).join(': ') }));
      }
      if (this.tool === 'image') {
        data.images.forEach((im) => {
          if (!im.editable) return;
          const selected = this.imageSelection?.page === index && this.imageSelection.index === im.index;
          const node = box(im.rect, 'pdf-image' + (selected ? ' selected' : ''));
          if (selected) node.append(el('div', { class: 'pdf-handle' }));
          node.addEventListener('mousedown', (e) => this.dragImage(e, index, im));
          items.push(node);
        });
      }
      if (this.tool === 'editText') {
        for (const run of data.editableRuns) {
          const r = data.runBoxes.get(run);
          if (r) items.push(box(r, 'pdf-run'));
        }
      }
      if (this.formMode) for (const f of data.fields) items.push(this.fieldInput(f, box, index));
    }
    p.layer.replaceChildren(...items);
    p.el.dataset.tool = this.tool;
  }

  fieldInput(f, box, page) {
    const wrap = box(f.rect, 'pdf-field');
    const k = this.zoom * PX;
    let input;
    const commit = (value) => this.edit({ op: 'setField', id: f.id, value }, page);
    if (f.kind === 'checkbox' || f.kind === 'radio') {
      input = el('input', { type: 'checkbox', checked: f.checked, onchange: () => commit(input.checked ? 'on' : 'off') });
    } else if (f.kind === 'combo' || f.kind === 'list') {
      input = el('select', { onchange: () => commit(input.value) },
        (f.options.includes(f.value) ? f.options : [f.value, ...f.options]).map((o) => el('option', { value: o, selected: o === f.value }, o)));
    } else if (f.kind === 'text') {
      input = el(f.multiline ? 'textarea' : 'input', { value: f.value, onchange: () => commit(input.value) });
      if (f.multiline) input.value = f.value;
      input.style.fontSize = `${Math.max(8, Math.min(14, (f.rect.y1 - f.rect.y0) * 0.6)) * k}px`;
    } else {
      return el('div', { class: 'pdf-field-off' });
    }
    input.disabled = f.readOnly;
    input.title = f.name;
    input.addEventListener('mousedown', (e) => e.stopPropagation());
    wrap.append(input);
    return wrap;
  }

  // ---------------------------------------------------------------------------
  // Mouse and keys

  pointOf(e, index) {
    const r = this.pages[index].el.getBoundingClientRect();
    const k = this.zoom * PX;
    return { x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k };
  }

  pageEvents(node, index) {
    node.addEventListener('mousedown', async (e) => {
      if (e.button !== 0) return;
      this.container.focus({ preventScroll: true });
      const at = this.pointOf(e, index);
      const tool = this.tool;
      if (tool === 'addText') return this.addTextAt(index, at);
      if (tool === 'note') return this.noteAt(index, at);
      if (tool === 'eraser') return this.eraseAt(index, at);
      if (tool === 'image') {
        this.imageSelection = null;
        this.drawLayer(index);
        return;
      }
      const data = await this.pageData(index);
      if (!data || !data.chars.length) return;
      if (tool === 'editText') return this.editRunAt(index, at);
      e.preventDefault();
      const start = nearestChar(data, at);
      if (start < 0) return;
      this.selectRange({ page: index, from: start, to: start + 1 }, false);
      this.selection.empty = true;
      const move = (ev) => {
        const end = nearestChar(data, this.pointOf(ev, index));
        if (end < 0) return;
        this.selection = { page: index, from: Math.min(start, end), to: Math.max(start, end) + 1 };
        this.drawLayer(index);
      };
      const up = (ev) => {
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        const moved = Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) > 3;
        if (!moved && this.selection?.empty) {
          this.selection = null;
          this.drawLayer(index);
        }
        if (moved && MARKUP_COLORS[tool]) this.markup(tool);
        this.onChange();
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
  }

  key(e) {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'c') {
      if (this.copy()) e.preventDefault();
    } else if (mod && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      this.selectAll();
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (this.imageSelection) {
        e.preventDefault();
        this.removeImage();
      } else if (this.selection) {
        e.preventDefault();
        this.deleteSelection();
      }
    } else if (e.key === 'Escape') {
      this.selection = null;
      this.imageSelection = null;
      for (const p of this.pages) this.drawLayer(p.index);
    }
  }

  selectRange(sel, scroll = true) {
    const old = this.selection?.page;
    this.selection = sel;
    if (old !== undefined && old !== sel?.page) this.drawLayer(old);
    if (sel) {
      this.drawLayer(sel.page);
      if (scroll) {
        const r = lineRects(this.pages[sel.page].data, sel.from, sel.to)[0];
        if (r) this.scrollTo(sel.page, Math.max(0, r.y0 - 60));
      }
    }
  }

  async selectAll() {
    const index = this.currentPage();
    const data = await this.pageData(index);
    if (data?.chars.length) this.selectRange({ page: index, from: 0, to: data.chars.length }, false);
    this.onChange();
  }

  selectedText() {
    const s = this.selection;
    if (!s || s.empty) return '';
    return textOf(this.pages[s.page].data, s.from, s.to);
  }

  copy() {
    const text = this.selectedText();
    if (!text) return false;
    navigator.clipboard.writeText(text).catch(() => {
      const ta = el('textarea', { value: text });
      document.body.append(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    });
    return true;
  }

  // ---------------------------------------------------------------------------
  // Edits

  async edit(op, page = -1) {
    const result = await ws.pdfEdit(this.id, op);
    if (page >= 0 && this.selection?.page === page) this.selection = null;
    this.setInfo(result.info);
    return result;
  }

  undo() {
    if (this.info?.canUndo) return this.edit({ op: 'undo' });
  }

  redo() {
    if (this.info?.canRedo) return this.edit({ op: 'redo' });
  }

  async deleteSelection() {
    const s = this.selection;
    if (!s || s.empty) return;
    const data = this.pages[s.page].data;
    const glyphs = [];
    for (let i = s.from; i < s.to; i++) {
      const c = data.chars[i];
      if (c.run >= 0 && c.glyph >= 0 && data.editable.has(c.run)) glyphs.push([c.run, c.glyph]);
    }
    if (!glyphs.length) return;
    this.selection = null;
    await this.edit({ op: 'deleteText', page: s.page, glyphs }, s.page);
  }

  async markup(kind) {
    const s = this.selection;
    if (!s || s.empty) return;
    const rects = lineRects(this.pages[s.page].data, s.from, s.to).map((r) => [r.x0, r.y0, r.x1, r.y1]);
    this.selection = null;
    await this.edit({ op: 'markup', page: s.page, rects, kind, color: MARKUP_COLORS[kind] }, s.page);
  }

  async editRunAt(page, at) {
    const data = this.pages[page].data;
    const i = data.chars.findIndex((c) => at.x >= c.x0 - 1 && at.x <= c.x1 + 1 && at.y >= c.y0 - 1 && at.y <= c.y1 + 1);
    const run = i >= 0 ? data.chars[i].run : -1;
    if (run < 0 || !data.editable.has(run)) return;
    const chars = data.chars.filter((c) => c.run === run);
    const text = await prompt(t('Edit text'), t('Text'), chars.map((c) => c.text).join(''));
    if (text === null) return;
    await this.edit({ op: 'replaceRun', page, run, text }, page);
  }

  async addTextAt(page, at) {
    const text = el('textarea', { rows: 4, autofocus: true });
    const family = el('input', { value: this.lastFamily || 'Arial' });
    const size = el('input', { type: 'number', min: 4, max: 200, value: this.lastSize || 12 });
    const bold = el('input', { type: 'checkbox' });
    const italic = el('input', { type: 'checkbox' });
    const color = el('input', { type: 'color', value: this.lastColor || '#000000' });
    const ok = await dialog(t('Add text'), el('div', { class: 'pdf-form' },
      el('label', { class: 'field' }, el('span', null, t('Text')), text),
      el('label', { class: 'field' }, el('span', null, t('Font')), family),
      el('label', { class: 'field' }, el('span', null, t('Size')), size),
      el('label', { class: 'check' }, bold, t('Bold')),
      el('label', { class: 'check' }, italic, t('Italic')),
      el('label', { class: 'field' }, el('span', null, t('Font color')), color)), okCancel());
    if (!ok || !text.value.trim()) return;
    this.lastFamily = family.value;
    this.lastSize = Number(size.value) || 12;
    this.lastColor = color.value;
    const hex = color.value.replace('#', '');
    const rgb = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) || 0);
    await this.edit({
      op: 'addText', page, x: at.x, y: at.y + this.lastSize * 0.8, text: text.value, family: family.value,
      bold: bold.checked, italic: italic.checked, size: this.lastSize, color: [...rgb, 255],
    }, page);
  }

  async noteAt(page, at) {
    const text = el('textarea', { rows: 5, autofocus: true });
    const ok = await dialog(t('Note'), el('label', { class: 'field' }, el('span', null, t('Text')), text), okCancel());
    if (!ok || !text.value.trim()) return;
    await this.edit({ op: 'note', page, x: at.x, y: at.y, text: text.value, author: '' }, page);
  }

  async eraseAt(page, at) {
    const found = await ws.pdfEdit(this.id, { op: 'annotationAt', page, x: at.x, y: at.y });
    if (found.index === null || found.index === undefined) return;
    await this.edit({ op: 'removeAnnotation', page, index: found.index }, page);
  }

  dragImage(e, page, im) {
    e.stopPropagation();
    e.preventDefault();
    this.imageSelection = { page, index: im.index };
    this.drawLayer(page);
    const node = this.pages[page].layer.querySelector('.pdf-image.selected');
    const scaling = e.target.classList.contains('pdf-handle') ||
      (node && this.pointOf(e, page).x > im.rect.x1 - 8 / (this.zoom * PX) && this.pointOf(e, page).y > im.rect.y1 - 8 / (this.zoom * PX));
    const start = this.pointOf(e, page);
    let rect = { ...im.rect };
    const k = this.zoom * PX;
    const move = (ev) => {
      const p = this.pointOf(ev, page);
      const dx = p.x - start.x;
      const dy = p.y - start.y;
      if (scaling) {
        const ratio = (im.rect.x1 - im.rect.x0) / Math.max(1, im.rect.y1 - im.rect.y0);
        const w = Math.max(8, im.rect.x1 - im.rect.x0 + dx);
        const h = ev.shiftKey ? Math.max(8, im.rect.y1 - im.rect.y0 + dy) : w / ratio;
        rect = { x0: im.rect.x0, y0: im.rect.y0, x1: im.rect.x0 + w, y1: im.rect.y0 + h };
      } else {
        rect = { x0: im.rect.x0 + dx, y0: im.rect.y0 + dy, x1: im.rect.x1 + dx, y1: im.rect.y1 + dy };
      }
      if (node) Object.assign(node.style, {
        left: `${rect.x0 * k}px`, top: `${rect.y0 * k}px`, width: `${(rect.x1 - rect.x0) * k}px`, height: `${(rect.y1 - rect.y0) * k}px`,
      });
    };
    const up = async () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      if (Math.abs(rect.x0 - im.rect.x0) + Math.abs(rect.y0 - im.rect.y0) + Math.abs(rect.x1 - im.rect.x1) + Math.abs(rect.y1 - im.rect.y1) < 0.5) return;
      await this.edit({ op: 'placeImage', page, index: im.index, rect: [rect.x0, rect.y0, rect.x1, rect.y1] });
      this.imageSelection = { page, index: im.index };
      this.drawLayer(page);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  async removeImage() {
    const s = this.imageSelection;
    if (!s) return;
    this.imageSelection = null;
    await this.edit({ op: 'removeImage', page: s.page, index: s.index });
  }

  // Inserts a picture file ({name, data}) in the middle of the current page.
  async insertImage(file) {
    const page = this.currentPage();
    const size = this.info.pages[page];
    let w = 200;
    let h = 150;
    try {
      const bitmap = await createImageBitmap(new Blob([file.data]));
      w = bitmap.width * 0.75;
      h = bitmap.height * 0.75;
      bitmap.close();
    } catch {
      // keep the default size
    }
    const fit = Math.min(1, (size.width * 0.6) / w, (size.height * 0.6) / h);
    w *= fit;
    h *= fit;
    const x = (size.width - w) / 2;
    const y = (size.height - h) / 2;
    const result = await ws.pdfInsertImage(this.id, page, [x, y, x + w, y + h], file.data);
    this.setInfo(result.info);
    this.setTool('image');
  }

  rotate(degrees) {
    return this.edit({ op: 'rotate', page: this.currentPage(), degrees });
  }

  insertPage() {
    const page = this.currentPage();
    const size = this.info.pages[page];
    const turned = size.rotate % 180 !== 0;
    return this.edit({ op: 'insertPage', before: page + 1, width: turned ? size.height : size.width, height: turned ? size.width : size.height })
      .then(() => this.scrollTo(page + 1));
  }

  deletePage() {
    if (this.info.pages.length < 2) return null;
    return this.edit({ op: 'deletePage', page: this.currentPage() });
  }

  async movePage(direction) {
    const from = this.currentPage();
    const to = from + direction;
    if (to < 0 || to >= this.info.pages.length) return;
    await this.edit({ op: 'movePage', from, to });
    this.scrollTo(to);
  }

  async properties() {
    const i = this.info;
    const fields = {};
    const row = (key, label) => {
      fields[key] = el('input', { value: i[key] || '' });
      return el('label', { class: 'field' }, el('span', null, label), fields[key]);
    };
    const fact = (label, value) => el('div', { class: 'pdf-fact' }, el('span', null, label), el('span', null, value));
    const ok = await dialog(t('Document properties'), el('div', { class: 'pdf-form' },
      row('title', t('Title')), row('author', t('Author')), row('subject', t('Subject')), row('keywords', t('Keywords')),
      fact(t('Creator'), i.creator || '–'), fact(t('Producer'), i.producer || '–'),
      fact(t('PDF version'), i.version + (i.pdfa ? ` (PDF/A-${i.pdfa})` : '')),
      fact(t('Pages'), String(i.pages.length)),
      fact(t('Encrypted'), i.encrypted ? t('Yes') : t('No')),
      i.repaired ? fact(t('Note'), t('The file was damaged and has been repaired.')) : null), okCancel());
    if (!ok) return;
    const values = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.value]));
    if (['title', 'author', 'subject', 'keywords'].every((k) => values[k] === (i[k] || ''))) return;
    await this.edit({ op: 'setInfo', ...values });
  }

  setTool(tool) {
    this.tool = tool;
    if (tool !== 'image') this.imageSelection = null;
    for (const p of this.pages) this.drawLayer(p.index);
    this.onChange();
  }

  setFormMode(on) {
    this.formMode = on;
    for (const p of this.pages) this.drawLayer(p.index);
    this.onChange();
  }

  // ---------------------------------------------------------------------------
  // Find

  async find(query, backward, caseSensitive) {
    if (!query) return false;
    const q = caseSensitive ? query : query.toLowerCase();
    const count = this.pages.length;
    const from = this.match || this.selection;
    let page = from ? from.page : this.currentPage();
    for (let n = 0; n <= count; n++) {
      const data = await this.pageData(page);
      if (data) {
        const text = caseSensitive ? data.text : data.lower;
        let at;
        if (n === 0 && from) {
          const pos = backward ? data.offsets[from.from] - 1 : data.offsets[Math.min(from.to, data.chars.length) - 1] + 1;
          at = backward ? (pos < 0 ? -1 : text.lastIndexOf(q, pos)) : text.indexOf(q, pos);
        } else {
          at = backward ? text.lastIndexOf(q) : text.indexOf(q);
        }
        if (at >= 0) {
          const first = data.charAt[at];
          const last = data.charAt[at + q.length - 1];
          const old = this.match?.page;
          this.match = { page, from: first, to: last + 1 };
          if (old !== undefined && old !== page) this.drawLayer(old);
          this.selectRange({ page, from: first, to: last + 1 });
          return true;
        }
      }
      page = backward ? (page - 1 + count) % count : (page + 1) % count;
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // Printing: the pages as pictures in the print layout of the program (printing/).

  async printHtml() {
    const sizes = this.info.pages;
    const first = sizes[0];
    const mm = (pt) => (pt * 25.4) / 72;
    const parts = [];
    for (let i = 0; i < sizes.length; i++) {
      const png = await ws.pdfPagePng(this.id, i, 150 / 72);
      parts.push(`<div class="ws-page"><img src="data:image/png;base64,${base64(png)}" alt=""></div>`);
    }
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
@page { size: ${mm(first.width).toFixed(2)}mm ${mm(first.height).toFixed(2)}mm; margin: 0; }
html, body { margin: 0; padding: 0; }
.ws-page { width: ${mm(first.width).toFixed(2)}mm; height: ${mm(first.height).toFixed(2)}mm; overflow: hidden; page-break-after: always; break-after: page; display: flex; align-items: center; justify-content: center; }
.ws-page:last-child { page-break-after: auto; break-after: auto; }
.ws-page img { max-width: 100%; max-height: 100%; }
</style></head><body>${parts.join('')}</body></html>`;
  }

  // Outline for the side pane: [{title, page, top, uri, children}].
  get outline() {
    return this.info?.outline || [];
  }
}

function base64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// Page data from the program, with the characters as objects and the text for finding.
function prepare(data) {
  const chars = data.chars.map(([text, x0, y0, x1, y1, run, glyph, size, angle]) => ({ text, x0, y0, x1, y1, run, glyph, size, angle }));
  const editable = new Set(data.editableRuns);
  const runBoxes = new Map();
  for (const c of chars) {
    if (c.run < 0 || !editable.has(c.run)) continue;
    const b = runBoxes.get(c.run);
    runBoxes.set(c.run, b ? { x0: Math.min(b.x0, c.x0), y0: Math.min(b.y0, c.y0), x1: Math.max(b.x1, c.x1), y1: Math.max(b.y1, c.y1) } : { x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1 });
  }
  // The text: spaces between words and line breaks where the characters leave gaps.
  let text = '';
  const offsets = [];
  const charAt = [];
  chars.forEach((c, i) => {
    const sep = i > 0 ? separator(chars[i - 1], c) : '';
    if (sep && !/\s$/.test(text) && !/^\s/.test(c.text)) {
      text += sep;
      charAt.push(i);
    }
    offsets.push(text.length);
    for (let k = 0; k < c.text.length; k++) charAt.push(i);
    text += c.text;
  });
  return {
    chars, editable, editableRuns: data.editableRuns, runBoxes, links: data.links, annotations: data.annotations,
    images: data.images, fields: data.fields, text, lower: text.toLowerCase(), offsets, charAt,
  };
}

function separator(a, b) {
  const h = Math.max(1, Math.min(a.y1 - a.y0, b.y1 - b.y0));
  const ca = (a.y0 + a.y1) / 2;
  const cb = (b.y0 + b.y1) / 2;
  if (Math.abs(ca - cb) > h * 0.6) return '\n';
  if (b.x0 - a.x1 > h * 0.25 || b.x1 < a.x0) return ' ';
  return '';
}

function textOf(data, from, to) {
  let out = '';
  for (let i = from; i < to; i++) {
    if (i > from) {
      const sep = separator(data.chars[i - 1], data.chars[i]);
      if (sep && !/\s$/.test(out) && !/^\s/.test(data.chars[i].text)) out += sep;
    }
    out += data.chars[i].text;
  }
  return out;
}

// The rectangles of the lines of a range of characters.
function lineRects(data, from, to) {
  if (!data) return [];
  const rects = [];
  let cur = null;
  for (let i = from; i < Math.min(to, data.chars.length); i++) {
    const c = data.chars[i];
    if (c.x1 - c.x0 <= 0 && c.y1 - c.y0 <= 0) continue;
    if (cur && i > from && separator(data.chars[i - 1], c) !== '\n' && c.x0 >= cur.x0 - 2) {
      cur.x0 = Math.min(cur.x0, c.x0);
      cur.x1 = Math.max(cur.x1, c.x1);
      cur.y0 = Math.min(cur.y0, c.y0);
      cur.y1 = Math.max(cur.y1, c.y1);
    } else {
      cur = { x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1 };
      rects.push(cur);
    }
  }
  return rects;
}

// The character at a point, or the nearest one (lines count more than columns).
function nearestChar(data, at) {
  let best = -1;
  let bestDistance = Infinity;
  data.chars.forEach((c, i) => {
    const dx = at.x < c.x0 ? c.x0 - at.x : at.x > c.x1 ? at.x - c.x1 : 0;
    const dy = at.y < c.y0 ? c.y0 - at.y : at.y > c.y1 ? at.y - c.y1 : 0;
    const d = dx + dy * 4;
    if (d < bestDistance) {
      bestDistance = d;
      best = i;
    }
  });
  return best;
}
