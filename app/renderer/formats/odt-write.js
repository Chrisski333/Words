// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Writing OpenDocument texts (.odt). The document (Words' HTML) is walked block by block:
// paragraphs and headings with their styles, lists with list styles, tables with merged cells,
// pictures (as PNG in Pictures/), links, footnotes and endnotes. Direct formatting becomes
// automatic styles (P1, T1, ...); the paragraph styles become named styles in styles.xml. The
// master page carries the page layout and the headers and footers (page numbers as fields).

import { cellTextFormat } from '../tables.js';
import { SEQ_NAMES } from '../captions.js';
import { bakePictureStyle, pictureStyleOf } from '../images.js';
import { mediaOptions, mimeOf } from '../media.js';
import { isSection, odtSectionProps, parseColumns } from '../columns.js';
import { ZipWriter } from './zip.js';
import { imageToPngBase64, tableGrid, cssColorToHex, cleanProperties } from './txtp.js';
import { mergeFormat, points } from './docx-write.js';
import { dropCapOf, paragraphOptions } from '../formatting.js';
import { pageSizeMm } from '../pages.js';
import { sanitizeFragment } from '../sanitize.js';
import { definitionOf } from '../lists.js';
import { cleanNoteFormats, customMark, defaultNoteFormats, kindOf } from '../notes.js';
import { WORD_STYLE_NAMES, atLeastPoints, isBuiltIn } from '../styles.js';
import { isTextBox, textBoxProps } from '../textboxes.js';
import { isMath, toMathml, treeOf } from '../math.js';

const NS = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ' +
  'xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" ' +
  'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" ' +
  'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" ' +
  'xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" ' +
  'xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" ' +
  'xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:dc="http://purl.org/dc/elements/1.1/" ' +
  'xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" ' +
  'xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" ' +
  'xmlns:loext="urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0" ' +
  // Words' own attributes for what ODF cannot say (other programs ignore them)
  'xmlns:ws="urn:padoffice:wordspace:1.0" office:version="1.3"';
const MAX_DEPTH = 20;
const PX_PT = 0.75;
// style:num-format of the list formats (the names LibreOffice uses for the extra formats)
const LIST_FORMATS = {
  decimal: '1', 'decimal-leading-zero': '01, 02, 03, ...', 'decimal-zero3': '001, 002, 003, ...', 'decimal-zero4': '0001, 0002, 0003, ...',
  'lower-alpha': 'a', 'lower-latin': 'a', 'upper-alpha': 'A', 'upper-latin': 'A', 'lower-roman': 'i', 'upper-roman': 'I',
  ordinal: '1st', 'cardinal-text': 'One', 'ordinal-text': 'First', 'decimal-enclosed-circle': '①, ②, ③, ...', chicago: '*, †, ‡, §, **, ††, ...',
};
const NOTE_FORMATS = { arabic: '1', roman: 'I', lowerRoman: 'i', lower: 'a', upper: 'A', symbols: '1' };
const PAGE_FORMATS = { arabic: '1', roman: 'I', lowerRoman: 'i', lower: 'a', upper: 'A' };
const HEADER_GAP_MM = 2.5;
const HEADER_HEIGHT_MM = 5;

