// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Sorting as Word's "Sort Text": the items of a list, the selected paragraphs or the rows of a
// table, by text, number or date, ascending or descending.
//
//   sortTarget(range, area)   what the selection sorts: {kind: 'list' | 'paragraphs' | 'table',
//                             items, columns, ...} or null
//   sortTarget(...).apply(options)   sorts in place; options {type, descending, caseSensitive,
//                             column, header, lang}
//
// A list item moves with its nested lists (the deeper levels); with the cursor in a list, the
// items of its level are sorted. The sort is stable: equal entries keep their order. Entries
// without a number or date (and empty ones) come last.

const BLOCKS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE', 'BLOCKQUOTE', 'DIV', 'LI']);

// The text of an item without its nested lists.
function ownText(node) {
  let text = '';
  for (const child of node.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) text += child.data;
    else if (child.nodeType === Node.ELEMENT_NODE && child.nodeName !== 'OL' && child.nodeName !== 'UL') text += ownText(child);
  }
  return text.replace(/\u200b/g, '').trim();
}

// The first number of a text ("1.234,5", "1,234.5", "-3", "12 %"), or null.
export function numberOf(text) {
  const m = String(text).match(/[-+−]?\d[\d.,' \u00a0\u202f]*/);
  if (!m) return null;
  let s = m[0].replace(/[' \u00a0\u202f]/g, '').replace('−', '-').replace(/[.,]$/, '');
  const dot = s.lastIndexOf('.');
  const comma = s.lastIndexOf(',');
  if (dot >= 0 && comma >= 0) {
    // the later sign is the decimal separator
    s = dot > comma ? s.replace(/,/g, '') : s.replace(/\./g, '').replace(',', '.');
  } else if (comma >= 0) {
    // "1,5" is a decimal, "1,234" (groups of three) a thousands separator
    s = /^[-+]?\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, '') : s.replace(/,/g, '.');
  } else if ((s.match(/\./g) || []).length > 1) {
    s = s.replace(/\./g, '');
  }
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
}

// The first date of a text as a time value, or null: 31.12.2026, 2026-12-31, 12/31/2026 (en)
// or 31/12/2026 (other languages), with two-digit years as 19xx/20xx.
export function dateOf(text, lang = 'en') {
  const s = String(text);
  let m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  let y;
  let mo;
  let d;
  if (m) [, y, mo, d] = m;
  else if ((m = s.match(/(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{2,4})/))) [, d, mo, y] = m;
  else if ((m = s.match(/(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})/))) {
    if (String(lang).startsWith('en')) [, mo, d, y] = m;
    else [, d, mo, y] = m;
  } else {
    const t = Date.parse(s.trim());
    return Number.isFinite(t) ? t : null;
  }
  y = Number(y);
  if (y < 100) y += y < 50 ? 2000 : 1900;
  const t = Date.UTC(y, Number(mo) - 1, Number(d));
  return Number.isFinite(t) && Number(mo) >= 1 && Number(mo) <= 12 && Number(d) >= 1 && Number(d) <= 31 ? t : null;
}

// The order of the entries (texts) as indices.
export function sortOrder(texts, { type = 'text', descending = false, caseSensitive = false, lang = 'en' } = {}) {
  const collator = new Intl.Collator(lang, { numeric: true, sensitivity: caseSensitive ? 'case' : 'base', caseFirst: 'upper' });
  const keys = texts.map((text) => (type === 'number' ? numberOf(text) : type === 'date' ? dateOf(text, lang) : String(text).trim() || null));
  const order = texts.map((_, i) => i);
  const sign = descending ? -1 : 1;
  order.sort((a, b) => {
    const ka = keys[a];
    const kb = keys[b];
    if (ka === null || kb === null) return (ka === null) - (kb === null) || a - b;
    const c = type === 'text' ? collator.compare(ka, kb) : ka - kb;
    return c * sign || a - b;
  });
  return order;
}

function blockOf(node, area) {
  let n = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
  while (n && n !== area) {
    if (BLOCKS.has(n.nodeName) || n.nodeName === 'TD' || n.nodeName === 'TH') return n;
    n = n.parentElement;
  }
  return null;
}

// What the selection sorts (see above), or null.
export function sortTarget(range, area) {
  if (!range || !area) return null;
  const startCell = range.startContainer.parentElement?.closest?.('td, th');
  const endCell = (range.endContainer.nodeType === Node.ELEMENT_NODE ? range.endContainer : range.endContainer.parentElement)?.closest?.('td, th');
  const table = startCell?.closest('table');
  if (table && area.contains(table) && (!endCell || endCell.closest('table') === table)) return tableTarget(table);
  const start = blockOf(range.startContainer, area);
  const end = blockOf(range.endContainer, area);
  if (!start) return null;
  const startItem = start.closest('li');
  // the cursor (or a selection) in one list: the items of that level
  if (startItem && area.contains(startItem)) {
    const list = startItem.parentElement;
    const endItem = end?.closest('li');
    let items;
    if (range.collapsed || !endItem || startItem === endItem) {
      items = [...list.children].filter((c) => c.nodeName === 'LI');
    } else {
      // the selected items of the level of the first one
      const all = [...list.children].filter((c) => c.nodeName === 'LI');
      const top = all.find((li) => li === endItem || li.contains(endItem));
      const a = all.indexOf(startItem);
      const b = top ? all.indexOf(top) : all.length - 1;
      items = all.slice(Math.min(a, b), Math.max(a, b) + 1);
    }
    if (items.length < 2) return null;
    return { kind: 'list', count: items.length, apply: (o) => reorder(items, items.map(ownText), o) };
  }
  if (range.collapsed || start === end) return null;
  // selected paragraphs with the same parent
  const parent = start.parentElement;
  const items = [];
  for (let n = start; n; n = n.nextElementSibling) {
    items.push(n);
    if (n === end || n.contains(end)) break;
  }
  if (items.length < 2 || items.some((n) => !BLOCKS.has(n.nodeName) || n.parentElement !== parent)) return null;
  return { kind: 'paragraphs', count: items.length, apply: (o) => reorder(items, items.map(ownText), o) };
}

function tableTarget(table) {
  const rows = [...table.rows];
  if (rows.length < 2) return null;
  if (rows.some((r) => [...r.cells].some((c) => c.rowSpan > 1))) return { kind: 'table', merged: true, count: rows.length, columns: 0 };
  const columns = Math.max(...rows.map((r) => r.cells.length));
  const headerGuess = rows[0].parentElement.nodeName === 'THEAD' || [...rows[0].cells].every((c) => c.nodeName === 'TH');
  return {
    kind: 'table', count: rows.length, columns, header: headerGuess,
    headers: [...rows[0].cells].map((c) => ownText(c)),
    apply: (o) => {
      const body = o.header ? rows.slice(1) : rows;
      const col = Math.max(0, Math.min(columns - 1, o.column || 0));
      reorder(body, body.map((r) => ownText(r.cells[col] || document.createElement('td'))), o);
    },
  };
}

// Puts the items (siblings, possibly with other nodes between them) in the sorted order: the
// item at the n-th place takes the n-th place of the old order.
function reorder(items, texts, options) {
  const order = sortOrder(texts, options);
  if (order.every((v, i) => v === i)) return false;
  const marks = items.map((item) => {
    const mark = document.createComment('');
    item.before(mark);
    return mark;
  });
  const sorted = order.map((i) => items[i]);
  sorted.forEach((item, i) => marks[i].replaceWith(item));
  return true;
}
