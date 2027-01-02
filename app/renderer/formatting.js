// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Formats of Word, LibreOffice Writer and Pages beyond the plain CSS ones, shared by the editor,
// the dialogs and the file formats:
//
//   - character effects: <span data-fx="outline shadow ..."> (outline, shadow, emboss, engrave,
//     hidden, border, emphasis marks); the look comes from FORMATTING_CSS. An empty data-fx
//     turns the effects of an outer span off.
//   - paragraph options as CSS of the block: keep with next (break-after: avoid), keep lines
//     together (break-inside: avoid), page break before (break-before: page), no widow/orphan
//     control (widows: 1), no hyphenation (hyphens: manual), right to left (direction: rtl),
//     borders (border-*, padding-*) and shading (background-color).
//   - tab stops: data-tabs="72l 216c. 432r_" (position in points, l|c|r|d for left, centre,
//     right, decimal, then the leader . - _); the tabs of the text are laid out by layoutTabs().
//   - drop caps: data-dropcap="drop|margin" data-drop-lines="3" data-drop-gap="2" (points).

export const FX = ['outline', 'shadow', 'emboss', 'engrave', 'hidden', 'border', 'emph-dot', 'emph-circle', 'emph-disc', 'emph-accent'];
export const EMPHASIS = ['dot', 'circle', 'disc', 'accent'];

// The valid effects of an attribute value.
export function fxTokens(value) {
  return [...new Set(String(value || '').split(/\s+/).filter((t) => FX.includes(t)))];
}

// The effects at a node: those of the nearest element with data-fx (an empty one ends them).
export function fxAt(node, stop = null) {
  for (let n = node?.nodeType === 1 ? node : node?.parentElement; n && n !== stop; n = n.parentElement) {
    if (n.hasAttribute?.('data-fx')) return fxTokens(n.getAttribute('data-fx'));
  }
  return [];
}

// The effects of a format object of the file formats ({outline, shadow, emboss, engrave, hidden,
// charBorder, emphasis}) and back.
export function fxFromFormat(f) {
  const out = [];
  if (f.outline) out.push('outline');
  if (f.emboss) out.push('emboss');
  else if (f.engrave) out.push('engrave');
  else if (f.shadow) out.push('shadow');
  if (f.hidden) out.push('hidden');
  if (f.charBorder) out.push('border');
  if (EMPHASIS.includes(f.emphasis)) out.push(`emph-${f.emphasis}`);
  return out;
}

export function formatFromFx(tokens, f = {}) {
  const set = new Set(tokens);
  f.outline = set.has('outline');
  f.shadow = set.has('shadow');
  f.emboss = set.has('emboss');
  f.engrave = set.has('engrave');
  f.hidden = set.has('hidden');
  f.charBorder = set.has('border');
  f.emphasis = EMPHASIS.find((e) => set.has(`emph-${e}`)) || '';
  return f;
}

// The character format of an element for the file formats: effects and raised/lowered text
// (vertical-align in points). Merged into the format of the writers.
export function mergeEffects(f, element) {
  if (element.hasAttribute?.('data-fx')) formatFromFx(fxTokens(element.getAttribute('data-fx')), f);
  const va = element.style?.verticalAlign;
  if (va && /^-?[\d.]+(pt|px)$/.test(va)) f.raise = va.endsWith('px') ? parseFloat(va) * 0.75 : parseFloat(va);
  else if (va === 'baseline') f.raise = 0;
  return f;
}

// A span for runs read from a file: data-fx and the raised position, or null if none.
export function effectsSpan(f) {
  const fx = fxFromFormat(f);
  if (!fx.length && !f.raise) return null;
  const span = document.createElement('span');
  if (fx.length) span.setAttribute('data-fx', fx.join(' '));
  if (f.raise) span.style.verticalAlign = `${Math.round(f.raise * 10) / 10}pt`;
  return span;
}

// ---------------------------------------------------------------------------
// Paragraph options
// ---------------------------------------------------------------------------

export const BORDER_STYLES = ['solid', 'double', 'dotted', 'dashed'];
const SIDES = ['top', 'right', 'bottom', 'left'];
// Word's distance between text and border (points): 1 above and below, 4 left and right.
export const BORDER_SPACE = { top: 1, right: 4, bottom: 1, left: 4 };

