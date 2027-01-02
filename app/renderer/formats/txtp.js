// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Words' own file format (.wsd) and the format of TextPAD (.txtp). Both are the same XML
// format; the root element is <wordspace> or <textpad>:
//
//   <wordspace formatVersion="1" appVersion="...">
//     <page size="A4" width height orientation marginLeft marginTop marginRight marginBottom/>
//     <styles><style id name heading next font size bold italic underline color align before
//             after lineHeight indent firstLine/></styles>
//     <body> <p ...><r ...>text</r><img>base64 PNG</img><note kind id/></p> <table>...</table> </body>
//     <headerfooter differentFirstPage differentOddEven numberFormat firstNumber>
//       <header kind="primary|first|even"><p>...</p></header> <footer kind>...</footer>
//     </headerfooter>
//     <notes footnoteFormat endnoteFormat><footnote id><p>...</p></footnote><endnote id>...</endnote></notes>
//     <comments>, <library>, <media>
//   </wordspace>
//
// Lengths of paragraphs are CSS pixels (96 per inch), font sizes points, page sizes millimetres.

import { libraryFromElement, libraryToXml } from '../bibliography.js';
import { MediaStore } from '../media.js';
import { flattenSections, groupSections } from '../columns.js';
import { applyTextBoxProps, createTextBox, isTextBox, textBoxProps } from '../textboxes.js';
import { createMath, isMath } from '../math.js';
import { definitionOf, definitionToString, parseDefinition } from '../lists.js';
import { cleanHeadingNumbering } from '../headings.js';
import { defaultHeaderFooter, defaultPage } from '../pages.js';
import { SINGLE_LINE, StyleSet, atLeastCss, atLeastPoints, blankStyle, builtInStyles, isBuiltIn, isElementStyle } from '../styles.js';
import { sanitizeFragment, sanitizeNoteHtml } from '../sanitize.js';
import { NOTE_FORMATS, changedNoteOptions, cleanNoteFormats, defaultNoteFormats, kindOf } from '../notes.js';
import { dropCapOf, fxTokens, paragraphOptions, parseTabs, setParagraphOptions } from '../formatting.js';
import { t } from '../i18n.js';
import { cssToFeatures, featuresToCss, joinFeatures, parseFeatures } from '../typography.js';

export const FORMAT_VERSION = 1;
const MAX_DEPTH = 20;

// Qt's list styles (QTextListFormat::Style) and their CSS names.
const LIST_STYLES = {
  '-1': 'disc', '-2': 'circle', '-3': 'square', '-4': 'decimal', '-5': 'lower-alpha', '-6': 'upper-alpha',
  '-7': 'lower-roman', '-8': 'upper-roman',
};
const LIST_STYLE_IDS = Object.fromEntries(Object.entries(LIST_STYLES).map(([k, v]) => [v, k]));
const ML_SCHEMES = { 1: 'ml-legal', 2: 'ml-outline', 3: 'ml-classic', 4: 'ml-bullets', 5: 'ml-legal', 6: 'ml-legal' };
const ML_SCHEME_IDS = { 'ml-legal': 1, 'ml-outline': 2, 'ml-classic': 3, 'ml-bullets': 4 };
const UNDERLINE_STYLES = { 2: 'dashed', 3: 'dotted', 4: 'dashed', 5: 'dotted', 6: 'wavy', 7: 'wavy' };
const UNDERLINE_IDS = { dashed: 2, dotted: 3, wavy: 6, double: 1 };

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

