// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Writing the Rich Text Format (.rtf). The document is walked like for DOCX: paragraphs with
// their style (\s), character formats, lists (Word's list table with \ls and \ilvl, which Word
// and LibreOffice read), tables (\trowd, \cellx, merged cells), pictures (PNG, \pngblip),
// hyperlinks and PAGE/NUMPAGES fields, footnotes and endnotes, headers and footers and the page
// setup. Text outside ASCII is written as \uN with a "?" for old readers.

import { cellTextFormat } from '../tables.js';
import { fieldInstruction } from '../captions.js';
import { bakePictureStyle } from '../images.js';
import { dropCapOf, paragraphOptions, splitFirstLetter } from '../formatting.js';
import { sectionGroups } from '../columns.js';
import { imageToPngBase64, tableGrid, cssColorToHex, cleanProperties } from './txtp.js';
import { LANG_IDS } from './rtf-read.js';
import { mergeFormat, points } from './docx-write.js';

// Word's underline values as RTF control words.
const RTF_UNDERLINE = {
  single: '\\ul', double: '\\uldb', dotted: '\\uld', dash: '\\uldash', wave: '\\ulwave',
  thick: '\\ulth', dottedHeavy: '\\ulthd', dashedHeavy: '\\ulthdash', wavyHeavy: '\\ulhwave',
};
import { WORD_STYLE_NAMES, atLeastPoints, isBuiltIn } from '../styles.js';
import { pageSizeMm } from '../pages.js';
import { sanitizeFragment } from '../sanitize.js';
import { definitionOf, definitionToString } from '../lists.js';
import { isTextBox, textBoxProps } from '../textboxes.js';
import { isMath, ommlToRtf, toOmml, treeOf } from '../math.js';
import { cleanNoteFormats, customMark, defaultNoteFormats, kindOf } from '../notes.js';

const MAX_DEPTH = 20;
const PX_TWIPS = 15;
const MM_TWIPS = 1440 / 25.4;
// \levelnfc of the list formats (001 and 0001 have no code of their own: written as 01)
const NFC = { decimal: 0, 'decimal-leading-zero': 22, 'decimal-zero3': 22, 'decimal-zero4': 22, 'upper-roman': 1, 'lower-roman': 2,
  'upper-alpha': 3, 'upper-latin': 3, 'lower-alpha': 4, 'lower-latin': 4, ordinal: 5, 'cardinal-text': 6, 'ordinal-text': 7,
  chicago: 9, 'decimal-enclosed-circle': 18 };
const PAGE_FORMATS = { arabic: '\\pgndec', roman: '\\pgnucrm', lowerRoman: '\\pgnlcrm', lower: '\\pgnlcltr', upper: '\\pgnucltr' };
const NOTE_FORMATS = { arabic: 'ar', roman: 'ruc', lowerRoman: 'rlc', lower: 'alc', upper: 'auc', symbols: 'chi' };

// Text in RTF: special characters escaped, everything beyond ASCII as \uN?.
function rtfText(text) {
  let out = '';
  for (const ch of text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')) {
    const code = ch.codePointAt(0);
    if (ch === '\\' || ch === '{' || ch === '}') out += `\\${ch}`;
    else if (ch === '\t') out += '\\tab ';
    else if (ch === '\n') out += ' ';
    else if (ch === ' ') out += '\\~';
    else if (ch === '­') out += '\\-';
    else if (ch === '‑') out += '\\_';
    else if (code < 0x80) out += ch;
    else if (code > 0xffff) {
      const s = String.fromCodePoint(code);
      for (let i = 0; i < 2; i++) out += `\\u${signed(s.charCodeAt(i))}?`;
    } else {
      out += `\\u${signed(code)}?`;
    }
  }
  return out;
}

// A date as DTTM (minutes, hours, day, month, year since 1900 in bit fields).
function dttm(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 0;
  return (d.getMinutes() | (d.getHours() << 6) | (d.getDate() << 11) | ((d.getMonth() + 1) << 16) |
    ((d.getFullYear() - 1900) << 20)) >>> 0;  // without the weekday, which some readers take as a sign
}

function signed(code) {
  return code > 32767 ? code - 65536 : code;
}

class RtfWriter {
  constructor(doc) {
    this.doc = doc;
    this.revAuthors = [];  // authors of tracked changes (\\revtbl, 1-based; 0 is "Unknown")
    this.lang = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(doc.lang || '') ? doc.lang : 'de-DE';
    this.fonts = ['Calibri'];
    this.colors = [];
    this.lists = [];       // list table entries (RTF)
    this.listCount = 0;
    this.styleIndex = new Map();
    this.comments = new Map();      // id -> comment with .replies
    this.commentLast = new Map();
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

  // The annotation of a comment (and of each reply) after the end of its range.
  annotations(id) {
    const comment = this.comments.get(id);
    let out = `{\\*\\atrfend ${id}}`;
    for (const c of [comment, ...comment.replies]) {
      const author = String(c.author || '');
      const initials = author.split(/\s+/).filter(Boolean).map((w) => w[0]).join('').slice(0, 9);
      const text = String(c.text || '').split('\n').map((line) => rtfText(line)).join('\\par ');
      out += `{\\*\\atnid ${rtfText(initials)}}{\\*\\atnauthor ${rtfText(author)}}\\chatn ` +
        `{\\*\\annotation{\\*\\atnref ${id}}${c.date ? `{\\*\\atndate ${dttm(c.date)}}` : ''}\\pard\\plain ${text}}`;
    }
    return out;
  }

  font(name) {
    let i = this.fonts.indexOf(name);
    if (i < 0) {
      i = this.fonts.length;
      this.fonts.push(name);
    }
    return i;
  }

  color(hex) {
    let i = this.colors.indexOf(hex);
    if (i < 0) {
      i = this.colors.length;
      this.colors.push(hex);
    }
    return i + 1;  // index 0 is "automatic"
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
      if (tag === 'UL' || tag === 'OL') {
        out += await this.list(node, depth, context, pendingBreak);
      } else if (tag === 'TABLE') {
        if (pendingBreak) out += '\\pard\\plain\\s0\\pagebb\\par\n';
        out += await this.table(node, depth, context);
      } else if (isTextBox(node)) {
        out += await this.textBox(node, depth, context, pendingBreak);
      } else if (/^(P|H[1-6]|PRE|BLOCKQUOTE|DIV)$/.test(tag)) {
        out += await this.paragraph(node, context, { pageBreak: pendingBreak });
      } else {
        continue;
      }
      pendingBreak = false;
    }
    if (pendingBreak) out += '\\pard\\plain\\s0\\pagebb\\par\n';
    return out;
  }

