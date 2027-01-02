// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// The text editor: an editable HTML element that holds the document. The document is kept as
// a small, well-defined subset of HTML (see sanitize.js):
//   paragraphs   <p>, <h1>..<h6> with inline styles (alignment, spacing, indents) and
//                data-style (paragraph style)
//   lists        <ul>/<ol> with <li>; class "ml-..." for multilevel numbering schemes
//   tables       <table> with <tr>/<td> (colspan, rowspan, styles), <thead> for header rows
//   pictures     <img> with a data: URI, width/height, data-wrap (inline/left/right)
//   runs         <span style="..."> for character formats, <a href>, <b>/<i>/<u>/<s>/<sub>/<sup>
//   page breaks  <hr class="ws-page-break">
//   notes etc.   <sup class="ws-note" data-kind data-id> (kept from TextPAD files)
//   changes      <ins>/<del> with data-author and data-date (track changes, revisions.js)
//
// Undo and redo use snapshots of the document (history.js) so that every command, including
// those that change the DOM directly, can be undone the same way.

import { bookmarkTarget } from './bookmarks.js';
import { insertTracked, markDeleted, markInserted, mergeAdjacent, revisionOf } from './revisions.js';
import { History } from './history.js';
import { installTextDrag } from './textdrag.js';
import { fxAt, fxTokens, layoutTabs, setParagraphOptions } from './formatting.js';
import { sanitizeFragment, cleanForSave } from './sanitize.js';
import { numberCaptions } from './captions.js';
import { updateFormulas } from './tables.js';
import { numberHeadings } from './headings.js';
import { definitionOf, definitionToString, demoteItem, fragmentItems, insertItems, isList, levelOf, MAX_LEVELS, promoteItem,
  listsNeedRepair, removeNumber, renumberLists, repairLists, shiftDefinition, topList } from './lists.js';

export const BLOCK_TAGS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'PRE', 'BLOCKQUOTE', 'DIV']);

export class Editor extends EventTarget {
  constructor(root) {
    super();
    this.root = root;
    this.history = new History(this);
    this.readOnly = false;
    this.autoList = true;
    // Track changes: typed text is marked as inserted, deleted text stays as a deletion.
    this.trackChanges = false;
    this.pasteMode = 'keep';   // the default of pasting: keep, merge or text (settings)
    this.revisionAuthor = () => '';
    // Further editable areas outside the text (notes, headers and footers): the formatting
    // commands work there too. A change in an area is reported as an 'areachange' event.
    this.areas = new Set();
    root.contentEditable = 'true';
    root.spellcheck = false;
    document.execCommand('defaultParagraphSeparator', false, 'p');
    document.execCommand('styleWithCSS', false, false);

    root.addEventListener('beforeinput', (e) => this.onBeforeInput(e));
    root.addEventListener('input', (e) => {
      // the tabs of the paragraph at once (not a frame later): no jump of the line while typing
      const block = this.tabBlock();
      if (block && (block.querySelector('span.ws-tab') || (e.data || '').includes('\t') || block.textContent.includes('\t'))) layoutTabs(root, [block]);
      this.changed('input');
    });
    root.addEventListener('keydown', (e) => this.onKeyDown(e));
    root.addEventListener('paste', (e) => this.onPaste(e));
    root.addEventListener('copy', (e) => this.onCopy(e, false));
    root.addEventListener('cut', (e) => this.onCopy(e, true));
    root.addEventListener('drop', (e) => this.onDrop(e));
    installTextDrag(this);
    root.addEventListener('click', (e) => this.onClick(e));
    document.addEventListener('selectionchange', () => {
      // a dialog or menu with the focus keeps the last selection of the text (to be formatted)
      if (this.hasFocusInside() && this.focusInArea()) {
        this.lastRange = this.range()?.cloneRange() || this.lastRange;
        this.dispatchEvent(new Event('selection'));
      } else if (this.currentArea()) {
        this.dispatchEvent(new Event('selection'));
      }
    });
    // While the focus is elsewhere (the font box, a menu, a dialog), the selection stays visible
    // in grey, as in Word.
    document.addEventListener('focusin', (e) => this.showInactiveSelection(!root.contains(e.target)));
    window.addEventListener('blur', () => this.showInactiveSelection(false));
  }

  showInactiveSelection(show) {
    if (!window.Highlight || !window.CSS?.highlights) return;
    const r = this.lastRange;
    if (show && r && !r.collapsed && this.root.contains(r.commonAncestorContainer)) CSS.highlights.set('ws-inactive-selection', new Highlight(r.cloneRange()));
    else CSS.highlights.delete('ws-inactive-selection');
  }

  // ---------------------------------------------------------------------------
  // Content
  // ---------------------------------------------------------------------------

  setHtml(html) {
    this.root.innerHTML = '';
    this.root.append(sanitizeFragment(html));
    mergeAdjacent(this.root);
    repairLists(this.root);
    this.ensureParagraph();
    this.renumber();
    this.history.reset();
    this.dispatchEvent(new Event('content'));
  }

  // The document as clean HTML (without the page layout helpers).
  html() {
    return cleanForSave(this.root).innerHTML;
  }

  ensureParagraph() {
    if (!this.root.firstElementChild) {
      this.root.append(document.createElement('p'));
      this.root.firstElementChild.append(document.createElement('br'));
    }
  }

  // The paragraph (or cell) of the caret, for the tabs.
  tabBlock() {
    const sel = window.getSelection();
    if (!sel.rangeCount) return null;
    let n = sel.anchorNode;
    if (n && n.nodeType !== Node.ELEMENT_NODE) n = n.parentElement;
    const block = n?.closest?.('p, h1, h2, h3, h4, h5, h6, li, td, th, blockquote');
    return block && this.root.contains(block) ? block : null;
  }

  changed(reason) {
    this.ensureParagraph();
    if (reason !== 'input' && listsNeedRepair(this.root)) this.keepSelection(() => repairLists(this.root));
    this.renumber();
    this.dispatchEvent(new CustomEvent('change', { detail: reason }));
  }

  // Runs fn (which moves nodes) and puts the selection back on the same text positions.
  keepSelection(fn) {
    const sel = window.getSelection();
    const r = sel.rangeCount ? sel.getRangeAt(0) : null;
    const points = r ? [[r.startContainer, r.startOffset], [r.endContainer, r.endOffset]] : null;
    const result = fn();
    if (points && points.every(([n]) => n.isConnected)) {
      try {
        const nr = document.createRange();
        nr.setStart(...points[0]);
        nr.setEnd(...points[1]);
        sel.removeAllRanges();
        sel.addRange(nr);
      } catch {
        // the positions do not exist any more
      }
    }
    return result;
  }

  // The numbers of the lists in the text and the areas.
  renumber() {
    renumberLists(this.root);
    numberHeadings(this.root, this.headingNumbering || null);
    numberCaptions(this.root);
    if (this.root.querySelector('span.ws-formula')) updateFormulas(this.root, this.lang || document.documentElement.lang);
    for (const area of this.areas) if (area.isConnected && area.querySelector('li')) renumberLists(area);
  }

  hasFocusInside() {
    const sel = window.getSelection();
    return sel.rangeCount > 0 && this.root.contains(sel.anchorNode);
  }

  // The editable element that contains a node: the text or one of the areas.
  areaOf(node) {
    if (!node) return null;
    if (this.root.contains(node)) return this.root;
    for (const area of this.areas) if (area.isConnected && area.contains(node)) return area;
    return null;
  }

  // The area with the selection (null if the selection is elsewhere).
  currentArea() {
    const sel = window.getSelection();
    return sel.rangeCount ? this.areaOf(sel.anchorNode) : null;
  }

  range() {
    const sel = window.getSelection();
    if (!sel.rangeCount) return null;
    const r = sel.getRangeAt(0);
    const area = this.areaOf(r.commonAncestorContainer);
    return area ? r : null;
  }

