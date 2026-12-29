// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Formulas (Insert > Equation). A formula is written in a linear form (a subset of LaTeX:
// \frac{a}{b}, x^{2}, x_{i}, \sqrt[n]{x}, \sum_{i=1}^{n}, \left( \right), \begin{pmatrix} a & b \\ c & d
// \end{pmatrix}, \alpha, \le, \text{...}) and kept in the document as
// <span class="ws-math" data-math="source" contenteditable="false"><math>...</math></span>; the MathML
// is always made again from the source, never taken from a file.
//
// The common form between the formats is a small tree: {t: 'mi'|'mn'|'mo'|'mtext', v} for tokens,
// {t: 'mrow'|'mfrac'|'msqrt'|'mroot'|'msub'|'msup'|'msubsup'|'munder'|'mover'|'munderover', c: [...]},
// {t: 'fence', open, close, c: [...]}, {t: 'mtable', rows: [[cell, ...], ...]} and
// {t: 'mover', accent: true, c: [base, {t: 'mo', v: accent}]}.
// It is written as MathML (display, HTML, ODT), OMML (DOCX) and RTF math (\mmath), and read back
// from MathML (ODT formula objects), OMML and RTF.

const MAX_LENGTH = 20000;
const MAX_DEPTH = 60;

const GREEK = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ϵ', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ',
  iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', varpi: 'ϖ', rho: 'ρ', varrho: 'ϱ', sigma: 'σ',
  varsigma: 'ς', tau: 'τ', upsilon: 'υ', phi: 'ϕ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
};
const SYMBOLS = {
  infty: ['mi', '∞'], partial: ['mi', '∂'], nabla: ['mi', '∇'], emptyset: ['mi', '∅'], hbar: ['mi', 'ℏ'], ell: ['mi', 'ℓ'],
  Re: ['mi', 'ℜ'], Im: ['mi', 'ℑ'], aleph: ['mi', 'ℵ'],
  cdot: ['mo', '⋅'], times: ['mo', '×'], div: ['mo', '÷'], pm: ['mo', '±'], mp: ['mo', '∓'], ast: ['mo', '∗'], star: ['mo', '⋆'],
  le: ['mo', '≤'], leq: ['mo', '≤'], ge: ['mo', '≥'], geq: ['mo', '≥'], ne: ['mo', '≠'], neq: ['mo', '≠'], ll: ['mo', '≪'], gg: ['mo', '≫'],
  approx: ['mo', '≈'], equiv: ['mo', '≡'], sim: ['mo', '∼'], simeq: ['mo', '≃'], cong: ['mo', '≅'], propto: ['mo', '∝'],
  to: ['mo', '→'], rightarrow: ['mo', '→'], leftarrow: ['mo', '←'], leftrightarrow: ['mo', '↔'], Rightarrow: ['mo', '⇒'],
  Leftarrow: ['mo', '⇐'], Leftrightarrow: ['mo', '⇔'], mapsto: ['mo', '↦'], implies: ['mo', '⟹'], iff: ['mo', '⟺'],
  in: ['mo', '∈'], notin: ['mo', '∉'], ni: ['mo', '∋'], subset: ['mo', '⊂'], supset: ['mo', '⊃'], subseteq: ['mo', '⊆'],
  supseteq: ['mo', '⊇'], cup: ['mo', '∪'], cap: ['mo', '∩'], setminus: ['mo', '∖'], forall: ['mo', '∀'], exists: ['mo', '∃'],
  neg: ['mo', '¬'], land: ['mo', '∧'], wedge: ['mo', '∧'], lor: ['mo', '∨'], vee: ['mo', '∨'], oplus: ['mo', '⊕'], otimes: ['mo', '⊗'],
  circ: ['mo', '∘'], bullet: ['mo', '∙'], ldots: ['mo', '…'], dots: ['mo', '…'], cdots: ['mo', '⋯'], vdots: ['mo', '⋮'], ddots: ['mo', '⋱'],
  angle: ['mo', '∠'], perp: ['mo', '⊥'], parallel: ['mo', '∥'], mid: ['mo', '∣'], degree: ['mo', '°'], prime: ['mo', '′'],
  langle: ['mo', '⟨'], rangle: ['mo', '⟩'], lfloor: ['mo', '⌊'], rfloor: ['mo', '⌋'], lceil: ['mo', '⌈'], rceil: ['mo', '⌉'],
  vert: ['mo', '|'], Vert: ['mo', '‖'], lbrace: ['mo', '{'], rbrace: ['mo', '}'], '{': ['mo', '{'], '}': ['mo', '}'],
  '|': ['mo', '‖'], '%': ['mo', '%'], '&': ['mo', '&'], '#': ['mo', '#'], _: ['mo', '_'], $: ['mo', '$'],
};
const BIG = { sum: '∑', prod: '∏', coprod: '∐', int: '∫', iint: '∬', iiint: '∭', oint: '∮', bigcup: '⋃', bigcap: '⋂',
  bigvee: '⋁', bigwedge: '⋀', bigoplus: '⨁', bigotimes: '⨂' };
const BIG_CHARS = new Set(Object.values(BIG));
const FUNCTIONS = new Set(['sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh', 'coth',
  'log', 'ln', 'lg', 'exp', 'lim', 'max', 'min', 'sup', 'inf', 'det', 'dim', 'ker', 'deg', 'gcd', 'arg', 'Pr', 'mod']);
const ACCENTS = { hat: '\u0302', widehat: '\u0302', bar: '\u0305', overline: '\u203e', vec: '\u20d7', dot: '\u0307', ddot: '\u0308',
  tilde: '\u0303', widetilde: '\u0303', check: '\u030c', breve: '\u0306', acute: '\u0301', grave: '\u0300', overrightarrow: '\u2192' };
const ACCENT_NAMES = Object.fromEntries(Object.entries(ACCENTS).filter(([k]) => !['widehat', 'widetilde', 'bar'].includes(k)).map(([k, v]) => [v, k]));
const MATRICES = { matrix: ['', ''], pmatrix: ['(', ')'], bmatrix: ['[', ']'], Bmatrix: ['{', '}'], vmatrix: ['|', '|'],
  Vmatrix: ['‖', '‖'], cases: ['{', ''] };
