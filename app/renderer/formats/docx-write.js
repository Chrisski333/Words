// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Writing Word documents (.docx). The document (Words' HTML) is walked block by block:
// paragraphs and headings become <w:p> with their style, lists use numbering definitions
// (numbering.xml), tables keep merged cells, widths, colours and borders, pictures are stored
// as PNG in word/media. Footnotes, endnotes, headers and footers (with PAGE and NUMPAGES fields),
// the page setup and the paragraph styles are written as well.

import { cellTextFormat, tableLook, wordTableStyle } from '../tables.js';
import { fieldInstruction } from '../captions.js';
import { pictureStyleOf } from '../images.js';
import { docxCols, sectionGroups } from '../columns.js';
import { dropCapOf, mergeEffects, paragraphOptions, splitFirstLetter } from '../formatting.js';
import { cssToFeatures, ligatureChoice } from '../typography.js';
import { ZipWriter } from './zip.js';
import { imageToPngBase64, tableGrid, cssColorToHex, cleanProperties } from './txtp.js';
import { pageSizeMm } from '../pages.js';
import { sanitizeFragment } from '../sanitize.js';
import { DOCX_FORMATS, definitionOf, definitionToString } from '../lists.js';
import { cleanNoteFormats, customMark, defaultNoteFormats, kindOf } from '../notes.js';
import { WORD_STYLE_IDS, WORD_STYLE_NAMES, atLeastPoints, isBuiltIn } from '../styles.js';
import { isTextBox, textBoxProps } from '../textboxes.js';
import { isMath, toOmml, treeOf } from '../math.js';
import { mediaOptions, mimeOf, parseOnlineVideo } from '../media.js';

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" ' +
  'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" ' +
  'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" ' +
  'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" ' +
  'xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" ' +
  'xmlns:w10="urn:schemas-microsoft-com:office:word" ' +
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="w14"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
// the extension of Words on a picture with audio or video (docx-read.js)
const WS_MEDIA_EXT = '{6F3D1B5C-2A4E-4C8B-9E71-5D0A3C7B8E21}';
// numbering.xml also holds picture bullets (VML)
const NUMBERING_NS = NS;  // NS has the VML namespaces of picture bullets
// number formats that Word 2010 writes as a custom format with a fallback
const CUSTOM_FORMATS = { 'decimal-zero3': '001, 002, 003, ...', 'decimal-zero4': '0001, 0002, 0003, ...' };
const MM_TWIPS = 1440 / 25.4;
const PX_TWIPS = 15;
const PX_EMU = 9525;
const MAX_DEPTH = 20;

const NOTE_FORMATS = { arabic: 'decimal', roman: 'upperRoman', lowerRoman: 'lowerRoman', lower: 'lowerLetter', upper: 'upperLetter', symbols: 'chicago' };

// w:footnotePr / w:endnotePr of the note options (in the order of the schema: pos, numFmt,
// numStart, numRestart), with "extra" (the ids of the separators in the settings).
function notePrXml(kind, formats, extra = '') {
  const f = cleanNoteFormats(formats);
  if (kind === 'foot') {
    return `<w:footnotePr>${f.footPos === 'text' ? '<w:pos w:val="beneathText"/>' : ''}<w:numFmt w:val="${NOTE_FORMATS[f.foot] || 'decimal'}"/>` +
      `${f.footStart !== 1 ? `<w:numStart w:val="${f.footStart}"/>` : ''}${f.footRestart === 'page' ? '<w:numRestart w:val="eachPage"/>' : ''}${extra}</w:footnotePr>`;
  }
  return `<w:endnotePr>${f.endPos === 'section' ? '<w:pos w:val="sectEnd"/>' : ''}<w:numFmt w:val="${NOTE_FORMATS[f.end] || 'upperRoman'}"/>${f.endStart !== 1 ? `<w:numStart w:val="${f.endStart}"/>` : ''}${extra}</w:endnotePr>`;
}
const PAGE_FORMATS = { arabic: 'decimal', roman: 'upperRoman', lowerRoman: 'lowerRoman', lower: 'lowerLetter', upper: 'upperLetter' };