function cssPoints(value) {
  if (!value) return null;
  const n = parseFloat(value);
  if (!Number.isFinite(n)) return null;
  if (value.endsWith('px')) return n * 0.75;
  if (value.endsWith('pt')) return n;
  if (value.endsWith('mm')) return n * 72 / 25.4;
  if (value.endsWith('cm')) return n * 72 / 2.54;
  if (value.endsWith('in')) return n * 72;
  return n * 0.75;
}

export function hexColor(value) {
  if (!value) return null;
  if (/^#[0-9a-f]{6}$/i.test(value)) return value.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(value)) return `#${[...value.slice(1)].map((c) => c + c).join('')}`.toLowerCase();
  const m = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?\s*\)$/.exec(value);
  if (!m || (m[4] !== undefined && Number(m[4]) === 0)) return null;
  return `#${[m[1], m[2], m[3]].map((v) => Number(v).toString(16).padStart(2, '0')).join('')}`;
}

// The options of a paragraph (see the header). Missing values are the defaults.
export function paragraphOptions(block) {
  const s = block.style;
  const borders = {};
  for (const side of SIDES) {
    const style = s.getPropertyValue(`border-${side}-style`);
    if (!style || style === 'none' || style === 'hidden') continue;
    borders[side] = {
      style: BORDER_STYLES.includes(style) ? style : 'solid',
      width: cssPoints(s.getPropertyValue(`border-${side}-width`)) ?? 0.75,
      color: hexColor(s.getPropertyValue(`border-${side}-color`)) || '#000000',
      space: cssPoints(s.getPropertyValue(`padding-${side}`)) ?? BORDER_SPACE[side],
    };
  }
  return {
    keepNext: s.breakAfter === 'avoid' || s.pageBreakAfter === 'avoid',
    keepLines: s.breakInside === 'avoid' || s.pageBreakInside === 'avoid',
    pageBreakBefore: s.breakBefore === 'page' || s.pageBreakBefore === 'always',
    widowControl: s.widows !== '1' && s.orphans !== '1',
    noHyphen: s.hyphens === 'manual' || s.hyphens === 'none' || s.webkitHyphens === 'manual',
    rtl: s.direction === 'rtl' || block.getAttribute('dir') === 'rtl',
    borders,
    shading: hexColor(s.backgroundColor),
    tabs: parseTabs(block.dataset?.tabs),
    dropCap: dropCapOf(block),
  };
}

// Sets the given options of a paragraph (undefined ones stay).
export function setParagraphOptions(block, o) {
  const s = block.style;
  const flag = (on, props) => {
    if (on === undefined) return;
    for (const [p, v] of Object.entries(props)) {
      if (on) s.setProperty(p, v);
      else s.removeProperty(p);
    }
  };
  flag(o.keepNext, { 'break-after': 'avoid' });
  flag(o.keepLines, { 'break-inside': 'avoid' });
  if (o.pageBreakBefore !== undefined && !(o.pageBreakBefore === false && s.breakBefore !== 'page')) {
    flag(o.pageBreakBefore, { 'break-before': 'page' });
    if (!o.pageBreakBefore) s.removeProperty('page-break-before');
  }
  if (o.widowControl !== undefined) flag(!o.widowControl, { widows: '1', orphans: '1' });
  flag(o.noHyphen, { hyphens: 'manual', '-webkit-hyphens': 'manual' });
  if (o.rtl !== undefined) {
    flag(o.rtl, { direction: 'rtl' });
    if (!o.rtl) block.removeAttribute('dir');
  }
  if (o.borders !== undefined) {
    for (const side of SIDES) {
      const b = o.borders[side];
      if (b) {
        s.setProperty(`border-${side}`, `${round(b.width)}pt ${b.style} ${b.color || '#000000'}`);
        s.setProperty(`padding-${side}`, `${round(b.space ?? BORDER_SPACE[side])}pt`);
      } else if (s.getPropertyValue(`border-${side}-style`)) {
        s.removeProperty(`border-${side}`);
        s.removeProperty(`padding-${side}`);
      }
    }
  }
  if (o.shading !== undefined) {
    if (o.shading) s.backgroundColor = o.shading;
    else s.removeProperty('background-color');
  }
  if (o.tabs !== undefined) {
    if (o.tabs.length) block.dataset.tabs = tabsToString(o.tabs);
    else delete block.dataset.tabs;
  }
  if (o.dropCap !== undefined) setDropCap(block, o.dropCap);
  if (!block.getAttribute('style')) block.removeAttribute('style');
}

function round(n) {
  return Math.round(n * 100) / 100;
}

// ---------------------------------------------------------------------------
// Tab stops
// ---------------------------------------------------------------------------