const SPACES = { ',': '\u2009', ':': '\u205f', ';': '\u2004', quad: '\u2003', qquad: '\u2003\u2003', ' ': ' ', '!': '' };
const OPEN = { '(': '(', '[': '[', '\\{': '{', '\\lbrace': '{', '|': '|', '\\|': '‖', '\\langle': '⟨', '\\lfloor': '⌊', '\\lceil': '⌈', '.': '' };
const CLOSE = { ')': ')', ']': ']', '\\}': '}', '\\rbrace': '}', '|': '|', '\\|': '‖', '\\rangle': '⟩', '\\rfloor': '⌋', '\\rceil': '⌉', '.': '' };

// ---------------------------------------------------------------------------
// Linear form → tree
// ---------------------------------------------------------------------------

function tokenize(src) {
  const tokens = [];
  let i = 0;
  while (i < src.length && tokens.length < MAX_LENGTH) {
    const c = src[i];
    if (c === '\\') {
      const m = /^\\([A-Za-z]+|.)/s.exec(src.slice(i));
      if (!m) break;
      tokens.push({ k: 'cmd', v: m[1] });
      i += m[0].length;
    } else if (/\s/.test(c)) {
      i++;
    } else if (/[0-9]/.test(c)) {
      const m = /^[0-9]+(?:[.,][0-9]+)?/.exec(src.slice(i));
      tokens.push({ k: 'num', v: m[0] });
      i += m[0].length;
    } else {
      const ch = String.fromCodePoint(src.codePointAt(i));
      tokens.push({ k: 'char', v: ch });
      i += ch.length;
    }
  }
  return tokens;
}

class Parser {
  constructor(src) {
    this.src = String(src || '').slice(0, MAX_LENGTH);
    this.tokens = tokenize(this.src);
    this.pos = 0;
    this.depth = 0;
  }

  peek() {
    return this.tokens[this.pos];
  }

  next() {
    return this.tokens[this.pos++];
  }

  // A list of nodes up to the end or a stop token ('}', '&', '\\', \right, \end).
  list(stopAtRight = false) {
    const out = [];
    if (++this.depth > MAX_DEPTH) throw new Error('too deep');
    for (;;) {
      const tok = this.peek();
      if (!tok) break;
      if (tok.k === 'char' && tok.v === '}') break;
      if (tok.k === 'char' && tok.v === '&') break;
      if (tok.k === 'cmd' && (tok.v === '\\' || tok.v === 'end' || tok.v === 'cr')) break;
      if (tok.k === 'cmd' && tok.v === 'right' && stopAtRight) break;
      const atom = this.atom();
      if (atom) out.push(this.scripts(atom));
    }
    this.depth--;
    return out;
  }

  // {…} or a single atom
  argument() {
    const tok = this.peek();
    if (!tok) return { t: 'mrow', c: [] };
    if (tok.k === 'char' && tok.v === '{') {
      this.next();
      const c = this.list();
      if (this.peek()?.v === '}') this.next();
      return c.length === 1 ? c[0] : { t: 'mrow', c };
    }
    if (tok.k === 'num') {
      // only the first digit belongs to the argument (as in LaTeX: x^23 is x² followed by 3)
      this.next();
      if (tok.v.length > 1) this.tokens.splice(this.pos, 0, { k: 'num', v: tok.v.slice(1) });
      return { t: 'mn', v: tok.v[0] };
    }
    return this.atom() || { t: 'mrow', c: [] };
  }

  // An optional argument [..]
  optional() {
    if (this.peek()?.v !== '[' || this.peek().k !== 'char') return null;
    this.next();
    const c = [];
    while (this.peek() && !(this.peek().k === 'char' && this.peek().v === ']')) {
      const atom = this.atom();
      if (atom) c.push(this.scripts(atom));
    }
    this.next();
    return c.length === 1 ? c[0] : { t: 'mrow', c };
  }

  scripts(base) {
    let sub = null;
    let sup = null;
    for (;;) {
      const tok = this.peek();
      if (tok?.k === 'char' && tok.v === '_' && !sub) {
        this.next();
        sub = this.argument();
      } else if (tok?.k === 'char' && tok.v === '^' && !sup) {
        this.next();
        sup = this.argument();
      } else if (tok?.k === 'char' && tok.v === "'") {
        this.next();
        sup = sup ? { t: 'mrow', c: [sup, { t: 'mo', v: '′' }] } : { t: 'mo', v: '′' };
      } else break;
    }
    if (sub && sup) return { t: 'msubsup', c: [base, sub, sup] };
    if (sub) return { t: 'msub', c: [base, sub] };
    if (sup) return { t: 'msup', c: [base, sup] };
    return base;
  }

