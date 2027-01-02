// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// The dialogs of Words. Each function shows a dialog and resolves with the result
// (or null when the dialog was cancelled).

import { dialog, el, okCancel } from './ui.js';
import { LANGUAGES, t } from './i18n.js';
import { PAPER_SIZES } from './pages.js';
import { colorButton } from './colors.js';
import { createMath } from './math.js';
import { isBuiltIn, styleDeclarations } from './styles.js';
import { cssToFeatures, dialogValues, featuresFromDialog, featuresToCss } from './typography.js';

function field(label, input) {
  return el('label', { class: 'field' }, el('span', null, label), input);
}

function numberInput(value, min, max, step = 1) {
  return el('input', { type: 'number', value: String(value), min, max, step });
}

function select(options, value) {
  const s = el('select', null, options.map(([v, label]) => el('option', { value: v }, label)));
  s.value = value;
  return s;
}

function checkbox(label, checked) {
  const input = el('input', { type: 'checkbox' });
  input.checked = !!checked;
  return { input, node: el('label', { class: 'check' }, input, el('span', null, label)) };
}

function readNumber(input, min, max, fallback) {
  if (String(input.value).trim() === '') return fallback;
  const n = Number(input.value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

// ---------------------------------------------------------------------------

export async function pageSetupDialog(page) {
  const size = select([...Object.keys(PAPER_SIZES).map((k) => [k, k === 'Letter' ? t('US Letter') : k === 'Legal' ? 'US Legal' : `DIN ${k}`]),
    ['Custom', t('Custom')]], page.size);
  const width = numberInput(page.width, 20, 2000, 0.1);
  const height = numberInput(page.height, 20, 2000, 0.1);
  const orientation = select([['portrait', t('Portrait')], ['landscape', t('Landscape')]], page.orientation);
  const m = page.margins;
  const top = numberInput(m.top, 0, 200, 0.5);
  const bottom = numberInput(m.bottom, 0, 200, 0.5);
  const left = numberInput(m.left, 0, 200, 0.5);
  const right = numberInput(m.right, 0, 200, 0.5);
  const gutter = numberInput(page.gutter || 0, 0, 100, 0.5);
  const gutterPos = select([['left', t('Left')], ['top', t('Top')]], page.gutterPos === 'top' ? 'top' : 'left');
  const syncCustom = () => {
    const custom = size.value === 'Custom';
    width.disabled = !custom;
    height.disabled = !custom;
    if (!custom) {
      [width.value, height.value] = PAPER_SIZES[size.value].map(String);
    }
  };
  size.addEventListener('change', syncCustom);
  syncCustom();
  const content = el('div', { class: 'form-grid' },
    el('div', { class: 'form-section' }, t('Paper')),
    field(t('Paper size:'), size), field(t('Width:') + ' (mm)', width), field(t('Height:') + ' (mm)', height),
    field(t('Orientation:'), orientation),
    el('div', { class: 'form-section' }, t('Margins') + ' (mm)'),
    field(t('Top:'), top), field(t('Bottom:'), bottom), field(t('Left:'), left), field(t('Right:'), right),
    field(t('Gutter:'), gutter), field(t('Gutter position:'), gutterPos));
  if (!await dialog(t('Page setup'), content, okCancel())) return null;
  return {
    size: size.value,
    width: readNumber(width, 20, 2000, page.width),
    height: readNumber(height, 20, 2000, page.height),
    orientation: orientation.value,
    margins: {
      top: readNumber(top, 0, 200, m.top), bottom: readNumber(bottom, 0, 200, m.bottom),
      left: readNumber(left, 0, 200, m.left), right: readNumber(right, 0, 200, m.right),
    },
    gutter: readNumber(gutter, 0, 100, 0),
    gutterPos: gutterPos.value,
  };
}

// A grid to pick the size of a new table, plus number fields for larger tables.
export async function insertTableDialog() {
  const rows = numberInput(3, 1, 400);
  const columns = numberInput(3, 1, 50);
  const grid = el('div', { class: 'table-picker' });
  const cells = [];
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 10; c++) {
      const cell = el('div', { class: 'tp-cell' });
      cell.dataset.r = r;
      cell.dataset.c = c;
      cells.push(cell);
      grid.append(cell);
    }
  }
  const mark = (R, C) => {
    for (const cell of cells) cell.classList.toggle('on', Number(cell.dataset.r) < R && Number(cell.dataset.c) < C);
  };
  mark(3, 3);
  let chosen = null;
  grid.addEventListener('mouseover', (e) => {
    const cell = e.target.closest('.tp-cell');
    if (!cell) return;
    mark(Number(cell.dataset.r) + 1, Number(cell.dataset.c) + 1);
    rows.value = String(Number(cell.dataset.r) + 1);
    columns.value = String(Number(cell.dataset.c) + 1);
  });
  const content = el('div', null, grid,
    el('div', { class: 'form-grid' }, field(t('Rows:'), rows), field(t('Columns:'), columns)));
  const result = await dialog(t('Insert table...').replace(/\.\.\.$/, ''), content, okCancel(), {
    onOpen: (close) => grid.addEventListener('click', (e) => {
      const cell = e.target.closest('.tp-cell');
      if (!cell) return;
      chosen = { rows: Number(cell.dataset.r) + 1, columns: Number(cell.dataset.c) + 1 };
      close(true);
    }),
  });
  if (!result) return null;
  return chosen || { rows: readNumber(rows, 1, 400, 3), columns: readNumber(columns, 1, 50, 3) };
}