  styleOf(block) {
    if (/^H[1-6]$/.test(block.nodeName)) return `heading${block.nodeName[1]}`;
    const ws = block.dataset.style;
    return ws && this.doc.styles.get(ws) ? ws : 'normal';
  }

  // The \pard ... of a paragraph: its style and its own formatting.
  paragraphProps(block, extra = {}) {
    const id = extra.styleId || this.styleOf(block);
    const style = this.doc.styles.get(id) || this.doc.styles.get('normal');
    let p = `\\pard\\plain\\s${this.styleIndex.get(id) ?? 0}${this.styleProps(style)}`;
    if (style.headingLevel) p += `\\outlinelevel${style.headingLevel - 1}`;
    if (extra.inTable) p += '\\intbl';
    if (extra.pageBreak) p += '\\pagebb';
    const s = block.style;
    if (s.textAlign === 'center') p += '\\qc';
    else if (s.textAlign === 'right' || s.textAlign === 'end') p += '\\qr';
    else if (s.textAlign === 'justify') p += '\\qj';
    else if (s.textAlign === 'left') p += '\\ql';
    const before = points(s.marginTop);
    const after = points(s.marginBottom);
    if (before !== null) p += `\\sb${Math.round(before * 20)}`;
    if (after !== null) p += `\\sa${Math.round(after * 20)}`;
    else if (extra.list || extra.inTable) p += '\\sa0';
    if (extra.list || extra.inTable) p += before === null ? '\\sb0' : '';
    if (s.lineHeight) {
      if (/^[\d.]+$/.test(s.lineHeight)) p += `\\sl${Math.round(parseFloat(s.lineHeight) / 1.2 * 240)}\\slmult1`;
      else if (atLeastPoints(s.lineHeight)) p += `\\sl${Math.round(atLeastPoints(s.lineHeight) * 20)}\\slmult0`;
      else {
        const v = points(s.lineHeight);
        if (v) p += `\\sl-${Math.round(v * 20)}\\slmult0`;
      }
    }
    if (!extra.list && /^H[1-6]$/.test(block.nodeName) && this.doc.page?.headingNumbering && !extra.inNote && !block.hasAttribute('data-nonum')) {
      // numbered headings: a list of the list table (without its indents)
      if (!this.headingList) {
        const holder = document.createElement('ol');
        holder.setAttribute('data-list', definitionToString(this.doc.page.headingNumbering));
        this.headingList = this.listTable(holder);
      }
      p += `\\ls${this.headingList}\\ilvl${Number(block.nodeName[1]) - 1}`;
    }
    if (extra.list) {
      const l = this.listLevels.get(extra.list)?.[extra.level];
      const indent = l ? Math.round(l.indent * 20) : 360 * (extra.level + 1);
      const first = l ? Math.round((l.pos - l.indent) * 20) : -360;
      p += `\\ls${extra.list}\\ilvl${extra.level}\\li${indent}\\fi${first}`;
    } else {
      const left = points(s.marginLeft);
      const first = points(s.textIndent);
      if (left) p += `\\li${Math.round(left * 20)}`;
      if (first) p += `\\fi${Math.round(first * 20)}`;
    }
    const right = points(s.marginRight);
    if (right) p += `\\ri${Math.round(right * 20)}`;
    const bg = cssColorToHex(s.backgroundColor);
    if (bg) p += `\\cbpat${this.color(bg)}`;
    const o = paragraphOptions(block);
    if (o.keepNext) p += '\\keepn';
    if (o.keepLines) p += '\\keep';
    p += o.widowControl ? '\\widctlpar' : '\\nowidctlpar';
    if (o.noHyphen) p += '\\hyphpar0';
    if (o.rtl) p += '\\rtlpar';
    for (const [side, b] of Object.entries(o.borders)) {
      const kind = { solid: '\\brdrs', double: '\\brdrdb', dotted: '\\brdrdot', dashed: '\\brdrdash' }[b.style] || '\\brdrs';
      p += `\\brdr${side[0]}${kind}\\brdrw${Math.round(b.width * 20)}\\brsp${Math.round(b.space * 20)}\\brdrcf${this.color(b.color)}`;
    }
    for (const x of o.tabs) {
      p += { center: '\\tqc', right: '\\tqr', decimal: '\\tqdec' }[x.align] || '';
      p += { dot: '\\tldot', hyphen: '\\tlhyph', underscore: '\\tlul' }[x.leader] || '';
      p += `\\tx${Math.round(x.pos * 20)}`;
    }
    return p;
  }

  // The formatting of a style (Word repeats it in each paragraph).
  styleProps(style) {
    let p = '';
    if (style.align === 'center') p += '\\qc';
    else if (style.align === 'right') p += '\\qr';
    else if (style.align === 'justify') p += '\\qj';
    p += `\\sb${Math.round((style.before || 0) * 20)}\\sa${Math.round((style.after || 0) * 20)}`;
    p += `\\sl${Math.round((style.lineHeight || 100) * 2.4)}\\slmult1`;
    if (style.indent) p += `\\li${Math.round(style.indent * 20)}`;
    if (style.firstLine) p += `\\fi${Math.round(style.firstLine * 20)}`;
    if (style.right) p += `\\ri${Math.round(style.right * 20)}`;
    if (style.contextual) p += '\\contextualspace';
    if (style.border) {
      const color = `\\brdrcf${this.color(style.borderColor || '#000000')}`;
      const sides = { bottom: ['b'], 'top-bottom': ['t', 'b'], box: ['t', 'l', 'b', 'r'] }[style.border] || [];
      for (const side of sides) p += `\\brdr${side}\\brdrs\\brdrw10\\brsp${side === 't' || side === 'b' ? 200 : 80}${color}`;
    }
    if (style.shading) p += `\\cbpat${this.color(style.shading)}`;
    p += this.styleChar(style);
    return p;
  }

