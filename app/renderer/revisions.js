// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Track changes (Review > Track changes), as in Word: while it is on, typed and pasted text is
// marked as inserted (<ins data-author data-date>) and deleted text stays, struck through, as
// <del data-author data-date>. Changes can be accepted or rejected one by one or all at once.
// The marks are read from and written to DOCX (w:ins/w:del), ODT (text:tracked-changes), RTF
// (\revised/\deleted) and .wsd (attribute rev of a run).

const REV = 'ins[data-author], del[data-author], ins.ws-rev, del.ws-rev';

export function isRevision(node) {
  return node?.nodeType === 1 && (node.nodeName === 'INS' || node.nodeName === 'DEL');
}

export function revisionOf(node) {
  const el = node?.nodeType === 1 ? node : node?.parentElement;
  return el?.closest?.('ins, del') || null;
}

export function makeRevision(kind, author, date = new Date().toISOString().replace(/\.\d+Z$/, 'Z')) {
  const el = document.createElement(kind);
  el.className = 'ws-rev';
  el.dataset.author = author || '';
  el.dataset.date = date;
  return el;
}

// All change marks of a container in document order.
export function revisions(root) {
  return [...root.querySelectorAll('ins, del')];
}

// Accepts a change: an insertion becomes normal text, a deletion is removed.
export function accept(el) {
  if (el.nodeName === 'DEL') el.remove();
  else unwrap(el);
}

// Rejects a change: an insertion is removed, a deletion becomes normal text again.
export function reject(el) {
  if (el.nodeName === 'INS') el.remove();
  else unwrap(el);
}

function unwrap(el) {
  const parent = el.parentNode;
  while (el.firstChild) parent.insertBefore(el.firstChild, el);
  el.remove();
  parent.normalize?.();
}

// The changes touched by a range (or the one at the cursor).
export function revisionsIn(root, range) {
  const all = revisions(root);
  if (range.collapsed) {
    const at = revisionOf(range.startContainer);
    return at && root.contains(at) ? [at] : [];
  }
  return all.filter((el) => range.intersectsNode(el));
}

// Marks the text of a range as deleted. Text that the same author inserted is removed for good;
// text that is already deleted stays as it is. Returns the first and last deletion marks.
export function markDeleted(range, author) {
  const texts = textNodesIn(range);
  let first = null;
  let last = null;
  for (const { node, start, end } of texts) {
    if (start >= end) continue;
    let target = node;
    if (end < target.length) target.splitText(end);
    if (start > 0) target = target.splitText(start);
    const rev = revisionOf(target);
    if (rev?.nodeName === 'DEL') {
      first ||= rev;
      last = rev;
      continue;
    }
    if (rev?.nodeName === 'INS' && rev.dataset.author === author) {
      const parent = target.parentNode;
      target.remove();
      if (!rev.textContent && !rev.querySelector('img')) rev.remove();
      continue;
    }
    // inside an insertion of someone else: the insertion is split around the deleted text
    const del = makeRevision('del', author);
    target.replaceWith(del);
    del.append(target);
    const merged = mergeWithNeighbours(del);
    first ||= merged;
    last = merged;
  }
  // pictures in the range
  for (const img of imagesIn(range)) {
    if (revisionOf(img)) continue;
    const del = makeRevision('del', author);
    img.replaceWith(del);
    del.append(img);
    first ||= del;
    last = del;
  }
  return { first: first?.isConnected ? first : null, last: last?.isConnected ? last : null };
}

// Inserts text as a tracked insertion at a collapsed range. Returns the text node.
export function insertTracked(range, text, author) {
  let container = range.startContainer;
  let offset = range.startOffset;
  // not inside deleted text: after it
  const del = revisionOf(container);
  if (del?.nodeName === 'DEL') {
    container = del.parentNode;
    offset = [...container.childNodes].indexOf(del) + 1;
  }
  const own = revisionOf(container);
  if (own?.nodeName === 'INS' && own.dataset.author === author) {
    if (container.nodeType === 3) {
      container.insertData(offset, text);
      return { node: container, offset: offset + text.length };
    }
    const node = document.createTextNode(text);
    insertAt(container, offset, node);
    return { node, offset: text.length };
  }
  // an insertion of the same author right before the cursor continues
  const before = nodeBefore(container, offset);
  if (before?.nodeName === 'INS' && before.dataset.author === author) {
    before.append(text);
    return { node: before.lastChild, offset: before.lastChild.length };
  }
  const ins = makeRevision('ins', author);
  ins.append(text);
  insertAt(container, offset, ins);
  return { node: ins.firstChild, offset: text.length };
}

// Wraps the text and pictures of a fragment (pasted content) in insertion marks.
export function markInserted(fragment, author) {
  const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  const items = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === 3 ? n.data.length : n.nodeName === 'IMG') {
      if (!revisionOf(n)) items.push(n);
    }
  }
  for (const n of items) {
    const ins = makeRevision('ins', author);
    n.replaceWith(ins);
    ins.append(n);
  }
}

function insertAt(container, offset, node) {
  if (container.nodeType === 3) {
    const rest = container.splitText(offset);
    rest.parentNode.insertBefore(node, rest);
  } else {
    container.insertBefore(node, container.childNodes[offset] || null);
  }
}

function nodeBefore(container, offset) {
  if (container.nodeType === 3) return offset === 0 ? container.previousSibling : null;
  return container.childNodes[offset - 1] || null;
}

function mergeWithNeighbours(el) {
  const prev = el.previousSibling;
  if (prev && prev.nodeName === el.nodeName && prev.dataset.author === el.dataset.author) {
    prev.append(...el.childNodes);
    el.remove();
    el = prev;
  }
  const next = el.nextSibling;
  if (next && next.nodeName === el.nodeName && next.dataset.author === el.dataset.author) {
    el.append(...next.childNodes);
    next.remove();
  }
  return el;
}

function textNodesIn(range) {
  const root = range.commonAncestorContainer;
  const out = [];
  if (root.nodeType === 3) {
    out.push({ node: root, start: range.startOffset, end: range.endOffset });
    return out;
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!range.intersectsNode(n)) continue;
    // page layout helpers are not text
    if (n.parentElement?.closest('.ws-push, [contenteditable="false"]')) continue;
    const start = n === range.startContainer ? range.startOffset : 0;
    const end = n === range.endContainer ? range.endOffset : n.length;
    out.push({ node: n, start, end });
  }
  return out;
}

function imagesIn(range) {
  const root = range.commonAncestorContainer;
  if (root.nodeType !== 1) return [];
  return [...root.querySelectorAll('img')].filter((img) => range.intersectsNode(img) &&
    !(img === range.startContainer.childNodes?.[range.startOffset - 1]));
}

// Joins neighbouring marks of the same kind, author and date (after reading a file).
export function mergeAdjacent(root) {
  for (const el of revisions(root)) {
    const next = el.nextSibling;
    if (next && next.nodeName === el.nodeName && next.dataset?.author === el.dataset.author && next.dataset.date === el.dataset.date) {
      next.prepend(...el.childNodes);
      el.remove();
    }
  }
}

// Changes grouped for the list in the review pane: {el, kind, author, date, text}.
export function describe(el) {
  return {
    el, kind: el.nodeName === 'INS' ? 'insert' : 'delete', author: el.dataset.author || '',
    date: el.dataset.date || '', text: el.textContent.slice(0, 200),
  };
}

export { REV };