// Creating or changing a style (as Word's "Modify Style"): properties, font, paragraph, border.
export async function styleDialog(style, styles, isNew, fonts) {
  const builtIn = !isNew && isBuiltIn(style.id);
  const name = el('input', { type: 'text', value: styleLabel(style) });
  name.disabled = builtIn;
  const type = select([['paragraph', t('Paragraph')], ['character', t('Character')]], style.type || 'paragraph');
  type.disabled = !isNew;
  const next = select(styles.paragraphStyles().map((s) => [s.id, styleLabel(s)]), style.next || 'normal');
  const quick = checkbox(t('Add to the Styles gallery'), style.quick);
  // font
  const family = fontSelect(fonts, style.family, t('Default font of the document'));
  const size = numberInput(style.size || '', 0, 400, 0.5);
  const bold = checkbox(t('Bold'), style.bold);
  const italic = checkbox(t('Italic'), style.italic);
  const underline = checkbox(t('Underline'), style.underline);
  const smallCaps = checkbox(t('Small capitals'), style.smallCaps);
  const allCaps = checkbox(t('All capitals'), style.allCaps);
  const color = colorButton(style.color, { onChange: () => update() });
  const spacing = numberInput(style.spacing, -50, 200, 0.05);
  const position = select([['', t('Normal')], ['super', t('Superscript')], ['sub', t('Subscript')]], style.vertAlign || '');
  // paragraph
  const align = select([['left', t('Left')], ['center', t('Centered')], ['right', t('Right')], ['justify', t('Justified')]], style.align);
  const before = numberInput(style.before, 0, 500, 1);
  const after = numberInput(style.after, 0, 500, 1);
  const lineHeight = select([['100', '1,0'], ['115', '1,15'], ['150', '1,5'], ['200', '2,0'], ['250', '2,5'], ['300', '3,0']],
    String(style.lineHeight));
  const indent = numberInput(style.indent, 0, 500, 1);
  const right = numberInput(style.right, 0, 500, 1);
  const firstLine = numberInput(style.firstLine, -500, 500, 1);
  const contextual = checkbox(t("Don't add space between paragraphs of the same style"), style.contextual);
  const level = select([['0', t('Body text')], ...[1, 2, 3, 4, 5, 6].map((n) => [String(n), t('Level %1', n)])], String(style.headingLevel));
  level.disabled = !isNew;
  const border = select([['', t('None')], ['bottom', t('Bottom border')], ['top-bottom', t('Top and bottom border')], ['box', t('Box')]], style.border || '');
  const borderColor = colorButton(style.borderColor, { onChange: () => update() });
  const shading = colorButton(style.shading, { empty: 'none', onChange: () => update() });
  const preview = el('div', { class: 'style-preview' }, el('p', null, t('Previous paragraph')),
    el('p', { class: 'style-preview-own' }, t('Sample text of the style. Sample text of the style. Sample text of the style.')),
    el('p', null, t('Following paragraph')));

  const result = () => ({
    ...style,
    name: builtIn ? style.name : (name.value.trim() || style.id).slice(0, 64),
    type: type.value, quick: quick.input.checked,
    family: family.value,
    size: type.value === 'character' ? readNumber(size, 0, 400, 0) : readNumber(size, 1, 400, style.size || 11),
    bold: bold.input.checked, italic: italic.input.checked, underline: underline.input.checked,
    smallCaps: smallCaps.input.checked, allCaps: allCaps.input.checked, color: color.value,
    spacing: readNumber(spacing, -50, 200, 0), vertAlign: type.value === 'character' ? position.value : '',
    align: align.value,
    before: readNumber(before, 0, 500, 0), after: readNumber(after, 0, 500, 0),
    lineHeight: Number(lineHeight.value), indent: readNumber(indent, 0, 500, 0), right: readNumber(right, 0, 500, 0),
    firstLine: readNumber(firstLine, -500, 500, 0), contextual: contextual.input.checked,
    headingLevel: type.value === 'character' ? 0 : Number(level.value), next: next.value,
    border: border.value, borderColor: border.value ? borderColor.value : '', shading: shading.value,
  });
  const paragraphOnly = [];
  const characterOnly = [];
  const section = (title, ...children) => el('div', { class: 'style-section' }, el('div', { class: 'form-section' }, title), ...children);
  const paragraphSection = section(t('Paragraph'),
    el('div', { class: 'form-grid' },
      field(t('Alignment:'), align), field(t('Line spacing:'), lineHeight),
      field(t('Space before:') + ' (pt)', before), field(t('Space after:') + ' (pt)', after),
      field(t('Left indent:') + ' (pt)', indent), field(t('Right indent:') + ' (pt)', right),
      field(t('First line:') + ' (pt)', firstLine), field(t('Outline level:'), level)),
    contextual.node);
  const borderSection = section(t('Borders and shading'),
    el('div', { class: 'form-grid' }, field(t('Border:'), border), field(t('Border color:'), borderColor.node), field(t('Shading:'), shading.node)));
  paragraphOnly.push(paragraphSection, borderSection, field(t('Style for the following paragraph:'), next));
  const positionField = field(t('Position:'), position);
  characterOnly.push(positionField);
  const content = el('div', { class: 'style-dialog' },
    section(t('Properties'), el('div', { class: 'form-grid' },
      field(t('Name:'), name), field(t('Style type:'), type), paragraphOnly[2], quick.node)),
    section(t('Font'), el('div', { class: 'form-grid' },
      field(t('Font:'), family), field(t('Size:') + ' (pt)', size),
      el('div', { class: 'form-row' }, bold.node, italic.node, underline.node),
      el('div', { class: 'form-row' }, smallCaps.node, allCaps.node),
      field(t('Font color:'), color.node), field(t('Character spacing:') + ' (pt)', spacing), positionField)),
    paragraphSection, borderSection,
    el('div', { class: 'form-section' }, t('Preview')), preview);
  function update() {
    const r = result();
    const character = r.type === 'character';
    for (const node of paragraphOnly) node.hidden = character;
    for (const node of characterOnly) node.hidden = !character;
    const own = preview.querySelector('.style-preview-own');
    own.setAttribute('style', styleDeclarations({ ...r, size: Math.min(r.size || 11, 28) }));
    if (character) own.style.margin = '6px 0';
  }
  content.addEventListener('input', update);
  content.addEventListener('change', update);
  update();
  if (!await dialog(isNew ? t('Create New Style from Formatting') : t('Modify Style'), content, okCancel(), { wide: true })) return null;
  return result();
}

// The names of the built-in styles as Word shows them.
const STYLE_NAMES = () => ({
  normal: t('Normal'), noSpacing: t('No Spacing'), title: t('Title'), subtitle: t('Subtitle'), subtleEmphasis: t('Subtle Emphasis'),
  emphasis: t('Emphasis'), intenseEmphasis: t('Intense Emphasis'), strong: t('Strong'), quote: t('Quote'), intenseQuote: t('Intense Quote'),
  subtleReference: t('Subtle Reference'), intenseReference: t('Intense Reference'), bookTitle: t('Book Title'),
  listParagraph: t('List Paragraph'), caption: t('Caption'), footnoteText: t('Footnote Text'), endnoteText: t('Endnote Text'),
  header: t('Header'), footer: t('Footer'), footnoteReference: t('Footnote Reference'), endnoteReference: t('Endnote Reference'),
  hyperlink: t('Hyperlink'),
});

export function styleLabel(style) {
  const m = /^heading([1-6])$/.exec(style.id);
  if (m) return t('Heading %1', m[1]);
  if (isBuiltIn(style.id)) return STYLE_NAMES()[style.id] || style.id;
  return style.name || style.id;
}

export function fontSelect(fonts, value, defaultLabel) {
  const options = defaultLabel ? [['', defaultLabel]] : [];
  const list = [...new Set([...(value ? [value] : []), ...fonts])].sort((a, b) => a.localeCompare(b));
  const s = select([...options, ...list.map((f) => [f, f])], value || '');
  return s;
}