  // True if the keyboard focus is in the text or one of the areas (not in a dialog or field).
  focusInArea() {
    const active = document.activeElement;
    if (!active || active === document.body) return true;
    return !!this.areaOf(active);
  }

  // Puts the focus back into the text, at the last known position.
  focus() {
    if (this.currentArea()) return;
    this.root.focus({ preventScroll: true });
    if (this.lastRange && this.root.contains(this.lastRange.startContainer)) {
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(this.lastRange);
    }
  }

  // ---------------------------------------------------------------------------
  // Selection as character offsets (survives DOM changes such as page layout and undo)
  // ---------------------------------------------------------------------------

  // Counts the positions before a point. Characters, pictures and breaks count one each, and
  // so does the end of every paragraph; the spacers of the page layout count nothing.
  offsetOf(node, offset) {
    let count = 0;
    let found = null;
    const visit = (n) => {
      if (n.nodeType === Node.TEXT_NODE) {
        if (n === node) found = count + Math.min(offset, n.length);
        else if (!inSpacer(n)) count += n.length;
        return;
      }
      if (n.nodeType !== Node.ELEMENT_NODE) return;
      if (n !== this.root && isAtomic(n)) {
        if (n === node) found = count;
        else if (!n.classList.contains('ws-push')) count += 1;
        return;
      }
      const kids = n.childNodes;
      for (let i = 0; i < kids.length; i++) {
        if (n === node && i === offset) {
          found = count;
          return;
        }
        visit(kids[i]);
        if (found !== null) return;
      }
      if (n === node) {
        found = count;
        return;
      }
      if (isBlockElement(n)) count += 1;
    };
    visit(this.root);
    return found ?? count;
  }

  // The DOM point of an offset from offsetOf().
  pointAt(target) {
    let count = 0;
    let result = null;
    const visit = (n) => {
      if (n.nodeType === Node.TEXT_NODE) {
        if (inSpacer(n)) return;
        if (count + n.length >= target) result = { node: n, offset: target - count };
        else count += n.length;
        return;
      }
      if (n.nodeType !== Node.ELEMENT_NODE) return;
      if (n !== this.root && isAtomic(n)) {
        if (n.classList.contains('ws-push')) return;
        if (count >= target) result = { node: n.parentNode, offset: [...n.parentNode.childNodes].indexOf(n) };
        else count += 1;
        return;
      }
      for (const kid of n.childNodes) {
        visit(kid);
        if (result) return;
      }
      if (n !== this.root && count >= target) {
        result = { node: n, offset: n.childNodes.length };
        return;
      }
      if (isBlockElement(n)) count += 1;
    };
    visit(this.root);
    return result ?? { node: this.root, offset: this.root.childNodes.length };
  }

  saveSelection() {
    const r = this.range() || (this.lastRange && this.root.contains(this.lastRange.startContainer) ? this.lastRange : null);
    if (!r) return null;
    return {
      start: this.offsetOf(r.startContainer, r.startOffset),
      end: this.offsetOf(r.endContainer, r.endOffset),
    };
  }

  restoreSelection(saved) {
    if (!saved) return;
    const a = this.pointAt(saved.start);
    const b = saved.end === saved.start ? a : this.pointAt(saved.end);
    const r = document.createRange();
    try {
      r.setStart(a.node, a.offset);
      r.setEnd(b.node, b.offset);
    } catch {
      return;
    }
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    this.lastRange = r.cloneRange();
  }

  // ---------------------------------------------------------------------------
  // Commands
  // ---------------------------------------------------------------------------

  // Runs a change as one undo step.
  edit(fn) {
    if (this.readOnly) return undefined;
    this.focus();
    this.history.record();
    const area = this.currentArea();
    const result = fn();
    if (area && area !== this.root) this.dispatchEvent(new CustomEvent('areachange', { detail: area }));
    this.changed('command');
    this.history.record(true);
    return result;
  }

  exec(command, value = null) {
    return this.edit(() => document.execCommand(command, false, value));
  }

  queryState(command) {
    try {
      return document.queryCommandState(command);
    } catch {
      return false;
    }
  }

  // Applies one CSS property to the selected text (font family, size, letter spacing, ...).
  // Without a selection, the format applies to the word at the cursor.
  setInlineStyle(property, value) {
    this.formatInline((span) => {
      span.style.setProperty(property, value);
      if (!span.style.length) span.removeAttribute('style');
    }, (inner) => {
      inner.style.removeProperty(property);
      if (!inner.getAttribute('style')) inner.removeAttribute('style');
    }, (span) => {
      span.style.setProperty(property, value);
    }, (parent, span) => {
      parent.style.removeProperty(property);
      for (const p of span.style) parent.style.setProperty(p, span.style.getPropertyValue(p));
    });
  }

  // Underline or strikethrough (command 'underline' or 'strikeThrough') with a line style,
  // thickness and colour: props {style, thickness, color} as CSS values ('' = the default);
  // null removes the line. The lines are <u> and <s> elements, so that an underline and a
  // strikethrough on the same text keep their own styles.
  setLine(command, props) {
    this.edit(() => {
      const r = this.range();
      if (!r) return;
      if (r.collapsed) this.selectWordAtCursor();
      document.execCommand('styleWithCSS', false, false);
      if (this.queryState(command)) document.execCommand(command, false, null);
      if (!props) return;
      if (!this.queryState(command)) document.execCommand(command, false, null);
      const range = this.range();
      if (!range || range.collapsed) return;
      const selector = command === 'underline' ? 'u' : 's, strike';
      for (const line of (this.currentArea() || this.root).querySelectorAll(selector)) {
        if (!range.intersectsNode(line)) continue;
        for (const [name, value] of [['text-decoration-style', props.style], ['text-decoration-thickness', props.thickness], ['text-decoration-color', props.color]]) {
          if (value) line.style.setProperty(name, value);
          else line.style.removeProperty(name);
        }
        if (!line.getAttribute('style')) line.removeAttribute('style');
      }
    });
  }

  // The style of the underline or strikethrough at the selection ({style, thickness, color}, '' =
  // default), or null if the text has no such line.
  lineAtCursor(command) {
    if (!this.queryState(command)) return null;
    const r = this.range() || this.lastRange;
    let node = r?.startContainer;
    if (node && node.nodeType !== Node.ELEMENT_NODE) node = node.parentElement;
    else if (node && r && !r.collapsed && node.childNodes[r.startOffset]) {
      const child = node.childNodes[r.startOffset];
      node = child.nodeType === Node.ELEMENT_NODE ? (child.querySelector(command === 'underline' ? 'u' : 's, strike') || child) : node;
    }
    const want = command === 'underline' ? 'underline' : 'line-through';
    for (let n = node; n && n !== this.root; n = n.parentElement) {
      const line = n.style?.textDecorationLine || n.style?.textDecoration || '';
      const tagged = command === 'underline' ? n.nodeName === 'U' : n.nodeName === 'S' || n.nodeName === 'STRIKE';
      if (tagged || line.includes(want)) {
        return { style: n.style.textDecorationStyle || '', thickness: n.style.textDecorationThickness || '', color: n.style.textDecorationColor || '' };
      }
    }
    return { style: '', thickness: '', color: '' };
  }

  // The language of the selected text (or the word at the cursor), as Word's "Language": lang
  // on spans; noProof: spelling and grammar are not checked (spellcheck="false").
  setLanguage(lang, noProof = false) {
    const set = (span) => {
      if (lang) span.setAttribute('lang', lang);
      else span.removeAttribute('lang');
      if (noProof) span.setAttribute('spellcheck', 'false');
      else span.removeAttribute('spellcheck');
    };
    this.formatInline(set, (inner) => {
      if (inner.nodeName === 'SPAN' || inner.nodeName === 'B' || inner.nodeName === 'I' || inner.nodeName === 'U' || inner.nodeName === 'A') {
        inner.removeAttribute('lang');
        inner.removeAttribute('spellcheck');
      }
    }, set, (parent, span) => {
      set(parent);
      for (const p of span.style) parent.style.setProperty(p, span.style.getPropertyValue(p));
    }, '[lang], [spellcheck]');
  }

