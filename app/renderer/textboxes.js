// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Text boxes (Insert > Text box): a frame with paragraphs of its own, between the paragraphs of the
// text: <div class="ws-textbox" data-wrap="left|right|block|front|behind" style="width; height;
// border; background-color; margin-left/margin-top (position of a free box)">.
// "left"/"right" float with the text around them, "block" stands between paragraphs, "front" and
// "behind" are free (moved with the mouse, offsets as margins from their place in the text).
// Read from and written to DOCX (wps:txbx), ODT (draw:text-box), RTF (\shp with \shptxt) and .wsd.

export const TEXTBOX_WRAPS = ['left', 'right', 'block', 'front', 'behind'];
export const DEFAULT_WIDTH = 240;  // px

export function isTextBox(node) {
  return node?.nodeType === 1 && node.nodeName === 'DIV' && node.classList.contains('ws-textbox');
}

export function textBoxOf(node) {
  const el = node?.nodeType === 1 ? node : node?.parentElement;
  return el?.closest?.('div.ws-textbox') || null;
}

export function createTextBox({ wrap = 'right', width = DEFAULT_WIDTH, height = 0, html = '' } = {}) {
  const box = document.createElement('div');
  box.className = 'ws-textbox';
  box.dataset.wrap = TEXTBOX_WRAPS.includes(wrap) ? wrap : 'right';
  if (width) box.style.width = `${Math.round(width)}px`;
  if (height) box.style.height = `${Math.round(height)}px`;
  if (html) box.innerHTML = html;
  if (!box.firstElementChild) {
    const p = document.createElement('p');
    p.append(document.createElement('br'));
    box.append(p);
  }
  return box;
}

// The settings of a box for the formats: {wrap, width, height (px, 0 = automatic), x, y (px),
// border ('#rrggbb' or '' for none), fill ('#rrggbb' or '')}.
export function textBoxProps(box) {
  const s = box.style;
  const px = (v) => (v && v.endsWith('px') ? parseFloat(v) : 0);
  const border = s.borderStyle === 'none' || s.borderTopStyle === 'none' ? '' : toHex(s.borderColor || s.borderTopColor) || '#000000';
  return {
    wrap: TEXTBOX_WRAPS.includes(box.dataset.wrap) ? box.dataset.wrap : 'right',
    width: px(s.width) || DEFAULT_WIDTH, height: px(s.height),
    x: px(s.marginLeft), y: px(s.marginTop),
    border, fill: toHex(s.backgroundColor) || '',
  };
}

export function applyTextBoxProps(box, p) {
  box.dataset.wrap = TEXTBOX_WRAPS.includes(p.wrap) ? p.wrap : 'right';
  box.style.width = `${Math.round(p.width || DEFAULT_WIDTH)}px`;
  if (p.height) box.style.height = `${Math.round(p.height)}px`;
  else box.style.removeProperty('height');
  const free = p.wrap === 'front' || p.wrap === 'behind';
  if (free && (p.x || p.y)) {
    box.style.marginLeft = `${Math.round(p.x || 0)}px`;
    box.style.marginTop = `${Math.round(p.y || 0)}px`;
  } else {
    box.style.removeProperty('margin-left');
    box.style.removeProperty('margin-top');
  }
  if (p.border === '' || p.border === null) box.style.border = 'none';
  else if (p.border) box.style.border = `1px solid ${p.border}`;
  else box.style.removeProperty('border');
  if (p.fill) box.style.backgroundColor = p.fill;
  else box.style.removeProperty('background-color');
}

function toHex(value) {
  const m = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?/.exec(value || '');
  if (m) {
    if (m[4] !== undefined && Number(m[4]) === 0) return '';
    return `#${[m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`;
  }
  return /^#[0-9a-f]{6}$/i.test(value || '') ? value.toLowerCase() : '';
}

// Moving a box with the mouse (on its frame, not on its text). A free box (front/behind) keeps
// its place in the text and changes its offsets; another box moves to the paragraph under the
// mouse, on the side where it is dropped. Returns true if the drag started.
export function dragTextBox(event, { zoom = 1, root, done }) {
  const box = event.target;
  if (event.button !== 0 || !isTextBox(box)) return false;
  // only the frame (the padding around the text) starts a drag
  const r = box.getBoundingClientRect();
  const edge = 6 * zoom;
  const onFrame = event.clientX - r.left < edge || r.right - event.clientX < edge || event.clientY - r.top < edge || r.bottom - event.clientY < edge;
  const resizeCorner = r.right - event.clientX < 16 * zoom && r.bottom - event.clientY < 16 * zoom;
  if (!onFrame || resizeCorner) return false;
  event.preventDefault();
  const x0 = event.clientX;
  const y0 = event.clientY;
  let dx = 0;
  let dy = 0;
  const move = (e) => {
    dx = (e.clientX - x0) / zoom;
    dy = (e.clientY - y0) / zoom;
    box.style.translate = `${dx}px ${dy}px`;
  };
  const up = (e) => {
    document.removeEventListener('mousemove', move, true);
    document.removeEventListener('mouseup', up, true);
    box.style.removeProperty('translate');
    if (Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
    done(() => {
      const p = textBoxProps(box);
      if (p.wrap === 'front' || p.wrap === 'behind') {
        applyTextBoxProps(box, { ...p, x: p.x + dx, y: p.y + dy });
        return;
      }
      // the block under the mouse: the box goes before it
      box.style.visibility = 'hidden';
      const hit = document.elementFromPoint(e.clientX, e.clientY);
      box.style.removeProperty('visibility');
      let block = hit?.closest?.('p, h1, h2, h3, h4, h5, h6, ul, ol, table, div.ws-textbox');
      while (block && block.parentElement && block.parentElement !== root && !block.parentElement.classList.contains('ws-columns')) block = block.parentElement;
      if (block && block !== box && root.contains(block) && !box.contains(block)) block.before(box);
      if (p.wrap !== 'block') {
        const page = root.getBoundingClientRect();
        box.dataset.wrap = e.clientX < page.left + page.width / 2 ? 'left' : 'right';
      }
    });
  };
  document.addEventListener('mousemove', move, true);
  document.addEventListener('mouseup', up, true);
  return true;
}
