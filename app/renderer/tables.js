// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Table tools (spec 5.7): inserting tables, rows and columns, deleting, merging and splitting
// cells, sizes, colours, borders, vertical alignment, header rows and export as CSV.
// All functions work on the table that contains the cursor and run as one undo step.

import { tableGrid } from './formats/txtp.js';

export const MAX_ROWS = 400;
export const MAX_COLUMNS = 50;

function newCell(template) {
  const td = document.createElement('td');
  if (template) {
    for (const p of ['borderTop', 'borderRight', 'borderBottom', 'borderLeft', 'padding', 'verticalAlign']) {
      if (template.style[p]) td.style[p] = template.style[p];
    }
  }
  const p = document.createElement('p');
  p.append(document.createElement('br'));
  td.append(p);
  return td;
}

export function createTable(rows, columns) {
  const table = document.createElement('table');
  table.style.width = '100%';
  table.style.borderCollapse = 'collapse';
  const colgroup = document.createElement('colgroup');
  for (let c = 0; c < columns; c++) {
    const col = document.createElement('col');
    col.style.width = `${Math.round(10000 / columns) / 100}%`;
    colgroup.append(col);
  }
  table.append(colgroup);
  const body = document.createElement('tbody');
  for (let r = 0; r < rows; r++) {
    const tr = document.createElement('tr');
    for (let c = 0; c < columns; c++) tr.append(newCell());
    body.append(tr);
  }
  table.append(body);
  return table;
}

// The position of a cell in the grid of its table.
function locate(cell) {
  const table = cell.closest('table');
  const grid = tableGrid(table);
  const entry = grid.cells.find((e) => e.cell === cell);
  return { table, grid, row: entry.row, column: entry.column };
}

function rowElements(table) {
  return [...table.rows].filter((r) => r.closest('table') === table);
}

export function insertRow(cell, below) {
  const { table, grid, row } = locate(cell);
  const rows = rowElements(table);
  if (rows.length >= MAX_ROWS) return null;
  const target = below ? row + (cell.rowSpan || 1) - 1 : row;
  const tr = document.createElement('tr');
  const insertIndex = below ? target + 1 : target;
  const grown = new Set();
  for (let c = 0; c < grid.columns; c++) {
    // A cell that spans over the new row grows instead of getting a neighbour.
    const above = grid.taken[insertIndex - 1]?.[c];
    const at = grid.taken[insertIndex]?.[c];
    if (above && at && above === at) {
      if (!grown.has(above)) {
        above.rowSpan = (above.rowSpan || 1) + 1;
        grown.add(above);
      }
      continue;
    }
    tr.append(newCell(cell));
  }
  if (below) rows[target].after(tr);
  else rows[target].before(tr);
  return tr.cells[0] || null;
}

export function insertColumn(cell, right) {
  const { table, grid, column } = locate(cell);
  if (grid.columns >= MAX_COLUMNS) return;
  const target = right ? column + (cell.colSpan || 1) : column;
  const rows = rowElements(table);
  const handled = new Set();
  rows.forEach((tr, r) => {
    const at = grid.taken[r][target];
    const before = grid.taken[r][target - 1];
    if (at && before && at === before) {
      if (!handled.has(at)) {
        at.colSpan = (at.colSpan || 1) + 1;
        handled.add(at);
      }
      return;
    }
    if (at && handled.has(at)) return;
    // insert before the first cell that starts at or after the target column
    const td = newCell(cell);
    const next = [...tr.cells].find((c) => grid.cells.find((e) => e.cell === c).column >= target);
    if (next) next.before(td);
    else tr.append(td);
  });
  const colgroup = table.querySelector(':scope > colgroup');
  if (colgroup) {
    const cols = [...colgroup.children];
    const col = document.createElement('col');
    if (cols[target]) cols[target].before(col);
    else colgroup.append(col);
    const all = [...colgroup.children];
    if (all.every((c) => !c.style.width || c.style.width.endsWith('%'))) {
      all.forEach((c) => { c.style.width = `${Math.round(10000 / all.length) / 100}%`; });
    }
  }
}

export function deleteRow(cell) {
  const { table, grid, row } = locate(cell);
  const rows = rowElements(table);
  if (rows.length <= 1) {
    table.remove();
    return;
  }
  for (let c = 0; c < grid.columns; c++) {
    const owner = grid.taken[row][c];
    if (!owner) continue;
    const entry = grid.cells.find((e) => e.cell === owner);
    if ((owner.rowSpan || 1) > 1) {
      if (entry.row === row) {
        // the cell starts here: move it down one row
        const nextRow = rows[row + 1];
        const moved = owner;
        moved.rowSpan -= 1;
        const after = [...nextRow.cells].find((x) => grid.cells.find((e) => e.cell === x).column > entry.column);
        if (after) after.before(moved);
        else nextRow.append(moved);
      } else {
        owner.rowSpan -= 1;
      }
      c += (owner.colSpan || 1) - 1;
    }
  }
  rows[row].remove();
}