  // Applies a character style (span data-style); an empty id removes the character styles.
  applyCharacterStyle(id) {
    this.formatInline((span) => {
      if (id) span.dataset.style = id;
    }, (inner) => {
      if (inner.nodeName === 'SPAN') delete inner.dataset.style;
    }, (span) => {
      if (id) span.dataset.style = id;
    }, (parent, span) => {
      if (span.dataset.style) parent.dataset.style = span.dataset.style;
      else delete parent.dataset.style;
      for (const p of span.style) parent.style.setProperty(p, span.style.getPropertyValue(p));
    });
  }

  // Formats the selection (or the word at the cursor) with spans: apply(span) formats a new
  // span, clear(inner) removes the format from formatted text inside it, empty(span) formats the
  // empty span at a collapsed cursor, merge(parent, span) moves the format into a parent span.
  formatInline(apply, clear, empty, merge, innerSelector = '[style], span[data-style]') {
    this.edit(() => {
      const r = this.range();
      if (!r) return;
      if (r.collapsed) this.selectWordAtCursor();
      const current = this.range();
      if (!current || current.collapsed) {
        // Nothing to format: insert an empty run with the format so that typing uses it.
        const span = document.createElement('span');
        empty(span);
        span.append(document.createTextNode('\u200b'));
        current?.insertNode(span);
        const sel = window.getSelection();
        const nr = document.createRange();
        nr.setStart(span.firstChild, 1);
        nr.collapse(true);
        sel.removeAllRanges();
        sel.addRange(nr);
        return;
      }
      // The selection as runs of whole inline nodes (the inline elements at its ends are split),
      // each run in one span. (The browser's own commands, such as fontName, also change the
      // format around the selection: they remove the font of the paragraph and of the spans.)
      let first = null;
      let last = null;
      for (const run of this.selectedRuns(current)) {
        let span;
        if (run.length === 1 && isPlainSpan(run[0])) {
          span = run[0];
          apply(span);
        } else {
          span = document.createElement('span');
          apply(span);
          run[0].before(span);
          span.append(...run);
        }
        for (const inner of span.querySelectorAll(innerSelector)) clear(inner);
        first = first || span;
        last = span;
        // A span directly inside another span with only this child: merge them.
        const parent = span.parentElement;
        if (parent && parent.nodeName === 'SPAN' && parent.childNodes.length === 1 && isPlainSpan(parent)) {
          merge(parent, span);
          if (!parent.getAttribute('style')) parent.removeAttribute('style');
          while (span.firstChild) parent.insertBefore(span.firstChild, span);
          span.remove();
          if (first === span) first = parent;
          if (last === span) last = parent;
        }
      }
      if (first && last) {
        const sel = window.getSelection();
        const nr = document.createRange();
        nr.setStartBefore(first);
        nr.setEndAfter(last);
        sel.removeAllRanges();
        sel.addRange(nr);
      }
    });
  }

  // Word's "Grow Font" / "Shrink Font": every part of the selection gets the next larger or
  // smaller size of the size list (above 72 pt in steps of 10, below 8 pt in steps of 1), so
  // that different sizes stay different.
  stepFontSize(up) {
    const r = this.range() || this.lastRange;
    if (!r) return;
    this.focus();
    if (this.range()?.collapsed) this.selectWordAtCursor();
    const current = this.range();
    if (!current || current.collapsed) {
      const size = nextFontSize(parseFloat(getComputedStyle(this.styleAtCursor()?.element || this.root).fontSize) * 0.75, up);
      this.setInlineStyle('font-size', `${size}pt`);
      return;
    }
    this.edit(() => {
      const runs = this.selectedRuns(current);
      if (!runs.length) return;
      const startMark = document.createComment('');
      const endMark = document.createComment('');
      runs[0][0].before(startMark);
      runs[runs.length - 1][runs[runs.length - 1].length - 1].after(endMark);
      for (const run of runs) {
        for (const node of run) {
          const texts = node.nodeType === Node.TEXT_NODE ? [node] : textNodesOf(node);
          for (const text of texts) {
            if (!text.data.replace(/\u200b/g, '') || text.parentElement?.closest('[contenteditable="false"]')) continue;
            const parent = text.parentElement;
            const size = `${nextFontSize(parseFloat(getComputedStyle(parent).fontSize) * 0.75, up)}pt`;
            if (isPlainSpan(parent) && parent.childNodes.length === 1) {
              parent.style.setProperty('font-size', size);
            } else {
              const span = document.createElement('span');
              span.style.setProperty('font-size', size);
              text.before(span);
              span.append(text);
            }
          }
        }
      }
      const sel = window.getSelection();
      const nr = document.createRange();
      nr.setStartAfter(startMark);
      nr.setEndBefore(endMark);
      sel.removeAllRanges();
      sel.addRange(nr);
      startMark.remove();
      endMark.remove();
    });
  }

  // Word's "Change Case": 'sentence' (first letter of a sentence upper case), 'lower', 'upper',
  // 'title' (every word capitalized), 'toggle' (swaps), 'cycle' (Shift+F3: lower case → upper
  // case → capitalized → lower case). Without a selection, the word at the cursor.
  changeCase(mode) {
    this.focus();
    if (this.range()?.collapsed) this.selectWordAtCursor();
    const r = this.range();
    if (!r || r.collapsed) return;
    this.edit(() => {
      const parts = [];
      const root = r.commonAncestorContainer;
      const texts = root.nodeType === Node.TEXT_NODE ? [root] : textNodesOf(root).filter((t) => r.intersectsNode(t));
      for (const t of texts) {
        if (t.parentElement?.closest('[contenteditable="false"]')) continue;
        const start = t === r.startContainer ? r.startOffset : 0;
        const end = t === r.endContainer ? r.endOffset : t.length;
        if (end > start) parts.push({ t, start, end });
      }
      if (!parts.length) return;
      const lang = (parts[0].t.parentElement?.closest('[lang]')?.lang || document.documentElement.lang || 'en');
      let how = mode;
      if (mode === 'cycle') {
        const all = parts.map((p) => p.t.data.slice(p.start, p.end)).join('');
        const lower = all.toLocaleLowerCase(lang);
        const upper = all.toLocaleUpperCase(lang);
        how = all === upper && all !== lower ? 'title' : all === lower ? 'upper' : all === caseText(all, 'title', lang, '') ? 'lower' : 'upper';
      }
      // the text of the paragraph before the selection (for sentences and words)
      const block = this.blockOf(parts[0].t);
      let before = '';
      if (block) {
        const pre = document.createRange();
        pre.setStart(block, 0);
        pre.setEnd(parts[0].t, parts[0].start);
        before = pre.toString().slice(-40);
      }
      let startNode = null;
      let startOffset = 0;
      let endNode = null;
      let endOffset = 0;
      for (const p of parts) {
        const old = p.t.data.slice(p.start, p.end);
        const text = caseText(old, how, lang, before);
        before = (before + old).slice(-40);
        p.t.data = p.t.data.slice(0, p.start) + text + p.t.data.slice(p.end);
        if (!startNode) {
          startNode = p.t;
          startOffset = p.start;
        }
        endNode = p.t;
        endOffset = p.start + text.length;
      }
      const sel = window.getSelection();
      const nr = document.createRange();
      nr.setStart(startNode, startOffset);
      nr.setEnd(endNode, endOffset);
      sel.removeAllRanges();
      sel.addRange(nr);
    });
  }

