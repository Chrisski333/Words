// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Moving selected text with the mouse, as in Word: press the mouse on the selection, drag it to
// another place (a line shows where it goes) and release; with Ctrl (Option on macOS) held at
// the release, the text is copied. One undo step. The drag of the web view itself is not used:
// it does not reach the page in every web view (WebView2, WebKitGTK), and it would insert the
// text unsanitized.

import { markDeleted } from './revisions.js';
import { cleanForSave } from './sanitize.js';

const THRESHOLD = 4;   // pixels the mouse moves before a press becomes a drag

export function installTextDrag(editor) {
  const root = editor.root;
  let pending = null;   // {x, y, source}
  let dragging = false;
  let target = null;
  let line = null;

  const selectionAt = (x, y) => {
    const sel = window.getSelection();
    if (!sel.rangeCount || sel.isCollapsed) return null;
    const r = sel.getRangeAt(0);
    if (!root.contains(r.commonAncestorContainer)) return null;
    for (const rect of r.getClientRects()) {
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return r;
    }
    return null;
  };

  // the native drag of selected text is replaced (pictures keep theirs)
  root.addEventListener('dragstart', (e) => {
    if (e.target.nodeName !== 'IMG' && !e.target.closest?.('img')) e.preventDefault();
  }, true);

  root.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || e.shiftKey || e.detail > 1 || editor.readOnly) return;
    if (e.target.closest?.('img, .ws-textbox-handle, [contenteditable="false"]')) return;
    const source = selectionAt(e.clientX, e.clientY);
    if (!source) return;
    e.preventDefault();   // keeps the selection
    pending = { x: e.clientX, y: e.clientY, source: source.cloneRange() };
  }, true);

  document.addEventListener('mousemove', (e) => {
    if (!pending) return;
    if (!dragging && Math.hypot(e.clientX - pending.x, e.clientY - pending.y) < THRESHOLD) return;
    if (!dragging) {
      dragging = true;
      root.classList.add('ws-text-dragging');
      line = document.createElement('div');
      line.className = 'ws-drop-caret';
      document.body.append(line);
    }
    target = dropPoint(e.clientX, e.clientY);
    if (target) {
      const rect = caretRect(target);
      line.style.display = rect ? '' : 'none';
      if (rect) {
        line.style.left = `${rect.left}px`;
        line.style.top = `${rect.top}px`;
        line.style.height = `${Math.max(12, rect.height)}px`;
      }
    } else line.style.display = 'none';
    root.classList.toggle('ws-text-copying', e.ctrlKey || e.altKey);
  });

  document.addEventListener('mouseup', (e) => {
    if (!pending) return;
    const { source } = pending;
    const wasDragging = dragging;
    pending = null;
    dragging = false;
    line?.remove();
    line = null;
    root.classList.remove('ws-text-dragging', 'ws-text-copying');
    if (!wasDragging) {
      // a click into the selection: the cursor goes there
      const at = dropPoint(e.clientX, e.clientY);
      if (at) select(at);
      return;
    }
    const at = target || dropPoint(e.clientX, e.clientY);
    target = null;
    if (!at) return;
    moveText(editor, source, at, e.ctrlKey || e.altKey);
  });

  // the place under the mouse where text can go, or null
  function dropPoint(x, y) {
    const r = document.caretRangeFromPoint?.(x, y);
    if (!r || !editor.areaOf(r.startContainer)) return null;
    const node = r.startContainer.nodeType === Node.ELEMENT_NODE ? r.startContainer : r.startContainer.parentElement;
    if (node?.closest('[contenteditable="false"]')) return null;
    return r;
  }
}

function caretRect(range) {
  const rects = range.getClientRects();
  if (rects.length) return rects[0];
  const node = range.startContainer.nodeType === Node.ELEMENT_NODE ? range.startContainer.childNodes[range.startOffset] || range.startContainer : null;
  if (node?.getBoundingClientRect) {
    const b = node.getBoundingClientRect();
    return new DOMRect(b.left, b.top, 0, b.height || 16);
  }
  return null;
}

function select(range) {
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

// Moves (or copies) the content of source to the place at; the moved text is selected after it.
export function moveText(editor, source, at, copy = false) {
  if (!copy && source.comparePoint(at.startContainer, at.startOffset) === 0) {
    return false;   // into itself
  }
  editor.edit(() => {
    const holder = document.createElement('div');
    holder.append(source.cloneContents());
    const html = cleanForSave(holder).innerHTML;
    const mark = document.createComment('drop');
    at.insertNode(mark);
    if (!copy) {
      if (editor.trackChanges) markDeleted(source, editor.revisionAuthor());
      else source.deleteContents();
    }
    const caret = document.createRange();
    caret.setStartAfter(mark);
    caret.collapse(true);
    select(caret);
    editor.insertHtmlHere(html);
    const sel = window.getSelection();
    if (sel.rangeCount && mark.parentNode) {
      const done = document.createRange();
      done.setStartAfter(mark);
      const end = sel.getRangeAt(0);
      done.setEnd(end.endContainer, end.endOffset);
      mark.remove();
      select(done);
    } else mark.remove();
  });
  return true;
}