export function deleteColumn(cell) {
  const { table, grid, column } = locate(cell);
  if (grid.columns <= 1) {
    table.remove();
    return;
  }
  const done = new Set();
  for (let r = 0; r < grid.rows; r++) {
    const owner = grid.taken[r][column];
    if (!owner || done.has(owner)) continue;
    done.add(owner);
    if ((owner.colSpan || 1) > 1) owner.colSpan -= 1;
    else owner.remove();
  }
  const cols = table.querySelectorAll(':scope > colgroup > col');
  if (cols[column]) cols[column].remove();
}

// Merges the cells of the rectangle between two cells into the first one.
export function mergeCells(a, b) {
  const { table, grid, row: r1, column: c1 } = locate(a);
  const lb = locate(b);
  if (lb.table !== table) return false;
  let top = Math.min(r1, lb.row);
  let left = Math.min(c1, lb.column);
  let bottom = Math.max(r1 + (a.rowSpan || 1) - 1, lb.row + (b.rowSpan || 1) - 1);
  let right = Math.max(c1 + (a.colSpan || 1) - 1, lb.column + (b.colSpan || 1) - 1);
  // grow the rectangle until no cell sticks out
  let changed = true;
  while (changed) {
    changed = false;
    for (const e of grid.cells) {
      const eb = e.row + (e.cell.rowSpan || 1) - 1;
      const er = e.column + (e.cell.colSpan || 1) - 1;
      const inside = e.row <= bottom && eb >= top && e.column <= right && er >= left;
      if (!inside) continue;
      if (e.row < top) { top = e.row; changed = true; }
      if (eb > bottom) { bottom = eb; changed = true; }
      if (e.column < left) { left = e.column; changed = true; }
      if (er > right) { right = er; changed = true; }
    }
  }
  const target = grid.taken[top][left];
  const others = [...new Set(grid.cells.filter((e) => e.row >= top && e.row <= bottom && e.column >= left && e.column <= right)
    .map((e) => e.cell))].filter((c) => c !== target);
  if (!others.length) return false;
  for (const cell of others) {
    const empty = !cell.textContent.trim() && !cell.querySelector('img, table');
    if (!empty) while (cell.firstChild) target.append(cell.firstChild);
    cell.remove();
  }
  target.rowSpan = bottom - top + 1;
  target.colSpan = right - left + 1;
  // rows that lost all their cells
  for (const tr of rowElements(table)) if (!tr.cells.length) tr.remove();
  return true;
}

export function splitCell(cell) {
  const { table, grid, row, column } = locate(cell);
  const rs = cell.rowSpan || 1;
  const cs = cell.colSpan || 1;
  if (rs === 1 && cs === 1) return false;
  const rows = rowElements(table);
  for (let r = row; r < row + rs; r++) {
    for (let c = column; c < column + cs; c++) {
      if (r === row && c === column) continue;
      const td = newCell(cell);
      const tr = rows[r];
      const next = [...tr.cells].find((x) => {
        const e = grid.cells.find((g) => g.cell === x);
        return e && e.column > c && x !== cell;
      });
      if (r === row) {
        // directly after the split cell (or its new siblings)
        let anchor = cell;
        while (anchor.nextElementSibling && anchor.nextElementSibling.dataset.split) anchor = anchor.nextElementSibling;
        td.dataset.split = '1';
        anchor.after(td);
      } else if (next) {
        next.before(td);
      } else {
        tr.append(td);
      }
    }
  }
  table.querySelectorAll('[data-split]').forEach((c) => delete c.dataset.split);
  cell.rowSpan = 1;
  cell.colSpan = 1;
  cell.removeAttribute('rowspan');
  cell.removeAttribute('colspan');
  return true;
}

export function cellsOfTable(cell) {
  const table = cell.closest('table');
  return [...table.querySelectorAll('td, th')].filter((c) => c.closest('table') === table);
}