function num(el, name, fallback, min, max) {
  const value = parseFloat(el.getAttribute(name));
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function flag(el, name) {
  return el.getAttribute(name) === '1';
}

function color(value) {
  return /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(value || '') ? value : null;
}

export class FormatError extends Error {}

// Document properties (File > Properties): title, author, subject, keywords. They are read from and
// written to DOCX (docProps/core.xml), ODT (meta.xml), RTF (\\info) and PDF.
export const PROPERTY_KEYS = ['title', 'author', 'subject', 'keywords'];

export function cleanProperties(p) {
  const out = {};
  for (const k of PROPERTY_KEYS) out[k] = String(p?.[k] ?? '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, 1000);
  return out;
}

// Parses the text of a file. Returns {html, page, hf, styles, extras}.
export function parseTxtp(text) {
  const xml = new DOMParser().parseFromString(text, 'application/xml');
  const root = xml.documentElement;
  if (!root || xml.querySelector('parsererror') || !['textpad', 'wordspace'].includes(root.nodeName)) {
    throw new FormatError(t('The file is not a valid Words document.'));
  }
  const version = num(root, 'formatVersion', 0, 0, 1000);
  if (version < 1 || version > FORMAT_VERSION) {
    throw new FormatError(t('This document uses a format version that this program does not understand.'));
  }
  const result = {
    html: '', page: defaultPage(), hf: defaultHeaderFooter(), styles: new StyleSet(), extras: [],
    noteFormats: defaultNoteFormats(), trackChanges: root.getAttribute('trackChanges') === '1',
    lang: /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(root.getAttribute('lang') || '') ? root.getAttribute('lang') : '',
  };
  let notes = null;
  for (const child of root.children) {
    switch (child.nodeName) {
      case 'page': result.page = parsePage(child); break;
      case 'styles': parseStyles(child, result.styles); break;
      case 'body': {
        // TextPAD marks the first paragraph of a section with columns; Words wraps the section.
        const body = document.createElement('div');
        body.innerHTML = containerHtml(child, 0);
        groupSections(body);
        result.html = body.innerHTML;
        break;
      }
      case 'headerfooter': result.hf = parseHeaderFooter(child); break;
      case 'notes': notes = parseNotes(child, result.noteFormats); break;
      case 'comments':
        result.comments = [...child.children].filter((c) => c.nodeName === 'comment').map((c) => ({
          id: c.getAttribute('id'), author: c.getAttribute('author') || '', date: c.getAttribute('date') || '',
          done: c.getAttribute('done') === '1', parent: c.getAttribute('parent') || 0, text: c.textContent,
        }));
        break;
      case 'library': result.library = libraryFromElement(child); break;
      case 'media': result.media = MediaStore.fromElement(child); break;
      case 'properties':
        result.properties = cleanProperties(Object.fromEntries(PROPERTY_KEYS.map((k) => [k, child.getAttribute(k) || ''])));
        break;
      default: break;
    }
  }
  // The text of every note goes into its mark.
  if (notes && result.html.includes('ws-note')) {
    const holder = document.createElement('div');
    holder.innerHTML = result.html;
    for (const mark of holder.querySelectorAll('sup.ws-note')) {
      const html = notes[kindOf(mark)].get(mark.dataset.id);
      if (html) mark.dataset.note = html;
      delete mark.dataset.id;
    }
    result.html = holder.innerHTML;
  }
  return result;
}

function parseNotes(el, formats) {
  const foot = el.getAttribute('footnoteFormat');
  const end = el.getAttribute('endnoteFormat');
  if (NOTE_FORMATS.includes(foot)) formats.foot = foot;
  if (NOTE_FORMATS.includes(end)) formats.end = end;
  // the other options (Word's "Footnote and Endnote" dialog, the separator line)
  for (const key of ['footStart', 'endStart', 'footRestart', 'footPos', 'endPos', 'ruleLength', 'ruleWidth', 'ruleColor']) {
    if (el.hasAttribute(key)) formats[key] = el.getAttribute(key);
  }
  Object.assign(formats, cleanNoteFormats(formats));
  const notes = { foot: new Map(), end: new Map() };
  for (const n of el.children) {
    if (n.nodeName !== 'footnote' && n.nodeName !== 'endnote') continue;
    const id = String(Math.round(num(n, 'id', 0, 0, 1e6)));
    notes[n.nodeName === 'endnote' ? 'end' : 'foot'].set(id, sanitizeNoteHtml(containerHtml(n, 1)));
  }
  return notes;
}

function parsePage(el) {
  const page = defaultPage();
  const size = el.getAttribute('size');
  page.size = ['A4', 'A3', 'A5', 'Letter', 'Legal'].includes(size) ? size : 'Custom';
  page.width = num(el, 'width', 210, 20, 2000);
  page.height = num(el, 'height', 297, 20, 2000);
  page.orientation = el.getAttribute('orientation') === 'landscape' ? 'landscape' : 'portrait';
  page.margins = {
    left: num(el, 'marginLeft', 25, 0, 200), top: num(el, 'marginTop', 25, 0, 200),
    right: num(el, 'marginRight', 25, 0, 200), bottom: num(el, 'marginBottom', 20, 0, 200),
  };
  const gutter = num(el, 'gutter', 0, 0, 100);
  if (gutter) {
    page.gutter = gutter;
    if (el.getAttribute('gutterPos') === 'top') page.gutterPos = 'top';
  }
  // Design: page colour, page border, watermark; automatic hyphenation
  const hex = (name) => (/^#[0-9a-f]{6}$/i.test(el.getAttribute(name) || '') ? el.getAttribute(name).toLowerCase() : '');
  if (hex('color')) page.color = hex('color');
  if (['solid', 'double', 'dotted', 'dashed'].includes(el.getAttribute('borderStyle'))) {
    page.border = {
      style: el.getAttribute('borderStyle'), width: num(el, 'borderWidth', 1, 0.25, 12),
      color: hex('borderColor') || '#000000', offset: num(el, 'borderOffset', 24, 0, 144),
    };
  }
  const mark = (el.getAttribute('watermark') || '').slice(0, 200);
  if (mark.trim()) {
    page.watermark = {
      text: mark, font: (el.getAttribute('watermarkFont') || '').replace(/["\\<>;{}]/g, '').slice(0, 100),
      color: hex('watermarkColor') || '#c0c0c0', layout: el.getAttribute('watermarkLayout') === 'horizontal' ? 'horizontal' : 'diagonal',
      semitransparent: el.getAttribute('watermarkSolid') !== '1',
    };
  }
  if (el.getAttribute('hyphenate') === '1') page.hyphenate = true;
  // numbered headings: a list definition (JSON, as the lists)
  const hn = cleanHeadingNumbering(parseDefinition(el.getAttribute('headingNumbering') || ''));
  if (hn) page.headingNumbering = hn;
  return page;
}

function parseStyles(el, set) {
  let count = 0;
  for (const s of el.children) {
    if (s.nodeName !== 'style' || ++count > 500) continue;
    const id = (s.getAttribute('id') || '').slice(0, 64);
    if (!id) continue;
    const base = builtInStyles().find((b) => b.id === id) || blankStyle();
    const has = (name) => s.hasAttribute(name);
    const type = isBuiltIn(id) ? base.type : s.getAttribute('type') === 'character' ? 'character' : 'paragraph';
    const style = {
      ...base,
      id,
      type,
      name: isBuiltIn(id) ? '' : (s.getAttribute('name') || id).slice(0, 64),
      headingLevel: isBuiltIn(id) ? base.headingLevel : num(s, 'heading', 0, 0, 6),
      next: (s.getAttribute('next') || 'normal').slice(0, 64),
      family: (s.getAttribute('font') || '').slice(0, 128),
      size: num(s, 'size', type === 'character' ? 0 : 11, type === 'character' ? 0 : 1, 400),
      bold: flag(s, 'bold'), italic: flag(s, 'italic'), underline: flag(s, 'underline'),
      color: color(s.getAttribute('color')) || '',
      align: ['left', 'center', 'right', 'justify'].includes(s.getAttribute('align')) ? s.getAttribute('align') : 'left',
      before: num(s, 'before', 0, 0, 500), after: num(s, 'after', 0, 0, 500),
      lineHeight: num(s, 'lineHeight', 100, 50, 500), indent: num(s, 'indent', 0, 0, 500),
      firstLine: num(s, 'firstLine', 0, -500, 500),
      quick: has('quick') ? flag(s, 'quick') : base.quick,
      right: num(s, 'rightIndent', base.right, 0, 500),
      spacing: num(s, 'spacing', base.spacing, -50, 200),
      smallCaps: has('smallCaps') ? flag(s, 'smallCaps') : base.smallCaps,
      allCaps: has('allCaps') ? flag(s, 'allCaps') : base.allCaps,
      border: has('border') ? (['bottom', 'top-bottom', 'box'].includes(s.getAttribute('border')) ? s.getAttribute('border') : '') : base.border,
      borderColor: has('borderColor') ? color(s.getAttribute('borderColor')) || '' : base.borderColor,
      shading: has('shading') ? color(s.getAttribute('shading')) || '' : base.shading,
      contextual: has('contextual') ? flag(s, 'contextual') : base.contextual,
      vertAlign: has('vertAlign') ? (['super', 'sub'].includes(s.getAttribute('vertAlign')) ? s.getAttribute('vertAlign') : '') : base.vertAlign,
    };
    set.set(style);
  }
}

function parseHeaderFooter(el) {
  const hf = defaultHeaderFooter();
  hf.differentFirstPage = flag(el, 'differentFirstPage');
  hf.differentOddEven = flag(el, 'differentOddEven');
  const format = el.getAttribute('numberFormat');
  hf.numberFormat = ['arabic', 'roman', 'lower', 'upper', 'lowerRoman'].includes(format) ? format : 'arabic';
  hf.firstNumber = Math.round(num(el, 'firstNumber', 1, -1000000, 1000000));
  for (const part of el.children) {
    if (part.nodeName !== 'header' && part.nodeName !== 'footer') continue;
    const kind = part.getAttribute('kind');
    if (!['primary', 'first', 'even'].includes(kind)) continue;
    hf[part.nodeName][kind] = containerHtml(part, 0);
  }
  return hf;
}

// The paragraphs and tables of a container (body, cell, header) as HTML.
function containerHtml(container, depth) {
  const out = document.createElement('div');
  const lists = [];  // open lists: [{indent, element}]
  const closeLists = () => {
    lists.length = 0;
  };
  for (const node of container.children) {
    if (node.nodeName === 'p') {
      const block = paragraph(node, depth);
      const listStyle = node.getAttribute('listStyle');
      if (listStyle && LIST_STYLES[listStyle]) {
        const indent = Math.round(num(node, 'listIndent', 1, 1, 9));
        while (lists.length && lists[lists.length - 1].indent > indent) lists.pop();
        // a list definition (Words) starts a new list
        const listDef = node.getAttribute('listDef');
        if (listDef && indent === 1) lists.length = 0;
        let top = lists[lists.length - 1];
        const cssStyle = LIST_STYLES[listStyle];
        const ordered = !['disc', 'circle', 'square'].includes(cssStyle);
        if (!top || top.indent < indent || top.style !== cssStyle) {
          if (top && top.indent === indent) lists.pop();
          const list = document.createElement(ordered ? 'ol' : 'ul');
          list.style.listStyleType = cssStyle;
          const start = node.getAttribute('listStart');
          if (ordered && start && Number.isFinite(Number(start)) && Number(start) !== 1) list.start = Number(start);
          const scheme = ML_SCHEMES[node.getAttribute('mlScheme')];
          if (scheme && !lists.length) list.classList.add(scheme);
          const bullet = node.getAttribute('listBullet');
          if (bullet) list.dataset.bullet = bullet.slice(0, 8);
          if (node.getAttribute('listPrefix') || node.getAttribute('listSuffix')) {
            list.dataset.marker = `${node.getAttribute('listPrefix') || ''}|${node.getAttribute('listSuffix') ?? '.'}`;
          }
          if (listDef && !lists.length) {
            list.dataset.list = listDef.slice(0, 2000000);
            if (node.getAttribute('listContinue') === '1') list.setAttribute('data-continue', '');
          }
          const parentLi = lists.length ? lists[lists.length - 1].element.lastElementChild : null;
          if (parentLi && lists[lists.length - 1].indent < indent) parentLi.append(list);
          else out.append(list);
          lists.push({ indent, element: list, style: cssStyle });
          top = lists[lists.length - 1];
        }
        const li = document.createElement('li');
        for (const attr of block.attributes) li.setAttribute(attr.name, attr.value);
        const value = node.getAttribute('listValue');
        if (value && /^\d{1,5}$/.test(value)) li.setAttribute('value', value);
        while (block.firstChild) li.append(block.firstChild);
        top.element.append(li);
      } else {
        closeLists();
        out.append(block);
      }
    } else if (node.nodeName === 'table') {
      closeLists();
      const table = parseTable(node, depth);
      if (table) out.append(table);
    } else if (node.nodeName === 'textbox' && depth === 0) {
      closeLists();
      const box = createTextBox();
      box.innerHTML = containerHtml(node, depth + 1);
      if (!box.firstChild) box.append(document.createElement('p'));
      const color = (name) => (/^#[0-9a-f]{6}$/i.test(node.getAttribute(name) || '') ? node.getAttribute(name).toLowerCase() : '');
      applyTextBoxProps(box, {
        wrap: node.getAttribute('wrap'), width: num(node, 'width', 0, 0, 5000), height: num(node, 'height', 0, 0, 5000),
        x: num(node, 'x', 0, -5000, 5000), y: num(node, 'y', 0, -5000, 5000),
        border: node.getAttribute('border') === 'none' ? '' : color('border') || '#000000', fill: color('fill'),
      });
      out.append(box);
    }
  }
  return out.innerHTML;
}

function paragraph(node, depth) {
  const level = Math.round(num(node, 'heading', 0, 0, 6));
  const block = document.createElement(level ? `h${level}` : 'p');
  if (level && node.getAttribute('unnumbered') === '1') block.setAttribute('data-nonum', '');
  const align = node.getAttribute('align');
  if (['center', 'right', 'justify'].includes(align)) block.style.textAlign = align;
  const type = Math.round(num(node, 'lineHeightType', 0, 0, 4));
  const lh = num(node, 'lineHeight', 0, 0, 10000);
  if (type === 1 && lh > 0 && lh !== 100) block.style.lineHeight = String(Math.round(lh * SINGLE_LINE) / 100);
  else if (type === 2 && lh > 0) block.style.lineHeight = `${lh}px`;
  else if (type === 3 && lh > 0) block.style.lineHeight = atLeastCss(Math.round(lh * 0.75 * 100) / 100);
  for (const [attr, css] of [['leftMargin', 'margin-left'], ['rightMargin', 'margin-right'],
    ['topMargin', 'margin-top'], ['bottomMargin', 'margin-bottom'], ['textIndent', 'text-indent']]) {
    const value = num(node, attr, 0, -5000, 5000);
    if (value) block.style.setProperty(css, `${value}px`);
  }
  const style = node.getAttribute('style');
  if (style && !isElementStyle(style)) block.dataset.style = style.slice(0, 64);
  if (flag(node, 'pageBreakBefore')) block.style.breakBefore = 'page';
  if (flag(node, 'pageBreakAfter')) block.style.breakAfter = 'page';
  readParagraphOptions(node, block);
  if (flag(node, 'bibliography')) block.dataset.bibliography = '1';
  if (flag(node, 'toc')) block.dataset.toc = '1';
  else if (/^(table|figure|equation)$/.test(node.getAttribute('toc') || '')) block.dataset.toc = node.getAttribute('toc');
  if (node.getAttribute('columns')) block.dataset.columns = node.getAttribute('columns').slice(0, 200);
  if (node.getAttribute('bookmark')) block.dataset.bookmark = node.getAttribute('bookmark').slice(0, 2000);
  const lang = node.getAttribute('lang');
  if (lang && /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(lang)) block.setAttribute('lang', lang);
  for (const child of node.children) {
    if (child.nodeName === 'r') block.append(run(child));
    else if (child.nodeName === 'img') {
      const img = image(child);
      if (img) block.append(img);
    } else if (child.nodeName === 'note') {
      const note = document.createElement('sup');
      note.className = 'ws-note';
      note.contentEditable = 'false';
      note.dataset.kind = child.getAttribute('kind') === 'end' ? 'end' : 'foot';
      note.dataset.id = String(Math.round(num(child, 'id', 0, 0, 1e9)));
      const custom = child.getAttribute('mark');
      if (custom) note.dataset.custom = custom.slice(0, 10);
      block.append(note);
    } else if (child.nodeName === 'math') {
      block.append(createMath(child.getAttribute('source') || '', child.getAttribute('display') === '1'));
    }
  }
  if (!block.firstChild) block.append(document.createElement('br'));
  return block;
}

// Words' paragraph options: keep with next, keep together, widow control, hyphenation, direction,
// borders ("top:solid,0.75,#000000,1;bottom:..."), shading, tab stops and drop caps.
function readParagraphOptions(node, block) {
  const o = {};
  if (flag(node, 'keepNext')) o.keepNext = true;
  if (flag(node, 'keepLines')) o.keepLines = true;
  if (node.getAttribute('widowControl') === '0') o.widowControl = false;
  if (flag(node, 'noHyphen')) o.noHyphen = true;
  if (flag(node, 'rtl')) o.rtl = true;
  const borders = node.getAttribute('borders');
  if (borders) {
    o.borders = {};
    for (const part of borders.split(';').slice(0, 4)) {
      const [side, rest] = part.split(':');
      const [style, width, c, space] = (rest || '').split(',');
      if (!['top', 'right', 'bottom', 'left'].includes(side) || !['solid', 'double', 'dotted', 'dashed'].includes(style)) continue;
      o.borders[side] = {
        style, width: Math.max(0.25, Math.min(12, Number(width) || 0.75)), color: /^#[0-9a-f]{6}$/i.test(c || '') ? c.toLowerCase() : '#000000',
        space: Math.max(0, Math.min(31, Number(space) || 0)),
      };
    }
  }
  const shading = color(node.getAttribute('shading'));
  if (shading) o.shading = shading;
  const tabs = parseTabs(node.getAttribute('tabs'));
  if (tabs.length) o.tabs = tabs;
  const drop = /^(drop|margin) (\d+) ([\d.]+)$/.exec(node.getAttribute('dropCap') || '');
  if (drop) o.dropCap = { mode: drop[1], lines: Math.max(1, Math.min(10, Number(drop[2]))), gap: Math.max(0, Math.min(30, Number(drop[3]))) };
  if (Object.keys(o).length) setParagraphOptions(block, o);
}

function paragraphOptionAttributes(block, attrs) {
  const o = paragraphOptions(block);
  if (o.keepNext) attrs.keepNext = 1;
  if (o.keepLines) attrs.keepLines = 1;
  if (!o.widowControl) attrs.widowControl = 0;
  if (o.noHyphen) attrs.noHyphen = 1;
  if (o.rtl) attrs.rtl = 1;
  const sides = Object.entries(o.borders);
  if (sides.length) attrs.borders = sides.map(([side, b]) => `${side}:${b.style},${b.width},${b.color},${b.space}`).join(';');
  if (o.shading) attrs.shading = o.shading;
  if (o.tabs.length) attrs.tabs = block.dataset.tabs;
  const drop = dropCapOf(block);
  if (drop) attrs.dropCap = `${drop.mode} ${drop.lines} ${drop.gap}`;
}

function run(node) {
  const span = document.createElement('span');
  const s = span.style;
  const family = node.getAttribute('font');
  if (family) s.fontFamily = `"${family.replace(/["\\<>;{}]/g, '')}"`;
  const size = num(node, 'size', 0, 0, 2000);
  if (size > 0) s.fontSize = `${size}pt`;
  if (flag(node, 'bold')) s.fontWeight = 'bold';
  if (flag(node, 'italic')) s.fontStyle = 'italic';
  const decorations = [];
  if (flag(node, 'underline')) decorations.push('underline');
  if (flag(node, 'strike')) decorations.push('line-through');
  if (flag(node, 'overline')) decorations.push('overline');
  if (decorations.length) s.textDecorationLine = decorations.join(' ');
  const ul = UNDERLINE_STYLES[node.getAttribute('ulStyle')];
  if (ul) s.textDecorationStyle = ul;
  const ulColor = color(node.getAttribute('ulColor'));
  if (ulColor) s.textDecorationColor = ulColor;
  const fg = color(node.getAttribute('color'));
  if (fg) s.color = fg;
  const bg = color(node.getAttribute('background'));
  if (bg) s.backgroundColor = bg;
  if (flag(node, 'smallCaps')) s.fontVariant = 'small-caps';
  const caps = node.getAttribute('caps');
  if (caps === '1') s.textTransform = 'uppercase';
  else if (caps === '2') s.textTransform = 'lowercase';
  else if (caps === '4') s.textTransform = 'capitalize';
  const valign = node.getAttribute('valign');
  if (valign === 'super' || valign === 'sub') {
    s.verticalAlign = valign;
    if (!size) s.fontSize = 'smaller';
  }
  if (node.getAttribute('kerning') === '0') s.fontKerning = 'none';
  const features = featuresToCss(parseFeatures(node.getAttribute('features')));
  if (features) s.fontFeatureSettings = features;
  const spacing = num(node, 'spacing', 100, 1, 1000);
  if (spacing !== 100) s.letterSpacing = `${Math.round(spacing - 100) / 100}em`;
  const outline = color(node.getAttribute('outline'));
  if (outline) {
    s.webkitTextStroke = `1px ${outline}`;
    s.color = 'transparent';
  }
  const stretch = num(node, 'stretch', 100, 1, 4000);
  if (stretch !== 100) s.fontStretch = `${stretch}%`;
  const wordSpacing = num(node, 'wordSpacing', 0, -1000, 1000);
  if (wordSpacing) s.wordSpacing = `${wordSpacing}px`;
  const baseline = num(node, 'baseline', 0, -100, 100);
  if (baseline) s.verticalAlign = `${baseline / 100}em`;
  const lang = node.getAttribute('lang');
  if (lang && /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(lang)) span.lang = lang;
  if (node.getAttribute('noProof') === '1') span.setAttribute('spellcheck', 'false');
  const comment = node.getAttribute('comment');
  if (comment && /^\d+$/.test(comment)) span.dataset.comment = comment;
  const charStyle = node.getAttribute('charStyle');
  if (charStyle) span.dataset.style = charStyle.slice(0, 64);
  const cite = node.getAttribute('cite');
  if (cite) span.dataset.cite = cite.slice(0, 2000);
  // caption numbers and formulas in table cells (captions.js, tables.js)
  const seq = node.getAttribute('seq');
  if (/^(figure|table|equation)$/.test(seq || '')) {
    span.className = 'ws-seq';
    span.contentEditable = 'false';
    span.dataset.seq = seq;
    if (/^(upper|lower|roman|lowerRoman)$/.test(node.getAttribute('seqFormat') || '')) span.dataset.seqFormat = node.getAttribute('seqFormat');
  }
  const formula = node.getAttribute('formula');
  if (formula) {
    span.className = 'ws-formula';
    span.contentEditable = 'false';
    span.dataset.formula = formula.slice(0, 500);
    if (node.getAttribute('numberFormat')) span.dataset.numberFormat = node.getAttribute('numberFormat').slice(0, 20);
  }
  // Words' character effects (formatting.js) and a raised or lowered position in points
  const fx = fxTokens(node.getAttribute('fx'));
  if (fx.length) span.setAttribute('data-fx', fx.join(' '));
  const raise = num(node, 'raise', 0, -1000, 1000);
  if (raise) s.verticalAlign = `${raise}pt`;
  appendText(span, node.textContent);
  const href = node.getAttribute('href');
  if (href) {
    const a = document.createElement('a');
    a.setAttribute('href', href);
    // Unsafe link targets are removed by the sanitizer later.
    a.append(span);
    return revisionWrap(node, unwrapPlain(a));
  }
  return revisionWrap(node, unwrapPlain(span));
}

// A run with a tracked change (rev="ins|del", revAuthor, revDate) is wrapped in <ins>/<del>.
function revisionWrap(node, content) {
  const rev = node.getAttribute('rev');
  if (rev !== 'ins' && rev !== 'del') return content;
  const el = document.createElement(rev);
  el.className = 'ws-rev';
  el.dataset.author = (node.getAttribute('revAuthor') || '').slice(0, 200);
  el.dataset.date = (node.getAttribute('revDate') || '').slice(0, 40);
  el.append(content);
  return el;
}

// Text with line separators (U+2028, Shift+Enter) becomes text and <br>.
function appendText(parent, text) {
  text.split('\u2028').forEach((part, i) => {
    if (i > 0) parent.append(document.createElement('br'));
    if (part) parent.append(document.createTextNode(part));
  });
}

// A span without any format is just its text.
function unwrapPlain(node) {
  if (node.nodeName === 'SPAN' && !node.attributes.length) {
    if (node.childNodes.length === 1) return node.firstChild;
    const fragment = document.createDocumentFragment();
    while (node.firstChild) fragment.append(node.firstChild);
    return fragment;
  }
  if (node.nodeName === 'A' && node.firstChild?.nodeName === 'SPAN' && !node.firstChild.attributes.length) {
    node.firstChild.replaceWith(document.createTextNode(node.textContent));
  }
  return node;
}

function image(node) {
  const data = node.textContent.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/=]+$/.test(data)) return null;
  const img = document.createElement('img');
  img.src = `data:image/png;base64,${data}`;
  const w = num(node, 'width', 0, 0, 20000);
  const h = num(node, 'height', 0, 0, 20000);
  if (w) img.width = Math.round(w);
  if (h) img.height = Math.round(h);
  const float = node.getAttribute('float');
  if (['left', 'right', 'behind', 'front', 'block'].includes(float)) img.dataset.wrap = float;
  if (float === 'block' && /^(center|right)$/.test(node.getAttribute('align') || '')) img.dataset.align = node.getAttribute('align');
  const alt = node.getAttribute('alt');
  if (alt) img.alt = alt.slice(0, 2000);
  // picture style (images.js): border, rounded corners, shadow
  const border = node.getAttribute('border');
  if (border && /^[\d.]+px (solid|double|dashed|dotted) #[0-9a-f]{6}$/i.test(border)) img.style.border = border;
  const radius = num(node, 'radius', 0, 0, 2000);
  if (radius) img.style.borderRadius = `${radius}px`;
  const shadow = node.getAttribute('shadow');
  if (shadow && /^[-\d.px #a-f(),rgb]+$/i.test(shadow) && shadow.length < 100) img.style.boxShadow = shadow;
  if (node.getAttribute('offsetX')) img.dataset.offsetX = String(num(node, 'offsetX', 0, -100000, 100000));
  if (node.getAttribute('offsetY')) img.dataset.offsetY = String(num(node, 'offsetY', 0, -100000, 100000));
  if (node.getAttribute('media')) img.dataset.media = String(Math.round(num(node, 'media', 0, 0, 1e9)));
  // online video and playback options (media.js)
  const url = node.getAttribute('mediaUrl');
  if (url && /^https:\/\/[^\s"<>]+$/i.test(url) && url.length <= 2000) img.dataset.mediaUrl = url;
  if (/^(loop|alternate)$/.test(node.getAttribute('mediaLoop') || '')) img.dataset.mediaLoop = node.getAttribute('mediaLoop');
  for (const key of ['mediaStart', 'mediaEnd', 'mediaVolume']) {
    if (node.getAttribute(key)) img.dataset[key] = String(num(node, key, 0, 0, 86400));
  }
  if (node.getAttribute('mediaMuted') === '1') img.dataset.mediaMuted = '1';
  return img;
}

function lengthCss(text) {
  const m = /^([fp])(\d+(\.\d+)?)$/.exec(text || '');
  if (!m) return null;
  return m[1] === 'f' ? `${Math.min(20000, Number(m[2]))}px` : `${Math.min(100, Number(m[2]))}%`;
}

function parseTable(node, depth) {
  if (depth > MAX_DEPTH) return null;
  const rows = Math.round(num(node, 'rows', 0, 0, 10000));
  const columns = Math.round(num(node, 'columns', 0, 0, 1000));
  if (!rows || !columns || rows * columns > 100000) return null;
  const table = document.createElement('table');
  const border = num(node, 'border', 1, 0, 50);
  const borderColor = color(node.getAttribute('borderColor')) || '#808080';
  const padding = num(node, 'cellPadding', 4, 0, 200);
  table.style.borderCollapse = 'collapse';
  const width = lengthCss(node.getAttribute('width'));
  if (width) table.style.width = width;
  const headerRows = Math.round(num(node, 'headerRows', 0, 0, rows));
  const float = node.getAttribute('float');
  if (float === 'left' || float === 'right') table.dataset.wrap = float;
  // table properties (tables.js)
  const align = node.getAttribute('align');
  if (align === 'center') table.style.marginLeft = table.style.marginRight = 'auto';
  else if (align === 'right') {
    table.style.marginLeft = 'auto';
    table.style.marginRight = '0px';
  } else if (num(node, 'indent', 0, 0, 5000)) table.style.marginLeft = `${num(node, 'indent', 0, 0, 5000)}px`;
  if (node.getAttribute('layout') === 'fixed') table.style.tableLayout = 'fixed';
  if (node.getAttribute('title')) table.setAttribute('data-title', node.getAttribute('title').slice(0, 500));
  const keepRows = new Set((node.getAttribute('keepRows') || '').split(',').filter(Boolean).map(Number));
  const widths = (node.getAttribute('columnWidths') || '').split(',').map(lengthCss);
  if (widths.some(Boolean)) {
    const colgroup = document.createElement('colgroup');
    for (let c = 0; c < columns; c++) {
      const col = document.createElement('col');
      if (widths[c]) col.style.width = widths[c];
      colgroup.append(col);
    }
    table.append(colgroup);
  }
  const head = headerRows ? document.createElement('thead') : null;
  const body = document.createElement('tbody');
  if (head) table.append(head);
  table.append(body);
  const trs = [];
  for (let r = 0; r < rows; r++) {
    const tr = document.createElement('tr');
    if (keepRows.has(r)) tr.style.breakInside = 'avoid';
    (r < headerRows ? head : body).append(tr);
    trs.push(tr);
  }
  for (const cell of node.children) {
    if (cell.nodeName !== 'cell') continue;
    const r = Math.round(num(cell, 'row', -1, -1, rows - 1));
    if (r < 0) continue;
    const td = document.createElement('td');
    const rowSpan = Math.round(num(cell, 'rowSpan', 1, 1, rows));
    const colSpan = Math.round(num(cell, 'columnSpan', 1, 1, columns));
    if (rowSpan > 1) td.rowSpan = rowSpan;
    if (colSpan > 1) td.colSpan = colSpan;
    td.dataset.column = String(Math.round(num(cell, 'column', 0, 0, columns - 1)));
    const bg = color(cell.getAttribute('background'));
    if (bg) td.style.backgroundColor = bg;
    const cellBorder = color(cell.getAttribute('borderColor')) || borderColor;
    const sides = ['Top', 'Right', 'Bottom', 'Left'];
    for (const side of sides) {
      const value = cell.hasAttribute(`border${side}`) ? num(cell, `border${side}`, border, 0, 50) : border;
      const sideColor = color(cell.getAttribute(`border${side}Color`)) || cellBorder;
      td.style[`border${side}`] = value ? `${value}px solid ${sideColor}` : 'none';
    }
    const fg = color(cell.getAttribute('color'));
    if (fg) td.style.color = fg;
    if (flag(cell, 'bold')) td.style.fontWeight = 'bold';
    const height = num(cell, 'height', 0, 0, 5000);
    if (height) td.style.height = `${height}px`;
    td.style.padding = `${padding}px`;
    if (cell.hasAttribute('paddingTop')) td.style.paddingTop = `${num(cell, 'paddingTop', padding, 0, 1000)}px`;
    if (cell.hasAttribute('paddingBottom')) td.style.paddingBottom = `${num(cell, 'paddingBottom', padding, 0, 1000)}px`;
    const valign = cell.getAttribute('vAlign');
    if (valign === 'middle' || valign === 'bottom') td.style.verticalAlign = valign;
    else td.style.verticalAlign = 'top';
    const dir = cell.getAttribute('textDir');
    if (dir === 'up' || dir === 'down') td.dataset.textDir = dir;
    td.innerHTML = containerHtml(cell, depth + 1);
    trs[r].append(td);
  }
  // Cells are stored by position; keep them in column order.
  for (const tr of trs) {
    const cells = [...tr.children].sort((a, b) => Number(a.dataset.column) - Number(b.dataset.column));
    for (const c of cells) {
      delete c.dataset.column;
      tr.append(c);
    }
  }
  const tableStyle = node.getAttribute('tableStyle');
  if (tableStyle && /^[a-z-]{1,30}$/.test(tableStyle)) {
    table.setAttribute('data-table-style', tableStyle);
    table.setAttribute('data-table-look', (node.getAttribute('tableLook') || '').replace(/[^a-zA-Z ]/g, '').slice(0, 100));
  }
  return table;
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

function esc(text) {
  return String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '');
}

class XmlWriter {
  constructor() {
    this.parts = ['<?xml version="1.0" encoding="UTF-8"?>\n'];
    this.depth = 0;
  }

  open(name, attrs = {}, empty = false) {
    let s = `${'  '.repeat(this.depth)}<${name}`;
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === '') continue;
      s += ` ${k}="${esc(v)}"`;
    }
    this.parts.push(s + (empty ? '/>\n' : '>\n'));
    if (!empty) this.depth++;
  }

  close(name) {
    this.depth--;
    this.parts.push(`${'  '.repeat(this.depth)}</${name}>\n`);
  }

  element(name, attrs, text) {
    let s = `${'  '.repeat(this.depth)}<${name}`;
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === '') continue;
      s += ` ${k}="${esc(v)}"`;
    }
    this.parts.push(`${s}>${esc(text)}</${name}>\n`);
  }

  raw(text) {
    this.parts.push(text + '\n');
  }

  toString() {
    return this.parts.join('');
  }
}

// doc: {html, page, hf, styles, extras}; root: 'wordspace' or 'textpad'.
export async function writeTxtp(doc, rootName, appVersion) {
  const w = new XmlWriter();
  w.wsd = rootName === 'wordspace';  // Words' own elements (text boxes, formulas)
  w.open(rootName, { formatVersion: FORMAT_VERSION, appVersion, trackChanges: doc.trackChanges ? 1 : undefined, lang: doc.lang || undefined });
  const p = doc.page;
  w.open('page', {
    size: p.size === 'Legal' ? 'Custom' : p.size, width: p.width, height: p.height, orientation: p.orientation,
    marginLeft: p.margins.left, marginTop: p.margins.top, marginRight: p.margins.right, marginBottom: p.margins.bottom,
    gutter: p.gutter || undefined, gutterPos: p.gutter && p.gutterPos === 'top' ? 'top' : undefined,
    color: p.color || undefined, hyphenate: p.hyphenate ? 1 : undefined,
    borderStyle: p.border?.style, borderWidth: p.border?.width, borderColor: p.border?.color, borderOffset: p.border?.offset,
    watermark: p.watermark?.text, watermarkFont: p.watermark?.font || undefined, watermarkColor: p.watermark?.color,
    watermarkLayout: p.watermark?.layout, watermarkSolid: p.watermark && p.watermark.semitransparent === false ? 1 : undefined,
    headingNumbering: p.headingNumbering ? definitionToString(p.headingNumbering) : undefined,
  }, true);
  if (!doc.styles.isDefault()) {
    w.open('styles');
    for (const s of doc.styles.styles) {
      w.open('style', {
        id: s.id, name: s.name || undefined, type: s.type === 'character' ? 'character' : undefined, heading: s.headingLevel, next: s.next,
        font: s.family || undefined, size: s.size, bold: s.bold ? 1 : 0, italic: s.italic ? 1 : 0, underline: s.underline ? 1 : 0,
        color: s.color || undefined, align: s.align, before: s.before, after: s.after, lineHeight: s.lineHeight,
        indent: s.indent, firstLine: s.firstLine, quick: s.quick ? 1 : 0, rightIndent: s.right || undefined,
        spacing: s.spacing || undefined, smallCaps: s.smallCaps ? 1 : undefined, allCaps: s.allCaps ? 1 : undefined,
        border: s.border || undefined, borderColor: s.borderColor || undefined, shading: s.shading || undefined,
        contextual: s.contextual ? 1 : 0, vertAlign: s.vertAlign || undefined,
      }, true);
    }
    w.close('styles');
  }
  const props = cleanProperties(doc.properties);
  if (PROPERTY_KEYS.some((k) => props[k])) w.open('properties', Object.fromEntries(PROPERTY_KEYS.map((k) => [k, props[k] || undefined])), true);
  // the library and media belong before the body, the others after it
  if (doc.library && (!doc.library.isEmpty || doc.library.style !== 'author-year')) w.raw(libraryToXml(doc.library));
  else for (const extra of doc.extras || []) if (/^<library\b/.test(extra)) w.raw(extra);
  if (doc.media && !doc.media.isEmpty) {
    const ids = new Set([...String(doc.html).matchAll(/data-media="(\d+)"/g)].map((m) => Number(m[1])));
    if (ids.size) w.raw(doc.media.toXml(ids));
  }
  const holder = document.createElement('div');
  holder.append(sanitizeFragment(doc.html));
  flattenSections(holder);
  // The notes are numbered in the order of the text; the marks refer to them by number.
  const noteList = { foot: [], end: [] };
  for (const mark of holder.querySelectorAll('sup.ws-note')) {
    const kind = kindOf(mark);
    noteList[kind].push(mark.dataset.note || '');
    mark.dataset.id = String(noteList[kind].length);
  }
  w.open('body');
  await writeContainer(w, holder, 0);
  w.close('body');
  const hf = doc.hf;
  const hasHf = ['header', 'footer'].some((part) => ['primary', 'first', 'even'].some((k) => hf[part][k]));
  if (hasHf || hf.differentFirstPage || hf.differentOddEven || hf.numberFormat !== 'arabic' || hf.firstNumber !== 1) {
    w.open('headerfooter', {
      differentFirstPage: hf.differentFirstPage ? 1 : undefined, differentOddEven: hf.differentOddEven ? 1 : undefined,
      numberFormat: hf.numberFormat, firstNumber: hf.firstNumber !== 1 ? hf.firstNumber : undefined,
    });
    for (const part of ['header', 'footer']) {
      for (const kind of ['primary', 'first', 'even']) {
        if (!hf[part][kind]) continue;
        const partHolder = document.createElement('div');
        partHolder.append(sanitizeFragment(hf[part][kind]));
        w.open(part, { kind });
        await writeContainer(w, partHolder, 0);
        w.close(part);
      }
    }
    w.close('headerfooter');
  }
  const formats = cleanNoteFormats(doc.noteFormats);
  const changed = changedNoteOptions(formats);
  delete changed.foot;
  delete changed.end;
  const defaults = defaultNoteFormats();
  if (noteList.foot.length || noteList.end.length || formats.foot !== defaults.foot || formats.end !== defaults.end || Object.keys(changed).length) {
    w.open('notes', { footnoteFormat: formats.foot, endnoteFormat: formats.end, ...changed });
    for (const [kind, element] of [['foot', 'footnote'], ['end', 'endnote']]) {
      for (const [i, html] of noteList[kind].entries()) {
        const noteHolder = document.createElement('div');
        noteHolder.append(sanitizeFragment(html || '<p></p>'));
        w.open(element, { id: i + 1 });
        await writeContainer(w, noteHolder, 1);
        w.close(element);
      }
    }
    w.close('notes');
  }
  if (doc.comments?.length) {
    w.open('comments');
    for (const c of doc.comments) {
      w.element('comment', { id: c.id, author: c.author, date: c.date || undefined, done: c.done ? 1 : undefined,
        parent: c.parent || undefined }, c.text);
    }
    w.close('comments');
  }
  for (const extra of doc.extras || []) if (!/^<(library|media|notes|comments)\b/.test(extra)) w.raw(extra);
  w.close(rootName);
  return w.toString();
}

async function writeContainer(w, container, depth, listInfo = null) {
  for (const node of container.children) {
    const tag = node.nodeName;
    if (tag === 'UL' || tag === 'OL') {
      const indent = listInfo ? listInfo.indent + 1 : 1;
      // the levels of the list (lists.js); TextPAD reads the style of each level
      const levels = listInfo?.levels || definitionOf(node);
      const level = levels[Math.min(indent - 1, 8)];
      const cssStyle = level.format === 'bullet' ? ({ o: 'circle', '▪': 'square', '■': 'square' }[level.text] || 'disc')
        : level.format === 'decimal-leading-zero' || level.format === 'none' ? 'decimal' : level.format;
      const info = {
        indent,
        levels,
        style: LIST_STYLE_IDS[cssStyle] || (tag === 'OL' ? '-4' : '-1'),
        start: tag === 'OL' && node.hasAttribute('start') && node.start !== 1 ? node.start : undefined,
        scheme: listInfo?.scheme ?? [...node.classList].map((c) => ML_SCHEME_IDS[c]).find(Boolean),
        bullet: level.format === 'bullet' && !['•', 'o', '▪'].includes(level.text) ? level.text : node.dataset.bullet,
        def: listInfo ? null : definitionToString(levels),
        cont: !listInfo && node.hasAttribute('data-continue'),
      };
      for (const li of node.children) {
        if (li.nodeName !== 'LI') continue;
        await writeParagraph(w, li, info);
        info.def = null;
        // nested lists of the item
        for (const nested of li.children) {
          if (nested.nodeName === 'UL' || nested.nodeName === 'OL') {
            const sub = document.createElement('div');
            sub.append(nested.cloneNode(true));
            await writeContainer(w, sub, depth, info);
          }
        }
      }
    } else if (tag === 'TABLE') {
      await writeTable(w, node, depth);
    } else if (isTextBox(node)) {
      // A text box (textboxes.js): its own element in .wsd; TextPAD knows none, so .txtp gets its paragraphs.
      if (w.wsd && depth < MAX_DEPTH) {
        const p = textBoxProps(node);
        w.open('textbox', { wrap: p.wrap, width: Math.round(p.width), height: p.height ? Math.round(p.height) : undefined,
          x: p.x ? Math.round(p.x) : undefined, y: p.y ? Math.round(p.y) : undefined, border: p.border || 'none', fill: p.fill || undefined });
        await writeContainer(w, node, depth + 1);
        w.close('textbox');
      } else {
        await writeContainer(w, node, depth + 1);
      }
    } else if (tag === 'HR') {
      if (node.classList.contains('ws-page-break')) {
        // TextPAD stores a page break as a paragraph that starts a new page; the next paragraph
        // gets the flag instead when there is one.
        const next = node.nextElementSibling;
        if (next && /^(P|H[1-6])$/.test(next.nodeName)) next.style.breakBefore = 'page';
        else w.open('p', { pageBreakBefore: 1 }, true);
      }
    } else if (/^(P|H[1-6]|PRE|BLOCKQUOTE|DIV)$/.test(tag)) {
      await writeParagraph(w, node, null);
    }
  }
}

async function writeParagraph(w, block, list) {
  const s = block.style;
  const m = /^H([1-6])$/.exec(block.nodeName);
  const px = (value) => {
    const n = parseFloat(value);
    if (!Number.isFinite(n)) return undefined;
    if (String(value).endsWith('pt')) return Math.round(n * 96 / 72 * 100) / 100;
    return n;
  };
  const attrs = {
    align: ['center', 'right', 'justify'].includes(s.textAlign) ? s.textAlign : 'left',
    lineHeightType: 0, lineHeight: 0,
    leftMargin: px(s.marginLeft) || 0, rightMargin: px(s.marginRight) || 0,
    topMargin: px(s.marginTop) || 0, bottomMargin: px(s.marginBottom) || 0, textIndent: px(s.textIndent) || 0,
  };
  if (s.lineHeight) {
    if (s.lineHeight.endsWith('px')) {
      attrs.lineHeightType = 2;
      attrs.lineHeight = parseFloat(s.lineHeight);
    } else if (atLeastPoints(s.lineHeight)) {
      // the minimum height of the lines (TextPad: QTextBlockFormat::MinimumHeight, in pixels)
      attrs.lineHeightType = 3;
      attrs.lineHeight = Math.round(atLeastPoints(s.lineHeight) / 0.75 * 100) / 100;
    } else if (Number.isFinite(Number(s.lineHeight))) {
      attrs.lineHeightType = 1;
      attrs.lineHeight = Math.round(Number(s.lineHeight) / SINGLE_LINE * 100);
    }
  }
  if (m) attrs.heading = m[1];
  if (m && block.hasAttribute('data-nonum')) attrs.unnumbered = 1;
  if (block.dataset.style) attrs.style = block.dataset.style;
  if (s.breakBefore === 'page') attrs.pageBreakBefore = 1;
  if (s.breakAfter === 'page') attrs.pageBreakAfter = 1;
  paragraphOptionAttributes(block, attrs);
  if (block.dataset.bibliography) attrs.bibliography = 1;
  if (block.dataset.toc) attrs.toc = /^(table|figure|equation)$/.test(block.dataset.toc) ? block.dataset.toc : 1;
  if (block.dataset.columns) attrs.columns = block.dataset.columns;
  if (block.dataset.bookmark) attrs.bookmark = block.dataset.bookmark;
  const lang = block.getAttribute('lang') || (list ? block.closest('li')?.getAttribute('lang') : null);
  if (lang) attrs.lang = lang;
  if (list) {
    attrs.listStyle = list.style;
    attrs.listIndent = list.indent;
    if (list.start !== undefined) attrs.listStart = list.start;
    if (list.bullet) attrs.listBullet = list.bullet;
    if (list.def) {
      attrs.listDef = list.def;
      if (list.cont) attrs.listContinue = 1;
    }
    if (block.hasAttribute('value')) attrs.listValue = block.getAttribute('value');
    if (list.scheme) {
      attrs.mlGroup = 1;
      attrs.mlLevel = list.indent - 1;
      attrs.mlScheme = list.scheme;
    }
  }
  w.open('p', attrs);
  await writeRuns(w, block, {}, list !== null);
  w.close('p');
}

// Writes the text of a paragraph as runs with their formats (inherited down the elements).
async function writeRuns(w, node, format, skipLists) {
  for (const child of node.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) {
      const text = child.data.replace(/\u200b/g, '');
      if (text) w.element('r', runAttributes(format), text);
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue;
    const tag = child.nodeName;
    if (skipLists && (tag === 'UL' || tag === 'OL')) continue;
    if (tag === 'BR') {
      if (!child.nextSibling) continue;  // the placeholder of an empty line
      w.element('r', runAttributes(format), '\u2028');
      continue;
    }
    if (tag === 'IMG') {
      await writeImage(w, child);
      continue;
    }
    if (isMath(child)) {
      // a formula (math.js): its linear form; TextPAD gets it as text
      if (w.wsd) w.open('math', { source: child.dataset.math || '', display: child.dataset.display === 'block' ? 1 : undefined }, true);
      else w.element('r', runAttributes(format), child.dataset.math || '');
      continue;
    }
    if (tag === 'SUP' && child.classList.contains('ws-note')) {
      w.open('note', { kind: child.dataset.kind === 'end' ? 'end' : 'foot', id: child.dataset.id, mark: child.dataset.custom || undefined }, true);
      continue;
    }
    if (tag === 'TABLE' || tag === 'P' || /^H[1-6]$/.test(tag)) {
      // nested blocks inside a paragraph (pasted content): their text joins the paragraph
    }
    await writeRuns(w, child, mergeFormat(format, child), skipLists);
  }
}

function mergeFormat(format, el) {
  const f = { ...format };
  const tag = el.nodeName;
  if (tag === 'B' || tag === 'STRONG') f.bold = true;
  if (tag === 'I' || tag === 'EM') f.italic = true;
  if (tag === 'U') f.underline = true;
  if (tag === 'S') f.strike = true;
  if (tag === 'SUB') f.valign = 'sub';
  if (tag === 'SUP') f.valign = 'super';
  if (tag === 'A' && el.getAttribute('href')) f.href = el.getAttribute('href');
  if (el.lang) f.lang = el.lang;
  if (el.getAttribute('spellcheck') === 'false') f.noProof = true;
  if (el.nodeName === 'SPAN' && el.dataset.style) f.charStyle = el.dataset.style;
  if (el.dataset?.comment) f.comment = el.dataset.comment;
  if (el.dataset?.cite) f.cite = el.dataset.cite;
  if (el.dataset?.seq) {
    f.seq = el.dataset.seq;
    f.seqFormat = el.dataset.seqFormat;
  }
  if (el.dataset?.formula) {
    f.formula = el.dataset.formula;
    f.numberFormat = el.dataset.numberFormat;
  }
  if (el.hasAttribute?.('data-fx')) f.fx = fxTokens(el.getAttribute('data-fx')).join(' ') || undefined;
  if (tag === 'INS' || tag === 'DEL') {
    f.rev = tag.toLowerCase();
    f.revAuthor = el.dataset.author || '';
    f.revDate = el.dataset.date || undefined;
  }
  const s = el.style;
  if (!s) return f;
  if (s.fontFamily) f.font = s.fontFamily.split(',')[0].replace(/["']/g, '').trim();
  if (s.fontSize) {
    const n = parseFloat(s.fontSize);
    if (s.fontSize.endsWith('pt')) f.size = n;
    else if (s.fontSize.endsWith('px')) f.size = Math.round(n * 0.75 * 10) / 10;
  }
  if (s.fontWeight) f.bold = s.fontWeight === 'bold' || Number(s.fontWeight) >= 600;
  if (s.fontStyle) f.italic = s.fontStyle === 'italic';
  const line = s.textDecorationLine || s.textDecoration;
  if (line) {
    if (line.includes('underline')) f.underline = true;
    if (line.includes('line-through')) f.strike = true;
    if (line.includes('overline')) f.overline = true;
    if (line === 'none') f.underline = f.strike = f.overline = false;
  }
  if (s.textDecorationStyle && UNDERLINE_IDS[s.textDecorationStyle]) f.ulStyle = UNDERLINE_IDS[s.textDecorationStyle];
  if (s.textDecorationColor) f.ulColor = cssColorToHex(s.textDecorationColor);
  if (s.color && s.color !== 'transparent') f.color = cssColorToHex(s.color);
  if (s.backgroundColor) f.background = cssColorToHex(s.backgroundColor);
  if (s.fontVariant === 'small-caps' || s.fontVariantCaps === 'small-caps') f.smallCaps = true;
  else if (s.fontVariantCaps === 'normal') f.smallCaps = false;
  if (s.textTransform) f.caps = { uppercase: 1, lowercase: 2, capitalize: 4 }[s.textTransform];
  if (s.verticalAlign === 'super' || s.verticalAlign === 'sub') f.valign = s.verticalAlign;
  else if (s.verticalAlign && s.verticalAlign.endsWith('em')) f.baseline = Math.round(parseFloat(s.verticalAlign) * 100);
  else if (/^-?[\d.]+pt$/.test(s.verticalAlign || '')) f.raise = parseFloat(s.verticalAlign);
  else if (/^-?[\d.]+px$/.test(s.verticalAlign || '')) f.raise = Math.round(parseFloat(s.verticalAlign) * 7.5) / 10;
  if (s.fontKerning === 'none') f.kerning = '0';
  if (s.fontFeatureSettings) f.features = joinFeatures(cssToFeatures(s.fontFeatureSettings)) || undefined;
  if (s.letterSpacing && s.letterSpacing.endsWith('em')) f.spacing = Math.round(100 + parseFloat(s.letterSpacing) * 100);
  if (s.webkitTextStroke) f.outline = cssColorToHex(s.webkitTextStroke.replace(/^[\d.]+px\s*/, ''));
  if (s.fontStretch && s.fontStretch.endsWith('%')) f.stretch = parseFloat(s.fontStretch);
  if (s.wordSpacing && s.wordSpacing.endsWith('px')) f.wordSpacing = parseFloat(s.wordSpacing);
  return f;
}

function runAttributes(f) {
  return {
    comment: f.comment, font: f.font, size: f.size, bold: f.bold ? 1 : 0, italic: f.italic ? 1 : 0,
    underline: f.underline ? 1 : 0, strike: f.strike ? 1 : 0, color: f.color, background: f.background,
    href: f.href, cite: f.cite, lang: f.lang, noProof: f.noProof ? 1 : undefined, charStyle: f.charStyle, smallCaps: f.smallCaps ? 1 : undefined, valign: f.valign,
    kerning: f.kerning, spacing: f.spacing, caps: f.caps, ulStyle: f.ulStyle, ulColor: f.ulColor,
    overline: f.overline ? 1 : undefined, outline: f.outline, stretch: f.stretch, wordSpacing: f.wordSpacing,
    baseline: f.baseline, features: f.features, fx: f.fx, raise: f.raise,
    seq: f.seq, seqFormat: f.seqFormat, formula: f.formula, numberFormat: f.numberFormat, rev: f.rev, revAuthor: f.rev ? f.revAuthor : undefined, revDate: f.rev ? f.revDate : undefined,
  };
}

export function cssColorToHex(value) {
  if (!value) return undefined;
  if (/^#[0-9a-f]{6}$/i.test(value)) return value.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(value)) return '#' + [...value.slice(1)].map((c) => c + c).join('').toLowerCase();
  const m = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?/.exec(value);
  if (m) {
    if (m[4] !== undefined && Number(m[4]) === 0) return undefined;
    return '#' + [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('');
  }
  // named colours: let the browser convert them
  const probe = document.createElement('span');
  probe.style.color = value;
  if (!probe.style.color) return undefined;
  document.body.append(probe);
  const rgb = getComputedStyle(probe).color;
  probe.remove();
  return /rgb/.test(rgb) ? cssColorToHex(rgb) : undefined;
}

// Pictures are stored as PNG (as TextPAD does).
async function writeImage(w, img) {
  const png = await imageToPngBase64(img.getAttribute('src'));
  if (!png) return;
  const attrs = {
    width: img.getAttribute('width') || undefined, height: img.getAttribute('height') || undefined,
    float: ['left', 'right', 'behind', 'front', 'block'].includes(img.dataset.wrap) ? img.dataset.wrap : undefined,
    align: img.dataset.wrap === 'block' && img.dataset.align ? img.dataset.align : undefined,
    offsetX: img.dataset.offsetX, offsetY: img.dataset.offsetY, media: img.dataset.media,
    mediaUrl: img.dataset.mediaUrl, mediaLoop: img.dataset.mediaLoop, mediaStart: img.dataset.mediaStart,
    mediaEnd: img.dataset.mediaEnd, mediaVolume: img.dataset.mediaVolume, mediaMuted: img.dataset.mediaMuted,
    alt: img.getAttribute('alt') || undefined,
    border: img.style.borderStyle && img.style.borderStyle !== 'none'
      ? `${parseFloat(img.style.borderWidth) || 1}px ${img.style.borderStyle} ${cssColorToHex(img.style.borderColor) || '#000000'}` : undefined,
    radius: parseFloat(img.style.borderRadius) || undefined,
    shadow: img.style.boxShadow && img.style.boxShadow !== 'none' ? img.style.boxShadow : undefined,
  };
  w.element('img', attrs, png);
}

export async function imageToPngBase64(src) {
  if (!src) return null;
  if (src.startsWith('data:image/png;base64,')) return src.slice('data:image/png;base64,'.length);
  try {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth || 1;
    canvas.height = image.naturalHeight || 1;
    canvas.getContext('2d').drawImage(image, 0, 0);
    return canvas.toDataURL('image/png').slice('data:image/png;base64,'.length);
  } catch {
    return null;
  }
}

async function writeTable(w, table, depth) {
  if (depth > MAX_DEPTH) return;
  const grid = tableGrid(table);
  if (!grid.rows || !grid.columns) return;
  const first = table.querySelector('td, th');
  const border = first ? parseFloat(first.style.borderTopWidth) || (first.style.borderTop === 'none' ? 0 : 1) : 1;
  const padding = first ? parseFloat(first.style.paddingLeft) || 4 : 4;
  const cols = [...table.querySelectorAll(':scope > colgroup > col')];
  const widths = cols.map((c) => {
    const v = c.style.width || (c.getAttribute('width') ? c.getAttribute('width') + 'px' : '');
    if (v.endsWith('%')) return `p${parseFloat(v)}`;
    if (v.endsWith('px')) return `f${parseFloat(v)}`;
    return 'v';
  });
  const tableWidth = table.style.width;
  const tableBorderColor = (first && cssColorToHex(first.style.borderTopColor)) || '#808080';
  w.open('table', {
    rows: grid.rows, columns: grid.columns, border, cellPadding: padding, cellSpacing: 0,
    width: tableWidth ? (tableWidth.endsWith('%') ? `p${parseFloat(tableWidth)}` : `f${parseFloat(tableWidth)}`) : 'v',
    borderColor: tableBorderColor !== '#808080' ? tableBorderColor : undefined,
    columnWidths: widths.length ? widths.join(',') : undefined,
    headerRows: table.tHead ? table.tHead.rows.length : undefined,
    float: table.dataset.wrap === 'left' || table.dataset.wrap === 'right' ? table.dataset.wrap : undefined,
    align: table.style.marginLeft === 'auto' ? (table.style.marginRight === 'auto' ? 'center' : 'right') : undefined,
    indent: table.style.marginLeft !== 'auto' && parseFloat(table.style.marginLeft) > 0 ? Math.round(parseFloat(table.style.marginLeft)) : undefined,
    layout: table.style.tableLayout === 'fixed' ? 'fixed' : undefined,
    title: table.getAttribute('data-title') || undefined,
    keepRows: [...table.rows].map((r, i) => (r.style.breakInside === 'avoid' ? i : -1)).filter((i) => i >= 0).join(',') || undefined,
    tableStyle: table.getAttribute('data-table-style') || undefined,
    tableLook: table.hasAttribute('data-table-style') ? table.getAttribute('data-table-look') || '' : undefined,
  });
  for (const { cell, row, column } of grid.cells) {
    const s = cell.style;
    const attrs = {
      row, column, rowSpan: cell.rowSpan || 1, columnSpan: cell.colSpan || 1,
      background: cssColorToHex(s.backgroundColor),
      vAlign: s.verticalAlign === 'middle' || s.verticalAlign === 'bottom' ? s.verticalAlign : undefined,
      textDir: cell.dataset.textDir === 'up' || cell.dataset.textDir === 'down' ? cell.dataset.textDir : undefined,
    };
    const sides = ['Top', 'Right', 'Bottom', 'Left'].map((side) => (s[`border${side}Style`] === 'none' ? 0 : parseFloat(s[`border${side}Width`])));
    if (sides.some((v) => Number.isFinite(v) && v !== border)) {
      ['Top', 'Right', 'Bottom', 'Left'].forEach((side, i) => { attrs[`border${side}`] = Number.isFinite(sides[i]) ? sides[i] : border; });
    }
    const bc = cssColorToHex(s.borderTopColor);
    if (bc && bc !== tableBorderColor) attrs.borderColor = bc;
    for (const side of ['Right', 'Bottom', 'Left']) {
      const sc = cssColorToHex(s[`border${side}Color`]);
      if (sc && sc !== (bc || tableBorderColor)) attrs[`border${side}Color`] = sc;
    }
    if (s.color) attrs.color = cssColorToHex(s.color);
    if (s.fontWeight === 'bold' || Number(s.fontWeight) >= 600) attrs.bold = 1;
    if (parseFloat(s.height) > 0) attrs.height = Math.round(parseFloat(s.height));
    w.open('cell', attrs);
    const inner = document.createElement('div');
    for (const c of cell.childNodes) inner.append(c.cloneNode(true));
    // text directly in a cell is a paragraph
    if (![...inner.children].some((c) => /^(P|H[1-6]|UL|OL|TABLE|DIV)$/.test(c.nodeName))) {
      const p = document.createElement('p');
      while (inner.firstChild) p.append(inner.firstChild);
      inner.append(p);
    }
    await writeContainer(w, inner, depth + 1);
    w.close('cell');
  }
  w.close('table');
}

// The cells of a table with their row and column, taking spans into account.
export function tableGrid(table) {
  const rows = [...table.rows].filter((r) => r.closest('table') === table);
  const taken = [];
  const cells = [];
  let columns = 0;
  rows.forEach((tr, r) => {
    taken[r] = taken[r] || [];
    let c = 0;
    for (const cell of tr.cells) {
      while (taken[r][c]) c++;
      const rs = Math.max(1, cell.rowSpan || 1);
      const cs = Math.max(1, cell.colSpan || 1);
      for (let i = 0; i < rs; i++) {
        taken[r + i] = taken[r + i] || [];
        for (let j = 0; j < cs; j++) taken[r + i][c + j] = cell;
      }
      cells.push({ cell, row: r, column: c });
      c += cs;
      columns = Math.max(columns, c);
    }
  });
  return { rows: rows.length, columns, cells, taken };
}