// The font dialog (Ctrl+D): font, size, style, colour, effects and spacing of the selected text.
export async function fontDialog(current, fonts) {
  const family = fontSelect(fonts, current.family, null);
  const size = numberInput(current.size || 11, 1, 1638, 0.5);
  const bold = checkbox(t('Bold'), current.bold);
  const italic = checkbox(t('Italic'), current.italic);
  const underlineStyle = select([['none', t('None')], ['solid', t('Single')], ['double', 'Double'], ['dotted', t('Dotted')],
    ['dashed', t('Dashed')], ['wavy', t('Wave')]], current.underline || 'none');
  const underlineColor = colorButton(current.underlineColor === current.color ? '' : current.underlineColor, { onChange: () => update() });
  const color = colorButton(current.color, { onChange: () => update() });
  const strike = checkbox(t('Strikethrough'), current.strike);
  const overline = checkbox(t('Overline'), current.overline);
  const caps = select([['none', t('As typed')], ['small-caps', t('Small capitals')], ['uppercase', t('All capitals')],
    ['lowercase', t('All lowercase')], ['capitalize', t('Capitalize each word')]], current.caps || 'none');
  const position = select([['baseline', t('Normal')], ['super', t('Superscript')], ['sub', t('Subscript')],
    ['raised', t('Raised')], ['lowered', t('Lowered')]], current.position || 'baseline');
  const positionBy = numberInput(current.positionBy ?? 3, 0.5, 200, 0.5);
  // effects (formatting.js)
  const fx = new Set(current.fx || []);
  const outline = checkbox(t('Outline'), fx.has('outline'));
  const shadow = checkbox(t('Shadow'), fx.has('shadow'));
  const relief = select([['none', t('None')], ['emboss', t('Embossed')], ['engrave', t('Engraved')]],
    fx.has('emboss') ? 'emboss' : fx.has('engrave') ? 'engrave' : 'none');
  const hidden = checkbox(t('Hidden'), fx.has('hidden'));
  const charBorder = checkbox(t('Character border'), fx.has('border'));
  const emphasis = select([['none', t('None')], ['dot', t('Dot')], ['circle', t('Circle')], ['disc', t('Disc')], ['accent', t('Accent')]],
    ['dot', 'circle', 'disc', 'accent'].find((e) => fx.has(`emph-${e}`)) || 'none');
  const effects = () => [
    outline.input.checked && 'outline', relief.value !== 'none' ? relief.value : shadow.input.checked && 'shadow',
    hidden.input.checked && 'hidden', charBorder.input.checked && 'border', emphasis.value !== 'none' && `emph-${emphasis.value}`,
  ].filter(Boolean);
  const spacing = numberInput(current.spacing ?? 0, -50, 200, 1);
  const scale = numberInput(current.scale ?? 100, 25, 400, 1);
  const kerning = checkbox(t('Kerning'), current.kerning !== false);
  // OpenType features
  const ot = dialogValues(cssToFeatures(current.features));
  const ligatures = select([['default', t('As the font sets them')], ['none', t('None')], ['standard', t('Standard')],
    ['contextual', t('Standard and contextual')], ['all', t('All')]], ot.ligatures);
  const numForm = select([['default', t('Default')], ['lining', t('Lining')], ['oldstyle', t('Old-style')]], ot.numForm);
  const numSpacing = select([['default', t('Default')], ['proportional', t('Proportional')], ['tabular', t('Tabular')]], ot.numSpacing);
  const styleSet = select([['0', t('Default')], ...Array.from({ length: 20 }, (_, i) => [String(i + 1), String(i + 1)])], String(ot.set));
  const calt = checkbox(t('Contextual alternates'), ot.calt);
  const frac = checkbox(t('Fractions'), ot.frac);
  const ordn = checkbox(t('Ordinals'), ot.ordn);
  const zero = checkbox(t('Slashed zero'), ot.zero);
  const swsh = checkbox(t('Swashes'), ot.swsh);
  const caseForms = checkbox(t('Case-sensitive forms'), ot.case);
  const features = () => featuresToCss(featuresFromDialog({
    ligatures: ligatures.value, numForm: numForm.value, numSpacing: numSpacing.value, set: Number(styleSet.value),
    calt: calt.input.checked, frac: frac.input.checked, ordn: ordn.input.checked, zero: zero.input.checked,
    swsh: swsh.input.checked, case: caseForms.input.checked,
  }));
  const preview = el('div', { class: 'font-preview ws-doc' }, 'AaBbYyZz 0123 1/2 fi ffl 1st – Words');
  const update = () => {
    const s = preview.style;
    s.fontFamily = family.value ? `"${family.value}"` : '';
    s.fontSize = `${Math.min(48, Number(size.value) || 11)}pt`;
    s.fontWeight = bold.input.checked ? 'bold' : 'normal';
    s.fontStyle = italic.input.checked ? 'italic' : 'normal';
    const lines = [];
    if (underlineStyle.value !== 'none') lines.push('underline');
    if (strike.input.checked) lines.push('line-through');
    if (overline.input.checked) lines.push('overline');
    s.textDecorationLine = lines.join(' ') || 'none';
    s.textDecorationStyle = underlineStyle.value === 'none' ? '' : underlineStyle.value;
    s.textDecorationColor = underlineColor.value || 'currentcolor';
    s.color = color.value || '';
    s.fontVariant = caps.value === 'small-caps' ? 'small-caps' : 'normal';
    s.textTransform = ['uppercase', 'lowercase', 'capitalize'].includes(caps.value) ? caps.value : 'none';
    s.letterSpacing = `${(Number(spacing.value) || 0) / 100}em`;
    s.fontStretch = `${Number(scale.value) || 100}%`;
    s.fontKerning = kerning.input.checked ? 'auto' : 'none';
    s.fontFeatureSettings = features() || 'normal';
    preview.setAttribute('data-fx', effects().filter((e) => e !== 'hidden').join(' '));
    shadow.input.disabled = relief.value !== 'none';
    positionBy.disabled = position.value !== 'raised' && position.value !== 'lowered';
  };
  const content = el('div', null,
    el('div', { class: 'form-grid' },
      field(t('Font:'), family), field(t('Size:') + ' (pt)', size),
      el('div', { class: 'form-row' }, bold.node, italic.node),
      field(t('Font color:'), color.node),
      field(t('Underline:'), underlineStyle), field(t('Underline color:'), underlineColor.node),
      el('div', { class: 'form-row' }, strike.node, overline.node, kerning.node),
      field(t('Capitalization:'), caps), field(t('Position:'), position),
      field(t('By:') + ' (pt)', positionBy), field(t('Spacing:') + ' (%)', spacing), field(t('Scale:') + ' (%)', scale)),
    el('div', { class: 'form-section' }, t('Effects')),
    el('div', { class: 'form-grid' },
      el('div', { class: 'form-row' }, outline.node, shadow.node, hidden.node, charBorder.node),
      field(t('Relief:'), relief), field(t('Emphasis mark:'), emphasis)),
    el('div', { class: 'form-section' }, 'OpenType'),
    el('div', { class: 'form-grid' },
      field(t('Ligatures:'), ligatures), field(t('Stylistic set:'), styleSet),
      field(t('Number forms:'), numForm), field(t('Number spacing:'), numSpacing),
      el('div', { class: 'form-row' }, calt.node, frac.node, ordn.node),
      el('div', { class: 'form-row' }, zero.node, swsh.node, caseForms.node)),
    el('div', { class: 'form-section' }, t('Preview')), preview);
  content.addEventListener('input', update);
  content.addEventListener('change', update);
  update();
  if (!await dialog(t('Font'), content, okCancel(), { wide: true })) return null;
  return {
    family: family.value, size: readNumber(size, 1, 1638, 11), bold: bold.input.checked, italic: italic.input.checked,
    underline: underlineStyle.value, underlineColor: underlineColor.value, color: color.value,
    strike: strike.input.checked, overline: overline.input.checked, caps: caps.value, position: position.value,
    spacing: readNumber(spacing, -50, 200, 0), scale: readNumber(scale, 25, 400, 100), kerning: kerning.input.checked,
    features: features(), fx: effects(), positionBy: readNumber(positionBy, 0.5, 200, 3),
  };
}

export async function headerFooterOptionsDialog(hf) {
  const first = checkbox(t('Different first page'), hf.differentFirstPage);
  const oddEven = checkbox(t('Different odd and even pages'), hf.differentOddEven);
  const format = select([['arabic', '1, 2, 3'], ['roman', 'I, II, III'], ['lowerRoman', 'i, ii, iii'], ['lower', 'a, b, c'], ['upper', 'A, B, C']],
    hf.numberFormat);
  const start = numberInput(hf.firstNumber, -100000, 100000, 1);
  const content = el('div', { class: 'form-grid' }, first.node, oddEven.node,
    field(t('Page number format:'), format), field(t('Start numbering at:'), start));
  if (!await dialog(t('Header and footer options'), content, okCancel())) return null;
  return {
    differentFirstPage: first.input.checked, differentOddEven: oddEven.input.checked,
    numberFormat: format.value, firstNumber: Math.round(readNumber(start, -100000, 100000, 1)),
  };
}

export async function cropDialog() {
  const inputs = ['Left:', 'Top:', 'Right:', 'Bottom:'].map(() => numberInput(0, 0, 95, 1));
  const content = el('div', { class: 'form-grid' },
    ['Left:', 'Top:', 'Right:', 'Bottom:'].map((label, i) => field(t(label) + ' (%)', inputs[i])));
  if (!await dialog(t('Crop image...').replace(/\.\.\.$/, ''), content, okCancel())) return null;
  const [left, top, right, bottom] = inputs.map((i) => readNumber(i, 0, 95, 0));
  if (left + right >= 100 || top + bottom >= 100) return null;
  return { left, top, right, bottom };
}

