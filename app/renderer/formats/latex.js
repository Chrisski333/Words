// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Export as LaTeX (File > Export as LaTeX). The document becomes an "article" that pdfLaTeX,
// XeLaTeX and LuaLaTeX compile with the packages of a usual TeX distribution (TeX Live, MiKTeX,
// Overleaf):
//   page size and margins (geometry), language (babel), headings (\section ... \subparagraph,
//   numbered like the heading numbering of the document or unnumbered), paragraphs (alignment,
//   page breaks, quotes, title and subtitle), character formatting (bold, italic, underline,
//   strikethrough, super-/subscript, small caps, colours, highlighting, sizes), lists (enumitem,
//   with the number formats of the lists; other numbers as fixed labels), tables (with merged
//   cells, cell colours and column widths), pictures (graphicx), links and bookmarks (hyperref),
//   footnotes and endnotes (with the note options), formulas, text columns (multicol), text boxes,
//   drop caps (lettrine), the table of contents, headers and footers (fancyhdr), watermark and
//   page colour, document properties.
// writeLatex() returns the text of the .tex file and the pictures it refers to (images/...);
// exportLatexZip() packs both into a ZIP archive (as Overleaf imports it).

import { ZipWriter } from './zip.js';
import { tableGrid } from './txtp.js';
import { cleanNoteFormats, customMark, kindOf } from '../notes.js';
import { numberHeadings } from '../headings.js';
import { pageSizeMm } from '../pages.js';
import { sanitizeFragment } from '../sanitize.js';
import { definitionOf, renumberLists } from '../lists.js';
import { dropCapOf, fxTokens, parseTabs } from '../formatting.js';
import { bakePictureStyle } from '../images.js';

const NOTES_NAMES = { de: 'Anmerkungen', en: 'Notes', fr: 'Notes', it: 'Note', nl: 'Noten', pt: 'Notas', es: 'Notas' };
const BABEL = { de: 'ngerman', en: 'english', fr: 'french', it: 'italian', nl: 'dutch', pt: 'portuguese', es: 'spanish' };
const SECTIONS = ['section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph', 'subparagraph'];
const COUNTERS = ['section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph'];
const COUNTER_FORMATS = { decimal: '\\arabic', 'upper-roman': '\\Roman', 'lower-roman': '\\roman', 'upper-alpha': '\\Alph', 'lower-alpha': '\\alph' };
const NOTE_COUNTERS = { arabic: '\\arabic', roman: '\\Roman', lowerRoman: '\\roman', lower: '\\alph', upper: '\\Alph', symbols: '\\fnsymbol' };
const PAPERS = { A4: 'a4paper', A5: 'a5paper', A3: 'a3paper', Letter: 'letterpaper', Legal: 'legalpaper' };
const MM_PT = 72.27 / 25.4;
// a tab in the text, until paragraph() knows the tab stops of its paragraph
const TAB_MARK = '\uE000';

// Text with the special characters of TeX escaped.
export function texEscape(text) {
  return String(text).replace(/[\\{}$&%#_^~"\u00a0\u00ad\u2009\u202f\t]|--|''|``|<|>|\|/g, (c) => ({
    '\\': '\\textbackslash{}', '{': '\\{', '}': '\\}', $: '\\$', '&': '\\&', '%': '\\%', '#': '\\#', _: '\\_',
    '^': '\\textasciicircum{}', '~': '\\textasciitilde{}', '\u00a0': '~', '\u00ad': '\\-', '\u2009': '\\,', '\u202f': '\\,',
    '\t': '\\quad{}', '--': '-{}-', "''": "'{}'", '``': '`{}`', '"': '\\textquotedbl{}', '<': '\\textless{}', '>': '\\textgreater{}', '|': '\\textbar{}',
  })[c]).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u200b]/g, '');
}

function hex(color) {
  const c = String(color || '').trim();
  let m = /^#([0-9a-f]{6})$/i.exec(c);
  if (m) return m[1].toUpperCase();
  m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(c);
  if (m) return (m[1] + m[1] + m[2] + m[2] + m[3] + m[3]).toUpperCase();
  m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(c);
  if (m && (m[4] === undefined || Number(m[4]) > 0)) return [m[1], m[2], m[3]].map((v) => Number(v).toString(16).padStart(2, '0')).join('').toUpperCase();
  return '';
}

// A length of CSS (px, pt, cm, mm, in) in points, or null.
function points(value) {
  const m = /^(-?[\d.]+)(px|pt|cm|mm|in)?$/.exec(String(value || '').trim());
  if (!m) return null;
  const n = parseFloat(m[1]);
  return n * ({ px: 0.75, pt: 1, cm: 72 / 2.54, mm: 72 / 25.4, in: 72 }[m[2] || 'px']);
}

const round = (n) => Math.round(n * 100) / 100;

class LatexWriter {
  constructor(doc) {
    this.doc = doc;
    this.packages = new Set(['graphicx', 'hyperref']);
    this.images = [];       // {name, bytes}
    this.labels = new Set();
    this.hasEndnotes = false;
    this.notes = cleanNoteFormats(doc.noteFormats);
    const [w] = pageSizeMm(doc.page);
    const m = doc.page.margins;
    this.textWidth = (w - m.left - m.right) * MM_PT;
    this.numbered = !!doc.page.headingNumbering;
    this.changeAuthors = new Map();
    this.commentsWritten = new Set();
    this.lastCommentNode = new Map();
    this.fonts = false;
  }

  use(name) {
    this.packages.add(name);
  }

  // ---- inline content -----------------------------------------------------

  inline(node, ctx = {}) {
    let out = '';
    for (const child of node.childNodes) out += this.inlineNode(child, ctx);
    return out;
  }