  // Word's "Clear Formatting" for characters (Ctrl+Space): bold, italic, underline, fonts,
  // sizes, colours and character styles of the selection are removed; links, comments,
  // citations and tracked changes stay.
  clearCharacterFormat() {
    this.focus();
    if (this.range()?.collapsed) this.selectWordAtCursor();
    const current = this.range();
    if (!current || current.collapsed) return;
    this.edit(() => {
      const runs = this.selectedRuns(current);
      if (!runs.length) return;
      const startMark = document.createComment('');
      const endMark = document.createComment('');
      runs[0][0].before(startMark);
      runs[runs.length - 1][runs[runs.length - 1].length - 1].after(endMark);
      const clean = (node) => {
        if (node.nodeType !== Node.ELEMENT_NODE || node.getAttribute('contenteditable') === 'false') return;
        for (const child of [...node.childNodes]) clean(child);
        if (FORMAT_TAGS.has(node.nodeName) || isPlainSpan(node)) {
          node.replaceWith(...node.childNodes);
        } else if (node.nodeName === 'SPAN' || node.nodeName === 'A' || node.nodeName === 'INS' || node.nodeName === 'DEL') {
          node.removeAttribute('style');
          if (node.nodeName === 'SPAN') delete node.dataset.style;
        }
      };
      for (const run of runs) for (const node of run) clean(node);
      const sel = window.getSelection();
      const nr = document.createRange();
      nr.setStartAfter(startMark);
      nr.setEndBefore(endMark);
      sel.removeAllRanges();
      sel.addRange(nr);
      startMark.remove();
      endMark.remove();
    });
  }

  // The selected content as runs of adjacent inline nodes (text and inline elements). The inline
  // elements at both ends of the range are split, so that every node of a run lies wholly in the
  // selection; blocks (paragraphs, list items, cells) are never split. Non-editable elements
  // (equations, citations) are whole nodes.
  selectedRuns(range) {
    const area = this.areaOf(range.startContainer) || this.root;
    const startMark = document.createComment('s');
    const endMark = document.createComment('e');
    const end = range.cloneRange();
    end.collapse(false);
    end.insertNode(endMark);
    const start = range.cloneRange();
    start.collapse(true);
    start.insertNode(startMark);
    liftMark(startMark, area, true);
    liftMark(endMark, area, false);
    const runs = [];
    let run = null;
    const walker = document.createTreeWalker(area, NodeFilter.SHOW_ALL);
    walker.currentNode = startMark;
    let n = walker.nextNode();
    while (n && n !== endMark) {
      if (n.nodeType === Node.COMMENT_NODE || isContainer(n)) {
        if (n.nodeType === Node.ELEMENT_NODE) run = null;
        n = walker.nextNode();
        continue;
      }
      // an inline node: one node of a run; its content is not visited
      const usable = n.nodeType === Node.ELEMENT_NODE ? n.nodeName !== 'BR'
        : n.nodeType === Node.TEXT_NODE && n.data !== '' && !(STRUCTURE.has(n.parentNode?.nodeName) && !n.data.trim());
      if (usable) {
        if (run && run[run.length - 1].nextSibling === n) run.push(n);
        else runs.push(run = [n]);
      } else {
        run = null;
      }
      let skip = n;
      while (skip.lastChild) skip = skip.lastChild;
      walker.currentNode = skip;
      if (skip.contains(endMark) || n.contains(endMark)) break;
      n = walker.nextNode();
    }
    startMark.remove();
    endMark.remove();
    return runs;
  }