export async function shapeDialog() {
  const kinds = [['rectangle', t('Rectangle')], ['rounded', t('Rounded rectangle')], ['ellipse', t('Ellipse')],
    ['triangle', t('Triangle')], ['diamond', t('Diamond')], ['star', t('Star')], ['arrow', t('Arrow')]];
  const kind = select(kinds, 'rectangle');
  const width = numberInput(4, 0.2, 40, 0.1);
  const height = numberInput(3, 0.2, 40, 0.1);
  const fill = checkbox(t('Fill the shape'), true);
  const fillColor = colorButton('#4472c4', { empty: 'none' });
  const outline = colorButton('#2f528f', { empty: 'none' });
  const outlineWidth = numberInput(1.5, 0, 20, 0.5);
  const content = el('div', { class: 'form-grid' }, field(t('Shape:'), kind),
    field(t('Width:') + ' (cm)', width), field(t('Height:') + ' (cm)', height),
    el('div', { class: 'form-row' }, fill.node, fillColor.node),
    field(t('Outline color:'), outline.node), field(t('Outline width:') + ' (pt)', outlineWidth));
  if (!await dialog(t('Insert shape'), content, okCancel())) return null;
  const cm = 96 / 2.54;
  return {
    kind: kind.value, width: readNumber(width, 0.2, 40, 4) * cm, height: readNumber(height, 0.2, 40, 3) * cm,
    fill: fill.input.checked && !!fillColor.value, fillColor: fillColor.value || '#ffffff', outline: outline.value || 'none',
    outlineWidth: readNumber(outlineWidth, 0, 20, 1.5) * 96 / 72,
  };
}

// The settings of a text box (textboxes.js): {wrap, width, height (px, 0 = automatic), border, fill}.
export async function textBoxDialog(props, title) {
  const wraps = [['left', t('Left, text on the right')], ['right', t('Right, text on the left')], ['block', t('Top and bottom')],
    ['front', t('In front of text')], ['behind', t('Behind text')]];
  const wrap = select(wraps, props.wrap || 'right');
  const cm = 96 / 2.54;
  const width = numberInput(Math.round(props.width / cm * 10) / 10, 0.5, 40, 0.1);
  const autoHeight = checkbox(t('Height fits the text'), !props.height);
  const height = numberInput(Math.round((props.height || 3 * cm) / cm * 10) / 10, 0.3, 60, 0.1);
  height.disabled = !props.height;
  autoHeight.input.addEventListener('change', () => { height.disabled = autoHeight.input.checked; });
  const border = colorButton(props.border ?? '#000000', { empty: 'none' });
  const fill = colorButton(props.fill || '', { empty: 'none' });
  const content = el('div', { class: 'form-grid' }, field(t('Wrap text') + ':', wrap),
    field(t('Width:') + ' (cm)', width), autoHeight.node, field(t('Height:') + ' (cm)', height),
    field(t('Border:'), border.node), field(t('Fill color:'), fill.node));
  if (!await dialog(title, content, okCancel())) return null;
  return {
    ...props, wrap: wrap.value, width: readNumber(width, 0.5, 40, 6) * cm,
    height: autoHeight.input.checked ? 0 : readNumber(height, 0.3, 60, 3) * cm,
    border: border.value || '', fill: fill.value || '',
  };
}

// A formula (math.js): its linear form with a preview and buttons for the common structures.
export async function equationDialog(source = '', display = false) {
  const input = el('textarea', { class: 'equation-input', rows: 4, spellcheck: 'false', 'aria-label': t('Equation') });
  input.value = source;
  const preview = el('div', { class: 'equation-preview ws-doc' });
  const update = () => preview.replaceChildren(createMath(input.value, true));
  input.addEventListener('input', update);
  const insert = (text) => {
    const start = input.selectionStart;
    const end = input.selectionEnd;
    const selected = input.value.slice(start, end);
    // "□" marks where the selected text (or the cursor) goes
    const [before, after = ''] = text.split('□');
    input.setRangeText(before + selected + after, start, end, 'end');
    const cursor = start + before.length + selected.length;
    input.setSelectionRange(cursor, cursor);
    input.focus();
    update();
  };
  const buttons = [
    ['\\frac{□}{}', 'a/b', t('Fraction')], ['^{□}', 'xⁿ', t('Superscript')], ['_{□}', 'xₙ', t('Subscript')],
    ['\\sqrt{□}', '√x', t('Square root')], ['\\sqrt[n]{□}', 'ⁿ√x', t('Root')], ['\\sum_{i=1}^{n} □', '∑', t('Sum')],
    ['\\int_{a}^{b} □', '∫', t('Integral')], ['\\lim_{x \\to \\infty} □', 'lim', t('Limit')],
    ['\\left( □ \\right)', '( )', t('Brackets')], ['\\begin{pmatrix} □ & \\\\ & \\end{pmatrix}', '[ ]', t('Matrix')],
    ['\\begin{cases} □ & \\\\ & \\end{cases}', '{', t('Cases')], ['\\vec{□}', 'v⃗', t('Vector')], ['\\text{□}', 'Tt', t('Text')],
  ].map(([code, label, title]) => el('button', { type: 'button', class: 'equation-button', title, onclick: () => insert(code) }, label));
  const symbols = ['\\alpha', '\\beta', '\\gamma', '\\delta', '\\pi', '\\sigma', '\\omega', '\\Delta', '\\infty', '\\pm',
    '\\times', '\\cdot', '\\le', '\\ge', '\\ne', '\\approx', '\\to', '\\in', '\\partial', '\\nabla'].map((code) => {
    const shown = createMath(code);
    return el('button', { type: 'button', class: 'equation-button ws-doc', title: code, onclick: () => insert(`${code} `) }, shown);
  });
  const block = checkbox(t('On its own line'), display);
  const content = el('div', { class: 'equation-dialog' },
    el('div', { class: 'equation-buttons' }, buttons), el('div', { class: 'equation-buttons' }, symbols),
    input, el('div', { class: 'form-section' }, t('Preview')), preview, block.node);
  update();
  setTimeout(() => input.focus(), 0);
  if (!await dialog(t('Equation'), content, okCancel(), { wide: true })) return null;
  return { source: input.value.trim(), display: block.input.checked };
}

export async function settingsDialog(settings, spellLanguages) {
  const language = select([['system', t('System default')], ...LANGUAGES], settings.language || 'system');
  const theme = select([['system', t('Follow system')], ['light', t('Light')], ['dark', t('Dark')]], settings.theme || 'system');
  const format = select([['wsd', t('Words document') + ' (.wsd)'], ['txtp', 'TextPAD (.txtp)'], ['html', 'HTML (.html)']],
    settings.defaultFormat || 'wsd');
  const lineEndings = select([['auto', t('Automatic (platform default)')], ['lf', t('Unix (LF)')], ['crlf', t('Windows (CRLF)')]],
    settings.lineEndings || 'auto');
  const author = el('input', { type: 'text', value: settings.author || '' });
  const autoList = checkbox(t('Create lists automatically while typing'), settings.autoList !== false);
  const spelling = checkbox(t('Check spelling while typing'), settings.spellcheck !== false);
  const spellLanguage = select([['', t('Automatic')], ...spellLanguages.map((l) => [l, l])], (settings.spellLanguages || [])[0] || '');
  const content = el('div', { class: 'form-grid' },
    field(t('Interface language:'), language), field(t('Appearance:'), theme),
    field(t('Default file format:'), format), field(t('Line endings for plain text:'), lineEndings),
    field(t('Your name (for comments):'), author), autoList.node,
    el('div', { class: 'form-section' }, t('Proofing')), spelling.node,
    field(t('Default language of texts:'), spellLanguage));
  if (!await dialog(t('Settings'), content, okCancel(), { wide: true })) return null;
  return {
    language: language.value, theme: theme.value, defaultFormat: format.value, lineEndings: lineEndings.value,
    author: author.value.trim().slice(0, 100), autoList: autoList.input.checked, spellcheck: spelling.input.checked,
    spellLanguages: spellLanguage.value ? [spellLanguage.value] : [],
  };
}