  // The character formatting of a style; character styles only write what they change.
  styleChar(style) {
    const character = style.type === 'character';
    let c = '';
    if (!character || style.family) c += `\\f${this.font(style.family || this.doc.styles.get('normal').family || 'Calibri')}`;
    if (!character || style.size) c += `\\fs${Math.round((style.size || 11) * 2)}`;
    if (style.bold) c += '\\b';
    if (style.italic) c += '\\i';
    if (style.underline) c += '\\ul';
    if (style.color) c += `\\cf${this.color(style.color)}`;
    if (style.allCaps) c += '\\caps';
    if (style.smallCaps) c += '\\scaps';
    if (style.spacing) c += `\\expndtw${Math.round(style.spacing * 20)}`;
    if (style.vertAlign) c += style.vertAlign === 'sub' ? '\\sub' : '\\super';
    if (character && style.shading) c += `\\chcbpat${this.color(style.shading)}`;
    return c;
  }

  async paragraph(block, context, extra = {}) {
    // a drop cap: the letter in a framed paragraph of its own (as Word)
    const drop = dropCapOf(block);
    const split = drop && !extra.inTable && !context.inTable && splitFirstLetter(block);
    if (split) {
      const size = points(block.style.fontSize) || this.doc.styles.get('normal')?.size || 11;
      const letterProps = `\\pard\\plain\\s0\\keepn\\dropcapli${drop.lines}\\dropcapt${drop.mode === 'margin' ? 2 : 1}\\absw0\\wraparound\\nowrap` +
        `\\dxfrtext${Math.round(drop.gap * 20)}\\sl-${Math.round(size * 1.2 * drop.lines * 20)}\\slmult0\\sa0`;
      const letterRuns = await this.inline(split.letter, { size: Math.round(size * 1.2 * drop.lines * 2) / 2 }, context, 0);
      const rest = await this.paragraph(split.rest, context, extra);
      return `${letterProps} ${letterRuns}\\par
${rest}`;
    }
    const props = this.paragraphProps(block, { ...extra, inTable: extra.inTable || context.inTable, inNote: extra.inNote || context.inNote });
    // the language of the paragraph, if it is not the document's
    const lang = block.closest?.('[lang]')?.getAttribute('lang');
    const format = lang && lang !== this.lang && LANG_IDS[lang] ? { lang: LANG_IDS[lang] } : {};
    const runs = await this.inline(block, format, context, 0);
    return `${props} ${this.bookmarks(block)}${runs}\\par\n`;
  }

  // Bookmarks of a block (data-bookmark), as targets of internal links.
  bookmarks(block) {
    const own = block.dataset?.bookmark ? block : block.nodeName === 'P' && block.parentElement?.nodeName === 'LI' && !block.previousElementSibling ? block.parentElement : null;
    return (own?.dataset.bookmark || '').split(' ').filter(Boolean)
      .map((n) => `{\\*\\bkmkstart ${rtfText(n)}}{\\*\\bkmkend ${rtfText(n)}}`).join('');
  }

