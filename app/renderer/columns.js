// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Text columns (ported from TextPAD's Columns): up to four columns, a distance between them,
// an optional line between them and balanced columns at the end of a section.
//
// In the editor a section with columns is a container around its paragraphs:
//   <div class="ws-columns" data-columns="TPCOL1|2|50.00,50.00|12.50|0|1"> <p>…</p> … </div>
// (the definition is TextPAD's text: tag|count|widths in percent|distance in mm|line|balance).
// The paragraphs outside of such containers have one column. A section starts on a new page,
// and the text after it too. In the page layout every page of a section is one row of a CSS
// multi-column container (column-height, column-wrap). Columns of different widths cannot be made
// with CSS columns: such a section is a grid of column containers (div.ws-col) instead, and its
// paragraphs are distributed over them (flowColumns); a paragraph does not break between columns.
//
// TextPAD stores the definition on the first paragraph of a section instead; groupSections and
// flattenSections convert between the two.

import { dialog, el, okCancel } from './ui.js';
import { t } from './i18n.js';

export const TAG = 'TPCOL1';
export const MAX_COLUMNS = 4;
const MM = 96 / 25.4;

function normalized(widths, count) {
  let list = widths.slice(0, count).map((w) => (Number.isFinite(w) && w > 0 ? w : 0));
  if (list.length !== count || list.some((w) => w <= 0)) list = Array(count).fill(100 / count);
  const sum = list.reduce((a, b) => a + b, 0);
  return list.map((w) => (w * 100) / sum);
}

export function equalColumns(count) {
  const n = Math.min(MAX_COLUMNS, Math.max(1, Math.round(count) || 1));
  return { count: n, widths: normalized([], n), gap: 12.5, separator: false, balance: true };
}

export function narrowColumns(side) {
  const def = equalColumns(2);
  def.widths = side === 'left' ? [33.33, 66.67] : [66.67, 33.33];
  return def;
}

export function parseColumns(text) {
  const parts = String(text || '').slice(0, 200).split('|');
  if ((parts.length !== 5 && parts.length !== 6) || parts[0] !== TAG) return equalColumns(1);
  const count = Math.min(MAX_COLUMNS, Math.max(1, parseInt(parts[1], 10) || 1));
  return {
    count,
    widths: normalized(parts[2].split(',').filter(Boolean).map(Number), count),
    gap: Math.min(50, Math.max(0, Number(parts[3]) || 0)),
    separator: parts[4] === '1',
    balance: parts.length === 6 && parts[5] === '1',
  };
}

export function columnsToString(def) {
  return [TAG, def.count, def.widths.map((w) => w.toFixed(2)).join(','), def.gap.toFixed(2),
    def.separator ? '1' : '0', def.balance ? '1' : '0'].join('|');
}

export function isSection(node) {
  return node?.nodeType === Node.ELEMENT_NODE && node.nodeName === 'DIV' && node.classList.contains('ws-columns');
}

// The CSS of the sections (called by the page layout; idempotent).
export function styleSections(root) {
  for (const div of root.querySelectorAll('div.ws-columns')) styleSection(div);
}

export function isUnequal(def) {
  return def.count > 1 && def.widths.some((w) => Math.abs(w - 100 / def.count) > 0.5);
}

function styleSection(div) {
  const def = parseColumns(div.dataset.columns);
  if (isUnequal(def)) {
    // a grid of column containers (flowColumns)
    for (const prop of ['column-count', 'column-gap', 'column-rule', 'column-fill', 'height']) div.style.removeProperty(prop);
    div.classList.add('ws-unequal');
    div.classList.toggle('ws-col-sep', def.separator);
    div.style.gridTemplateColumns = def.widths.map((w) => `minmax(0, ${w.toFixed(2)}fr)`).join(' ');
    div.style.setProperty('--ws-col-gap', `${(def.gap * MM).toFixed(2)}px`);
    return def;
  }
  if (div.classList.contains('ws-unequal')) {
    unwrapColumns(div);
    div.classList.remove('ws-unequal', 'ws-col-sep');
    div.style.removeProperty('grid-template-columns');
    div.style.removeProperty('--ws-col-gap');
  }
  div.style.columnCount = String(def.count);
  div.style.columnGap = `${(def.gap * MM).toFixed(2)}px`;
  div.style.columnRule = def.separator ? '1px solid #808080' : '';
  div.style.columnFill = def.balance ? 'balance' : 'auto';
  div.style.height = '';
  return def;
}