// Word's "Footnote and Endnote" dialog (with the separator line of LibreOffice Writer): the
// location, number format, custom mark, first number and numbering of the notes. Returns
// {formats, insert: null | {kind, custom}} or null.
export async function noteOptionsDialog(formats, kind = 'foot') {
  const f = { ...formats };
  const choices = [['arabic', '1, 2, 3, ...'], ['roman', 'I, II, III, ...'], ['lowerRoman', 'i, ii, iii, ...'], ['lower', 'a, b, c, ...'],
    ['upper', 'A, B, C, ...'], ['symbols', '*, †, ‡, ...']];
  const which = select([['foot', t('Footnotes')], ['end', t('Endnotes')]], kind);
  const footPos = select([['page', t('Bottom of page')], ['text', t('Below text')]], f.footPos);
  const endPos = select([['document', t('End of document')], ['section', t('End of section')]], f.endPos || 'document');
  const format = select(choices, f[kind]);
  const custom = el('input', { type: 'text', maxlength: '10', size: '6' });
  const start = numberInput(f[`${kind}Start`], 1, 9999);
  const restart = select([['continuous', t('Continuous')], ['page', t('Restart each page')]], f.footRestart);
  const ruleLength = numberInput(f.ruleLength, 0, 100);
  const ruleWidth = numberInput(f.ruleWidth, 0, 6, 0.25);
  const ruleColor = colorButton(f.ruleColor === '#000000' ? '' : f.ruleColor);
  const posFoot = field(t('Footnotes:'), footPos);
  const posEnd = field(t('Endnotes:'), endPos);
  const restartField = field(t('Numbering:'), restart);
  // the fields of the chosen kind
  let current = kind;
  const store = () => {
    f[current] = format.value;
    f[`${current}Start`] = readNumber(start, 1, 9999, 1);
    if (current === 'foot') f.footRestart = restart.value;
  };
  const show = () => {
    current = which.value;
    format.value = f[current];
    start.value = String(f[`${current}Start`]);
    restart.value = current === 'foot' ? f.footRestart : 'continuous';
    restart.disabled = current !== 'foot';
    posFoot.hidden = current !== 'foot';
    posEnd.hidden = current !== 'end';
  };
  which.addEventListener('change', () => {
    store();
    show();
  });
  show();
  const content = el('div', null,
    el('div', { class: 'form-grid' }, field(t('Notes:'), which)),
    el('h4', null, t('Location')), el('div', { class: 'form-grid' }, posFoot, posEnd),
    el('h4', null, t('Format')),
    el('div', { class: 'form-grid' }, field(t('Number format:'), format), field(t('Custom mark:'), custom), field(t('Start at:'), start), restartField),
    el('h4', null, t('Separator line')),
    el('div', { class: 'form-grid' }, field(t('Length (%):'), ruleLength), field(t('Weight (pt):'), ruleWidth), field(t('Color:'), ruleColor.node)));
  const answer = await dialog(t('Footnote and Endnote'), content, [
    { label: t('Cancel'), value: null }, { label: t('Apply'), value: 'apply' }, { label: t('Insert'), value: 'insert', primary: true }]);
  if (!answer) return null;
  store();
  f.footPos = footPos.value;
  f.endPos = endPos.value;
  f.ruleLength = readNumber(ruleLength, 0, 100, 33);
  f.ruleWidth = readNumber(ruleWidth, 0, 6, 0.75);
  f.ruleColor = ruleColor.value || '#000000';
  return { formats: f, insert: answer === 'insert' ? { kind: which.value, custom: custom.value.trim() } : null };
}

// Word's "Sort Text": sort by (paragraphs or a column of a table), type, order, options.
export async function sortDialog(target) {
  const by = target.kind === 'table'
    ? select([...Array(target.columns).keys()].map((i) => [String(i), target.header && target.headers[i] ? target.headers[i] : `${t('Column')} ${i + 1}`]), '0')
    : select([['0', target.kind === 'list' ? t('List items') : t('Paragraphs')]], '0');
  const type = select([['text', t('Text')], ['number', t('Number')], ['date', t('Date')]], 'text');
  const order = select([['asc', t('Ascending (A to Z)')], ['desc', t('Descending (Z to A)')]], 'asc');
  const header = checkbox(t('Header row'), target.header);
  const cases = checkbox(t('Case sensitive'), false);
  if (target.kind === 'table') {
    header.input.addEventListener('change', () => {
      for (const [i, option] of [...by.options].entries()) option.textContent = header.input.checked && target.headers[i] ? target.headers[i] : `${t('Column')} ${i + 1}`;
    });
  }
  const content = el('div', null,
    el('div', { class: 'form-grid' }, field(t('Sort by:'), by), field(t('Type:'), type), field(t('Order:'), order)),
    target.kind === 'table' ? header.node : null, cases.node);
  if (!await dialog(t('Sort Text'), content, okCancel())) return null;
  return { column: Number(by.value), type: type.value, descending: order.value === 'desc', header: header.input.checked, caseSensitive: cases.input.checked };
}

// ---------------------------------------------------------------------------
// Paragraph (Word's "Paragraph" dialog with borders, shading and tab stops)
// ---------------------------------------------------------------------------

const CM_PT = 72 / 2.54;

function tabbed(pages) {
  const strip = el('div', { class: 'dlg-tabs', role: 'tablist' });
  const body = el('div', { class: 'dlg-pages' });
  pages.forEach(([label, page], i) => {
    const button = el('button', { type: 'button', role: 'tab', class: i === 0 ? 'active' : '' }, label);
    page.hidden = i !== 0;
    button.addEventListener('click', () => {
      for (const b of strip.children) b.classList.toggle('active', b === button);
      pages.forEach(([, p]) => { p.hidden = p !== page; });
    });
    strip.append(button);
    body.append(page);
  });
  return el('div', null, strip, body);
}