  atom() {
    const tok = this.next();
    if (!tok) return null;
    if (tok.k === 'num') return { t: 'mn', v: tok.v };
    if (tok.k === 'char') {
      const v = tok.v;
      if (v === '{') {
        const c = this.list();
        if (this.peek()?.v === '}') this.next();
        return { t: 'mrow', c };
      }
      if (v === '^' || v === '_') return { t: 'mrow', c: [] };  // a script without a base
      if (/\p{L}/u.test(v)) return { t: 'mi', v };
      if (v === '-') return { t: 'mo', v: '−' };
      if (v === '*') return { t: 'mo', v: '∗' };
      if (v === '~') return { t: 'mtext', v: '\u00a0' };
      return { t: 'mo', v };
    }
    const name = tok.v;
    if (GREEK[name]) return { t: 'mi', v: GREEK[name] };
    if (SYMBOLS[name]) return { t: SYMBOLS[name][0], v: SYMBOLS[name][1] };
    if (BIG[name]) return { t: 'mo', v: BIG[name], big: true };
    if (FUNCTIONS.has(name)) return { t: 'mi', v: name };
    if (name in SPACES) return SPACES[name] ? { t: 'mtext', v: SPACES[name] } : null;
    if (ACCENTS[name]) return { t: 'mover', accent: true, c: [this.argument(), { t: 'mo', v: ACCENTS[name] }] };
    switch (name) {
      case 'frac': case 'dfrac': case 'tfrac': case 'cfrac': {
        const num = this.argument();
        return { t: 'mfrac', c: [num, this.argument()] };
      }
      case 'binom': {
        const a = this.argument();
        return { t: 'fence', open: '(', close: ')', c: [{ t: 'mfrac', linethickness: 0, c: [a, this.argument()] }] };
      }
      case 'sqrt': {
        const index = this.optional();
        const base = this.argument();
        return index ? { t: 'mroot', c: [base, index] } : { t: 'msqrt', c: [base] };
      }
      case 'underline': return { t: 'munder', accent: true, c: [this.argument(), { t: 'mo', v: '_' }] };
      case 'overset': {
        const over = this.argument();
        return { t: 'mover', c: [this.argument(), over] };
      }
      case 'underset': {
        const under = this.argument();
        return { t: 'munder', c: [this.argument(), under] };
      }
      case 'text': case 'textrm': case 'mathrm': case 'operatorname': case 'mbox': case 'textit': case 'textbf': {
        const tok2 = this.peek();
        if (tok2?.k === 'char' && tok2.v === '{') {
          // the text up to the matching brace, as written
          this.next();
          let text = '';
          let level = 0;
          while (this.peek()) {
            const t = this.next();
            if (t.k === 'char' && t.v === '{') level++;
            if (t.k === 'char' && t.v === '}' && level-- === 0) break;
            text += t.k === 'cmd' ? (t.v.length === 1 ? t.v : `\\${t.v} `) : t.v;
          }
          // spaces were dropped by the tokenizer: take the text from the source instead
          return name === 'mathrm' || name === 'operatorname' ? { t: 'mi', v: text, normal: true } : { t: 'mtext', v: this.rawText(text) };
        }
        const a = this.argument();
        return { t: 'mtext', v: plainText(a) };
      }
      case 'left': {
        const open = this.delimiter(OPEN);
        const c = this.list(true);
        let close = '';
        if (this.peek()?.k === 'cmd' && this.peek().v === 'right') {
          this.next();
          close = this.delimiter(CLOSE);
        }
        return { t: 'fence', open, close, c };
      }
      case 'begin': {
        const env = this.envName();
        const rows = [[]];
        for (;;) {
          const cell = this.list();
          rows[rows.length - 1].push(cell.length === 1 ? cell[0] : { t: 'mrow', c: cell });
          const tok2 = this.next();
          if (!tok2) break;
          if (tok2.k === 'char' && tok2.v === '&') continue;
          if (tok2.k === 'cmd' && (tok2.v === '\\' || tok2.v === 'cr')) {
            rows.push([]);
            continue;
          }
          if (tok2.k === 'cmd' && tok2.v === 'end') {
            this.envName();
            break;
          }
          if (tok2.k === 'char' && tok2.v === '}') break;
        }
        // a last empty row (a trailing \\)
        if (rows.length > 1 && rows[rows.length - 1].length === 1 && isEmpty(rows[rows.length - 1][0])) rows.pop();
        const table = { t: 'mtable', rows, env: env === 'cases' ? 'cases' : '' };
        const [open, close] = MATRICES[env] || ['', ''];
        return open || close ? { t: 'fence', open, close, c: [table] } : table;
      }
      default:
        // an unknown command is shown as written
        return { t: 'mtext', v: `\\${name}` };
    }
  }

  // the text of \text{...}: the source between the braces, with spaces (set by parseLinear)
  rawText(fallback) {
    return fallback;
  }

  delimiter(table) {
    const tok = this.next();
    if (!tok) return '';
    const key = tok.k === 'cmd' ? `\\${tok.v}` : tok.v;
    if (key in table) return table[key];
    if (tok.k === 'cmd' && SYMBOLS[tok.v]) return SYMBOLS[tok.v][1];
    return tok.k === 'char' ? tok.v : '';
  }

  envName() {
    if (this.peek()?.v !== '{') return '';
    this.next();
    let name = '';
    while (this.peek() && this.peek().v !== '}') name += this.next().v;
    this.next();
    return name.replace(/\*$/, '');
  }
}

function isEmpty(node) {
  return !node || (node.t === 'mrow' && !node.c.length);
}

function plainText(node) {
  if (!node) return '';
  if (node.v !== undefined) return node.v;
  if (node.rows) return node.rows.map((r) => r.map(plainText).join(' ')).join(' ');
  return (node.c || []).map(plainText).join('');
}