  selectWordAtCursor() {
    const sel = window.getSelection();
    if (!sel.rangeCount || !sel.isCollapsed) return;
    const node = sel.anchorNode;
    if (!node || node.nodeType !== Node.TEXT_NODE) return;
    const text = node.data;
    let a = sel.anchorOffset;
    let b = a;
    const word = /[\p{L}\p{N}_'-]/u;
    while (a > 0 && word.test(text[a - 1])) a--;
    while (b < text.length && word.test(text[b])) b++;
    if (a === b) return;
    const r = document.createRange();
    r.setStart(node, a);
    r.setEnd(node, b);
    sel.removeAllRanges();
    sel.addRange(r);
  }

  // The computed style at the cursor (for the ribbon).
  styleAtCursor() {
    const r = this.range() || this.lastRange;
    if (!r) return null;
    let node = r.startContainer;
    if (node.nodeType !== Node.ELEMENT_NODE) node = node.parentElement;
    else if (!r.collapsed && node.childNodes[r.startOffset]) {
      // a selection that starts before a child (e.g. a whole paragraph): the format of its first text
      const child = node.childNodes[r.startOffset];
      const walker = document.createTreeWalker(child, NodeFilter.SHOW_TEXT);
      const text = child.nodeType === Node.TEXT_NODE ? child : walker.nextNode();
      if (text?.parentElement && r.intersectsNode(text)) node = text.parentElement;
    }
    if (!node || !this.areaOf(node)) return null;
    return { element: node, style: getComputedStyle(node), block: this.blockOf(node) };
  }

  // The paragraph (or list item, heading, cell paragraph) that contains a node.
  blockOf(node) {
    let n = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
    while (n && n !== this.root && !this.areas.has(n)) {
      if (BLOCK_TAGS.has(n.nodeName)) return n;
      if (n.nodeName === 'TD' || n.nodeName === 'TH') return n;
      n = n.parentElement;
    }
    return null;
  }

  // The paragraphs touched by the selection.
  selectedBlocks() {
    const r = this.range() || this.lastRange;
    if (!r) return [];
    const start = this.blockOf(r.startContainer);
    const end = this.blockOf(r.endContainer);
    if (!start) return [];
    if (start === end) return [start];
    const blocks = [];
    const walker = document.createTreeWalker(this.areaOf(start) || this.root, NodeFilter.SHOW_ELEMENT, {
      acceptNode: (n) => (BLOCK_TAGS.has(n.nodeName) && !hasBlockChild(n) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP),
    });
    walker.currentNode = start;
    let n = start;
    while (n) {
      blocks.push(n);
      if (n === end || n.contains(end)) break;
      n = walker.nextNode();
    }
    return blocks;
  }

  // Sets CSS properties on the selected paragraphs.
  setBlockStyle(properties) {
    this.edit(() => {
      for (const block of this.selectedBlocks()) {
        for (const [p, v] of Object.entries(properties)) {
          if (v === null || v === '') block.style.removeProperty(p);
          else block.style.setProperty(p, v);
        }
        if (!block.getAttribute('style')) block.removeAttribute('style');
      }
    });
  }

  // The options of the selected paragraphs (formatting.js: keep with next, borders, tabs, ...).
  setParagraphOptions(options) {
    this.edit(() => {
      for (const block of this.selectedBlocks()) setParagraphOptions(block, options);
    });
  }

  // The character effects of the selection (formatting.js): outline, shadow, emboss, engrave,
  // hidden, border and emphasis marks; [] removes them.
  setEffects(tokens) {
    const value = fxTokens(tokens.join(' ')).join(' ');
    // an empty data-fx ends the effects of an outer span; where there is none, it goes away below
    const set = (span) => span.setAttribute('data-fx', value);
    this.formatInline(set, (inner) => {
      if (inner.nodeName === 'SPAN') inner.removeAttribute('data-fx');
    }, set, (parent, span) => {
      if (span.hasAttribute('data-fx')) parent.setAttribute('data-fx', span.getAttribute('data-fx'));
      else parent.removeAttribute('data-fx');
      for (const p of span.style) parent.style.setProperty(p, span.style.getPropertyValue(p));
    }, '[data-fx]');
    if (!value) {
      for (const span of this.root.querySelectorAll('span[data-fx=""]')) {
        if (fxAt(span.parentElement, this.root).length) continue;
        span.removeAttribute('data-fx');
        if (!span.attributes.length) span.replaceWith(...span.childNodes);
      }
    }
  }

  // The effects at the cursor.
  effectsAtCursor() {
    const r = this.range() || this.lastRange;
    return r ? fxAt(r.startContainer, this.root) : [];
  }

  // Changes the left indent of the paragraphs (lists change their level instead).
  indent(delta) {
    const blocks = this.selectedBlocks();
    if (blocks.length && blocks.every((b) => b.closest('li'))) {
      this.changeListLevel(delta);
      return;
    }
    this.edit(() => {
      for (const block of blocks) {
        const current = parseFloat(block.style.marginLeft) || 0;
        const next = Math.max(0, current + delta * 48);
        if (next) block.style.marginLeft = next + 'px';
        else block.style.removeProperty('margin-left');
      }
    });
  }

  // Applies a paragraph style: heading levels become <h1>..<h6>, the others <p data-style>.
  applyParagraphStyle(style) {
    this.edit(() => {
      const tag = style.headingLevel ? `H${style.headingLevel}` : 'P';
      for (const block of this.selectedBlocks()) {
        let target = block;
        if (block.nodeName === 'LI' || block.nodeName === 'TD' || block.nodeName === 'TH') {
          // list items and cells keep their element; the style is a data attribute only
          if (style.id === 'normal') delete target.dataset.style;
          else target.dataset.style = style.id;
          continue;
        }
        if (block.nodeName !== tag) target = renameElement(block, tag);
        if (style.id === 'normal' || /^heading[1-6]$/.test(style.id)) delete target.dataset.style;
        else target.dataset.style = style.id;
      }
    });
  }

  // Inserts HTML at the cursor (sanitized first).
  insertHtml(html) {
    this.edit(() => this.insertHtmlHere(html));
  }

  // Pastes clipboard content ({html, text}) as one undo step, as in Word: 'keep' keeps the
  // formatting of the source, 'merge' takes the format of the text where it is pasted (bold,
  // italic, underline, links, lists and tables stay), 'text' inserts the text only. Fires
  // 'pasted' with {clip, mode} afterwards (for the paste options button).
  paste(clip, mode = 'keep') {
    if (this.readOnly || (!clip.html && !clip.text)) return;
    if (!clip.html && mode !== 'text') mode = 'text';
    this.focus();
    this.lastPaste = { selection: this.saveSelection() };
    this.edit(() => {
      if (mode === 'text') this.insertTextHere(clip.text || htmlToText(clip.html));
      else this.insertHtmlHere(mode === 'merge' ? mergeFormatting(clip.html) : clip.html);
    });
    this.dispatchEvent(new CustomEvent('pasted', { detail: { clip, mode } }));
  }

  // The paste options after pasting: the paste is undone and done again in another way.
  repaste(clip, mode) {
    const before = this.lastPaste?.selection;
    this.undo();
    if (before) this.restoreSelection(before);
    this.paste(clip, mode);
  }

  // Plain text at the cursor: lines become paragraphs (line breaks in tracked changes).
  insertTextHere(text) {
    if (this.trackChanges) {
      const holder = document.createElement('div');
      holder.textContent = text;
      this.insertHtmlHere(holder.innerHTML.replace(/\r?\n/g, '<br>'));
    } else if (!/[\r\n]/.test(text) && this.range()) {
      // one line: a text node at the cursor (insertText of WebKit removes spaces before it)
      const r = this.range();
      r.deleteContents();
      const node = document.createTextNode(text);
      r.insertNode(node);
      const caret = document.createRange();
      caret.setStart(node, node.length);
      caret.collapse(true);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(caret);
    } else document.execCommand('insertText', false, text);
  }

  insertHtmlHere(html) {
    {
      const fragment = sanitizeFragment(html);
      const holder = document.createElement('div');
      holder.append(fragment);
      unwrapInline(holder, html);
      repairLists(holder);
      const r = this.range();
      const startNode = r && (r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement);
      const li = startNode?.closest('li');
      const area = r && this.areaOf(r.startContainer);
      const hasBlocks = [...holder.childNodes].some((n) => n.nodeType === 1 && (BLOCK_TAGS.has(n.nodeName) || isList(n) || n.nodeName === 'TABLE'));
      if (li && area && area.contains(li) && hasBlocks) {
        // in a list: every pasted paragraph or item becomes an item of this list (as in Word)
        const caret = insertItems(r, fragmentItems(holder));
        repairLists(topList(li, area)?.parentElement || area);
        const nr = document.createRange();
        nr.setStartBefore(caret);
        nr.collapse(true);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(nr);
        caret.remove();
        return;
      }
      if (this.trackChanges) {
        markInserted(holder, this.revisionAuthor());
        if (r && !r.collapsed) {
          markDeleted(r, this.revisionAuthor());
          r.collapse(false);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(r);
        }
        afterDeletion(r);
      }
      if (!hasBlocks && !this.trackChanges && r) {
        // text without paragraphs: inserted as it is (insertHTML of WebKit adds the computed
        // font size and family of the place to every piece)
        r.deleteContents();
        const nodes = [...holder.childNodes];
        if (!nodes.length) return;
        const fragment = document.createDocumentFragment();
        fragment.append(...nodes);
        r.insertNode(fragment);
        const caret = document.createRange();
        caret.setStartAfter(nodes[nodes.length - 1]);
        caret.collapse(true);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(caret);
        return;
      }
      document.execCommand('insertHTML', false, holder.innerHTML);
      if (area) repairLists(area);
    }
  }

  // The list items of the selection (those with text of their own).
  selectedItems() {
    const items = [];
    for (const block of this.selectedBlocks()) {
      const li = block.closest('li');
      if (li && !items.includes(li)) items.push(li);
    }
    return items;
  }

  // Tab and Shift+Tab in lists, the buttons for the indent: the level of the items.
  changeListLevel(delta) {
    this.edit(() => {
      const area = this.currentArea() || this.root;
      let items = this.selectedItems();
      // the outermost selected items only (their sub-items move with them)
      items = items.filter((li) => !items.some((o) => o !== li && o.contains(li)));
      this.keepSelection(() => {
        if (delta > 0) {
          for (const li of items) if (levelOf(li, area) < MAX_LEVELS - 1) demoteItem(li, area);
        } else {
          for (const li of items.reverse()) promoteItem(li, area);
        }
      });
    });
  }

  // Inserts an element (table, picture, page break) as a block after the current paragraph.
  insertBlock(element, { after = true } = {}) {
    this.edit(() => {
      const r = this.range() || this.lastRange;
      let block = r ? this.blockOf(r.startContainer) : null;
      while (block && block.parentElement !== this.root && !['TD', 'TH'].includes(block.parentElement?.nodeName) &&
             !block.parentElement.classList.contains('ws-columns') && !block.parentElement.classList.contains('ws-col')) {
        block = block.parentElement;
      }
      if (!block) {
        this.root.append(element);
      } else if (after && !isEmptyBlock(block)) {
        block.after(element);
      } else {
        block.before(element);
        if (isEmptyBlock(block) && block.parentElement === this.root && element.nextElementSibling === block) {
          // keep the empty paragraph after a table so that one can type below it
        }
      }
      if (!element.nextElementSibling) {
        const p = document.createElement('p');
        p.append(document.createElement('br'));
        element.after(p);
      }
      const next = element.nextElementSibling;
      if (next) placeCaret(next, true);
    });
  }

  insertPageBreak() {
    const hr = document.createElement('hr');
    hr.className = 'ws-page-break';
    this.insertBlock(hr);
  }

  // data: data attributes of the picture (e.g. {media: '3'}).
  insertImage(src, width, height, data = {}) {
    this.edit(() => {
      const img = document.createElement('img');
      img.src = src;
      Object.assign(img.dataset, data);
      if (width) img.width = Math.round(width);
      if (height) img.height = Math.round(height);
      const r = this.range() || this.lastRange;
      if (r) {
        r.deleteContents();
        r.insertNode(img);
        r.setStartAfter(img);
        r.collapse(true);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
      } else {
        this.root.lastElementChild.append(img);
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Events
  // ---------------------------------------------------------------------------

  onBeforeInput(e) {
    if (this.readOnly) {
      e.preventDefault();
      return;
    }
    if (e.inputType === 'historyUndo') {
      e.preventDefault();
      this.undo();
      return;
    }
    if (e.inputType === 'historyRedo') {
      e.preventDefault();
      this.redo();
      return;
    }
    if (this.trackChanges && this.trackInput(e)) return;
    this.history.typing(e.inputType);
  }

  // Track changes: typing and deleting. True if the input was handled.
  trackInput(e) {
    const type = e.inputType;
    const author = this.revisionAuthor();
    const sel = window.getSelection();
    if (type === 'insertText' || type === 'insertReplacementText') {
      const text = e.data ?? e.dataTransfer?.getData('text/plain') ?? '';
      if (!text) return false;
      e.preventDefault();
      const target = type === 'insertReplacementText' ? e.getTargetRanges?.()[0] : null;
      this.edit(() => {
        let r = this.range();
        if (target) {
          r = document.createRange();
          r.setStart(target.startContainer, target.startOffset);
          r.setEnd(target.endContainer, target.endOffset);
        }
        if (!r) return;
        if (!r.collapsed) {
          markDeleted(r, author);
          r.collapse(false);
        }
        afterDeletion(r);
        const at = insertTracked(r, text, author);
        sel.collapse(at.node, at.offset);
      });
      return true;
    }
    if (type.startsWith('delete')) {
      const target = e.getTargetRanges?.()[0];
      let r;
      if (target) {
        r = document.createRange();
        r.setStart(target.startContainer, target.startOffset);
        r.setEnd(target.endContainer, target.endOffset);
      } else {
        r = this.range();
      }
      if (!r || r.collapsed) return false;
      const fragment = r.cloneContents();
      // joining paragraphs is not tracked; only text and pictures are
      if (!fragment.textContent && !fragment.querySelector?.('img')) return false;
      e.preventDefault();
      const backward = /Backward/.test(type);
      this.edit(() => {
        const { first, last } = markDeleted(r, author);
        r.collapse(backward);
        // the cursor goes before (Backspace) or after (Delete) the deleted text
        const mark = backward ? first : last;
        const rev = mark || revisionOf(r.startContainer);
        if (rev?.nodeName === 'DEL') {
          if (backward) r.setStartBefore(rev);
          else r.setStartAfter(rev);
          r.collapse(true);
        }
        sel.removeAllRanges();
        sel.addRange(r);
      });
      return true;
    }
    return false;
  }

  onKeyDown(e) {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) this.redo();
      else this.undo();
      return;
    }
    if (mod && !e.altKey && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      this.redo();
      return;
    }
    if (this.readOnly) return;
    if (e.key === 'Tab' && !mod && !e.altKey) {
      const r = this.range();
      const cell = r && r.startContainer.parentElement?.closest('td, th');
      const li = r && this.blockOf(r.startContainer)?.closest('li');
      // in a list: at the start of an item or with a selection the level changes (as in Word)
      if (li && (!r.collapsed || atItemStart(li, r) || e.shiftKey)) {
        e.preventDefault();
        this.changeListLevel(e.shiftKey ? -1 : 1);
        return;
      }
      if (cell && this.root.contains(cell)) {
        e.preventDefault();
        moveToCell(cell, e.shiftKey ? -1 : 1, this);
        return;
      }
      e.preventDefault();
      this.edit(() => document.execCommand('insertText', false, '\t'));
      return;
    }
    if ((e.key === 'Enter' || e.key === 'Backspace') && !mod && !e.shiftKey && !e.altKey && this.listKey(e.key)) {
      e.preventDefault();
      return;
    }
    if (e.key === 'Enter' && mod && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      this.insertPageBreak();
      return;
    }
    // The page layout puts invisible spacers into paragraphs that continue on the next page.
    // Backspace and Delete must not stop at them.
    if (e.key === 'Backspace' || e.key === 'Delete') skipPushSpacer(e.key === 'Backspace');
    if (e.key === ' ' && this.autoList) {
      if (this.tryAutoList()) e.preventDefault();
    }
  }

  // Enter in an empty item ends the list (or goes one level up); Backspace at the start of an
  // item removes its number. True if the key was handled.
  listKey(key) {
    const r = this.range();
    if (!r || !r.collapsed) return false;
    const block = this.blockOf(r.startContainer);
    const li = block?.nodeName === 'LI' ? block : null;
    const area = this.areaOf(r.startContainer);
    if (!li || !area || !atItemStart(li, r)) return false;
    const empty = !ownText(li);
    if (key === 'Enter' && !empty) return false;
    this.edit(() => {
      let target;
      if (key === 'Enter') target = promoteItem(li, area);
      else target = removeNumber(li, area);
      if (target) placeCaret(target, true);
    });
    return true;
  }

  // "1. ", "a) ", "- ", "* " at the start of a paragraph start a list (when the setting is on).
  tryAutoList() {
    const r = this.range();
    if (!r || !r.collapsed) return false;
    const block = this.blockOf(r.startContainer);
    if (!block || block.nodeName !== 'P' || block.closest('li, td, th')) return false;
    const before = document.createRange();
    before.selectNodeContents(block);
    before.setEnd(r.startContainer, r.startOffset);
    const text = before.toString();
    let kind = null;
    let start = 1;
    let type = null;
    let m;
    if (/^[*•\-]$/.test(text)) kind = 'ul';
    else if ((m = /^(\d{1,4})[.)]$/.exec(text))) {
      kind = 'ol';
      start = Number(m[1]);
    } else if ((m = /^([a-z])[.)]$/.exec(text))) {
      kind = 'ol';
      type = 'a';
      start = m[1].charCodeAt(0) - 96;
    } else if ((m = /^([A-Z])[.)]$/.exec(text))) {
      kind = 'ol';
      type = 'A';
      start = m[1].charCodeAt(0) - 64;
    }
    if (!kind) return false;
    this.edit(() => {
      before.deleteContents();
      if (!block.textContent && !block.querySelector('img, br')) block.append(document.createElement('br'));
      placeCaret(block, false);
      document.execCommand(kind === 'ul' ? 'insertUnorderedList' : 'insertOrderedList');
      const list = this.range()?.startContainer && (this.range().startContainer.nodeType === 1 ? this.range().startContainer : this.range().startContainer.parentElement).closest('ol, ul');
      if (list && kind === 'ol') {
        if (start !== 1) list.start = start;
        if (type) list.type = type;
      }
      if (list && kind === 'ul' && text === '-') list.classList.add('dash');
    });
    this.dispatchEvent(new CustomEvent('autolist'));
    return true;
  }