  async inline(node, format, context, depth) {
    if (depth > 40) return '';
    let out = '';
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        const text = child.data.replace(/​/g, '');
        if (!text) continue;
        out += this.run(text, format, context);
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = child.nodeName;
      if (tag === 'UL' || tag === 'OL' || tag === 'TABLE') continue;
      if (tag === 'BR') {
        if (child.nextSibling) out += '\\line ';
        continue;
      }
      if (tag === 'IMG') {
        out += await this.picture(child);
        continue;
      }
      if (isMath(child)) {
        // a formula (math.js) as RTF math (the groups of Office Math)
        out += ommlToRtf(toOmml(treeOf(child), { display: child.dataset.display === 'block' }), rtfText);
        continue;
      }
      const fieldInstr = tag === 'SPAN' ? fieldInstruction(child) : null;
      if (fieldInstr) {
        // caption numbers and formulas as fields with their result
        const inner = await this.inline(child, mergeFormat(format, child), context, depth + 1);
        out += `{\\field{\\*\\fldinst {${rtfText(fieldInstr)}}}{\\fldrslt {${inner}}}}`;
        continue;
      }
      if (tag === 'SUP' && child.classList.contains('ws-note')) {
        if (!context.inNote) out += await this.note(child);
        continue;
      }
      if (tag === 'A' && child.getAttribute('href')) {
        const href = child.getAttribute('href');
        const instr = href.startsWith('#') ? `HYPERLINK \\l "${href.slice(1)}"` : `HYPERLINK "${href}"`;
        const inner = await this.inline(child, { ...mergeFormat(format, child), link: true }, context, depth + 1);
        out += `{\\field{\\*\\fldinst {${rtfText(instr)}}}{\\fldrslt {${inner}}}}`;
        continue;
      }
      if (tag === 'INS' || tag === 'DEL') {
        // tracked changes (revisions.js)
        const author = child.dataset.author || '';
        if (!this.revAuthors.includes(author)) this.revAuthors.push(author);
        out += await this.inline(child, { ...format, rev: tag === 'INS' ? 'ins' : 'del', revAuthor: this.revAuthors.indexOf(author) + 1, revDate: dttm(child.dataset.date) }, context, depth + 1);
        continue;
      }
      if (/^(P|H[1-6]|DIV|LI)$/.test(tag) && out) out += '\\line ';
      const commentId = this.body?.contains(child) ? Number(child.dataset.comment) : 0;
      const comment = commentId ? this.comments.get(commentId) : null;
      if (comment && !this.commentStarted.has(commentId)) {
        this.commentStarted.add(commentId);
        out += `{\\*\\atrfstart ${commentId}}`;
      }
      const charStyle = tag === 'SPAN' && child.dataset.style ? this.doc.styles.get(child.dataset.style) : null;
      if (charStyle?.type === 'character') {
        out += `{\\cs${this.styleIndex.get(charStyle.id)}${this.styleChar(charStyle)} ${await this.inline(child, mergeFormat(format, child), context, depth + 1)}}`;
      } else {
        out += await this.inline(child, mergeFormat(format, child), context, depth + 1);
      }
      if (comment && this.commentLast.get(commentId) === child) out += this.annotations(commentId);
    }
    return out;
  }

  // Page borders of the section, measured from the page edge (\\pgbrdropt32).
  pageBorder(b) {
    if (!b || !b.style || b.style === 'none') return '';
    const kind = { solid: '\\brdrs', double: '\\brdrdb', dotted: '\\brdrdot', dashed: '\\brdrdash' }[b.style] || '\\brdrs';
    const side = (s) => `\\pgbrdr${s}${kind}\\brdrw${Math.round((b.width || 1) * 20)}\\brsp${Math.round((b.offset ?? 24) * 20)}\\brdrcf${this.color(b.color || '#000000')}`;
    return `\\pgbrdropt32${side('t')}${side('l')}${side('b')}${side('r')}`;
  }

  run(text, f, context) {
    let p = '';
    if (f.font) p += `\\f${this.font(f.font)}`;
    if (f.size) p += `\\fs${Math.round(f.size * 2)}`;
    if (f.bold !== undefined) p += f.bold ? '\\b' : '\\b0';
    if (f.italic !== undefined) p += f.italic ? '\\i' : '\\i0';
    if (f.underline) {
      p += RTF_UNDERLINE[f.underline] || '\\ul';
      if (f.underlineColor) p += `\\ulc${this.color(f.underlineColor)}`;
    } else if (f.underline === null) p += '\\ulnone';
    if (f.strike) p += f.dstrike ? '\\striked1' : '\\strike';
    if (f.color) p += `\\cf${this.color(f.color)}`;
    else if (f.link) p += `\\cf${this.color('#0563c1')}\\ul`;
    if (f.background) p += `\\chcbpat${this.color(f.background)}\\highlight${this.color(f.background)}`;
    if (f.vertAlign === 'superscript') p += '\\super';
    else if (f.vertAlign === 'subscript') p += '\\sub';
    if (f.caps) p += '\\caps';
    if (f.smallCaps) p += '\\scaps';
    if (f.spacing) p += `\\expndtw${Math.round(f.spacing * 20)}`;
    if (f.outline) p += '\\outl';
    if (f.emboss) p += '\\embo';
    else if (f.engrave) p += '\\impr';
    else if (f.shadow) p += '\\shad';
    if (f.hidden) p += '\\v';
    if (f.charBorder) p += '\\chbrdr\\brdrs\\brdrw10';
    if (f.emphasis) p += { dot: '\\accdot', disc: '\\accdot', circle: '\\acccircle', accent: '\\acccomma' }[f.emphasis];
    if (f.raise && !f.vertAlign) p += f.raise > 0 ? `\\up${Math.round(f.raise * 2)}` : `\\dn${Math.round(-f.raise * 2)}`;
    if (f.rev === 'ins') p += `\\revised\\revauth${f.revAuthor}${f.revDate ? `\\revdttm${f.revDate}` : ''}`;
    else if (f.rev === 'del') p += `\\deleted\\revauthdel${f.revAuthor}${f.revDate ? `\\revdttmdel${f.revDate}` : ''}`;
    if (f.noProof) p += '\\noproof';
    if (typeof f.lang === 'number') p += `\\lang${f.lang}`;
    else if (f.lang && LANG_IDS[f.lang] && f.lang !== this.lang) p += `\\lang${LANG_IDS[f.lang]}`;
    let body = rtfText(text);
    if (context.fields) {
      body = body.replace(/\{PAGE\}|\\\{PAGE\\\}/g, '{\\field{\\*\\fldinst { PAGE }}{\\fldrslt {1}}}')
        .replace(/\\\{PAGES\\\}/g, '{\\field{\\*\\fldinst { NUMPAGES }}{\\fldrslt {1}}}');
    }
    return p ? `{${p} ${body}}` : body;
  }

  // ---- lists --------------------------------------------------------------

  async list(list, depth, context, pageBreak) {
    const ls = this.listTable(list);
    let out = '';
    const walk = async (element, level) => {
      for (const li of element.children) {
        if (li.nodeName !== 'LI') continue;
        const blocks = [...li.children].filter((c) => /^(P|H[1-6]|DIV)$/.test(c.nodeName));
        const loose = [...li.childNodes].some((n) => (n.nodeType === 3 && n.data.trim()) ||
          (n.nodeType === 1 && !/^(P|H[1-6]|DIV|UL|OL|TABLE)$/.test(n.nodeName)));
        if (blocks.length && !loose) {
          for (const [i, p] of blocks.entries()) {
            out += await this.paragraph(p, context, i === 0 ? { list: ls, level, pageBreak } : { pageBreak: false });
            pageBreak = false;
          }
        } else {
          out += await this.paragraph(li, context, { list: ls, level, pageBreak });
          pageBreak = false;
        }
        for (const nested of li.children) {
          if (nested.nodeName === 'UL' || nested.nodeName === 'OL') await walk(nested, Math.min(8, level + 1));
          else if (nested.nodeName === 'TABLE') out += await this.table(nested, depth + 1, context);
        }
      }
    };
    await walk(list, 0);
    return out;
  }

  // A list of the list table (Word's numbering in RTF) from the definition of a list (lists.js);
  // a list that continues the numbering of the one before uses its list.
  listTable(list) {
    const levels = definitionOf(list);
    const key = JSON.stringify(levels);
    this.listKeys = this.listKeys || new Map();
    this.listLevels = this.listLevels || new Map();
    if (list.hasAttribute('data-continue') && this.listKeys.has(key)) return this.listKeys.get(key);
    const id = ++this.listCount;
    const hex = (n) => `\\'${n.toString(16).padStart(2, '0')}`;
    let xml = `{\\list\\listtemplateid${1000 + id}`;
    levels.forEach((l, level) => {
      const start = level === 0 && list.hasAttribute('start') && !list.hasAttribute('data-continue') ? list.start : l.start;
      const common = `\\leveljc${{ left: 0, center: 1, right: 2 }[l.align]}\\levelfollow${{ tab: 0, space: 1, nothing: 2 }[l.follow]}` +
        `\\levelstartat${Math.max(0, start)}${l.legal ? '\\levellegal1' : ''}${level > 0 && l.restart === 0 ? '\\levelnorestart1' : ''}`;
      const font = l.font ? `\\f${this.font(l.font)}` : '';
      const fmt = `${font}${l.bold ? '\\b' : ''}${l.italic ? '\\i' : ''}\\fi${Math.round((l.pos - l.indent) * 20)}\\li${Math.round(l.indent * 20)}`;
      if (l.format === 'bullet') {
        const picture = l.picture ? this.listPicture(l.picture) : -1;
        xml += `{\\listlevel\\levelnfc23\\levelnfcn23${common}${picture >= 0 ? `\\levelpicture${picture}` : ''}` +
          `{\\leveltext \\'01${rtfText(l.text || '•')};}{\\levelnumbers ;}${fmt}}`;
        return;
      }
      // \leveltext: the length, then the text with \'0N for the number of level N;
      // \levelnumbers: the positions of the numbers in it
      let text = '';
      let numbers = '';
      let length = 0;
      for (const part of l.text.split(/(%[1-9])/)) {
        if (!part) continue;
        const m = /^%([1-9])$/.exec(part);
        if (m && Number(m[1]) - 1 <= level) {
          length++;
          text += hex(Number(m[1]) - 1);
          numbers += hex(length);
        } else if (!m) {
          for (const ch of part) {
            length++;
            text += rtfText(ch);
          }
        }
      }
      const nfc = l.format === 'none' ? 255 : NFC[l.format] ?? 0;
      xml += `{\\listlevel\\levelnfc${nfc}\\levelnfcn${nfc}${common}{\\leveltext ${hex(length)}${text};}{\\levelnumbers ${numbers};}${fmt}}`;
    });
    xml += `{\\listname ;}\\listid${id}}`;
    this.lists.push(xml);
    this.listKeys.set(key, id);
    this.listLevels.set(id, levels);
    return id;
  }

  // ---- tables -------------------------------------------------------------

  async table(table, depth, context) {
    const grid = tableGrid(table);
    if (!grid.rows || !grid.columns) return '';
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
    const starts = new Map(grid.cells.map((c) => [`${c.row}:${c.column}`, c.cell]));
    const startRow = new Map(grid.cells.map((c) => [c.cell, c.row]));
    const headerRows = table.tHead ? table.tHead.rows.length : 0;
    const rows = [...table.rows].filter((r) => r.closest('table') === table);
    const center = table.style.marginLeft === 'auto' && table.style.marginRight === 'auto';
    const right = table.style.marginLeft === 'auto' && !center;
    const left = !center && !right && parseFloat(table.style.marginLeft) > 0 ? Math.round(parseFloat(table.style.marginLeft) * PX_TWIPS) : 0;
    const first = table.querySelector('td, th');
    const pad = first ? parseFloat(first.style.paddingLeft || first.style.padding) : NaN;
    const padding = Number.isFinite(pad) ? `\\trpaddl${Math.round(pad * PX_TWIPS)}\\trpaddr${Math.round(pad * PX_TWIPS)}\\trpaddfl3\\trpaddfr3` : '';
    let out = '';
    for (let r = 0; r < grid.rows; r++) {
      let def = `\\trowd\\trgaph60\\trleft${left}${center ? '\\trqc' : right ? '\\trqr' : ''}${r < headerRows ? '\\trhdr' : ''}${padding}`;
      if (rows[r]?.style.breakInside === 'avoid') def += '\\trkeep';
      // the title of the table (alternative text): a destination of Words, skipped by others
      if (r === 0 && table.getAttribute('data-title')) def += `{\\*\\wstbltitle ${rtfText(table.getAttribute('data-title'))}}`;
      // the table style (its look is in the cells; the name lets Words edit it again)
      if (r === 0 && table.hasAttribute('data-table-style')) {
        def += `{\\*\\wstblstyle ${rtfText(`${table.getAttribute('data-table-style')}|${table.getAttribute('data-table-look') || ''}`)}}`;
      }
      const h = parseFloat(rows[r]?.style.height);
      if (h) def += `\\trrh${Math.round(h * PX_TWIPS)}`;
      let x = left / PX_TWIPS;
      let cells = '';
      for (let c = 0; c < grid.columns; c++) {
        const cell = grid.taken[r]?.[c];
        x += widths[c];
        const startsHere = cell && starts.get(`${r}:${c}`) === cell;
        let cd = '';
        if (cell) {
          const firstCol = c === 0 || grid.taken[r][c - 1] !== cell;
          if (!firstCol) cd += '\\clmrg';
          else if ((cell.colSpan || 1) > 1) cd += '\\clmgf';
          if ((cell.rowSpan || 1) > 1) cd += startRow.get(cell) === r ? '\\clvmgf' : '\\clvmrg';
          cd += this.cellBorders(cell);
          const bg = cssColorToHex(cell.style.backgroundColor);
          if (bg) cd += `\\clcbpat${this.color(bg)}`;
          // text direction: top to bottom (\\cltxtbrl) or bottom to top (\\cltxbtlr)
          if (cell.dataset.textDir === 'down') cd += '\\cltxtbrl';
          else if (cell.dataset.textDir === 'up') cd += '\\cltxbtlr';
          if (cell.style.verticalAlign === 'middle') cd += '\\clvertalc';
          else if (cell.style.verticalAlign === 'bottom') cd += '\\clvertalb';
        }
        def += `${cd}\\cellx${Math.round(x * PX_TWIPS)}`;
        // the content: in the first cell of a merge only
        let body = '';
        if (startsHere) {
          const holder = document.createElement('div');
          if ([...cell.childNodes].some((n) => (n.nodeType === Node.TEXT_NODE && n.data.trim()) || (n.nodeType === 1 && !/^(P|H[1-6]|UL|OL|TABLE|DIV|PRE|BLOCKQUOTE)$/.test(n.nodeName)))) {
            const p = document.createElement('p');
            for (const n of cell.childNodes) p.append(n.cloneNode(true));
            holder.append(p);
          } else {
            for (const n of cell.childNodes) {
              // nested tables are written as their text
              if (n.nodeName === 'TABLE') {
                for (const row of n.rows) {
                  const p = document.createElement('p');
                  p.textContent = [...row.cells].map((x2) => x2.textContent).join('\t');
                  holder.append(p);
                }
              } else {
                holder.append(n.cloneNode(true));
              }
            }
          }
          cellTextFormat(cell, holder);
          body = await this.blocks(holder, depth + 1, { ...context, inTable: true });
          // the last paragraph of a cell ends with \cell instead of \par
          body = body.replace(/\\par\n$/, '');
        }
        if (!body) body = '\\pard\\plain\\intbl\\s0 ';
        cells += `${body}\\cell\n`;
      }
      out += `${def}\n${cells}\\pard\\plain\\intbl ${def}\\row\n`;
    }
    return `${out}\\pard\\plain\\s0\n`;
  }

  cellBorders(cell) {
    let out = '';
    for (const [side, code] of [['Top', 't'], ['Left', 'l'], ['Bottom', 'b'], ['Right', 'r']]) {
      const style = cell.style[`border${side}Style`];
      if (style === 'none' || style === 'hidden') {
        out += `\\clbrdr${code}\\brdrnone`;
        continue;
      }
      const width = parseFloat(cell.style[`border${side}Width`]) || 1;
      const kind = style === 'double' ? '\\brdrdb' : style === 'dotted' ? '\\brdrdot' : style === 'dashed' ? '\\brdrdash' : '\\brdrs';
      const color = cssColorToHex(cell.style[`border${side}Color`]) || '#808080';
      out += `\\clbrdr${code}${kind}\\brdrw${Math.max(5, Math.round((style === 'double' ? width / 3 : width) * PX_TWIPS))}\\brdrcf${this.color(color)}`;
    }
    return out;
  }

  contentWidthPx() {
    const [w] = pageSizeMm(this.doc.page);
    const m = this.doc.page.margins;
    return (w - m.left - m.right) * 96 / 25.4;
  }

  // ---- pictures and notes -------------------------------------------------

  // A picture bullet in \\listpicture (PNG or JPEG). Returns its index, or -1.
  listPicture(dataUrl) {
    const m = /^data:image\/(png|jpeg);base64,(.*)$/.exec(dataUrl);
    if (!m) return -1;
    this.listPictures = this.listPictures || [];
    this.listPictureUrls = this.listPictureUrls || [];
    const known = this.listPictureUrls.indexOf(dataUrl);
    if (known >= 0) return known;
    const bytes = atob(m[2]);
    let hex = '';
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes.charCodeAt(i).toString(16).padStart(2, '0');
      if (i % 64 === 63) hex += '\n';
    }
    this.listPictures.push(`{\\*\\shppict{\\pict\\${m[1] === 'png' ? 'pngblip' : 'jpegblip'}\\picwgoal180\\pichgoal180\n${hex}}}`);
    this.listPictureUrls.push(dataUrl);
    return this.listPictures.length - 1;
  }

  // A text box (textboxes.js): a shape with text (\\shp, \\shptxt) in an empty paragraph of its own;
  // in a note, a table cell or a list its paragraphs are written instead.
  async textBox(box, depth, context, pageBreak) {
    if (context.inNote || context.inTextBox || depth > 0) return this.blocks(box, depth + 1, context);
    const p = textBoxProps(box);
    const tw = (px) => Math.round(px * PX_TWIPS);
    const height = p.height || box.getBoundingClientRect().height || 60;
    const free = p.wrap === 'front' || p.wrap === 'behind';
    const left = free ? tw(p.x) : 0;
    const top = free ? tw(p.y) : 0;
    const wr = free ? 3 : p.wrap === 'block' ? 1 : 2;
    const bgr = (hex) => String(parseInt(hex.slice(5, 7) + hex.slice(3, 5) + hex.slice(1, 3), 16));
    const sp = (name, value) => `{\\sp{\\sn ${name}}{\\sv ${value}}}`;
    const n = (this.shapeCount = (this.shapeCount || 0) + 1);
    let props = sp('shapeType', 202) + sp('fFitShapeToText', p.height ? 0 : 1);
    if (!free) props += sp('posh', p.wrap === 'right' ? 3 : 1) + sp('posrelh', 2) + sp('posv', 1) + sp('posrelv', 2);
    props += p.fill ? sp('fillColor', bgr(p.fill)) + sp('fFilled', 1) : sp('fFilled', 0);
    props += p.border ? sp('lineColor', bgr(p.border)) + sp('fLine', 1) : sp('fLine', 0);
    props += sp('dxTextLeft', 66675) + sp('dxTextRight', 66675) + sp('dyTextTop', 38100) + sp('dyTextBottom', 38100);
    const content = await this.blocks(box, depth + 1, { ...context, inTextBox: true });
    return `\\pard\\plain\\s0${pageBreak ? '\\pagebb' : ''}\\sl20\\slmult0\\sa0 {\\shp{\\*\\shpinst\\shpleft${left}\\shptop${top}\\shpright${left + tw(p.width)}\\shpbottom${top + tw(height)}` +
      `\\shpfhdr0\\shpbxcolumn\\shpbxignore\\shpbypara\\shpbyignore\\shpwr${wr}\\shpwrk0\\shpfblwtxt${p.wrap === 'behind' ? 1 : 0}\\shpz${n}\\shplid${1024 + n}` +
      `${props}{\\shptxt ${content}}}}\\par\n`;
  }

  async picture(img) {
    // the picture style (border, rounded corners, shadow) is drawn into the picture
    const baked = await bakePictureStyle(img).catch(() => null);
    const data = await imageToPngBase64(baked ? baked.src : img.getAttribute('src'));
    if (!data) return '';
    const bytes = atob(data);
    let hex = '';
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes.charCodeAt(i).toString(16).padStart(2, '0');
      if (i % 64 === 63) hex += '\n';
    }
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
    const nw = baked ? w : img.naturalWidth || w;
    const nh = baked ? h : img.naturalHeight || h;
    // the alternative text, and the wrapping of the picture as properties of Words (other
    // programs ignore them and show the picture in the line)
    const alt = img.getAttribute('alt');
    const sp = (name, value) => `{\\sp{\\sn ${name}}{\\sv ${value}}}`;
    let pp = alt ? sp('wzDescription', rtfText(alt)) : '';
    const wrap = img.dataset.wrap;
    if (wrap && wrap !== 'inline' && /^(left|right|block|behind|front)$/.test(wrap)) {
      pp += sp('wsWrap', wrap);
      if (img.dataset.align && /^(left|center|right)$/.test(img.dataset.align)) pp += sp('wsAlign', img.dataset.align);
      for (const [key, name] of [['offsetX', 'wsOffsetX'], ['offsetY', 'wsOffsetY']]) {
        const v = Math.round(Number(img.dataset[key]));
        if (Number.isFinite(v) && v) pp += sp(name, v);
      }
    }
    // an online video and the playback options (media.js)
    if (img.dataset.mediaUrl) pp += sp('wsMediaUrl', rtfText(img.dataset.mediaUrl));
    if (img.dataset.mediaUrl || img.dataset.media) {
      for (const [key, name] of [['mediaLoop', 'wsMediaLoop'], ['mediaStart', 'wsMediaStart'], ['mediaEnd', 'wsMediaEnd'], ['mediaVolume', 'wsMediaVolume'], ['mediaMuted', 'wsMediaMuted']]) {
        if (img.dataset[key]) pp += sp(name, rtfText(img.dataset[key]));
      }
    }
    const props = pp ? `{\\*\\picprop${pp}}` : '';
    return `{\\*\\shppict{\\pict${props}\\pngblip\\picw${Math.round(nw)}\\pich${Math.round(nh)}\\picwgoal${Math.round(w * PX_TWIPS)}\\pichgoal${Math.round(h * PX_TWIPS)}\n${hex}}}`;
  }

  async note(mark) {
    const kind = kindOf(mark);
    const holder = document.createElement('div');
    holder.append(sanitizeFragment(mark.dataset.note || '<p></p>'));
    if (!holder.firstElementChild) holder.append(document.createElement('p'));
    let body = await this.blocks(holder, 1, { inNote: true });
    // the number at the start of the note text, the note's paragraphs in a smaller size
    // a custom mark stands as text where the number would be
    const custom = customMark(mark);
    const number = custom ? `{\\super ${rtfText(custom)}}` : '{\\super\\chftn}';
    body = body.replace(/\\par\n$/, '').replace(/(\\pard\\plain[^ ]*) /, `$1 ${number} `);
    return `${number}{\\footnote${kind === 'end' ? '\\ftnalt' : ''}${body}}`;
  }

  // ---- the document -------------------------------------------------------

  styleSheet() {
    let out = '{\\stylesheet';
    this.doc.styles.styles.forEach((style, i) => {
      const index = style.id === 'normal' ? 0 : i;
      this.styleIndex.set(style.id, index);
    });
    for (const style of this.doc.styles.styles) {
      const index = this.styleIndex.get(style.id);
      const name = isBuiltIn(style.id) ? WORD_STYLE_NAMES[style.id] : (style.name || style.id);
      const quick = style.quick ? '\\sqformat' : '';
      if (style.type === 'character') {
        out += `{\\*\\cs${index}\\additive${this.styleChar(style)}${quick} ${rtfText(name)};}`;
        continue;
      }
      const next = this.styleIndex.get(style.next) ?? 0;
      out += `{\\s${index}${this.styleProps(style)}${style.headingLevel ? `\\outlinelevel${style.headingLevel - 1}` : ''}` +
        `${index ? '\\sbasedon0' : ''}\\snext${next}${quick} ${rtfText(name)};}`;
    }
    return `${out}}`;
  }

  async write() {
    const doc = this.doc;
    const sheet = this.styleSheet();
    const holder = document.createElement('div');
    holder.append(sanitizeFragment(doc.html));
    this.prepareComments(holder);
    // Sections with columns: \sect ends one, \sectd and the columns start the next.
    const groups = sectionGroups(holder);
    let body = '';
    for (let i = 0; i < groups.length; i++) {
      const part = document.createElement('div');
      part.append(...groups[i].nodes);
      if (i > 0) body += `\\sect\u0000SECT${i}\u0000\n`;
      body += await this.blocks(part, 0, {});
    }
    const hf = doc.hf;
    let headers = '';
    const mark = watermarkShape(doc.page);
    for (const part of ['header', 'footer']) {
      for (const [kind, word] of [['primary', part], ['first', `${part}f`], ['even', `${part}l`]]) {
        const html = hf[part][kind];
        // the watermark stands in every header (as Word writes it)
        const withMark = part === 'header' && mark && (kind === 'primary' || (kind === 'first' && hf.differentFirstPage) || (kind === 'even' && hf.differentOddEven));
        if (!html && !withMark) continue;
        if (kind === 'first' && !hf.differentFirstPage) continue;
        if (kind === 'even' && !hf.differentOddEven) continue;
        const h = document.createElement('div');
        h.append(sanitizeFragment(html || ''));
        const text = await this.blocks(h, 1, { inNote: true, fields: true });
        // with different odd and even pages, Word reads \headerr for the odd ones
        const name = kind === 'primary' && hf.differentOddEven ? `${part}r` : word;
        headers += `{\\${name}${withMark ? `{${mark}}` : ''}${text.replace(/\\par\n$/, '')}\\par}\n`;
      }
    }
    const [w, h] = pageSizeMm(doc.page);
    const m = doc.page.margins;
    const formats = cleanNoteFormats(doc.noteFormats || defaultNoteFormats());
    const page = `\\paperw${Math.round(w * MM_TWIPS)}\\paperh${Math.round(h * MM_TWIPS)}\\margl${Math.round(m.left * MM_TWIPS)}` +
      `\\margr${Math.round(m.right * MM_TWIPS)}\\margt${Math.round(m.top * MM_TWIPS)}\\margb${Math.round(m.bottom * MM_TWIPS)}` +
      `${doc.page.orientation === 'landscape' ? '\\landscape' : ''}${hf.differentOddEven ? '\\facingp' : ''}` +
      `\\fet2${formats.footPos === 'text' ? '\\ftntj' : '\\ftnbj'}${formats.endPos === 'section' ? '\\aendnotes' : '\\aenddoc'}\\ftnn${NOTE_FORMATS[formats.foot] || 'ar'}\\aftnn${NOTE_FORMATS[formats.end] || 'ruc'}` +
      `\\ftnstart${formats.footStart}\\aftnstart${formats.endStart}${formats.footRestart === 'page' ? '\\ftnrstpg' : '\\ftnrstcont'}` +
      `${doc.page.hyphenate ? '\\hyphauto1' : ''}` +
      // the gutter; at the top only with an own destination (Word has no control word for it in RTF)
      `${doc.page.gutter ? `\\gutter${Math.round(doc.page.gutter * MM_TWIPS)}${doc.page.gutterPos === 'top' ? '{\\*\\wsguttertop}' : ''}` : ''}`;
    const section = `\\sectd\\pgwsxn${Math.round(w * MM_TWIPS)}\\pghsxn${Math.round(h * MM_TWIPS)}${doc.page.orientation === 'landscape' ? '\\lndscpsxn' : ''}` +
      this.pageBorder(doc.page.border) +
      `${hf.differentFirstPage ? '\\titlepg' : ''}${PAGE_FORMATS[hf.numberFormat] || '\\pgndec'}${hf.firstNumber !== 1 ? `\\pgnrestart\\pgnstarts${hf.firstNumber}` : ''}`;
    // the separator line of the footnotes (Word's \\ftnsep): a paragraph with a top border of the
    // chosen length, weight and colour (or none)
    const d = defaultNoteFormats();
    let ftnsep = '';
    if (formats.ruleLength !== d.ruleLength || formats.ruleWidth !== d.ruleWidth || formats.ruleColor !== d.ruleColor) {
      const textTwips = (w - m.left - m.right) * MM_TWIPS;
      const right = Math.round(textTwips * (100 - formats.ruleLength) / 100);
      ftnsep = formats.ruleWidth > 0 && formats.ruleLength > 0
        ? `{\\*\\ftnsep\\pard\\plain\\ri${right}\\sl-20\\slmult0\\brdrt\\brdrs\\brdrw${Math.max(1, Math.round(formats.ruleWidth * 20))}\\brdrcf${this.color(formats.ruleColor)}\\fs2 \\par}\n`
        : '{\\*\\ftnsep\\pard\\plain\\fs2 \\par}\n';
    }
    // the tables last: fonts and colours are collected while writing
    const fonts = `{\\fonttbl${this.fonts.map((f, i) => `{\\f${i}\\fnil\\fcharset0 ${rtfText(f)};}`).join('')}}`;
    const colors = `{\\colortbl ;${this.colors.map((c) => `\\red${parseInt(c.slice(1, 3), 16)}\\green${parseInt(c.slice(3, 5), 16)}\\blue${parseInt(c.slice(5, 7), 16)};`).join('')}}`;
    const pictures = this.listPictures?.length ? `{\\*\\listpicture${this.listPictures.join('')}}` : '';
    const lists = this.lists.length ? `{\\*\\listtable${pictures}${this.lists.join('')}}{\\*\\listoverridetable${this.lists.map((_, i) => `{\\listoverride\\listid${i + 1}\\listoverridecount0\\ls${i + 1}}`).join('')}}` : '';
    const props = cleanProperties(doc.properties);
    const info = `{\\info${['title', 'subject', 'author', 'keywords'].map((k) => (props[k] ? `{\\${k} ${rtfText(props[k])}}` : '')).join('')}` +
      '{\\*\\generator AUTEVICO Bureau Words;}}';
    // the page colour (Word: a background shape, shown with \\viewbksp1)
    const bgr = /^#[0-9a-f]{6}$/i.test(doc.page.color || '')
      ? parseInt(doc.page.color.slice(5, 7) + doc.page.color.slice(3, 5) + doc.page.color.slice(1, 3), 16) : null;
    const background = bgr === null ? '' : `\\viewbksp1{\\*\\background{\\shp{\\*\\shpinst{\\sp{\\sn shapeType}{\\sv 1}}{\\sp{\\sn fFilled}{\\sv 1}}{\\sp{\\sn fillColor}{\\sv ${bgr}}}}}}\n`;
    const cols = (def) => (def && def.count > 1
      ? `\\cols${def.count}\\colsx${Math.round(def.gap * MM_TWIPS)}${def.separator ? '\\linebetcol' : ''}` : '');
    body = body.replace(/\u0000SECT(\d+)\u0000/g, (_, i) => section + cols(groups[Number(i)].def));
    const rtf = `{\\rtf1\\ansi\\ansicpg1252\\deff0${LANG_IDS[this.lang] ? `\\deflang${LANG_IDS[this.lang]}` : ''}\\uc1\n${fonts}\n${colors}\n${sheet}\n${lists}\n${this.revAuthors.length ? `{\\*\\revtbl {Unknown;}${this.revAuthors.map((a) => `{${rtfText(a)};}`).join('')}}\n` : ''}${info}\n${background}${doc.trackChanges ? '\\revisions' : ''}${page}\n${ftnsep}${section}${cols(groups[0].def)}\n${headers}${body}}\n`;
    return new TextEncoder().encode(rtf);
  }
}