export function setColumnWidth(cell, px) {
  const { table, grid, column } = locate(cell);
  let colgroup = table.querySelector(':scope > colgroup');
  if (!colgroup) {
    colgroup = document.createElement('colgroup');
    for (let c = 0; c < grid.columns; c++) colgroup.append(document.createElement('col'));
    table.prepend(colgroup);
  }
  // fixed widths for all columns, so that the others keep their size
  const cols = [...colgroup.children];
  const widths = cols.map((col, i) => {
    const e = grid.cells.find((g) => g.column === i && (g.cell.colSpan || 1) === 1);
    return e ? e.cell.offsetWidth : 100;  // offsetWidth is not affected by the zoom
  });
  cols.forEach((col, i) => { col.style.width = `${Math.round(i === column ? px : widths[i])}px`; });
  table.style.width = 'auto';
  table.style.tableLayout = 'fixed';
}

export function setRowHeight(cell, px) {
  const tr = cell.closest('tr');
  for (const c of tr.cells) c.style.height = px ? `${px}px` : '';
}

export function setCellStyle(cells, properties) {
  for (const c of cells) {
    for (const [p, v] of Object.entries(properties)) {
      if (v === null) c.style.removeProperty(p);
      else c.style.setProperty(p, v);
    }
  }
}

// Repeats the rows from the top to the row of the cursor on every page (as <thead>).
export function toggleHeaderRows(cell) {
  const table = cell.closest('table');
  if (table.tHead) {
    const head = table.tHead;
    const body = table.tBodies[0] || table.appendChild(document.createElement('tbody'));
    for (const tr of [...head.rows].reverse()) body.prepend(tr);
    head.remove();
    return false;
  }
  const { row } = locate(cell);
  const rows = rowElements(table);
  const head = document.createElement('thead');
  for (let r = 0; r <= row; r++) head.append(rows[r]);
  const colgroup = table.querySelector(':scope > colgroup');
  if (colgroup) colgroup.after(head);
  else table.prepend(head);
  return true;
}

// ---------------------------------------------------------------------------
// Table styles (Word's "Table Design", Writer's AutoFormat, Pages' table styles)
// ---------------------------------------------------------------------------
// A style sets the shading, borders and text format of every cell from its role: header row,
// total row, first/last column, banded rows or columns. The result is written into the cells
// (so that every file format keeps it); data-table-style and data-table-look remember the
// choice, and the style is applied again when rows or columns change.

export const TABLE_COLORS = { blue: '#4472c4', orange: '#ed7d31', gray: '#a5a5a5', gold: '#ffc000', green: '#70ad47', teal: '#5b9bd5' };
export const LOOK_OPTIONS = ['header', 'total', 'banded', 'first', 'last', 'bandedColumns'];
const DEFAULT_LOOK = ['header', 'banded', 'first'];

// The styles: 'grid' and 'plain', and the families light, list, grid and dark in each colour.
export function tableStyleIds() {
  const ids = ['grid', 'plain', 'simple'];
  for (const family of ['light', 'list', 'gridcolor', 'dark']) for (const color of Object.keys(TABLE_COLORS)) ids.push(`${family}-${color}`);
  return ids;
}