  onPaste(e) {
    if (this.readOnly) return;
    e.preventDefault();
    const data = e.clipboardData;
    const files = [...data.files].filter((f) => f.type.startsWith('image/'));
    if (files.length) {
      for (const file of files) this.insertImageFile(file);
      return;
    }
    this.paste({ html: data.getData('text/html'), text: data.getData('text/plain') }, this.pasteMode);
  }

  onCopy(e, cut) {
    const r = this.range();
    if (!r || r.collapsed) return;
    e.preventDefault();
    const holder = document.createElement('div');
    holder.append(r.cloneContents());
    // items of one list: in a list with its definition, so that they stay a list elsewhere
    const common = r.commonAncestorContainer;
    if (common.nodeType === 1 && isList(common) && holder.querySelector(':scope > li')) {
      const area = this.areaOf(common) || this.root;
      const level = levelOf(common, area);
      const levels = definitionOf(topList(common, area) || common);
      const wrap = document.createElement(common.nodeName.toLowerCase());
      wrap.dataset.list = definitionToString(shiftDefinition(levels, level));
      wrap.append(...holder.childNodes);
      holder.append(wrap);
    }
    const clean = cleanForSave(holder);
    e.clipboardData.setData('text/html', clean.innerHTML);
    e.clipboardData.setData('text/plain', clean.innerText ?? clean.textContent);
    if (cut && !this.readOnly) {
      this.edit(() => {
        if (this.trackChanges) markDeleted(r, this.revisionAuthor());
        else r.deleteContents();
      });
    }
  }