// current: {align, rtl, left, right, firstLine (pt, negative = hanging), before, after,
// lineSpacing: {rule: 'multiple'|'exact'|'atLeast', value}, keepNext, keepLines, pageBreakBefore,
// widowControl, noHyphen, borders, shading, tabs}. Resolves with the same fields.
export async function paragraphDialog(current) {
  const cm = (pt) => String(Math.round(pt / CM_PT * 100) / 100);
  const align = select([['left', t('Left')], ['center', t('Centered')], ['right', t('Right')], ['justify', t('Justified')]], current.align);
  const direction = select([['ltr', t('Left-to-right')], ['rtl', t('Right-to-left')]], current.rtl ? 'rtl' : 'ltr');
  const left = numberInput(cm(current.left), -50, 50, 0.1);
  const right = numberInput(cm(current.right), -50, 50, 0.1);
  const special = select([['none', t('(none)')], ['first', t('First line')], ['hanging', t('Hanging')]],
    current.firstLine > 0 ? 'first' : current.firstLine < 0 ? 'hanging' : 'none');
  const by = numberInput(cm(Math.abs(current.firstLine) || 1.25 * CM_PT), 0, 50, 0.1);
  const before = numberInput(Math.round(current.before), 0, 1584, 1);
  const after = numberInput(Math.round(current.after), 0, 1584, 1);
  const ls = current.lineSpacing;
  const lineRule = select([['1', t('Single')], ['1.5', '1,5'], ['2', t('Double')], ['atLeast', t('At least')], ['multiple', t('Multiple')], ['exact', t('Exactly')]],
    ls.rule === 'exact' || ls.rule === 'atLeast' ? ls.rule : ['1', '1.5', '2'].includes(String(ls.value)) ? String(ls.value) : 'multiple');
  const lineValue = numberInput(ls.rule === 'exact' || ls.rule === 'atLeast' ? Math.round(ls.value) : ls.value, 0.5, 1584, 0.05);
  const syncLine = () => {
    lineValue.disabled = !['multiple', 'exact', 'atLeast'].includes(lineRule.value);
    by.disabled = special.value === 'none';
  };
  lineRule.addEventListener('change', () => {
    if ((lineRule.value === 'exact' || lineRule.value === 'atLeast') && Number(lineValue.value) < 4) lineValue.value = '12';
    if (lineRule.value === 'multiple' && Number(lineValue.value) > 10) lineValue.value = '1.15';
    syncLine();
  });
  special.addEventListener('change', syncLine);
  syncLine();
  const indents = el('div', { class: 'form-grid' },
    field(t('Alignment:'), align), field(t('Direction:'), direction),
    field(t('Left:') + ' (cm)', left), field(t('Right:') + ' (cm)', right),
    field(t('Special:'), special), field(t('By:') + ' (cm)', by),
    field(t('Before:') + ' (pt)', before), field(t('After:') + ' (pt)', after),
    field(t('Line spacing:'), lineRule), field(t('At:'), lineValue));

  const widow = checkbox(t('Widow/Orphan control'), current.widowControl);
  const keepNext = checkbox(t('Keep with next'), current.keepNext);
  const keepLines = checkbox(t('Keep lines together'), current.keepLines);
  const pageBreak = checkbox(t('Page break before'), current.pageBreakBefore);
  const noHyphen = checkbox(t("Don't hyphenate"), current.noHyphen);
  const breaks = el('div', { class: 'form-col' }, el('div', { class: 'form-section' }, t('Pagination')),
    widow.node, keepNext.node, keepLines.node, pageBreak.node,
    el('div', { class: 'form-section' }, t('Formatting exceptions')), noHyphen.node);

  // borders and shading
  const first = Object.values(current.borders)[0] || { style: 'solid', width: 0.75, color: '#000000' };
  const sides = Object.fromEntries(['top', 'bottom', 'left', 'right'].map((side) => [side, checkbox(
    { top: t('Top border'), bottom: t('Bottom border'), left: t('Left border'), right: t('Right border') }[side], !!current.borders[side])]));
  const borderStyle = select([['solid', t('Single')], ['double', t('Double')], ['dotted', t('Dotted')], ['dashed', t('Dashed')]], first.style);
  const borderWidth = select(['0.25', '0.5', '0.75', '1', '1.5', '2.25', '3', '4.5', '6'].map((w) => [w, `${w.replace('.', ',')} pt`]),
    String(first.width));
  const borderColor = colorButton(first.color, { onChange: () => drawPreview() });
  const shading = colorButton(current.shading || '', { onChange: () => drawPreview() });
  const preview = el('div', { class: 'para-preview' }, el('p', null, t('Sample text. Sample text. Sample text. Sample text. Sample text.')));
  const setting = (kind) => {
    const on = { none: [], box: ['top', 'bottom', 'left', 'right'], top: ['top'], bottom: ['bottom'], topbottom: ['top', 'bottom'] }[kind];
    for (const [side, c] of Object.entries(sides)) c.input.checked = on.includes(side);
    drawPreview();
  };
  const presets = el('div', { class: 'form-row' }, ...[['none', t('None')], ['box', t('Box')], ['top', t('Top')], ['bottom', t('Bottom')],
    ['topbottom', t('Top and bottom')]].map(([kind, label]) => el('button', { type: 'button', onclick: () => setting(kind) }, label)));
  const borders = () => {
    const out = {};
    for (const [side, c] of Object.entries(sides)) {
      if (c.input.checked) out[side] = { style: borderStyle.value, width: Number(borderWidth.value), color: borderColor.value || '#000000', space: current.borders[side]?.space };
    }
    return out;
  };
  const drawPreview = () => {
    const p = preview.firstChild;
    p.removeAttribute('style');
    for (const [side, b] of Object.entries(borders())) {
      p.style.setProperty(`border-${side}`, `${b.width}pt ${b.style} ${b.color}`);
      p.style.setProperty(`padding-${side}`, side === 'top' || side === 'bottom' ? '1pt' : '4pt');
    }
    if (shading.value) p.style.backgroundColor = shading.value;
  };
  const borderPage = el('div', null, el('div', { class: 'form-section' }, t('Setting')), presets,
    el('div', { class: 'form-grid' }, ...Object.values(sides).map((c) => c.node),
      field(t('Style:'), borderStyle), field(t('Width:'), borderWidth), field(t('Color:'), borderColor.node),
      field(t('Shading:'), shading.node)),
    el('div', { class: 'form-section' }, t('Preview')), preview);
  borderPage.addEventListener('change', drawPreview);
  drawPreview();

  // tab stops
  let tabs = current.tabs.map((x) => ({ ...x }));
  const tabList = el('select', { size: 6, class: 'tab-list' });
  const tabPos = numberInput('', 0, 60, 0.01);
  const tabAlign = select([['left', t('Left')], ['center', t('Centered')], ['right', t('Right')], ['decimal', t('Decimal')]], 'left');
  const tabLeader = select([['', t('(none)')], ['dot', '.......'], ['hyphen', '-------'], ['underscore', '_______']], '');
  const fillTabs = () => {
    tabList.replaceChildren(...tabs.map((x, i) => el('option', { value: String(i) },
      `${cm(x.pos).replace('.', ',')} cm – ${{ left: t('Left'), center: t('Centered'), right: t('Right'), decimal: t('Decimal') }[x.align]}`)));
  };
  tabList.addEventListener('change', () => {
    const x = tabs[Number(tabList.value)];
    if (!x) return;
    tabPos.value = cm(x.pos);
    tabAlign.value = x.align;
    tabLeader.value = x.leader;
  });
  const setTab = () => {
    const pos = Number(tabPos.value) * CM_PT;
    if (!Number.isFinite(pos) || pos <= 0 || String(tabPos.value).trim() === '') return;
    tabs = tabs.filter((x) => Math.abs(x.pos - pos) > 0.5);
    tabs.push({ pos, align: tabAlign.value, leader: tabLeader.value });
    tabs.sort((a, b) => a.pos - b.pos);
    fillTabs();
  };
  const tabPage = el('div', null,
    el('div', { class: 'form-grid' }, field(t('Tab stop position:') + ' (cm)', tabPos), field(t('Alignment:'), tabAlign),
      field(t('Leader:'), tabLeader)),
    el('div', { class: 'form-row' },
      el('button', { type: 'button', class: 'tab-set', onclick: setTab }, t('Set')),
      el('button', { type: 'button', onclick: () => { tabs.splice(Number(tabList.value), 1); fillTabs(); } }, t('Clear')),
      el('button', { type: 'button', onclick: () => { tabs = []; fillTabs(); } }, t('Clear All'))),
    tabList, el('div', { class: 'form-hint' }, t('Default tab stops: 1,25 cm')));
  fillTabs();

  const content = tabbed([[t('Indents and Spacing'), indents], [t('Line and Page Breaks'), breaks],
    [t('Borders and Shading'), borderPage], [t('Tabs'), tabPage]]);
  if (!await dialog(t('Paragraph'), content, okCancel(), { wide: true })) return null;
  if (String(tabPos.value).trim() !== '' && !tabs.some((x) => Math.abs(x.pos - Number(tabPos.value) * CM_PT) < 0.5)) setTab();
  const firstBy = readNumber(by, 0, 50, 0) * CM_PT;
  return {
    align: align.value, rtl: direction.value === 'rtl',
    left: readNumber(left, -50, 50, 0) * CM_PT, right: readNumber(right, -50, 50, 0) * CM_PT,
    firstLine: special.value === 'first' ? firstBy : special.value === 'hanging' ? -firstBy : 0,
    before: readNumber(before, 0, 1584, 0), after: readNumber(after, 0, 1584, 0),
    lineSpacing: lineRule.value === 'exact' || lineRule.value === 'atLeast' ? { rule: lineRule.value, value: readNumber(lineValue, 1, 1584, 12) }
      : { rule: 'multiple', value: ['1', '1.5', '2'].includes(lineRule.value) ? Number(lineRule.value) : readNumber(lineValue, 0.5, 10, 1) },
    widowControl: widow.input.checked, keepNext: keepNext.input.checked, keepLines: keepLines.input.checked,
    pageBreakBefore: pageBreak.input.checked, noHyphen: noHyphen.input.checked,
    borders: borders(), shading: shading.value || null, tabs,
  };
}