function mix(hex, amount) {
  // amount > 0: lighter (towards white), < 0: darker
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => Math.round(amount >= 0 ? c + (255 - c) * amount : c * (1 + amount)));
  return `#${ch.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

// Word's built-in table styles for ours (the colours are Office's accents 1–6): written as the
// style of the table in DOCX, so that Word shows its name; read back from Word's names.
const WORD_ACCENTS = { blue: 1, orange: 2, gray: 3, gold: 4, teal: 5, green: 6 };
const WORD_FAMILIES = {
  light: ['GridTable1Light', 'Grid Table 1 Light'], list: ['ListTable3', 'List Table 3'],
  gridcolor: ['GridTable4', 'Grid Table 4'], dark: ['GridTable5Dark', 'Grid Table 5 Dark'],
};

export function wordTableStyle(id) {
  if (id === 'grid') return { id: 'TableGrid', name: 'Table Grid' };
  if (id === 'plain') return { id: 'PlainTable1', name: 'Plain Table 1' };
  if (id === 'simple') return { id: 'TableSimple1', name: 'Table Simple 1' };
  const [family, color] = String(id || '').split('-');
  const w = WORD_FAMILIES[family];
  const n = WORD_ACCENTS[color];
  if (!w || !n) return null;
  return { id: `${w[0]}-Accent${n}`, name: `${w[1]} Accent ${n}` };
}

// Our style for the style of a Word table (its id or name, e.g. "GridTable4-Accent1",
// "Grid Table 4 Accent 1", older "Light Shading Accent 1"); null for plain or unknown styles.
export function tableStyleFromWord(idOrName) {
  const key = String(idOrName || '').replace(/[\s_-]+/g, '').toLowerCase();
  if (!key || key === 'tablegrid' || key === 'normaltable' || key === 'tablenormal') return null;
  if (/^plaintable\d/.test(key)) return 'plain';
  if (/^tablesimple\d/.test(key)) return 'simple';
  const accent = /accent(\d)$/.exec(key);
  const color = accent ? Object.keys(WORD_ACCENTS).find((c) => WORD_ACCENTS[c] === Number(accent[1])) || 'blue' : 'gray';
  const base = key.replace(/accent\d$/, '');
  let family = null;
  if (/^(gridtable|listtable)[12]light|^(gridtable|listtable)2|^lightshading|^lightlist|^lightgrid/.test(base)) family = 'light';
  else if (/^listtable[34]|^mediumshading|^mediumlist/.test(base)) family = 'list';
  else if (/^gridtable[34]|^mediumgrid/.test(base)) family = 'gridcolor';
  else if (/^(gridtable|listtable)[567]|^darklist|^colorful/.test(base)) family = 'dark';
  return family ? `${family}-${color}` : null;
}

export function tableLook(table) {
  const raw = table?.getAttribute('data-table-look');
  if (raw === null || raw === undefined) return [...DEFAULT_LOOK];
  return raw.split(/[\s,]+/).filter((x) => LOOK_OPTIONS.includes(x));
}

// The format of one cell: {background, color, bold, borders: {top, right, bottom, left}}.
function styleCell(id, role) {
  const [family, colorName] = id.split('-');
  const accent = TABLE_COLORS[colorName] || '#000000';
  const line = (w, c) => `${w}px solid ${c}`;
  const f = { background: '', color: '', bold: role.emphasis, borders: {} };
  const all = (v) => { f.borders = { top: v, right: v, bottom: v, left: v }; };
  switch (family) {
    case 'grid':
      all(line(1, '#000000'));
      break;
    case 'plain':
      all('none');
      f.bold = false;
      break;
    case 'simple':
      all('none');
      if (role.header) f.borders.bottom = line(2, '#000000');
      if (role.firstRow) f.borders.top = line(2, '#000000');
      if (role.lastRow) f.borders.bottom = line(2, '#000000');
      if (role.total) f.borders.top = line(1, '#000000');
      break;
    case 'light':
      all('none');
      f.borders.top = role.firstRow ? line(1, accent) : 'none';
      f.borders.bottom = line(1, accent);
      if (role.header) f.borders.bottom = line(2, accent);
      if (role.total) f.borders.top = line(2, accent);
      if (role.band && !role.header && !role.total) f.background = mix(accent, 0.8);
      f.color = role.header || role.total ? '' : mix(accent, -0.35);
      break;
    case 'list':
      all('none');
      f.borders.bottom = line(1, mix(accent, 0.4));
      if (role.header) {
        f.background = accent;
        f.color = '#ffffff';
      } else if (role.total) {
        f.borders.top = line(2, accent);
      } else if (role.band) {
        f.background = mix(accent, 0.8);
      }
      break;
    case 'gridcolor':
      all(line(1, mix(accent, 0.4)));
      if (role.header) {
        f.background = accent;
        f.color = '#ffffff';
        all(line(1, accent));
      } else if (role.total) {
        f.borders.top = line(2, accent);
      } else if (role.band) {
        f.background = mix(accent, 0.8);
      }
      break;
    case 'dark':
      all(line(1, '#ffffff'));
      f.background = role.header || role.total || role.edgeColumn ? mix(accent, -0.5) : role.band ? mix(accent, -0.1) : accent;
      f.color = '#ffffff';
      break;
    default:
      break;
  }
  return f;
}

// Applies a style (or again the style of the table, when id is omitted).
export function applyTableStyle(table, id = table.getAttribute('data-table-style'), look = tableLook(table)) {
  if (!id || !tableStyleIds().includes(id)) return false;
  table.setAttribute('data-table-style', id);
  table.setAttribute('data-table-look', look.join(' '));
  table.style.borderCollapse = 'collapse';
  const grid = tableGrid(table);
  const has = (k) => look.includes(k);
  for (const { cell, row, column } of grid.cells) {
    const lastRow = row + (cell.rowSpan || 1) - 1 === grid.rows - 1;
    const lastColumn = column + (cell.colSpan || 1) - 1 === grid.columns - 1;
    const header = has('header') && row === 0;
    const total = has('total') && lastRow && grid.rows > 1;
    const first = has('first') && column === 0;
    const last = has('last') && lastColumn && grid.columns > 1;
    const bodyRow = row - (has('header') ? 1 : 0);
    const band = (has('banded') && bodyRow >= 0 && bodyRow % 2 === 0) || (has('bandedColumns') && column % 2 === 0);
    const f = styleCell(id, { header, total, band, firstRow: row === 0, lastRow, edgeColumn: first || last, emphasis: header || total || first || last });
    for (const side of ['top', 'right', 'bottom', 'left']) cell.style.setProperty(`border-${side}`, f.borders[side] || 'none');
    if (f.background) cell.style.backgroundColor = f.background;
    else cell.style.removeProperty('background-color');
    if (f.color) cell.style.color = f.color;
    else cell.style.removeProperty('color');
    if (f.bold) cell.style.fontWeight = 'bold';
    else cell.style.removeProperty('font-weight');
  }
  return true;
}

// Removes the style (the cells keep a plain grid).
export function clearTableStyle(table) {
  table.removeAttribute('data-table-style');
  table.removeAttribute('data-table-look');
  for (const cell of cellsOfTable(table.querySelector('td, th') || table)) {
    for (const p of ['background-color', 'color', 'font-weight']) cell.style.removeProperty(p);
    cell.style.border = '1px solid #000000';
  }
}

// The text format of a cell (from a table style) for the writers, which copy the cell content:
// its paragraphs get a span with the colour and weight of the cell.
export function cellTextFormat(cell, holder) {
  const color = cell.style.color;
  const bold = cell.style.fontWeight === 'bold' || parseInt(cell.style.fontWeight, 10) >= 600;
  if (!color && !bold) return holder;
  const wrap = (parent) => {
    const span = document.createElement('span');
    if (color) span.style.color = color;
    if (bold) span.style.fontWeight = 'bold';
    while (parent.firstChild) span.append(parent.firstChild);
    parent.append(span);
  };
  const blocks = [...holder.querySelectorAll('p, h1, h2, h3, h4, h5, h6, li')].filter((b) => !b.querySelector('p, li'));
  if (blocks.length) blocks.forEach(wrap);
  else wrap(holder);
  return holder;
}

// ---------------------------------------------------------------------------
// Table properties
// ---------------------------------------------------------------------------

// {align: 'left'|'center'|'right', indent (px), width: '' | 'NN%' | 'NNpx', padding (px), allowBreak}
export function tableProperties(table) {
  const s = table.style;
  const align = s.marginLeft === 'auto' && s.marginRight === 'auto' ? 'center' : s.marginLeft === 'auto' ? 'right' : 'left';
  const firstCell = table.querySelector('td, th');
  const rows = rowElements(table);
  return {
    align, indent: align === 'left' ? Math.max(0, parseFloat(s.marginLeft) || 0) : 0,
    width: s.width && s.width !== 'auto' ? s.width : '',
    padding: firstCell ? parseFloat(firstCell.style.paddingLeft || firstCell.style.padding) || 0 : 0,
    allowBreak: !rows.some((r) => r.style.breakInside === 'avoid'),
    title: table.getAttribute('data-title') || '',
  };
}

export function setTableProperties(table, o) {
  const s = table.style;
  if (o.align === 'center') {
    s.marginLeft = 'auto';
    s.marginRight = 'auto';
  } else if (o.align === 'right') {
    s.marginLeft = 'auto';
    s.marginRight = '0px';
  } else {
    s.marginRight = '';
    if (o.indent) s.marginLeft = `${Math.round(o.indent)}px`;
    else s.removeProperty('margin-left');
  }
  if (o.width !== undefined) {
    if (o.width) s.width = o.width;
    else s.width = 'auto';
  }
  if (o.padding !== undefined) {
    for (const cell of cellsOfTable(table.querySelector('td, th'))) {
      cell.style.paddingLeft = `${o.padding}px`;
      cell.style.paddingRight = `${o.padding}px`;
    }
  }
  if (o.allowBreak !== undefined) {
    for (const tr of rowElements(table)) {
      if (o.allowBreak) tr.style.removeProperty('break-inside');
      else tr.style.breakInside = 'avoid';
    }
  }
  if (o.title !== undefined) {
    if (o.title) table.setAttribute('data-title', o.title.slice(0, 500));
    else table.removeAttribute('data-title');
  }
}

// AutoFit: to the contents, to the window (full width) or fixed column widths.
export function autoFit(table, mode) {
  const colgroup = table.querySelector(':scope > colgroup');
  if (mode === 'contents') {
    colgroup?.remove();
    for (const cell of cellsOfTable(table.querySelector('td, th'))) cell.style.removeProperty('width');
    table.style.width = 'auto';
    table.style.removeProperty('table-layout');
  } else if (mode === 'window') {
    const columns = tableGrid(table).columns;
    colgroup?.remove();
    for (const cell of cellsOfTable(table.querySelector('td, th'))) cell.style.removeProperty('width');
    const group = document.createElement('colgroup');
    for (let c = 0; c < columns; c++) {
      const col = document.createElement('col');
      col.style.width = `${Math.round(10000 / columns) / 100}%`;
      group.append(col);
    }
    table.prepend(group);
    table.style.width = '100%';
    table.style.tableLayout = 'fixed';
  } else {
    // fixed: the present widths become fixed
    const first = table.querySelector('td, th');
    if (first) setColumnWidth(first, first.offsetWidth);
  }
}

// The same height for all rows, the same width for all columns.
export function distributeRows(table) {
  const rows = rowElements(table);
  const max = Math.max(...rows.map((r) => r.offsetHeight || 0));
  if (!max) return;
  for (const tr of rows) for (const c of tr.cells) c.style.height = `${max}px`;
}

export function distributeColumns(table) {
  const grid = tableGrid(table);
  const total = table.offsetWidth || 600;
  let colgroup = table.querySelector(':scope > colgroup');
  if (!colgroup) {
    colgroup = document.createElement('colgroup');
    table.prepend(colgroup);
  }
  colgroup.replaceChildren(...Array.from({ length: grid.columns }, () => {
    const col = document.createElement('col');
    col.style.width = `${Math.round(total / grid.columns)}px`;
    return col;
  }));
  for (const { cell } of grid.cells) cell.style.removeProperty('width');
  table.style.tableLayout = 'fixed';
}

// Splits the table above the row of the cell (Word's "Split Table"): an empty paragraph between.
export function splitTable(cell) {
  const { table, grid, row } = locate(cell);
  if (row === 0) return null;
  // cells that reach over the split end at it
  for (const e of grid.cells) {
    if (e.row < row && e.row + (e.cell.rowSpan || 1) > row) e.cell.rowSpan = row - e.row;
  }
  const rows = rowElements(table);
  const second = table.cloneNode(false);
  second.removeAttribute('data-title');
  const colgroup = table.querySelector(':scope > colgroup');
  if (colgroup) second.append(colgroup.cloneNode(true));
  const body = document.createElement('tbody');
  for (const tr of rows.slice(row)) body.append(tr);
  second.append(body);
  if (table.tHead && !table.tHead.rows.length) table.tHead.remove();
  const p = document.createElement('p');
  p.append(document.createElement('br'));
  table.after(p, second);
  return p;
}

// ---------------------------------------------------------------------------
// Borders of cells (Word's border presets)
// ---------------------------------------------------------------------------

// preset: all | outside | inside | none | top | bottom | left | right | insideH | insideV
export function setCellBorders(cells, preset, line = '1px solid #000000') {
  if (!cells.length) return;
  const table = cells[0].closest('table');
  const grid = tableGrid(table);
  const chosen = new Set(cells);
  const boxes = grid.cells.filter((e) => chosen.has(e.cell));
  const top = Math.min(...boxes.map((e) => e.row));
  const left = Math.min(...boxes.map((e) => e.column));
  const bottom = Math.max(...boxes.map((e) => e.row + (e.cell.rowSpan || 1) - 1));
  const right = Math.max(...boxes.map((e) => e.column + (e.cell.colSpan || 1) - 1));
  for (const e of boxes) {
    const edge = {
      top: e.row === top, left: e.column === left,
      bottom: e.row + (e.cell.rowSpan || 1) - 1 === bottom, right: e.column + (e.cell.colSpan || 1) - 1 === right,
    };
    const set = (side, on) => e.cell.style.setProperty(`border-${side}`, on ? line : 'none');
    for (const side of ['top', 'right', 'bottom', 'left']) {
      switch (preset) {
        case 'all': set(side, true); break;
        case 'none': set(side, false); break;
        case 'outside': if (edge[side]) set(side, true); break;
        case 'inside': if (!edge[side]) set(side, true); break;
        case 'insideH': if (!edge[side] && (side === 'top' || side === 'bottom')) set(side, true); break;
        case 'insideV': if (!edge[side] && (side === 'left' || side === 'right')) set(side, true); break;
        default: if (side === preset && edge[side]) set(side, true); break;
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Text to table and back
// ---------------------------------------------------------------------------

export const SEPARATORS = { tab: '\t', comma: ',', semicolon: ';', paragraph: '\n' };

// The paragraphs become rows, their parts (split at the separator) cells.
export function textToTable(blocks, separator = '\t') {
  const lines = blocks.map((b) => b.textContent.replace(/\u00a0/g, ' '));
  let rows;
  if (separator === '\n') rows = lines.map((l) => [l]);
  else rows = lines.map((l) => l.split(separator));
  const columns = Math.min(MAX_COLUMNS, Math.max(1, ...rows.map((r) => r.length)));
  const table = createTable(Math.min(MAX_ROWS, rows.length), columns);
  table.querySelectorAll('td').forEach((td) => {
    td.style.border = '1px solid #000000';
  });
  const tableRows = [...table.rows];
  rows.slice(0, MAX_ROWS).forEach((cells, r) => {
    cells.slice(0, columns).forEach((text, c) => {
      const p = tableRows[r].cells[c].querySelector('p');
      if (text.trim()) p.textContent = text.trim();
    });
  });
  return table;
}

// Each row becomes a paragraph, its cells separated by the separator (nested tables as text).
export function tableToText(table, separator = '\t') {
  const out = [];
  for (const tr of rowElements(table)) {
    const parts = [...tr.cells].map((c) => c.innerText !== undefined && c.isConnected ? c.innerText.replace(/\n+$/, '').replace(/\n/g, ' ') : c.textContent.trim());
    if (separator === '\n') {
      for (const part of parts) out.push(part);
    } else {
      out.push(parts.join(separator));
    }
  }
  return out.map((text) => {
    const p = document.createElement('p');
    if (text) p.textContent = text;
    else p.append(document.createElement('br'));
    return p;
  });
}

// ---------------------------------------------------------------------------
// Formulas in cells (Word's Table > Formula, Pages' and Writer's formulas)
// ---------------------------------------------------------------------------
// <span class="ws-formula" data-formula="=SUM(ABOVE)" data-number-format="0.00">result</span>
// Functions: SUM, AVERAGE, MIN, MAX, COUNT, PRODUCT, ABS, ROUND, INT; arguments ABOVE, BELOW, LEFT,
// RIGHT, cell references (A1) and ranges (A1:B3), numbers and + - * / ( ) with them.

export const FORMULA_FUNCTIONS = ['SUM', 'AVERAGE', 'MIN', 'MAX', 'COUNT', 'PRODUCT', 'ABS', 'ROUND', 'INT'];
export const NUMBER_FORMATS = ['', '0', '0.00', '#,##0', '#,##0.00', '0%', '0.00%'];

// The number in a cell (1.234,5 and 1,234.5 are both understood; a formula cell counts with its result).
function cellNumber(cell, lang) {
  if (!cell) return null;
  const text = cell.textContent.replace(/[\s\u00a0]/g, '');
  if (!text) return null;
  let t = text.replace(/[€$£%]/g, '');
  const de = /,\d{1,2}$/.test(t) || (/\.\d{3}(,|$)/.test(t) && !/\.\d{1,2}$/.test(t)) || /^(de|fr|it|nl|pt|es)/.test(lang || '') && /^\d+,\d+$/.test(t);
  t = de ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
  const n = Number(t);
  if (!Number.isFinite(n)) return null;
  return /%$/.test(text) ? n / 100 : n;
}

function column(letters) {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export function evaluateFormula(cell, formula, lang = '') {
  const table = cell.closest('table');
  const grid = tableGrid(table);
  const me = grid.cells.find((e) => e.cell === cell);
  const at = (r, c) => (grid.taken[r]?.[c]) || null;
  const values = (cells) => [...new Set(cells.filter(Boolean))].filter((c) => c !== cell).map((c) => cellNumber(c, lang)).filter((n) => n !== null);
  const direction = (dir) => {
    const list = [];
    if (dir === 'ABOVE') for (let r = me.row - 1; r >= 0; r--) list.push(at(r, me.column));
    if (dir === 'BELOW') for (let r = me.row + (cell.rowSpan || 1); r < grid.rows; r++) list.push(at(r, me.column));
    if (dir === 'LEFT') for (let c = me.column - 1; c >= 0; c--) list.push(at(me.row, c));
    if (dir === 'RIGHT') for (let c = me.column + (cell.colSpan || 1); c < grid.columns; c++) list.push(at(me.row, c));
    return values(list);
  };
  const src = String(formula || '').trim().replace(/^=/, '').toUpperCase();
  if (!src || src.length > 500) throw new Error('formula');
  const tokens = src.match(/[A-Z]+\d+:[A-Z]+\d+|[A-Z]+\d+|[A-Z]+|\d+(?:[.,]\d+)?|[-+*/(),;%]|\S/g) || [];
  let i = 0;
  const peek = () => tokens[i];
  const next = () => tokens[i++];
  const fail = () => { throw new Error('formula'); };
  const ref = (token) => {
    const m = /^([A-Z]+)(\d+)$/.exec(token);
    return at(Number(m[2]) - 1, column(m[1]));
  };
  const range = (token) => {
    const [a, b] = token.split(':').map((x) => /^([A-Z]+)(\d+)$/.exec(x));
    const r1 = Math.min(+a[2], +b[2]) - 1;
    const r2 = Math.max(+a[2], +b[2]) - 1;
    const c1 = Math.min(column(a[1]), column(b[1]));
    const c2 = Math.max(column(a[1]), column(b[1]));
    const list = [];
    for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) list.push(at(r, c));
    return values(list);
  };
  // argument lists of functions: numbers
  const argument = () => {
    const token = peek();
    if (['ABOVE', 'BELOW', 'LEFT', 'RIGHT'].includes(token)) { next(); return direction(token); }
    if (/^[A-Z]+\d+:[A-Z]+\d+$/.test(token || '')) { next(); return range(token); }
    return [expression()];
  };
  const call = (name) => {
    if (next() !== '(') fail();
    let args = [];
    if (peek() !== ')') {
      args = args.concat(argument());
      while (peek() === ',' || peek() === ';') { next(); args = args.concat(argument()); }
    }
    if (next() !== ')') fail();
    switch (name) {
      case 'SUM': return args.reduce((a, b) => a + b, 0);
      case 'AVERAGE': return args.length ? args.reduce((a, b) => a + b, 0) / args.length : 0;
      case 'MIN': return args.length ? Math.min(...args) : 0;
      case 'MAX': return args.length ? Math.max(...args) : 0;
      case 'COUNT': return args.length;
      case 'PRODUCT': return args.reduce((a, b) => a * b, 1);
      case 'ABS': return Math.abs(args[0] ?? 0);
      case 'ROUND': { const f = 10 ** (args[1] ?? 0); return Math.round((args[0] ?? 0) * f) / f; }
      case 'INT': return Math.trunc(args[0] ?? 0);
      default: return fail();
    }
  };
  const factor = () => {
    const token = next();
    if (token === undefined) fail();
    if (token === '-') return -factor();
    if (token === '+') return factor();
    if (token === '(') {
      const v = expression();
      if (next() !== ')') fail();
      return v;
    }
    let v;
    if (/^\d/.test(token)) v = Number(token.replace(',', '.'));
    else if (FORMULA_FUNCTIONS.includes(token)) v = call(token);
    else if (/^[A-Z]+\d+$/.test(token)) v = cellNumber(ref(token), lang) ?? 0;
    else fail();
    if (peek() === '%') { next(); v /= 100; }
    return v;
  };
  const term = () => {
    let v = factor();
    while (peek() === '*' || peek() === '/') v = next() === '*' ? v * factor() : v / factor();
    return v;
  };
  function expression() {
    let v = term();
    while (peek() === '+' || peek() === '-') v = next() === '+' ? v + term() : v - term();
    return v;
  }
  const result = expression();
  if (i < tokens.length || !Number.isFinite(result)) fail();
  return result;
}

// A number in a format of NUMBER_FORMATS, with the separators of the language.
export function formatNumber(value, format, lang = '') {
  const percent = /%$/.test(format || '');
  const v = percent ? value * 100 : value;
  const decimals = format ? (/\.(0+)/.exec(format)?.[1].length || 0) : (Number.isInteger(v) ? 0 : Math.min(10, (String(v).split('.')[1] || '').length));
  const grouping = /#,##/.test(format || '');
  const text = new Intl.NumberFormat(lang || undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: grouping }).format(v);
  return percent ? `${text} %`.replace(/^(.*) %$/, /^(en|nl)/.test(lang) ? '$1%' : '$1 %') : text;
}

export function createFormula(formula, numberFormat = '') {
  const span = document.createElement('span');
  span.className = 'ws-formula';
  span.contentEditable = 'false';
  span.dataset.formula = formula.startsWith('=') ? formula : `=${formula}`;
  if (numberFormat) span.dataset.numberFormat = numberFormat;
  return span;
}

// Calculates all formulas in a container again (a formula that fails shows "!Error").
export function updateFormulas(root, lang = '', errorText = '!Error') {
  let changed = false;
  for (const span of root.querySelectorAll('span.ws-formula[data-formula]')) {
    const cell = span.closest('td, th');
    let text;
    try {
      if (!cell) throw new Error('formula');
      text = formatNumber(evaluateFormula(cell, span.dataset.formula, lang), span.dataset.numberFormat || '', lang);
    } catch {
      text = errorText;
    }
    if (span.textContent !== text) {
      span.textContent = text;
      changed = true;
    }
  }
  return changed;
}