  onDrop(e) {
    // audio and video files: inserted by the program (event 'mediafiles' with the files)
    const mediaFiles = [...(e.dataTransfer?.files || [])].filter((f) => /^(audio|video)\//.test(f.type) ||
      /\.(mp3|wav|ogg|oga|flac|m4a|aac|opus|wma|mp4|m4v|webm|mkv|mov|avi|wmv|ogv)$/i.test(f.name));
    if (mediaFiles.length && !this.readOnly) {
      e.preventDefault();
      const pos = document.caretRangeFromPoint(e.clientX, e.clientY);
      if (pos && this.areaOf(pos.startContainer)) {
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(pos);
        this.lastRange = pos.cloneRange();
      }
      this.dispatchEvent(new CustomEvent('mediafiles', { detail: mediaFiles }));
      return;
    }
    const files = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (!files.length) {
      // text from another program: sanitized, at the place of the drop
      const html = e.dataTransfer?.getData('text/html') || '';
      const text = e.dataTransfer?.getData('text/plain') || '';
      if (this.readOnly || (!html && !text)) return;
      e.preventDefault();
      const at = document.caretRangeFromPoint(e.clientX, e.clientY);
      if (!at || !this.areaOf(at.startContainer)) return;
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(at);
      this.lastRange = at.cloneRange();
      this.paste({ html, text }, this.pasteMode);
      return;
    }
    e.preventDefault();
    const pos = document.caretRangeFromPoint(e.clientX, e.clientY);
    if (pos) {
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(pos);
    }
    for (const file of files) this.insertImageFile(file);
  }

  onClick(e) {
    const link = e.target.closest('a[href]');
    if (link && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      const href = link.getAttribute('href');
      if (href.startsWith('#')) {
        // a bookmark of the document (data-bookmark, see bookmarkTarget)
        const target = bookmarkTarget(this.root, href.slice(1));
        if (target) {
          target.scrollIntoView({ block: 'center' });
          placeCaret(target, true);
        }
      } else window.ws.openExternal(link.href);
    }
    if (e.target.nodeName === 'IMG') {
      const r = document.createRange();
      r.selectNode(e.target);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      this.selectedImage = e.target;
      this.dispatchEvent(new Event('selection'));
    }
  }