// Whether the web view can wrap the columns of a section into rows (one row per page). Chromium
// can (column-height, column-wrap); WebKit (macOS, iOS, Linux) cannot yet: there the page layout
// splits a section into one container per page (splitSections). The containers after the first
// are marked data-ws-cont and joined again before saving (mergeContinuations).
export const COLUMN_WRAP = typeof CSS !== 'undefined' && CSS.supports('column-wrap', 'wrap') && CSS.supports('column-height', '10px');

// The paragraphs of the column containers of a section go back into the section.
export function unwrapColumns(section) {
  for (const col of [...section.children]) if (col.classList.contains('ws-col')) col.replaceWith(...col.childNodes);
}

export function mergeContinuations(root) {
  for (const section of root.querySelectorAll('div.ws-columns.ws-unequal')) unwrapColumns(section);
  for (const cont of [...root.querySelectorAll('div.ws-columns[data-ws-cont]')]) {
    const prev = cont.previousElementSibling;
    if (isSection(prev)) {
      prev.append(...cont.childNodes);
      cont.remove();
    } else {
      cont.removeAttribute('data-ws-cont');
    }
  }
}

// Splits the sections into containers of one page each (for WebKit). height: the height of the
// text area of a page. With a fixed height and column-fill: auto, the columns that do not fit
// are placed to the right of the container; the first paragraph that reaches them begins the
// container of the next page.
export function splitSections(root, height) {
  for (const head of [...root.querySelectorAll('div.ws-columns:not([data-ws-cont]):not(.ws-unequal)')]) {
    let current = head;
    for (let guard = 0; guard < 1000; guard++) {
      const def = styleSection(current);
      current.style.height = `${height}px`;
      current.style.columnFill = 'auto';
      const box = current.getBoundingClientRect();
      if (!box.width) break; // not shown (yet)
      const right = box.right - 0.5;
      let cut = null;
      const children = [...current.children];
      const range = document.createRange();
      for (let i = 1; i < children.length && !cut; i++) {
        // the lines (a paragraph can continue in the next column)
        range.selectNodeContents(children[i]);
        for (const r of [...children[i].getClientRects(), ...range.getClientRects()]) {
          if (r.left > right && (r.width > 0 || r.height > 0)) {
            cut = children[i];
            break;
          }
        }
      }
      if (!cut) {
        // the last page of the section: balanced columns (or filled one after the other)
        if (def.balance) {
          current.style.height = '';
          current.style.columnFill = 'balance';
        }
        break;
      }
      const next = document.createElement('div');
      next.className = 'ws-columns';
      next.dataset.columns = current.dataset.columns;
      next.dataset.wsCont = '1';
      for (let n = cut; n;) {
        const after = n.nextSibling;
        next.append(n);
        n = after;
      }
      current.after(next);
      current = next;
    }
  }
}

// Distributes the paragraphs of the sections with columns of different widths over their column
// containers. height: the height of the text area of a page (page layout), or 0 (web view: the
// columns are balanced). In the page layout a section that is longer than a page continues in a
// container per page (data-ws-cont), like splitSections; the last page is balanced if set.
export function flowColumns(root, height) {
  for (const head of [...root.querySelectorAll('div.ws-columns.ws-unequal:not([data-ws-cont])')]) {
    let current = head;
    for (let guard = 0; guard < 1000 && current; guard++) {
      const def = styleSection(current);
      const units = [...current.children].flatMap((c) => (c.classList.contains('ws-col') ? [...c.children] : [c]));
      const cols = [];
      for (let i = 0; i < def.count; i++) {
        const col = document.createElement('div');
        col.className = 'ws-col';
        cols.push(col);
      }
      current.replaceChildren(...cols);
      cols[0].append(...units);
      if (!cols[0].getBoundingClientRect().width) break;  // not shown (yet)
      if (height > 0) {
        // fill the columns of this page one after the other
        for (let i = 0; i < def.count; i++) {
          const rest = cutAt(cols[i], height);
          if (!rest.length) break;
          if (i + 1 < def.count) cols[i + 1].prepend(...rest);
          else {
            // the rest continues on the next page
            const next = document.createElement('div');
            next.className = 'ws-columns';
            next.dataset.columns = current.dataset.columns;
            next.dataset.wsCont = '1';
            next.append(...rest);
            current.after(next);
          }
        }
        const last = current.nextElementSibling?.dataset.wsCont ? null : current;
        if (last && def.balance) balance(cols, def);
        current = last ? null : current.nextElementSibling;
      } else {
        balance(cols, def);
        current = null;
      }
    }
  }
}