// \text{a b}: the tokenizer drops spaces, so the text is cut from the source.
function textSpans(src) {
  const spans = [];
  const re = /\\(?:text|textrm|textit|textbf|mbox)\s*\{/g;
  let m;
  while ((m = re.exec(src))) {
    let level = 0;
    let i = re.lastIndex;
    const start = i;
    for (; i < src.length; i++) {
      if (src[i] === '\\') { i++; continue; }
      if (src[i] === '{') level++;
      else if (src[i] === '}' && level-- === 0) break;
    }
    spans.push(src.slice(start, i).replace(/\\([{}%&#_$\\])/g, '$1'));
    re.lastIndex = i;
  }
  return spans;
}

export function parseLinear(src) {
  const parser = new Parser(src);
  const texts = textSpans(parser.src);
  let n = 0;
  parser.rawText = (fallback) => (n < texts.length ? texts[n++] : fallback);
  let c;
  try {
    c = [];
    while (parser.peek()) {
      c.push(...parser.list());
      // a stray closing brace, & or \\ at the top level
      if (parser.peek()) parser.next();
    }
  } catch {
    c = [{ t: 'mtext', v: parser.src }];
  }
  return { t: 'mrow', c };
}

// ---------------------------------------------------------------------------
// Tree → linear form
// ---------------------------------------------------------------------------

const SYMBOL_NAMES = {};
for (const [k, [, v]] of Object.entries(SYMBOLS)) if (!(v in SYMBOL_NAMES) && /^[A-Za-z]+$/.test(k)) SYMBOL_NAMES[v] = k;
for (const [k, v] of Object.entries(GREEK)) SYMBOL_NAMES[v] = k;
for (const [k, v] of Object.entries(BIG)) SYMBOL_NAMES[v] = k;
Object.assign(SYMBOL_NAMES, { '≤': 'le', '≥': 'ge', '≠': 'ne', '→': 'to', '…': 'ldots', '|': null, '−': null, '{': null, '}': null });
const DELIMS = { '{': '\\{', '}': '\\}', '‖': '\\|', '⟨': '\\langle', '⟩': '\\rangle', '⌊': '\\lfloor', '⌋': '\\rfloor', '⌈': '\\lceil', '⌉': '\\rceil', '': '.' };

// the argument of a command: always in braces
function group(node) {
  return `{${toLinearNode(node).trim()}}`;
}

// a sub- or superscript: a single character or a symbol without braces
function script(node) {
  const s = toLinearNode(node).trim();
  if ((node.t === 'mi' || node.t === 'mn' || node.t === 'mo') && ([...node.v].length === 1 || /^\\[A-Za-z]+$/.test(s))) return s;
  return `{${s}}`;
}

function tokenText(v) {
  return [...v].map((ch) => {
    const name = SYMBOL_NAMES[ch];
    if (name) return `\\${name} `;
    if (ch === '−') return '-';
    if (ch === '∗') return '*';
    if ('{}%&#_$'.includes(ch)) return `\\${ch}`;
    if (ch === '\\') return '\\backslash ';
    return ch;
  }).join('');
}

function toLinearNode(node) {
  if (!node) return '';
  switch (node.t) {
    case 'mi':
      if (FUNCTIONS.has(node.v)) return `\\${node.v} `;
      if ([...node.v].length > 1) return `\\mathrm{${node.v}}`;
      return tokenText(node.v);
    case 'mn': return node.v;
    case 'mo': return tokenText(node.v);
    case 'mtext': {
      if (node.v === '\u2009') return '\\,';
      if (node.v === '\u2003') return '\\quad ';
      if (node.v === '\u2003\u2003') return '\\qquad ';
      if (node.v === '\u205f') return '\\:';
      if (node.v === '\u2004') return '\\;';
      if (node.v === '\u00a0') return '~';
      return `\\text{${node.v.replace(/([{}\\])/g, '\\$1')}}`;
    }
    case 'mrow': return node.c.map(toLinearNode).join('');
    case 'mfrac': return `\\frac${group(node.c[0])}${group(node.c[1])}`;
    case 'msqrt': return `\\sqrt${group(node.c[0])}`;
    case 'mroot': return `\\sqrt[${toLinearNode(node.c[1]).trim()}]${group(node.c[0])}`;
    case 'msub': return `${baseText(node.c[0])}_${script(node.c[1])}`;
    case 'msup': return `${baseText(node.c[0])}^${script(node.c[1])}`;
    case 'msubsup': return `${baseText(node.c[0])}_${script(node.c[1])}^${script(node.c[2])}`;
    case 'munder':
      if (isBigOp(node.c[0])) return `${baseText(node.c[0])}_${script(node.c[1])}`;
      if (node.c[1]?.v === '_' || node.c[1]?.v === '\u0332') return `\\underline${group(node.c[0])}`;
      return `\\underset${group(node.c[1])}${group(node.c[0])}`;
    case 'mover': {
      if (isBigOp(node.c[0])) return `${baseText(node.c[0])}^${script(node.c[1])}`;
      const accent = node.c[1]?.t === 'mo' ? ACCENT_NAMES[node.c[1].v] || ({ '‾': 'overline', '¯': 'overline', '^': 'hat', 'ˆ': 'hat', '~': 'tilde', '˜': 'tilde', '→': 'vec', '˙': 'dot', '¨': 'ddot' })[node.c[1].v] : null;
      if (accent) return `\\${accent}${group(node.c[0])}`;
      return `\\overset${group(node.c[1])}${group(node.c[0])}`;
    }
    case 'munderover': return `${baseText(node.c[0])}_${script(node.c[1])}^${script(node.c[2])}`;
    case 'fence': {
      if (node.c.length === 1 && node.c[0].t === 'mtable') {
        const env = Object.entries(MATRICES).find(([, [o, c]]) => o === node.open && c === node.close)?.[0];
        if (env) return tableText(node.c[0], node.c[0].env === 'cases' || env === 'cases' ? 'cases' : env);
      }
      if (node.c.length === 1 && node.c[0].t === 'mfrac' && node.c[0].linethickness === 0 && node.open === '(' && node.close === ')') {
        return `\\binom${group(node.c[0].c[0])}${group(node.c[0].c[1])}`;
      }
      const open = DELIMS[node.open] ?? node.open;
      const close = DELIMS[node.close] ?? node.close;
      return `\\left${open.startsWith('\\') ? `${open} ` : open}${node.c.map(toLinearNode).join('')}\\right${close.startsWith('\\') ? `${close} ` : close}`;
    }
    case 'mtable': return tableText(node, 'matrix');
    default: return (node.c || []).map(toLinearNode).join('');
  }
}

function baseText(node) {
  const s = toLinearNode(node).trim();
  if (node.t === 'mrow' || node.t === 'mfrac' || /[_^]/.test(s)) return `{${s}}`;
  return s;
}

function tableText(table, env) {
  return `\\begin{${env}} ${table.rows.map((r) => r.map((c) => toLinearNode(c).trim()).join(' & ')).join(' \\\\ ')} \\end{${env}}`;
}

function isBigOp(node) {
  return node?.t === 'mo' && BIG_CHARS.has(node.v);
}

export function toLinear(tree) {
  // the space after a command name is needed only before a letter
  return toLinearNode(tree).replace(/(\\[A-Za-z]+) (?![A-Za-z])/g, '$1').trim();
}

// ---------------------------------------------------------------------------
// Tree ↔ MathML
// ---------------------------------------------------------------------------

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function mathmlNode(node) {
  if (!node) return '<mrow/>';
  switch (node.t) {
    case 'mi': return `<mi${[...node.v].length > 1 || node.normal ? ' mathvariant="normal"' : ''}>${esc(node.v)}</mi>`;
    case 'mn': return `<mn>${esc(node.v)}</mn>`;
    case 'mo': return `<mo${BIG_CHARS.has(node.v) ? ' largeop="true"' : ''}>${esc(node.v)}</mo>`;
    case 'mtext': return `<mtext>${esc(node.v)}</mtext>`;
    case 'fence':
      return `<mrow>${node.open ? `<mo fence="true" stretchy="true">${esc(node.open)}</mo>` : ''}${node.c.map(mathmlNode).join('')}` +
        `${node.close ? `<mo fence="true" stretchy="true">${esc(node.close)}</mo>` : ''}</mrow>`;
    case 'mtable':
      return `<mtable${node.env === 'cases' ? ' columnalign="left"' : ''}>${node.rows.map((r) => `<mtr>${r.map((c) => `<mtd>${mathmlNode(c)}</mtd>`).join('')}</mtr>`).join('')}</mtable>`;
    case 'mfrac': return `<mfrac${node.linethickness === 0 ? ' linethickness="0"' : ''}>${mathmlNode(node.c[0])}${mathmlNode(node.c[1])}</mfrac>`;
    case 'mover': case 'munder':
      return `<${node.t}${node.accent ? (node.t === 'mover' ? ' accent="true"' : ' accentunder="true"') : ''}>${node.c.map(mathmlNode).join('')}</${node.t}>`;
    default: {
      const tag = ['mrow', 'msqrt', 'mroot', 'msub', 'msup', 'msubsup', 'munderover'].includes(node.t) ? node.t : 'mrow';
      return `<${tag}>${(node.c || []).map(mathmlNode).join('')}</${tag}>`;
    }
  }
}

export function toMathml(tree, { display = false, ns = true } = {}) {
  return `<math${ns ? ' xmlns="http://www.w3.org/1998/Math/MathML"' : ''}${display ? ' display="block"' : ''}>${mathmlNode(tree)}</math>`;
}

// A MathML element (from any file) → tree.
export function fromMathml(el, depth = 0) {
  if (!el || depth > MAX_DEPTH) return { t: 'mrow', c: [] };
  const kids = () => [...el.children].filter((c) => c.localName !== 'annotation' && c.localName !== 'annotation-xml').map((c) => fromMathml(c, depth + 1));
  const name = el.localName;
  switch (name) {
    case 'mi': case 'mn': case 'mtext': case 'ms': {
      const v = name === 'mtext' || name === 'ms' ? el.textContent : el.textContent.trim();
      if (name === 'mi' && el.getAttribute('mathvariant') === 'normal' && [...v].length === 1) return { t: 'mi', v, normal: true };
      return { t: name === 'ms' ? 'mtext' : name, v };
    }
    case 'mo': return { t: 'mo', v: el.textContent.trim() };
    case 'mspace': return { t: 'mtext', v: ' ' };
    case 'semantics': return el.firstElementChild ? fromMathml(el.firstElementChild, depth + 1) : { t: 'mrow', c: [] };
    case 'mfenced': {
      const sep = (el.getAttribute('separators') ?? ',').trim();
      const c = [];
      kids().forEach((k, i) => {
        if (i && sep) c.push({ t: 'mo', v: sep[Math.min(i - 1, sep.length - 1)] });
        c.push(k);
      });
      return { t: 'fence', open: el.getAttribute('open') ?? '(', close: el.getAttribute('close') ?? ')', c };
    }
    case 'mtable':
      return { t: 'mtable', rows: [...el.children].filter((r) => /^m(labeled)?tr$/.test(r.localName)).map((r) =>
        [...r.children].filter((d) => d.localName === 'mtd').map((d) => {
          const c = [...d.children].map((x) => fromMathml(x, depth + 2));
          return c.length === 1 ? c[0] : { t: 'mrow', c };
        })) };
    case 'mfrac': {
      const c = kids();
      const lt = el.getAttribute('linethickness');
      return { t: 'mfrac', c: [c[0], c[1]], ...(lt === '0' || lt === '0px' ? { linethickness: 0 } : {}) };
    }
    case 'msqrt': return { t: 'msqrt', c: [rowOf(kids())] };
    case 'mroot': case 'msub': case 'msup': case 'msubsup': case 'munder': case 'mover': case 'munderover': {
      const c = kids();
      const node = { t: name, c };
      if (name === 'mover' && (el.getAttribute('accent') === 'true' || c[1]?.t === 'mo' && ACCENT_NAMES[c[1].v])) node.accent = true;
      if (name === 'munder' && el.getAttribute('accentunder') === 'true') node.accent = true;
      return node;
    }
    case 'math': case 'mrow': case 'mstyle': case 'mpadded': case 'mphantom': case 'merror': case 'menclose': default: {
      const c = kids();
      // (…) with stretchy or fence delimiters
      const first = c[0];
      const last = c[c.length - 1];
      const firstEl = el.firstElementChild;
      const lastEl = el.lastElementChild;
      const isFence = (e) => e?.localName === 'mo' && (e.getAttribute('fence') === 'true' || e.getAttribute('stretchy') === 'true');
      if (c.length >= 2 && first.t === 'mo' && last.t === 'mo' && isFence(firstEl) && isFence(lastEl)) {
        return { t: 'fence', open: first.v, close: last.v, c: c.slice(1, -1) };
      }
      // a brace before a table (cases)
      if (c.length === 2 && first.t === 'mo' && isFence(firstEl) && last.t === 'mtable') return { t: 'fence', open: first.v, close: '', c: [last] };
      if (c.length === 2 && last.t === 'mo' && isFence(lastEl) && first.t === 'mtable') return { t: 'fence', open: '', close: last.v, c: [first] };
      return c.length === 1 && name !== 'math' ? c[0] : { t: 'mrow', c };
    }
  }
}

function rowOf(c) {
  return c.length === 1 ? c[0] : { t: 'mrow', c };
}

// ---------------------------------------------------------------------------
// Tree ↔ OMML (Office Math, DOCX) and RTF math
// ---------------------------------------------------------------------------

function ommlRun(text, style = '') {
  return `<m:r>${style}<m:t xml:space="preserve">${esc(text)}</m:t></m:r>`;
}

const PLAIN = '<m:rPr><m:sty m:val="p"/></m:rPr>';

function ommlList(nodes) {
  let out = '';
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    // a large operator takes the next element as its body
    const op = bigOperator(node);
    if (op) {
      const body = nodes[i + 1] && !bigOperator(nodes[i + 1]) ? nodes[++i] : null;
      out += naryXml(op, body);
    } else {
      out += ommlNode(node);
    }
  }
  return out;
}

function bigOperator(node) {
  if (isBigOp(node)) return { chr: node.v, sub: null, sup: null, under: false };
  if (['msub', 'msup', 'msubsup', 'munder', 'mover', 'munderover'].includes(node?.t) && isBigOp(node.c[0])) {
    const under = node.t.startsWith('mu') || node.t === 'mover';
    const sub = ['msub', 'msubsup', 'munder', 'munderover'].includes(node.t) ? node.c[1] : null;
    const sup = node.t === 'msup' || node.t === 'mover' ? node.c[1] : node.t === 'msubsup' || node.t === 'munderover' ? node.c[2] : null;
    return { chr: node.c[0].v, sub, sup, under: under || node.c[0].v !== '∫' && !'∬∭∮'.includes(node.c[0].v) };
  }
  return null;
}

function naryXml(op, body) {
  const pr = `<m:naryPr><m:chr m:val="${esc(op.chr)}"/><m:limLoc m:val="${op.under ? 'undOvr' : 'subSup'}"/>` +
    `${op.sub ? '' : '<m:subHide m:val="1"/>'}${op.sup ? '' : '<m:supHide m:val="1"/>'}</m:naryPr>`;
  return `<m:nary>${pr}<m:sub>${op.sub ? ommlNode(op.sub) : ''}</m:sub><m:sup>${op.sup ? ommlNode(op.sup) : ''}</m:sup><m:e>${body ? ommlNode(body) : ''}</m:e></m:nary>`;
}

function ommlNode(node) {
  if (!node) return '';
  const e = (n) => `<m:e>${ommlNode(n)}</m:e>`;
  switch (node.t) {
    case 'mi': return ommlRun(node.v, [...node.v].length > 1 || node.normal ? PLAIN : '');
    case 'mn': case 'mo': return ommlRun(node.v, PLAIN);
    case 'mtext': return ommlRun(node.v, '<m:rPr><m:nor/></m:rPr>');
    case 'mrow': return ommlList(node.c);
    case 'mfrac':
      return `<m:f>${node.linethickness === 0 ? '<m:fPr><m:type m:val="noBar"/></m:fPr>' : ''}<m:num>${ommlNode(node.c[0])}</m:num><m:den>${ommlNode(node.c[1])}</m:den></m:f>`;
    case 'msqrt': return `<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/>${e(node.c[0])}</m:rad>`;
    case 'mroot': return `<m:rad><m:deg>${ommlNode(node.c[1])}</m:deg>${e(node.c[0])}</m:rad>`;
    case 'msub': case 'msup': case 'msubsup': case 'munder': case 'mover': case 'munderover': {
      const op = bigOperator(node);
      if (op) return naryXml(op, null);
      if (node.t === 'msub') return `<m:sSub>${e(node.c[0])}<m:sub>${ommlNode(node.c[1])}</m:sub></m:sSub>`;
      if (node.t === 'msup') return `<m:sSup>${e(node.c[0])}<m:sup>${ommlNode(node.c[1])}</m:sup></m:sSup>`;
      if (node.t === 'msubsup') return `<m:sSubSup>${e(node.c[0])}<m:sub>${ommlNode(node.c[1])}</m:sub><m:sup>${ommlNode(node.c[2])}</m:sup></m:sSubSup>`;
      if (node.t === 'mover' && node.accent && node.c[1]?.t === 'mo') {
        if (node.c[1].v === '‾' || node.c[1].v === '¯') return `<m:bar><m:barPr><m:pos m:val="top"/></m:barPr>${e(node.c[0])}</m:bar>`;
        return `<m:acc><m:accPr><m:chr m:val="${esc(node.c[1].v)}"/></m:accPr>${e(node.c[0])}</m:acc>`;
      }
      if (node.t === 'munder' && node.accent) return `<m:bar><m:barPr><m:pos m:val="bot"/></m:barPr>${e(node.c[0])}</m:bar>`;
      if (node.t === 'munder') return `<m:limLow>${e(node.c[0])}<m:lim>${ommlNode(node.c[1])}</m:lim></m:limLow>`;
      if (node.t === 'mover') return `<m:limUpp>${e(node.c[0])}<m:lim>${ommlNode(node.c[1])}</m:lim></m:limUpp>`;
      return `<m:limUpp><m:e><m:limLow>${e(node.c[0])}<m:lim>${ommlNode(node.c[1])}</m:lim></m:limLow></m:e><m:lim>${ommlNode(node.c[2])}</m:lim></m:limUpp>`;
    }
    case 'fence': {
      if (node.c.length === 1 && node.c[0].t === 'mtable' && node.c[0].env === 'cases') {
        return `<m:d><m:dPr><m:begChr m:val="${esc(node.open)}"/><m:endChr m:val="${esc(node.close)}"/></m:dPr><m:e><m:eqArr>` +
          `${node.c[0].rows.map((r) => `<m:e>${r.map(ommlNode).join(ommlRun('&', PLAIN))}</m:e>`).join('')}</m:eqArr></m:e></m:d>`;
      }
      return `<m:d><m:dPr><m:begChr m:val="${esc(node.open)}"/><m:endChr m:val="${esc(node.close)}"/></m:dPr><m:e>${ommlList(node.c)}</m:e></m:d>`;
    }
    case 'mtable':
      return `<m:m>${node.rows.map((r) => `<m:mr>${r.map((c) => `<m:e>${ommlNode(c)}</m:e>`).join('')}</m:mr>`).join('')}</m:m>`;
    default: return ommlList(node.c || []);
  }
}

export function toOmml(tree, { display = false } = {}) {
  const math = `<m:oMath>${ommlNode(tree)}</m:oMath>`;
  return display ? `<m:oMathPara>${math}</m:oMathPara>` : math;
}

// An OMML element (m:oMath, m:oMathPara or any part) → tree. Elements are matched by local name.
export function fromOmml(el, depth = 0) {
  if (!el || depth > MAX_DEPTH) return { t: 'mrow', c: [] };
  const kid = (name) => [...el.children].find((c) => c.localName === name);
  const val = (pr, name, fallback) => {
    const p = pr && [...pr.children].find((c) => c.localName === name);
    if (!p) return fallback;
    const v = p.getAttributeNS('*', 'val') ?? p.getAttribute('m:val') ?? p.getAttribute('val');
    return v === null || v === undefined ? (fallback === undefined ? '' : 'on') : v;
  };
  const on = (pr, name) => ['1', 'on', 'true'].includes(val(pr, name, '0'));
  const part = (name) => {
    const k = kid(name);
    return k ? rowOf(childrenTree(k, depth)) : { t: 'mrow', c: [] };
  };
  switch (el.localName) {
    case 'r': {
      const rPr = kid('rPr');
      const text = [...el.children].filter((c) => c.localName === 't').map((t) => t.textContent).join('');
      if (rPr && [...rPr.children].some((c) => c.localName === 'nor')) return { t: 'mtext', v: text };
      const plain = val(rPr, 'sty', 'i') === 'p';
      return rowOf(textTokens(text, plain));
    }
    case 'f': {
      const node = { t: 'mfrac', c: [part('num'), part('den')] };
      if (val(kid('fPr'), 'type', 'bar') === 'noBar') node.linethickness = 0;
      return node;
    }
    case 'rad': {
      const deg = kid('deg');
      if (on(kid('radPr'), 'degHide') || !deg || !deg.textContent.trim()) return { t: 'msqrt', c: [part('e')] };
      return { t: 'mroot', c: [part('e'), part('deg')] };
    }
    case 'sSub': return { t: 'msub', c: [part('e'), part('sub')] };
    case 'sSup': return { t: 'msup', c: [part('e'), part('sup')] };
    case 'sSubSup': return { t: 'msubsup', c: [part('e'), part('sub'), part('sup')] };
    case 'sPre': return { t: 'mrow', c: [{ t: 'msubsup', c: [{ t: 'mrow', c: [] }, part('sub'), part('sup')] }, part('e')] };
    case 'nary': {
      const pr = kid('naryPr');
      const chr = val(pr, 'chr', '∫') || '∫';
      const op = { t: 'mo', v: chr };
      const sub = on(pr, 'subHide') ? null : part('sub');
      const sup = on(pr, 'supHide') ? null : part('sup');
      const under = val(pr, 'limLoc', chr === '∫' || '∬∭∮'.includes(chr) ? 'subSup' : 'undOvr') === 'undOvr';
      let head = op;
      if (sub && !isEmpty(sub) && sup && !isEmpty(sup)) head = { t: under ? 'munderover' : 'msubsup', c: [op, sub, sup] };
      else if (sub && !isEmpty(sub)) head = { t: under ? 'munder' : 'msub', c: [op, sub] };
      else if (sup && !isEmpty(sup)) head = { t: under ? 'mover' : 'msup', c: [op, sup] };
      const body = part('e');
      return { t: 'mrow', c: [head, ...(isEmpty(body) ? [] : [body])] };
    }
    case 'd': {
      const pr = kid('dPr');
      const open = val(pr, 'begChr', '(');
      const close = val(pr, 'endChr', ')');
      const sep = val(pr, 'sepChr', '|');
      const c = [];
      [...el.children].filter((k) => k.localName === 'e').forEach((k, i) => {
        if (i) c.push({ t: 'mo', v: sep });
        c.push(...childrenTree(k, depth));
      });
      return { t: 'fence', open, close, c };
    }
    case 'acc': {
      const chr = val(kid('accPr'), 'chr', '\u0302') || '\u0302';
      return { t: 'mover', accent: true, c: [part('e'), { t: 'mo', v: chr }] };
    }
    case 'bar':
      return val(kid('barPr'), 'pos', 'bot') === 'top'
        ? { t: 'mover', accent: true, c: [part('e'), { t: 'mo', v: '‾' }] }
        : { t: 'munder', accent: true, c: [part('e'), { t: 'mo', v: '_' }] };
    case 'limLow': return { t: 'munder', c: [part('e'), part('lim')] };
    case 'limUpp': return { t: 'mover', c: [part('e'), part('lim')] };
    case 'groupChr': {
      const pr = kid('groupChrPr');
      const chr = val(pr, 'chr', '\u23df');
      return val(pr, 'pos', 'bot') === 'top' ? { t: 'mover', c: [part('e'), { t: 'mo', v: chr }] } : { t: 'munder', c: [part('e'), { t: 'mo', v: chr }] };
    }
    case 'func': return { t: 'mrow', c: [part('fName'), part('e')] };
    case 'm':
      return { t: 'mtable', rows: [...el.children].filter((r) => r.localName === 'mr').map((r) =>
        [...r.children].filter((e) => e.localName === 'e').map((e) => rowOf(childrenTree(e, depth + 1)))) };
    case 'eqArr':
      // the cells of a row are separated by & (alignment points)
      return { t: 'mtable', env: 'cases', rows: [...el.children].filter((e) => e.localName === 'e').map((e) => {
        const cells = [[]];
        for (const n of childrenTree(e, depth + 1)) {
          if (n.t === 'mo' && n.v === '&') cells.push([]);
          else cells[cells.length - 1].push(n);
        }
        return cells.map(rowOf);
      }) };
    case 'oMathPara': case 'oMath': case 'e': case 'box': case 'borderBox': case 'phant': case 'num': case 'den':
    case 'sub': case 'sup': case 'deg': case 'lim': case 'fName':
      return rowOf(childrenTree(el, depth));
    default:
      return { t: 'mrow', c: [] };
  }
}

function childrenTree(el, depth) {
  const out = [];
  for (const c of el.children) {
    if (/Pr$/.test(c.localName)) continue;  // properties (rPr, ctrlPr, naryPr, ...)
    if (c.localName === 'oMath' && el.localName === 'oMathPara' && out.length) out.push({ t: 'mtext', v: ' ' });
    const node = fromOmml(c, depth + 1);
    if (node.t === 'mrow' && !node.c.length) continue;
    if (node.t === 'mrow' && c.localName !== 'nary') out.push(...node.c);
    else out.push(node);
  }
  return out;
}

// The text of a run: numbers, letters (one identifier each, or a function name) and operators.
function textTokens(text, plain) {
  const out = [];
  const re = /(\d+(?:[.,]\d+)?)|(\p{L}+)|(\s+)|(.)/gsu;
  let m;
  while ((m = re.exec(text))) {
    if (m[1]) out.push({ t: 'mn', v: m[1] });
    else if (m[2]) {
      if (FUNCTIONS.has(m[2]) || (plain && m[2].length > 1)) out.push({ t: 'mi', v: m[2] });
      else for (const ch of m[2]) out.push(plain ? { t: 'mi', v: ch, normal: true } : { t: 'mi', v: ch });
    } else if (m[3]) {
      // spaces between tokens are not part of the formula
    } else {
      const ch = m[4];
      out.push({ t: 'mo', v: ch === '-' ? '−' : ch });
    }
  }
  return out;
}

// OMML → RTF math (\mmath): each element m:x is a group \mx, a property with a value is {\mx value},
// the text of a run is written in its group.
export function ommlToRtf(omml, escape) {
  const doc = new DOMParser().parseFromString(`<r xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">${omml}</r>`, 'application/xml');
  const walk = (el) => {
    const name = el.localName;
    if (name === 't') return escape(el.textContent);
    const v = el.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/math', 'val');
    if (v !== null && v !== '') return `{\\m${name} ${escape(v)}}`;
    if (name === 'nor') return '{\\mnor 1}';
    return `{\\m${name} ${[...el.children].map(walk).join('')}}`;
  };
  return [...doc.documentElement.children].map((c) => (c.localName === 'oMathPara' || c.localName === 'oMath'
    ? `{\\mmath ${c.localName === 'oMath' ? `{\\*\\moMath ${[...c.children].map(walk).join('')}}` : `{\\*\\moMathPara ${[...c.children].map((o) => `{\\*\\moMath ${[...o.children].map(walk).join('')}}`).join('')}}`}}`
    : walk(c))).join('');
}

// The tree that the RTF reader builds from \mmath ({name, text, children}) → OMML DOM → tree.
const OMML_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const VALUE_PROPERTIES = new Set(['chr', 'begChr', 'endChr', 'sepChr', 'limLoc', 'subHide', 'supHide', 'degHide', 'type', 'pos',
  'sty', 'scr', 'grow', 'shp', 'vertJc', 'jc', 'opEmu', 'noBreak', 'diff', 'lit', 'nor', 'brk', 'aln', 'show', 'transp', 'zeroAsc',
  'zeroDesc', 'zeroWid', 'strikeH', 'strikeV', 'strikeBLTR', 'strikeTLBR', 'hideTop', 'hideBot', 'hideLeft', 'hideRight', 'baseJc',
  'maxDist', 'objDist', 'rSp', 'rSpRule', 'cGp', 'cGpRule', 'cSp', 'mcJc', 'plcHide', 'count', 'argSz', 'alnScr']);

export function rtfMathToTree(root) {
  const doc = document.implementation.createDocument(OMML_NS, 'm:root', null);
  const build = (node, parent, depth) => {
    if (depth > MAX_DEPTH) return;
    const name = node.name;
    if (!/^[A-Za-z]+$/.test(name)) return;
    const el = doc.createElementNS(OMML_NS, `m:${name}`);
    if (VALUE_PROPERTIES.has(name) && !node.children.length) {
      el.setAttributeNS(OMML_NS, 'm:val', node.text.trim() || 'on');
    } else if (name === 'r') {
      const t = doc.createElementNS(OMML_NS, 'm:t');
      t.textContent = node.text;
      for (const c of node.children) build(c, el, depth + 1);
      el.append(t);
    } else {
      for (const c of node.children) build(c, el, depth + 1);
    }
    parent.append(el);
  };
  for (const c of root.children) build(c, doc.documentElement, 0);
  const math = [...doc.documentElement.getElementsByTagNameNS(OMML_NS, 'oMathPara')][0] ||
    [...doc.documentElement.getElementsByTagNameNS(OMML_NS, 'oMath')][0] || doc.documentElement;
  const tree = math.localName === 'root' ? rowOf(childrenTree(math, 0)) : fromOmml(math);
  return { tree, display: math.localName === 'oMathPara' };
}

// ---------------------------------------------------------------------------
// The element in the document
// ---------------------------------------------------------------------------

export function isMath(node) {
  return node?.nodeType === 1 && node.nodeName === 'SPAN' && node.classList.contains('ws-math');
}

export function mathOf(node) {
  const el = node?.nodeType === 1 ? node : node?.parentElement;
  return el?.closest?.('span.ws-math') || null;
}

// The source of a formula: a cleaned linear form.
export function cleanSource(src) {
  return String(src || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, MAX_LENGTH).trim();
}

// Fills a formula element from its source (data-math): the MathML is made here, never copied.
export function renderMath(span) {
  const src = cleanSource(span.dataset.math);
  span.dataset.math = src;
  span.setAttribute('contenteditable', 'false');
  const display = span.dataset.display === 'block';
  const holder = document.createElement('div');
  holder.innerHTML = toMathml(parseLinear(src), { display, ns: false });
  span.replaceChildren(...holder.childNodes);
  return span;
}

export function createMath(src, display = false) {
  const span = document.createElement('span');
  span.className = 'ws-math';
  span.dataset.math = cleanSource(src);
  if (display) span.dataset.display = 'block';
  return renderMath(span);
}

// A formula element from a tree (read from a file).
export function mathFromTree(tree, display = false) {
  return createMath(toLinear(tree), display);
}

export function treeOf(span) {
  return parseLinear(span.dataset.math || '');
}