function esc(text) {
  return String(text).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function pt(v) {
  return `${Math.round(v * 100) / 100}pt`;
}

function mm(v) {
  return `${Math.round(v * 100) / 100}mm`;
}

// Text with ODF's white space rules: spaces after the first and leading spaces become <text:s/>.
// "state.space" is true at the start of a paragraph and after a space.
function odfText(text, fields, state = { space: false }) {
  let out = '';
  const parts = fields ? text.split(/(\{PAGE\}|\{PAGES\})/) : [text];
  for (const part of parts) {
    if (part === '{PAGE}') {
      out += '<text:page-number text:select-page="current">1</text:page-number>';
      continue;
    }
    if (part === '{PAGES}') {
      out += '<text:page-count>1</text:page-count>';
      continue;
    }
    if (!part) continue;
    let t = esc(part)
      .replace(/\t/g, '<text:tab/>')
      .replace(/\n/g, ' ')
      .replace(/ {2,}/g, (m) => ` <text:s text:c="${m.length - 1}"/>`);
    if (state.space) t = t.replace(/^ /, '<text:s/>');
    out += t;
    state.space = /[ \t\n]$/.test(part);
  }
  return out;
}

// The paragraph properties of a block element (only what it sets itself).
function blockProps(block) {
  const s = block.style;
  const p = {};
  if (s.textAlign) p.align = s.textAlign === 'right' || s.textAlign === 'end' ? 'end' : s.textAlign === 'center' ? 'center' : s.textAlign === 'justify' ? 'justify' : 'start';
  const before = points(s.marginTop);
  const after = points(s.marginBottom);
  if (before !== null) p.before = before;
  if (after !== null) p.after = after;
  if (s.lineHeight) {
    if (/^[\d.]+$/.test(s.lineHeight)) p.lineHeight = Math.round(parseFloat(s.lineHeight) / 1.2 * 100);
    else if (atLeastPoints(s.lineHeight)) p.lineAtLeast = atLeastPoints(s.lineHeight);
    else {
      const v = points(s.lineHeight);
      if (v) p.lineExact = v;
    }
  }
  const left = points(s.marginLeft);
  const right = points(s.marginRight);
  const first = points(s.textIndent);
  if (left) p.indent = left;
  if (right) p.indentRight = right;
  if (first) p.firstLine = first;
  const bg = cssColorToHex(s.backgroundColor);
  if (bg) p.background = bg;
  if (s.breakBefore === 'page') p.pageBreak = true;
  p.options = paragraphOptions(block);
  p.dropCap = dropCapOf(block);
  return p;
}

function paraPropsXml(p) {
  let a = '';
  if (p.align) a += ` fo:text-align="${p.align}"`;
  if (p.before !== undefined) a += ` fo:margin-top="${pt(p.before)}"`;
  if (p.after !== undefined) a += ` fo:margin-bottom="${pt(p.after)}"`;
  if (p.lineHeight) a += ` fo:line-height="${p.lineHeight}%"`;
  else if (p.lineExact) a += ` fo:line-height="${pt(p.lineExact)}"`;
  else if (p.lineAtLeast) a += ` style:line-height-at-least="${pt(p.lineAtLeast)}"`;
  if (p.indent !== undefined) a += ` fo:margin-left="${pt(p.indent)}"`;
  if (p.indentRight !== undefined) a += ` fo:margin-right="${pt(p.indentRight)}"`;
  if (p.firstLine !== undefined) a += ` fo:text-indent="${pt(p.firstLine)}"`;
  if (p.background) a += ` fo:background-color="${p.background}"`;
  if (p.border) {
    const line = `0.5pt solid ${p.borderColor || '#000000'}`;
    const sides = { bottom: ['bottom'], 'top-bottom': ['top', 'bottom'], box: ['top', 'right', 'bottom', 'left'] }[p.border] || [];
    for (const side of sides) a += ` fo:border-${side}="${line}" fo:padding-${side}="${side === 'top' || side === 'bottom' ? 10 : 4}pt"`;
  }
  if (p.contextual) a += ' style:contextual-spacing="true"';
  if (p.pageBreak) a += ' fo:break-before="page"';
  if (p.pageNumber) a += ` style:page-number="${p.pageNumber}"`;
  let inner = '';
  const o = p.options;
  if (o) {
    if (o.keepNext) a += ' fo:keep-with-next="always"';
    if (o.keepLines) a += ' fo:keep-together="always"';
    if (!o.widowControl) a += ' fo:widows="0" fo:orphans="0"';
    if (o.rtl) a += ' style:writing-mode="rl-tb"';
    for (const [side, b] of Object.entries(o.borders)) {
      a += ` fo:border-${side}="${pt(b.width)} ${b.style === 'dashed' ? 'dashed' : b.style === 'dotted' ? 'dotted' : b.style} ${b.color}" fo:padding-${side}="${pt(b.space)}"`;
    }
    if (o.tabs.length) {
      inner += `<style:tab-stops>${o.tabs.map((x) => `<style:tab-stop style:position="${pt(x.pos - (p.indent || 0))}"` +
        `${x.align === 'left' ? '' : ` style:type="${x.align === 'decimal' ? 'char' : x.align}"`}${x.align === 'decimal' ? ' style:char=","' : ''}` +
        `${x.leader ? ` style:leader-style="${x.leader === 'dot' ? 'dotted' : 'solid'}" style:leader-text="${{ dot: '.', hyphen: '-', underscore: '_' }[x.leader]}"` : ''}/>`).join('')}</style:tab-stops>`;
    }
  }
  // Writer has no drop cap in the margin: an own attribute keeps it
  if (p.dropCap) inner += `<style:drop-cap style:lines="${p.dropCap.lines}" style:length="1" style:distance="${pt(p.dropCap.gap)}"${p.dropCap.mode === 'margin' ? ' ws:mode="margin"' : ''}/>`;
  if (!a && !inner) return '';
  return inner ? `<style:paragraph-properties${a}>${inner}</style:paragraph-properties>` : `<style:paragraph-properties${a}/>`;
}

function textPropsXml(f, fonts) {
  let a = '';
  if (f.font) {
    fonts.add(f.font);
    a += ` style:font-name="${esc(f.font)}"`;
  }
  if (f.size) a += ` fo:font-size="${pt(f.size)}" style:font-size-asian="${pt(f.size)}" style:font-size-complex="${pt(f.size)}"`;
  if (f.bold !== undefined) {
    const w = f.bold ? 'bold' : 'normal';
    a += ` fo:font-weight="${w}" style:font-weight-asian="${w}" style:font-weight-complex="${w}"`;
  }
  if (f.italic !== undefined) {
    const s = f.italic ? 'italic' : 'normal';
    a += ` fo:font-style="${s}" style:font-style-asian="${s}" style:font-style-complex="${s}"`;
  }
  if (f.underline) {
    const kind = f.underline.replace(/Heavy$/, '');
    const style = { dotted: 'dotted', dash: 'dash', dashed: 'dash', wave: 'wave', wavy: 'wave' }[kind] || 'solid';
    const width = /Heavy$|^thick$/.test(f.underline) ? 'bold' : 'auto';
    a += ` style:text-underline-style="${style}" style:text-underline-width="${width}" style:text-underline-color="${f.underlineColor || 'font-color'}"`;
    if (f.underline === 'double') a += ' style:text-underline-type="double"';
  } else if (f.underline === null) {
    a += ' style:text-underline-style="none"';
  }
  if (f.strike) {
    a += ` style:text-line-through-style="solid" style:text-line-through-type="${f.dstrike ? 'double' : 'single'}"`;
    if (f.thickStrike) a += ' style:text-line-through-width="bold"';
  }
  if (f.color) a += ` fo:color="${f.color}"`;
  if (f.background) a += ` fo:background-color="${f.background}"`;
  if (f.vertAlign === 'superscript') a += ' style:text-position="super 58%"';
  else if (f.vertAlign === 'subscript') a += ' style:text-position="sub 58%"';
  if (f.smallCaps) a += ' fo:font-variant="small-caps"';
  if (f.caps) a += ' fo:text-transform="uppercase"';
  if (f.spacing) a += ` fo:letter-spacing="${pt(f.spacing)}"`;
  if (f.outline) a += ' style:text-outline="true"';
  if (f.emboss || f.engrave) a += ` style:font-relief="${f.emboss ? 'embossed' : 'engraved'}"`;
  else if (f.shadow) a += ' fo:text-shadow="1pt 1pt"';
  if (f.hidden) a += ' text:display="none"';
  if (f.charBorder) a += ' fo:border="0.5pt solid #000000" fo:padding="0.5pt"';
  if (f.emphasis) a += ` style:text-emphasize="${{ dot: 'dot below', circle: 'circle above', disc: 'disc above', accent: 'accent above' }[f.emphasis]}"`;
  if (f.raise && !f.vertAlign) a += ` style:text-position="${Math.round(f.raise / (f.size || 11) * 100)}% 100%"`;
  if (f.noHyphen) a += ' fo:hyphenate="false"';
  if (f.hyphenate) a += ' fo:hyphenate="true" fo:hyphenation-remain-char-count="2" fo:hyphenation-push-char-count="2"';
  if (f.noProof) a += ' fo:language="zxx" fo:country="none"';
  else if (f.lang) a += langAttrs(f.lang);
  return a ? `<style:text-properties${a}/>` : '';
}

// fo:language and fo:country of a language tag ("de-DE").
// The margins of the page layout; with a page border they are its distance from the page edge
// and the distance to the text is the border's padding (as LibreOffice).
function pageMargins(page, top, bottom) {
  const m = { top, bottom, left: page.margins.left, right: page.margins.right };
  // the gutter: LibreOffice keeps it as loext:margin-gutter (left); at the top it widens the margin
  const gutter = Math.max(0, Number(page.gutter) || 0);
  const gutterAttr = gutter && page.gutterPos !== 'top' ? ` loext:margin-gutter="${mm(gutter)}"` : '';
  if (gutter && page.gutterPos === 'top') m.top += gutter;
  return pageMarginsInner(page, m) + gutterAttr + (gutter && page.gutterPos === 'top' ? ` ws:gutter-top="${mm(gutter)}"` : '');
}

function pageMarginsInner(page, m) {
  const b = page.border;
  if (!b || !b.style || b.style === 'none') {
    return `fo:margin-top="${mm(m.top)}" fo:margin-bottom="${mm(m.bottom)}" fo:margin-left="${mm(m.left)}" fo:margin-right="${mm(m.right)}"`;
  }
  const off = (b.offset ?? 24) * 25.4 / 72;
  let a = '';
  for (const side of ['top', 'bottom', 'left', 'right']) {
    const edge = Math.min(off, m[side]);
    a += ` fo:margin-${side}="${mm(edge)}" fo:padding-${side}="${mm(Math.max(0, m[side] - edge))}"`;
  }
  const color = /^#[0-9a-f]{6}$/i.test(b.color || '') ? b.color : '#000000';
  return `${a.trim()} fo:border="${pt(b.width || 1)} ${b.style} ${color}"`;
}

function pageColor(page) {
  const m = page.watermark;
  // the text watermark: Writer has none (its watermark is a Fontwork shape); kept in own attributes
  const mark = m?.text ? ` ws:watermark-text="${esc(m.text)}"${m.font ? ` ws:watermark-font="${esc(m.font)}"` : ''}` +
    `${/^#[0-9a-f]{6}$/i.test(m.color || '') ? ` ws:watermark-color="${m.color}"` : ''}${m.layout === 'horizontal' ? ' ws:watermark-layout="horizontal"' : ''}` +
    `${m.semitransparent === false ? ' ws:watermark-opaque="true"' : ''}` : '';
  return (/^#[0-9a-f]{6}$/i.test(page.color || '') ? ` fo:background-color="${page.color}"` : '') + mark;
}

function langAttrs(lang) {
  const [language, country] = String(lang).split('-');
  if (!/^[a-zA-Z]{2,3}$/.test(language || '')) return '';
  return ` fo:language="${language.toLowerCase()}"${country && /^[a-zA-Z0-9]{2,3}$/.test(country) ? ` fo:country="${country.toUpperCase()}"` : ' fo:country="none"'}`;
}

// The names of the built-in styles in LibreOffice
const ODF_NAMES = {
  title: 'Title', subtitle: 'Subtitle', quote: 'Quotations', caption: 'Caption', footnoteText: 'Footnote', endnoteText: 'Endnote',
  header: 'Header', footer: 'Footer', hyperlink: 'Internet_20_link', footnoteReference: 'Footnote_20_anchor',
  endnoteReference: 'Endnote_20_anchor', strong: 'Strong_20_Emphasis', emphasis: 'Emphasis', listParagraph: 'List_20_Paragraph',
};
const ODF_DISPLAY = { quote: 'Quotations', footnoteText: 'Footnote', endnoteText: 'Endnote', header: 'Header', footer: 'Footer',
  hyperlink: 'Internet link', footnoteReference: 'Footnote anchor', endnoteReference: 'Endnote anchor', strong: 'Strong Emphasis' };

// Named style names (ODF writes spaces as "_20_").
export function styleName(id) {
  if (id === 'normal') return 'Standard';
  if (ODF_NAMES[id]) return ODF_NAMES[id];
  if (isBuiltIn(id)) return WORD_STYLE_NAMES[id].replace(/ /g, '_20_');
  if (/^heading[1-6]$/.test(id)) return `Heading_20_${id.slice(7)}`;
  const clean = id.replace(/[^A-Za-z0-9_-]/g, '');
  return (id.startsWith('o-') || id.startsWith('w-')) && clean.length > 2 ? clean.slice(2) : `WS_${clean}`;
}

// ---------------------------------------------------------------------------
// The writer
// ---------------------------------------------------------------------------

// Numbered headings: the outline style (prefix, number format of each level, the levels shown,
// suffix; the levels of a number are separated by dots in ODF).
const OUTLINE_FORMATS = { decimal: '1', 'upper-roman': 'I', 'lower-roman': 'i', 'upper-alpha': 'A', 'lower-alpha': 'a', none: '' };
function outlineStyle(levels) {
  let xml = '<text:outline-style style:name="Outline">';
  for (let l = 0; l < 10; l++) {
    const def = levels?.[Math.min(l, levels.length - 1)];
    if (!def || l >= levels.length) {
      xml += `<text:outline-level-style text:level="${l + 1}" style:num-format=""/>`;
      continue;
    }
    const first = def.text.search(/%[1-9]/);
    const placeholders = def.text.match(/%[1-9]/g) || [];
    const last = def.text.lastIndexOf(placeholders[placeholders.length - 1] || '');
    const prefix = first > 0 ? def.text.slice(0, first) : (first < 0 ? def.text : '');
    const suffix = placeholders.length ? def.text.slice(last + 2) : '';
    const format = placeholders.length ? OUTLINE_FORMATS[def.format] ?? '1' : '';
    const follow = def.follow === 'tab' ? 'listtab' : def.follow === 'space' ? 'space' : 'nothing';
    xml += `<text:outline-level-style text:level="${l + 1}" style:num-format="${format}"${prefix ? ` style:num-prefix="${esc(prefix)}"` : ''}` +
      `${suffix ? ` style:num-suffix="${esc(suffix)}"` : ''}${placeholders.length > 1 ? ` text:display-levels="${placeholders.length}"` : ''}` +
      `${def.start !== 1 ? ` text:start-value="${def.start}"` : ''}><style:list-level-properties text:list-level-position-and-space-mode="label-alignment">` +
      `<style:list-level-label-alignment text:label-followed-by="${follow}"${follow === 'listtab' ? ' text:list-tab-stop-position="0.762cm"' : ''} fo:text-indent="0cm" fo:margin-left="0cm"/>` +
      '</style:list-level-properties></text:outline-level-style>';
  }
  return xml + '</text:outline-style>';
}

// The separator line above the footnotes (style:footnote-sep of the page layout).
function footnoteSep(formats) {
  const f = cleanNoteFormats(formats);
  return `<style:footnote-sep style:width="${(f.ruleWidth / 72 * 2.54).toFixed(4)}cm" style:distance-before-sep="0.101cm" style:distance-after-sep="0.101cm" ` +
    `style:line-style="${f.ruleWidth > 0 && f.ruleLength > 0 ? 'solid' : 'none'}" style:adjustment="left" style:rel-width="${f.ruleLength}%" style:color="${f.ruleColor}"/>`;
}

class OdtWriter {
  constructor(doc) {
    this.doc = doc;
    this.lang = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(doc.lang || '') ? doc.lang : 'de-DE';
    this.fonts = new Set();
    this.changes = [];       // <text:changed-region> of tracked changes
    this.sequences = new Set();  // the sequences of caption numbers (Figure, Table, Equation)
    this.sequenceCount = 0;
    this.media = [];
    this.mediaCount = 0;
    this.formulas = [];  // formula objects: {name, xml}
    this.pictureCount = 0;
    this.tableCount = 0;
    this.noteCount = 0;
    this.scopes = {
      content: { autos: new Map(), xml: [], prefix: '' },
      styles: { autos: new Map(), xml: [], prefix: 'M' },
    };
    this.scope = this.scopes.styles;
    this.firstParagraph = false;
    this.comments = new Map();      // id -> comment with .replies
    this.commentLast = new Map();   // id -> last marked element
    this.commentStarted = new Set();
    this.body = null;
  }

  prepareComments(holder) {
    this.body = holder;
    const list = this.doc.comments || [];
    for (const c of list) if (!c.parent) this.comments.set(Number(c.id), { ...c, replies: [] });
    for (const c of list) if (c.parent) this.comments.get(Number(c.parent))?.replies.push(c);
    for (const span of holder.querySelectorAll('[data-comment]')) {
      const id = Number(span.dataset.comment);
      if (this.comments.has(id)) this.commentLast.set(id, span);
    }
  }

  annotation(c, name, parentName) {
    const paragraphs = String(c.text || '').split('\n').map((line) => `<text:p>${odfText(line, false, { space: true })}</text:p>`).join('');
    return `<office:annotation${name ? ` office:name="${name}"` : ''}${parentName ? ` loext:parent-name="${parentName}"` : ''}` +
      `${c.done ? ' loext:resolved="true"' : ''}><dc:creator>${esc(c.author || '')}</dc:creator>` +
      `${c.date ? `<dc:date>${esc(c.date.replace(/Z$/, ''))}</dc:date>` : ''}${paragraphs}</office:annotation>`;
  }

  // An automatic style: the same properties give the same name.
  auto(family, prefix, inner, attrs = '') {
    const key = `${family}|${attrs}|${inner}`;
    const scope = this.scope;
    if (scope.autos.has(key)) return scope.autos.get(key);
    const name = `${scope.prefix}${prefix}${scope.autos.size + 1}`;
    scope.autos.set(key, name);
    scope.xml.push(`<style:style style:name="${name}" style:family="${family}"${attrs}>${inner}</style:style>`);
    return name;
  }

  // ---- blocks -------------------------------------------------------------

  async blocks(container, depth, context) {
    if (depth > MAX_DEPTH) return '';
    let out = '';
    let pendingBreak = false;
    for (const node of container.children) {
      const tag = node.nodeName;
      if (tag === 'HR') {
        if (node.classList.contains('ws-page-break') && !context.inNote) pendingBreak = true;
        continue;
      }
      if (isSection(node) && depth === 0 && !context.inNote) {
        // A section with text columns.
        const def = parseColumns(node.dataset.columns);
        const style = this.auto('section', 'Sect', odtSectionProps(def, cleanNoteFormats(this.doc.noteFormats || {}).endPos === 'section'));
        this.sectionCount = (this.sectionCount || 0) + 1;
        out += `<text:section text:style-name="${style}" text:name="Section${this.sectionCount}">` +
          `${await this.blocks(node, 0, context)}</text:section>`;
      } else if (tag === 'UL' || tag === 'OL') {
        out += await this.list(node, depth, context, pendingBreak);
      } else if (tag === 'TABLE') {
        out += await this.table(node, depth, context, pendingBreak);
      } else if (isTextBox(node)) {
        out += await this.textBox(node, depth, context, pendingBreak);
      } else if (/^(P|H[1-6]|PRE|BLOCKQUOTE|DIV)$/.test(tag)) {
        out += await this.paragraph(node, context, { pageBreak: pendingBreak, inCell: context.inCell });
      } else {
        continue;
      }
      pendingBreak = false;
    }
    if (pendingBreak) out += `<text:p text:style-name="${this.auto('paragraph', 'P', '<style:paragraph-properties fo:break-before="page"/>', ' style:parent-style-name="Standard"')}"/>`;
    return out;
  }

  // Bookmarks of a block (data-bookmark), as targets of internal links.
  bookmarks(block) {
    const own = block.dataset?.bookmark ? block : block.nodeName === 'P' && block.parentElement?.nodeName === 'LI' && !block.previousElementSibling ? block.parentElement : null;
    return (own?.dataset.bookmark || '').split(' ').filter(Boolean).map((n) => `<text:bookmark text:name="${esc(n)}"/>`).join('');
  }

  paragraphStyle(block, extra = {}) {
    let id = 'normal';
    if (/^H[1-6]$/.test(block.nodeName)) id = `heading${block.nodeName[1]}`;
    else if (block.dataset.style && (this.doc.styles.get(block.dataset.style))) id = block.dataset.style;
    if (extra.styleId) id = extra.styleId;
    const named = extra.namedStyle || styleName(id);
    const props = { ...blockProps(block), ...(extra.pageBreak ? { pageBreak: true } : {}) };
    if (extra.inList) {
      delete props.indent;
      delete props.firstLine;
    }
    // list items and table cells have no spacing of their own in Words
    if ((extra.inList || extra.inCell) && id === 'normal') {
      if (props.before === undefined) props.before = 0;
      if (props.after === undefined) props.after = 0;
    }
    let attrs = ` style:parent-style-name="${named}"`;
    if (this.firstParagraph) {
      this.firstParagraph = false;
      attrs += ' style:master-page-name="Standard"';
      if (this.doc.hf.firstNumber !== 1) props.pageNumber = this.doc.hf.firstNumber;
    }
    let inner = paraPropsXml(props);
    // the language of the paragraph, if it is not the document's; no hyphenation
    const lang = block.closest?.('[lang]')?.getAttribute('lang');
    let text = lang && lang !== this.lang ? langAttrs(lang) : '';
    if (props.options?.noHyphen && this.doc.page.hyphenate) text += ' fo:hyphenate="false"';
    if (text) inner += `<style:text-properties${text}/>`;
    const name = inner || attrs.includes('master-page') ? this.auto('paragraph', 'P', inner, attrs) : named;
    return { name, id };
  }

  async paragraph(block, context, extra = {}) {
    const { name, id } = this.paragraphStyle(block, extra);
    const runs = this.bookmarks(block) + await this.inline(block, {}, { ...context, space: { space: true } }, 0);
    const level = /^heading([1-6])$/.exec(id);
    const unnumbered = this.doc.page?.headingNumbering && block.hasAttribute('data-nonum') ? ' text:is-list-header="true"' : '';
    if (level && !extra.inList) return `<text:h text:style-name="${name}" text:outline-level="${level[1]}"${unnumbered}>${runs}</text:h>`;
    return `<text:p text:style-name="${name}">${runs}</text:p>`;
  }

  // The text of a block; "format" is the inherited character format.
  async inline(node, format, context, depth) {
    if (depth > 40) return '';
    let out = '';
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        const text = child.data.replace(/\u200b/g, '');
        if (!text) continue;
        const props = textPropsXml(format, this.fonts);
        const body = odfText(text, context.fields, context.space || { space: false });
        out += props ? `<text:span text:style-name="${this.auto('text', 'T', props)}">${body}</text:span>` : body;
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = child.nodeName;
      if (tag === 'UL' || tag === 'OL' || tag === 'TABLE') continue;
      if (tag === 'BR') {
        if (child.nextSibling) out += '<text:line-break/>';
        continue;
      }
      if (tag === 'IMG') {
        out += await this.picture(child);
        if (context.space) context.space.space = false;
        continue;
      }
      if (isMath(child)) {
        out += this.formula(child);
        if (context.space) context.space.space = false;
        continue;
      }
      if (tag === 'SUP' && child.classList.contains('ws-note')) {
        if (!context.inNote) out += await this.note(child);
        if (context.space) context.space.space = false;
        continue;
      }
      if (tag === 'SPAN' && child.dataset.seq && SEQ_NAMES[child.dataset.seq]) {
        // a caption number: a sequence field of Writer
        const name = SEQ_NAMES[child.dataset.seq];
        const numFormat = { upper: 'A', lower: 'a', roman: 'I', lowerRoman: 'i' }[child.dataset.seqFormat] || '1';
        this.sequences.add(name);
        out += `<text:sequence text:ref-name="ref${name}${++this.sequenceCount}" text:name="${name}" text:formula="ooow:${name}+1" style:num-format="${numFormat}">${esc(child.textContent)}</text:sequence>`;
        if (context.space) context.space.space = false;
        continue;
      }
      if (tag === 'SPAN' && child.dataset.formula) {
        // a formula in a table cell: its result (Writer's text documents have no cell formulas of Word)
        const inner = await this.inline(child, mergeFormat(format, child), context, depth + 1);
        out += `<text:span ws:formula="${esc(child.dataset.formula)}"${child.dataset.numberFormat ? ` ws:number-format="${esc(child.dataset.numberFormat)}"` : ''}>${inner}</text:span>`;
        continue;
      }
      if (tag === 'A' && child.getAttribute('href')) {
        const inner = await this.inline(child, mergeFormat(format, child), context, depth + 1);
        out += `<text:a xlink:type="simple" xlink:href="${esc(child.getAttribute('href'))}">${inner}</text:a>`;
        continue;
      }
      if ((tag === 'INS' || tag === 'DEL') && !context.inNote) {
        // tracked changes (revisions.js): an insertion is marked in the text, a deletion keeps its
        // text in <text:tracked-changes>
        const id = `ct${(this.changes.length + 1)}`;
        const info = `<office:change-info><dc:creator>${esc(child.dataset.author || '')}</dc:creator>` +
          `<dc:date>${esc((child.dataset.date || new Date().toISOString()).replace(/Z$/, ''))}</dc:date></office:change-info>`;
        const inner = await this.inline(child, format, context, depth + 1);
        if (tag === 'INS') {
          this.changes.push(`<text:changed-region xml:id="${id}" text:id="${id}"><text:insertion>${info}</text:insertion></text:changed-region>`);
          out += `<text:change-start text:change-id="${id}"/>${inner}<text:change-end text:change-id="${id}"/>`;
        } else {
          this.changes.push(`<text:changed-region xml:id="${id}" text:id="${id}"><text:deletion>${info}<text:p>${inner}</text:p></text:deletion></text:changed-region>`);
          out += `<text:change text:change-id="${id}"/>`;
        }
        continue;
      }
      if (/^(P|H[1-6]|DIV|LI)$/.test(tag) && out) out += '<text:line-break/>';
      const commentId = this.body?.contains(child) ? Number(child.dataset.comment) : 0;
      const comment = commentId ? this.comments.get(commentId) : null;
      if (comment && !this.commentStarted.has(commentId)) {
        this.commentStarted.add(commentId);
        const name = `__Annotation__${commentId}`;
        out += this.annotation(comment, name);
        comment.replies.forEach((r, i) => { out += this.annotation(r, `${name}_${i + 1}`, name); });
      }
      const charStyle = tag === 'SPAN' && child.dataset.style && this.doc.styles.get(child.dataset.style)?.type === 'character' ? child.dataset.style : '';
      const inner = await this.inline(child, mergeFormat(format, child), context, depth + 1);
      out += charStyle && inner ? `<text:span text:style-name="${esc(styleName(charStyle))}">${inner}</text:span>` : inner;
      if (comment && this.commentLast.get(commentId) === child) {
        out += `<office:annotation-end office:name="__Annotation__${commentId}"/>`;
        comment.replies.forEach((r, i) => { out += `<office:annotation-end office:name="__Annotation__${commentId}_${i + 1}"/>`; });
        if (context.space) context.space.space = false;
      }
    }
    return out;
  }

  // ---- lists --------------------------------------------------------------

  async list(list, depth, context, pageBreak) {
    const styleName_ = this.listStyle(list);
    const walk = async (element, level, top) => {
      let out = top ? `<text:list text:style-name="${styleName_}"${list.hasAttribute('data-continue') ? ' text:continue-numbering="true"' : ''}>` : '<text:list>';
      for (const li of element.children) {
        if (li.nodeName !== 'LI') continue;
        const value = li.getAttribute('value');
        out += value !== null ? `<text:list-item text:start-value="${Number(value)}">` : '<text:list-item>';
        const blocks = [...li.children].filter((c) => /^(P|H[1-6]|DIV)$/.test(c.nodeName));
        const loose = [...li.childNodes].some((n) => (n.nodeType === 3 && n.data.trim()) ||
          (n.nodeType === 1 && !/^(P|H[1-6]|DIV|UL|OL|TABLE)$/.test(n.nodeName)));
        if (blocks.length && !loose) {
          for (const p of blocks) {
            out += await this.paragraph(p, context, { inList: true, pageBreak });
            pageBreak = false;
          }
        } else {
          out += await this.paragraph(li, context, { inList: true, pageBreak, namedStyle: li.dataset.style && this.doc.styles.get(li.dataset.style) ? styleName(li.dataset.style) : 'Standard' });
          pageBreak = false;
        }
        for (const nested of li.children) {
          if (nested.nodeName === 'UL' || nested.nodeName === 'OL') out += await walk(nested, level + 1, false);
          else if (nested.nodeName === 'TABLE') out += await this.table(nested, depth + 1, context, false);
        }
        out += '</text:list-item>';
      }
      return `${out}</text:list>`;
    };
    return walk(list, 0, true);
  }

  // A list style for a list and its nested lists (from its definition, lists.js).
  listStyle(list) {
    const levels = definitionOf(list);
    let xml = '';
    levels.forEach((l, level) => {
      const props = `<style:list-level-properties text:list-level-position-and-space-mode="label-alignment"${l.align !== 'left' ? ` fo:text-align="${l.align === 'right' ? 'end' : 'center'}"` : ''}>` +
        `<style:list-level-label-alignment text:label-followed-by="${{ tab: 'listtab', space: 'space', nothing: 'nothing' }[l.follow]}" text:list-tab-stop-position="${pt(l.indent)}"` +
        ` fo:text-indent="${pt(l.pos - l.indent)}" fo:margin-left="${pt(l.indent)}"/></style:list-level-properties>`;
      let text = '';
      if (l.font) text += ` fo:font-family="${esc(l.font)}" style:font-name="${esc(l.font)}"`;
      if (l.bold) text += ' fo:font-weight="bold"';
      if (l.italic) text += ' fo:font-style="italic"';
      if (l.color) text += ` fo:color="${l.color}"`;
      if (l.size) text += ` fo:font-size="${l.size}pt"`;
      const textProps = text ? `<style:text-properties${text}/>` : '';
      if (l.format === 'bullet' && l.picture) {
        const data = l.picture.slice(l.picture.indexOf(',') + 1);
        const imageProps = props.replace('<style:list-level-properties ', '<style:list-level-properties fo:width="0.32cm" fo:height="0.32cm" style:vertical-pos="middle" style:vertical-rel="line" ');
        xml += `<text:list-level-style-image text:level="${level + 1}">${imageProps}<office:binary-data>${data}</office:binary-data></text:list-level-style-image>`;
        return;
      }
      if (l.format === 'bullet') {
        xml += `<text:list-level-style-bullet text:level="${level + 1}" text:bullet-char="${esc(l.text || '•')}">${props}${textProps}</text:list-level-style-bullet>`;
        return;
      }
      // the number text: prefix, the numbers of the levels shown, suffix
      const marks = [...l.text.matchAll(/%([1-9])/g)];
      const prefix = marks.length ? l.text.slice(0, marks[0].index) : l.text;
      const suffix = marks.length ? l.text.slice(marks[marks.length - 1].index + 2) : '';
      const shown = marks.length ? Math.max(1, Math.min(level + 1, marks.length)) : 1;
      const start = level === 0 && list.hasAttribute('start') && !list.hasAttribute('data-continue') ? list.start : l.start;
      xml += `<text:list-level-style-number text:level="${level + 1}"${prefix ? ` style:num-prefix="${esc(prefix)}"` : ''}${suffix ? ` style:num-suffix="${esc(suffix)}"` : ''}` +
        ` style:num-format="${l.format === 'none' || !marks.length ? '' : LIST_FORMATS[l.format] || '1'}"${start !== 1 ? ` text:start-value="${Math.max(0, start)}"` : ''}` +
        `${shown > 1 ? ` text:display-levels="${shown}"` : ''}${level > 0 && l.restart !== level ? ` ws:restart="${l.restart}"` : ''}>${props}${textProps}</text:list-level-style-number>`;
    });
    const scope = this.scope;
    const name = `${scope.prefix}L${(scope.lists = (scope.lists || 0) + 1)}`;
    scope.xml.push(`<text:list-style style:name="${name}">${xml}</text:list-style>`);
    return name;
  }

  // ---- tables -------------------------------------------------------------

  async table(table, depth, context, pageBreak) {
    const grid = tableGrid(table);
    if (!grid.rows || !grid.columns) return '';
    const n = ++this.tableCount;
    const widths = Array(grid.columns).fill(0);
    for (const { cell, column } of grid.cells) {
      if ((cell.colSpan || 1) === 1) {
        const w = parseFloat(cell.style.width) || parseFloat(cell.getAttribute('width')) || 0;
        if (w && !String(cell.style.width).endsWith('%')) widths[column] = Math.max(widths[column], w);
      }
    }
    const content = this.contentWidthPx();
    [...table.querySelectorAll(':scope > colgroup > col')].forEach((col, i) => {
      if (i >= widths.length || widths[i]) return;
      const v = col.style.width || '';
      if (v.endsWith('px')) widths[i] = parseFloat(v);
      else if (v.endsWith('%')) widths[i] = content * parseFloat(v) / 100 * (table.style.width?.endsWith('%') ? parseFloat(table.style.width) / 100 : 1);
    });
    const unknown = widths.filter((w) => !w).length;
    const rest = Math.max(40 * unknown, content - widths.reduce((a, b) => a + b, 0));
    for (let i = 0; i < widths.length; i++) if (!widths[i]) widths[i] = rest / unknown;
    const total = widths.reduce((a, b) => a + b, 0);
    let tp = `style:width="${pt(Math.min(total, 100000) * PX_PT)}"`;
    if (table.style.width?.endsWith('%')) tp += ` style:rel-width="${parseFloat(table.style.width)}%"`;
    const ml = table.style.marginLeft;
    if (ml === 'auto') tp += table.style.marginRight === 'auto' ? ' table:align="center"' : ' table:align="right"';
    else if (parseFloat(ml) > 0) tp += ` table:align="left" fo:margin-left="${pt(parseFloat(ml) * PX_PT)}"`;
    else tp += ' table:align="left"';
    if (pageBreak) tp += ' fo:break-before="page"';
    const tableStyle = this.auto('table', 'Table', `<style:table-properties ${tp}/>`);
    // the table style of Words (the cells carry its look; ODF has no such styles of Word)
    const wsStyle = /^[a-z]+(-[a-z]+)?$/.test(table.getAttribute('data-table-style') || '')
      ? ` ws:table-style="${table.getAttribute('data-table-style')}" ws:table-look="${esc(table.getAttribute('data-table-look') || '')}"` : '';
    let xml = `<table:table table:name="Table${n}" table:style-name="${tableStyle}"${wsStyle}>`;
    const title = table.getAttribute('data-title');
    if (title) xml += `<table:title>${esc(title)}</table:title>`;
    for (const w of widths) {
      xml += `<table:table-column table:style-name="${this.auto('table-column', 'Col', `<style:table-column-properties style:column-width="${pt(w * PX_PT)}"/>`)}"/>`;
    }
    const starts = new Map(grid.cells.map((c) => [`${c.row}:${c.column}`, c.cell]));
    const headerRows = table.tHead ? table.tHead.rows.length : 0;
    const rows = [...table.rows].filter((r) => r.closest('table') === table);
    for (let r = 0; r < grid.rows; r++) {
      if (r === 0 && headerRows) xml += '<table:table-header-rows>';
      const h = parseFloat(rows[r]?.style.height);
      const keep = rows[r]?.style.breakInside === 'avoid';
      const rp = `${h ? ` style:min-row-height="${pt(h * PX_PT)}"` : ''}${keep ? ' fo:keep-together="always"' : ''}`;
      const rowStyle = rp ? ` table:style-name="${this.auto('table-row', 'Row', `<style:table-row-properties${rp}/>`)}"` : '';
      xml += `<table:table-row${rowStyle}>`;
      for (let c = 0; c < grid.columns; c++) {
        const cell = grid.taken[r]?.[c];
        if (!cell) {
          xml += '<table:table-cell office:value-type="string"><text:p text:style-name="Standard"/></table:table-cell>';
          continue;
        }
        if (starts.get(`${r}:${c}`) !== cell) {
          xml += '<table:covered-table-cell/>';
          continue;
        }
        const colSpan = Math.max(1, cell.colSpan || 1);
        const rowSpan = Math.max(1, cell.rowSpan || 1);
        let spans = '';
        if (colSpan > 1) spans += ` table:number-columns-spanned="${colSpan}"`;
        if (rowSpan > 1) spans += ` table:number-rows-spanned="${rowSpan}"`;
        const holder = document.createElement('div');
        if ([...cell.childNodes].some((x) => (x.nodeType === Node.TEXT_NODE && x.data.trim()) || (x.nodeType === 1 && !/^(P|H[1-6]|UL|OL|TABLE|DIV|PRE|BLOCKQUOTE)$/.test(x.nodeName)))) {
          const p = document.createElement('p');
          for (const x of cell.childNodes) p.append(x.cloneNode(true));
          holder.append(p);
        } else {
          for (const x of cell.childNodes) holder.append(x.cloneNode(true));
        }
        cellTextFormat(cell, holder);
        let body = await this.blocks(holder, depth + 1, { ...context, inCell: true });
        if (!body) body = '<text:p text:style-name="Standard"/>';
        xml += `<table:table-cell table:style-name="${this.cellStyle(cell)}" office:value-type="string"${spans}>${body}</table:table-cell>`;
      }
      xml += '</table:table-row>';
      if (r === headerRows - 1) xml += '</table:table-header-rows>';
    }
    return `${xml}</table:table>`;
  }

  cellStyle(cell) {
    const s = cell.style;
    // the cell margins of the table (left and right), else LibreOffice's default
    const side = parseFloat(s.paddingLeft);
    let a = Number.isFinite(side) && side >= 0
      ? ` fo:padding-top="0.049cm" fo:padding-bottom="0.049cm" fo:padding-left="${pt(side * PX_PT)}" fo:padding-right="${pt((parseFloat(s.paddingRight) || side) * PX_PT)}"`
      : ' fo:padding="0.049cm"';
    const bg = cssColorToHex(s.backgroundColor);
    if (bg) a += ` fo:background-color="${bg}"`;
    if (s.verticalAlign === 'middle') a += ' style:vertical-align="middle"';
    else if (s.verticalAlign === 'bottom') a += ' style:vertical-align="bottom"';
    // text direction (Writer: tb-rl; bottom to top as bt-lr)
    if (cell.dataset.textDir === 'down') a += ' style:writing-mode="tb-rl"';
    else if (cell.dataset.textDir === 'up') a += ' style:writing-mode="bt-lr"';
    for (const side of ['top', 'right', 'bottom', 'left']) {
      const cap = side[0].toUpperCase() + side.slice(1);
      const style = s[`border${cap}Style`];
      if (style === 'none' || style === 'hidden') {
        a += ` fo:border-${side}="none"`;
        continue;
      }
      const width = parseFloat(s[`border${cap}Width`]) || 1;
      const kind = ['double', 'dotted', 'dashed'].includes(style) ? style : 'solid';
      const c = cssColorToHex(s[`border${cap}Color`]) || (style ? '#000000' : '#808080');
      a += ` fo:border-${side}="${pt((kind === 'double' ? width : width) * PX_PT)} ${kind} ${c}"`;
    }
    return this.auto('table-cell', 'Cell', `<style:table-cell-properties${a}/>`);
  }

  contentWidthPx() {
    const [w] = pageSizeMm(this.doc.page);
    const m = this.doc.page.margins;
    return (w - m.left - m.right) * 96 / 25.4;
  }

  // A text box (textboxes.js): a frame with a text box anchored in an empty paragraph of its own; in
  // a note, a table cell or a list its paragraphs are written instead.
  async textBox(box, depth, context, pageBreak) {
    if (context.inNote || context.inTextBox || depth > 0) return this.blocks(box, depth + 1, context);
    const p = textBoxProps(box);
    const side = p.wrap === 'left' || p.wrap === 'right';
    const free = p.wrap === 'front' || p.wrap === 'behind';
    let gp;
    if (side) {
      gp = `style:wrap="${p.wrap === 'left' ? 'right' : 'left'}" style:number-wrapped-paragraphs="no-limit" style:horizontal-pos="${p.wrap}" ` +
        'style:horizontal-rel="paragraph" style:vertical-pos="top" style:vertical-rel="paragraph" fo:margin-left="6pt" fo:margin-right="6pt" fo:margin-bottom="4pt"';
    } else if (free) {
      gp = `style:wrap="run-through" style:run-through="${p.wrap === 'behind' ? 'background' : 'foreground'}" style:horizontal-pos="from-left" ` +
        'style:horizontal-rel="paragraph" style:vertical-pos="from-top" style:vertical-rel="paragraph"';
    } else {
      gp = 'style:wrap="none" style:horizontal-pos="left" style:horizontal-rel="paragraph" style:vertical-pos="top" style:vertical-rel="paragraph" fo:margin-bottom="4pt"';
    }
    gp += ` fo:padding-left="5.25pt" fo:padding-right="5.25pt" fo:padding-top="3pt" fo:padding-bottom="3pt"` +
      ` fo:border="${p.border ? `0.75pt solid ${p.border}` : 'none'}"` +
      (p.fill ? ` fo:background-color="${p.fill}" draw:fill="solid" draw:fill-color="${p.fill}"` : ' fo:background-color="transparent" draw:fill="none"');
    const style = this.auto('graphic', 'fr', `<style:graphic-properties ${gp}/>`, ' style:parent-style-name="Frame"');
    const n = (this.textBoxCount = (this.textBoxCount || 0) + 1);
    const position = free ? ` svg:x="${pt(p.x * PX_PT)}" svg:y="${pt(p.y * PX_PT)}"` : '';
    const height = p.height ? ` svg:height="${pt(p.height * PX_PT)}"` : ` fo:min-height="${pt(12)}"`;
    const content = await this.blocks(box, depth + 1, { ...context, inTextBox: true }) || '<text:p/>';
    const pStyle = this.auto('paragraph', 'P', `<style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt" fo:line-height="${pt(1)}"${pageBreak ? ' fo:break-before="page"' : ''}/>`);
    return `<text:p text:style-name="${pStyle}"><draw:frame draw:style-name="${style}" draw:name="Text Box ${n}" text:anchor-type="paragraph"${position} ` +
      `svg:width="${pt(p.width * PX_PT)}"${height} draw:z-index="${100 + n}"><draw:text-box${p.height ? '' : ` fo:min-height="${pt(12)}"`}>${content}</draw:text-box></draw:frame></text:p>`;
  }

  // A formula (math.js): an embedded formula object ("Object N/content.xml" with MathML), shown as
  // a character of the paragraph.
  formula(span) {
    const n = this.formulas.length + 1;
    const display = span.dataset.display === 'block';
    const tree = treeOf(span);
    this.formulas.push({ name: `Object ${n}`, xml: `<?xml version="1.0" encoding="UTF-8"?>\n${toMathml(tree, { display })}` });
    // a first size (the office program measures the formula again)
    const chars = Math.max(1, (span.dataset.math || '').replace(/\\[A-Za-z]+/g, 'x').replace(/[{}_^\s]/g, '').length);
    const width = Math.min(450, 4 + chars * 6.5);
    const height = /\\(frac|sum|int|prod|begin|sqrt)/.test(span.dataset.math || '') ? 28 : 14;
    const style = this.auto('graphic', 'fr', '<style:graphic-properties style:vertical-pos="middle" style:vertical-rel="text" fo:padding="0pt" fo:border="none"/>',
      ' style:parent-style-name="Formula"');
    return `<draw:frame draw:style-name="${style}" draw:name="Formula ${n}" text:anchor-type="as-char" svg:width="${pt(width)}" svg:height="${pt(height)}" draw:z-index="${200 + n}">` +
      `<draw:object xlink:href="./Object ${n}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/></draw:frame>`;
  }

  // ---- pictures and notes -------------------------------------------------

  async picture(img) {
    // rounded corners and ovals are drawn into the picture (Writer's frames have no corner radius)
    const st = pictureStyleOf(img);
    const baked = st.radius ? await bakePictureStyle(img) : null;
    const data = await imageToPngBase64(baked ? baked.src : img.getAttribute('src'));
    if (!data) return '';
    const n = ++this.pictureCount;
    const name = `Pictures/image${n}.png`;
    this.media.push({ name, data: Uint8Array.from(atob(data), (c) => c.charCodeAt(0)) });
    let w = parseFloat(img.getAttribute('width')) || img.naturalWidth || 100;
    let h = parseFloat(img.getAttribute('height')) || img.naturalHeight || 100;
    if (!img.getAttribute('height') && img.naturalWidth) h = w * img.naturalHeight / img.naturalWidth;
    if (baked) {
      w = baked.width;
      h = baked.height;
    }
    const max = this.contentWidthPx();
    if (w > max) {
      h = h * max / w;
      w = max;
    }
    const wrap = img.dataset.wrap;
    let anchor = 'as-char';
    let gp = 'style:vertical-pos="top" style:vertical-rel="baseline"';
    let position = '';
    if (wrap === 'left' || wrap === 'right') {
      anchor = 'char';
      gp = `style:wrap="${wrap === 'left' ? 'right' : 'left'}" style:number-wrapped-paragraphs="no-limit" style:horizontal-pos="${wrap}" ` +
        'style:horizontal-rel="paragraph" style:vertical-pos="top" style:vertical-rel="paragraph" fo:margin-left="6pt" fo:margin-right="6pt" fo:margin-bottom="4pt"';
    } else if (wrap === 'block') {
      // top and bottom: no text beside the picture
      anchor = 'char';
      const align = ['center', 'right'].includes(img.dataset.align) ? img.dataset.align : 'left';
      gp = `style:wrap="none" style:horizontal-pos="${align}" style:horizontal-rel="paragraph" style:vertical-pos="top" style:vertical-rel="paragraph" fo:margin-top="4pt" fo:margin-bottom="4pt"`;
    } else if (wrap === 'behind' || wrap === 'front') {
      // behind or in front of the text at its offset from the paragraph
      anchor = 'char';
      gp = `style:wrap="run-through" style:run-through="${wrap === 'behind' ? 'background' : 'foreground'}" style:horizontal-pos="from-left" ` +
        'style:horizontal-rel="paragraph" style:vertical-pos="from-top" style:vertical-rel="paragraph"';
      position = ` svg:x="${pt((parseFloat(img.dataset.offsetX) || 0) * PX_PT)}" svg:y="${pt((parseFloat(img.dataset.offsetY) || 0) * PX_PT)}"`;
    }
    if (!baked && st.border) gp += ` fo:border="${pt(st.border.width * PX_PT)} ${st.border.style === 'dotted' || st.border.style === 'dashed' ? st.border.style : 'solid'} ${cssColorToHex(st.border.color) || '#000000'}"`;
    if (!baked && st.shadow) gp += ' style:shadow="#808080 0.1cm 0.1cm" draw:shadow-opacity="60%"';
    const style = this.auto('graphic', 'fr', `<style:graphic-properties ${gp}/>`, ' style:parent-style-name="Graphics"');
    const alt = img.getAttribute('alt');
    const plugin = this.mediaPlugin(img);
    return `<draw:frame draw:style-name="${style}" draw:name="${plugin ? 'Media' : 'Image'}${n}" text:anchor-type="${anchor}"${position} svg:width="${pt(w * PX_PT)}" svg:height="${pt(h * PX_PT)}" draw:z-index="${n}">` +
      `${plugin}<draw:image xlink:href="${name}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/>${alt ? `<svg:desc>${esc(alt)}</svg:desc>` : ''}</draw:frame>`;
  }

  // Audio, video and online videos as LibreOffice stores them (Insert → Media): a plugin in the
  // frame, the poster as its replacement picture; trimming and "back and forth" as attributes of Words.
  mediaPlugin(img) {
    const item = img.dataset.media ? this.doc.media?.get(img.dataset.media) : null;
    const url = img.dataset.mediaUrl;
    if (!item?.data && !url) return '';
    let href = url || '';
    if (item?.data) {
      const ext = (item.name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '') || 'bin';
      href = `Media/media${++this.mediaCount}.${ext}`;
      this.media.push({ name: href, data: item.data, type: mimeOf(item.name) });
    }
    const o = mediaOptions(img);
    const param = (name, value) => `<draw:param draw:name="${name}" draw:value="${value}"/>`;
    const db = o.volume > 0 ? Math.round(20 * Math.log10(o.volume / 100)) : -40;
    const extra = (o.loop === 'alternate' ? ' ws:media-loop="alternate"' : '') + (o.start ? ` ws:media-start="${o.start}"` : '') +
      (o.end ? ` ws:media-end="${o.end}"` : '') + (item ? ` ws:media-name="${esc(item.name)}"` : '');
    return `<draw:plugin xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad" xlink:href="${esc(href)}" draw:mime-type="application/vnd.sun.star.media"${extra}>` +
      param('Loop', o.loop ? 'true' : 'false') + param('Mute', o.muted ? 'true' : 'false') + param('VolumeDB', String(db)) + param('Zoom', 'fit') +
      '</draw:plugin>';
  }

  async note(mark) {
    const kind = kindOf(mark);
    const n = ++this.noteCount;
    const holder = document.createElement('div');
    holder.append(sanitizeFragment(mark.dataset.note || '<p></p>'));
    if (!holder.firstElementChild) holder.append(document.createElement('p'));
    const style = kind === 'foot' ? 'Footnote' : 'Endnote';
    const body = await this.blocks(holder, 1, { inNote: true, noteStyle: style });
    const cls = kind === 'foot' ? 'footnote' : 'endnote';
    const custom = customMark(mark);
    const citation = custom ? `<text:note-citation text:label="${esc(custom)}">${esc(custom)}</text:note-citation>` : `<text:note-citation>${n}</text:note-citation>`;
    return `<text:note text:id="${cls === 'footnote' ? 'ftn' : 'edn'}${n}" text:note-class="${cls}">${citation}` +
      `<text:note-body>${body.replace(/style:parent-style-name="Standard"/g, `style:parent-style-name="${style}"`).replace(/text:style-name="Standard"/g, `text:style-name="${style}"`)}</text:note-body></text:note>`;
  }

  // ---- the parts ----------------------------------------------------------

  async masterPage() {
    const hf = this.doc.hf;
    let xml = '';
    for (const part of ['header', 'footer']) {
      for (const [kind, element] of [['primary', part], ['even', `${part}-left`], ['first', `${part}-first`]]) {
        const html = hf[part][kind];
        if (!html) continue;
        if (kind === 'first' && !hf.differentFirstPage) continue;
        if (kind === 'even' && !hf.differentOddEven) continue;
        const holder = document.createElement('div');
        holder.append(sanitizeFragment(html));
        const name = part === 'header' ? 'Header' : 'Footer';
        const body = (await this.blocks(holder, 1, { inNote: true, fields: true }))
          .replace(/style:parent-style-name="Standard"/g, `style:parent-style-name="${name}"`).replace(/text:style-name="Standard"/g, `text:style-name="${name}"`);
        xml += `<style:${element}>${body || '<text:p/>'}</style:${element}>`;
      }
    }
    return xml;
  }

  pageLayout(hasHeader, hasFooter) {
    const page = this.doc.page;
    const [w, h] = pageSizeMm(page);
    const m = page.margins;
    const top = hasHeader ? Math.max(3, m.top - HEADER_HEIGHT_MM - HEADER_GAP_MM) : m.top;
    const bottom = hasFooter ? Math.max(3, m.bottom - HEADER_HEIGHT_MM - HEADER_GAP_MM) : m.bottom;
    const hfStyle = (part, has) => has ? `<style:${part}-style><style:header-footer-properties fo:min-height="${mm(HEADER_HEIGHT_MM)}" ` +
      `fo:${part === 'header' ? 'margin-bottom' : 'margin-top'}="${mm(HEADER_GAP_MM)}" style:dynamic-spacing="false"/></style:${part}-style>` : `<style:${part}-style/>`;
    return `<style:page-layout style:name="pm1"><style:page-layout-properties fo:page-width="${mm(w)}" fo:page-height="${mm(h)}" ` +
      `style:print-orientation="${page.orientation === 'landscape' ? 'landscape' : 'portrait'}" style:num-format="${PAGE_FORMATS[this.doc.hf.numberFormat] || '1'}" ` +
      `${pageMargins(page, top, bottom)} style:writing-mode="lr-tb"${pageColor(page)}>${page.color ? `<style:background-image/>` : ''}${footnoteSep(this.doc.noteFormats)}</style:page-layout-properties>` +
      `${hfStyle('header', hasHeader)}${hfStyle('footer', hasFooter)}</style:page-layout>`;
  }

  namedStyles() {
    const normal = this.doc.styles.get('normal');
    let xml = '<style:default-style style:family="paragraph"><style:paragraph-properties style:tab-stop-distance="1.25cm"/>' +
      textPropsXml({ font: normal.family || 'Calibri', size: normal.size || 11, lang: this.lang, hyphenate: !!this.doc.page.hyphenate }, this.fonts) + '</style:default-style>' +
      '<style:default-style style:family="graphic"><style:graphic-properties style:wrap="none"/></style:default-style>';
    for (const s of this.doc.styles.styles) {
      const name = styleName(s.id);
      const display = s.id === 'normal' ? 'Standard' : /^heading\d$/.test(s.id) ? `Heading ${s.headingLevel}`
        : isBuiltIn(s.id) ? ODF_DISPLAY[s.id] || WORD_STYLE_NAMES[s.id] : (s.name || s.id);
      const character = s.type === 'character';
      const text = textPropsXml({
        font: s.family || undefined, size: s.size || (character ? undefined : 11),
        bold: character && !s.bold ? undefined : !!s.bold, italic: character && !s.italic ? undefined : !!s.italic,
        underline: s.underline ? 'single' : undefined, color: s.color || undefined,
        spacing: s.spacing || undefined, smallCaps: s.smallCaps, caps: s.allCaps,
        background: character ? s.shading || undefined : undefined,
        vertAlign: s.vertAlign === 'super' ? 'superscript' : s.vertAlign === 'sub' ? 'subscript' : undefined,
      }, this.fonts);
      if (character) {
        xml += `<style:style style:name="${esc(name)}" style:display-name="${esc(display)}" style:family="text">${text}</style:style>`;
        continue;
      }
      const para = paraPropsXml({
        align: s.align === 'center' ? 'center' : s.align === 'right' ? 'end' : s.align === 'justify' ? 'justify' : 'start',
        before: s.before || 0, after: s.after || 0, lineHeight: s.lineHeight || 100,
        indent: s.indent || undefined, firstLine: s.firstLine || undefined, indentRight: s.right || undefined,
        background: s.shading || undefined, border: s.border, borderColor: s.borderColor, contextual: s.contextual,
      });
      const parent = s.id === 'normal' ? '' : ' style:parent-style-name="Standard"';
      const next = s.next && s.next !== s.id ? ` style:next-style-name="${styleName(s.next)}"` : '';
      const outline = s.headingLevel ? ` style:default-outline-level="${s.headingLevel}"` : '';
      const cls = ['footnoteText', 'endnoteText', 'header', 'footer'].includes(s.id) ? 'extra' : 'text';
      xml += `<style:style style:name="${esc(name)}" style:display-name="${esc(display)}" style:family="paragraph"${parent}${next}${outline} style:class="${cls}">${para}${text}</style:style>`;
    }
    xml += '<style:style style:name="Formula" style:family="graphic"><style:graphic-properties text:anchor-type="as-char" svg:y="0cm" style:vertical-pos="middle" style:vertical-rel="text"/></style:style>';
    xml += '<style:style style:name="Frame" style:family="graphic"><style:graphic-properties text:anchor-type="paragraph" svg:x="0cm" svg:y="0cm" style:wrap="parallel" style:number-wrapped-paragraphs="no-limit"/></style:style>';
    xml += '<style:style style:name="Graphics" style:family="graphic"><style:graphic-properties text:anchor-type="as-char" svg:y="0cm" style:vertical-pos="top" style:vertical-rel="baseline"/></style:style>';
    xml += outlineStyle(this.doc.page?.headingNumbering);
    const formats = cleanNoteFormats(this.doc.noteFormats || defaultNoteFormats());
    xml += `<text:notes-configuration text:note-class="footnote" text:default-style-name="Footnote" style:num-format="${NOTE_FORMATS[formats.foot] || '1'}" text:start-value="${formats.footStart - 1}" text:footnotes-position="page"${formats.footPos === 'text' ? ' ws:footnotes-position="text"' : ''} text:start-numbering-at="${formats.footRestart === 'page' ? 'page' : 'document'}"/>` +
      `<text:notes-configuration text:note-class="endnote" text:default-style-name="Endnote" style:num-format="${NOTE_FORMATS[formats.end] || 'I'}" text:start-value="${formats.endStart - 1}"${formats.endPos === 'section' ? ' ws:endnotes-position="section"' : ''}/>`;
    return xml;
  }

  async write() {
    const doc = this.doc;
    // headers and footers: their automatic styles belong to styles.xml
    this.scope = this.scopes.styles;
    const master = await this.masterPage();
    const hasHeader = /<style:header/.test(master);
    const hasFooter = /<style:footer/.test(master);
    // the body
    this.scope = this.scopes.content;
    this.firstParagraph = true;
    const holder = document.createElement('div');
    holder.append(sanitizeFragment(doc.html));
    this.prepareComments(holder);
    let body = await this.blocks(holder, 0, {});
    if (!body) body = '<text:p text:style-name="Standard"/>';
    const named = this.namedStyles();
    const fontDecls = `<office:font-face-decls>${[...this.fonts].map((f) =>
      `<style:font-face style:name="${esc(f)}" svg:font-family="${esc(/\s/.test(f) ? `'${f}'` : f)}"/>`).join('')}</office:font-face-decls>`;

    const content = `<?xml version="1.0" encoding="UTF-8"?>\n<office:document-content ${NS}>${fontDecls}` +
      `<office:automatic-styles>${this.scopes.content.xml.join('')}</office:automatic-styles>` +
      `<office:body><office:text>${this.changes.length || doc.trackChanges ? `<text:tracked-changes text:track-changes="${doc.trackChanges ? 'true' : 'false'}">${this.changes.join('')}</text:tracked-changes>` : ''}${this.sequences.size ? `<text:sequence-decls>${[...this.sequences].map((n) => `<text:sequence-decl text:display-outline-level="0" text:name="${n}"/>`).join('')}</text:sequence-decls>` : ''}${body}</office:text></office:body></office:document-content>`;
    const styles = `<?xml version="1.0" encoding="UTF-8"?>\n<office:document-styles ${NS}>${fontDecls}` +
      `<office:styles>${named}</office:styles>` +
      `<office:automatic-styles>${this.pageLayout(hasHeader, hasFooter)}${this.scopes.styles.xml.join('')}</office:automatic-styles>` +
      `<office:master-styles><style:master-page style:name="Standard" style:page-layout-name="pm1">${master}</style:master-page></office:master-styles></office:document-styles>`;
    const now = new Date().toISOString().replace(/\.\d+Z$/, '');
    const props = cleanProperties(doc.properties);
    const meta = `<?xml version="1.0" encoding="UTF-8"?>\n<office:document-meta ${NS}><office:meta><meta:generator>AUTEVICO Bureau Words</meta:generator>` +
      `${props.title ? `<dc:title>${esc(props.title)}</dc:title>` : ''}${props.subject ? `<dc:subject>${esc(props.subject)}</dc:subject>` : ''}` +
      props.keywords.split(/\s*[,;]\s*/).filter(Boolean).map((k) => `<meta:keyword>${esc(k)}</meta:keyword>`).join('') +
      `${props.author ? `<meta:initial-creator>${esc(props.author)}</meta:initial-creator><dc:creator>${esc(props.author)}</dc:creator>` : ''}` +
      `<dc:language>${esc(this.lang)}</dc:language><meta:creation-date>${now}</meta:creation-date><dc:date>${now}</dc:date></office:meta></office:document-meta>`;
    const manifest = '<?xml version="1.0" encoding="UTF-8"?>\n<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3">' +
      '<manifest:file-entry manifest:full-path="/" manifest:version="1.3" manifest:media-type="application/vnd.oasis.opendocument.text"/>' +
      '<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>' +
      '<manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/>' +
      '<manifest:file-entry manifest:full-path="meta.xml" manifest:media-type="text/xml"/>' +
      this.media.map((m) => `<manifest:file-entry manifest:full-path="${m.name}" manifest:media-type="${m.type || 'image/png'}"/>`).join('') +
      this.formulas.map((f) => `<manifest:file-entry manifest:full-path="${f.name}/" manifest:version="1.3" manifest:media-type="application/vnd.oasis.opendocument.formula"/>` +
        `<manifest:file-entry manifest:full-path="${f.name}/content.xml" manifest:media-type="text/xml"/>`).join('') +
      '</manifest:manifest>';

    const zip = new ZipWriter();
    zip.add('mimetype', 'application/vnd.oasis.opendocument.text', false);
    zip.add('content.xml', content);
    zip.add('styles.xml', styles);
    zip.add('meta.xml', meta);
    for (const m of this.media) zip.add(m.name, m.data, false);
    for (const f of this.formulas) zip.add(`${f.name}/content.xml`, f.xml);
    zip.add('META-INF/manifest.xml', manifest);
    return zip.finish();
  }
}

// doc: {html, page, hf, styles, noteFormats, title}. Returns the bytes of the file.
export async function writeOdt(doc) {
  return new OdtWriter(doc).write();
}