// The children of a column from the first one that does not fit into the height (at least one stays).
function cutAt(col, height) {
  const top = col.getBoundingClientRect().top;
  const zoom = col.offsetHeight ? col.getBoundingClientRect().height / col.offsetHeight : 1;
  const children = [...col.children];
  for (let i = 1; i < children.length; i++) {
    if ((children[i].getBoundingClientRect().bottom - top) / (zoom || 1) > height + 0.5) return children.slice(i);
  }
  return [];
}

// Balanced columns: the paragraphs of the section are put into the columns so that the longest
// column is as short as possible (heights measured in the first column, scaled by the widths).
function balance(cols, def) {
  const units = cols.flatMap((c) => [...c.children]);
  if (units.length < 2) return;
  cols[0].append(...units);
  const heights = units.map((u) => {
    const r = u.getBoundingClientRect();
    const style = getComputedStyle(u);
    return r.height + (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0);
  });
  const scale = def.widths.map((w) => def.widths[0] / w);
  const fits = (limit) => {
    const plan = [];
    let col = 0;
    let used = 0;
    for (let i = 0; i < units.length; i++) {
      const h = heights[i] * scale[col];
      if (used > 0 && used + h > limit) {
        col++;
        if (col >= cols.length) return null;
        used = 0;
      }
      used += heights[i] * scale[col];
      plan.push(col);
    }
    return plan;
  };
  const total = heights.reduce((a, b) => a + b, 0);
  let lo = Math.max(...heights.map((h, i) => h * Math.min(...scale))) || 1;
  let hi = total * Math.max(...scale) + 1;
  let best = fits(hi);
  for (let step = 0; step < 30 && hi - lo > 1; step++) {
    const mid = (lo + hi) / 2;
    const plan = fits(mid);
    if (plan) {
      best = plan;
      hi = mid;
    } else {
      lo = mid;
    }
  }
  if (!best) return;
  units.forEach((u, i) => cols[best[i]].append(u));
}

function makeSection(def, nodes) {
  const div = document.createElement('div');
  div.className = 'ws-columns';
  div.dataset.columns = columnsToString(def);
  div.append(...nodes);
  if (!div.firstChild) {
    const p = document.createElement('p');
    p.append(document.createElement('br'));
    div.append(p);
  }
  return div;
}

function unwrap(div) {
  unwrapColumns(div);
  div.replaceWith(...div.childNodes);
}

// The top-level unit (child of the root or of a section) that contains a node.
export function unitOf(root, node) {
  let n = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
  while (n && n !== root) {
    if (n.parentElement === root || isSection(n.parentElement) || isColumn(n.parentElement)) return n;
    n = n.parentElement;
  }
  return null;
}

// a column container of a section with columns of different widths
export function isColumn(node) {
  return node?.nodeType === Node.ELEMENT_NODE && node.nodeName === 'DIV' && node.classList.contains('ws-col');
}

export function sectionOf(root, node) {
  const unit = unitOf(root, node);
  if (!unit) return null;
  if (isSection(unit.parentElement)) return unit.parentElement;
  return isColumn(unit.parentElement) ? unit.parentElement.parentElement : null;
}

// Sets the columns. scope: 'document' (the whole text), 'section' (the section of the cursor,
// or the whole text when it has no sections) or 'here' (from the paragraph of the cursor to the
// end of its section). node: the node of the cursor.
export function applyColumns(root, def, scope, node) {
  mergeContinuations(root);  // the sections as they are saved
  const sections = [...root.children].filter(isSection);
  if (scope === 'section' && !sectionOf(root, node) && !sections.length) scope = 'document';
  if (scope === 'section' && !sectionOf(root, node)) scope = 'here';
  if (scope === 'document') {
    sections.forEach(unwrap);
    if (def.count > 1) root.append(makeSection(def, [...root.childNodes]));
    return;
  }
  if (scope === 'section') {
    const section = sectionOf(root, node);
    if (def.count > 1) section.dataset.columns = columnsToString(def);
    else unwrap(section);
    return;
  }
  // From here: the units from the cursor to the end of its section (or up to the next section).
  const unit = unitOf(root, node) || root.lastElementChild;
  if (!unit) return;
  const section = isSection(unit.parentElement) ? unit.parentElement : null;
  const moved = [];
  for (let n = unit; n; n = n.nextSibling) {
    if (!section && isSection(n)) break;
    moved.push(n);
  }
  const anchor = section || moved[moved.length - 1];
  const after = section ? section.nextSibling : anchor.nextSibling;
  const parent = section ? root : unit.parentElement;
  const holder = document.createDocumentFragment();
  if (def.count > 1) holder.append(makeSection(def, moved));
  else holder.append(...moved);
  parent.insertBefore(holder, after);
  if (section && !section.firstChild) section.remove();
}