  inlineNode(n, ctx) {
    if (n.nodeType === 3) {
      if (ctx.code) return texEscape(n.data);
      // tabs: a marker that paragraph() turns into a move to the next tab stop
      return n.data.split('\t').map((part) => texEscape(part.replace(/\s+/g, ' '))).join(TAB_MARK);
    }
    if (n.nodeType !== 1) return '';
    const tag = n.nodeName;
    if (tag === 'BR') return ctx.inTable ? '\\newline{}' : '\\\\\n';
    if (tag === 'SUP' && n.classList.contains('ws-note')) return this.note(n);
    if (n.classList.contains('ws-math')) {
      const src = (n.dataset.math || '').trim();
      return src ? (n.dataset.display === 'block' ? `\n\\[ ${src} \\]\n` : `$${src}$`) : '';
    }
    if (tag === 'IMG') return this.image(n);
    if (tag === 'DEL' || tag === 'INS') {
      // tracked changes with the changes package (with its author), like Word's markup
      const inner = this.inline(n, ctx);
      if (!inner || ctx.inHeading || ctx.inNote) return tag === 'DEL' ? '' : inner;
      this.use('changes');
      const author = this.changeAuthor(n.dataset.author);
      return `\\${tag === 'DEL' ? 'deleted' : 'added'}${author ? `[id=${author}]` : ''}{${inner}}`;
    }
    if (n.classList.contains('ws-tab')) return '\\quad{}';
    if (n.classList.contains('ws-push') || n.dataset.media) return '';
    if (tag === 'DIV' && n.classList.contains('ws-textbox')) return this.textBox(n);
    if (/^(P|H[1-6]|DIV|LI)$/.test(tag)) return `${this.inline(n, ctx)}${ctx.inTable ? '\\newline{}' : '\\par{}'}`;
    if (tag === 'UL' || tag === 'OL') return this.list(n, 0);
    if (fxTokens(n.getAttribute('data-fx')).includes('hidden')) return '';
    let inner = this.inline(n, { ...ctx, code: ctx.code || tag === 'CODE' });
    if (!inner) return '';
    // the bookmark of a text
    if (n.dataset.bookmark) inner = `\\hypertarget{${this.label(n.dataset.bookmark)}}{}${inner}`;
    const wrap = (cmd) => { inner = `${cmd}{${inner}}`; };
    const s = n.style;
    switch (tag) {
      case 'B': case 'STRONG': wrap('\\textbf'); break;
      case 'I': case 'EM': case 'CITE': case 'DFN': wrap('\\textit'); break;
      case 'U': this.use('ulem'); wrap('\\uline'); break;
      case 'S': case 'STRIKE': this.use('ulem'); wrap('\\sout'); break;
      case 'SUP': wrap('\\textsuperscript'); break;
      case 'SUB': wrap('\\textsubscript'); break;
      case 'CODE': case 'KBD': case 'SAMP': wrap('\\texttt'); break;
      case 'MARK': this.use('xcolor'); inner = `\\colorbox{yellow}{${inner}}`; break;
      case 'A': {
        const href = n.getAttribute('href') || '';
        if (href.startsWith('#') && href.length > 1) inner = `\\hyperlink{${this.label(decodeURIComponent(href.slice(1)))}}{${inner}}`;
        else if (/^(https?|mailto|ftp):/i.test(href)) inner = `\\href{${href.replace(/[\\{}%#~^]/g, (c) => `\\${c}`)}}{${inner}}`;
        break;
      }
      default: break;
    }
    // character styles
    switch (n.dataset.style) {
      case 'strong': wrap('\\textbf'); break;
      case 'emphasis': case 'subtleEmphasis': case 'bookTitle': wrap('\\emph'); break;
      case 'intenseEmphasis': inner = `\\textbf{\\emph{${inner}}}`; break;
      case 'subtleReference': case 'intenseReference': wrap('\\textsc'); break;
      default: break;
    }
    // inline formatting
    if (s.fontWeight === 'bold' || Number(s.fontWeight) >= 600) wrap('\\textbf');
    if (s.fontStyle === 'italic') wrap('\\textit');
    const deco = `${s.textDecorationLine || ''} ${s.textDecoration || ''}`;
    if (/underline/.test(deco) && tag !== 'U' && tag !== 'A') {
      this.use('ulem');
      wrap(/double/.test(s.textDecorationStyle || s.textDecoration) ? '\\uuline' : /wavy/.test(s.textDecorationStyle || s.textDecoration) ? '\\uwave' : '\\uline');
    }
    if (/line-through/.test(deco) && tag !== 'S' && tag !== 'STRIKE') {
      this.use('ulem');
      wrap('\\sout');
    }
    if (s.fontVariant === 'small-caps' || s.fontVariantCaps === 'small-caps') wrap('\\textsc');
    if (s.textTransform === 'uppercase') wrap('\\MakeUppercase');
    if (s.verticalAlign === 'super') wrap('\\textsuperscript');
    else if (s.verticalAlign === 'sub') wrap('\\textsubscript');
    const size = points(s.fontSize);
    if (size && size > 0 && !ctx.inHeading) inner = `{\\fontsize{${round(size)}}{${round(size * 1.2)}}\\selectfont ${inner}}`;
    const color = hex(s.color);
    if (color && color !== '000000') {
      this.use('xcolor');
      inner = `\\textcolor[HTML]{${color}}{${inner}}`;
    }
    const background = hex(s.backgroundColor);
    if (background && background !== 'FFFFFF') {
      this.use('xcolor');
      inner = `{\\setlength{\\fboxsep}{0pt}\\colorbox[HTML]{${background}}{\\strut ${inner}}}`;
    }
    // character effects (formatting.js): border, outline, shadow, emboss, engrave
    const fx = fxTokens(n.getAttribute('data-fx'));
    if (fx.includes('outline')) {
      this.use('contour');
      this.use('xcolor');
      inner = `\\contour{black}{\\textcolor{white}{${inner}}}`;
    } else if (fx.includes('shadow') || fx.includes('emboss') || fx.includes('engrave')) {
      this.use('contour');
      this.use('xcolor');
      inner = `\\contour{${fx.includes('shadow') ? 'gray' : 'lightgray'}}{${inner}}`;
    }
    if (fx.includes('border')) inner = `{\\setlength{\\fboxsep}{1pt}\\fbox{${inner}}}`;
    if (fx.some((f) => f.startsWith('emph-'))) {
      this.use('ulem');
      inner = `\\uline{${inner}}`;
    }
    // the font of the text (XeLaTeX and LuaLaTeX, if it is installed)
    const family = (s.fontFamily || '').split(',')[0].replace(/["']/g, '').trim();
    if (family && /^[\p{L}\p{N} ._-]{1,60}$/u.test(family)) {
      this.fonts = true;
      inner = `\\wsfont{${family}}{${inner}}`;
    }
    // a comment: its text in the margin, at the end of the commented text
    const commentId = Number(n.dataset.comment);
    if (commentId && !ctx.inNote && !ctx.inHeading && !this.commentsWritten.has(commentId) && this.lastCommentNode.get(commentId) === n) {
      this.commentsWritten.add(commentId);
      const notes = (this.doc.comments || []).filter((c) => c.id === commentId || c.parent === commentId);
      if (notes.length) {
        this.use('marginnote');
        this.use('xcolor');
        const body = notes.map((c) => `\\textbf{${texEscape(c.author || '')}:} ${texEscape(String(c.text || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim())}`).join('\\par{}');
        inner += `\\marginnote{\\raggedright\\scriptsize\\color{gray}${body}}`;
      }
    }
    return inner;
  }

  // The id of an author of tracked changes (\definechangesauthor in the preamble).
  changeAuthor(name) {
    const author = String(name || '').trim();
    if (!author) return '';
    if (!this.changeAuthors.has(author)) this.changeAuthors.set(author, `A${this.changeAuthors.size + 1}`);
    return this.changeAuthors.get(author);
  }

  label(name) {
    return String(name).replace(/[^A-Za-z0-9:._-]/g, '-').slice(0, 80) || 'mark';
  }

  // The tabs of a paragraph to its tab stops (tabto): left, centred and decimal stops at their
  // position, a right stop at the right margin as a fill (with its leader); without stops every 1.25 cm.
  tabs(text, block) {
    if (!text.includes(TAB_MARK)) return text;
    const stops = parseTabs(block.closest('[data-tabs]')?.dataset.tabs);
    this.use('tabto');
    let k = 0;
    const parts = text.split(TAB_MARK);
    let out = parts[0];
    for (let i = 1; i < parts.length; i++) {
      const stop = stops[k++];
      let cmd;
      if (!stop) cmd = '\\tab{}';
      else if (stop.align === 'right' && stop.pos >= this.textWidth - 14) {
        cmd = { dot: '\\dotfill{}', hyphen: '\\leaders\\hbox to 0.6em{\\hss-\\hss}\\hfill{}', underscore: '\\hrulefill{}' }[stop.leader] || '\\hfill{}';
      } else {
        cmd = `\\tabto{${round(stop.pos)}pt}`;
        // centred, right and decimal stops: the text up to the next tab in a box of no width
        // at the stop, centred on it or ending there (at the decimal separator)
        const seg = parts[i];
        const balanced = seg && [...seg].reduce((d, c) => (d < 0 ? d : d + (c === '{' ? 1 : c === '}' ? -1 : 0)), 0) === 0;
        if (balanced && stop.align === 'center') {
          out += `${cmd}\\makebox[0pt][c]{${seg}}`;
          continue;
        }
        if (balanced && stop.align === 'right') {
          out += `${cmd}\\makebox[0pt][r]{${seg}}`;
          continue;
        }
        if (balanced && stop.align === 'decimal') {
          const m = /^([^{}\\]*?\d)([.,]\d[^{}\\]*)$/.exec(seg);
          if (m) {
            out += `${cmd}\\makebox[0pt][r]{${m[1]}}${m[2]}`;
            continue;
          }
          if (/^[^{}\\]*\d[^{}\\]*$/.test(seg)) {
            out += `${cmd}\\makebox[0pt][r]{${seg}}`;
            continue;
          }
        }
      }
      out += cmd + parts[i];
    }
    return out;
  }

  // ---- notes ----------------------------------------------------------------

  note(mark) {
    const holder = document.createElement('div');
    holder.append(sanitizeFragment(mark.dataset.note || ''));
    const text = [...holder.children].map((b) => this.inline(b, { inNote: true })).join('\\par{} ').trim() || this.inline(holder, { inNote: true });
    const custom = customMark(mark);
    if (kindOf(mark) === 'end') {
      this.hasEndnotes = true;
      this.use('endnotes');
      return custom ? `{\\renewcommand{\\theendnote}{${texEscape(custom)}}\\endnote{${text}}\\addtocounter{endnote}{-1}}` : `\\endnote{${text}}`;
    }
    return custom ? `{\\renewcommand{\\thefootnote}{${texEscape(custom)}}\\footnote{${text}}\\addtocounter{footnote}{-1}}` : `\\footnote{${text}}`;
  }

  // ---- pictures and frames --------------------------------------------------

  image(img) {
    const graphic = this.graphic(img);
    const width = points(img.style.width) || (Number(img.getAttribute('width')) || img.naturalWidth || 0) * 0.75;
    const w = Math.min(round(width || this.textWidth / 2), round(this.textWidth));
    switch (img.dataset.wrap) {
      case 'left': case 'right': {
        // text around the picture (wrapfig with the number of lines beside it); a paragraph shorter
        // than the picture would carry the indent into the next ones: the picture stands alone there
        const height = points(img.style.height) || (Number(img.getAttribute('height')) || 0) * 0.75 ||
          (img.naturalWidth ? w * img.naturalHeight / img.naturalWidth : w * 0.75);
        const lines = Math.max(2, Math.ceil(height / 13.6) + 1);
        const chars = (img.closest('p, li, h1, h2, h3, h4, h5, h6')?.textContent || '').trim().length;
        const textLines = chars * 5.2 / Math.max(40, this.textWidth - w - 8);
        if (textLines < lines) {
          // the paragraph beside the picture in two boxes side by side (paragraph())
          const para = img.closest('p');
          if (para && para === this.sidePara && !this.sideImage) {
            this.sideImage = { graphic, width: w, side: img.dataset.wrap };
            return '';
          }
          const env = img.dataset.wrap === 'left' ? 'flushleft' : 'flushright';
          return `\n\\begin{${env}}\n${graphic}\n\\end{${env}}\n`;
        }
        this.use('wrapfig');
        return `\n\\begin{wrapfigure}[${lines}]{${img.dataset.wrap === 'left' ? 'l' : 'r'}}{${round(w + 8)}pt}\n\\centering ${graphic}\n\\end{wrapfigure}\n`;
      }
      case 'block': {
        // alone between the lines
        const env = img.dataset.align === 'center' ? 'center' : img.dataset.align === 'right' ? 'flushright' : 'flushleft';
        return `\n\\begin{${env}}\n${graphic}\n\\end{${env}}\n`;
      }
      default:
        return graphic;
    }
  }

  graphic(img) {
    const src = img.getAttribute('src') || '';
    const m = /^data:image\/(png|jpe?g|gif|svg\+xml|webp);base64,(.*)$/i.exec(src);
    let width = points(img.style.width) || (Number(img.getAttribute('width')) || img.naturalWidth || 0) * 0.75;
    const opts = width ? `width=${Math.min(round(width), round(this.textWidth))}pt` : 'width=\\linewidth';
    if (!m || !['png', 'jpg', 'jpeg'].includes(m[1].toLowerCase())) {
      // only PNG and JPEG compile everywhere: other pictures as a frame of their size
      return `\\fbox{\\parbox{${width ? Math.min(round(width), round(this.textWidth)) : 100}pt}{\\centering\\small ${texEscape(img.getAttribute('alt') || '')}}}`;
    }
    const ext = m[1].toLowerCase() === 'png' ? 'png' : 'jpg';
    const name = `images/image${this.images.length + 1}.${ext}`;
    const binary = atob(m[2]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    this.images.push({ name, bytes });
    return `\\includegraphics[${opts},keepaspectratio]{${name}}`;
  }

  textBox(box) {
    const width = Math.min(points(box.style.width) || this.textWidth / 2, this.textWidth);
    const body = this.blocks(box).trim();
    return `\n\\noindent\\fbox{\\begin{minipage}{${round(width - 7)}pt}\n${body}\n\\end{minipage}}\n`;
  }

  // ---- lists ------------------------------------------------------------------

  list(list, depth, levels = definitionOf(list)) {
    const ordered = list.nodeName === 'OL';
    const def = levels?.[Math.min(depth, 8)];
    let env = ordered ? 'enumerate' : 'itemize';
    let options = '';
    let fixed = false;  // the numbers of the items as labels
    if (def && def.format === 'bullet') {
      env = 'itemize';
      if (def.text && def.text !== '•' && !def.picture) options = `label={${texEscape(def.text)}}`;
    } else if (def && def.format !== 'none') {
      env = 'enumerate';
      const own = (def.text.match(/%[1-9]/g) || []);
      if (COUNTER_FORMATS[def.format] && own.length === 1 && own[0] === `%${depth + 1}`) {
        options = `label={${texEscape(def.text).replace(`\\%${depth + 1}`, `${COUNTER_FORMATS[def.format]}*`)}}`;
        if (def.start !== 1) options += `, start=${def.start}`;
      } else {
        fixed = true;
      }
    } else if (def && def.format === 'none') {
      env = 'itemize';
      options = 'label={}';
    }
    if (options || fixed) this.use('enumitem');
    let out = `\\begin{${env}}${options ? `[${options}]` : ''}\n`;
    for (const li of list.children) {
      if (li.nodeName !== 'LI') continue;
      let own = '';
      let nested = '';
      for (const c of li.childNodes) {
        if (c.nodeType === 1 && (c.nodeName === 'OL' || c.nodeName === 'UL')) nested += this.list(c, depth + 1, levels);
        else if (c.nodeType === 1 && c.nodeName === 'P') own += `${own ? '\\par{} ' : ''}${this.inline(c)}`;
        else own += this.inlineNode(c, {});
      }
      const label = fixed && li.getAttribute('data-marker') ? `[${texEscape(li.getAttribute('data-marker'))}]` : '';
      out += `  \\item${label} ${own.trim()}\n${nested}`;
    }
    return `${out}\\end{${env}}\n`;
  }

  // ---- tables -----------------------------------------------------------------

  table(table) {
    this.use('array');
    const grid = tableGrid(table);
    if (!grid.columns) return '';
    // column widths from the first row with single cells (else equal)
    const widths = Array(grid.columns).fill(0);
    const colEls = table.querySelectorAll(':scope > colgroup > col');
    colEls.forEach((col, i) => { if (i < widths.length) widths[i] = points(col.style.width) || 0; });
    for (const { cell, column } of grid.cells) {
      if ((cell.colSpan || 1) === 1 && !widths[column]) widths[column] = points(cell.style.width) || 0;
    }
    const known = widths.reduce((a, b) => a + b, 0);
    const total = known > 0 ? known : this.textWidth;
    const fraction = widths.map((w) => (known > 0 && w ? w / total : 1 / grid.columns));
    const sum = fraction.reduce((a, b) => a + b, 0);
    const col = (i, span = 1) => {
      let f = 0;
      for (let k = i; k < i + span; k++) f += fraction[k] / sum;
      return `p{\\dimexpr ${round(Math.min(1, f) * 0.98)}\\linewidth-2\\tabcolsep\\relax}`;
    };
    let out = `\n\\noindent\\begin{tabular}{|${fraction.map((_, i) => col(i)).join('|')}|}\n\\hline\n`;
    const byRow = new Map();
    for (const c of grid.cells) {
      if (!byRow.has(c.row)) byRow.set(c.row, []);
      byRow.get(c.row).push(c);
    }
    for (let r = 0; r < grid.rows; r++) {
      const parts = [];
      let c = 0;
      const cells = byRow.get(r) || [];
      while (c < grid.columns) {
        const here = cells.find((x) => x.column === c);
        const owner = grid.taken[r]?.[c];
        if (here) {
          const cell = here.cell;
          const span = Math.max(1, cell.colSpan || 1);
          let content = [...cell.childNodes].some((n) => n.nodeType === 1 && /^(P|H[1-6])$/.test(n.nodeName))
            ? [...cell.childNodes].map((n) => (n.nodeType === 1 && /^(P|H[1-6])$/.test(n.nodeName) ? this.inline(n, { inTable: true }) : this.inlineNode(n, { inTable: true }))).filter(Boolean).join('\\newline{}')
            : this.inline(cell, { inTable: true });
          content = content.replace(/(\\newline\{\})+$/, '');
          if (cell.nodeName === 'TH') content = `\\textbf{${content}}`;
          const rows = Math.max(1, cell.rowSpan || 1);
          if (rows > 1) {
            this.use('multirow');
            content = `\\multirow{${rows}}{=}{${content}}`;
          }
          const bg = hex(cell.style.backgroundColor);
          if (bg && bg !== 'FFFFFF') {
            this.use('colortbl');
            this.use('xcolor');
            content = `\\cellcolor[HTML]{${bg}}${content}`;
          }
          const align = cell.style.textAlign || cell.querySelector('p')?.style.textAlign;
          if (align === 'center') content = `\\centering ${content}`;
          else if (align === 'right') content = `\\raggedleft ${content}`;
          parts.push(span > 1 ? `\\multicolumn{${span}}{|${col(c, span)}|}{${content}}` : content);
          c += span;
        } else {
          // a cell covered by a cell with rowspan from above
          const span = owner ? Math.max(1, owner.colSpan || 1) : 1;
          parts.push(span > 1 ? `\\multicolumn{${span}}{|${col(c, span)}|}{}` : '');
          c += span;
        }
      }
      // lines below the row, except under cells that continue into the next row
      const open = [];
      for (let k = 0; k < grid.columns; k++) {
        const owner = grid.taken[r]?.[k];
        open.push(!!owner && grid.taken[r + 1]?.[k] === owner);
      }
      let rule = '\\hline';
      if (open.some(Boolean)) {
        rule = '';
        let start = -1;
        for (let k = 0; k <= grid.columns; k++) {
          if (k < grid.columns && !open[k]) {
            if (start < 0) start = k;
          } else if (start >= 0) {
            rule += `\\cline{${start + 1}-${k}}`;
            start = -1;
          }
        }
      }
      out += `${parts.join(' & ')} \\\\ ${rule}\n`;
    }
    return `${out}\\end{tabular}\n\n`;
  }

  // ---- blocks -------------------------------------------------------------------

  heading(h) {
    const level = Number(h.nodeName[1]);
    const text = this.inline(h, { inHeading: true }).replace(/\\\\\n/g, ' ').trim();
    const star = !this.numbered || h.hasAttribute('data-nonum') || level > 5 ? '*' : '';
    let out = `\\${SECTIONS[level - 1]}${star}{${text}}`;
    if (star && this.hasToc && level <= 3) out += `\n\\addcontentsline{toc}{${SECTIONS[level - 1]}}{${text}}`;
    if (h.dataset.bookmark) out += `\\label{${this.label(h.dataset.bookmark)}}\\hypertarget{${this.label(h.dataset.bookmark)}}{}`;
    return `${out}\n\n`;
  }

  paragraph(p) {
    if (p.dataset.toc) {
      const kind = p.dataset.toc;
      if (kind === 'figure' || kind === 'table') {
        // a table of figures: LaTeX lists the captions (\captionof) itself
        if (this.listsWritten.has(kind)) return '';
        this.listsWritten.add(kind);
        return kind === 'figure' ? '\\listoffigures\n\n' : '\\listoftables\n\n';
      }
      if (kind === 'equation') {
        const entry = p.querySelector('.ws-toc-text')?.textContent.trim();
        return entry ? `\\noindent ${texEscape(entry)}\\par\n` : '';
      }
      if (this.tocWritten) return '';
      this.tocWritten = true;
      return '\\tableofcontents\n\n';
    }
    const caption = this.caption(p);
    if (caption) return caption;
    const s = p.style;
    let text = '';
    const drop = dropCapOf(p);
    if (drop) {
      // the first letter as a drop cap
      this.use('lettrine');
      const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      let first = walker.nextNode();
      while (first && !first.data.trim()) first = walker.nextNode();
      if (first) {
        const i = first.data.search(/\S/);
        const letter = [...first.data.slice(i)][0];
        const copy = p.cloneNode(true);
        const cw = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
        let cf = cw.nextNode();
        while (cf && !cf.data.trim()) cf = cw.nextNode();
        cf.data = cf.data.slice(i + letter.length);
        // a short paragraph: room below it for the letter
        const lines = drop.lines || 3;
        const estimate = Math.max(1, Math.ceil(p.textContent.length / 85));
        text = `\\lettrine[lines=${lines}]{${texEscape(letter)}}{}${this.inline(copy)}`;
        if (estimate < lines) this.afterDrop = `\\par\\vspace*{${lines - estimate}\\baselineskip}`;
      }
    }
    if (!text) {
      this.sidePara = p;
      this.sideImage = null;
      text = this.inline(p);
      this.sidePara = null;
    }
    text = this.tabs(text, p);
    text = text.replace(/(\\\\\n)+$/, '').trim();
    if (this.afterDrop) {
      text += this.afterDrop;
      this.afterDrop = '';
    }
    let before = '';
    if (s.breakBefore === 'page' || s.pageBreakBefore === 'always') before = '\\newpage\n';
    if (this.sideImage) {
      // a short paragraph beside a wrapped picture: picture and text as two minipages
      const { graphic, width, side } = this.sideImage;
      this.sideImage = null;
      const pic = `\\begin{minipage}[t]{${round(width)}pt}\\vspace{0pt}\\centering ${graphic}\\end{minipage}`;
      const body = `\\begin{minipage}[t]{\\dimexpr\\linewidth-${round(width + 12)}pt\\relax}\\vspace{0pt}${text}\\end{minipage}`;
      const after2 = s.breakAfter === 'page' || s.pageBreakAfter === 'always' ? '\n\\newpage' : '';
      return `${before}\\par\\noindent ${side === 'left' ? `${pic}\\hfill ${body}` : `${body}\\hfill ${pic}`}\\par\\medskip\n\n${after2}`;
    }
    const after = s.breakAfter === 'page' || s.pageBreakAfter === 'always' ? '\n\\newpage' : '';
    if (!text) return `${before}\\medskip\n\n${after}`;
    switch (p.dataset.style) {
      case 'title': return `${before}\\begin{center}\n{\\LARGE ${text}\\par}\n\\end{center}\n\n${after}`;
      case 'subtitle': return `${before}\\begin{center}\n{\\large ${text}\\par}\n\\end{center}\n\n${after}`;
      case 'quote': return `${before}\\begin{quote}\n\\itshape ${text}\n\\end{quote}\n\n${after}`;
      case 'intenseQuote': return `${before}\\begin{quote}\n\\bfseries\\itshape ${text}\n\\end{quote}\n\n${after}`;
      case 'caption': return `${before}\\begin{center}\n{\\small ${text}\\par}\n\\end{center}\n\n${after}`;
      default: break;
    }
    const align = s.textAlign;
    if (align === 'center') return `${before}\\begin{center}\n${text}\n\\end{center}\n\n${after}`;
    if (align === 'right') return `${before}\\begin{flushright}\n${text}\n\\end{flushright}\n\n${after}`;
    const indent = points(s.marginLeft);
    if (indent && indent > 0) return `${before}\\begin{list}{}{\\setlength{\\leftmargin}{${round(indent)}pt}}\\item[]\n${text}\n\\end{list}\n\n${after}`;
    return `${before}${text}\n\n${after}`;
  }

  // A caption of a figure or table (captions.js) as \captionof: LaTeX numbers it and lists it in
  // \listoffigures and \listoftables.
  caption(p) {
    if (p.dataset.style !== 'caption') return '';
    const seq = p.querySelector('span.ws-seq[data-seq="figure"], span.ws-seq[data-seq="table"]');
    if (!seq) return '';
    const kind = seq.dataset.seq;
    const copy = p.cloneNode(true);
    const seqCopy = copy.querySelector('span.ws-seq');
    // the label before the number and the number itself are LaTeX's
    let n = copy.firstChild;
    while (n && n !== seqCopy && !n.contains?.(seqCopy)) {
      const next = n.nextSibling;
      n.remove();
      n = next;
    }
    seqCopy.remove();
    const first = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT).nextNode();
    if (first) first.data = first.data.replace(/^\s*[:.\u2013\u2014-]?\s*/, '');
    this.use('caption');
    const text = this.inline(copy).replace(/(\\\\\n)+$/, '').trim();
    return `{\\centering\\captionof{${kind}}{${text}}\\par}\n\n`;
  }

  blocks(container) {
    let out = '';
    for (const n of container.childNodes) {
      if (n.nodeType === 3) {
        if (n.data.trim()) out += `${texEscape(n.data.trim())}\n\n`;
        continue;
      }
      if (n.nodeType !== 1) continue;
      const tag = n.nodeName;
      if (/^H[1-6]$/.test(tag)) out += this.heading(n);
      else if (tag === 'P' || tag === 'PRE' || tag === 'BLOCKQUOTE' || tag === 'ADDRESS') out += tag === 'BLOCKQUOTE' ? `\\begin{quote}\n${this.blocks(n).trim()}\n\\end{quote}\n\n` : this.paragraph(n);
      else if (tag === 'UL' || tag === 'OL') out += `${this.list(n, 0)}\n`;
      else if (tag === 'TABLE') out += this.table(n);
      else if (tag === 'HR') out += n.classList.contains('ws-page-break') ? '\\newpage\n\n' : '\\noindent\\rule{\\linewidth}{0.4pt}\n\n';
      else if (tag === 'DIV' && n.classList.contains('ws-columns')) {
        const count = Math.max(1, Math.min(10, Number(n.dataset.columns?.split(/[ ,]/)[0]) || Number(n.style.columnCount) || 2));
        if (count > 1) {
          this.use('multicol');
          out += `\\begin{multicols}{${count}}\n${this.blocks(n)}\\end{multicols}\n\n`;
        } else {
          out += this.blocks(n);
        }
      } else if (tag === 'DIV' && n.classList.contains('ws-textbox')) out += this.textBox(n);
      else if (tag === 'DIV' || tag === 'SECTION' || tag === 'ARTICLE') out += this.blocks(n);
      else if (n.classList.contains('ws-math') && n.dataset.display === 'block') out += `\\[ ${n.dataset.math || ''} \\]\n\n`;
      else if (tag === 'IMG') out += `${this.image(n)}\n\n`;
      else out += `${this.inlineNode(n, {})}\n\n`;
    }
    return out;
  }

  // ---- header and footer --------------------------------------------------------

  hfText(html) {
    const holder = document.createElement('div');
    holder.append(sanitizeFragment(html || ''));
    const parts = { L: [], C: [], R: [] };
    for (const block of holder.children.length ? holder.children : [holder]) {
      const align = block.style?.textAlign;
      const key = align === 'center' ? 'C' : align === 'right' ? 'R' : 'L';
      const text = this.inline(block).replace(/\\\{PAGE\\\}/g, '\\thepage{}').replace(/\\\{PAGES\\\}/g, '\\pageref*{LastPage}');
      if (text.includes('LastPage')) this.use('lastpage');
      if (text.trim()) parts[key].push(text.trim());
    }
    return parts;
  }

  headerFooter() {
    const hf = this.doc.hf;
    if (!hf) return '';
    const header = hf.header?.primary || '';
    const footer = hf.footer?.primary || '';
    if (!header.replace(/<[^>]*>|&nbsp;|\s/g, '') && !footer.replace(/<[^>]*>|&nbsp;|\s/g, '')) return '';
    this.use('fancyhdr');
    let out = '\\pagestyle{fancy}\n\\fancyhf{}\n\\renewcommand{\\headrulewidth}{0pt}\n';
    for (const [part, html] of [['head', header], ['foot', footer]]) {
      const parts = this.hfText(html);
      for (const key of ['L', 'C', 'R']) if (parts[key].length) out += `\\fancy${part}[${key}]{${parts[key].join(' \\\\ ')}}\n`;
    }
    if (hf.firstNumber && hf.firstNumber !== 1) out += `\\setcounter{page}{${hf.firstNumber}}\n`;
    return out;
  }

  // ---- the document -------------------------------------------------------------

  // Pictures LaTeX cannot include (GIF, SVG, WebP, ...) become PNG; picture styles (border,
  // rounded corners, shadow) are drawn into the picture.
  async preparePictures(holder) {
    for (const img of holder.querySelectorAll('img')) {
      const src = img.getAttribute('src') || '';
      if (!src.startsWith('data:image/')) continue;
      try {
        const baked = await bakePictureStyle(img);
        if (baked) {
          img.setAttribute('src', baked.src);
          img.setAttribute('width', String(baked.width));
          img.removeAttribute('height');
          continue;
        }
        if (/^data:image\/(png|jpe?g);/i.test(src)) continue;
        const image = new Image();
        image.src = src;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth || 1;
        canvas.height = image.naturalHeight || 1;
        canvas.getContext('2d').drawImage(image, 0, 0);
        if (!img.getAttribute('width') && image.naturalWidth) img.setAttribute('width', String(image.naturalWidth));
        img.setAttribute('src', canvas.toDataURL('image/png'));
      } catch {
        // a picture that cannot be drawn stays a frame with its alternative text
      }
    }
  }

  async write() {
    const doc = this.doc;
    const holder = document.createElement('div');
    holder.append(sanitizeFragment(doc.html || ''));
    await this.preparePictures(holder);
    // the last element of each comment (its note goes into the margin there)
    for (const node of holder.querySelectorAll('[data-comment]')) this.lastCommentNode.set(Number(node.dataset.comment), node);
    if (doc.page.headingNumbering) numberHeadings(holder, doc.page.headingNumbering);
    // the numbers of the lists (labels of lists whose numbers LaTeX cannot make)
    renumberLists(holder);
    this.hasToc = !!holder.querySelector('p[data-toc="1"]');
    this.listsWritten = new Set();
    const body = this.blocks(holder).replace(/\n{3,}/g, '\n\n').trim().replaceAll(TAB_MARK, '\\quad{}');
    const hfSetup = this.headerFooter();

    const page = doc.page;
    const m = page.margins;
    const [w, h] = pageSizeMm(page);
    const paper = PAPERS[page.size] && page.orientation !== 'landscape' ? PAPERS[page.size] : '';
    const lang = String(doc.lang || 'en').slice(0, 2).toLowerCase();
    const babel = BABEL[lang] || 'english';
    const props = doc.properties || {};
    const pkg = (name, options = '') => (this.packages.has(name) ? `\\usepackage${options ? `[${options}]` : ''}{${name}}\n` : '');
    let pre = `% Exported by AUTEVICO Bureau Words. Compiles with pdfLaTeX, XeLaTeX or LuaLaTeX.\n\\documentclass[11pt]{article}\n`;
    // fonts: with XeLaTeX and LuaLaTeX those of the document, if they are installed
    const mainFont = String(doc.styles?.get?.('normal')?.family || '').replace(/[^\p{L}\p{N} ._-]/gu, '').trim();
    const fontSetup = (mainFont ? `  \\IfFontExistsTF{${mainFont}}{\\setmainfont{${mainFont}}}{}\n` : '') +
      (this.fonts ? '  \\newcommand{\\wsfont}[2]{\\IfFontExistsTF{#1}{{\\fontspec{#1}#2}}{#2}}\n' : '');
    pre += '\\usepackage{iftex}\n\\ifPDFTeX\n  \\usepackage[utf8]{inputenc}\n  \\usepackage[T1]{fontenc}\n  \\usepackage{lmodern}\n  \\usepackage{textcomp}\n' +
      `${this.fonts ? '  \\newcommand{\\wsfont}[2]{#2}\n' : ''}\\else\n  \\usepackage{fontspec}\n${fontSetup}\\fi\n`;
    pre += `\\usepackage[${lang === 'pt' && /-br/i.test(doc.lang || '') ? 'brazilian' : babel}]{babel}\n`;
    pre += `\\usepackage[${paper ? `${paper}, ` : `paperwidth=${round(w)}mm, paperheight=${round(h)}mm, `}left=${m.left}mm, right=${m.right}mm, top=${m.top + (page.gutterPos === 'top' ? page.gutter || 0 : 0)}mm, bottom=${m.bottom}mm${page.gutter && page.gutterPos !== 'top' ? `, bindingoffset=${page.gutter}mm` : ''}]{geometry}\n`;
    if (this.packages.has('colortbl') || page.color || page.watermark || doc.noteFormats) this.use('xcolor');
    pre += pkg('xcolor', this.packages.has('colortbl') ? 'table' : '');
    pre += pkg('graphicx') + pkg('ulem', 'normalem') + pkg('enumitem') + pkg('array') + pkg('multirow') + pkg('multicol') + pkg('lettrine') + pkg('lastpage') + pkg('fancyhdr') + pkg('caption') +
      pkg('wrapfig') + pkg('contour') + pkg('marginnote') + pkg('tabto');
    if (this.packages.has('changes')) {
      // tracked changes: the authors with their own colours
      pre += '\\usepackage[markup=underlined]{changes}\n';
      for (const [name, id] of this.changeAuthors) pre += `\\definechangesauthor[name={${texEscape(name)}}]{${id}}\n`;
    }
    if (this.packages.has('tabto')) pre += `\\NumTabs{${Math.max(1, Math.round(this.textWidth / (12.5 * MM_PT)))}}\n`;
    if (/\$|\\\[/.test(body)) pre += '\\usepackage{amsmath}\n\\usepackage{amssymb}\n';
    // notes
    const f = this.notes;
    if (f.footRestart === 'page' || f.footPos === 'page') pre += `\\usepackage[${[f.footRestart === 'page' ? 'perpage' : '', f.footPos === 'page' ? 'bottom' : ''].filter(Boolean).join(',')}]{footmisc}\n`;
    pre += pkg('endnotes');
    if (page.watermark?.text) pre += `\\usepackage{draftwatermark}\n\\SetWatermarkText{${texEscape(page.watermark.text)}}\n\\SetWatermarkScale{${page.watermark.layout === 'horizontal' ? 0.5 : 0.8}}\n\\SetWatermarkAngle{${page.watermark.layout === 'horizontal' ? 0 : 45}}\n${hex(page.watermark.color) ? `\\SetWatermarkColor[HTML]{${hex(page.watermark.color)}}\n` : ''}`;
    pre += '\\usepackage{hyperref}\n';
    const meta = [['pdftitle', props.title], ['pdfauthor', props.author], ['pdfsubject', props.subject], ['pdfkeywords', props.keywords]].filter(([, v]) => v);
    pre += `\\hypersetup{colorlinks=true, linkcolor=black, urlcolor=blue${meta.map(([k, v]) => `, ${k}={${texEscape(v)}}`).join('')}}\n`;
    // headings: numbered like the document, or not at all
    if (this.numbered) {
      const levels = page.headingNumbering;
      let parts = '';
      for (let l = 0; l < 5; l++) {
        const def = levels[l];
        const text = def.format === 'none' ? '' : texEscape(def.text).replace(/\\%([1-9])/g, (_, k) => {
          const i = Number(k) - 1;
          const fmt = i < l && def.legal ? 'decimal' : levels[i].format;
          return `${COUNTER_FORMATS[fmt] || '\\arabic'}{${COUNTERS[i]}}`;
        });
        parts += `\\renewcommand{\\the${COUNTERS[l]}}{${text}}\n`;
        if (def.start !== 1) parts += `\\setcounter{${COUNTERS[l]}}{${def.start - 1}}\n`;
      }
      // numbers with words ("Chapter 1") have room in the table of contents
      pre += '\\makeatletter\n\\renewcommand{\\numberline}[1]{#1\\quad}\n\\makeatother\n';
      pre += `\\setcounter{secnumdepth}{5}\n${parts.replace(/\\setcounter\{[a-z]+\}\{\d+\}\n/g, '')}`;
      this.counterStarts = parts.match(/\\setcounter\{[a-z]+\}\{\d+\}\n/g)?.join('') || '';
    }
    // note numbering and separator
    if (f.foot !== 'arabic') pre += `\\renewcommand{\\thefootnote}{${NOTE_COUNTERS[f.foot]}{footnote}}\n`;
    if (this.hasEndnotes) pre += `\\renewcommand{\\theendnote}{${NOTE_COUNTERS[f.end]}{endnote}}\n\\renewcommand{\\notesname}{${NOTES_NAMES[lang] || 'Notes'}}\n`;
    if (f.ruleLength !== 33 || f.ruleWidth !== 0.75 || f.ruleColor !== '#000000') {
      pre += `\\renewcommand{\\footnoterule}{\\kern-3pt{\\color[HTML]{${hex(f.ruleColor)}}\\hrule width ${round(f.ruleLength / 100)}\\columnwidth height ${f.ruleWidth}pt}\\kern 2.6pt}\n`;
    }
    if (page.color) pre += `\\pagecolor[HTML]{${hex(page.color)}}\n`;
    pre += hfSetup;
    if (props.title) pre += `\\title{${texEscape(props.title)}}\n`;
    if (props.author) pre += `\\author{${texEscape(props.author)}}\n`;
    let start = '';
    if (f.footStart !== 1) start += `\\setcounter{footnote}{${f.footStart - 1}}\n`;
    if (this.hasEndnotes && f.endStart !== 1) start += `\\setcounter{endnote}{${f.endStart - 1}}\n`;
    start += this.counterStarts || '';
    const end = this.hasEndnotes ? '\n\n\\theendnotes' : '';
    return { text: `${pre}\n\\begin{document}\n${start}\n${body}${end}\n\n\\end{document}\n`, images: this.images };
  }
}

// doc: {html, page, hf, noteFormats, properties, lang}. Returns {text, images: [{name, bytes}]}.
export async function writeLatex(doc) {
  return new LatexWriter(doc).write();
}

// The .tex file and its pictures as a ZIP archive.
export async function exportLatexZip(doc, name = 'document') {
  const { text, images } = await writeLatex(doc);
  const zip = new ZipWriter();
  zip.add(`${name}.tex`, text);
  for (const img of images) zip.add(img.name, img.bytes, false);
  return zip.finish();
}