export const TAB_ALIGNS = { l: 'left', c: 'center', r: 'right', d: 'decimal' };
export const TAB_LEADERS = { '.': 'dot', '-': 'hyphen', _: 'underscore' };
export const DEFAULT_TAB = 35.45;   // points (1.25 cm, as Word)

// "72l 216c." -> [{pos: 72, align: 'left', leader: ''}, {pos: 216, align: 'center', leader: 'dot'}]
export function parseTabs(value) {
  const out = [];
  for (const part of String(value || '').split(/\s+/)) {
    const m = /^([\d.]+)([lcrd])([.\-_]?)$/.exec(part);
    if (!m) continue;
    const pos = Number(m[1]);
    if (!Number.isFinite(pos) || pos < 0 || pos > 2000) continue;
    out.push({ pos, align: TAB_ALIGNS[m[2]], leader: TAB_LEADERS[m[3]] || '' });
  }
  return out.sort((a, b) => a.pos - b.pos).slice(0, 64);
}

export function tabsToString(tabs) {
  const align = Object.fromEntries(Object.entries(TAB_ALIGNS).map(([k, v]) => [v, k]));
  const leader = Object.fromEntries(Object.entries(TAB_LEADERS).map(([k, v]) => [v, k]));
  return [...tabs].sort((a, b) => a.pos - b.pos)
    .map((t) => `${round(t.pos)}${align[t.align] || 'l'}${leader[t.leader] || ''}`).join(' ');
}

// The tabs of the text (Word's tab stops; the web view only knows tabs of a fixed width). Each
// tab character gets <span class="ws-tab">, an ordinary editable text span (the caret and the
// arrow keys treat the tab as one character), whose CSS tab-size puts the next tab stop exactly at
// the position of Word's stop: tab stops repeat every tab-size from the content edge of the block,
// so a tab-size equal to the position of the stop ends the tab there. Only changed sizes are
// written, so typing does not make the line jump.
export function layoutTabs(root, only = null) {
  const blocks = new Set();
  const scope = only ? [...only] : [root];
  for (const container of scope) {
    normalizeTabs(container);
    for (const tab of container.querySelectorAll('span.ws-tab')) {
      const block = blockOf(tab);
      if (block) blocks.add(block);
    }
    if (only && container.matches?.(BLOCKS)) blocks.add(container);
  }
  for (const block of blocks) layoutBlock(block);
}

const BLOCKS = 'p, h1, h2, h3, h4, h5, h6, li, td, th, blockquote, div';

function blockOf(node) {
  return (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)?.closest(BLOCKS) || null;
}