// TextPAD's form (a definition on the first paragraph of a section) → containers.
export function groupSections(holder) {
  const children = [...holder.childNodes];
  let current = null;
  for (const child of children) {
    const marked = child.nodeType !== Node.ELEMENT_NODE ? null
      : child.dataset.columns ? child
        : /^(UL|OL)$/.test(child.nodeName) && child.firstElementChild?.dataset.columns ? child.firstElementChild : null;
    if (marked) {
      const def = parseColumns(marked.dataset.columns);
      delete marked.dataset.columns;
      const same = current && current.dataset.columns === columnsToString(def);
      if (!same) {
        current = def.count > 1 ? makeSection(def, []) : null;
        if (current) holder.insertBefore(current, child);
      }
    }
    if (current) current.append(child);
  }
}

// Containers → TextPAD's form. The text after a section gets a one-column definition so that
// it ends the section.
export function flattenSections(holder) {
  for (const div of [...holder.children].filter(isSection)) {
    const target = (n) => (n && /^(UL|OL)$/.test(n.nodeName) ? n.firstElementChild : n);
    const firstBlock = target(div.firstElementChild);
    if (firstBlock) firstBlock.dataset.columns = div.dataset.columns;
    const next = div.nextElementSibling;
    if (next && !isSection(next) && target(next)) target(next).dataset.columns = columnsToString(equalColumns(1));
    unwrap(div);
  }
}

// ---------------------------------------------------------------------------
// "More columns..."
// ---------------------------------------------------------------------------

export async function columnsDialog(start, hasSection) {
  const def = { ...start, widths: [...start.widths] };
  const count = el('input', { type: 'number', min: 1, max: MAX_COLUMNS, step: 1, value: String(def.count) });
  const gap = el('input', { type: 'number', min: 0, max: 50, step: 0.5, value: String(def.gap) });
  const separator = el('input', { type: 'checkbox' });
  separator.checked = def.separator;
  const balance = el('input', { type: 'checkbox' });
  balance.checked = def.balance;
  const scope = el('select', null,
    hasSection ? el('option', { value: 'section' }, t('This section')) : null,
    el('option', { value: 'document' }, t('Whole document')),
    el('option', { value: 'here' }, t('From this paragraph on (new page)')));
  const field = (label, input) => el('label', { class: 'field' }, el('span', null, label), input);
  const check = (input, label) => el('label', { class: 'check' }, input, el('span', null, label));
  const content = el('div', { class: 'form-grid' },
    field(t('Number of columns:'), count),
    field(t('Distance between columns:'), el('span', { class: 'form-row' }, gap, t(' mm'))),
    check(separator, t('Line between columns')),
    check(balance, t('Balance the columns at the end of the section')),
    field(t('Apply to:'), scope));
  const ok = await dialog(t('Columns'), content, okCancel());
  if (!ok) return null;
  const n = Math.min(MAX_COLUMNS, Math.max(1, parseInt(count.value, 10) || 1));
  const result = equalColumns(n);
  if (n === def.count) result.widths = def.widths;
  result.gap = Math.min(50, Math.max(0, Number(gap.value) || 0));
  result.separator = separator.checked;
  result.balance = balance.checked;
  return { def: result, scope: scope.value };
}

// ---------------------------------------------------------------------------
// DOCX and ODT
// ---------------------------------------------------------------------------

const TWIPS_PER_MM = 1440 / 25.4;

// The groups of top-level nodes of a document: [{def (null: one column), nodes}].
export function sectionGroups(holder) {
  const groups = [];
  let plain = null;
  for (const node of [...holder.childNodes]) {
    if (isSection(node)) {
      groups.push({ def: parseColumns(node.dataset.columns), nodes: [...node.childNodes] });
      plain = null;
    } else {
      if (!plain) groups.push(plain = { def: null, nodes: [] });
      plain.nodes.push(node);
    }
  }
  if (!groups.length) groups.push({ def: null, nodes: [] });
  return groups;
}

