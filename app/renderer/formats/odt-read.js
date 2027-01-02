// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Reading OpenDocument texts (.odt). The parts are read from the ZIP archive: styles.xml (named
// styles, page layout, headers and footers of the master page) and content.xml (automatic
// styles and the text). Read are paragraphs and headings with their styles, character formats,
// lists, tables with merged cells, pictures, links, sections, footnotes and endnotes, page
// number fields and the page setup. The result is HTML in Words' subset.
//
// The file is never trusted: the nesting depth, the number of elements, repeated rows and
// columns and the size of pictures are limited; nothing is loaded from outside.

import { fxFromFormat, setParagraphOptions } from '../formatting.js';
import { columnsFromOdt, columnsToString } from '../columns.js';
import { ZipReader } from './zip.js';
import { defaultHeaderFooter, defaultPage, PAPER_SIZES } from '../pages.js';
import { StyleSet, builtInStyles, blankStyle, builtInIdOf, isBuiltIn, SINGLE_LINE, atLeastCss } from '../styles.js';
import { sanitizeFragment } from '../sanitize.js';
import { MAX_LEVELS, cleanLevel, defaultLevel, definitionToString } from '../lists.js';
import { cleanNoteFormats, createMark, defaultNoteFormats } from '../notes.js';
import { addBookmark } from '../bookmarks.js';
import { makeRevision } from '../revisions.js';
import { applyTextBoxProps, createTextBox, DEFAULT_WIDTH } from '../textboxes.js';
import { fromMathml, mathFromTree } from '../math.js';
import { createSeq, fieldSpan, seqKindOf } from '../captions.js';
import { FormatError, cleanProperties } from './txtp.js';
import { t } from '../i18n.js';
import { MAX_MEDIA_SIZE, MediaStore, isVideoFile, onlinePoster, parseOnlineVideo, posterOf, setMediaOptions } from '../media.js';

const MAX_DEPTH = 24;
const MAX_ELEMENTS = 2_000_000;
const MAX_PICTURE = 64 * 1024 * 1024;
const MAX_REPEAT = 1000;
const PX_PT = 0.75;

const PICTURE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml' };
const NUM_FORMATS = {
  1: 'decimal', a: 'lower-alpha', A: 'upper-alpha', i: 'lower-roman', I: 'upper-roman', '01, 02, 03, ...': 'decimal-leading-zero',
  '001, 002, 003, ...': 'decimal-zero3', '0001, 0002, 0003, ...': 'decimal-zero4', '1st': 'ordinal', One: 'cardinal-text',
  First: 'ordinal-text', '①, ②, ③, ...': 'decimal-enclosed-circle', '*, †, ‡, §, **, ††, ...': 'chicago',
};
const NOTE_FORMATS = { 1: 'arabic', I: 'roman', i: 'lowerRoman', a: 'lower', A: 'upper' };
const PAGE_FORMATS = { 1: 'arabic', I: 'roman', i: 'lowerRoman', a: 'lower', A: 'upper' };
const PLAIN_STYLES = new Set(['standard', 'text body', 'text_20_body', 'textbody', 'body text', 'default paragraph style',
  'footnote', 'endnote', 'header', 'footer', 'table contents', 'table_20_contents', 'list paragraph', 'list', 'list contents']);

const err = () => new FormatError(t('The OpenDocument file is damaged or uses unsupported features.'));

// ---------------------------------------------------------------------------
// XML helpers (elements and attributes are matched by their local name)
// ---------------------------------------------------------------------------

function parseXml(text) {
  if (text === null || text === undefined) return null;
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) return null;
  return doc.documentElement;
}

function attr(el, local) {
  if (!el) return null;
  for (const a of el.attributes) if (a.localName === local) return a.value;
  return null;
}

function child(el, local) {
  if (!el) return null;
  for (const c of el.children) if (c.localName === local) return c;
  return null;
}

function children(el, local) {
  return el ? [...el.children].filter((c) => c.localName === local) : [];
}

// A length ("2.5cm", "12pt", "1in") in points.
export function lengthPt(value) {
  const m = /^\s*(-?[0-9]*\.?[0-9]+)\s*(cm|mm|in|inch|pt|pc|px)?\s*$/.exec(value || '');
  if (!m) return null;
  const n = parseFloat(m[1]);
  const factor = { cm: 72 / 2.54, mm: 72 / 25.4, in: 72, inch: 72, pt: 1, pc: 12, px: 0.75 }[m[2] || 'pt'];
  const v = n * factor;
  return Number.isFinite(v) ? Math.max(-100000, Math.min(100000, v)) : null;
}

function color(value) {
  return /^#[0-9a-fA-F]{6}$/.test(value || '') ? value.toLowerCase() : null;
}