function esc(text) {
  return String(text).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function twips(px) {
  return Math.round(px * PX_TWIPS);
}

// A CSS length in points (pt, px, em relative to 11 pt).
export function points(value) {
  if (!value) return null;
  const n = parseFloat(value);
  if (!Number.isFinite(n)) return null;
  if (value.endsWith('px')) return n * 0.75;
  if (value.endsWith('em')) return n * 11;
  if (value.endsWith('cm')) return n * 72 / 2.54;
  if (value.endsWith('mm')) return n * 72 / 25.4;
  return n;  // pt
}

// ---------------------------------------------------------------------------
// The writer
// ---------------------------------------------------------------------------

class DocxWriter {
  constructor(doc) {
    this.doc = doc;
    this.lang = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(doc.lang || '') ? doc.lang : 'de-DE';
    this.rels = [];          // {id, type, target, external}
    this.media = [];         // {name, data}
    this.abstracts = [];     // numbering definitions (XML)
    this.nums = [];          // {numId, abstractId}
    this.notes = { foot: [], end: [] };
    this.parts = [];         // headers and footers: {name, xml, type}
    this.pictureCount = 0;
    this.mediaCount = 0;
    this.comments = new Map();      // id -> comment (with its replies in .replies)
    this.commentLast = new Map();   // id -> last marked element in the text
    this.commentStarted = new Set();
    this.body = null;
  }

  rel(type, target, external = false) {
    const id = `rId${this.rels.length + 10}`;
    this.rels.push({ id, type, target, external });
    return id;
  }

  // ---- blocks -------------------------------------------------------------

  async blocks(container, depth, context) {
    if (depth > MAX_DEPTH) return '';
    let out = '';
    let pendingBreak = false;
    for (const node of container.children) {
      const tag = node.nodeName;
      if (tag === 'HR') {
        if (node.classList.contains('ws-page-break')) pendingBreak = true;
        continue;
      }
      if (tag === 'UL' || tag === 'OL') {
        out += await this.list(node, depth, context, pendingBreak);
        pendingBreak = false;
      } else if (tag === 'TABLE') {
        if (pendingBreak) out += '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
        pendingBreak = false;
        out += await this.table(node, depth, context);
        // Word needs a paragraph between two tables (else they join) and after the last one
        const next = node.nextElementSibling;
        if (!next || next.nodeName === 'TABLE' || (next.nodeName === 'HR' && !next.nextElementSibling)) {
          out += '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="120" w:lineRule="exact"/></w:pPr></w:p>';
        }
      } else if (isTextBox(node)) {
        if (pendingBreak) out += '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
        pendingBreak = false;
        out += await this.textBox(node, depth, context);
      } else if (/^(P|H[1-6]|PRE|BLOCKQUOTE|DIV)$/.test(tag)) {
        out += await this.paragraph(node, context, { pageBreakBefore: pendingBreak });
        pendingBreak = false;
      }
    }
    if (pendingBreak) out += '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
    return out;
  }

  paragraphProps(block, extra = {}) {
    const s = block.style;
    let styleId = null;
    if (/^H[1-6]$/.test(block.nodeName)) styleId = `Heading${block.nodeName[1]}`;
    else if (extra.styleId) styleId = extra.styleId;
    else if (block.dataset.style && block.dataset.style !== 'normal') {
      const ws = block.dataset.style;
      styleId = this.doc.styles.get(ws)?.type === 'paragraph' || /^heading[1-6]$/.test(ws) ? wordStyleId(ws) : null;
    }
    const o = paragraphOptions(block);
    let p = '';
    if (styleId) p += `<w:pStyle w:val="${esc(styleId)}"/>`;
    if (o.keepNext) p += '<w:keepNext/>';
    if (o.keepLines) p += '<w:keepLines/>';
    if (extra.pageBreakBefore || o.pageBreakBefore) p += '<w:pageBreakBefore/>';
    if (extra.frame) p += extra.frame;
    if (!o.widowControl) p += '<w:widowControl w:val="0"/>';
    if (extra.numId) p += `<w:numPr><w:ilvl w:val="${extra.level}"/><w:numId w:val="${extra.numId}"/></w:numPr>`;
    else if (/^H[1-6]$/.test(block.nodeName) && this.doc.page?.headingNumbering && !extra.inNote) {
      // numbered headings: a numbering of their own (numId 0: this heading has no number)
      if (!this.headingNumId) {
        const holder = document.createElement('ol');
        holder.setAttribute('data-list', definitionToString(this.doc.page.headingNumbering));
        this.headingNumId = this.numbering(holder);
      }
      p += `<w:numPr><w:ilvl w:val="${Number(block.nodeName[1]) - 1}"/><w:numId w:val="${block.hasAttribute('data-nonum') ? 0 : this.headingNumId}"/></w:numPr>`;
    }
    const sides = ['top', 'left', 'bottom', 'right'].filter((side) => o.borders[side]);
    if (sides.length) {
      p += `<w:pBdr>${sides.map((side) => {
        const b = o.borders[side];
        const val = { solid: 'single', double: 'double', dotted: 'dotted', dashed: 'dashed' }[b.style] || 'single';
        return `<w:${side} w:val="${val}" w:sz="${Math.max(2, Math.min(96, Math.round(b.width * 8)))}" w:space="${Math.round(b.space)}" w:color="${b.color.slice(1)}"/>`;
      }).join('')}</w:pBdr>`;
    }
    const bg = cssColorToHex(s.backgroundColor);
    if (bg) p += `<w:shd w:val="clear" w:color="auto" w:fill="${bg.slice(1)}"/>`;
    if (o.tabs.length) {
      p += `<w:tabs>${o.tabs.map((x) => `<w:tab w:val="${x.align}"${x.leader ? ` w:leader="${x.leader}"` : ''} w:pos="${Math.round(x.pos * 20)}"/>`).join('')}</w:tabs>`;
    }
    if (o.noHyphen) p += '<w:suppressAutoHyphens/>';
    if (o.rtl) p += '<w:bidi/>';
    const spacing = [];
    const before = points(s.marginTop);
    const after = points(s.marginBottom);
    if (before !== null) spacing.push(`w:before="${Math.round(before * 20)}"`);
    if (after !== null) spacing.push(`w:after="${Math.round(after * 20)}"`);
    if (s.lineHeight) {
      if (/^[\d.]+$/.test(s.lineHeight)) spacing.push(`w:line="${Math.round(parseFloat(s.lineHeight) / 1.2 * 240)}" w:lineRule="auto"`);
      else if (atLeastPoints(s.lineHeight)) spacing.push(`w:line="${Math.round(atLeastPoints(s.lineHeight) * 20)}" w:lineRule="atLeast"`);
      else {
        const pt = points(s.lineHeight);
        if (pt) spacing.push(`w:line="${Math.round(pt * 20)}" w:lineRule="exact"`);
      }
    }
    if (spacing.length) p += `<w:spacing ${spacing.join(' ')}/>`;
    const ind = [];
    const left = points(s.marginLeft);
    const right = points(s.marginRight);
    const first = points(s.textIndent);
    if (extra.numId) {
      // the indents of the numbering definition
    } else if (extra.indentOnly) {
      ind.push(`w:left="${extra.indentOnly + Math.round((left || 0) * 20)}"`);
    } else {
      if (left) ind.push(`w:left="${Math.round(left * 20)}"`);
      if (first) ind.push(first < 0 ? `w:hanging="${Math.round(-first * 20)}"` : `w:firstLine="${Math.round(first * 20)}"`);
    }
    if (right) ind.push(`w:right="${Math.round(right * 20)}"`);
    if (ind.length) p += `<w:ind ${ind.join(' ')}/>`;
    const align = s.textAlign;
    if (align === 'center') p += '<w:jc w:val="center"/>';
    else if (align === 'right' || align === 'end') p += '<w:jc w:val="right"/>';
    else if (align === 'justify') p += '<w:jc w:val="both"/>';
    return p ? `<w:pPr>${p}</w:pPr>` : '';
  }

  async paragraph(block, context, extra = {}) {
    // a drop cap: Word keeps the letter in a framed paragraph of its own before the text
    const drop = dropCapOf(block);
    const split = drop && splitFirstLetter(block);
    if (split) {
      const size = points(block.style.fontSize) || this.doc.styles?.get?.('normal')?.size || 11;
      const lineTw = Math.round(size * 1.2 * drop.lines * 20);
      const frame = `<w:framePr w:dropCap="${drop.mode}" w:lines="${drop.lines}" w:hSpace="${Math.round(drop.gap * 20)}" w:wrap="around" w:vAnchor="text" w:hAnchor="text"/>`;
      const letterFormat = { ...this.langFormat(block), size: Math.round(size * 1.2 * drop.lines * 2) / 2, raise: -Math.round(size * 0.3 * 2) / 2 };
      const letterRuns = await this.inline(split.letter, letterFormat, context, 0);
      const letterProps = `<w:pPr><w:keepNext/>${frame}<w:spacing w:after="0" w:line="${lineTw}" w:lineRule="exact"/><w:textAlignment w:val="baseline"/></w:pPr>`;
      const runs = await this.inline(split.rest, this.langFormat(block), context, 0);
      return `<w:p>${letterProps}${letterRuns}</w:p><w:p>${this.paragraphProps(block, { ...extra, inNote: context?.inNote })}${this.bookmarks(block)}${runs}</w:p>`;
    }
    const runs = await this.inline(block, this.langFormat(block), context, 0);
    return `<w:p>${this.paragraphProps(block, { ...extra, inNote: context?.inNote })}${this.bookmarks(block)}${runs}</w:p>`;
  }

  // The language of a block that differs from the document's: on every run.
  langFormat(block) {
    const lang = block.closest?.('[lang]')?.getAttribute('lang');
    return lang && lang !== this.lang ? { lang } : {};
  }

  // Bookmarks of a block (data-bookmark), as targets of internal links.
  bookmarks(block) {
    const names = (block.dataset?.bookmark || '').split(' ').filter(Boolean);
    let out = '';
    for (const name of names) {
      this.bookmarkId = (this.bookmarkId || 0) + 1;
      out += `<w:bookmarkStart w:id="${this.bookmarkId}" w:name="${esc(name.slice(0, 40))}"/><w:bookmarkEnd w:id="${this.bookmarkId}"/>`;
    }
    return out;
  }

  // The runs of a paragraph; "format" is the inherited character format.
  async inline(node, format, context, depth) {
    if (depth > 40) return '';
    let out = '';
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        out += textRuns(child.data.replace(/\u200b/g, ''), format);
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = child.nodeName;
      if (tag === 'UL' || tag === 'OL' || tag === 'TABLE') continue;  // written as blocks
      if (tag === 'BR') {
        if (child.nextSibling) out += `<w:r>${runProps(format)}<w:br/></w:r>`;
        continue;
      }
      if (tag === 'IMG') {
        out += await this.picture(child);
        continue;
      }
      if (isMath(child)) {
        // a formula (math.js) as Office Math
        out += toOmml(treeOf(child), { display: child.dataset.display === 'block' });
        continue;
      }
      const instr = tag === 'SPAN' ? fieldInstruction(child) : null;
      if (instr) {
        // caption numbers and formulas as fields with their result
        const f = mergeFormat(format, child);
        out += `<w:fldSimple w:instr=" ${esc(instr)} ">${textRuns(child.textContent || '0', f)}</w:fldSimple>`;
        continue;
      }
      if (tag === 'SUP' && child.classList.contains('ws-note')) {
        if (context.inNote) continue;
        out += this.noteReference(child);
        continue;
      }
      if (tag === 'A' && child.getAttribute('href')) {
        const href = child.getAttribute('href');
        const inner = await this.inline(child, { ...format, link: true }, context, depth + 1);
        if (href.startsWith('#')) out += `<w:hyperlink w:anchor="${esc(href.slice(1))}">${inner}</w:hyperlink>`;
        else out += `<w:hyperlink r:id="${this.rel(`${REL}/hyperlink`, href, true)}">${inner}</w:hyperlink>`;
        continue;
      }
      if (tag === 'INS' || tag === 'DEL') {
        // tracked changes (revisions.js)
        const kind = tag === 'INS' ? 'ins' : 'del';
        this.revisionId = (this.revisionId || 1000) + 1;
        const inner = await this.inline(child, { ...format, deleted: kind === 'del' }, context, depth + 1);
        const date = /^\d{4}-\d\d-\d\dT[\d:]+(\.\d+)?Z?$/.test(child.dataset.date || '') ? ` w:date="${esc(child.dataset.date)}"` : '';
        if (inner) out += `<w:${kind} w:id="${this.revisionId}" w:author="${esc(child.dataset.author || '')}"${date}>${inner}</w:${kind}>`;
        continue;
      }
      if (/^(P|H[1-6]|DIV|LI)$/.test(tag)) {
        // a nested block inside a paragraph (pasted content): its text continues the paragraph
        if (out) out += `<w:r>${runProps(format)}<w:br/></w:r>`;
      }
      const commentId = this.body?.contains(child) ? Number(child.dataset.comment) : 0;
      const comment = commentId ? this.comments.get(commentId) : null;
      if (comment && !this.commentStarted.has(commentId)) {
        this.commentStarted.add(commentId);
        for (const c of [comment, ...comment.replies]) out += `<w:commentRangeStart w:id="${c.wordId}"/>`;
      }
      out += await this.inline(child, mergeFormat(format, child), context, depth + 1);
      if (comment && this.commentLast.get(commentId) === child) {
        for (const c of [comment, ...comment.replies]) {
          out += `<w:commentRangeEnd w:id="${c.wordId}"/><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="${c.wordId}"/></w:r>`;
        }
      }
    }
    return out;
  }

  // The comments of the text (comments.xml) and their replies and states (commentsExtended.xml).
  prepareComments(holder) {
    this.body = holder;
    const list = this.doc.comments || [];
    let wordId = 0;
    let paraId = 0x10000000;
    for (const c of list) {
      if (c.parent) continue;
      this.comments.set(Number(c.id), { ...c, wordId: wordId++, paraId: (paraId++).toString(16).toUpperCase(), replies: [] });
    }
    for (const c of list) {
      const parent = c.parent && this.comments.get(Number(c.parent));
      if (parent) parent.replies.push({ ...c, wordId: wordId++, paraId: (paraId++).toString(16).toUpperCase(), parentPara: parent.paraId });
    }
    for (const span of holder.querySelectorAll('[data-comment]')) {
      const id = Number(span.dataset.comment);
      if (this.comments.has(id)) this.commentLast.set(id, span);
    }
  }

  commentsXml() {
    const all = [];
    for (const c of this.comments.values()) {
      if (!this.commentStarted.has(Number(c.id))) continue;
      all.push(c, ...c.replies);
    }
    if (!all.length) return null;
    const initials = (name) => name.split(/\s+/).filter(Boolean).map((w) => w[0]).join('').slice(0, 9).toUpperCase();
    const comments = all.map((c) => {
      const lines = String(c.text || '').split('\n');
      const paragraphs = lines.map((line, i) => `<w:p${i === lines.length - 1 ? ` w14:paraId="${c.paraId}" w14:textId="77777777"` : ''}>` +
        '<w:pPr><w:pStyle w:val="CommentText"/></w:pPr>' +
        (i === 0 ? '<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:annotationRef/></w:r>' : '') +
        (line ? `<w:r><w:t xml:space="preserve">${esc(line)}</w:t></w:r>` : '') + '</w:p>').join('');
      return `<w:comment w:id="${c.wordId}" w:author="${esc(c.author || '')}"${c.date ? ` w:date="${esc(c.date)}"` : ''} w:initials="${esc(initials(c.author || ''))}">${paragraphs}</w:comment>`;
    }).join('');
    const ext = all.map((c) => `<w15:commentEx w15:paraId="${c.paraId}"${c.parentPara ? ` w15:paraIdParent="${c.parentPara}"` : ''} w15:done="${c.done ? 1 : 0}"/>`).join('');
    return {
      comments: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:comments ${NS}>${comments}</w:comments>`,
      extended: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w15:commentsEx xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml">' +
        `${ext}</w15:commentsEx>`,
    };
  }

  // ---- lists --------------------------------------------------------------

  async list(list, depth, context, pageBreak) {
    let numId = this.numbering(list);
    let out = '';
    const walk = async (element, level) => {
      for (const li of element.children) {
        if (li.nodeName === 'UL' || li.nodeName === 'OL') {
          await walk(li, Math.min(8, level + 1));
          continue;
        }
        if (li.nodeName !== 'LI') continue;
        // an item with its own number: the list goes on with a numbering that starts there
        if (li.hasAttribute('value')) numId = this.restartNumbering(numId, level, Number(li.getAttribute('value')));
        const paragraphs = [...li.children].filter((c) => /^(P|H[1-6]|DIV)$/.test(c.nodeName));
        if (paragraphs.length && paragraphs.length === [...li.childNodes].filter((n) => n.nodeType === 1 && !/^(UL|OL)$/.test(n.nodeName) || (n.nodeType === 3 && n.data.trim())).length) {
          for (const [i, p] of paragraphs.entries()) {
            out += await this.paragraph(p, context, i === 0 ? { numId, level, pageBreakBefore: pageBreak } : {});
            pageBreak = false;
          }
        } else {
          // the text of the item, then its further paragraphs (without a number, at the indent)
          const own = li.cloneNode(true);
          const extra = [];
          for (const c of [...own.children]) {
            if (/^(UL|OL)$/.test(c.nodeName)) c.remove();
            else if (/^(P|H[1-6]|DIV)$/.test(c.nodeName) && c.previousSibling) {
              extra.push(c);
              c.remove();
            }
          }
          out += `<w:p>${this.paragraphProps(li, { numId, level, pageBreakBefore: pageBreak, styleId: 'ListParagraph' })}${this.bookmarks(li)}${await this.inline(own, this.langFormat(li), context, 0)}</w:p>`;
          for (const p of extra) {
            out += await this.paragraph(p, context, { indentOnly: this.listIndent(numId, level) });
          }
          pageBreak = false;
        }
        for (const nested of li.children) {
          if (nested.nodeName === 'UL' || nested.nodeName === 'OL') await walk(nested, Math.min(8, level + 1));
        }
      }
    };
    await walk(list, 0);
    return out;
  }

  // A numbering for a list (Word's numbering definition with nine levels). Lists that continue
  // the numbering of a list before them (data-continue) use its numbering.
  numbering(list) {
    const levels = definitionOf(list);
    const key = JSON.stringify(levels);
    this.listKeys = this.listKeys || new Map();   // definition -> {abstractId, numId}
    const known = this.listKeys.get(key);
    if (known && list.hasAttribute('data-continue')) return known.numId;
    let abstractId = known?.abstractId;
    if (!abstractId) {
      abstractId = this.abstracts.length + 1;
      let xml = `<w:abstractNum w:abstractNumId="${abstractId}"><w:multiLevelType w:val="hybridMultilevel"/>`;
      levels.forEach((l, level) => {
        const hanging = Math.round((l.indent - l.pos) * 20);
        const ind = hanging >= 0 ? `w:hanging="${hanging}"` : `w:firstLine="${-hanging}"`;
        let rPr = '';
        const font = l.format === 'bullet' && l.picture ? 'Symbol' : l.font;
        if (font) rPr += `<w:rFonts w:ascii="${esc(font)}" w:hAnsi="${esc(font)}" w:cs="${esc(font)}"${l.format === 'bullet' ? ' w:hint="default"' : ''}/>`;
        if (l.bold) rPr += '<w:b/>';
        if (l.italic) rPr += '<w:i/>';
        if (l.color) rPr += `<w:color w:val="${l.color.slice(1).toUpperCase()}"/>`;
        if (l.size) rPr += `<w:sz w:val="${Math.round(l.size * 2)}"/>`;
        const numFmt = CUSTOM_FORMATS[l.format]
          ? `<mc:AlternateContent><mc:Choice Requires="w14"><w:numFmt w:val="custom" w:format="${CUSTOM_FORMATS[l.format]}"/></mc:Choice>` +
            '<mc:Fallback><w:numFmt w:val="decimal"/></mc:Fallback></mc:AlternateContent>'
          : `<w:numFmt w:val="${DOCX_FORMATS[l.format] || 'decimal'}"/>`;
        const restart = level > 0 && l.restart !== level ? `<w:lvlRestart w:val="${l.restart}"/>` : '';
        const picture = l.format === 'bullet' && l.picture ? `<w:lvlPicBulletId w:val="${this.pictureBullet(l.picture)}"/>` : '';
        xml += `<w:lvl w:ilvl="${level}"><w:start w:val="${l.start}"/>${numFmt}${restart}` +
          `${l.legal ? '<w:isLgl/>' : ''}${l.follow !== 'tab' ? `<w:suff w:val="${l.follow}"/>` : ''}` +
          `<w:lvlText w:val="${esc(l.picture && l.format === 'bullet' ? '\uf0b7' : l.text)}"/>${picture}<w:lvlJc w:val="${l.align}"/>` +
          `<w:pPr><w:ind w:left="${Math.round(l.indent * 20)}" ${ind}/></w:pPr>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}</w:lvl>`;
      });
      xml += '</w:abstractNum>';
      this.abstracts.push(xml);
    }
    const numId = this.nums.length + 1;
    const start = list.getAttribute('start');
    const overrides = start !== null && !list.hasAttribute('data-continue') && Number(start) !== levels[0].start ? { 0: Number(start) } : null;
    this.nums.push({ numId, abstractId, overrides });
    this.listKeys.set(key, { abstractId, numId });
    this.numLevels = this.numLevels || new Map();
    this.numLevels.set(numId, levels);
    return numId;
  }

  // A picture bullet (w:numPicBullet with its image in numbering.xml.rels). Returns its id.
  pictureBullet(dataUrl) {
    this.picBullets = this.picBullets || [];
    const known = this.picBullets.find((b) => b.url === dataUrl);
    if (known) return known.id;
    const m = /^data:image\/(png|jpeg|gif);base64,(.*)$/.exec(dataUrl);
    const id = this.picBullets.length;
    const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
    const name = `media/bullet${id + 1}.${ext}`;
    this.media.push({ name: `word/${name}`, data: Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0)) });
    this.picBullets.push({ url: dataUrl, id, rid: `rId${id + 1}`, name });
    return id;
  }

  numberingXml() {
    const pics = (this.picBullets || []).map((b) => `<w:numPicBullet w:numPicBulletId="${b.id}"><w:pict>` +
      `<v:shape id="_x0000_i${1025 + b.id}" type="#_x0000_t75" style="width:9pt;height:9pt" o:bullet="t">` +
      `<v:imagedata r:id="${b.rid}" o:title=""/></v:shape></w:pict></w:numPicBullet>`).join('');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:numbering ${NUMBERING_NS}>${pics}${this.abstracts.join('')}` +
      `${this.nums.map((n) => `<w:num w:numId="${n.numId}"><w:abstractNumId w:val="${n.abstractId}"/>${Object.entries(n.overrides || {})
        .map(([l, v]) => `<w:lvlOverride w:ilvl="${l}"><w:startOverride w:val="${v}"/></w:lvlOverride>`).join('')}</w:num>`).join('')}</w:numbering>`;
  }

  // A numbering of the same definition that starts "level" at "value" (an item with value).
  restartNumbering(numId, level, value) {
    const n = this.nums.find((x) => x.numId === numId);
    if (!n) return numId;
    const id = this.nums.length + 1;
    this.nums.push({ numId: id, abstractId: n.abstractId, overrides: { [level]: value } });
    this.numLevels.set(id, this.numLevels.get(numId));
    for (const [key, v] of this.listKeys) if (v.numId === numId) this.listKeys.set(key, { ...v, numId: id });
    return id;
  }

  // The indent of the text of a list level (twips), for paragraphs without a number.
  listIndent(numId, level) {
    const l = this.numLevels?.get(numId)?.[level];
    return l ? Math.round(l.indent * 20) : 720;
  }

  // ---- tables -------------------------------------------------------------

  async table(table, depth, context) {
    const grid = tableGrid(table);
    if (!grid.rows || !grid.columns) return '';
    const first = table.querySelector('td, th');
    const borderStyle = first ? getStyle(first, 'border-top-style') : 'solid';
    const borderWidth = first ? parseFloat(first.style.borderTopWidth) || 1 : 1;
    const hasBorder = borderStyle !== 'none' && !(first && /^none/.test(first.style.border || ''));
    const borderColor = (first && cssColorToHex(first.style.borderTopColor))?.slice(1) || '808080';
    const sz = Math.max(2, Math.round(borderWidth * 0.75 * 8));
    // column widths from the cells of one column each (or equal parts of the text width)
    const widths = Array(grid.columns).fill(0);
    for (const { cell, column } of grid.cells) {
      if ((cell.colSpan || 1) === 1) {
        const w = parseFloat(cell.style.width) || parseFloat(cell.getAttribute('width')) || 0;
        if (w && !String(cell.style.width).endsWith('%')) widths[column] = Math.max(widths[column], w);
      }
    }
    const content = this.contentWidthPx();
    // widths of the columns (colgroup) in px or % of the text width
    [...table.querySelectorAll(':scope > colgroup > col')].forEach((col, i) => {
      if (i >= widths.length || widths[i]) return;
      const v = col.style.width || '';
      if (v.endsWith('px')) widths[i] = parseFloat(v);
      else if (v.endsWith('%')) widths[i] = content * parseFloat(v) / 100 * (table.style.width?.endsWith('%') ? parseFloat(table.style.width) / 100 : 1);
    });
    const unknown = widths.filter((w) => !w).length;
    const rest = Math.max(40 * unknown, content - widths.reduce((a, b) => a + b, 0));
    for (let i = 0; i < widths.length; i++) if (!widths[i]) widths[i] = rest / unknown;
    const ts = table.style;
    const jc = ts.marginLeft === 'auto' ? (ts.marginRight === 'auto' ? 'center' : 'right') : '';
    const indent = !jc && parseFloat(ts.marginLeft) > 0 ? `<w:tblInd w:w="${twips(parseFloat(ts.marginLeft))}" w:type="dxa"/>` : '';
    const pad = first ? parseFloat(first.style.paddingLeft || first.style.padding) : NaN;
    const cellMar = Number.isFinite(pad) ? Math.round(pad * 15) : 60;
    const title = table.getAttribute('data-title');
    const look = table.hasAttribute('data-table-style') ? tableLook(table) : ['header', 'first', 'banded'];
    const lookXml = `<w:tblLook w:firstRow="${look.includes('header') ? 1 : 0}" w:lastRow="${look.includes('total') ? 1 : 0}" ` +
      `w:firstColumn="${look.includes('first') ? 1 : 0}" w:lastColumn="${look.includes('last') ? 1 : 0}" w:noHBand="${look.includes('banded') ? 0 : 1}" w:noVBand="${look.includes('bandedColumns') ? 0 : 1}"/>`;
    let tblW = '<w:tblW w:w="0" w:type="auto"/>';
    if (table.style.width?.endsWith('%')) tblW = `<w:tblW w:w="${Math.round(parseFloat(table.style.width) * 50)}" w:type="pct"/>`;
    else if (table.style.width?.endsWith('px')) tblW = `<w:tblW w:w="${twips(parseFloat(table.style.width))}" w:type="dxa"/>`;
    const border = (side) => hasBorder ? `<w:${side} w:val="single" w:sz="${sz}" w:space="0" w:color="${borderColor}"/>` : `<w:${side} w:val="nil"/>`;
    // the table style under Word's name (the look of the cells is also written to the cells)
    const wordStyle = wordTableStyle(table.getAttribute('data-table-style'));
    if (wordStyle && wordStyle.id !== 'TableGrid') (this.tableStyles ||= new Map()).set(wordStyle.id, wordStyle.name);
    let xml = `<w:tbl><w:tblPr><w:tblStyle w:val="${wordStyle ? wordStyle.id : 'TableGrid'}"/>${tblW}` +
      (jc ? `<w:jc w:val="${jc}"/>` : '') +
      `<w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(border).join('')}</w:tblBorders>` +
      `${indent}<w:tblLayout w:type="${ts.tableLayout === 'fixed' || !ts.width || ts.width !== 'auto' ? 'fixed' : 'autofit'}"/>` +
      `<w:tblCellMar><w:left w:w="${cellMar}" w:type="dxa"/><w:right w:w="${cellMar}" w:type="dxa"/></w:tblCellMar>` +
      `${lookXml}${title ? `<w:tblCaption w:val="${esc(title)}"/>` : ''}</w:tblPr>`;
    xml += `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${twips(w)}"/>`).join('')}</w:tblGrid>`;
    const starts = new Map(grid.cells.map((c) => [`${c.row}:${c.column}`, c.cell]));
    const headerRows = table.tHead ? table.tHead.rows.length : 0;
    const rows = [...table.rows].filter((r) => r.closest('table') === table);
    for (let r = 0; r < grid.rows; r++) {
      const tr = rows[r];
      let trPr = '';
      if (tr?.style.breakInside === 'avoid') trPr += '<w:cantSplit/>';
      if (r < headerRows) trPr += '<w:tblHeader/>';
      const h = parseFloat(tr?.style.height);
      if (h) trPr += `<w:trHeight w:val="${twips(h)}" w:hRule="atLeast"/>`;
      xml += `<w:tr>${trPr ? `<w:trPr>${trPr}</w:trPr>` : ''}`;
      for (let c = 0; c < grid.columns;) {
        const cell = grid.taken[r]?.[c];
        if (!cell) {
          xml += `<w:tc><w:tcPr><w:tcW w:w="${twips(widths[c])}" w:type="dxa"/></w:tcPr><w:p/></w:tc>`;
          c++;
          continue;
        }
        const span = Math.max(1, cell.colSpan || 1);
        const width = widths.slice(c, c + span).reduce((a, b) => a + b, 0);
        let tcPr = `<w:tcW w:w="${twips(width)}" w:type="dxa"/>`;
        if (span > 1) tcPr += `<w:gridSpan w:val="${span}"/>`;
        const startsHere = starts.get(`${r}:${c}`) === cell;
        if ((cell.rowSpan || 1) > 1) tcPr += startsHere ? '<w:vMerge w:val="restart"/>' : '<w:vMerge/>';
        if (startsHere) {
          const sides = ['top', 'left', 'bottom', 'right'].map((side) => {
            const cap = side[0].toUpperCase() + side.slice(1);
            const style = cell.style[`border${cap}Style`];
            if (!style) return '';
            if (style === 'none' || style === 'hidden') return `<w:${side} w:val="nil"/>`;
            const width = parseFloat(cell.style[`border${cap}Width`]) || 1;
            const type = style === 'double' ? 'double' : style === 'dotted' ? 'dotted' : style === 'dashed' ? 'dashed' : 'single';
            const hex = (cssColorToHex(cell.style[`border${cap}Color`]) || '#000000').slice(1);
            return `<w:${side} w:val="${type}" w:sz="${Math.max(2, Math.round((type === 'double' ? width / 3 : width) * 6))}" w:space="0" w:color="${hex}"/>`;
          }).join('');
          if (sides) tcPr += `<w:tcBorders>${sides}</w:tcBorders>`;
          const bg = cssColorToHex(cell.style.backgroundColor);
          if (bg) tcPr += `<w:shd w:val="clear" w:color="auto" w:fill="${bg.slice(1)}"/>`;
          // text direction: top to bottom (tbRl) or bottom to top (btLr)
          if (cell.dataset.textDir === 'down') tcPr += '<w:textDirection w:val="tbRl"/>';
          else if (cell.dataset.textDir === 'up') tcPr += '<w:textDirection w:val="btLr"/>';
          if (cell.style.verticalAlign === 'middle') tcPr += '<w:vAlign w:val="center"/>';
          else if (cell.style.verticalAlign === 'bottom') tcPr += '<w:vAlign w:val="bottom"/>';
        }
        let body = '';
        if (startsHere) {
          const holder = document.createElement('div');
          // text directly in the cell is one paragraph
          if ([...cell.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.data.trim() || (n.nodeType === 1 && !/^(P|H[1-6]|UL|OL|TABLE|DIV|PRE|BLOCKQUOTE)$/.test(n.nodeName)))) {
            const p = document.createElement('p');
            for (const n of cell.childNodes) p.append(n.cloneNode(true));
            holder.append(p);
          } else {
            for (const n of cell.childNodes) holder.append(n.cloneNode(true));
          }
          cellTextFormat(cell, holder);
          body = await this.blocks(holder, depth + 1, context);
        }
        // a cell ends with a paragraph
        if (!body.endsWith('</w:p>')) body += '<w:p/>';
        xml += `<w:tc><w:tcPr>${tcPr}</w:tcPr>${body}</w:tc>`;
        c += span;
      }
      xml += '</w:tr>';
    }
    return xml + '</w:tbl>';
  }

  contentWidthPx() {
    const [w] = pageSizeMm(this.doc.page);
    const m = this.doc.page.margins;
    return (w - m.left - m.right) * 96 / 25.4;
  }

  // A text box (textboxes.js): a shape with text (wps:txbx) anchored in an empty paragraph of its own;
  // in a note or a table cell (where Word anchors no shapes here) its paragraphs are written instead.
  async textBox(box, depth, context) {
    if (context.inNote || context.inCell || context.inTextBox || depth > 0) return this.blocks(box, depth + 1, context);
    const p = textBoxProps(box);
    const n = ++this.pictureCount;
    const cx = Math.round(p.width * PX_EMU);
    const height = p.height || box.getBoundingClientRect().height || 60;
    const cy = Math.round(height * PX_EMU);
    const side = p.wrap === 'left' || p.wrap === 'right';
    const free = p.wrap === 'front' || p.wrap === 'behind';
    const horizontal = side ? `<wp:align>${p.wrap}</wp:align>` : free ? `<wp:posOffset>${Math.round(p.x * PX_EMU)}</wp:posOffset>` : '<wp:align>left</wp:align>';
    const vertical = `<wp:posOffset>${free ? Math.round(p.y * PX_EMU) : 0}</wp:posOffset>`;
    const wrap = side ? '<wp:wrapSquare wrapText="bothSides"/>' : free ? '<wp:wrapNone/>' : '<wp:wrapTopAndBottom/>';
    const fill = p.fill ? `<a:solidFill><a:srgbClr val="${p.fill.slice(1)}"/></a:solidFill>` : '<a:noFill/>';
    const line = p.border ? `<a:ln w="9525"><a:solidFill><a:srgbClr val="${p.border.slice(1)}"/></a:solidFill></a:ln>` : '<a:ln><a:noFill/></a:ln>';
    const content = await this.blocks(box, depth + 1, { ...context, inTextBox: true }) || '<w:p/>';
    const autofit = p.height ? '<a:noAutofit/>' : '<a:spAutoFit/>';
    return '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="120" w:lineRule="exact"/></w:pPr><w:r><w:drawing>' +
      `<wp:anchor distT="0" distB="${side || !free ? 57150 : 0}" distL="${p.wrap === 'right' ? 114300 : 0}" distR="${p.wrap === 'left' ? 114300 : 0}" ` +
      `simplePos="0" relativeHeight="${251658240 + n}" behindDoc="${p.wrap === 'behind' ? 1 : 0}" locked="0" layoutInCell="1" allowOverlap="1">` +
      `<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column">${horizontal}</wp:positionH>` +
      `<wp:positionV relativeFrom="paragraph">${vertical}</wp:positionV><wp:extent cx="${cx}" cy="${cy}"/>` +
      `<wp:effectExtent l="0" t="0" r="0" b="0"/>${wrap}<wp:docPr id="${n}" name="Text Box ${n}"/><wp:cNvGraphicFramePr/>` +
      '<a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:cNvSpPr txBox="1"/>' +
      `<wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill}${line}</wps:spPr>` +
      `<wps:txbx><w:txbxContent>${content}</w:txbxContent></wps:txbx>` +
      `<wps:bodyPr rot="0" vert="horz" wrap="square" lIns="66675" tIns="38100" rIns="66675" bIns="38100" anchor="t" anchorCtr="0">${autofit}</wps:bodyPr>` +
      '</wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r></w:p>';
  }

  // ---- pictures -----------------------------------------------------------

  // Audio and video on a picture. An online video as Word stores it (Insert → Online Video: the
  // embed code in wp15:webVideoPr, the picture linked to the video); a media file as a part of the
  // package with an extension of Words (Word shows the picture, Words plays the file).
  mediaExtension(img, cx, cy) {
    const url = img.dataset.mediaUrl;
    const item = img.dataset.media ? this.doc.media?.get(img.dataset.media) : null;
    if (!url && !item?.data) return '';
    const o = mediaOptions(img);
    const options = (o.loop ? ` loop="${o.loop}"` : '') + (o.start ? ` start="${o.start}"` : '') + (o.end ? ` end="${o.end}"` : '') +
      (o.volume < 100 ? ` volume="${o.volume}"` : '') + (o.muted ? ' muted="1"' : '');
    if (url) {
      const info = parseOnlineVideo(url);
      if (!info) return '';
      const link = this.rel(`${REL}/hyperlink`, info.url, true);
      const w = Math.round(cx / PX_EMU);
      const h = Math.round(cy / PX_EMU);
      const html = `<iframe width="${w}" height="${h}" src="${info.embed}" frameborder="0" allowfullscreen></iframe>`;
      return `<a:hlinkClick r:id="${link}"/><a:extLst><a:ext uri="{C809E66F-F1BF-436E-b5F7-EEA9579F0CBA}">` +
        `<wp15:webVideoPr xmlns:wp15="http://schemas.microsoft.com/office/word/2012/wordprocessingDrawing" embeddedHtml="${esc(html)}" h="${h}" w="${w}"/></a:ext>` +
        (options ? `<a:ext uri="${WS_MEDIA_EXT}"><ws:media xmlns:ws="urn:padoffice:wordspace:1.0"${options}/></a:ext>` : '') + '</a:extLst>';
    }
    const ext = (item.name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '') || 'bin';
    const name = `media/media${++this.mediaCount}.${ext}`;
    this.media.push({ name: `word/${name}`, data: item.data, type: mimeOf(item.name) });
    const id = this.rel(`${REL}/${item.video ? 'video' : 'audio'}`, name);
    return `<a:extLst><a:ext uri="${WS_MEDIA_EXT}"><ws:media xmlns:ws="urn:padoffice:wordspace:1.0" r:embed="${id}" ` +
      `name="${esc(item.name)}" video="${item.video ? 1 : 0}"${options}/></a:ext></a:extLst>`;
  }

  async picture(img) {
    const data = await imageToPngBase64(img.getAttribute('src'));
    if (!data) return '';
    const n = ++this.pictureCount;
    const name = `media/image${n}.png`;
    this.media.push({ name: `word/${name}`, data: Uint8Array.from(atob(data), (c) => c.charCodeAt(0)) });
    const id = this.rel(`${REL}/image`, name);
    let w = parseFloat(img.getAttribute('width')) || img.naturalWidth || 100;
    let h = parseFloat(img.getAttribute('height')) || img.naturalHeight || 100;
    if (!img.getAttribute('height') && img.naturalWidth) h = w * img.naturalHeight / img.naturalWidth;
    const max = this.contentWidthPx();
    if (w > max) {
      h = h * max / w;
      w = max;
    }
    const cx = Math.round(w * PX_EMU);
    const cy = Math.round(h * PX_EMU);
    const alt = esc(img.getAttribute('alt') || '');
    // picture style: rounded corners or oval, border, shadow (images.js)
    const st = pictureStyleOf(img);
    const geometry = st.radius === -1 ? '<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom>'
      : st.radius > 0 ? `<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val ${Math.min(50000, Math.round(st.radius / Math.min(w, h) * 100000))}"/></a:avLst></a:prstGeom>`
        : '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>';
    const line = st.border ? `<a:ln w="${Math.round(st.border.width * PX_EMU)}"><a:solidFill><a:srgbClr val="${(cssColorToHex(st.border.color) || '#000000').slice(1).toUpperCase()}"/></a:solidFill>` +
      `${st.border.style === 'dashed' ? '<a:prstDash val="dash"/>' : st.border.style === 'dotted' ? '<a:prstDash val="sysDot"/>' : ''}</a:ln>` : '';
    const effects = st.shadow ? '<a:effectLst><a:outerShdw blurRad="76200" dist="50800" dir="2700000" algn="tl" rotWithShape="0"><a:srgbClr val="000000"><a:alpha val="40000"/></a:srgbClr></a:outerShdw></a:effectLst>' : '';
    const graphic = `<wp:docPr id="${n}" name="Picture ${n}" descr="${alt}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
      '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>' +
      `<pic:nvPicPr><pic:cNvPr id="${n}" name="image${n}.png">${this.mediaExtension(img, cx, cy)}</pic:cNvPr><pic:cNvPicPr/></pic:nvPicPr>` +
      `<pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
      `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>${geometry}${line}${effects}</pic:spPr>` +
      '</pic:pic></a:graphicData></a:graphic>';
    const wrap = img.dataset.wrap;
    if (wrap === 'block') {
      // top and bottom: the picture alone between the lines, aligned left, centred or right
      const align = ['center', 'right'].includes(img.dataset.align) ? img.dataset.align : 'left';
      return `<w:r><w:drawing><wp:anchor distT="57150" distB="57150" distL="0" distR="0" simplePos="0" relativeHeight="${251658240 + n}" ` +
        'behindDoc="0" locked="0" layoutInCell="1" allowOverlap="0"><wp:simplePos x="0" y="0"/>' +
        `<wp:positionH relativeFrom="column"><wp:align>${align}</wp:align></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>` +
        `<wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapTopAndBottom/>${graphic}</wp:anchor></w:drawing></w:r>`;
    }
    if (['left', 'right', 'behind', 'front'].includes(wrap)) {
      // A floating picture: at the left or right edge with the text around it, or behind or in
      // front of the text at its offset from the paragraph.
      const side = wrap === 'left' || wrap === 'right';
      const offset = (v) => Math.round((parseFloat(v) || 0) * PX_EMU);
      const horizontal = side ? `<wp:align>${wrap}</wp:align>` : `<wp:posOffset>${offset(img.dataset.offsetX)}</wp:posOffset>`;
      const vertical = `<wp:posOffset>${side ? 0 : offset(img.dataset.offsetY)}</wp:posOffset>`;
      return `<w:r><w:drawing><wp:anchor distT="0" distB="${side ? 57150 : 0}" distL="${wrap === 'right' ? 114300 : 0}" distR="${wrap === 'left' ? 114300 : 0}" ` +
        `simplePos="0" relativeHeight="${251658240 + n}" behindDoc="${wrap === 'behind' ? 1 : 0}" locked="0" layoutInCell="1" allowOverlap="1">` +
        `<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column">${horizontal}</wp:positionH>` +
        `<wp:positionV relativeFrom="paragraph">${vertical}</wp:positionV><wp:extent cx="${cx}" cy="${cy}"/>` +
        `<wp:effectExtent l="0" t="0" r="0" b="0"/>${side ? '<wp:wrapSquare wrapText="bothSides"/>' : '<wp:wrapNone/>'}` +
        `${graphic}</wp:anchor></w:drawing></w:r>`;
    }
    return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/>` +
      `${graphic}</wp:inline></w:drawing></w:r>`;
  }

  // ---- notes --------------------------------------------------------------

  noteReference(mark) {
    const kind = kindOf(mark);
    const custom = customMark(mark);
    this.notes[kind].push({ html: mark.dataset.note || '', custom });
    const id = this.notes[kind].length;
    const element = kind === 'foot' ? 'footnoteReference' : 'endnoteReference';
    const style = kind === 'foot' ? 'FootnoteReference' : 'EndnoteReference';
    if (custom) return `<w:r><w:rPr><w:rStyle w:val="${style}"/></w:rPr><w:${element} w:customMarkFollows="1" w:id="${id}"/><w:t>${esc(custom)}</w:t></w:r>`;
    return `<w:r><w:rPr><w:rStyle w:val="${style}"/></w:rPr><w:${element} w:id="${id}"/></w:r>`;
  }

  async notesXml(kind) {
    const element = kind === 'foot' ? 'footnote' : 'endnote';
    const textStyle = kind === 'foot' ? 'FootnoteText' : 'EndnoteText';
    const refStyle = kind === 'foot' ? 'FootnoteReference' : 'EndnoteReference';
    const ref = kind === 'foot' ? 'footnoteRef' : 'endnoteRef';
    // the separator line: Word's own, or a paragraph with a top border of the chosen length
    const f = cleanNoteFormats(this.doc.noteFormats);
    const d = defaultNoteFormats();
    let separator = '<w:r><w:separator/></w:r>';
    let separatorPr = '';
    if (kind === 'foot' && (f.ruleLength !== d.ruleLength || f.ruleWidth !== d.ruleWidth || f.ruleColor !== d.ruleColor)) {
      separator = '';
      if (f.ruleWidth > 0 && f.ruleLength > 0) {
        separatorPr = `<w:pBdr><w:top w:val="single" w:sz="${Math.max(2, Math.round(f.ruleWidth * 8))}" w:space="1" w:color="${f.ruleColor.slice(1).toUpperCase()}"/></w:pBdr>`;
      }
      separatorPr += `<w:spacing w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:right="${Math.round((this.textWidth || 9000) * (100 - f.ruleLength) / 100)}"/><w:rPr><w:sz w:val="2"/></w:rPr>`;
    } else {
      separatorPr = '<w:spacing w:after="0" w:line="240" w:lineRule="auto"/>';
    }
    let xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:${element}s ${NS}>` +
      `<w:${element} w:type="separator" w:id="-1"><w:p><w:pPr>${separatorPr}</w:pPr>${separator}</w:p></w:${element}>` +
      `<w:${element} w:type="continuationSeparator" w:id="0"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:continuationSeparator/></w:r></w:p></w:${element}>`;
    for (const [i, { html, custom }] of this.notes[kind].entries()) {
      const holder = document.createElement('div');
      holder.append(sanitizeFragment(html || '<p></p>'));
      if (!holder.firstElementChild) holder.append(document.createElement('p'));
      let body = await this.blocks(holder, 1, { inNote: true });
      // the number of the note at the start of its first paragraph, and the paragraph style
      const mark = `<w:r><w:rPr><w:rStyle w:val="${refStyle}"/></w:rPr>${custom ? `<w:t>${esc(custom)}</w:t>` : `<w:${ref}/>`}</w:r><w:r><w:t xml:space="preserve"> </w:t></w:r>`;
      body = body.replace(/<w:p>(?!<w:pPr><w:pStyle)(<w:pPr>)?/, (m, pPr) => (pPr ? `<w:p><w:pPr><w:pStyle w:val="${textStyle}"/>` : `<w:p><w:pPr><w:pStyle w:val="${textStyle}"/></w:pPr>`));
      body = body.replace(/(<w:p><w:pPr>.*?<\/w:pPr>)/, `$1${mark}`);
      body = body.replace(/<w:p>(?!<w:pPr>)/g, `<w:p><w:pPr><w:pStyle w:val="${textStyle}"/></w:pPr>`);
      xml += `<w:${element} w:id="${i + 1}">${body}</w:${element}>`;
    }
    return xml + `</w:${element}s>`;
  }

  // ---- headers and footers ------------------------------------------------

  async headerFooter(part, kind, html, extra = '') {
    const holder = document.createElement('div');
    holder.append(sanitizeFragment(html || ''));
    let body = await this.blocks(holder, 1, { inNote: true });
    if (!body) body = '<w:p/>';
    body = extra + body;
    // Word's "Header" and "Footer" styles for paragraphs without a style of their own
    const hfStyle = part === 'header' ? 'Header' : 'Footer';
    body = body.replace(/<w:p\/>/g, '<w:p></w:p>').replace(/<w:p>(?!<w:pPr><w:pStyle)(<w:pPr>)?/g,
      (m, pPr) => (pPr ? `<w:p><w:pPr><w:pStyle w:val="${hfStyle}"/>` : `<w:p><w:pPr><w:pStyle w:val="${hfStyle}"/></w:pPr>`));
    // {PAGE} and {PAGES} become fields
    const field = (instr) => '</w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
      `<w:r><w:instrText xml:space="preserve"> ${instr} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>` +
      '<w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:t xml:space="preserve">';
    body = body.replace(/\{PAGE\}/g, field('PAGE')).replace(/\{PAGES\}/g, field('NUMPAGES'));
    const n = this.parts.length + 1;
    const name = `${part}${n}.xml`;
    const root = part === 'header' ? 'hdr' : 'ftr';
    this.parts.push({ name, part, xml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:${root} ${NS}>${body}</w:${root}>` });
    const id = this.rel(`${REL}/${part}`, name);
    const type = kind === 'primary' ? 'default' : kind;
    return `<w:${part}Reference w:type="${type}" r:id="${id}"/>`;
  }

  // ---- the parts ----------------------------------------------------------

  async write() {
    const doc = this.doc;
    const holder = document.createElement('div');
    holder.append(sanitizeFragment(doc.html));
    this.prepareComments(holder);
    // Sections with columns: Word stores a section's properties at its end (a paragraph with
    // <w:sectPr>; the last section in the body). Written below, when the headers are known.
    const groups = sectionGroups(holder);
    let body = '';
    for (let i = 0; i < groups.length; i++) {
      const part = document.createElement('div');
      part.append(...groups[i].nodes);
      body += await this.blocks(part, 0, {});
      if (i < groups.length - 1) body += `<w:p><w:pPr>\u0000SECT${i}\u0000</w:pPr></w:p>`;
    }
    const commentParts = this.commentsXml();
    if (commentParts) {
      this.rel(`${REL}/comments`, 'comments.xml');
      this.rel('http://schemas.microsoft.com/office/2011/relationships/commentsExtended', 'commentsExtended.xml');
      this.parts.push({ name: 'comments.xml', part: 'comments', xml: commentParts.comments });
      this.parts.push({ name: 'commentsExtended.xml', part: 'commentsExtended', xml: commentParts.extended });
    }
    if (!body) body = '<w:p/>';

    // section: headers, footers, page
    let refs = '';
    const hf = doc.hf;
    for (const part of ['header', 'footer']) {
      for (const kind of ['primary', 'first', 'even']) {
        const html = hf[part][kind];
        if (kind === 'first' && !hf.differentFirstPage) continue;
        if (kind === 'even' && !hf.differentOddEven) continue;
        // the watermark is a shape in every header (as Word does)
        const mark = part === 'header' && doc.page.watermark?.text ? watermarkXml(doc.page.watermark, doc.page, kind) : '';
        if (!html && !mark) continue;
        refs += await this.headerFooter(part, kind, html, mark);
      }
    }
    const [wMm, hMm] = pageSizeMm(doc.page);
    const m = doc.page.margins;
    const formats = doc.noteFormats || defaultNoteFormats();
    const textWidth = (wMm - m.left - m.right - (doc.page.gutterPos === 'top' ? 0 : doc.page.gutter || 0)) * MM_TWIPS;
    this.textWidth = textWidth;
    const sect = (def) => `<w:sectPr>${refs}${notePrXml('foot', formats)}${notePrXml('end', formats)}` +
      `<w:pgSz w:w="${Math.round(wMm * MM_TWIPS)}" w:h="${Math.round(hMm * MM_TWIPS)}"${doc.page.orientation === 'landscape' ? ' w:orient="landscape"' : ''}/>` +
      `<w:pgMar w:top="${Math.round(m.top * MM_TWIPS)}" w:right="${Math.round(m.right * MM_TWIPS)}" w:bottom="${Math.round(m.bottom * MM_TWIPS)}" ` +
      `w:left="${Math.round(m.left * MM_TWIPS)}" w:header="708" w:footer="708" w:gutter="${Math.round((doc.page.gutter || 0) * MM_TWIPS)}"/>` + pageBordersXml(doc.page.border) +
      `<w:pgNumType w:fmt="${PAGE_FORMATS[hf.numberFormat] || 'decimal'}"${hf.firstNumber !== 1 ? ` w:start="${hf.firstNumber}"` : ''}/>` +
      `${docxCols(def, textWidth)}${hf.differentFirstPage ? '<w:titlePg/>' : ''}</w:sectPr>`;
    body = body.replace(/\u0000SECT(\d+)\u0000/g, (_, i) => sect(groups[Number(i)].def));
    const background = /^#[0-9a-f]{6}$/i.test(doc.page.color || '') ? `<w:background w:color="${doc.page.color.slice(1).toUpperCase()}"/>` : '';
    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document ${NS}>${background}<w:body>${body}${sect(groups[groups.length - 1].def)}</w:body></w:document>`;

    const footnotes = await this.notesXml('foot');
    const endnotes = await this.notesXml('end');
    const fixed = [
      [`${REL}/styles`, 'styles.xml'], [`${REL}/settings`, 'settings.xml'], [`${REL}/numbering`, 'numbering.xml'],
      [`${REL}/footnotes`, 'footnotes.xml'], [`${REL}/endnotes`, 'endnotes.xml'], [`${REL}/fontTable`, 'fontTable.xml'],
    ];
    const rels = fixed.map(([type, target], i) => `<Relationship Id="rId${i + 1}" Type="${type}" Target="${target}"/>`).join('') +
      this.rels.map((r) => `<Relationship Id="${r.id}" Type="${r.type}" Target="${esc(r.target)}"${r.external ? ' TargetMode="External"' : ''}/>`).join('');

    const zip = new ZipWriter();
    zip.add('[Content_Types].xml', contentTypes(this.parts, this.media.filter((m) => m.type)));
    zip.add('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/>` +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
      `<Relationship Id="rId3" Type="${REL}/extended-properties" Target="docProps/app.xml"/></Relationships>`);
    zip.add('docProps/core.xml', coreXml(doc));
    zip.add('docProps/app.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Words</Application></Properties>');
    zip.add('word/document.xml', documentXml);
    zip.add('word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`);
    zip.add('word/styles.xml', stylesXml(doc.styles, this.lang, this.tableStyles));
    zip.add('word/settings.xml', settingsXml(hf, formats, doc.trackChanges, doc.page));
    zip.add('word/numbering.xml', this.numberingXml());
    if (this.picBullets?.length) {
      zip.add('word/_rels/numbering.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        this.picBullets.map((b) => `<Relationship Id="${b.rid}" Type="${REL}/image" Target="${b.name}"/>`).join('') + '</Relationships>');
    }
    zip.add('word/footnotes.xml', footnotes);
    zip.add('word/endnotes.xml', endnotes);
    zip.add('word/fontTable.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:fonts ${NS}/>`);
    for (const p of this.parts) zip.add(`word/${p.name}`, p.xml);
    for (const m2 of this.media) zip.add(m2.name, m2.data, false);
    return zip.finish();
  }
}

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------

function getStyle(element, property) {
  return element.style.getPropertyValue(property);
}

// A thick underline or strikethrough (Word: "thick", "dottedHeavy", ...; ODF: width "bold").
export const THICK_LINE = '0.14em';
export function isThickLine(value) {
  const v = String(value || '').trim();
  const n = parseFloat(v);
  if (!Number.isFinite(n)) return v === 'thick';
  return v.endsWith('em') ? n >= 0.1 : v.endsWith('pt') ? n >= 1.4 : v.endsWith('px') ? n >= 1.9 : false;
}

// Word's underline values from CSS: line style and thickness.
const HEAVY = { single: 'thick', dotted: 'dottedHeavy', dash: 'dashedHeavy', wave: 'wavyHeavy' };
export function underlineValue(style, thickness) {
  const base = style === 'double' ? 'double' : style === 'dotted' ? 'dotted' : style === 'dashed' ? 'dash' : style === 'wavy' ? 'wave' : 'single';
  return isThickLine(thickness) ? HEAVY[base] || base : base;
}

// CSS from Word's underline values (style, thickness).
export function underlineCss(value) {
  const v = String(value || 'single');
  const style = /^double|Double$/.test(v) ? 'double' : /^dotted|^dotDash|^dotDotDash/.test(v) ? 'dotted' : /^dash/.test(v) ? 'dashed' : /^wav/.test(v) ? 'wavy' : '';
  return { style, thick: /Heavy$|^thick$/.test(v) };
}

// The character format of an element on top of the inherited one.
export function mergeFormat(format, element) {
  const f = { ...format };
  const tag = element.nodeName;
  if (tag === 'B' || tag === 'STRONG') f.bold = true;
  if (tag === 'I' || tag === 'EM') f.italic = true;
  if (tag === 'U') {
    // <u> with a line style, thickness and colour (the underline menu)
    f.underline = underlineValue(element.style?.textDecorationStyle, element.style?.textDecorationThickness);
    const uc = cssColorToHex(element.style?.textDecorationColor);
    if (uc) f.underlineColor = uc;
  }
  if (tag === 'S') {
    f.strike = true;
    f.dstrike = element.style?.textDecorationStyle === 'double';
    f.thickStrike = isThickLine(element.style?.textDecorationThickness);
  }
  if (tag === 'SUB') f.vertAlign = 'subscript';
  if (tag === 'SUP') f.vertAlign = 'superscript';
  if (tag === 'CODE') f.font = 'Consolas';
  if (tag === 'SPAN' && element.dataset.style) f.charStyle = element.dataset.style;
  if (element.lang && /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(element.lang)) f.lang = element.lang;
  if (element.getAttribute?.('spellcheck') === 'false') f.noProof = true;
  mergeEffects(f, element);
  const s = element.style;
  if (!s) return f;
  if (s.fontWeight) f.bold = s.fontWeight === 'bold' || parseInt(s.fontWeight, 10) >= 600;
  if (s.fontStyle) f.italic = s.fontStyle === 'italic' || s.fontStyle === 'oblique';
  const line = s.textDecorationLine || s.textDecoration;
  if (line) {
    if (line.includes('none')) {
      f.underline = null;
      f.strike = false;
      f.dstrike = false;
      f.thickStrike = false;
    }
    if (line.includes('underline')) {
      f.underline = underlineValue(s.textDecorationStyle, s.textDecorationThickness);
      const uc = cssColorToHex(s.textDecorationColor);
      if (uc) f.underlineColor = uc;
    }
    if (line.includes('line-through')) {
      f.strike = true;
      // style and thickness belong to the strikethrough when the text has no underline
      if (!line.includes('underline')) {
        f.dstrike = s.textDecorationStyle === 'double';
        f.thickStrike = isThickLine(s.textDecorationThickness);
      }
    }
  }
  if (s.verticalAlign === 'super') f.vertAlign = 'superscript';
  else if (s.verticalAlign === 'sub') f.vertAlign = 'subscript';
  const size = s.fontSize && s.fontSize !== 'smaller' ? points(s.fontSize) : null;
  if (size) f.size = size;
  if (s.fontFamily) f.font = s.fontFamily.split(',')[0].replace(/["']/g, '').trim();
  const color = cssColorToHex(s.color);
  if (color) f.color = color;
  const bg = s.backgroundColor;
  if (bg && bg !== 'transparent') {
    const hex = cssColorToHex(bg);
    if (hex) f.background = hex;
  } else if (bg === 'transparent') {
    f.background = null;
  }
  if (s.letterSpacing) f.spacing = points(s.letterSpacing);
  if (s.textTransform === 'uppercase') f.caps = true;
  if (s.fontVariant === 'small-caps' || s.fontVariantCaps === 'small-caps') f.smallCaps = true;
  else if (s.fontVariantCaps === 'normal') f.smallCaps = false;
  if (s.fontFeatureSettings) f.features = cssToFeatures(s.fontFeatureSettings);
  return f;
}

// OpenType features as Word 2010 settings (ligatures, number forms and spacing, stylistic set).
function featureProps(map) {
  if (!map || !map.size) return '';
  let p = '';
  const lig = ligatureChoice(map);
  const word = { none: 'none', standard: 'standard', contextual: 'standardContextual', all: 'all' }[lig];
  if (word) p += `<w14:ligatures w14:val="${word}"/>`;
  if (map.get('onum') === 1) p += '<w14:numForm w14:val="oldStyle"/>';
  else if (map.get('lnum') === 1) p += '<w14:numForm w14:val="lining"/>';
  if (map.get('tnum') === 1) p += '<w14:numSpacing w14:val="tabular"/>';
  else if (map.get('pnum') === 1) p += '<w14:numSpacing w14:val="proportional"/>';
  const sets = [...map].filter(([k, v]) => /^ss\d\d$/.test(k) && v === 1).map(([k]) => Number(k.slice(2))).filter((n) => n >= 1 && n <= 20);
  if (sets.length) p += `<w14:stylisticSets>${sets.map((n) => `<w14:styleSet w14:id="${n}"/>`).join('')}</w14:stylisticSets>`;
  if (map.get('calt') === 1) p += '<w14:cntxtAlts/>';
  return p;
}

function runProps(f) {
  let p = '';
  if (f.charStyle) p += `<w:rStyle w:val="${esc(wordStyleId(f.charStyle))}"/>`;
  else if (f.link) p += '<w:rStyle w:val="Hyperlink"/>';
  if (f.font) {
    const font = esc(f.font);
    p += `<w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}"/>`;
  }
  if (f.bold !== undefined) p += f.bold ? '<w:b/><w:bCs/>' : '<w:b w:val="0"/><w:bCs w:val="0"/>';
  if (f.italic !== undefined) p += f.italic ? '<w:i/><w:iCs/>' : '<w:i w:val="0"/><w:iCs w:val="0"/>';
  if (f.caps) p += '<w:caps/>';
  if (f.smallCaps) p += '<w:smallCaps/>';
  if (f.strike) p += f.dstrike ? '<w:dstrike/>' : '<w:strike/>';
  if (f.outline) p += '<w:outline/>';
  if (f.shadow) p += '<w:shadow/>';
  if (f.emboss) p += '<w:emboss/>';
  if (f.engrave) p += '<w:imprint/>';
  if (f.noProof) p += '<w:noProof/>';
  if (f.hidden) p += '<w:vanish/>';
  if (f.color) p += `<w:color w:val="${f.color.slice(1)}"/>`;
  if (f.spacing) p += `<w:spacing w:val="${Math.round(f.spacing * 20)}"/>`;
  if (f.raise) p += `<w:position w:val="${Math.round(f.raise * 2)}"/>`;
  if (f.size) p += `<w:sz w:val="${Math.round(f.size * 2)}"/><w:szCs w:val="${Math.round(f.size * 2)}"/>`;
  if (f.underline) p += `<w:u w:val="${f.underline}"${f.underlineColor ? ` w:color="${f.underlineColor.slice(1)}"` : ''}/>`;
  if (f.charBorder) p += '<w:bdr w:val="single" w:sz="6" w:space="0" w:color="auto"/>';
  if (f.background) p += `<w:shd w:val="clear" w:color="auto" w:fill="${f.background.slice(1)}"/>`;
  if (f.vertAlign) p += `<w:vertAlign w:val="${f.vertAlign}"/>`;
  if (f.emphasis) p += `<w:em w:val="${{ dot: 'dot', disc: 'dot', circle: 'circle', accent: 'comma' }[f.emphasis] || 'dot'}"/>`;
  if (f.lang) p += `<w:lang w:val="${esc(f.lang)}"/>`;
  p += featureProps(f.features);
  return p ? `<w:rPr>${p}</w:rPr>` : '';
}

// Text as runs: tabs and special characters become their own elements.
function textRuns(text, format) {
  if (!text) return '';
  const props = runProps(format);
  let inner = '';
  for (const part of text.split(/(\t|\u00ad|\u2011)/)) {
    if (!part) continue;
    if (part === '\t') inner += '<w:tab/>';
    else if (part === '\u00ad') inner += '<w:softHyphen/>';
    else if (part === '\u2011') inner += '<w:noBreakHyphen/>';
    else if (format.deleted) inner += `<w:delText xml:space="preserve">${esc(part.replace(/\n/g, ' '))}</w:delText>`;
    else inner += `<w:t xml:space="preserve">${esc(part.replace(/\n/g, ' '))}</w:t>`;
  }
  return `<w:r>${props}${inner}</w:r>`;
}

// ---------------------------------------------------------------------------
// Fixed parts
// ---------------------------------------------------------------------------

// Word style ids of Words' own styles; styles read from Word ("w-<id>") keep their id.
function styleIdFor(id) {
  const clean = id.replace(/[^A-Za-z0-9_-]/g, '');
  return id.startsWith('w-') && clean.length > 2 ? clean.slice(2) : `WS${clean}`;
}

// The w:styleId of one of our styles (Word's own ids for the built-in styles).
function wordStyleId(id) {
  return WORD_STYLE_IDS[id] || styleIdFor(id);
}

function styleXml(s) {
  const wordId = wordStyleId(s.id);
  const name = isBuiltIn(s.id) ? WORD_STYLE_NAMES[s.id] : s.name || s.id;
  const character = s.type === 'character';
  let rPr = '';
  if (s.family) rPr += `<w:rFonts w:ascii="${esc(s.family)}" w:hAnsi="${esc(s.family)}" w:cs="${esc(s.family)}"/>`;
  if (s.bold) rPr += '<w:b/><w:bCs/>';
  if (s.italic) rPr += '<w:i/><w:iCs/>';
  if (s.allCaps) rPr += '<w:caps/>';
  if (s.smallCaps) rPr += '<w:smallCaps/>';
  if (s.color) rPr += `<w:color w:val="${s.color.replace('#', '')}"/>`;
  if (s.spacing) rPr += `<w:spacing w:val="${Math.round(s.spacing * 20)}"/>`;
  if (s.size || !character) rPr += `<w:sz w:val="${Math.round((s.size || 11) * 2)}"/><w:szCs w:val="${Math.round((s.size || 11) * 2)}"/>`;
  if (s.underline) rPr += '<w:u w:val="single"/>';
  if (s.shading && character) rPr += `<w:shd w:val="clear" w:color="auto" w:fill="${s.shading.slice(1)}"/>`;
  if (s.vertAlign) rPr += `<w:vertAlign w:val="${s.vertAlign === 'sub' ? 'subscript' : 'superscript'}"/>`;
  const quick = s.quick ? '<w:qFormat/>' : '';
  if (character) {
    return `<w:style w:type="character" w:styleId="${esc(wordId)}"><w:name w:val="${esc(name)}"/><w:basedOn w:val="DefaultParagraphFont"/>` +
      `${quick}${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}</w:style>`;
  }
  let pPr = '';
  if (s.border) {
    const line = (side) => `<w:${side} w:val="single" w:sz="4" w:space="${side === 'top' || side === 'bottom' ? 10 : 4}" w:color="${(s.borderColor || '#000000').slice(1)}"/>`;
    const sides = { bottom: ['bottom'], 'top-bottom': ['top', 'bottom'], box: ['top', 'left', 'bottom', 'right'] }[s.border] || [];
    pPr += `<w:pBdr>${sides.map(line).join('')}</w:pBdr>`;
  }
  if (s.shading) pPr += `<w:shd w:val="clear" w:color="auto" w:fill="${s.shading.slice(1)}"/>`;
  pPr += `<w:spacing w:before="${Math.round((s.before || 0) * 20)}" w:after="${Math.round((s.after || 0) * 20)}" w:line="${Math.round((s.lineHeight || 100) * 2.4)}" w:lineRule="auto"/>`;
  if (s.indent || s.firstLine || s.right) {
    pPr += `<w:ind w:left="${Math.round((s.indent || 0) * 20)}"${s.right ? ` w:right="${Math.round(s.right * 20)}"` : ''}` +
      `${s.firstLine ? (s.firstLine < 0 ? ` w:hanging="${Math.round(-s.firstLine * 20)}"` : ` w:firstLine="${Math.round(s.firstLine * 20)}"`) : ''}/>`;
  }
  if (s.contextual) pPr += '<w:contextualSpacing/>';
  if (s.align && s.align !== 'left') pPr += `<w:jc w:val="${s.align === 'justify' ? 'both' : s.align}"/>`;
  if (s.headingLevel) pPr += `<w:outlineLvl w:val="${s.headingLevel - 1}"/>`;
  const next = s.next && s.next !== s.id ? `<w:next w:val="${esc(wordStyleId(s.next))}"/>` : '';
  const basedOn = wordId === 'Normal' ? '' : '<w:basedOn w:val="Normal"/>';
  const priority = s.headingLevel ? '<w:uiPriority w:val="9"/>' : '';
  return `<w:style w:type="paragraph"${wordId === 'Normal' ? ' w:default="1"' : ''} w:styleId="${esc(wordId)}"><w:name w:val="${esc(name)}"/>${basedOn}${next}${priority}` +
    `${quick}<w:pPr>${pPr}</w:pPr><w:rPr>${rPr}</w:rPr></w:style>`;
}

function stylesXml(styles, lang, tableStyles = null) {
  const normal = styles.get('normal');
  const font = esc(normal.family || 'Calibri');
  let xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:styles ${NS}>` +
    `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${font}" w:eastAsia="${font}" w:hAnsi="${font}" w:cs="${font}"/>` +
    `<w:sz w:val="${Math.round(normal.size * 2)}"/><w:szCs w:val="${Math.round(normal.size * 2)}"/><w:lang w:val="${esc(lang)}"/></w:rPr></w:rPrDefault>` +
    '<w:pPrDefault><w:pPr><w:widowControl/><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>';
  for (const s of styles.styles) xml += styleXml(s);
  xml += '<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/></w:style>' +
    '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>' +
    '<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:basedOn w:val="TableNormal"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:style>';
  // the table styles used (Word's built-in ones by name; the cells carry their look)
  for (const [id, name] of tableStyles || []) {
    xml += `<w:style w:type="table" w:styleId="${esc(id)}"><w:name w:val="${esc(name)}"/><w:basedOn w:val="TableNormal"/><w:uiPriority w:val="49"/>` +
      '<w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:style>';
  }
  return xml + '</w:styles>';
}

function settingsXml(hf, formats, track, page = {}) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:settings ${NS}>` +
    `${page.color ? '<w:displayBackgroundShape/>' : ''}${page.gutter && page.gutterPos === 'top' ? '<w:gutterAtTop/>' : ''}${track ? '<w:trackRevisions/>' : ''}` +
    `<w:defaultTabStop w:val="709"/>${page.hyphenate ? '<w:autoHyphenation/>' : ''}${hf.differentOddEven ? '<w:evenAndOddHeaders/>' : ''}` +
    notePrXml('foot', formats, '<w:footnote w:id="-1"/><w:footnote w:id="0"/>') +
    notePrXml('end', formats, '<w:endnote w:id="-1"/><w:endnote w:id="0"/>') +
    '<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>';
}

// Page borders of the section (w:pgBorders, measured from the page edge).
function pageBordersXml(b) {
  if (!b || !b.style || b.style === 'none') return '';
  const val = { solid: 'single', double: 'double', dotted: 'dotted', dashed: 'dashed' }[b.style] || 'single';
  const color = /^#[0-9a-f]{6}$/i.test(b.color || '') ? b.color.slice(1) : '000000';
  const side = (name) => `<w:${name} w:val="${val}" w:sz="${Math.max(2, Math.min(96, Math.round((b.width || 1) * 8)))}" w:space="${Math.round(b.offset ?? 24)}" w:color="${color}"/>`;
  return `<w:pgBorders w:offsetFrom="page">${side('top')}${side('left')}${side('bottom')}${side('right')}</w:pgBorders>`;
}

// A text watermark as Word writes it: a VML text path (PowerPlusWaterMarkObject) in the header.
let watermarkCount = 0;
function watermarkXml(m, page, kind) {
  const [wMm, hMm] = pageSizeMm(page);
  const diagonal = m.layout !== 'horizontal';
  const width = Math.round((diagonal ? Math.hypot(wMm, hMm) * 0.6 : (wMm - page.margins.left - page.margins.right)) * 72 / 25.4);
  const height = Math.round(width / Math.max(1, [...m.text].length) * 1.4);
  const angle = diagonal ? Math.round(360 - Math.atan2(hMm, wMm) * 180 / Math.PI) : 0;
  const color = /^#[0-9a-f]{6}$/i.test(m.color || '') ? m.color : '#c0c0c0';
  watermarkCount++;
  return '<w:p><w:pPr><w:pStyle w:val="Header"/></w:pPr><w:r><w:rPr><w:noProof/></w:rPr><w:pict>' +
    '<v:shapetype id="_x0000_t136" coordsize="21600,21600" o:spt="136" adj="10800" path="m@7,l@8,m@5,21600l@6,21600e">' +
    '<v:formulas><v:f eqn="sum #0 0 10800"/><v:f eqn="prod #0 2 1"/><v:f eqn="sum 21600 0 @1"/><v:f eqn="sum 0 0 @2"/>' +
    '<v:f eqn="sum 21600 0 @3"/><v:f eqn="if @0 @3 0"/><v:f eqn="if @0 21600 @1"/><v:f eqn="if @0 0 @2"/><v:f eqn="if @0 @4 21600"/>' +
    '<v:f eqn="mid @5 @6"/><v:f eqn="mid @8 @5"/><v:f eqn="mid @7 @8"/><v:f eqn="mid @6 @7"/><v:f eqn="sum @6 0 @5"/></v:formulas>' +
    '<v:path textpathok="t" o:connecttype="custom" o:connectlocs="@9,0;@10,10800;@11,21600;@12,10800" o:connectangles="270,180,90,0"/>' +
    '<v:textpath on="t" fitshape="t"/><v:handles><v:h position="#0,bottomRight" xrange="6629,14971"/></v:handles>' +
    '<o:lock v:ext="edit" text="t" shapetype="t"/></v:shapetype>' +
    `<v:shape id="PowerPlusWaterMarkObject${watermarkCount}" o:spid="_x0000_s${2048 + watermarkCount}" type="#_x0000_t136" ` +
    `style="position:absolute;margin-left:0;margin-top:0;width:${width}pt;height:${height}pt;${angle ? `rotation:${angle};` : ''}z-index:-251657216;` +
    'mso-position-horizontal:center;mso-position-horizontal-relative:margin;mso-position-vertical:center;mso-position-vertical-relative:margin" ' +
    `o:allowincell="f" fillcolor="${color}" stroked="f">${m.semitransparent === false ? '' : '<v:fill opacity=".5"/>'}` +
    `<v:textpath style="font-family:&quot;${esc(m.font || 'Calibri')}&quot;;font-size:1pt" string="${esc(m.text)}"/>` +
    `<w10:wrap anchorx="margin" anchory="margin"/></v:shape></w:pict></w:r></w:p>`.replace('PowerPlusWaterMarkObject', `PowerPlusWaterMarkObject${kind === 'primary' ? '' : kind}`);
}

function contentTypes(parts, files = []) {
  const main = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>' +
    '<Default Extension="jpg" ContentType="image/jpeg"/><Default Extension="gif" ContentType="image/gif"/>' +
    `<Override PartName="/word/document.xml" ContentType="${main}.document.main+xml"/>` +
    `<Override PartName="/word/styles.xml" ContentType="${main}.styles+xml"/>` +
    `<Override PartName="/word/settings.xml" ContentType="${main}.settings+xml"/>` +
    `<Override PartName="/word/numbering.xml" ContentType="${main}.numbering+xml"/>` +
    `<Override PartName="/word/footnotes.xml" ContentType="${main}.footnotes+xml"/>` +
    `<Override PartName="/word/endnotes.xml" ContentType="${main}.endnotes+xml"/>` +
    `<Override PartName="/word/fontTable.xml" ContentType="${main}.fontTable+xml"/>` +
    parts.map((p) => `<Override PartName="/word/${p.name}" ContentType="${main}.${p.part}+xml"/>`).join('') +
    files.map((f) => `<Override PartName="/${f.name}" ContentType="${esc(f.type)}"/>`).join('') +
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>';
}

function coreXml(doc) {
  const p = cleanProperties(doc.properties);
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ' +
    'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
    `${p.title ? `<dc:title>${esc(p.title)}</dc:title>` : ''}${p.subject ? `<dc:subject>${esc(p.subject)}</dc:subject>` : ''}` +
    `${p.author ? `<dc:creator>${esc(p.author)}</dc:creator>` : ''}${p.keywords ? `<cp:keywords>${esc(p.keywords)}</cp:keywords>` : ''}` +
    `<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`;
}

// doc: {html, page, hf, styles, noteFormats, properties, lang}. Returns the bytes of the file.
export async function writeDocx(doc) {
  return new DocxWriter(doc).write();
}