// Word's "Drop Cap": position none | drop | margin, lines, distance from the text (points).
export async function dropCapDialog(current) {
  const mode = select([['none', t('None')], ['drop', t('Dropped')], ['margin', t('In margin')]], current?.mode || 'drop');
  const lines = numberInput(current?.lines || 3, 1, 10, 1);
  const gap = numberInput(Math.round((current?.gap || 0) / CM_PT * 100) / 100, 0, 1, 0.05);
  const content = el('div', { class: 'form-grid' }, field(t('Position:'), mode), field(t('Lines to drop:'), lines),
    field(t('Distance from text:') + ' (cm)', gap));
  if (!await dialog(t('Drop Cap'), content, okCancel())) return undefined;
  if (mode.value === 'none') return null;
  return { mode: mode.value, lines: Math.round(readNumber(lines, 1, 10, 3)), gap: readNumber(gap, 0, 1, 0) * CM_PT };
}

// Page borders (Word's "Page Borders"): style, width, colour, distance from the page edge.
export async function pageBorderDialog(border) {
  const b = border || { style: 'solid', width: 1, color: '#000000', offset: 24 };
  const style = select([['none', t('None')], ['solid', t('Single')], ['double', t('Double')], ['dotted', t('Dotted')], ['dashed', t('Dashed')]],
    border ? b.style : 'solid');
  const width = select(['0.5', '0.75', '1', '1.5', '2.25', '3', '4.5', '6'].map((w) => [w, `${w.replace('.', ',')} pt`]), String(b.width));
  const color = colorButton(b.color);
  const offset = numberInput(b.offset ?? 24, 0, 144, 1);
  const content = el('div', { class: 'form-grid' }, field(t('Style:'), style), field(t('Width:'), width),
    field(t('Color:'), color.node), field(t('Distance from page edge:') + ' (pt)', offset));
  if (!await dialog(t('Page Borders'), content, okCancel())) return undefined;
  if (style.value === 'none') return null;
  return { style: style.value, width: Number(width.value), color: color.value || '#000000', offset: readNumber(offset, 0, 144, 24) };
}

// A text watermark (Word's "Custom Watermark"): text, font, colour, layout, semitransparent.
export async function watermarkDialog(mark, fonts) {
  const m = mark || { text: t('DRAFT'), color: '#c0c0c0', layout: 'diagonal', font: '', semitransparent: true };
  const text = el('input', { type: 'text', value: m.text, maxlength: 200 });
  const font = fontSelect(fonts, m.font || '', t('Default'));
  const color = colorButton(m.color || '#c0c0c0');
  const layout = select([['diagonal', t('Diagonal')], ['horizontal', t('Horizontal')]], m.layout);
  const semi = checkbox(t('Semitransparent'), m.semitransparent !== false);
  const content = el('div', { class: 'form-grid' }, field(t('Text:'), text), field(t('Font:'), font),
    field(t('Color:'), color.node), field(t('Layout:'), layout), semi.node);
  if (!await dialog(t('Watermark'), content, okCancel())) return undefined;
  if (!text.value.trim()) return null;
  return { text: text.value.trim().slice(0, 200), font: font.value, color: color.value || '#c0c0c0', layout: layout.value, semitransparent: semi.input.checked };
}

// ---------------------------------------------------------------------------
// Tables and captions
// ---------------------------------------------------------------------------

// Table properties (Word's "Table Properties", Writer's "Table Properties"):
// p = {align, indent (px), width ('' | 'NN%' | 'NNpx'), padding (px), allowBreak, title}.
export async function tablePropertiesDialog(p) {
  const align = select([['left', t('Left')], ['center', t('Center')], ['right', t('Right')]], p.align);
  const indent = numberInput(Math.round(p.indent / (96 / 2.54) * 100) / 100, 0, 30, 0.1);
  const widthMode = select([['auto', t('Automatic')], ['percent', t('Percent')], ['cm', 'cm']],
    !p.width ? 'auto' : p.width.endsWith('%') ? 'percent' : 'cm');
  const widthValue = numberInput(!p.width ? 100 : p.width.endsWith('%') ? parseFloat(p.width)
    : Math.round(parseFloat(p.width) / (96 / 2.54) * 100) / 100, 0.1, 500, 0.1);
  const padding = numberInput(Math.round(p.padding / (96 / 2.54) * 100) / 100, 0, 5, 0.01);
  const allowBreak = checkbox(t('Allow row to break across pages'), p.allowBreak);
  const title = el('input', { type: 'text', value: p.title || '' });
  const sync = () => { indent.disabled = align.value !== 'left'; widthValue.disabled = widthMode.value === 'auto'; };
  align.addEventListener('change', sync);
  widthMode.addEventListener('change', sync);
  sync();
  const content = el('div', { class: 'form-grid' },
    field(t('Alignment:'), align), field(t('Indent from left:') + ' (cm)', indent),
    field(t('Preferred width:'), el('span', { class: 'inline-fields' }, widthMode, widthValue)),
    field(t('Cell margins:') + ' (cm)', padding), allowBreak.node,
    field(t('Alternative text (title):'), title));
  if (!await dialog(t('Table Properties'), content, okCancel())) return null;
  const cm = (input, max, fallback) => readNumber(input, 0, max, fallback) * 96 / 2.54;
  let width = '';
  if (widthMode.value === 'percent') width = `${readNumber(widthValue, 1, 100, 100)}%`;
  else if (widthMode.value === 'cm') width = `${Math.round(cm(widthValue, 500, 10))}px`;
  return {
    align: align.value, indent: align.value === 'left' ? Math.round(cm(indent, 30, 0)) : 0, width,
    padding: Math.round(cm(padding, 5, 0) * 10) / 10, allowBreak: allowBreak.input.checked, title: title.value.trim(),
  };
}

// The separator of "Convert text to table" and "Convert table to text": tab, comma, semicolon,
// paragraph or another character. Resolves with the separator text.
export async function separatorDialog(title, withParagraph = true) {
  const choices = [['tab', t('Tabs')], ['comma', t('Commas')], ['semicolon', t('Semicolons')]];
  if (withParagraph) choices.push(['paragraph', t('Paragraph marks')]);
  choices.push(['other', t('Other:')]);
  const kind = select(choices, 'tab');
  const other = el('input', { type: 'text', value: '-', maxlength: 3, size: 3 });
  const sync = () => { other.disabled = kind.value !== 'other'; };
  kind.addEventListener('change', sync);
  sync();
  const content = el('div', { class: 'form-grid' }, field(t('Separate text at:'), kind), field(t('Other:'), other));
  if (!await dialog(title, content, okCancel())) return null;
  return kind.value === 'other' ? (other.value || '-') : { tab: '\t', comma: ',', semicolon: ';', paragraph: '\n' }[kind.value];
}