  insertImageFile(file) {
    if (file.size > 100 * 1024 * 1024) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxWidth = this.contentWidth ? this.contentWidth : 600;
        const scale = img.naturalWidth > maxWidth ? maxWidth / img.naturalWidth : 1;
        this.insertImage(reader.result, img.naturalWidth * scale, img.naturalHeight * scale);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  undo() {
    this.history.undo();
  }

  redo() {
    this.history.redo();
  }

  // The picture at the cursor or selected.
  currentImage() {
    const r = this.range() || this.lastRange;
    if (!r) return null;
    if (this.selectedImage && this.root.contains(this.selectedImage)) {
      const sel = window.getSelection();
      if (sel.rangeCount && sel.getRangeAt(0).intersectsNode(this.selectedImage)) return this.selectedImage;
    }
    const node = r.startContainer.childNodes?.[r.startOffset];
    if (node && node.nodeName === 'IMG') return node;
    const before = r.startContainer.childNodes?.[r.startOffset - 1];
    if (before && before.nodeName === 'IMG') return before;
    return null;
  }

  currentCell() {
    const r = this.range() || this.lastRange;
    if (!r) return null;
    const n = r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement;
    const cell = n?.closest('td, th');
    return cell && this.root.contains(cell) ? cell : null;
  }

  // Text of the document for counting words.
  // The text of the document with a line break after every block (innerText does not work on
  // the detached copy, which is not rendered).
  plainText() {
    const copy = cleanForSave(this.root);
    for (const d of copy.querySelectorAll('del')) d.remove();  // the text as it is after the changes
    for (const e of copy.querySelectorAll('p, h1, h2, h3, h4, h5, h6, pre, blockquote, li, td, th, tr, br, hr, div')) {
      e.after(e.nodeName === 'TD' || e.nodeName === 'TH' ? '\t' : '\n');
    }
    return copy.textContent || '';
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function isAtomic(node) {
  return node.nodeType === Node.ELEMENT_NODE &&
    (node.nodeName === 'IMG' || node.nodeName === 'BR' || node.nodeName === 'HR' ||
     node.classList.contains('ws-push') || node.contentEditable === 'false');
}

export function isBlockElement(n) {
  return BLOCK_TAGS.has(n.nodeName) || n.nodeName === 'UL' || n.nodeName === 'OL' || n.nodeName === 'TABLE' ||
    n.nodeName === 'TR' || n.nodeName === 'TD' || n.nodeName === 'TH';
}

function inSpacer(textNode) {
  return !!textNode.parentElement?.closest('.ws-push');
}

// Elements that hold blocks or inline content but are never split or wrapped by character formats.
const CONTAINERS = new Set([...BLOCK_TAGS, 'UL', 'OL', 'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TD', 'TH', 'CAPTION',
  'FIGURE', 'FIGCAPTION', 'SECTION', 'ARTICLE', 'ASIDE', 'HEADER', 'FOOTER', 'NAV', 'DL', 'DT', 'DD', 'HR', 'BODY']);
const STRUCTURE = new Set(['UL', 'OL', 'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'DL']);

function isContainer(n) {
  return n.nodeType === Node.ELEMENT_NODE && CONTAINERS.has(n.nodeName);
}

// A span that only carries a format (no comment, citation, revision or other marking).
function isPlainSpan(n) {
  if (n.nodeName !== 'SPAN' || n.classList.length || n.getAttribute('contenteditable') === 'false') return false;
  for (const a of n.attributes) if (a.name !== 'style' && a.name !== 'data-style' && a.name !== 'lang' && a.name !== 'spellcheck' && a.name !== 'data-fx') return false;
  return true;
}

// Moves a marker (comment) up to its block: the inline elements around it are split, so that
// the marker sits between whole inline nodes. A marker in a non-editable element goes before it
// (start) or after it (end).
function liftMark(mark, area, atStart) {
  for (let p = mark.parentNode; p && p !== area; p = p.parentNode) {
    if (p.nodeType === Node.ELEMENT_NODE && p.getAttribute('contenteditable') === 'false') {
      if (atStart) p.before(mark);
      else p.after(mark);
    }
  }
  let parent = mark.parentNode;
  while (parent && parent !== area && !isContainer(parent)) {
    // empty text beside the marker (left by splitting a text node) does not count
    const before = [...parent.childNodes].slice(0, [...parent.childNodes].indexOf(mark)).some((c) => c.nodeType !== Node.TEXT_NODE || c.data !== '');
    const after = [...parent.childNodes].slice([...parent.childNodes].indexOf(mark) + 1).some((c) => c.nodeType !== Node.TEXT_NODE || c.data !== '');
    if (!before) parent.before(mark);
    else if (!after) parent.after(mark);
    else {
      const clone = parent.cloneNode(false);
      clone.removeAttribute('id');
      while (mark.nextSibling) clone.append(mark.nextSibling);
      parent.after(clone);
      parent.after(mark);
    }
    parent = mark.parentNode;
  }
}

const FORMAT_TAGS = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'SUB', 'SUP', 'FONT', 'SMALL', 'BIG', 'MARK', 'CODE', 'KBD', 'TT']);
const FONT_SIZES = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72];

// The next size of Word's "Grow Font" (up) or "Shrink Font".
export function nextFontSize(pt, up) {
  const size = Math.round(pt * 2) / 2;
  if (up) {
    const next = FONT_SIZES.find((s) => s > size);
    return Math.min(1638, next ?? (Math.floor(size / 10) + 1) * 10);
  }
  if (size <= FONT_SIZES[0]) return Math.max(1, Math.ceil(size) - 1);
  if (size > 72) return Math.max(72, Math.ceil(size / 10) * 10 - 10);
  return [...FONT_SIZES].reverse().find((s) => s < size);
}

// Text in another case; before: the character before the text (for sentences and words).
export function caseText(text, how, lang = 'en', before = '') {
  if (how === 'upper') return text.toLocaleUpperCase(lang);
  if (how === 'lower') return text.toLocaleLowerCase(lang);
  const letter = /[\p{L}\p{N}]/u;
  let out = '';
  let prev = before.slice(-1);
  // sentence: the first letter after the start or after . ! ? (and spaces) is a capital
  let sentenceStart = !before.trim() || /[.!?]\s*$/.test(before);
  let lastNonSpace = before.trim() ? before.trim().slice(-1) : '';
  for (const ch of text) {
    let c = ch;
    if (how === 'toggle') {
      const up = ch.toLocaleUpperCase(lang);
      c = ch === up ? ch.toLocaleLowerCase(lang) : up;
    } else if (how === 'title') {
      const wordStart = !letter.test(prev) && prev !== "'" && prev !== '’';
      c = wordStart ? ch.toLocaleUpperCase(lang) : ch.toLocaleLowerCase(lang);
    } else if (how === 'sentence') {
      if (letter.test(ch)) {
        c = sentenceStart ? ch.toLocaleUpperCase(lang) : ch.toLocaleLowerCase(lang);
        sentenceStart = false;
      } else if (/\s/.test(ch) && /[.!?]/.test(lastNonSpace)) {
        sentenceStart = true;
      }
      if (!/\s/.test(ch)) lastNonSpace = ch;
    }
    out += c;
    prev = ch;
  }
  return out;
}

function textNodesOf(node) {
  const out = [];
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  for (let t = walker.nextNode(); t; t = walker.nextNode()) out.push(t);
  return out;
}

// Word's "Merge Formatting" for pasted HTML: fonts, sizes, colours, spacing and styles of the
// source go; bold, italic, underline, links, lists and tables stay.
const MERGE_DROP = /^(font|color|background|letter-spacing|word-spacing|line-height|margin|padding|text-indent|text-transform|text-shadow|font-variant|font-feature|font-kerning|font-stretch)/;
// Text without paragraphs (part of a paragraph) stays text: the sanitizer wraps it in one.
function unwrapInline(holder, html) {
  if (holder.childNodes.length === 1 && holder.firstChild.nodeName === 'P' && !holder.firstChild.attributes.length &&
      !/<(p|div|h[1-6]|li|ul|ol|table|blockquote|pre|section|article)\b/i.test(html)) {
    holder.firstChild.replaceWith(...holder.firstChild.childNodes);
  }
}

export function mergeFormatting(html) {
  const holder = document.createElement('div');
  holder.append(sanitizeFragment(html));
  unwrapInline(holder, html);
  for (const n of holder.querySelectorAll('*')) {
    for (const p of [...n.style]) if (MERGE_DROP.test(p)) n.style.removeProperty(p);
    if (!n.getAttribute('style')) n.removeAttribute('style');
    if (n.nodeName !== 'OL' && n.nodeName !== 'UL') delete n.dataset.style;
    if (/^H[1-6]$/.test(n.nodeName)) {
      const p = document.createElement('p');
      for (const a of n.attributes) p.setAttribute(a.name, a.value);
      p.append(...n.childNodes);
      n.replaceWith(p);
    }
  }
  for (const span of holder.querySelectorAll('span:not([class]):not([data-comment]):not([data-cite]):not([lang])')) {
    if (!span.attributes.length) span.replaceWith(...span.childNodes);
  }
  return holder.innerHTML;
}

function htmlToText(html) {
  const holder = document.createElement('div');
  holder.append(sanitizeFragment(html));
  for (const b of holder.querySelectorAll('p, h1, h2, h3, h4, h5, h6, li, tr, div')) b.append('\n');
  for (const c of holder.querySelectorAll('td, th')) c.append('\t');
  return holder.textContent.replace(/\t\n/g, '\n').replace(/\n+$/, '');
}

function hasBlockChild(n) {
  for (const c of n.children) if (BLOCK_TAGS.has(c.nodeName) || c.nodeName === 'UL' || c.nodeName === 'OL' || c.nodeName === 'TABLE') return true;
  return false;
}

function isEmptyBlock(block) {
  return BLOCK_TAGS.has(block.nodeName) && !block.textContent.replace(/\u200b/g, '') && !block.querySelector('img, table, hr');
}

export function renameElement(element, tag) {
  const next = document.createElement(tag);
  for (const attr of element.attributes) next.setAttribute(attr.name, attr.value);
  while (element.firstChild) next.append(element.firstChild);
  element.replaceWith(next);
  return next;
}

// True if the cursor is at the start of the text of a list item.
function atItemStart(li, r) {
  const before = document.createRange();
  before.setStart(li, 0);
  try {
    before.setEnd(r.startContainer, r.startOffset);
  } catch {
    return false;
  }
  const frag = before.cloneContents();
  return !frag.textContent.replace(/\u200b/g, '') && !frag.querySelector('img');
}

// The text of an item without its nested lists.
function ownText(li) {
  let text = '';
  for (const n of li.childNodes) {
    if (n.nodeType === 1 && (n.nodeName === 'OL' || n.nodeName === 'UL')) continue;
    if (n.nodeType === 1 && n.querySelector('img')) return 'img';
    text += n.textContent;
  }
  return text.replace(/\u200b/g, '').trim();
}

export function placeCaret(element, atStart) {
  const r = document.createRange();
  r.selectNodeContents(element);
  r.collapse(atStart);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
}

function moveToCell(cell, delta, editor) {
  const table = cell.closest('table');
  const cells = [...table.querySelectorAll('td, th')].filter((c) => c.closest('table') === table);
  const i = cells.indexOf(cell) + delta;
  if (i >= 0 && i < cells.length) {
    const r = document.createRange();
    r.selectNodeContents(cells[i]);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  } else if (delta > 0) {
    // Tab in the last cell adds a row, as in other word processors.
    editor.dispatchEvent(new CustomEvent('table-command', { detail: 'rowBelow' }));
  }
}

function skipPushSpacer(backward) {
  const sel = window.getSelection();
  if (!sel.rangeCount || !sel.isCollapsed) return;
  const r = sel.getRangeAt(0);
  let node = r.startContainer;
  let offset = r.startOffset;
  let neighbour;
  if (node.nodeType === Node.TEXT_NODE) {
    if (backward && offset > 0) return;
    if (!backward && offset < node.length) return;
    neighbour = backward ? node.previousSibling : node.nextSibling;
  } else {
    neighbour = backward ? node.childNodes[offset - 1] : node.childNodes[offset];
  }
  if (neighbour && neighbour.nodeType === 1 && neighbour.classList.contains('ws-push')) {
    const nr = document.createRange();
    if (backward) nr.setStartBefore(neighbour);
    else nr.setStartAfter(neighbour);
    nr.collapse(true);
    sel.removeAllRanges();
    sel.addRange(nr);
  }
}


// After a tracked deletion the cursor must not stay inside the deleted text.
function afterDeletion(r) {
  if (!r) return;
  const rev = revisionOf(r.startContainer);
  if (rev?.nodeName === 'DEL') {
    r.setStartAfter(rev);
    r.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }
}