function round(v, digits = 2) {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

function el(tag) {
  return document.createElement(tag);
}

function base64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// ---------------------------------------------------------------------------
// Properties of a <style:style>
// ---------------------------------------------------------------------------

function textProps(tp, fonts) {
  const p = {};
  if (!tp) return p;
  const fontName = attr(tp, 'font-name');
  const family = attr(tp, 'font-family') || (fontName && fonts.get(fontName)) || fontName;
  if (family) p.font = family.replace(/^['"]|['"]$/g, '');
  const language = attr(tp, 'language');
  if (language === 'zxx') p.noProof = true;
  if (language && language !== 'zxx' && /^[a-zA-Z]{2,3}$/.test(language)) {
    const country = attr(tp, 'country');
    p.lang = country && /^[a-zA-Z0-9]{2,3}$/.test(country) ? `${language}-${country}` : language;
  }
  const size = attr(tp, 'font-size');
  if (size) {
    if (size.endsWith('%')) p.sizePercent = parseFloat(size);
    else {
      const pt = lengthPt(size);
      if (pt) p.size = pt;
    }
  }
  const weight = attr(tp, 'font-weight');
  if (weight) p.bold = weight === 'bold' || parseInt(weight, 10) >= 600;
  const style = attr(tp, 'font-style');
  if (style) p.italic = style === 'italic' || style === 'oblique';
  const ul = attr(tp, 'text-underline-style');
  if (ul) {
    p.underline = ul !== 'none';
    if (p.underline) {
      const type = attr(tp, 'text-underline-type');
      p.ulStyle = type === 'double' ? 'double' : ul === 'dotted' ? 'dotted' : /dash/.test(ul) ? 'dashed' : ul === 'wave' ? 'wavy' : '';
      p.ulThick = /^(bold|thick)$/.test(attr(tp, 'text-underline-width') || '');
      const uc = attr(tp, 'text-underline-color');
      p.ulColor = uc && uc !== 'font-color' ? color(uc) : null;
    }
  }
  const lt = attr(tp, 'text-line-through-style');
  if (lt) {
    p.strike = lt !== 'none';
    p.dstrike = p.strike && attr(tp, 'text-line-through-type') === 'double';
    p.thickStrike = p.strike && /^(bold|thick)$/.test(attr(tp, 'text-line-through-width') || '');
  }
  const c = attr(tp, 'color');
  if (c) p.color = color(c);
  if (attr(tp, 'use-window-font-color') === 'true') p.color = null;
  const bg = attr(tp, 'background-color');
  if (bg) p.background = bg === 'transparent' ? 'transparent' : color(bg);
  const pos = attr(tp, 'text-position');
  if (pos) {
    const first = pos.trim().split(/\s+/)[0];
    p.vertAlign = first === 'super' || parseFloat(first) > 0 ? 'super' : first === 'sub' || parseFloat(first) < 0 ? 'sub' : 'baseline';
  }
  const variant = attr(tp, 'font-variant');
  if (variant) p.smallCaps = variant === 'small-caps';
  const transform = attr(tp, 'text-transform');
  if (transform) p.caps = transform === 'uppercase';
  const ls = attr(tp, 'letter-spacing');
  if (ls && ls !== 'normal') p.spacing = lengthPt(ls);
  if (attr(tp, 'display') === 'none') p.hidden = true;
  // character effects
  const outline = attr(tp, 'text-outline');
  if (outline) p.outline = outline === 'true';
  const relief = attr(tp, 'font-relief');
  if (relief) {
    p.emboss = relief === 'embossed';
    p.engrave = relief === 'engraved';
  }
  const shadow = attr(tp, 'text-shadow');
  if (shadow) p.shadow = shadow !== 'none';
  const border = attr(tp, 'border');
  if (border) p.charBorder = border !== 'none';
  const emph = attr(tp, 'text-emphasize');
  if (emph) p.emphasis = ['dot', 'circle', 'disc', 'accent'].find((e) => emph.startsWith(e)) || '';
  if (pos) {
    const [first, second] = pos.trim().split(/\s+/);
    // a raised or lowered position at full size: in points of an 11 pt text
    if (/^-?[\d.]+%$/.test(first) && (!second || parseFloat(second) === 100) && parseFloat(first)) {
      p.raise = Math.round(parseFloat(first) * (p.size || 11) / 10) / 10;
      delete p.vertAlign;
    }
  }
  if (attr(tp, 'hyphenate')) p.hyphenate = attr(tp, 'hyphenate') === 'true';
  return p;
}

function paraProps(pp) {
  const p = {};
  if (!pp) return p;
  const align = attr(pp, 'text-align');
  if (align) p.align = { start: 'left', left: 'left', center: 'center', end: 'right', right: 'right', justify: 'justify' }[align] || 'left';
  for (const [key, name] of [['before', 'margin-top'], ['after', 'margin-bottom'], ['indent', 'margin-left'], ['indentRight', 'margin-right'], ['firstLine', 'text-indent']]) {
    const v = attr(pp, name);
    if (v !== null && !v.endsWith('%')) {
      const pt = lengthPt(v);
      if (pt !== null) p[key] = pt;
    }
  }
  const lh = attr(pp, 'line-height');
  if (lh && lh !== 'normal') {
    if (lh.endsWith('%')) p.lineHeight = parseFloat(lh);
    else {
      const pt = lengthPt(lh);
      if (pt) p.lineExact = pt;
    }
  }
  const atLeast = attr(pp, 'line-height-at-least');
  if (atLeast && !p.lineExact && !p.lineHeight) {
    const pt = lengthPt(atLeast);
    if (pt) p.lineAtLeast = pt;
  }
  if (attr(pp, 'break-before') === 'page') p.pageBreakBefore = true;
  if (attr(pp, 'break-after') === 'page') p.pageBreakAfter = true;
  const bg = attr(pp, 'background-color');
  if (bg && bg !== 'transparent') p.background = color(bg);
  const contextual = attr(pp, 'contextual-spacing');
  if (contextual) p.contextual = contextual === 'true';
  const border = (side) => {
    const v = attr(pp, `border-${side}`) || attr(pp, 'border');
    return v && v !== 'none' && !/^0+(\.0+)?[a-z]*(\s|$)/.test(v.trim()) ? v : null;
  };
  const sides = ['top', 'bottom', 'left', 'right'].map(border);
  if (sides.some(Boolean)) {
    const [top, bottom, left, right] = sides;
    p.border = top && bottom && left && right ? 'box' : top && bottom ? 'top-bottom' : bottom ? 'bottom' : '';
    const c = /#[0-9a-f]{6}/i.exec(bottom || top || left || right);
    if (c) p.borderColor = c[0].toLowerCase();
    p.borders = {};
    for (const [i, side] of ['top', 'bottom', 'left', 'right'].entries()) {
      const v = sides[i];
      if (!v) continue;
      const width = lengthPt(/[\d.]+[a-z]+/.exec(v)?.[0] || '') || 0.75;
      const style = /double/.test(v) ? 'double' : /dotted/.test(v) ? 'dotted' : /dash/.test(v) ? 'dashed' : 'solid';
      const padding = lengthPt(attr(pp, `padding-${side}`) || attr(pp, 'padding') || '0pt') || 0;
      p.borders[side] = { style, width: Math.max(0.25, Math.min(12, width)), color: (/#[0-9a-f]{6}/i.exec(v)?.[0] || '#000000').toLowerCase(), space: Math.min(31, padding) };
    }
  }
  if (attr(pp, 'keep-with-next') === 'always') p.keepNext = true;
  if (attr(pp, 'keep-together') === 'always') p.keepLines = true;
  if (attr(pp, 'widows') === '0' || attr(pp, 'orphans') === '0') p.widowControl = false;
  if (/^rl/.test(attr(pp, 'writing-mode') || '')) p.rtl = true;
  const stops = children(child(pp, 'tab-stops'), 'tab-stop');
  if (stops.length) {
    p.tabs = [];
    for (const stop of stops) {
      const pos = lengthPt(attr(stop, 'position') || '');
      if (pos === null || pos < 0) continue;
      const type = attr(stop, 'type');
      const leader = attr(stop, 'leader-text') || (attr(stop, 'leader-style') && attr(stop, 'leader-style') !== 'none' ? '.' : '');
      p.tabs.push({ pos, align: type === 'center' ? 'center' : type === 'right' ? 'right' : type === 'char' ? 'decimal' : 'left', leader: { '.': 'dot', '-': 'hyphen', _: 'underscore' }[leader] || '' });
    }
  }
  const drop = child(pp, 'drop-cap');
  const lines = parseInt(attr(drop, 'lines') || '0', 10);
  if (lines > 1) p.dropCap = { mode: attr(drop, 'mode') === 'margin' ? 'margin' : 'drop', lines: Math.min(10, lines), gap: Math.max(0, Math.min(30, lengthPt(attr(drop, 'distance') || '0pt') || 0)) };
  return p;
}

function defined(o) {
  const out = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = v;
  return out;
}

// ---------------------------------------------------------------------------
// The reader
// ---------------------------------------------------------------------------

// Numbered headings from the outline style (null if no level has a number).
const OUTLINE_FORMATS = { 1: 'decimal', I: 'upper-roman', i: 'lower-roman', A: 'upper-alpha', a: 'lower-alpha' };
function outlineDefinition(style) {
  const levels = [];
  let any = false;
  for (const ls of style.children) {
    if (ls.localName !== 'outline-level-style') continue;
    const l = parseInt(attr(ls, 'level') || '0', 10) - 1;
    if (l < 0 || l >= MAX_LEVELS) continue;
    const format = OUTLINE_FORMATS[attr(ls, 'num-format') || ''];
    const shown = Math.max(1, Math.min(l + 1, parseInt(attr(ls, 'display-levels') || '1', 10) || 1));
    const numbers = Array.from({ length: shown }, (_, i) => `%${l + 2 - shown + i}`).join('.');
    const prefix = attr(ls, 'num-prefix') || '';
    const suffix = attr(ls, 'num-suffix') || '';
    if (format) any = true;
    const align = child(child(ls, 'list-level-properties'), 'list-level-label-alignment');
    const follow = { listtab: 'tab', space: 'space', nothing: 'nothing' }[attr(align, 'label-followed-by') || 'listtab'] || 'tab';
    levels[l] = cleanLevel({ format: format || 'none', text: format ? `${prefix}${numbers}${suffix}` : '', start: parseInt(attr(ls, 'start-value') || '1', 10) || 1,
      pos: 0, indent: 0, follow, restart: l }, l);
  }
  if (!any) return null;
  return Array.from({ length: MAX_LEVELS }, (_, l) => levels[l] || cleanLevel({ format: 'none', text: '', pos: 0, indent: 0, restart: l }, l));
}

class OdtReader {
  constructor(zip) {
    this.zip = zip;
    this.elements = 0;
    this.fonts = new Map();       // font face name -> family
    this.styles = new Map();      // `${family}:${name}` -> {family, name, display, parent, text, para, raw, listStyle, auto}
    this.listStyles = new Map();  // name -> Map(level -> {ordered, format, start, bullet, display})
    this.listCounters = new Map();
    this.styleMap = new Map();    // ODF paragraph style -> {tag, id}
    this.styleSet = new StyleSet();
    this.headingsTaken = new Set();
    this.noteFormats = defaultNoteFormats();
    this.pictures = 0;
    this.comments = [];           // {id, author, date, text, done, parent}
    this.commentNames = new Map(); // office:name -> comment
    this.openComments = [];       // comments whose range is open
  }

  // An office:annotation in the main text: a comment (ranged up to office:annotation-end, else at
  // a point), or a reply to the annotation before it.
  annotation(node, out) {
    if (this.comments.length >= 10000) return;
    const text = children(node, 'p').map((p) => p.textContent.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')).join('\n');
    const comment = {
      id: this.comments.length + 1, author: child(node, 'creator')?.textContent || '', date: child(node, 'date')?.textContent || '',
      text, done: attr(node, 'resolved') === 'true', parent: 0,
    };
    if (comment.date && !/Z|[+-]\d\d:\d\d$/.test(comment.date)) comment.date += 'Z';
    const name = attr(node, 'name');
    const parentName = attr(node, 'parent-name');
    const previous = node.previousElementSibling;
    const parent = parentName ? this.commentNames.get(parentName)
      : !name && previous?.localName === 'annotation' ? this.commentNames.get(previous) : null;
    this.comments.push(comment);
    if (name) this.commentNames.set(name, comment);
    this.commentNames.set(node, comment);
    if (parent) {
      comment.parent = parent.parent || parent.id;
      return;
    }
    if (parentName) {
      // LibreOffice writes a reply before the comment it answers
      comment.pendingParent = parentName;
      return;
    }
    if (name) this.openComments.push(comment);
    else {
      const span = el('span');
      span.dataset.comment = String(comment.id);
      span.textContent = '\u200b';
      out.append(span);
    }
  }

  count() {
    if (++this.elements > MAX_ELEMENTS) throw err();
  }

  async read() {
    const content = parseXml(await this.zip.text('content.xml'));
    if (!content || content.localName !== 'document-content') throw err();
    const styles = parseXml(await this.zip.text('styles.xml'));
    for (const root of [styles, content]) {
      const decls = child(root, 'font-face-decls');
      for (const f of children(decls, 'font-face')) {
        this.fonts.set(attr(f, 'name'), (attr(f, 'font-family') || attr(f, 'name') || '').replace(/^['"]|['"]$/g, ''));
      }
    }
    if (styles) {
      this.readStyles(child(styles, 'styles'), false);
      this.readStyles(child(styles, 'automatic-styles'), true);
    }
    this.automatic = new Map();
    this.readStyles(child(content, 'automatic-styles'), true, this.automatic);
    this.makeStyleSet(styles);
    this.defaultLang = this.resolve('paragraph', 'Standard').text.lang || this.defaults?.paragraph?.text?.lang || '';

    const body = child(child(content, 'body'), 'text');
    if (!body) throw err();
    this.readChanges(child(body, 'tracked-changes'));
    const holder = el('div');
    await this.blocks(body, holder, 0, { main: true });

    for (const c of this.comments) {
      if (!c.pendingParent) continue;
      const parent = this.commentNames.get(c.pendingParent);
      c.parent = parent && parent !== c ? parent.parent || parent.id : 0;
      delete c.pendingParent;
    }
    const { page, hf } = await this.pageSetup(styles);
    if (this.headingNumbering) page.headingNumbering = this.headingNumbering;
    const clean = el('div');
    clean.append(sanitizeFragment(holder.innerHTML));
    // document properties (meta.xml)
    const meta = this.zip.has('meta.xml') ? parseXml(await this.zip.text('meta.xml')) : null;
    const text = (name) => meta?.getElementsByTagNameNS('*', name)[0]?.textContent || '';
    const keywords = meta ? [...meta.getElementsByTagNameNS('*', 'keyword')].map((k) => k.textContent.trim()).filter(Boolean).join(', ') : '';
    return {
      html: clean.innerHTML || '<p><br></p>', page, hf, styles: this.styleSet, noteFormats: this.noteFormats, extras: [],
      media: this.mediaStore || null,
      comments: this.comments, trackChanges: this.trackChanges, lang: this.defaultLang || '',
      properties: cleanProperties({ title: text('title'), author: text('initial-creator') || text('creator'), subject: text('subject'), keywords }),
    };
  }

  readStyles(root, auto, target = this.styles) {
    if (!root) return;
    for (const s of root.children) {
      if (s.localName === 'outline-style') {
        this.headingNumbering = outlineDefinition(s);
        continue;
      }
      if (s.localName === 'notes-configuration') {
        const kind = attr(s, 'note-class') === 'endnote' ? 'end' : 'foot';
        const f = NOTE_FORMATS[attr(s, 'num-format') || ''];
        if (f) this.noteFormats[kind] = f;
        const start = parseInt(attr(s, 'start-value') || '', 10);
        if (Number.isFinite(start)) this.noteFormats[`${kind}Start`] = start + 1;
        if (kind === 'foot' && attr(s, 'start-numbering-at')) this.noteFormats.footRestart = attr(s, 'start-numbering-at') === 'page' ? 'page' : 'continuous';
        // what ODF cannot say (Words' own attributes): footnotes below the text, endnotes per section
        const WS = 'urn:padoffice:wordspace:1.0';
        if (kind === 'foot' && s.getAttributeNS(WS, 'footnotes-position') === 'text') this.noteFormats.footPos = 'text';
        if (kind === 'end' && s.getAttributeNS(WS, 'endnotes-position') === 'section') this.noteFormats.endPos = 'section';
        Object.assign(this.noteFormats, cleanNoteFormats(this.noteFormats));
        continue;
      }
      const name = attr(s, 'name');
      if (!name) continue;
      if (s.localName === 'style') {
        const family = attr(s, 'family') || 'paragraph';
        target.set(`${family}:${name}`, {
          family, name, display: attr(s, 'display-name') || name, parent: attr(s, 'parent-style-name'),
          text: textProps(child(s, 'text-properties'), this.fonts), para: paraProps(child(s, 'paragraph-properties')),
          raw: s, listStyle: attr(s, 'list-style-name'), outline: parseInt(attr(s, 'default-outline-level') || '0', 10) || 0,
          masterPage: attr(s, 'master-page-name'), auto,
        });
      } else if (s.localName === 'list-style') {
        const levels = new Map();
        for (const l of s.children) {
          const level = Math.max(1, Math.min(10, parseInt(attr(l, 'level') || '1', 10))) - 1;
          // the position of the number and the text, and the format of the number
          const props = child(l, 'list-level-properties');
          const label = child(props, 'list-level-label-alignment');
          const tp = child(l, 'text-properties');
          const extra = {
            margin: lengthPt(attr(label, 'margin-left')), textIndent: lengthPt(attr(label, 'text-indent')),
            follow: { space: 'space', nothing: 'nothing' }[attr(label, 'label-followed-by')] || 'tab',
            align: { end: 'right', right: 'right', center: 'center' }[attr(props, 'text-align')] || 'left',
            font: attr(tp, 'font-family')?.replace(/["']/g, '') || attr(tp, 'font-name') || '',
            bold: attr(tp, 'font-weight') === 'bold', color: /^#[0-9a-f]{6}$/i.test(attr(tp, 'color') || '') ? attr(tp, 'color') : '',
            italic: attr(tp, 'font-style') === 'italic',
          };
          if (l.localName === 'list-level-style-number') {
            const format = attr(l, 'num-format') || '';
            levels.set(level, {
              ordered: format !== '', format: NUM_FORMATS[format] || 'decimal', start: parseInt(attr(l, 'start-value') || '1', 10) || 1,
              display: parseInt(attr(l, 'display-levels') || '1', 10) || 1,
              prefix: attr(l, 'num-prefix') || '', suffix: attr(l, 'num-suffix') ?? '', none: format === '', ...extra,
              restart: l.getAttributeNS('urn:padoffice:wordspace:1.0', 'restart'),
            });
          } else if (l.localName === 'list-level-style-bullet') {
            levels.set(level, { ordered: false, bullet: attr(l, 'bullet-char') || '•', ...extra });
          } else if (l.localName === 'list-level-style-image') {
            // a picture bullet: resolved to a data: URL in listPictures()
            levels.set(level, { ordered: false, bullet: '•', image: l, ...extra });
          } else {
            levels.set(level, { ordered: false, bullet: '•', ...extra });
          }
        }
        this.listStyles.set(name, levels);
      } else if (s.localName === 'page-layout') {
        target.set(`page-layout:${name}`, { family: 'page-layout', name, raw: s });
      }
    }
  }

  style(family, name) {
    if (!name) return null;
    return this.automatic?.get(`${family}:${name}`) || this.styles.get(`${family}:${name}`) || null;
  }

  // Properties of a style with its parents (and the default style of its family).
  resolve(family, name, depth = 0) {
    const s = this.style(family, name);
    if (!s || depth > 20) {
      const d = this.defaults?.[family] || { text: {}, para: {} };
      return { text: { ...d.text }, para: { ...d.para }, outline: 0, listStyle: null };
    }
    const base = this.resolve(family, s.parent, depth + 1);
    return {
      text: { ...base.text, ...defined(s.text) }, para: { ...base.para, ...defined(s.para) },
      outline: s.outline || base.outline, listStyle: s.listStyle || base.listStyle,
    };
  }

  // The named paragraph style of a paragraph (an automatic style points to its parent).
  namedStyle(name) {
    let s = this.style('paragraph', name);
    for (let i = 0; s && s.auto && i < 20; i++) s = s.parent ? this.styles.get(`paragraph:${s.parent}`) : null;
    return s;
  }

  makeStyleSet(stylesRoot) {
    // default styles (<style:default-style>)
    this.defaults = {};
    for (const d of children(child(stylesRoot, 'styles'), 'default-style')) {
      this.defaults[attr(d, 'family')] = { text: textProps(child(d, 'text-properties'), this.fonts), para: paraProps(child(d, 'paragraph-properties')) };
      if (attr(d, 'family') === 'paragraph' && this.defaults.paragraph.text.hyphenate) this.hyphenate = true;
    }
    const named = [...this.styles.values()].filter((s) => s.family === 'paragraph' && !s.auto);
    const normal = named.find((s) => s.name === 'Standard') || named.find((s) => !s.parent);
    this.normalName = normal?.name || null;
    if (normal) this.setStyle('normal', normal.name);
    // "Text body" is what LibreOffice uses for ordinary text; it is a normal paragraph here
    for (const s of named) {
      const level = headingLevel(s);
      if (level && !this.headingsTaken.has(level)) {
        this.headingsTaken.add(level);
        this.setStyle(`heading${level}`, s.name);
      }
    }
    // the built-in styles of LibreOffice and Word (Title, Quotations, Footnote, Strong Emphasis, ...)
    const taken = new Set();
    for (const s of this.styles.values()) {
      if (s.auto || (s.family !== 'paragraph' && s.family !== 'text') || this.styleMap.has(`${s.family}:${s.name}`) || this.styleMap.has(s.name)) continue;
      const ours = builtInIdOf(s.display) || builtInIdOf(s.name);
      if (!ours || ours === 'normal' || /^heading/.test(ours) || taken.has(ours)) continue;
      if ((builtInStyles().find((b) => b.id === ours).type === 'character') !== (s.family === 'text')) continue;
      taken.add(ours);
      this.setStyle(ours, s.name, s.family);
    }
  }

  // The Words character style of a named text style (null: none or one shown by its element).
  characterStyle(name) {
    const s = name && this.styles.get(`text:${name}`);
    if (!s) return null;
    if (!this.styleMap.has(`text:${name}`)) {
      if (this.styleSet.styles.length >= 200) return null;
      this.setStyle(/^WS_[A-Za-z0-9_-]+$/.test(name) && !this.styleSet.get(name.slice(3)) ? name.slice(3, 43) : `o-${name.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'style'}`, name, 'text');
    }
    const id = this.styleMap.get(`text:${name}`).id;
    return ['hyperlink', 'footnoteReference', 'endnoteReference'].includes(id) ? null : id;
  }

  setStyle(ourId, name, family = 'paragraph') {
    const r = this.resolve(family, name);
    const tp = r.text;
    const p = r.para;
    const s = this.style(family, name);
    const base = builtInStyles().find((b) => b.id === ourId) || blankStyle();
    const display = isBuiltIn(ourId) ? '' : (s?.display || ourId).slice(0, 64);
    const size = tp.size || (tp.sizePercent ? 11 * tp.sizePercent / 100 : family === 'text' ? 0 : 11);
    if (family === 'text') {
      this.styleSet.set(blankStyle({
        id: ourId, name: display, type: 'character', quick: base.quick, size: round(size, 1), after: 0, lineHeight: 100,
        family: tp.font || '', bold: !!tp.bold, italic: !!tp.italic, underline: !!tp.underline, color: tp.color || '',
        spacing: round(tp.spacing || 0, 2), smallCaps: !!tp.smallCaps, allCaps: !!tp.caps,
        shading: tp.background && tp.background !== 'transparent' ? tp.background : '',
        vertAlign: tp.vertAlign === 'super' || tp.vertAlign === 'sub' ? tp.vertAlign : '',
      }));
      this.styleMap.set(`text:${name}`, { tag: 'SPAN', id: ourId, name });
      return;
    }
    const style = {
      ...base,
      id: ourId,
      name: display,
      type: 'paragraph',
      headingLevel: /^heading\d$/.test(ourId) ? Number(ourId.slice(7)) : 0,
      family: tp.font || '', size: round(size, 1),
      bold: !!tp.bold, italic: !!tp.italic, underline: !!tp.underline,
      color: tp.color || '', align: p.align || 'left',
      before: round(p.before ?? 0, 1), after: round(p.after ?? 0, 1),
      lineHeight: p.lineHeight ? Math.round(p.lineHeight) : p.lineExact ? Math.round(p.lineExact / (size * SINGLE_LINE) * 100) : 100,
      indent: round(p.indent || 0, 1), firstLine: round(p.firstLine || 0, 1), right: round(p.indentRight || 0, 1),
      spacing: round(tp.spacing || 0, 2), smallCaps: !!tp.smallCaps, allCaps: !!tp.caps,
      border: p.border || '', borderColor: p.border ? p.borderColor || '' : '', shading: p.background || '', contextual: !!p.contextual,
    };
    this.styleSet.set(style);
    this.styleMap.set(name, { tag: style.headingLevel ? `H${style.headingLevel}` : 'P', id: ourId, name });
  }

  paragraphStyle(styleName, outlineLevel) {
    const named = this.namedStyle(styleName);
    const name = named?.name || this.normalName;
    if (outlineLevel) {
      const level = Math.min(6, outlineLevel);
      if (!this.headingsTaken.has(level) && name) {
        this.headingsTaken.add(level);
        this.setStyle(`heading${level}`, name);
      }
      return { tag: `H${level}`, id: `heading${level}`, name };
    }
    if (!name) return { tag: 'P', id: 'normal', name: null };
    if (this.styleMap.has(name)) {
      const mapped = this.styleMap.get(name);
      // the styles of notes, headers and footers apply there by themselves
      return ['footnoteText', 'endnoteText', 'header', 'footer'].includes(mapped.id) ? { tag: 'P', id: 'normal', name } : mapped;
    }
    const lower = (named?.display || name).toLowerCase();
    if (PLAIN_STYLES.has(lower) || PLAIN_STYLES.has(name.toLowerCase())) {
      const plain = { tag: 'P', id: 'normal', name };
      this.styleMap.set(name, plain);
      return plain;
    }
    // Words' own styles keep their id ("WS_custom1")
    const ourId = /^WS_[A-Za-z0-9_-]+$/.test(name) && !this.styleSet.get(name.slice(3)) ? name.slice(3, 43) : `o-${name.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'style'}`;
    if (this.styleSet.styles.length < 200) {
      this.setStyle(ourId, name);
      return this.styleMap.get(name);
    }
    return { tag: 'P', id: 'normal', name };
  }

  // ---- blocks -------------------------------------------------------------

  async blocks(container, out, depth, context) {
    if (depth > MAX_DEPTH) return;
    for (const node of container.children) {
      this.count();
      switch (node.localName) {
        case 'p': case 'h':
          for (const e of await this.paragraph(node, depth, context)) out.append(e);
          break;
        case 'list':
          await this.list(node, out, depth, context, 0, null);
          break;
        case 'table':
          if (node.namespaceURI?.includes('table')) {
            const table = await this.table(node, depth, context);
            if (table) out.append(table);
          }
          break;
        case 'section': case 'index-body': case 'deletion': case 'change-start':
          if (node.localName === 'deletion') break;
          if (node.localName === 'section' && depth === 0 && context.main) {
            // A section with text columns becomes a container (columns.js).
            const name = attr(node, 'style-name');
            const style = this.automatic.get(`section:${name}`) || this.styles.get(`section:${name}`);
            const props = style ? child(style.raw, 'section-properties') : null;
            const def = columnsFromOdt(child(props, 'columns'), (e, n) => attr(e, n));
            if (def) {
              def.balance = attr(props, 'dont-balance-text-columns') !== 'true';
              // endnotes collected at the end of the section
              if (children(props, 'notes-configuration').some((c) => attr(c, 'note-class') === 'endnote')) this.noteFormats.endPos = 'section';
              const div = el('div');
              div.className = 'ws-columns';
              div.dataset.columns = columnsToString(def);
              await this.blocks(node, div, 0, context);
              if (div.firstChild) out.append(div);
              break;
            }
          }
          await this.blocks(node, out, depth + 1, context);
          break;
        case 'table-of-content': case 'alphabetical-index': case 'illustration-index': case 'table-index':
        case 'object-index': case 'user-index': case 'bibliography':
          await this.blocks(child(node, 'index-body') || node, out, depth + 1, context);
          break;
        case 'tracked-changes':  // read before the text (readChanges)
        case 'soft-page-break':
        default:
          break;
      }
    }
  }

  async paragraph(node, depth, context, inList = false) {
    const styleName = attr(node, 'style-name');
    const isHeading = node.localName === 'h';
    let outline = 0;
    if (isHeading) {
      outline = parseInt(attr(node, 'outline-level') || '0', 10) || this.resolve('paragraph', styleName).outline || 1;
    }
    const st = this.paragraphStyle(styleName, isHeading && !inList ? outline : 0);
    if (this.firstMaster === undefined && !context.inNote) this.firstMaster = this.style('paragraph', styleName)?.masterPage || null;
    const element = el(inList ? 'p' : st.tag);
    if (isHeading && !inList && ['true', '1'].includes(attr(node, 'is-list-header'))) element.setAttribute('data-nonum', '');
    if (st.id !== 'normal' && !/^heading\d$/.test(st.id) && !(inList && st.id === 'listParagraph')) element.dataset.style = st.id;
    // direct formatting: the properties of the automatic style (and of named styles between it and the paragraph's style)
    const auto = this.style('paragraph', styleName);
    const direct = auto && auto.auto ? auto.para : {};
    const autoText = auto && auto.auto ? auto.text : {};
    const s = element.style;
    if (direct.align) s.textAlign = direct.align;
    if (direct.before !== undefined) s.marginTop = `${round(direct.before)}pt`;
    if (direct.after !== undefined) s.marginBottom = `${round(direct.after)}pt`;
    if (direct.lineHeight) s.lineHeight = String(round(direct.lineHeight * SINGLE_LINE / 100, 3));
    else if (direct.lineExact) s.lineHeight = `${round(direct.lineExact)}pt`;
    else if (direct.lineAtLeast) s.lineHeight = atLeastCss(direct.lineAtLeast);
    if (direct.indent !== undefined && !inList) s.marginLeft = `${round(direct.indent)}pt`;
    if (direct.firstLine !== undefined && !inList) s.textIndent = `${round(direct.firstLine)}pt`;
    if (direct.background) s.backgroundColor = direct.background;
    const resolved = this.resolve('paragraph', styleName);
    const named = auto && auto.auto ? {} : resolved.para || {};
    const pick = (key) => direct[key] ?? named[key];
    setParagraphOptions(element, {
      keepNext: pick('keepNext'), keepLines: pick('keepLines'), widowControl: pick('widowControl') === false ? false : undefined,
      rtl: pick('rtl'), noHyphen: (autoText.hyphenate ?? resolved.text?.hyphenate) === false && this.hyphenate ? true : undefined,
      borders: direct.borders && !st.id.startsWith('heading') ? direct.borders : undefined,
      tabs: direct.tabs?.length ? direct.tabs.map((x) => ({ ...x, pos: x.pos + (direct.indent || 0) })) : undefined,
      dropCap: direct.dropCap,
    });
    // the language of the paragraph, if it is not the document's
    const lang = autoText.lang || this.resolve('paragraph', styleName).text?.lang;
    if (lang && lang.toLowerCase() !== (this.defaultLang || '').toLowerCase()) element.setAttribute('lang', lang);
    for (const name of this.pendingBookmarks || []) addBookmark(element, name);
    this.pendingBookmarks = [];
    let target = element;
    const span = spanFor(autoText, {});
    if (span) {
      element.append(span);
      target = span;
    }
    const after = [];
    const boxes = [];
    await this.inline(node, target, element, depth, { ...context, after, boxes: depth === 0 && context.main && !inList ? boxes : null });
    this.wrapInsertions(element);
    if (!element.textContent && !element.querySelector('img, sup')) element.replaceChildren(el('br'));
    else if (element.lastChild?.nodeName === 'BR') element.append(el('br'));
    const out = [element];
    // a paragraph made only of a frame with a picture: the picture alone
    const pageBreak = direct.pageBreakBefore || (auto && !auto.auto && auto.para.pageBreakBefore);
    if (pageBreak && !inList && !context.inNote) {
      const hr = el('hr');
      hr.className = 'ws-page-break';
      out.unshift(hr);
    }
    if (direct.pageBreakAfter && !inList && !context.inNote) {
      const hr = el('hr');
      hr.className = 'ws-page-break';
      out.push(hr);
    }
    // text boxes anchored in the paragraph stand before it; a paragraph that only anchors them goes
    if (boxes.length) {
      if (!element.textContent && !element.querySelector('img, sup')) out.splice(out.indexOf(element), 1, ...boxes);
      else out.splice(out.indexOf(element), 0, ...boxes);
    }
    // the text of other text boxes in the paragraph follows it
    out.push(...after);
    return out;
  }

  // The text of a paragraph or span. "para" is the paragraph element (frames go there).
  async inline(container, out, para, depth, context) {
    if (depth > MAX_DEPTH + 16) return;
    for (const node of container.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        // white space is collapsed in ODF; <text:s> stands for extra spaces
        const text = node.data.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[ \t\r\n]+/g, ' ');
        if (!text) continue;
        if (context.main && this.openComments.length) {
          const span = el('span');
          span.dataset.comment = String(this.openComments[0].id);
          span.append(text);
          out.append(span);
        } else out.append(text);
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      this.count();
      switch (node.localName) {
        case 's': {
          const n = Math.max(1, Math.min(MAX_REPEAT, parseInt(attr(node, 'c') || '1', 10) || 1));
          // a normal space first when the text before does not end with one
          const before = para.textContent;
          const free = before && !/[ \u00a0]$/.test(before) && node.nextSibling;
          out.append(free ? ` ${'\u00a0'.repeat(n - 1)}` : '\u00a0'.repeat(n));
          break;
        }
        case 'tab': {
          const tab = el('span');
          tab.style.whiteSpace = 'pre';
          tab.textContent = '\t';
          out.append(tab);
          break;
        }
        case 'line-break':
          out.append(el('br'));
          break;
        case 'span': {
          const formula = node.getAttributeNS('urn:padoffice:wordspace:1.0', 'formula');
          if (formula) {
            const span = fieldSpan(formula, node.textContent.trim());
            if (span) {
              const nf = node.getAttributeNS('urn:padoffice:wordspace:1.0', 'number-format');
              if (nf) span.dataset.numberFormat = nf.slice(0, 20);
              out.append(span);
              break;
            }
          }
          const style = this.style('text', attr(node, 'style-name'));
          // a named text style (directly or as the parent of the automatic style) is a character style
          const namedText = style && !style.auto ? style.name : style?.parent || null;
          const charStyle = this.characterStyle(namedText);
          const props = !style ? {} : charStyle ? (style.auto ? style.text : {}) : this.resolve('text', style.name).text;
          let span = spanFor(props, {});
          if (charStyle) {
            span ||= el('span');
            span.dataset.style = charStyle;
          }
          // the language of the text, if it is not the paragraph's; "zxx": not checked
          const own = (para?.closest?.('[lang]')?.getAttribute('lang') || this.defaultLang || '').toLowerCase();
          if (props.noProof || (props.lang && props.lang.toLowerCase() !== own)) {
            span ||= el('span');
            if (props.noProof) span.setAttribute('spellcheck', 'false');
            else span.setAttribute('lang', props.lang);
          }
          if (span) {
            out.append(span);
            await this.inline(node, span, para, depth + 1, context);
          } else {
            await this.inline(node, out, para, depth + 1, context);
          }
          break;
        }
        case 'a': {
          const href = attr(node, 'href');
          if (href && !href.startsWith('../')) {
            const a = el('a');
            a.setAttribute('href', href);
            out.append(a);
            await this.inline(node, a, para, depth + 1, context);
          } else {
            await this.inline(node, out, para, depth + 1, context);
          }
          break;
        }
        case 'note': {
          if (context.inNote) break;
          const kind = attr(node, 'note-class') === 'endnote' ? 'end' : 'foot';
          const holder = el('div');
          await this.blocks(child(node, 'note-body') || node, holder, depth + 1, { inNote: true });
          out.append(createMark(kind, holder.innerHTML, (attr(child(node, 'note-citation'), 'label') || '').trim()));
          break;
        }
        case 'sequence': {
          // a caption number (Writer's numbering range): Figure, Table, Illustration, Drawing, ...
          const kind = seqKindOf(attr(node, 'name')) || (/^(illustration|drawing|zeichnung|abbildung)$/i.test(attr(node, 'name') || '') ? 'figure' : null);
          if (kind) {
            const format = { A: 'upper', a: 'lower', I: 'roman', i: 'lowerRoman' }[attr(node, 'num-format')] || '';
            const span = createSeq(kind, format);
            span.textContent = node.textContent.trim() || '1';
            out.append(span);
          } else {
            out.append(node.textContent);
          }
          break;
        }
        case 'page-number':
          out.append('{PAGE}');
          break;
        case 'page-count':
          out.append('{PAGES}');
          break;
        case 'custom-shape': case 'rect': case 'ellipse':
          // a drawing shape with paragraphs (how LibreOffice keeps the text boxes of Word)
          if ([...node.children].some((c) => c.localName === 'p' || c.localName === 'h' || c.localName === 'list')) await this.textBox(node, context);
          break;
        case 'frame': {
          const math = await this.formula(node);
          if (math) {
            out.append(math);
            break;
          }
          const img = await this.frame(node);
          if (img) out.append(img);
          else await this.textBox(node, context);
          break;
        }
        case 'bookmark': case 'bookmark-start': {
          const name = attr(node, 'name');
          if (name) addBookmark(para, name);
          break;
        }
        case 'formula': case 'object': break;
        case 'soft-page-break': case 'bookmark-end': case 'reference-mark':
        case 'annotation':
          if (context.main) this.annotation(node, out);
          break;
        case 'annotation-end': {
          const comment = this.commentNames.get(attr(node, 'name'));
          this.openComments = this.openComments.filter((c) => c !== comment);
          break;
        }
        case 'change': {
          // the place of deleted text (tracked changes)
          const c = this.changes?.get(attr(node, 'change-id'));
          if (c?.kind === 'del' && c.content && context.main) {
            const del = makeRevision('del', c.author, c.date);
            const paragraphs = children(c.content, 'p').concat(children(c.content, 'h'));
            for (const [i, p] of paragraphs.entries()) {
              if (i) del.append(' ');
              await this.inline(p, del, para, depth + 1, { ...context, main: false });
            }
            if (del.firstChild) out.append(del);
          }
          break;
        }
        case 'change-start': case 'change-end': {
          const c = this.changes?.get(attr(node, 'change-id'));
          if (c?.kind === 'ins') {
            const marker = el('span');
            marker.dataset[node.localName === 'change-start' ? 'revStart' : 'revEnd'] = attr(node, 'change-id');
            out.append(marker);
          }
          break;
        }
        case 'note-citation':
          break;
        case 'ruby':
          await this.inline(child(node, 'ruby-base') || node, out, para, depth + 1, context);
          break;
        default:
          // fields and other inline elements: their text (e.g. dates, chapter names)
          await this.inline(node, out, para, depth + 1, context);
          break;
      }
    }
  }

  // Tracked changes: id → {kind 'ins'|'del', author, date, content (the deleted paragraphs)}.
  readChanges(list) {
    this.changes = new Map();
    this.openInsertions = [];
    this.trackChanges = attr(list, 'track-changes') === 'true';
    for (const region of children(list, 'changed-region')) {
      const id = attr(region, 'id');
      const change = child(region, 'insertion') || child(region, 'deletion');
      if (!id || !change) continue;
      const info = child(change, 'change-info');
      const text = (name) => info?.getElementsByTagNameNS('*', name)[0]?.textContent || '';
      const date = text('date');
      this.changes.set(id, {
        kind: change.localName === 'insertion' ? 'ins' : 'del', author: text('creator'),
        date: date && !/Z$|[+-]\d\d:\d\d$/.test(date) ? `${date.replace(/\.\d+$/, '')}Z` : date, content: change,
      });
    }
  }

  // The text between <text:change-start> and <text:change-end> (markers from inline) becomes <ins>;
  // an insertion that goes on in the next paragraph continues there.
  wrapInsertions(element) {
    const wrap = (range, id) => {
      const c = this.changes?.get(id);
      const ins = makeRevision('ins', c?.author || '', c?.date || '');
      ins.append(range.extractContents());
      range.insertNode(ins);
      if (!ins.textContent && !ins.querySelector('img')) ins.remove();
    };
    this.openInsertions ||= [];
    for (const id of this.openInsertions) {
      const end = element.querySelector(`[data-rev-end="${CSS.escape(id)}"]`);
      const r = document.createRange();
      r.setStart(element, 0);
      if (end) r.setEndBefore(end);
      else r.setEnd(element, element.childNodes.length);
      wrap(r, id);
    }
    this.openInsertions = this.openInsertions.filter((id) => !element.querySelector(`[data-rev-end="${CSS.escape(id)}"]`));
    for (const start of [...element.querySelectorAll('[data-rev-start]')]) {
      const id = start.dataset.revStart;
      const end = element.querySelector(`[data-rev-end="${CSS.escape(id)}"]`);
      const r = document.createRange();
      r.setStartAfter(start);
      if (end) r.setEndBefore(end);
      else {
        r.setEnd(element, element.childNodes.length);
        this.openInsertions.push(id);
      }
      wrap(r, id);
    }
    for (const m of element.querySelectorAll('[data-rev-start], [data-rev-end]')) m.remove();
  }

  // A text box (draw:frame with draw:text-box) becomes a frame (textboxes.js) before the paragraph
  // that anchors it; in a list, a table, a note or another box its paragraphs follow the paragraph.
  async textBox(node, context) {
    const shape = node.localName !== 'frame';
    const box = shape ? node : child(node, 'text-box');
    if (!box || !context.after || context.inTextBox) return;
    const holder = el('div');
    await this.blocks(box, holder, 1, { ...context, inTextBox: true, after: null, boxes: null });
    if (!context.boxes) {
      context.after.push(...holder.childNodes);
      return;
    }
    const gs = this.style('graphic', attr(node, 'style-name'));
    const gp = child(gs?.raw, 'graphic-properties');
    const parent = gs?.raw && attr(gs.raw, 'parent-style-name') ? child(this.style('graphic', attr(gs.raw, 'parent-style-name'))?.raw, 'graphic-properties') : null;
    const get = (name) => attr(gp, name) ?? attr(parent, name);
    const px = (v) => {
      const p = lengthPt(v);
      return p && p > 0 && p < 4000 ? Math.round(p / PX_PT) : 0;
    };
    const props = { wrap: 'block', width: px(attr(node, 'width')) || DEFAULT_WIDTH, height: px(attr(node, 'height')), x: 0, y: 0, border: '#000000', fill: '' };
    const wrap = get('wrap');
    if (wrap === 'run-through') {
      props.wrap = get('run-through') === 'background' ? 'behind' : 'front';
      props.x = px(attr(node, 'x'));
      props.y = px(attr(node, 'y'));
    } else if (wrap && wrap !== 'none') {
      const pos = get('horizontal-pos');
      // at an offset from the left: on the side where it stands
      props.wrap = pos === 'right' || pos === 'outside' || (pos === 'from-left' || !pos) && px(attr(node, 'x')) > 200 || wrap === 'left' ? 'right' : 'left';
    }
    if (get('auto-grow-height') === 'true') props.height = 0;
    const border = get('border');
    if (border === 'none' || get('stroke') === 'none') props.border = '';
    else if (/#[0-9a-f]{6}/i.test(border || '')) props.border = /#[0-9a-f]{6}/i.exec(border)[0].toLowerCase();
    else if (get('stroke') === 'solid' && /^#[0-9a-f]{6}$/i.test(get('stroke-color') || '')) props.border = get('stroke-color').toLowerCase();
    else if (shape && get('stroke') !== 'solid') props.border = '';
    let fill = get('background-color') || (get('fill') === 'solid' ? get('fill-color') : '');
    if (get('fill') === 'none') fill = '';
    if (/^#[0-9a-f]{6}$/i.test(fill || '')) props.fill = fill.toLowerCase();
    const frame = createTextBox({ wrap: props.wrap, width: props.width });
    frame.replaceChildren(...holder.childNodes);
    if (!frame.firstChild) frame.append(el('p'));
    applyTextBoxProps(frame, props);
    context.boxes.push(frame);
  }

  // A formula object (draw:object with MathML, in "Object N/content.xml" or in the element) → a
  // formula (math.js). Returns null for other objects.
  async formula(node) {
    const object = child(node, 'object');
    if (!object) return null;
    let math = [...object.children].find((c) => c.localName === 'math');
    if (!math) {
      const href = (attr(object, 'href') || '').replace(/^\.\//, '').replace(/\/$/, '');
      if (!href || /^[a-z]+:/i.test(href) || href.includes('..')) return null;
      const name = this.zip.find(`${href}/content.xml`);
      if (name === null || this.zip.entries.get(name).size > 2_000_000) return null;
      const xml = new DOMParser().parseFromString(await this.zip.text(name), 'application/xml');
      if (xml.querySelector('parsererror')) return null;
      math = xml.documentElement.localName === 'math' ? xml.documentElement : xml.getElementsByTagNameNS('*', 'math')[0];
    }
    if (!math) return null;
    try {
      return mathFromTree(fromMathml(math), attr(math, 'display') === 'block');
    } catch {
      return null;
    }
  }

  async frame(node) {
    const image = child(node, 'image');
    const plugin = child(node, 'plugin');
    if (plugin) return this.mediaFrame(node, plugin, image);
    if (!image) {
      // a text box: its first picture, if any
      const box = child(node, 'text-box');
      const inner = box ? box.getElementsByTagNameNS('*', 'frame')[0] : null;
      return inner ? this.frame(inner) : null;
    }
    let bytes = null;
    let type = null;
    const href = attr(image, 'href');
    if (href && !/^[a-z]+:/i.test(href)) {
      const path = href.replace(/^\.\//, '');
      const ext = path.split('.').pop().toLowerCase();
      type = PICTURE_TYPES[ext];
      const name = this.zip.find(path);
      if (!type || name === null) return null;
      if (this.zip.entries.get(name).size > MAX_PICTURE) return null;
      bytes = await this.zip.read(name);
    } else {
      const data = child(image, 'binary-data');
      if (!data) return null;
      const text = data.textContent.replace(/\s+/g, '');
      if (text.length > MAX_PICTURE * 1.4) return null;
      try {
        bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
      } catch {
        return null;
      }
      type = bytes[0] === 0x89 ? 'image/png' : bytes[0] === 0xff ? 'image/jpeg' : bytes[0] === 0x47 ? 'image/gif' : null;
      if (!type) return null;
    }
    if (++this.pictures > 2000) return null;
    const img = el('img');
    img.setAttribute('src', `data:${type};base64,${base64(bytes)}`);
    const w = lengthPt(attr(node, 'width'));
    const h = lengthPt(attr(node, 'height'));
    if (w && w > 0 && w < 15000) img.setAttribute('width', String(Math.round(w / PX_PT)));
    if (h && h > 0 && h < 15000) img.setAttribute('height', String(Math.round(h / PX_PT)));
    const anchor = attr(node, 'anchor-type');
    const gs = this.style('graphic', attr(node, 'style-name'));
    const gp = child(gs?.raw, 'graphic-properties');
    if (anchor && anchor !== 'as-char') {
      const wrap = attr(gp, 'wrap');
      const hpos = attr(gp, 'horizontal-pos');
      if (wrap === 'none') {
        // top and bottom
        img.dataset.wrap = 'block';
        if (hpos === 'center' || hpos === 'right') img.dataset.align = hpos;
      } else if (wrap === 'run-through') {
        img.dataset.wrap = attr(gp, 'run-through') === 'background' ? 'behind' : 'front';
        img.dataset.offsetX = String(Math.round((lengthPt(attr(node, 'x')) || 0) / PX_PT));
        img.dataset.offsetY = String(Math.round((lengthPt(attr(node, 'y')) || 0) / PX_PT));
      } else if (wrap) {
        img.dataset.wrap = hpos === 'right' || wrap === 'left' ? 'right' : 'left';
      }
    }
    // the frame's border and shadow
    const border = attr(gp, 'border');
    const bm = border && /^([\d.]+)(pt|cm|mm|in|px)\s+(solid|double|dotted|dashed)\s+(#[0-9a-f]{6})$/i.exec(border.trim());
    if (bm) img.style.border = `${Math.max(1, Math.round(lengthPt(bm[1] + bm[2]) / PX_PT))}px ${bm[3]} ${bm[4]}`;
    const shadow = attr(gp, 'shadow');
    if (shadow && shadow !== 'none') img.style.boxShadow = '4px 4px 8px rgba(0, 0, 0, 0.4)';
    const title = child(node, 'desc') || child(node, 'title');
    if (title?.textContent) img.setAttribute('alt', title.textContent.slice(0, 2000));
    return img;
  }

  // Audio or video (LibreOffice: draw:plugin, the poster as draw:image after it): the file goes into
  // the media of the document, an https address becomes an online video.
  async mediaFrame(node, plugin, image) {
    const href = attr(plugin, 'href') || '';
    const WS = 'urn:padoffice:wordspace:1.0';
    let item = null;
    let url = '';
    if (/^https:\/\//i.test(href)) {
      url = parseOnlineVideo(href)?.url || '';
    } else if (href && !/^[a-z]+:/i.test(href)) {
      const path = href.replace(/^\.\//, '');
      const name = this.zip.find(path);
      if (name !== null && this.zip.entries.get(name).size <= MAX_MEDIA_SIZE) {
        const fileName = plugin.getAttributeNS(WS, 'media-name') || path.split('/').pop();
        item = { name: fileName.slice(0, 255), video: isVideoFile(fileName), data: await this.zip.read(name) };
      }
    }
    if (!item && !url) return image ? this.frame(this.withoutPlugin(node)) : null;
    let img = image ? await this.frame(this.withoutPlugin(node)) : null;
    if (!img) {
      const poster = item ? await posterOf(item) : onlinePoster(parseOnlineVideo(url));
      img = el('img');
      img.setAttribute('src', poster.src);
      const w = lengthPt(attr(node, 'width'));
      const h = lengthPt(attr(node, 'height'));
      img.setAttribute('width', String(Math.round(w > 0 && w < 15000 ? w / PX_PT : poster.width * 0.75)));
      img.setAttribute('height', String(Math.round(h > 0 && h < 15000 ? h / PX_PT : poster.height * 0.75)));
    }
    if (item) {
      this.mediaStore ||= new MediaStore();
      img.dataset.media = String(this.mediaStore.add(item));
    } else {
      img.dataset.mediaUrl = url;
    }
    const params = new Map(children(plugin, 'param').map((p) => [attr(p, 'name'), attr(p, 'value')]));
    const db = Number(params.get('VolumeDB'));
    setMediaOptions(img, {
      loop: plugin.getAttributeNS(WS, 'media-loop') === 'alternate' ? 'alternate' : params.get('Loop') === 'true' ? 'loop' : '',
      start: Number(plugin.getAttributeNS(WS, 'media-start')) || 0,
      end: Number(plugin.getAttributeNS(WS, 'media-end')) || 0,
      volume: Number.isFinite(db) && params.has('VolumeDB') ? Math.max(0, Math.min(100, Math.round(100 * 10 ** (db / 20)))) : 100,
      muted: params.get('Mute') === 'true',
    });
    return img;
  }

  // the frame without its plugin (to read the poster picture as any picture)
  withoutPlugin(node) {
    const copy = node.cloneNode(true);
    for (const p of [...copy.children].filter((c) => c.localName === 'plugin')) p.remove();
    return copy;
  }

  // ---- lists --------------------------------------------------------------

  // A list style as a list definition (lists.js).
  listDefinition(styleLevels) {
    return definitionToString(Array.from({ length: MAX_LEVELS }, (_, level) => {
      const info = styleLevels.get(level);
      const d = defaultLevel(level, !info || !info.ordered);
      if (!info) return d;
      const indent = info.margin ?? d.indent;
      const pos = info.textIndent !== null && info.textIndent !== undefined ? indent + info.textIndent : d.pos;
      const common = { start: info.start ?? 1, pos, indent, follow: info.follow, align: info.align, font: info.font, bold: info.bold,
        italic: info.italic, color: info.color };
      if (!info.ordered && !info.none) return cleanLevel({ ...d, ...common, format: 'bullet', text: info.bullet, picture: info.picture || '' }, level);
      if (info.none) return cleanLevel({ ...d, ...common, format: 'none', text: `${info.prefix}${info.suffix}` }, level);
      const shown = Math.max(1, Math.min(level + 1, info.display || 1));
      const numbers = Array.from({ length: shown }, (_, i) => `%${level + 2 - shown + i}`).join('.');
      const restart = info.restart !== null && info.restart !== undefined && info.restart !== '' ? Number(info.restart) : level;
      return cleanLevel({ ...d, ...common, format: info.format, text: `${info.prefix}${numbers}${info.suffix}`, legal: false, restart }, level);
    }));
  }

  // The pictures of the picture bullets of a list style (once).
  async listPictures(levels) {
    for (const info of levels.values()) {
      if (!info.image || info.picture !== undefined) continue;
      info.picture = '';
      const href = attr(info.image, 'href');
      let bytes = null;
      try {
        if (href && !/^[a-z]+:/i.test(href)) {
          const name = this.zip.find(href.replace(/^\.\//, ''));
          if (name !== null && this.zip.entries.get(name).size <= 140000) bytes = await this.zip.read(name);
        } else {
          const data = child(info.image, 'binary-data');
          const text = data ? data.textContent.replace(/\s+/g, '') : '';
          if (text && text.length <= 190000) bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
        }
      } catch {
        bytes = null;
      }
      if (!bytes) continue;
      const type = bytes[0] === 0x89 ? 'image/png' : bytes[0] === 0xff ? 'image/jpeg' : bytes[0] === 0x47 ? 'image/gif' : null;
      if (type) info.picture = `data:${type};base64,${base64(bytes)}`;
    }
  }

  async list(node, out, depth, context, level, inherited) {
    if (depth > MAX_DEPTH || level > 9) return;
    const styleName = attr(node, 'style-name') || inherited || this.listStyleOfFirstParagraph(node);
    const info = this.listStyles.get(styleName)?.get(level) || { ordered: false, bullet: '•' };
    const list = el(info.ordered ? 'ol' : 'ul');
    if (level === 0 && this.listStyles.has(styleName)) {
      await this.listPictures(this.listStyles.get(styleName));
      list.dataset.list = this.listDefinition(this.listStyles.get(styleName));
      if (attr(node, 'continue-numbering') === 'true' || attr(node, 'continue-list')) list.setAttribute('data-continue', '');
    }
    if (info.ordered) {
      list.style.listStyleType = info.format;
      const key = `${styleName}:${level}`;
      const cont = attr(node, 'continue-numbering') === 'true' || attr(node, 'continue-list');
      const done = cont ? this.listCounters.get(key) || 0 : 0;
      const start = info.start + done;
      if (start !== 1) list.setAttribute('start', String(start));
      if (!cont) this.listCounters.set(key, 0);
      if (info.display > 1 && level > 0) list.classList.add('ml-legal');
    } else {
      const b = info.bullet;
      list.style.listStyleType = b === '◦' || b === 'o' || b === '○' ? 'circle' : b === '▪' || b === '■' || b === '' ? 'square' : 'disc';
      if (b === '–' || b === '-' || b === '—') list.className = 'dash';
    }
    for (const item of node.children) {
      this.count();
      if (item.localName !== 'list-item' && item.localName !== 'list-header') continue;
      const li = el('li');
      const startOverride = attr(item, 'start-value');
      if (startOverride && /^\d{1,5}$/.test(startOverride) && info.ordered) li.setAttribute('value', startOverride);
      for (const c of item.children) {
        if (c.localName === 'p' || c.localName === 'h') {
          const [p] = (await this.paragraph(c, depth + 1, context, true)).filter((e) => e.nodeName !== 'HR');
          if (!li.firstChild) {
            for (const prop of ['text-align', 'margin-top', 'margin-bottom', 'line-height']) {
              const v = p.style.getPropertyValue(prop);
              if (v) li.style.setProperty(prop, v);
            }
            if (p.dataset.style) li.dataset.style = p.dataset.style;
            if (p.dataset.bookmark) li.dataset.bookmark = p.dataset.bookmark;
            if (p.getAttribute('lang')) li.setAttribute('lang', p.getAttribute('lang'));
            while (p.firstChild) li.append(p.firstChild);
          } else {
            li.append(p);
          }
        } else if (c.localName === 'list') {
          if (!li.firstChild) li.append(el('br'));
          await this.list(c, li, depth + 1, context, level + 1, styleName);
        } else if (c.localName === 'table') {
          const table = await this.table(c, depth + 1, context);
          if (table) li.append(table);
        }
      }
      if (!li.firstChild) li.append(el('br'));
      list.append(li);
      if (info.ordered) {
        const key = `${styleName}:${level}`;
        this.listCounters.set(key, (this.listCounters.get(key) || 0) + 1);
      }
    }
    if (list.children.length) out.append(list);
  }

  listStyleOfFirstParagraph(node) {
    const p = node.getElementsByTagNameNS('*', 'p')[0] || node.getElementsByTagNameNS('*', 'h')[0];
    return p ? this.resolve('paragraph', attr(p, 'style-name')).listStyle : null;
  }

  // ---- tables -------------------------------------------------------------

  async table(node, depth, context) {
    if (depth > MAX_DEPTH) return null;
    const table = el('table');
    table.style.borderCollapse = 'collapse';
    const ts = this.style('table', attr(node, 'style-name'));
    const tp = child(ts?.raw, 'table-properties');
    const width = lengthPt(attr(tp, 'width'));
    const rel = attr(tp, 'rel-width');
    if (rel && rel.endsWith('%')) table.style.width = rel;
    else if (width) table.style.width = `${Math.round(width / PX_PT)}px`;
    if (attr(tp, 'align') === 'center') {
      table.style.marginLeft = 'auto';
      table.style.marginRight = 'auto';
    } else if (attr(tp, 'align') === 'right') {
      table.style.marginLeft = 'auto';
      table.style.marginRight = '0px';
    } else if (lengthPt(attr(tp, 'margin-left')) > 0) {
      table.style.marginLeft = `${Math.round(lengthPt(attr(tp, 'margin-left')) / PX_PT)}px`;
    }
    const title = child(node, 'title')?.textContent.trim();
    if (title) table.setAttribute('data-title', title.slice(0, 500));
    const WS = 'urn:padoffice:wordspace:1.0';
    const wsStyle = node.getAttributeNS(WS, 'table-style');
    if (/^[a-z]+(-[a-z]+)?$/.test(wsStyle || '')) {
      table.setAttribute('data-table-style', wsStyle);
      table.setAttribute('data-table-look', (node.getAttributeNS(WS, 'table-look') || '').replace(/[^a-zA-Z ]/g, '').slice(0, 100));
    }
    const columns = [];
    const rows = [];
    const collect = (parent, header) => {
      for (const c of parent.children) {
        if (c.localName === 'table-column') {
          const n = Math.min(MAX_REPEAT, parseInt(attr(c, 'number-columns-repeated') || '1', 10) || 1);
          const cs = this.style('table-column', attr(c, 'style-name'));
          const w = lengthPt(attr(child(cs?.raw, 'table-column-properties'), 'column-width'));
          for (let i = 0; i < n && columns.length < 1000; i++) columns.push(w ? w / PX_PT : 0);
        } else if (c.localName === 'table-columns' || c.localName === 'table-column-group') {
          collect(c, header);
        } else if (c.localName === 'table-header-rows') {
          collect(c, true);
        } else if (c.localName === 'table-rows' || c.localName === 'table-row-group') {
          collect(c, header);
        } else if (c.localName === 'table-row') {
          const n = Math.min(rows.length > 0 && !c.textContent.trim() ? 50 : MAX_REPEAT, parseInt(attr(c, 'number-rows-repeated') || '1', 10) || 1);
          for (let i = 0; i < n && rows.length < 10000; i++) rows.push({ node: c, header });
        }
      }
    };
    collect(node, false);
    if (!rows.length) return null;
    const thead = el('thead');
    const tbody = el('tbody');
    for (const { node: r, header } of rows) {
      this.count();
      const tr = el('tr');
      const rs = this.style('table-row', attr(r, 'style-name'));
      const rp = child(rs?.raw, 'table-row-properties');
      const h = lengthPt(attr(rp, 'row-height') || attr(rp, 'min-row-height'));
      if (h) tr.style.height = `${Math.round(h / PX_PT)}px`;
      if (attr(rp, 'keep-together') === 'always') tr.style.breakInside = 'avoid';
      let column = 0;
      for (const c of r.children) {
        if (c.localName === 'covered-table-cell') {
          column += Math.min(MAX_REPEAT, parseInt(attr(c, 'number-columns-repeated') || '1', 10) || 1);
          continue;
        }
        if (c.localName !== 'table-cell') continue;
        const repeat = Math.min(c.children.length ? 1 : 64, parseInt(attr(c, 'number-columns-repeated') || '1', 10) || 1);
        for (let i = 0; i < repeat; i++) {
          const td = el('td');
          const colSpan = Math.max(1, Math.min(1000, parseInt(attr(c, 'number-columns-spanned') || '1', 10) || 1));
          const rowSpan = Math.max(1, Math.min(10000, parseInt(attr(c, 'number-rows-spanned') || '1', 10) || 1));
          if (colSpan > 1) td.colSpan = colSpan;
          if (rowSpan > 1) td.rowSpan = rowSpan;
          this.cellStyle(td, this.style('table-cell', attr(c, 'style-name')));
          const w = columns.slice(column, column + colSpan).reduce((a, b) => a + b, 0);
          if (w > 0) td.style.width = `${Math.round(w)}px`;
          await this.blocks(c, td, depth + 1, context);
          if (!td.firstChild) td.append(el('p'));
          tr.append(td);
          column += colSpan;
        }
      }
      (header && !tbody.rows.length ? thead : tbody).append(tr);
    }
    if (thead.rows.length) table.append(thead);
    table.append(tbody);
    return table;
  }

  cellStyle(td, style) {
    const cp = child(style?.raw, 'table-cell-properties');
    const s = td.style;
    if (!cp) {
      s.border = 'none';
      return;
    }
    const bg = attr(cp, 'background-color');
    if (bg && bg !== 'transparent' && color(bg)) s.backgroundColor = color(bg);
    // cell margins other than the default (left and right)
    const left = attr(cp, 'padding-left');
    if (left) {
      const px = Math.round(lengthPt(left) / 0.75);
      if (Number.isFinite(px) && px >= 0 && px <= 100) {
        s.paddingLeft = `${px}px`;
        s.paddingRight = `${Math.round((lengthPt(attr(cp, 'padding-right') || left) || 0) / 0.75)}px`;
      }
    }
    const mode = attr(cp, 'writing-mode');
    if (mode === 'tb-rl' || mode === 'tb') td.dataset.textDir = 'down';
    else if (mode === 'bt-lr') td.dataset.textDir = 'up';
    const va = attr(cp, 'vertical-align');
    if (va === 'middle') s.verticalAlign = 'middle';
    else if (va === 'bottom') s.verticalAlign = 'bottom';
    const all = attr(cp, 'border');
    for (const side of ['top', 'right', 'bottom', 'left']) {
      const v = attr(cp, `border-${side}`) || all;
      s.setProperty(`border-${side}`, cssBorder(v));
    }
  }

  // ---- page setup, headers and footers ------------------------------------

  async pageSetup(stylesRoot) {
    const page = defaultPage();
    const hf = defaultHeaderFooter();
    const masters = children(child(stylesRoot, 'master-styles'), 'master-page');
    // the master page of the first paragraph, else "Standard", else the first
    const master = masters.find((m) => attr(m, 'name') === this.firstMaster) || masters.find((m) => attr(m, 'name') === 'Standard') || masters[0];
    if (!master) return { page, hf };
    const layout = this.styles.get(`page-layout:${attr(master, 'page-layout-name')}`)?.raw;
    const lp = child(layout, 'page-layout-properties');
    const sep = child(lp, 'footnote-sep');
    if (sep) {
      const f = this.noteFormats;
      const width = lengthPt(attr(sep, 'width'));
      if (width !== null && width !== undefined) f.ruleWidth = attr(sep, 'line-style') === 'none' ? 0 : width;
      if (attr(sep, 'rel-width')) f.ruleLength = parseFloat(attr(sep, 'rel-width'));
      if (attr(sep, 'color')) f.ruleColor = attr(sep, 'color');
      Object.assign(f, cleanNoteFormats(f));
    }
    if (lp) {
      const w = lengthPt(attr(lp, 'page-width'));
      const h = lengthPt(attr(lp, 'page-height'));
      const mm = (pt) => Math.round(pt * 25.4 / 72 * 10) / 10;
      if (w && h) {
        const [wm, hm] = [mm(w), mm(h)];
        page.orientation = attr(lp, 'print-orientation') === 'landscape' || wm > hm ? 'landscape' : 'portrait';
        const [a, b] = wm < hm ? [wm, hm] : [hm, wm];
        const known = Object.entries(PAPER_SIZES).find(([, [pw, ph]]) => Math.abs(pw - a) < 1.5 && Math.abs(ph - b) < 1.5);
        if (known) page.size = known[0];
        else {
          page.size = 'Custom';
          page.width = wm;
          page.height = hm;
        }
      }
      const margins = {};
      for (const side of ['top', 'bottom', 'left', 'right']) {
        const v = lengthPt(attr(lp, `margin-${side}`));
        if (v !== null) margins[side] = v * 25.4 / 72;
      }
      // the header and footer are inside the margins in ODF: the text starts below them
      for (const [part, side] of [['header-style', 'top'], ['footer-style', 'bottom']]) {
        const hp = child(child(layout, part), 'header-footer-properties');
        if (hp && margins[side] !== undefined && master.getElementsByTagNameNS('*', side === 'top' ? 'header' : 'footer').length) {
          const height = lengthPt(attr(hp, 'min-height')) || 0;
          const gap = lengthPt(attr(hp, side === 'top' ? 'margin-bottom' : 'margin-top')) || 0;
          margins[side] += (height + gap) * 25.4 / 72;
        }
      }
      for (const [side, v] of Object.entries(margins)) page.margins[side] = Math.max(0, Math.min(200, Math.round(v * 10) / 10));
      // the gutter (LibreOffice: loext:margin-gutter on the left; Words: ws:gutter-top in the top margin)
      const gutterLeft = lengthPt(attr(lp, 'margin-gutter') || '') || 0;
      const gutterTop = lengthPt(attr(lp, 'gutter-top') || '') || 0;
      if (gutterTop > 0) {
        page.gutter = Math.min(100, Math.round(gutterTop * 25.4 / 72 * 10) / 10);
        page.gutterPos = 'top';
        page.margins.top = Math.max(0, Math.round((page.margins.top - page.gutter) * 10) / 10);
      } else if (gutterLeft > 0) {
        page.gutter = Math.min(100, Math.round(gutterLeft * 25.4 / 72 * 10) / 10);
      }
      const fmt = PAGE_FORMATS[attr(lp, 'num-format') || ''];
      if (fmt) hf.numberFormat = fmt;
      if (this.hyphenate) page.hyphenate = true;
      // page colour and page border (the margin is the border's distance from the edge, the
      // padding its distance to the text)
      const bg = attr(lp, 'background-color');
      if (bg && bg !== 'transparent' && color(bg) && color(bg) !== '#ffffff') page.color = color(bg);
      const markText = attr(lp, 'watermark-text');
      if (markText) {
        const markColor = attr(lp, 'watermark-color');
        page.watermark = { text: markText.slice(0, 200), font: (attr(lp, 'watermark-font') || '').slice(0, 100),
          color: /^#[0-9a-f]{6}$/i.test(markColor || '') ? markColor.toLowerCase() : '#c0c0c0',
          layout: attr(lp, 'watermark-layout') === 'horizontal' ? 'horizontal' : 'diagonal', semitransparent: attr(lp, 'watermark-opaque') !== 'true' };
      }
      const border = attr(lp, 'border') || attr(lp, 'border-top');
      if (border && border !== 'none' && !/^0+(\.0+)?[a-z]*(\s|$)/.test(border.trim())) {
        const left = lengthPt(attr(lp, 'margin-left') || '0pt') || 0;
        for (const side of ['top', 'bottom', 'left', 'right']) {
          const pad = lengthPt(attr(lp, `padding-${side}`) || attr(lp, 'padding') || '0pt') || 0;
          if (pad && page.margins[side] !== undefined) page.margins[side] = Math.min(200, Math.round((page.margins[side] + pad * 25.4 / 72) * 10) / 10);
        }
        page.border = {
          style: /double/.test(border) ? 'double' : /dotted/.test(border) ? 'dotted' : /dash/.test(border) ? 'dashed' : 'solid',
          width: Math.max(0.25, Math.min(6, lengthPt(/[\d.]+[a-z]+/.exec(border)?.[0] || '') || 1)),
          color: (/#[0-9a-f]{6}/i.exec(border)?.[0] || '#000000').toLowerCase(), offset: Math.max(0, Math.min(144, Math.round(left))),
        };
      }
    }
    for (const part of ['header', 'footer']) {
      for (const [element, kind] of [[part, 'primary'], [`${part}-first`, 'first'], [`${part}-left`, 'even']]) {
        const node = child(master, element);
        if (!node || attr(node, 'display') === 'false') continue;
        const holder = el('div');
        await this.blocks(node, holder, 1, { inNote: true });
        if (!holder.textContent.trim() && !holder.querySelector('img')) continue;
        hf[part][kind] = holder.innerHTML;
        if (kind === 'first') hf.differentFirstPage = true;
        if (kind === 'even') hf.differentOddEven = true;
      }
    }
    return { page, hf };
  }
}

// A CSS border from an ODF border ("0.5pt solid #000000", "none").
function cssBorder(v) {
  if (!v || v === 'none' || v === 'hidden') return 'none';
  const width = /([0-9.]+(?:pt|mm|cm|in|px))/.exec(v);
  const style = /(double|dotted|dashed|solid)/.exec(v);
  const c = /#[0-9a-fA-F]{6}/.exec(v);
  const pt = width ? lengthPt(width[1]) : 0.75;
  const px = Math.max(1, Math.round(pt / PX_PT));
  return `${style?.[1] === 'double' ? Math.max(3, px) : px}px ${style?.[1] || 'solid'} ${c ? c[0].toLowerCase() : '#000000'}`;
}

// A span with character properties (null if there are none).
function spanFor(p, base) {
  const span = el('span');
  const s = span.style;
  const differs = (key) => p[key] !== undefined && p[key] !== base[key];
  if (differs('bold')) s.fontWeight = p.bold ? 'bold' : 'normal';
  if (differs('italic')) s.fontStyle = p.italic ? 'italic' : 'normal';
  const deco = [];
  if (p.underline) deco.push('underline');
  if (p.strike) deco.push('line-through');
  if (deco.length) {
    s.textDecorationLine = deco.join(' ');
    if (p.underline) {
      if (p.ulStyle) s.textDecorationStyle = p.ulStyle;
      if (p.ulThick) s.textDecorationThickness = '0.14em';
      if (p.ulColor) s.textDecorationColor = p.ulColor;
    } else {
      if (p.dstrike) s.textDecorationStyle = 'double';
      if (p.thickStrike) s.textDecorationThickness = '0.14em';
    }
  } else if (p.underline === false || p.strike === false) s.textDecorationLine = 'none';
  if (differs('size')) s.fontSize = `${round(p.size, 1)}pt`;
  else if (p.sizePercent && p.sizePercent !== 100 && !p.vertAlign) s.fontSize = `${round(p.sizePercent / 100, 3)}em`;
  if (differs('font')) s.fontFamily = /[\s,]/.test(p.font) ? `"${p.font.replace(/"/g, '')}"` : p.font;
  if (p.color) s.color = p.color;
  if (p.background && p.background !== 'transparent') s.backgroundColor = p.background;
  if (p.vertAlign === 'super') s.verticalAlign = 'super';
  else if (p.vertAlign === 'sub') s.verticalAlign = 'sub';
  if (p.vertAlign === 'super' || p.vertAlign === 'sub') s.fontSize = s.fontSize || 'smaller';
  if (p.smallCaps) s.fontVariant = 'small-caps';
  if (p.caps) s.textTransform = 'uppercase';
  if (p.spacing) s.letterSpacing = `${round(p.spacing)}pt`;
  if (p.raise) s.verticalAlign = `${p.raise}pt`;
  const fx = fxFromFormat(p);
  if (fx.length) span.setAttribute('data-fx', fx.join(' '));
  return span.getAttribute('style') || fx.length ? span : null;
}

const HEADING_NAMES = /^(heading|überschrift|berschrift|titre|titolo|kop|título|titulo|encabezado)[\s_]*(?:_20_)?([1-6])$/i;

function headingLevel(s) {
  const m = HEADING_NAMES.exec(s.display.trim()) || HEADING_NAMES.exec(s.name.replace(/_20_/g, ' ').trim());
  return m ? Number(m[2]) : 0;
}

// Reads an .odt file. Returns {html, page, hf, styles, noteFormats, extras}.
export async function parseOdt(bytes) {
  let zip;
  try {
    zip = new ZipReader(bytes);
  } catch {
    throw err();
  }
  if (!zip.has('content.xml')) throw err();
  const manifest = await zip.text('META-INF/manifest.xml');
  if (manifest && /encryption-data/.test(manifest)) throw new FormatError(t('The OpenDocument file is damaged or uses unsupported features.'));
  const mimetype = zip.has('mimetype') ? (await zip.text('mimetype')).trim() : '';
  if (mimetype && !/opendocument\.text/.test(mimetype)) throw err();
  return new OdtReader(zip).read();
}
