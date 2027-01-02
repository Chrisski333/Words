// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Moving selected text with the mouse, as in Word: press the mouse on the selection, drag it to
// another place (a line shows where it goes) and release; with Ctrl (Option on macOS) held, the
// text is copied. One undo step.
//
// The drag of the web view is used, so that text can also be dragged into other programs (as in
// Word, it is moved there; with Ctrl copied). Drops into the document are done here (sanitized,
// one undo step, with track changes), not by the web view. Where the web view starts no drag of
// its own (a web view without it, or the WebDriver of the UI test), the same is done with the
// mouse events.

import { markDeleted } from './revisions.js';
import { cleanForSave } from './sanitize.js';

const THRESHOLD = 8;   // pixels the mouse moves before a press becomes a drag (the web view: 3-4)

export function installTextDrag(editor) {
  const root = editor.root;
  let pending = null;   // {x, y, source}: the mouse was pressed on the selection
  let dragging = false; // the drag with mouse events
  let native = null;    // {source, text, dropped}: the drag of the web view, started here
  let target = null;
  let line = null;
  let pointer = null;   // {x, y}: the last place of the mouse during a drag
  let frame = 0;        // the animation frame that moves the line and scrolls
  let dragImage = null; // the small picture of the dragged text at the mouse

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

  // The line and the scrolling follow the mouse once per frame (the drag events come far more
  // often, and irregularly); near the top or bottom of the view the document scrolls.
  const follow = (x, y) => {
    pointer = { x, y };
    if (!line) showLine(x, y);   // at once at the start of the drag, then once per frame
    if (!frame) frame = requestAnimationFrame(tick);
  };
  const tick = () => {
    frame = 0;
    if (!pointer || (!native && !dragging)) return;
    const scrolled = autoScroll(root, pointer.y);
    showLine(pointer.x, pointer.y);
    if (scrolled) frame = requestAnimationFrame(tick);
  };

  const showLine = (x, y) => {
    target = dropPoint(x, y);
    if (!line) {
      line = document.createElement('div');
      line.className = 'ws-drop-caret';
      document.body.append(line);
    }
    const rect = target && caretRect(target);
    line.style.display = rect ? '' : 'none';
    if (rect) {
      line.style.left = `${rect.left}px`;
      line.style.top = `${rect.top}px`;
      line.style.height = `${Math.max(12, rect.height)}px`;
    }
  };

  const finish = () => {
    pending = null;
    dragging = false;
    target = null;
    pointer = null;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    dragImage?.remove();
    dragImage = null;
    line?.remove();
    line = null;
    root.classList.remove('ws-text-dragging', 'ws-text-copying');
  };

  root.addEventListener('mousedown', (e) => {
    pending = null;
    if (e.button !== 0 || e.shiftKey || e.detail > 1 || editor.readOnly) return;
    if (e.target.closest?.('img, .ws-textbox-handle, [contenteditable="false"]')) return;
    const source = selectionAt(e.clientX, e.clientY);
    if (source) pending = { x: e.clientX, y: e.clientY, source: source.cloneRange() };
  }, true);

  // --- the drag of the web view ---------------------------------------------------------------

  root.addEventListener('dragstart', (e) => {
    if (e.target.nodeName === 'IMG' || e.target.closest?.('img')) return;   // pictures keep theirs
    const sel = window.getSelection();
    const source = pending?.source || (sel.rangeCount && !sel.isCollapsed ? sel.getRangeAt(0).cloneRange() : null);
    if (!source || !root.contains(source.commonAncestorContainer) || !e.dataTransfer) {
      e.preventDefault();
      return;
    }
    const html = htmlOf(source);
    e.dataTransfer.clearData();
    e.dataTransfer.setData('text/html', html);
    e.dataTransfer.setData('text/plain', source.toString());
    e.dataTransfer.effectAllowed = 'copyMove';
    // a small, light picture of the text at the mouse (the web view would take a picture of
    // the whole selection, which is slow and covers the place of the drop)
    try {
      dragImage = document.createElement('div');
      dragImage.className = 'ws-drag-image';
      const text = source.toString().replace(/\s+/g, ' ').trim();
      dragImage.textContent = text.length > 60 ? `${text.slice(0, 57)}…` : text;
      document.body.append(dragImage);
      e.dataTransfer.setDragImage(dragImage, -12, -4);
    } catch {
      dragImage?.remove();
      dragImage = null;
    }
    // a drag with the mouse events that began before is replaced
    dragging = false;
    target = null;
    line?.remove();
    line = null;
    // live: the web view runs the drag (it sends drag events, no more mouse events)
    native = { source, text: source.toString(), dropped: false, live: false, moves: 0 };
    root.classList.add('ws-text-dragging');
  }, true);

  root.addEventListener('drag', () => {
    if (native) native.live = true;
  }, true);

  root.addEventListener('dragover', (e) => {
    if (!native || editor.readOnly) return;
    native.live = true;
    e.preventDefault();
    const copy = e.ctrlKey || e.altKey;
    e.dataTransfer.dropEffect = copy ? 'copy' : 'move';
    root.classList.toggle('ws-text-copying', copy);
    follow(e.clientX, e.clientY);
  }, true);

  root.addEventListener('dragleave', (e) => {
    if (native && line && !root.contains(e.relatedTarget)) line.style.display = 'none';
  }, true);

  // a drop of the text dragged here: moved or copied by this module (the drop handler of the
  // editor takes text from other programs)
  root.addEventListener('drop', (e) => {
    if (!native) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const at = dropPoint(e.clientX, e.clientY);
    const { source } = native;
    native.dropped = true;
    finish();
    if (at) moveText(editor, source, at, e.ctrlKey || e.altKey || e.dataTransfer?.dropEffect === 'copy');
  }, true);

  root.addEventListener('dragend', (e) => {
    const drag = native;
    native = null;
    finish();
    if (!drag || drag.dropped) return;
    // dropped in another program and moved there (as in Word): the text goes away here, unless
    // the web view has already removed it
    if (e.dataTransfer?.dropEffect === 'move' && !editor.readOnly && drag.source.toString() === drag.text && drag.text) {
      editor.edit(() => {
        if (editor.trackChanges) markDeleted(drag.source, editor.revisionAuthor());
        else drag.source.deleteContents();
      });
    }
  }, true);

  // --- the same with mouse events, where the web view starts no drag ---------------------------

  document.addEventListener('mousemove', (e) => {
    if (native) {
      // mouse events after the start of the drag: the web view does not run it (WebDriver)
      if (native.live || !pending || ++native.moves < 2) return;
      native = null;
    }
    if (!pending) return;
    if (!(e.buttons & 1)) {
      finish();
      return;
    }
    if (!dragging && Math.hypot(e.clientX - pending.x, e.clientY - pending.y) < THRESHOLD) return;
    if (!dragging) {
      dragging = true;
      root.classList.add('ws-text-dragging');
    }
    // the web view would make a new selection: the dragged text stays selected (set again only
    // when it changed: every change of the selection updates the ribbon)
    keepSelected(pending.source);
    follow(e.clientX, e.clientY);
    root.classList.toggle('ws-text-copying', e.ctrlKey || e.altKey);
  });

  document.addEventListener('mouseup', (e) => {
    if (native && !native.live) {
      // the drag started, but the web view did not run it: it ends here, once the web view has
      // left its drag (until then it gives the place of the drag start for every point)
      native = null;
      if (!pending) return;
      dragging = true;
      const at = { clientX: e.clientX, clientY: e.clientY, ctrlKey: e.ctrlKey, altKey: e.altKey };
      setTimeout(() => drop(at), 0);
      return;
    }
    if (pending && !native) drop(e);
  });

  const drop = (e) => {
    const { source } = pending;
    const wasDragging = dragging;
    const at = dropPoint(e.clientX, e.clientY) || target;   // where the mouse is now (the line follows a frame later)
    finish();
    if (!wasDragging) return;   // a click into the selection: the web view puts the cursor there
    if (at) moveText(editor, source, at, e.ctrlKey || e.altKey);
    else select(source);
  };

  // the place under the mouse where text can go, or null
  function dropPoint(x, y) {
    const r = document.caretRangeFromPoint?.(x, y);
    if (!r || !editor.areaOf(r.startContainer)) return null;
    const node = r.startContainer.nodeType === Node.ELEMENT_NODE ? r.startContainer : r.startContainer.parentElement;
    if (node?.closest('[contenteditable="false"]')) return null;
    return r;
  }
}