// Every tab character in a span of its own, and every such span with nothing but the tab (text
// typed at the end of a tab span goes into the span; an emptied span goes away). The caret stays.
function normalizeTabs(container) {
  const sel = window.getSelection();
  let caret = sel.rangeCount && sel.isCollapsed ? { node: sel.anchorNode, offset: sel.anchorOffset } : null;
  let moved = false;
  // WebKit's own tab spans (execCommand insertText with a tab): their content in their place
  for (const apple of [...container.querySelectorAll('span.Apple-tab-span')]) {
    if (caret && caret.node === apple) {
      const kids = apple.childNodes;
      caret = caret.offset > 0 && kids[caret.offset - 1] ? { after: kids[caret.offset - 1] } : kids[0] ? { before: kids[0] } : null;
      moved = true;
    } else if (caret && apple.contains(caret.node)) {
      moved = true;
    }
    if (apple.childNodes.length) apple.replaceWith(...apple.childNodes);
    else apple.remove();
  }
  // spans that are no longer exactly one tab: their text back into the paragraph
  for (const tab of [...container.querySelectorAll('span.ws-tab')]) {
    if (tab.childNodes.length === 1 && tab.firstChild.nodeType === Node.TEXT_NODE && tab.firstChild.data === '\t') {
      if (tab.isContentEditable === false && tab.contentEditable === 'false') tab.removeAttribute('contenteditable');
      continue;
    }
    if (tab.hasAttribute('contenteditable')) tab.removeAttribute('contenteditable');
    const text = tab.textContent;
    const node = document.createTextNode(text);
    if (caret && tab.contains(caret.node)) {
      // the caret's offset in the span's text
      const r = document.createRange();
      r.setStart(tab, 0);
      r.setEnd(caret.node, caret.offset);
      caret = { node, offset: r.toString().length };
      moved = true;
    } else if (caret && caret.node === tab.parentNode) {
      const index = [...tab.parentNode.childNodes].indexOf(tab);
      if (caret.offset > index) caret = { node: tab.parentNode, offset: caret.offset };
    }
    tab.replaceWith(node);
  }
  // text with tabs: each tab in a span
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.data.includes('\t') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP),
  });
  const wrap = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.parentElement?.classList.contains('ws-tab')) continue;
    if (n.parentElement?.closest('pre, .ws-math, [contenteditable="false"]')) continue;
    wrap.push(n);
  }
  for (const n of wrap) {
    const parts = n.data.split(/(\t)/).filter(Boolean);
    const frag = document.createDocumentFragment();
    let offset = 0;
    let point = null;
    for (const part of parts) {
      let piece;
      if (part === '\t') {
        piece = document.createElement('span');
        piece.className = 'ws-tab';
        piece.textContent = '\t';
      } else {
        piece = document.createTextNode(part);
      }
      frag.append(piece);
      if (caret && caret.node === n && !point && caret.offset >= offset && caret.offset <= offset + part.length) {
        // after a tab: in the text after it (or after the span), never inside the span
        if (part !== '\t') point = { node: piece, offset: caret.offset - offset };
        else if (caret.offset === offset) point = { before: piece };
        else if (caret.offset === offset + 1 && parts.length > 1 && offset + 1 < n.data.length) point = null;
        else point = { after: piece };
      }
      offset += part.length;
    }
    const first = frag.firstChild;
    const last = frag.lastChild;
    n.replaceWith(frag);
    if (caret && caret.after === n) caret = { after: last };
    if (caret && caret.before === n) caret = { before: first };
    if (caret && caret.node === n) {
      moved = true;
      caret = point;
    }
  }
  // the caret never inside a tab span (typed text would go into it): before or after it
  if (!moved && caret?.node) {
    const inTab = (caret.node.nodeType === Node.TEXT_NODE ? caret.node.parentElement : caret.node)?.closest?.('span.ws-tab');
    if (inTab && container.contains(inTab)) {
      caret = caret.offset === 0 && caret.node !== inTab.parentNode ? { before: inTab } : { after: inTab };
      moved = true;
    }
  }
  if (moved && caret) {
    const r = document.createRange();
    if (caret.before) r.setStartBefore(caret.before);
    else if (caret.after) r.setStartAfter(caret.after);
    else r.setStart(caret.node, Math.min(caret.offset, caret.node.nodeType === Node.TEXT_NODE ? caret.node.data.length : caret.node.childNodes.length));
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
  }
}

// The left edge of the text column of a block (Word measures tab stops from the margin).
function columnLeft(block) {
  const cs = getComputedStyle(block);
  const r = block.getBoundingClientRect();
  return r.left - (parseFloat(cs.marginLeft) || 0);
}

function layoutBlock(block) {
  const tabs = [...block.querySelectorAll('span.ws-tab')].filter((t) => blockOf(t.parentNode) === block || t.parentElement.closest(BLOCKS) === block);
  if (!tabs.length) return;
  const cs = getComputedStyle(block);
  const stops = parseTabs(block.closest('[data-tabs]')?.dataset.tabs);
  const rtl = cs.direction === 'rtl';
  const rect = block.getBoundingClientRect();
  // the scale of the page view (transform) between client pixels and CSS pixels
  const zoom = rect.width / (block.offsetWidth || 1) || 1;
  const pt = 96 / 72;
  const defaultPx = DEFAULT_TAB * pt;
  // tab-size counts from the content edge of the block; the stops from the column
  const contentLeft = rect.left + ((parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.paddingLeft) || 0)) * zoom;
  const shift = (contentLeft - columnLeft(block)) / zoom;   // CSS pixels
  for (const tab of tabs) {
    let size = defaultPx;
    let leader = '';
    if (!rtl && stops.length) {
      // the start of the tab in CSS pixels from the content edge, and half a character (a tab
      // shorter than that would reach the next multiple of tab-size)
      const x = (tab.getClientRects()[0]?.left ?? tab.getBoundingClientRect().left) / zoom - contentLeft / zoom;
      const em = parseFloat(getComputedStyle(tab).fontSize) || 16;
      const min = x + em * 0.32 + 0.5;
      const stop = stops.find((s) => s.pos * pt - shift > x + 0.75);
      if (stop) {
        let target = stop.pos * pt - shift;
        if (stop.align !== 'left') {
          const follow = followingWidth(tab, stop.align === 'decimal') / zoom;
          target -= stop.align === 'center' ? follow / 2 : follow;
        }
        size = Math.max(target, min);
        leader = stop.leader || '';
      } else if (x < 0) {
        size = defaultPx;
      } else {
        // after the last stop: Word's default stops (every 1.25 cm from the margin)
        const next = (Math.floor((x + shift) / defaultPx) + 1) * defaultPx - shift;
        size = Math.max(next, min);
      }
    }
    const value = `${Math.round(size * 100) / 100}px`;
    if (tab.style.tabSize !== value) {
      tab.style.tabSize = value;
      tab.style.setProperty('-moz-tab-size', value);
    }
    if ((tab.dataset.leader || '') !== leader) {
      if (leader) tab.dataset.leader = leader;
      else tab.removeAttribute('data-leader');
    }
  }
}