// Word's "Formula": the formula (=SUM(ABOVE)) and the number format.
export async function formulaDialog(current, functions, formats) {
  const formula = el('input', { type: 'text', value: current?.formula || '=SUM(ABOVE)', size: 30 });
  const format = el('input', { type: 'text', value: current?.numberFormat || '', list: 'formula-formats', size: 12 });
  const list = el('datalist', { id: 'formula-formats' }, formats.filter(Boolean).map((f) => el('option', { value: f })));
  const paste = select([['', t('Paste function')], ...functions.map((f) => [f, f])], '');
  paste.addEventListener('change', () => {
    if (!paste.value) return;
    const pos = formula.selectionStart ?? formula.value.length;
    const text = `${paste.value}()`;
    formula.value = formula.value.slice(0, pos) + text + formula.value.slice(formula.selectionEnd ?? pos);
    formula.focus();
    formula.setSelectionRange(pos + text.length - 1, pos + text.length - 1);
    paste.value = '';
  });
  const content = el('div', { class: 'form-grid' }, field(t('Formula:'), formula), field(t('Number format:'), format), list,
    field(t('Function:'), paste),
    el('p', { class: 'hint' }, t('References: ABOVE, BELOW, LEFT, RIGHT, cells such as A1 or ranges such as A1:B3')));
  if (!await dialog(t('Formula'), content, okCancel())) return null;
  let f = formula.value.trim();
  if (!f) return null;
  if (!f.startsWith('=')) f = `=${f}`;
  return { formula: f.slice(0, 500), numberFormat: format.value.trim().slice(0, 20) };
}

// Insert caption: label (figure, table, equation), text, position, numbering format, exclude label.
export async function captionDialog(kind, labels) {
  const label = select(Object.entries(labels), kind);
  const text = el('input', { type: 'text', value: '', size: 36 });
  const position = select([['below', t('Below selected item')], ['above', t('Above selected item')]], kind === 'table' ? 'above' : 'below');
  const format = select([['arabic', '1, 2, 3'], ['upper', 'A, B, C'], ['lower', 'a, b, c'], ['roman', 'I, II, III'], ['lowerRoman', 'i, ii, iii']], 'arabic');
  const separator = select([[': ', ':'], ['. ', '.'], [' – ', '–'], [' ', t('Space')]], ': ');
  const exclude = checkbox(t('Exclude label from caption'), false);
  const content = el('div', { class: 'form-grid' }, field(t('Label:'), label), field(t('Caption:'), text),
    field(t('Position:'), position), field(t('Numbering:'), format), field(t('Separator:'), separator), exclude.node);
  if (!await dialog(t('Caption'), content, okCancel())) return null;
  return {
    kind: label.value, label: labels[label.value], text: text.value.trim(), position: position.value,
    format: format.value, separator: separator.value, excludeLabel: exclude.input.checked,
  };
}

// Insert table of figures: the kind of captions to list.
export async function tableOfFiguresDialog(labels) {
  const kind = select(Object.entries(labels), 'figure');
  const pages = checkbox(t('Show page numbers'), true);
  const content = el('div', { class: 'form-grid' }, field(t('Caption label:'), kind), pages.node);
  if (!await dialog(t('Table of Figures'), content, okCancel())) return null;
  return { kind: kind.value, pages: pages.input.checked };
}

// ---------------------------------------------------------------------------
// Pictures
// ---------------------------------------------------------------------------

const PX_CM = 96 / 2.54;

// Size of a picture (Word's "Layout > Size"): height, width, scale, lock aspect ratio and the
// original size. Resolves with {width, height} in px.
export async function pictureSizeDialog({ width, height, naturalWidth, naturalHeight }) {
  const ratio = height / (width || 1);
  const w = numberInput((width / PX_CM).toFixed(2), 0.1, 100, 0.01);
  const h = numberInput((height / PX_CM).toFixed(2), 0.1, 100, 0.01);
  const scale = numberInput(Math.round(width / (naturalWidth || width) * 100), 1, 1000, 1);
  const lock = checkbox(t('Lock aspect ratio'), true);
  const original = el('span', { class: 'hint' }, `${t('Original size:')} ${(naturalWidth / PX_CM).toFixed(2)} × ${(naturalHeight / PX_CM).toFixed(2)} cm`);
  const reset = el('button', { type: 'button', class: 'btn' }, t('Reset'));
  const fromWidth = () => {
    if (lock.input.checked) h.value = (Number(w.value) * ratio).toFixed(2);
    scale.value = String(Math.round(Number(w.value) * PX_CM / (naturalWidth || 1) * 100));
  };
  w.addEventListener('input', fromWidth);
  h.addEventListener('input', () => {
    if (lock.input.checked) w.value = (Number(h.value) / ratio).toFixed(2);
    scale.value = String(Math.round(Number(w.value) * PX_CM / (naturalWidth || 1) * 100));
  });
  scale.addEventListener('input', () => {
    const f = Number(scale.value) / 100;
    if (!(f > 0)) return;
    w.value = (naturalWidth * f / PX_CM).toFixed(2);
    h.value = ((lock.input.checked ? naturalWidth * f * ratio : naturalHeight * f) / PX_CM).toFixed(2);
  });
  reset.addEventListener('click', () => {
    w.value = (naturalWidth / PX_CM).toFixed(2);
    h.value = (naturalHeight / PX_CM).toFixed(2);
    scale.value = '100';
  });
  const content = el('div', { class: 'form-grid' }, field(t('Width:') + ' (cm)', w), field(t('Height:') + ' (cm)', h),
    field(t('Scale:') + ' (%)', scale), lock.node, el('div', null, original, ' ', reset));
  if (!await dialog(t('Picture size'), content, okCancel())) return null;
  return {
    width: Math.max(1, Math.round(readNumber(w, 0.1, 100, width / PX_CM) * PX_CM)),
    height: Math.max(1, Math.round(readNumber(h, 0.1, 100, height / PX_CM) * PX_CM)),
  };
}

// Alternative text of a picture (for screen readers, HTML, EPUB, PDF tags, DOCX and ODT).
export async function altTextDialog(current) {
  const text = el('textarea', { rows: 4, cols: 44, maxlength: 2000 });
  text.value = current || '';
  const decorative = checkbox(t('Mark as decorative'), current === '');
  decorative.input.addEventListener('change', () => { text.disabled = decorative.input.checked; });
  const content = el('div', { class: 'form-grid' },
    el('p', { class: 'hint' }, t('How would you describe this picture to someone who cannot see it?')), text, decorative.node);
  if (!await dialog(t('Alt text'), content, okCancel())) return null;
  return decorative.input.checked ? '' : text.value.trim();
}

// Compress pictures: resolution and whether all pictures of the document are compressed.
export async function compressDialog() {
  const ppi = select([['220', t('Print (220 ppi)')], ['150', t('Web (150 ppi)')], ['96', t('E-mail (96 ppi)')]], '150');
  const all = checkbox(t('Apply to all pictures in the document'), false);
  const content = el('div', { class: 'form-grid' }, field(t('Resolution:'), ppi), all.node,
    el('p', { class: 'hint' }, t('Pictures without transparency are stored as JPEG.')));
  if (!await dialog(t('Compress pictures'), content, okCancel())) return null;
  return { ppi: Number(ppi.value), all: all.input.checked };
}