// The selected content as HTML for other programs and for the drop (without the helpers of the
// page view).
function htmlOf(range) {
  const holder = document.createElement('div');
  holder.append(range.cloneContents());
  return cleanForSave(holder).innerHTML;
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

function keepSelected(range) {
  const sel = window.getSelection();
  const r = sel.rangeCount ? sel.getRangeAt(0) : null;
  if (r && r.startContainer === range.startContainer && r.startOffset === range.startOffset &&
      r.endContainer === range.endContainer && r.endOffset === range.endOffset) return;
  select(range);
}

// Scrolls the view of the document when the mouse is near its top or bottom edge (faster the
// nearer it is); true while it scrolls.
function autoScroll(root, y) {
  let view = root.parentElement;
  while (view && view !== document.body) {
    const style = getComputedStyle(view);
    if (/(auto|scroll)/.test(style.overflowY) && view.scrollHeight > view.clientHeight) break;
    view = view.parentElement;
  }
  if (!view || view === document.body) return false;
  const rect = view.getBoundingClientRect();
  const zone = Math.min(48, rect.height / 4);
  let step = 0;
  if (y < rect.top + zone) step = -Math.ceil(((rect.top + zone - y) / zone) * 18);
  else if (y > rect.bottom - zone) step = Math.ceil(((y - (rect.bottom - zone)) / zone) * 18);
  if (!step) return false;
  const before = view.scrollTop;
  view.scrollTop += step;
  return view.scrollTop !== before;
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
    const html = htmlOf(source);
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