// The width of the text after a tab up to the next tab or the end of the block (for decimal
// tabs up to the decimal separator).
function followingWidth(tab, decimal) {
  const block = tab.parentElement.closest('p, h1, h2, h3, h4, h5, h6, li, td, th, blockquote, div');
  const range = document.createRange();
  range.setStartAfter(tab);
  range.setEnd(block, block.childNodes.length);
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  walker.currentNode = tab;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === Node.ELEMENT_NODE) {
      if (n.classList.contains('ws-tab') || n.nodeName === 'BR') {
        range.setEndBefore(n);
        break;
      }
      continue;
    }
    if (n.parentElement.classList.contains('ws-tab')) continue;
    if (decimal) {
      const i = n.data.search(/[.,]/);
      if (i >= 0) {
        range.setEnd(n, i);
        break;
      }
    }
  }
  const rects = [...range.getClientRects()];
  if (!rects.length) return 0;
  const top = rects[0].top;
  let min = Infinity;
  let max = -Infinity;
  for (const r of rects) {
    if (Math.abs(r.top - top) > 2) continue;  // only the line of the tab
    min = Math.min(min, r.left);
    max = Math.max(max, r.right);
  }
  return max > min ? max - min : 0;
}

// ---------------------------------------------------------------------------
// Drop caps
// ---------------------------------------------------------------------------

export function dropCapOf(block) {
  const mode = block.dataset?.dropcap;
  if (mode !== 'drop' && mode !== 'margin') return null;
  return {
    mode,
    lines: Math.max(1, Math.min(10, Number(block.dataset.dropLines) || 3)),
    gap: Math.max(0, Math.min(30, Number(block.dataset.dropGap) || 0)),
  };
}

export function setDropCap(block, d) {
  if (!d || (d.mode !== 'drop' && d.mode !== 'margin')) {
    delete block.dataset.dropcap;
    delete block.dataset.dropLines;
    delete block.dataset.dropGap;
    return;
  }
  block.dataset.dropcap = d.mode;
  block.dataset.dropLines = String(Math.max(1, Math.min(10, Math.round(d.lines || 3))));
  const gap = Math.max(0, Math.min(30, Math.round(d.gap || 0)));
  if (gap) block.dataset.dropGap = String(gap);
  else delete block.dataset.dropGap;
}

// A paragraph with a drop cap split for Word and RTF, which keep the letter in a paragraph of
// its own: {letter, rest} as copies of the block (letter: only the first letter, with its
// formatting; rest: the text without it), or null when the block has no letter.
export function splitFirstLetter(block) {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let node = null;
  let index = -1;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const i = n.data.search(/\S/);
    if (i >= 0) {
      node = n;
      index = i;
      break;
    }
  }
  if (!node) return null;
  const end = index + ([...node.data.slice(index)][0]?.length || 1);
  const path = [];
  for (let n = node; n !== block; n = n.parentNode) path.unshift([...n.parentNode.childNodes].indexOf(n));
  const find = (root) => path.reduce((n, i) => n.childNodes[i], root);
  const letter = block.cloneNode(true);
  const rest = block.cloneNode(true);
  const r1 = document.createRange();
  const target1 = find(letter);
  r1.setStart(target1, end);
  r1.setEnd(letter, letter.childNodes.length);
  r1.deleteContents();
  const r0 = document.createRange();
  r0.setStart(letter, 0);
  r0.setEnd(find(letter) || letter, index);
  if (index > 0 && find(letter)) r0.deleteContents();
  const r2 = document.createRange();
  r2.setStart(rest, 0);
  r2.setEnd(find(rest), end);
  r2.deleteContents();
  for (const b of [letter, rest]) setDropCap(b, null);
  return { letter, rest };
}

// ---------------------------------------------------------------------------
// Style sheet
// ---------------------------------------------------------------------------