// doc: {html, page, hf, styles, noteFormats, title}. Returns the bytes of the file.
export async function writeRtf(doc) {
  return new RtfWriter(doc).write();
}

// A text watermark as Word writes it in RTF: a WordArt shape (type 136) behind the text of the header,
// in the middle of the page.
function watermarkShape(page) {
  const m = page?.watermark;
  if (!m?.text) return '';
  const [w, h] = pageSizeMm(page);
  const diagonal = m.layout !== 'horizontal';
  const width = Math.round((diagonal ? Math.hypot(w, h) * 0.6 : w * 0.75) * MM_TWIPS);
  const height = Math.round(width / Math.max(3, [...m.text].length) * 1.4);
  const hex = /^#[0-9a-f]{6}$/i.test(m.color || '') ? m.color : '#c0c0c0';
  const bgr = parseInt(hex.slice(5, 7) + hex.slice(3, 5) + hex.slice(1, 3), 16);
  const sp = (n, v) => `{\\sp{\\sn ${n}}{\\sv ${v}}}`;
  return `\\shp{\\*\\shpinst\\shpleft${-Math.round(width / 2)}\\shptop${-Math.round(height / 2)}\\shpright${Math.round(width / 2)}\\shpbottom${Math.round(height / 2)}` +
    `\\shpfhdr1\\shpbxmargin\\shpbxignore\\shpbymargin\\shpbyignore\\shpwr3\\shpwrk0\\shpfblwtxt1\\shpz0` +
    sp('shapeType', 136) + sp('rotation', diagonal ? 315 * 65536 : 0) + sp('gtextUNICODE', rtfText(m.text)) + sp('gtextFont', rtfText(m.font || 'Calibri')) +
    sp('gtextFBold', 1) + sp('fillColor', bgr) + sp('fillOpacity', m.semitransparent === false ? 65536 : 32768) + sp('fLine', 0) +
    sp('posh', 2) + sp('posrelh', 0) + sp('posv', 2) + sp('posrelv', 0) + sp('fBehindDocument', 1) + sp('wzName', 'PowerPlusWaterMarkObject1') + '}';
}