// <w:cols> for a definition; textWidth: the width of the text in twips.
export function docxCols(def, textWidth) {
  if (!def || def.count <= 1) return '<w:cols w:space="708"/>';
  const space = Math.round(def.gap * TWIPS_PER_MM);
  const equal = def.widths.every((w) => Math.abs(w - def.widths[0]) < 0.1);
  let xml = `<w:cols w:num="${def.count}" w:space="${space}"${def.separator ? ' w:sep="1"' : ''} w:equalWidth="${equal ? 1 : 0}"`;
  if (equal) return xml + '/>';
  const free = Math.max(def.count * 100, textWidth - space * (def.count - 1));
  xml += '>';
  def.widths.forEach((w, i) => {
    xml += `<w:col w:w="${Math.round((free * w) / 100)}"${i < def.count - 1 ? ` w:space="${space}"` : ''}/>`;
  });
  return xml + '</w:cols>';
}

// The definition of a <w:cols> element (null for one column).
export function columnsFromDocx(cols, attrOf) {
  if (!cols) return null;
  const columns = [...cols.children].filter((c) => c.localName === 'col');
  const equal = attrOf(cols, 'equalWidth') !== '0' && attrOf(cols, 'equalWidth') !== 'false';
  const count = equal || !columns.length ? parseInt(attrOf(cols, 'num') || '1', 10) || 1 : columns.length;
  if (count <= 1) return null;
  const def = equalColumns(count);
  if (!equal && columns.length) def.widths = normalized(columns.map((c) => Number(attrOf(c, 'w')) || 0), def.count);
  const space = Number(attrOf(cols, 'space'));
  if (Number.isFinite(space)) def.gap = Math.min(50, Math.max(0, space / TWIPS_PER_MM));
  def.separator = ['1', 'true', 'on'].includes(attrOf(cols, 'sep') || '');
  def.balance = false;
  return def;
}

// The section style of ODF (inside <style:style style:family="section">).
export function odtSectionProps(def, endnotesHere = false) {
  const half = (def.gap / 2).toFixed(2);
  let xml = `<style:section-properties text:dont-balance-text-columns="${def.balance ? 'false' : 'true'}">` +
    `<style:columns fo:column-count="${def.count}" fo:column-gap="${def.gap.toFixed(2)}mm">`;
  if (def.separator) xml += '<style:column-sep style:width="0.2mm" style:color="#808080" style:height="100%" style:vertical-align="top"/>';
  def.widths.forEach((w, i) => {
    xml += `<style:column style:rel-width="${Math.round(w * 100)}*" fo:start-indent="${i ? half : '0.00'}mm" fo:end-indent="${i < def.count - 1 ? half : '0.00'}mm"/>`;
  });
  xml += '</style:columns>';
  // the endnotes of the section at its end (ODF: a notes configuration of the section)
  if (endnotesHere) xml += '<text:notes-configuration text:note-class="endnote"/>';
  return xml + '</style:section-properties>';
}

// The definition of a <style:columns> element of ODF (null for one column).
export function columnsFromOdt(columns, attrOf) {
  if (!columns) return null;
  const list = [...columns.children].filter((c) => c.localName === 'column');
  const count = parseInt(attrOf(columns, 'column-count') || '1', 10) || 1;
  if (count <= 1) return null;
  const def = equalColumns(count);
  if (list.length === def.count) def.widths = normalized(list.map((c) => parseFloat(attrOf(c, 'rel-width')) || 0), def.count);
  const gap = attrOf(columns, 'column-gap');
  const mm = gap ? lengthMm(gap) : null;
  if (mm !== null) def.gap = Math.min(50, Math.max(0, mm));
  def.separator = [...columns.children].some((c) => c.localName === 'column-sep');
  return def;
}

function lengthMm(text) {
  const m = /^(-?[\d.]+)\s*(mm|cm|in|pt|px)?$/.exec(String(text).trim());
  if (!m) return null;
  const v = parseFloat(m[1]);
  return { mm: v, cm: v * 10, in: v * 25.4, pt: (v * 25.4) / 72, px: (v * 25.4) / 96 }[m[2] || 'mm'];
}

// Wraps the parts of a read document into sections. ends: [{last, def}] in order: the last
// node of every section (of the holder's children) and its columns (null: one column).
export function wrapSections(holder, ends) {
  let start = holder.firstChild;
  for (const end of ends) {
    if (!end.last || end.last.parentNode !== holder) continue;
    const nodes = [];
    for (let n = start; n; n = n.nextSibling) {
      nodes.push(n);
      if (n === end.last) break;
    }
    if (!nodes.length || !nodes.includes(end.last)) continue;
    start = end.last.nextSibling;
    if (!end.def || end.def.count <= 1) continue;
    const div = document.createElement('div');
    div.className = 'ws-columns';
    div.dataset.columns = columnsToString(end.def);
    holder.insertBefore(div, nodes[0]);
    div.append(...nodes);
  }
}