const lineRules = Array.from({ length: 10 }, (_, i) => i + 1)
  .map((n) => `.ws-doc [data-drop-lines="${n}"]::first-letter { -webkit-initial-letter: ${n}; initial-letter: ${n}; }`).join('\n');
const gapRules = Array.from({ length: 30 }, (_, i) => i + 1)
  .map((n) => `.ws-doc [data-drop-gap="${n}"]::first-letter { margin-right: ${n}pt; }`).join('\n');

// The outline: white letters with shadows on all sides (WebKitGTK paints -webkit-text-stroke into
// the shadowed text after it and ignores -webkit-text-fill-color with shadows or filters).
export const FORMATTING_CSS = `
.ws-doc [data-fx] { text-shadow: none; -webkit-text-emphasis-style: none; text-emphasis-style: none; }
.ws-doc [data-fx~="shadow"] { text-shadow: 0.07em 0.07em 0.08em rgba(0, 0, 0, 0.45); }
.ws-doc [data-fx~="outline"] { color: #ffffff; text-shadow: -0.035em 0 0 #000, 0.035em 0 0 #000, 0 -0.035em 0 #000, 0 0.035em 0 #000, -0.025em -0.025em 0 #000, 0.025em -0.025em 0 #000, -0.025em 0.025em 0 #000, 0.025em 0.025em 0 #000; }
.ws-doc [data-fx~="outline"][data-fx~="shadow"] { text-shadow: -0.035em 0 0 #000, 0.035em 0 0 #000, 0 -0.035em 0 #000, 0 0.035em 0 #000, -0.025em -0.025em 0 #000, 0.025em -0.025em 0 #000, -0.025em 0.025em 0 #000, 0.025em 0.025em 0 #000, 0.09em 0.09em 0.08em rgba(0, 0, 0, 0.45); }
.ws-doc [data-fx~="emboss"] { text-shadow: -0.03em -0.03em 0 rgba(255, 255, 255, 0.9), 0.045em 0.045em 0.02em rgba(0, 0, 0, 0.5); }
.ws-doc [data-fx~="engrave"] { text-shadow: 0.03em 0.03em 0 rgba(255, 255, 255, 0.9), -0.045em -0.045em 0.02em rgba(0, 0, 0, 0.5); }
.ws-doc [data-fx~="border"] { border: 0.75pt solid currentcolor; padding: 0 0.08em; }
.ws-doc [data-fx~="hidden"] { display: none; }
.ws-doc [data-fx~="emph-dot"] { -webkit-text-emphasis-style: dot; text-emphasis-style: dot; }
.ws-doc [data-fx~="emph-circle"] { -webkit-text-emphasis-style: open circle; text-emphasis-style: open circle; }
.ws-doc [data-fx~="emph-disc"] { -webkit-text-emphasis-style: filled circle; text-emphasis-style: filled circle; }
.ws-doc [data-fx~="emph-accent"] { -webkit-text-emphasis-style: filled sesame; text-emphasis-style: filled sesame; }
.ws-doc span.ws-tab { white-space: pre; position: relative; tab-size: ${DEFAULT_TAB}pt; }
.ws-doc span.ws-tab[data-leader="dot"] { background: radial-gradient(circle, currentcolor 0.06em, transparent 0.075em) 0 100% / 0.33em 0.4em repeat-x; }
.ws-doc span.ws-tab[data-leader="hyphen"] { background: linear-gradient(90deg, currentcolor 55%, transparent 55%) 0 70% / 0.5em 0.06em repeat-x; }
.ws-doc span.ws-tab[data-leader="underscore"] { border-bottom: 0.06em solid currentcolor; }
.ws-doc.ws-hyphenate :is(p, li, h1, h2, h3, h4, h5, h6, td, th, blockquote) { -webkit-hyphens: auto; hyphens: auto; }
.ws-doc [data-dropcap]::first-letter { margin-right: 0.08em; }
.ws-doc [data-dropcap="margin"]::first-letter { margin-left: -0.85em; }
${lineRules}
${gapRules}
.ws-show-marks [data-fx~="hidden"] { display: inline; border-bottom: 1px dotted currentcolor; opacity: 0.75; }
.ws-show-marks :is(p, h1, h2, h3, h4, h5, h6, li)::after { content: "\\00b6"; color: #3a7bd5; font-weight: normal; font-style: normal; text-decoration: none; }
.ws-show-marks span.ws-tab::before { content: "\\2192"; color: #3a7bd5; position: absolute; }
`;
