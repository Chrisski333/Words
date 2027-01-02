// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Words: the main window. It connects the editor, the page view, the ribbon, the File view
// (backstage), the status bar and the file formats.

import { chooseLanguage, language, loadLanguage, t, plain } from './i18n.js';
import { el, icon, dialog, message, confirm, prompt, popupMenu, closePopup, runFromMenu, toast, okCancel } from './ui.js';
import { Editor, placeCaret } from './editor.js';
import { bookmarkTarget } from './bookmarks.js';
import { PAGE_GAP, PageView, PAPER_SIZES, defaultHeaderFooter, defaultPage } from './pages.js';
import { Ribbon, matchesShortcut } from './ribbon.js';
import { colorPalette, normalizeColor } from './colors.js';
import { dropCapOf, layoutTabs, paragraphOptions } from './formatting.js';
import { DEFAULT_FONT, StyleSet, isBuiltIn, quoteFamily, SINGLE_LINE, atLeastCss, atLeastPoints } from './styles.js';
import { CONTENT_CSS } from './content-css.js';
import { FormatError, PROPERTY_KEYS, cleanProperties, parseTxtp, writeTxtp } from './formats/txtp.js';
import { Comments, CommentsPane, markSelection } from './comments.js';
import { accept, describe, reject, revisions, revisionsIn } from './revisions.js';
import { GrammarChecker } from './grammar.js';
import { SpellChecker } from './spelling.js';
import { applyColumns, columnsDialog, equalColumns, isSection, narrowColumns, parseColumns, sectionOf } from './columns.js';
import { Library, makeCite, markCitations, parseCite, updateDocument as updateCitations } from './bibliography.js';
import { citationDialog, libraryDialog } from './bibliography-ui.js';
import { BULLET_LIBRARY, MAX_LEVELS, MULTILEVEL_LIBRARY, NUMBER_LIBRARY, cleanLevel, defaultLevel, definitionOf, formatListNumber, levelOf,
  continuedLists, markerText, promoteItem, demoteItem, removeNumber, setDefinition, setListLanguage, topList } from './lists.js';
import { bulletDialog, indentDialog, multilevelDialog, numberFormatDialog, numberingValueDialog } from './lists-ui.js';
import { cleanHeadingNumbering, headingScheme } from './headings.js';
import { AUDIO_EXTENSIONS, MAX_MEDIA_SIZE, MediaPlayer, MediaStore, VIDEO_EXTENSIONS, isVideoFile, mediaOptions, onlinePoster,
  parseOnlineVideo, posterOf, setMediaOptions } from './media.js';
import { onlineVideoDialog, playbackDialog, posterFrameDialog, recordDialog, systemRecorder } from './media-ui.js';
import { CODE_EXTENSIONS, CodeView, languageName, languageOf } from './code.js';
import { exportTable as exportSheet } from './formats/sheet.js';
import { parseDocx } from './formats/docx-read.js';
import { writeDocx } from './formats/docx-write.js';
import { parseOdt } from './formats/odt-read.js';
import { writeOdt } from './formats/odt-write.js';
import { parseRtf } from './formats/rtf-read.js';
import { writeRtf } from './formats/rtf-write.js';
import { parseEpub, writeEpub } from './formats/epub.js';
import { parseDoc } from './formats/doc-read.js';
import { exportHtml, parseHtml, writeHtml } from './formats/html.js';
import { exportLatexZip, writeLatex } from './formats/latex.js';
import { decodeText, hasFormatting, htmlToText, parseText } from './formats/text.js';
import { printHtml } from './print.js';
import { PdfView } from './pdf-view.js';
import * as tables from './tables.js';
import * as images from './images.js';
import { findAll, findNext, replaceRange, selectRange } from './find.js';
import {
  cropDialog, fontDialog, sortDialog, paragraphDialog, dropCapDialog, pageBorderDialog, watermarkDialog, headerFooterOptionsDialog, insertTableDialog, noteOptionsDialog, pageSetupDialog, settingsDialog,
  equationDialog, shapeDialog, styleDialog, styleLabel, textBoxDialog, tablePropertiesDialog, separatorDialog, formulaDialog,
  captionDialog, tableOfFiguresDialog, pictureSizeDialog, altTextDialog, compressDialog,
} from './dialogs.js';
import { captionsOf, createCaption, numberCaptions } from './captions.js';
import { ComboBox } from './combobox.js';
import { sortTarget } from './sort.js';
import { TEXT_LANGUAGES, languageAt, languageName as textLanguageName } from './textlang.js';
import { ThesaurusPane, termText, wordAt } from './thesaurus-ui.js';
import { createMath, mathOf } from './math.js';
import { applyTextBoxProps, createTextBox, dragTextBox, isTextBox, textBoxOf, textBoxProps } from './textboxes.js';
import { cleanNoteFormats, convertNotes, createMark, defaultNoteFormats, kindOf, noteCss, noteMarks } from './notes.js';

const ws = window.ws;
const ZOOM_STEPS = [0.1, 0.25, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
const COMMON_FONTS = ['Arial', 'Calibri', 'Cambria', 'Candara', 'Carlito', 'Comic Sans MS', 'Consolas', 'Courier New',
  'DejaVu Sans', 'DejaVu Serif', 'Georgia', 'Helvetica', 'Liberation Sans', 'Liberation Serif', 'Noto Sans', 'Noto Serif',
  'Segoe UI', 'Tahoma', 'Times New Roman', 'Trebuchet MS', 'Verdana'];
const TEXT_EXTENSIONS = ['txt', 'md', 'csv', 'log', 'ini', 'json', 'xml', 'css', 'js', 'ts', 'c', 'h', 'cpp', 'hpp', 'cs',
  'rs', 'py', 'swift', 'php', 'java', 'tex', 'yml', 'yaml', 'sh'];

let info;
let settings;
let editor;
let view;
let ribbon;
let commands;
let commentsPane;
let thesaurusPane;
let grammar;
let spelling;
let contextExtra = []; // the entries of the context menu for the current place (tables)
let codeView;
let pdfView;
const comments = new Comments();
let styleElement;
let fonts = COMMON_FONTS;
const doc = {
  path: null, name: '', format: 'wsd', styles: new StyleSet(), extras: [], properties: cleanProperties({}), library: new Library(), media: new MediaStore(), lineEnding: null, kind: 'rich', language: null,
  codeModified: false,
};

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

async function main() {
  info = await ws.info();
  settings = await ws.getSettings();
  await loadLanguage(chooseLanguage(settings.language, info.systemLocale));
  setListLanguage((settings.spellLanguages || [])[0] || language());
  doc.name = t('Untitled');
  document.body.dataset.platform = info.platform;

  const editorRoot = el('div', { id: 'editor', class: 'ws-doc', role: 'textbox', 'aria-multiline': 'true' });
  editor = new Editor(editorRoot);
  editor.autoList = settings.autoList !== false;
  editor.revisionAuthor = () => commentAuthor();
  editor.pasteMode = ['keep', 'merge', 'text'].includes(settings.pasteMode) ? settings.pasteMode : 'keep';
  // the paste options button after pasting (as in Word); typing or clicking elsewhere hides it
  editor.addEventListener('pasted', (e) => requestAnimationFrame(() => showPasteOptions(e.detail.clip, e.detail.mode)));
  document.addEventListener('keydown', (e) => {
    if (!pasteOptions) return;
    const menu = document.querySelector('.popup-menu.paste-menu');
    const chosen = menu && !e.ctrlKey && !e.metaKey && !e.altKey && PASTE_MODES().find((m) => m[3] === e.key.toUpperCase());
    if (chosen) {
      e.preventDefault();
      e.stopPropagation();
      const mode = chosen[0];
      closePopup();
      repaste(mode);
      return;
    }
    pasteOptions.ctrlAlone = e.key === 'Control' || e.key === 'Meta';
    if (!menu && !['Shift', 'Alt', 'Control', 'Meta'].includes(e.key) && !(e.ctrlKey || e.metaKey)) hidePasteOptions();
  }, true);
  // Ctrl pressed and released alone opens the paste options (Ctrl+Z and others work as usual)
  document.addEventListener('keyup', (e) => {
    if (pasteOptions?.ctrlAlone && (e.key === 'Control' || e.key === 'Meta') && !document.querySelector('.popup-menu.paste-menu')) openPasteOptions();
    if (pasteOptions) pasteOptions.ctrlAlone = false;
  }, true);
  document.addEventListener('mousedown', (e) => {
    if (pasteOptions && !pasteOptions.button.contains(e.target) && !e.target.closest?.('.paste-menu')) hidePasteOptions();
  }, true);
  // the own spelling (spelling.js) replaces the one of the web view
  editorRoot.spellcheck = false;
  view = new PageView(document.getElementById('scroller'), editor);
  codeView = new CodeView(document.getElementById('code-view'));
  let pageFrame = 0;
  pdfView = new PdfView(document.getElementById('pdf-view'), {
    onChange: () => {
      updateTitle();
      updateStatus();
      ribbon?.update();
    },
    onLink: (uri) => {
      if (/^(https?:|mailto:)/i.test(uri)) ws.openExternal(uri);
    },
    onPage: () => {
      cancelAnimationFrame(pageFrame);
      pageFrame = requestAnimationFrame(() => {
        updatePageLabel();
        ribbon.update();
      });
    },
  });
  codeView.addEventListener('change', () => {
    if (!doc.codeModified) {
      doc.codeModified = true;
      updateTitle();
    }
    updateStatus();
  });
  codeView.addEventListener('selection', () => updatePageLabel());
  thesaurusPane = new ThesaurusPane(document.getElementById('thesaurus-pane'), {
    lookup: (lang, word) => ws.thesaurusLookup(lang, word),
    languages: () => ws.thesaurusLanguages(),
    languageName: (code) => textLanguageName(code, language()),
    insert: (text, target) => insertSynonym(text, target),
    onClose: () => {
      ribbon?.update();
      editor.focus();
    },
  });
  commentsPane = new CommentsPane(document.getElementById('comments-pane'), view.scroller, editor, comments, {
    author: commentAuthor, modified: () => markModified(true), locale: () => language(),
  });
  grammar = new GrammarChecker(editor.root, {
    enabled: () => spellingOn() && settings.grammar !== false && doc.kind !== 'code',
    language: (block) => blockLanguage(block),
  });
  spelling = new SpellChecker(editor.root, {
    enabled: () => spellingOn() && doc.kind !== 'code',
    language: (block) => blockLanguage(block),
    check: (langs, words) => ws.spellCheck(langs, words),
  });
  styleElement = el('style', { id: 'document-styles' });
  document.head.append(styleElement);
  applyStyles();

  commands = buildCommands();
  // In the code view only the commands for plain text work, in the PDF view only its own.
  for (const [id, c] of Object.entries(commands)) {
    const { run, enabled } = c;
    c.run = (...args) => (commandAllowed(id) ? run(...args) : undefined);
    c.enabled = () => commandAllowed(id) && (enabled ? enabled() !== false : true);
  }
  buildRibbon();
  buildStatusBar();
  buildBackstage();
  buildFindBar();
  connectEvents();

  newDocument();
  view.setMode('print');
  setZoom(typeof settings.zoom === 'number' ? settings.zoom : 1);
  // phones: the whole width of the page on the screen
  if (info.mobile && window.innerWidth < 820) requestAnimationFrame(() => fitWidth());
  loadFonts();

  for (const p of await ws.ready()) await openPath(p);
  ws.onOpenPath((p) => openPath(p));
  ws.onCloseRequested(async () => {
    if (await maySaveFirst()) ws.confirmClose();
  });
  document.addEventListener('contextmenu', (event) => standardMenu(event));
  document.getElementById('app').hidden = false;
  view.schedule(); // measured again now that the page is visible
  editor.root.focus();
}

// The fonts of the system (read by the program); the common fonts if that is not available.
async function loadFonts() {
  try {
    const families = (await ws.fontFamilies()).filter(Boolean);
    if (families.length) {
      fonts = families.sort((a, b) => a.localeCompare(b));
    }
  } catch {
    // keep the common fonts
  }
}

function applyStyles() {
  const normal = doc.styles.get('normal');
  styleElement.textContent = CONTENT_CSS + '\n' +
    doc.styles.css('#editor', { notes: '#notes-layer', header: '.sheet-header', footer: '.sheet-footer' }) + '\n' +
    noteCss('#editor', view.noteFormats) + '\n' +
    `#notes-layer { font-family: ${normal.family ? quoteFamily(normal.family) + ', ' : ''}${DEFAULT_FONT}; }`;
}

// ---------------------------------------------------------------------------
// Footnotes and endnotes
// ---------------------------------------------------------------------------

function insertNote(kind, custom = '') {
  if (view.mode === 'read') return;
  if (!editor.hasFocusInside()) editor.focus();
  const mark = createMark(kind, '', custom);
  editor.edit(() => {
    const r = editor.range();
    if (!r) return;
    r.deleteContents();
    r.insertNode(mark);
    const after = document.createRange();
    after.setStartAfter(mark);
    after.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(after);
  });
  if (!mark.isConnected) return;
  view.layoutNow();
  view.focusNote(mark);
}

// Word's "Footnote and Endnote" dialog: options of the document, and inserting a note (with a
// custom mark).
async function noteOptions(kind = 'foot') {
  const result = await noteOptionsDialog(cleanNoteFormats(view.noteFormats), kind);
  if (!result) return;
  const formats = cleanNoteFormats(result.formats);
  if (JSON.stringify(formats) !== JSON.stringify(cleanNoteFormats(view.noteFormats))) {
    view.noteFormats = formats;
    applyStyles();
    view.layoutNow();
    markModified(true);
  }
  if (result.insert) insertNote(result.insert.kind, result.insert.custom);
}

// Converts footnotes to endnotes and back ('foot', 'end', 'swap', or a single mark).
function convertNoteMarks(which, mark = null) {
  if (view.mode === 'read') return;
  const marks = mark ? [mark] : noteMarks(editor.root);
  if (!marks.some((m) => which === 'swap' || kindOf(m) === which)) return;
  editor.edit(() => convertNotes(marks, which));
  view.layoutNow();
}

// The next or previous note mark (of a kind) from the cursor; selects it and shows it.
function gotoNote(kind, forward) {
  const marks = noteMarks(editor.root, kind);
  if (!marks.length) return;
  const r = editor.range();
  let target = null;
  if (r) {
    const point = document.createRange();
    point.setStart(r.startContainer, r.startOffset);
    const after = (m) => point.comparePoint(m, 0) > 0 || (point.comparePoint(m, 0) === 0 && r.startContainer !== m.parentNode);
    if (forward) target = marks.find((m) => point.comparePoint(m, 0) > 0 && !(r.collapsed === false && r.intersectsNode(m)));
    else target = [...marks].reverse().find((m) => point.comparePoint(m, 0) < 0 && !after(m));
  }
  target ||= forward ? marks[0] : marks[marks.length - 1];
  editor.focus();
  const sel = window.getSelection();
  const range = document.createRange();
  range.setStartAfter(target);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
  target.scrollIntoView({ block: 'center' });
}

// Shows the note of the mark at the cursor (or else the first note).
function showNotes() {
  const r = editor.range();
  let mark = null;
  if (r) {
    const node = r.startContainer.nodeType === 1 ? r.startContainer.childNodes[r.startOffset - 1] || r.startContainer : r.startContainer.previousSibling;
    if (node?.matches?.('sup.ws-note')) mark = node;
  }
  mark ||= noteMarks(editor.root)[0];
  if (mark) view.focusNote(mark);
}

function noteMenu(event) {
  const mark = event.target.closest?.('sup.ws-note');
  if (!mark || !editor.root.contains(mark)) return false;
  event.preventDefault();
  const anchor = { getBoundingClientRect: () => new DOMRect(event.clientX, event.clientY, 0, 0) };
  const foot = kindOf(mark) === 'foot';
  popupMenu(anchor, [
    { label: t('Go to note'), run: () => view.focusNote(mark) },
    { label: foot ? t('Convert to endnote') : t('Convert to footnote'), run: () => convertNoteMarks(kindOf(mark), mark) },
    { separator: true },
    { label: t('Note options...'), run: () => noteOptions(kindOf(mark)) },
  ]);
  return true;
}

function nextNoteMenu() {
  return [
    { label: t('Next footnote'), run: () => gotoNote('foot', true) },
    { label: t('Previous footnote'), run: () => gotoNote('foot', false) },
    { label: t('Next endnote'), run: () => gotoNote('end', true) },
    { label: t('Previous endnote'), run: () => gotoNote('end', false) },
  ];
}

function convertNotesMenu() {
  return [
    { label: t('Convert all footnotes to endnotes'), run: () => convertNoteMarks('foot') },
    { label: t('Convert all endnotes to footnotes'), run: () => convertNoteMarks('end') },
    { label: t('Swap footnotes and endnotes'), run: () => convertNoteMarks('swap') },
  ];
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

function cmd(label, iconName, run, extra = {}) {
  return { label: plain(label), icon: iconName, run, ...extra };
}

function inTable() {
  return !!editor.currentCell();
}

function buildCommands() {
  const edit = (name) => () => editor.exec(name);
  const state = (name) => () => editor.queryState(name);
  const align = (value) => () => editor.setBlockStyle({ 'text-align': value === 'left' ? null : value });
  const isAlign = (value) => () => {
    const s = editor.styleAtCursor();
    if (!s?.block) return value === 'left';
    const current = getComputedStyle(s.block).textAlign;
    return current === value || (value === 'left' && (current === 'start' || current === 'left'));
  };
  const tableCmd = (fn) => () => {
    const cell = editor.currentCell();
    if (!cell) {
      message(t('Table'), t('Place the cursor in a table first.'));
      return;
    }
    const table = cell.closest('table');
    editor.edit(() => {
      fn(cell);
      // a table style is applied again after rows or columns changed
      if (table.isConnected && table.hasAttribute('data-table-style')) tables.applyTableStyle(table);
    });
  };
  const imageCmd = (fn) => async () => {
    const img = editor.currentImage();
    if (!img) {
      message(t('Picture'), t('Click an image first.'));
      return;
    }
    editor.history.record();
    await fn(img);
    editor.changed('command');
    editor.history.record(true);
    view.schedule();
  };

  return {
    newDoc: cmd(t('New'), 'new', () => newDocumentAsk(), { shortcut: 'Mod+N' }),
    open: cmd(t('Open...'), 'open', () => openDialog(), { shortcut: 'Mod+O' }),
    save: cmd(t('Save'), 'save', () => save(false), { shortcut: 'Mod+S' }),
    saveAs: cmd(t('Save as...'), 'saveas', () => save(true), { shortcut: 'Mod+Shift+S' }),
    exportPdf: cmd(t('Export as PDF...'), 'pdf', () => exportPdf()),
    exportHtml: cmd(t('Export as HTML...'), 'html', () => exportHtmlFile(), {
      tip: t('Saves a copy as a web page that browsers show without other files'), enabled: () => doc.kind === 'rich',
    }),
    exportLatex: cmd(t('Export as LaTeX...'), 'latex', () => exportLatexFile(), {
      tip: t('Saves a copy as a LaTeX document (.tex, or .zip with the pictures)'), enabled: () => doc.kind === 'rich',
    }),
    print: cmd(t('Print...'), 'printer', () => (doc.kind === 'pdf' ? printPdf() : printDocument()), { shortcut: 'Mod+P' }),
    settings: cmd(t('Settings...'), 'settings', () => openSettings()),
    about: cmd(t('About AUTEVICO Bureau Words'), 'about', () => about()),
    quit: cmd(t('Quit'), 'quit', () => ws.quit()),

    undo: cmd(t('Undo'), 'undo', () => (doc.kind === 'code' ? codeCommand('undo') : doc.kind === 'pdf' ? pdfAction(() => pdfView.undo()) : editor.undo()),
      { shortcut: 'Mod+Z', enabled: () => doc.kind === 'code' || (doc.kind === 'pdf' ? !!pdfView.info?.canUndo : editor.history.canUndo()) }),
    redo: cmd(t('Redo'), 'redo', () => (doc.kind === 'code' ? codeCommand('redo') : doc.kind === 'pdf' ? pdfAction(() => pdfView.redo()) : editor.redo()),
      { shortcut: 'Mod+Y', enabled: () => doc.kind === 'code' || (doc.kind === 'pdf' ? !!pdfView.info?.canRedo : editor.history.canRedo()) }),
    cut: cmd(t('Cut'), 'cut', () => (doc.kind === 'code' ? codeCommand('cut') : (editor.focus(), document.execCommand('cut'))), { shortcut: 'Mod+X' }),
    copy: cmd(t('Copy'), 'copy', () => (doc.kind === 'code' ? codeCommand('copy') : doc.kind === 'pdf' ? pdfView.copy() : (editor.focus(), document.execCommand('copy'))), { shortcut: 'Mod+C' }),
    paste: cmd(t('Paste'), 'paste', () => pasteFromClipboard(), { shortcut: 'Mod+V' }),
    selectAll: cmd(t('Select all'), 'selectall', () => (doc.kind === 'code' ? codeCommand('selectAll') : doc.kind === 'pdf' ? pdfView.selectAll()
      : (editor.focus(), document.execCommand('selectAll'))), { shortcut: 'Mod+A' }),

    bold: cmd(t('Bold'), 'bold', edit('bold'), { checked: state('bold'), shortcut: 'Mod+B' }),
    italic: cmd(t('Italic'), 'italic', edit('italic'), { checked: state('italic'), shortcut: 'Mod+I' }),
    underline: cmd(t('Underline'), 'underline', () => toggleLine('underline'), { checked: state('underline'), shortcut: 'Mod+U' }),
    strike: cmd(t('Strikethrough'), 'strike', () => toggleLine('strikeThrough'), { checked: state('strikeThrough') }),
    subscript: cmd(t('Subscript'), 'subscript', edit('subscript'), { checked: state('subscript') }),
    superscript: cmd(t('Superscript'), 'superscript', edit('superscript'), { checked: state('superscript') }),
    smallCaps: cmd(t('Small caps'), 'smallcaps', () => toggleInline('font-variant-caps', 'small-caps', 'normal'),
      { checked: () => currentStyle()?.fontVariantCaps === 'small-caps' }),
    kerning: cmd(t('Kerning'), 'kerning', () => toggleInline('font-kerning', 'none', 'auto', true),
      { checked: () => currentStyle()?.fontKerning !== 'none' }),
    spacing: cmd(t('Character spacing...'), 'spacing', () => characterSpacing()),
    fontDialog: cmd(t('Font...'), 'fontdialog', () => openFontDialog(), { shortcut: 'Mod+D' }),
    textEffects: cmd(t('Text effects'), 'texteffects', () => openFontDialog()),
    paragraphDialog: cmd(t('Paragraph...'), 'paragraph', () => openParagraphDialog()),
    showMarks: cmd(t('Show/Hide formatting marks'), 'pilcrow', () => toggleMarks(), { checked: () => editor.root.classList.contains('ws-show-marks') }),
    dropCap: cmd(t('Drop Cap...'), 'dropcap', () => openDropCap(), { enabled: () => doc.kind === 'rich' }),
    pageBorders: cmd(t('Page Borders...'), 'pageborders', () => openPageBorders()),
    watermarkCustom: cmd(t('Custom Watermark...'), 'watermark', () => openWatermark()),
    sort: cmd(t('Sort...'), 'sort', () => sortCommand()),
    growFont: cmd(t('Grow Font'), 'growfont', () => { editor.stepFontSize(true); syncRibbon(); }, { shortcut: 'Mod+Shift+>' }),
    shrinkFont: cmd(t('Shrink Font'), 'shrinkfont', () => { editor.stepFontSize(false); syncRibbon(); }, { shortcut: 'Mod+Shift+<' }),
    changeCase: cmd(t('Change Case'), 'changecase', () => { editor.changeCase('cycle'); syncRibbon(); }, { shortcut: 'Shift+F3' }),
    clearFormat: cmd(t('Clear Formatting'), 'clearformat', () => { editor.clearCharacterFormat(); syncRibbon(); }, { shortcut: 'Mod+Space' }),
    textColor: cmd(t('Font color'), 'textcolor', () => editor.setInlineStyle('color', lastTextColor)),
    highlight: cmd(t('Highlight'), 'highlight', () => editor.setInlineStyle('background-color', lastHighlight)),

    alignLeft: cmd(t('Align left'), 'alignleft', align('left'), { checked: isAlign('left'), shortcut: 'Mod+L' }),
    alignCenter: cmd(t('Center'), 'aligncenter', align('center'), { checked: isAlign('center'), shortcut: 'Mod+E' }),
    alignRight: cmd(t('Align right'), 'alignright', align('right'), { checked: isAlign('right'), shortcut: 'Mod+R' }),
    alignJustify: cmd(t('Justify'), 'alignjustify', align('justify'), { checked: isAlign('justify'), shortcut: 'Mod+J' }),
    bullets: cmd(t('Bulleted list'), 'bullets', edit('insertUnorderedList'), { checked: state('insertUnorderedList') }),
    numbers: cmd(t('Numbered list'), 'numbers', edit('insertOrderedList'), { checked: state('insertOrderedList') }),
    moveItemUp: cmd(t('Move item up'), 'moveup', () => moveItem(true), { shortcut: 'Alt+Shift+ArrowUp' }),
    moveItemDown: cmd(t('Move item down'), 'movedown', () => moveItem(false), { shortcut: 'Alt+Shift+ArrowDown' }),
    unnumberedEntry: cmd(t('Unnumbered entry'), 'unnumbered', () => unnumberedEntry()),
    indentMore: cmd(t('Increase indent'), 'indentmore', () => editor.indent(1)),
    indentLess: cmd(t('Decrease indent'), 'indentless', () => editor.indent(-1)),

    viewRead: cmd(t('Read'), 'read', () => setView('read'), { checked: () => view.mode === 'read' }),
    viewPrint: cmd(t('Print layout'), 'print', () => setView('print'), { checked: () => view.mode === 'print' }),
    viewWeb: cmd(t('Web layout'), 'web', () => setView('web'), { checked: () => view.mode === 'web' }),
    viewOutline: cmd(t('Outline view'), 'outline', () => setView('outline'), { checked: () => view.mode === 'outline' }),
    zoomIn: cmd(t('Zoom in'), 'zoomin', () => stepZoom(1), { shortcut: 'Mod+Plus' }),
    zoomOut: cmd(t('Zoom out'), 'zoomout', () => stepZoom(-1), { shortcut: 'Mod+Minus' }),
    zoomReset: cmd(t('100 %'), 'zoom', () => setZoom(1)),
    fitWidth: cmd(t('Page width'), 'fitwidth', () => fitWidth()),

    // PDF view
    pdfSelect: cmd(t('Select'), 'pointer', () => pdfView.setTool('select'), { checked: () => pdfView.tool === 'select', tip: t('Select text and follow links') }),
    pdfEditText: cmd(t('Edit text'), 'textedit', () => pdfView.setTool('editText'), { checked: () => pdfView.tool === 'editText', tip: t('Click on a line of text to change it') }),
    pdfAddText: cmd(t('Add text'), 'textadd', () => pdfView.setTool('addText'), { checked: () => pdfView.tool === 'addText', tip: t('Click on the page where the text should start') }),
    pdfDeleteText: cmd(t('Delete text'), 'textdelete', () => pdfAction(() => pdfView.deleteSelection()), { enabled: () => !!pdfView.selectedText() }),
    pdfHighlight: cmd(t('Highlight'), 'highlight', () => pdfMarkup('highlight'), { checked: () => pdfView.tool === 'highlight' }),
    pdfUnderline: cmd(t('Underline'), 'underline', () => pdfMarkup('underline'), { checked: () => pdfView.tool === 'underline' }),
    pdfStrike: cmd(t('Strikethrough'), 'strike', () => pdfMarkup('strikeout'), { checked: () => pdfView.tool === 'strikeout' }),
    pdfNote: cmd(t('Note'), 'note', () => pdfView.setTool('note'), { checked: () => pdfView.tool === 'note', tip: t('Click on the page where the note should be') }),
    pdfEraser: cmd(t('Remove annotation'), 'eraser', () => pdfView.setTool('eraser'), { checked: () => pdfView.tool === 'eraser', tip: t('Click on a highlight, note or other annotation to remove it') }),
    pdfImageTool: cmd(t('Move pictures'), 'imagemove', () => pdfView.setTool('image'), { checked: () => pdfView.tool === 'image', tip: t('Drag a picture to move it, its corner to scale it') }),
    pdfInsertImage: cmd(t('Insert image...'), 'image', () => pdfInsertImage()),
    pdfDeleteImage: cmd(t('Remove picture'), 'imagedelete', () => pdfAction(() => pdfView.removeImage()), { enabled: () => !!pdfView.imageSelection }),
    pdfRotateLeft: cmd(t('Rotate left'), 'rotateleft', () => pdfAction(() => pdfView.rotate(-90))),
    pdfRotateRight: cmd(t('Rotate right'), 'rotateright', () => pdfAction(() => pdfView.rotate(90))),
    pdfInsertPage: cmd(t('Insert page'), 'pageinsert', () => pdfAction(() => pdfView.insertPage())),
    pdfDeletePage: cmd(t('Delete page'), 'pagedelete', () => pdfDeletePage(), { enabled: () => (pdfView.info?.pages.length || 0) > 1 }),
    pdfPageUp: cmd(t('Move page up'), 'pageup', () => pdfAction(() => pdfView.movePage(-1)), { enabled: () => pdfView.currentPage() > 0 }),
    pdfPageDown: cmd(t('Move page down'), 'pagedown', () => pdfAction(() => pdfView.movePage(1)),
      { enabled: () => pdfView.currentPage() < (pdfView.info?.pages.length || 0) - 1 }),
    pdfForm: cmd(t('Fill in form'), 'form', () => pdfView.setFormMode(!pdfView.formMode), { checked: () => pdfView.formMode, enabled: () => !!pdfView.info?.hasForm }),
    pdfProperties: cmd(t('Properties...'), 'properties', () => pdfAction(() => pdfView.properties())),
    properties: cmd(t('Properties...'), 'properties', () => documentProperties()),
    pdfOutline: cmd(t('Bookmarks'), 'outline', () => togglePdfOutline(), { checked: () => !document.getElementById('outline-pane').hidden }),
    pdfToText: cmd(t('Edit as text'), 'totext', () => pdfToText(), { tip: t('Converts the PDF file into a text document') }),
    pdfCheck: cmd(t('PDF/A check'), 'pdfacheck', () => pdfCheck(), { tip: t('Checks whether the file meets the PDF/A requirements') }),
    find: cmd(t('Find'), 'find', () => showFind(false), { shortcut: 'Mod+F' }),
    replace: cmd(t('Replace'), 'find', () => showFind(true), { shortcut: 'Mod+H' }),

    pageBreak: cmd(t('Page break'), 'pagebreak', () => editor.insertPageBreak(), { shortcut: 'Mod+Enter' }),
    table: cmd(t('Insert table...'), 'table', () => insertTable()),
    image: cmd(t('Insert image...'), 'image', () => insertImage()),
    shape: cmd(t('Shape...'), 'shape', () => insertShape()),
    textBox: cmd(t('Text box'), 'textbox', () => insertTextBox()),
    equation: cmd(t('Equation...'), 'equation', () => editEquation(), { shortcut: 'Alt+Plus' }),
    textBoxProperties: cmd(t('Text box properties...'), 'textbox', () => editTextBox(), { enabled: () => !!currentTextBox() }),
    media: cmd(t('Audio or video...'), 'media', () => insertMedia(), { tip: t('Insert audio or video') }),
    onlineVideo: cmd(t('Online video...'), 'onlinevideo', () => insertOnlineVideo(), {
      tip: t('Inserts a video from YouTube, Vimeo or another website'),
    }),
    recordAudio: cmd(t('Record audio...'), 'recordaudio', () => recordAudio(), { tip: t('Records audio with the microphone') }),
    playMedia: cmd(t('Play'), 'play', () => playMedia(editor.currentImage()), {
      enabled: () => isMediaPicture(editor.currentImage()),
    }),
    playbackOptions: cmd(t('Playback options...'), 'trim', () => editPlayback(), {
      tip: t('Start and end (trim), repeat, volume'), enabled: () => !!mediaItemOf(editor.currentImage()),
    }),
    mediaLoop: cmd(t('Loop'), 'loop', () => toggleMediaOption('loop'), {
      tip: t('Plays the media again and again'), enabled: () => !!mediaItemOf(editor.currentImage()),
      checked: () => mediaOptions(editor.currentImage()).loop === 'loop',
    }),
    mediaAlternate: cmd(t('Back and forth'), 'backforth', () => toggleMediaOption('alternate'), {
      tip: t('Plays the video forwards and backwards'), enabled: () => !!mediaItemOf(editor.currentImage())?.video,
      checked: () => mediaOptions(editor.currentImage()).loop === 'alternate',
    }),
    mediaMute: cmd(t('Mute'), 'mute', () => toggleMediaOption('muted'), {
      enabled: () => !!mediaItemOf(editor.currentImage()), checked: () => mediaOptions(editor.currentImage()).muted,
    }),
    posterFrame: cmd(t('Poster frame...'), 'posterframe', () => choosePosterFrame(), {
      tip: t('Chooses the picture that the document shows for the video'),
      enabled: () => { const img = editor.currentImage(); return !!(mediaItemOf(img)?.video || img?.dataset.mediaUrl); },
    }),
    replaceMedia: cmd(t('Replace media...'), 'changepicture', () => replaceMedia(), {
      tip: t('Replaces the audio or video file and keeps the size of its picture'), enabled: () => !!mediaItemOf(editor.currentImage()),
    }),
    saveMedia: cmd(t('Save media as...'), 'savepicture', () => saveMediaAs(), { enabled: () => !!mediaItemOf(editor.currentImage()) }),
    openOnline: cmd(t('Open in browser'), 'web', () => openOnlineVideo(editor.currentImage()), {
      enabled: () => !!editor.currentImage()?.dataset.mediaUrl,
    }),
    link: cmd(t('Link...'), 'web', () => insertLink(), { shortcut: 'Mod+K' }),
    header: cmd(t('Header'), 'header', () => editHeaderFooter('header')),
    footer: cmd(t('Footer'), 'footer', () => editHeaderFooter('footer')),
    pageNumber: cmd(t('Page number'), 'pagenumber', () => pageNumberMenu()),
    hfOptions: cmd(t('Options...'), 'settings', () => headerFooterOptions()),
    toc: cmd(t('Table of contents'), 'toc', () => insertToc()),
    sources: cmd(t('Manage sources'), 'sources', () => manageSources(), { tip: t('Add, edit, import and export the sources of this document') }),
    citation: cmd(t('Insert citation'), 'citation', () => insertCitation(), { tip: t('Cites one or more sources at the cursor') }),
    bibliography: cmd(t('Bibliography'), 'bibliography', () => insertBibliography(), { tip: t('Inserts the list of the cited sources') }),
    updateBibliography: cmd(t('Update citations'), 'updatefields', () => refreshCitations(true)),
    footnote: cmd(t('Footnote'), 'footnote', () => insertNote('foot'), { shortcut: 'Mod+Alt+F' }),
    endnote: cmd(t('Endnote'), 'endnote', () => insertNote('end'), { shortcut: 'Mod+Alt+D' }),
    noteOptions: cmd(t('Footnote and Endnote...'), 'noteoptions', () => noteOptions()),
    showNotes: cmd(t('Show notes'), 'footnote', () => showNotes()),

    pageSetup: cmd(t('Page setup...'), 'pagesetup', () => pageSetup()),
    portrait: cmd(t('Portrait'), 'portrait', () => setOrientation('portrait'), { checked: () => view.page.orientation === 'portrait' }),
    landscape: cmd(t('Landscape'), 'landscape', () => setOrientation('landscape'), { checked: () => view.page.orientation === 'landscape' }),

    rowAbove: cmd(t('Row above'), 'rowabove', tableCmd((c) => tables.insertRow(c, false))),
    rowBelow: cmd(t('Row below'), 'rowbelow', tableCmd((c) => {
      const next = tables.insertRow(c, true);
      if (next) placeCaret(next, true);
    })),
    columnLeft: cmd(t('Column left'), 'colleft', tableCmd((c) => tables.insertColumn(c, false))),
    columnRight: cmd(t('Column right'), 'colright', tableCmd((c) => tables.insertColumn(c, true))),
    deleteRow: cmd(t('Delete row'), 'deleterow', tableCmd((c) => tables.deleteRow(c))),
    deleteColumn: cmd(t('Delete column'), 'deletecol', tableCmd((c) => tables.deleteColumn(c))),
    merge: cmd(t('Merge cells'), 'merge', () => mergeCells()),
    split: cmd(t('Split cell'), 'split', tableCmd((c) => tables.splitCell(c))),
    columnWidth: cmd(t('Column width...'), 'colwidth', () => columnWidth()),
    rowHeight: cmd(t('Row height...'), 'rowheight', () => rowHeight()),
    cellColor: cmd(t('Cell color...'), 'cellcolor', () => cellColor()),
    borderColor: cmd(t('Border color...'), 'bordercolor', () => borderColor()),
    borderWidth: cmd(t('Border width...'), 'borderwidth', () => borderWidth()),
    alignTop: cmd(t('Align top'), 'valigntop', tableCmd((c) => tables.setCellStyle(selectedCells(c), { 'vertical-align': 'top' }))),
    alignMiddle: cmd(t('Align center vertically'), 'valignmiddle', tableCmd((c) => tables.setCellStyle(selectedCells(c), { 'vertical-align': 'middle' }))),
    alignBottom: cmd(t('Align bottom'), 'valignbottom', tableCmd((c) => tables.setCellStyle(selectedCells(c), { 'vertical-align': 'bottom' }))),
    // Word's Text Direction: horizontal → top to bottom → bottom to top
    textDirection: cmd(t('Text direction'), 'textdirection', tableCmd((c) => {
      const next = { '': 'down', down: 'up', up: '' }[c.dataset.textDir || ''] ?? '';
      for (const cell of selectedCells(c)) {
        if (next) cell.dataset.textDir = next;
        else delete cell.dataset.textDir;
      }
    }), { tip: t('Turns the text of the cells: top to bottom, bottom to top or horizontal') }),
    repeatHeader: cmd(t('Repeat header rows'), 'headerrow', tableCmd((c) => tables.toggleHeaderRows(c)), {
      tip: t('Repeats the rows from the top of the table to the row of the cursor at the top of every page'),
      checked: () => !!editor.currentCell()?.closest('table')?.tHead,
    }),
    exportTable: cmd(t('Export table...'), 'exporttable', () => exportTable()),
    tableProperties: cmd(t('Table properties...'), 'tableproperties', () => tablePropertiesCommand(), {
      tip: t('Alignment, indent, width, cell margins and page breaks of the table'),
    }),
    distributeRows: cmd(t('Distribute rows'), 'distributerows', tableCmd((c) => tables.distributeRows(c.closest('table')))),
    distributeColumns: cmd(t('Distribute columns'), 'distributecols', tableCmd((c) => tables.distributeColumns(c.closest('table')))),
    splitTable: cmd(t('Split table'), 'splittable', () => splitTableCommand(), { tip: t('Splits the table above the row of the cursor') }),
    deleteTable: cmd(t('Delete table'), 'deletetable', () => deleteTableCommand()),
    textToTable: cmd(t('Convert text to table...'), 'texttotable', () => convertTextToTable(), { enabled: () => doc.kind === 'rich' }),
    tableToText: cmd(t('Convert to text...'), 'tabletotext', () => convertTableToText()),
    formula: cmd(t('Formula...'), 'formula', () => insertFormula(), {
      tip: t('Calculates sums and other values from the cells of the table'),
    }),
    updateFields: cmd(t('Update fields'), 'updatefields', () => updateAllFields(), {
      tip: t('Updates formulas, caption numbers and tables of figures'), shortcut: 'F9',
    }),
    caption: cmd(t('Insert caption...'), 'caption', () => insertCaption(), {
      tip: t('Adds a numbered caption to a table, picture or equation'), enabled: () => doc.kind === 'rich',
    }),
    tableOfFigures: cmd(t('Insert table of figures...'), 'tableoffigures', () => insertTableOfFigures(), { enabled: () => doc.kind === 'rich' }),

    rotateLeft: cmd(t('Rotate left'), 'rotateleft', imageCmd((img) => images.rotate(img, false))),
    rotateRight: cmd(t('Rotate right'), 'rotateright', imageCmd((img) => images.rotate(img, true))),
    flipH: cmd(t('Flip horizontally'), 'fliph', imageCmd((img) => images.flip(img, true))),
    flipV: cmd(t('Flip vertically'), 'flipv', imageCmd((img) => images.flip(img, false))),
    crop: cmd(t('Crop image...'), 'crop', imageCmd(async (img) => {
      const result = await cropDialog();
      if (result) await images.crop(img, result);
    })),
    imageSize: cmd(t('Size...'), 'pagesize', () => pictureSize(), { tip: t('Height, width and scale of the picture') }),
    altText: cmd(t('Alt text...'), 'alttext', () => pictureAltText(), {
      tip: t('Describes the picture for people who cannot see it (screen readers, HTML, EPUB, PDF)'),
    }),
    compressPictures: cmd(t('Compress pictures...'), 'compress', () => compressPictures(), {
      tip: t('Reduces the resolution of pictures to make the document smaller'),
    }),
    resetPicture: cmd(t('Reset picture'), 'resetpicture', imageCmd((img) => { images.resetPicture(img); }), {
      tip: t('Discards the changes to the picture made in this session'),
      enabled: () => { const img = editor.currentImage(); return !!img && images.hasOriginal(img); },
    }),
    changePicture: cmd(t('Change picture...'), 'changepicture', () => changePictureFile(), {
      tip: t('Replaces the picture and keeps its size and format'),
    }),
    savePicture: cmd(t('Save as picture...'), 'savepicture', () => savePictureAs()),
    removeBackground: cmd(t('Remove background'), 'removebackground', () => changePicture(async (img) => {
      if (!(await images.removeBackground(img))) toast(t('No plain background found at the edges of the picture.'));
    }), { tip: t('Makes the plain background around the subject transparent') }),

    readAloud: cmd(t('Read aloud'), 'readaloud', () => readAloud(), {
      tip: t('Reads the selected text, or the text from the cursor on, aloud'), shortcut: 'Mod+Alt+Space',
      checked: () => !!window.speechSynthesis?.speaking || nativeSpeaking,
    }),
    dictate: cmd(t('Dictate'), 'dictate', () => dictate(), {
      tip: t('Types what you say with the dictation of the system'), shortcut: 'Mod+Alt+V',
      checked: () => dictating,
    }),
    spelling: cmd(t('Spelling and grammar'), 'spelling', () => toggleSpelling(), {
      tip: t('Marks spelling (red) and grammar (blue) issues while you type'), checked: () => spellingOn(),
    }),
    wordCount: cmd(t('Word count'), 'properties', () => wordCount()),
    thesaurus: cmd(t('Thesaurus'), 'thesaurus', () => openThesaurus(), {
      tip: t('Suggests other words with a similar meaning'), shortcut: 'Shift+F7',
      enabled: () => doc.kind === 'rich', checked: () => !!thesaurusPane?.visible,
    }),
    textLanguage: cmd(t('Language'), 'language', () => languageDialog(), {
      tip: t('Sets the language of the selected text for spelling, grammar and the thesaurus'), enabled: () => doc.kind === 'rich',
    }),
    newComment: cmd(t('New comment'), 'comment', () => newComment(), {
      tip: t('Adds a comment to the selected text'), shortcut: 'Mod+Alt+M',
    }),
    deleteComment: cmd(t('Delete comment'), 'commentdelete', () => {
      if (commentsPane.active) commentsPane.delete(commentsPane.active);
    }, { enabled: () => !!commentsPane.active }),
    prevComment: cmd(t('Previous comment'), 'commentprev', () => stepComment(-1)),
    nextComment: cmd(t('Next comment'), 'commentnext', () => stepComment(1)),
    showComments: cmd(t('Show comments'), 'comments', () => showComments(!commentsPane.visible), {
      checked: () => commentsPane.visible,
    }),
    trackChanges: cmd(t('Track changes'), 'trackchanges', () => setTrackChanges(!editor.trackChanges), {
      checked: () => editor.trackChanges, shortcut: 'Mod+Shift+E', tip: t('Marks insertions and deletions so that they can be accepted or rejected'),
    }),
    showMarkup: cmd(t('Show markup'), 'markup', () => showMarkup(!markupVisible()), { checked: () => markupVisible() }),
    acceptChange: cmd(t('Accept'), 'accept', () => reviewChanges(revisionsAt(), accept)),
    rejectChange: cmd(t('Reject'), 'reject', () => reviewChanges(revisionsAt(), reject)),
    acceptAll: cmd(t('Accept all changes'), 'accept', () => reviewChanges(revisions(editor.root), accept)),
    rejectAll: cmd(t('Reject all changes'), 'reject', () => reviewChanges(revisions(editor.root), reject)),
    prevChange: cmd(t('Previous change'), 'changeprev', () => stepChange(-1)),
    nextChange: cmd(t('Next change'), 'changenext', () => stepChange(1)),
  };
}

function currentStyle() {
  return editor.styleAtCursor()?.style || null;
}

function toggleInline(property, on, off, inverted = false) {
  const style = currentStyle();
  const value = style?.getPropertyValue(property);
  const active = inverted ? value !== on : value === on || (property === 'font-variant-caps' && style?.fontVariantCaps === on);
  editor.setInlineStyle(property, inverted ? (active ? on : off) : (active ? off : on));
}

// ---------------------------------------------------------------------------
// Ribbon
// ---------------------------------------------------------------------------

let fontBox;
let sizeBox;
let lineSpacingBox;
let styleGallery;
let spaceBeforeBox;
let spaceAfterBox;

function buildRibbon() {
  ribbon = new Ribbon(document.getElementById('ribbon'), commands);
  const fileButton = el('button', {
    type: 'button', class: 'ribbon-tab file-tab', onclick: () => showBackstage(true),
  }, t('File'));
  ribbon.tabRow.firstChild.append(fileButton);

  // font and size: combo boxes with the whole list (combobox.js)
  fontBox = new ComboBox({
    className: 'rb-font', title: t('Font'), items: () => fonts, fontRows: true, listWidth: 240,
    commit: (name) => {
      const family = name.trim();
      if (family) editor.setInlineStyle('font-family', quoteFamily(family));
      editor.focus();
      syncRibbon();
    },
  });
  sizeBox = new ComboBox({
    className: 'rb-size', title: t('Size'), inputmode: 'decimal', listWidth: 72,
    items: () => [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72].map(sizeText),
    commit: (text) => {
      const n = parseFloat(String(text).replace(',', '.'));
      if (Number.isFinite(n) && n >= 1 && n <= 1638) editor.setInlineStyle('font-size', `${Math.round(n * 2) / 2}pt`);
      editor.focus();
      syncRibbon();
    },
  });
  lineSpacingBox = el('select', { class: 'rb-linespacing', title: t('Line spacing'), onchange: () => {
    const pct = Number(lineSpacingBox.value);
    editor.setBlockStyle({ 'line-height': String(Math.round(pct * SINGLE_LINE) / 100) });
    editor.focus();
  } }, [100, 115, 150, 200, 250, 300].map((p) => el('option', { value: p }, `${p} %`)));
  const lineSpacingIcon = el('span', { class: 'rb-inline-icon', title: t('Line spacing') }, icon('linespacing', 16));

  const multiLevel = {
    menu: () => multiLevelMenu(),
    icon: 'multilevel', label: t('Multilevel list'), large: false,
  };

  styleGallery = el('div', { class: 'style-gallery' });
  fillStyleGallery();
  const moreStyles = el('button', { type: 'button', class: 'rb-button rb-small style-more', title: t('More styles'),
    onmousedown: (e) => e.preventDefault(), onclick: () => popupMenu(moreStyles, styleMenu()) }, icon('chevrondown', 16));

  // Change Case (Aa) as in Word: a button with a menu
  const caseButton = el('button', {
    type: 'button', class: 'rb-button rb-small rb-menu rb-case', title: t('Change Case'), 'aria-label': t('Change Case'),
    onmousedown: (e) => e.preventDefault(),
    onclick: () => popupMenu(caseButton, [
      ['sentence', t('Sentence case.')], ['lower', t('lowercase')], ['upper', t('UPPERCASE')],
      ['title', t('Capitalize Each Word')], ['toggle', t('tOGGLE cASE')],
    ].map(([how, label]) => ({ label, run: () => { editor.changeCase(how); syncRibbon(); } }))),
  }, icon('changecase', 16), el('span', { class: 'rb-arrow' }, '▾'));
  textColorButton = ribbon.colorButton('textColor', (anchor) => chooseTextColor(anchor));
  textColorButton.setColor(lastTextColor);
  highlightButton = ribbon.colorButton('highlight', (anchor) => chooseHighlight(anchor));
  highlightButton.setColor(lastHighlight);
  ribbon.addTab('home', t('Home'), [
    { label: t('Undo'), items: [{ rows: [['undo'], ['redo']] }] },
    { label: t('Clipboard'), items: [ribbon.largeSplitButton('paste', () => pasteMenu()), { small: ['cut', 'copy', 'selectAll'] }] },
    { label: t('Font'), items: [{ rows: [[fontBox.element, sizeBox.element, 'growFont', 'shrinkFont', caseButton, 'clearFormat', 'spacing', 'fontDialog'],
      ['bold', 'italic', ribbon.splitButton('underline', () => lineMenu('underline')), ribbon.splitButton('strike', () => lineMenu('strikeThrough')), 'subscript', 'superscript', 'smallCaps', 'kerning', 'textEffects', textColorButton.node, highlightButton.node]] }] },
    { label: t('Paragraph'), items: [{ rows: [[ribbon.splitButton('bullets', () => bulletMenu()), ribbon.splitButton('numbers', () => numberMenu()), ribbon.item(multiLevel), 'indentLess', 'indentMore', lineSpacingIcon, lineSpacingBox],
      ['alignLeft', 'alignCenter', 'alignRight', 'alignJustify', 'sort', 'showMarks', ribbon.item({ menu: () => bordersMenu(), icon: 'borders', label: t('Borders'), large: false }), 'paragraphDialog']] }] },
    { label: t('Styles'), items: [styleGallery, moreStyles] },
    { label: t('Edit'), items: [{ small: ['find', 'replace'] }] },
  ]);

  ribbon.addTab('insert', t('Insert'), [
    { label: t('Pages'), items: ['pageBreak'] },
    { label: t('Tables'), items: ['table', { small: ['textToTable'] }] },
    { label: t('Illustrations'), items: ['image', 'shape', ribbon.largeSplitButton('media', () => [
      { label: t('Audio or video from file...'), icon: 'media', run: () => insertMedia() },
      { label: t('Online video...'), icon: 'onlinevideo', run: () => insertOnlineVideo() },
      { label: t('Record audio...'), icon: 'recordaudio', run: () => recordAudio() },
    ])] },
    { label: t('Text'), items: ['textBox', 'dropCap'] },
    { label: t('Symbols'), items: ['equation'] },
    { label: t('Links'), items: ['link'] },
    { label: t('Header and footer'), items: ['header', 'footer', 'pageNumber', { small: ['hfOptions'] }] },
  ]);

  ribbon.addTab('design', t('Design'), [
    { label: t('Page background'), items: [
      { menu: () => watermarkMenu(), icon: 'watermark', label: t('Watermark') },
      { menu: (anchor) => choosePageColor(anchor), icon: 'pagecolor', label: t('Page Color'), direct: true },
      'pageBorders',
    ] },
  ]);

  ribbon.addTab('references', t('References'), [
    { label: t('Table of contents'), items: ['toc', { small: ['updateFields'] }] },
    { label: t('Footnotes'), items: ['footnote', 'endnote', { small: [
      ribbon.item({ menu: () => nextNoteMenu(), icon: 'nextnote', label: t('Next footnote'), large: false }),
      'showNotes'] }, { small: [
      ribbon.item({ menu: () => convertNotesMenu(), icon: 'convertnotes', label: t('Convert notes'), large: false }),
      'noteOptions'] }] },
    { label: t('Citations and bibliography'), items: ['citation', 'sources', 'bibliography', { small: ['updateBibliography'] }] },
    { label: t('Captions'), items: ['caption', { small: ['tableOfFigures'] }] },
  ]);

  spaceBeforeBox = el('input', { type: 'number', class: 'rb-spacing', min: 0, max: 500, step: 1, title: t('Space before'),
    onchange: () => editor.setBlockStyle({ 'margin-top': `${Number(spaceBeforeBox.value) || 0}pt` }) });
  spaceAfterBox = el('input', { type: 'number', class: 'rb-spacing', min: 0, max: 500, step: 1, title: t('Space after'),
    onchange: () => editor.setBlockStyle({ 'margin-bottom': `${Number(spaceAfterBox.value) || 0}pt` }) });
  const marginPresets = [
    [t('Margins: Normal'), { left: 25, top: 25, right: 25, bottom: 20 }],
    [t('Margins: Narrow'), { left: 12.7, top: 12.7, right: 12.7, bottom: 12.7 }],
    [t('Margins: Medium'), { left: 19.1, top: 25.4, right: 19.1, bottom: 25.4 }],
    [t('Margins: Wide'), { left: 50.8, top: 25.4, right: 50.8, bottom: 25.4 }],
  ];
  ribbon.addTab('layout', t('Layout'), [
    { label: t('Page setup'), items: [
      { menu: () => [...marginPresets.map(([label, margins]) => ({ label, run: () => setPage({ margins }) })),
        { separator: true }, { label: t('Margins: Custom...'), run: () => pageSetup() }], icon: 'margins', label: t('Margins') },
      { menu: () => [
        { label: t('Portrait'), icon: 'portrait', checked: view.page.orientation === 'portrait', run: () => setOrientation('portrait') },
        { label: t('Landscape'), icon: 'landscape', checked: view.page.orientation === 'landscape', run: () => setOrientation('landscape') },
      ], icon: 'portrait', label: t('Orientation') },
      { menu: () => [...Object.keys(PAPER_SIZES).map((k) => ({
        label: k === 'Letter' ? t('US Letter') : k === 'Legal' ? 'US Legal' : t(`DIN ${k}`), checked: view.page.size === k,
        run: () => setPage({ size: k }),
      })), { separator: true }, { label: t('Custom...'), run: () => pageSetup() }], icon: 'pagesize', label: t('Size') },
      { menu: () => {
        const current = currentColumns();
        const same = (def) => def.count === current.count && def.widths.every((w, i) => Math.abs(w - current.widths[i]) < 0.1);
        return [
          [t('One'), equalColumns(1)], [t('Two'), equalColumns(2)], [t('Three'), equalColumns(3)], [t('Four'), equalColumns(4)],
          [t('Left'), narrowColumns('left')], [t('Right'), narrowColumns('right')],
        ].map(([label, def]) => ({ label, checked: same(def), run: () => setColumns(def, 'section') }))
          .concat([{ separator: true }, { label: t('More columns...'), run: () => moreColumns() }]);
      }, icon: 'columns', label: t('Columns') },
      'pageSetup',
      { menu: () => [
        { label: t('None'), checked: !view.page.hyphenate, run: () => setHyphenation(false) },
        { label: t('Automatic'), checked: !!view.page.hyphenate, run: () => setHyphenation(true) },
      ], icon: 'hyphenation', label: t('Hyphenation') },
    ] },
    { label: t('Paragraph'), items: [{ rows: [
      [el('span', { class: 'rb-inline-icon', title: t('Space before') }, icon('spacebefore', 16)), spaceBeforeBox, el('span', { class: 'rb-unit' }, 'pt')],
      [el('span', { class: 'rb-inline-icon', title: t('Space after') }, icon('spaceafter', 16)), spaceAfterBox, el('span', { class: 'rb-unit' }, 'pt')],
    ] }, 'paragraphDialog'] },
  ]);

  ribbon.addTab('review', t('Review'), [
    { label: t('Proofing'), items: ['spelling', 'thesaurus', 'wordCount'] },
    { label: t('Language'), items: ['textLanguage'] },
    { label: t('Comments'), items: ['newComment', { small: ['deleteComment', 'prevComment', 'nextComment'] }, 'showComments'] },
    { label: t('Tracking'), items: ['trackChanges', 'showMarkup'] },
    { label: t('Changes'), items: ['acceptChange', 'rejectChange', { small: ['prevChange', 'nextChange', 'acceptAll'] }, { small: ['rejectAll'] }] },
    { label: t('Speech'), items: ['readAloud', 'dictate'] },
  ]);

  ribbon.addTab('view', t('View'), [
    { label: t('Views'), items: ['viewRead', 'viewPrint', 'viewWeb', 'viewOutline'] },
    { label: t('Zoom'), items: ['zoomReset', { small: ['zoomIn', 'zoomOut', 'fitWidth'] }] },
  ]);

  ribbon.addTab('pdf', 'PDF', [
    { label: t('Tools'), items: ['pdfSelect', { small: ['pdfEditText', 'pdfAddText', 'pdfDeleteText'] }] },
    { label: t('Annotations'), items: ['pdfHighlight', { small: ['pdfUnderline', 'pdfStrike', 'pdfNote'] }, 'pdfEraser'] },
    { label: t('Pictures'), items: ['pdfInsertImage', { small: ['pdfImageTool', 'pdfDeleteImage'] }] },
    { label: t('Pages'), items: [{ small: ['pdfRotateLeft', 'pdfRotateRight', 'pdfInsertPage'] }, { small: ['pdfDeletePage', 'pdfPageUp', 'pdfPageDown'] }] },
    { label: t('Document'), items: ['pdfForm', 'pdfOutline', 'pdfProperties', 'pdfCheck', 'pdfToText'] },
  ]);

  ribbon.addTab('table', t('Table'), [
    { label: t('Table'), items: ['tableProperties', { small: ['splitTable', 'deleteTable'] }] },
    { label: t('Table styles'), items: [
      ribbon.item({ menu: (node) => tableStylesMenu(node), direct: true, icon: 'tablestyles', label: t('Table styles') })] },
    { label: t('Rows and columns'), items: ['rowAbove', { small: ['rowBelow', 'columnLeft', 'columnRight'] }, { small: ['deleteRow', 'deleteColumn'] }] },
    { label: t('Merge'), items: [{ small: ['merge', 'split'] }] },
    { label: t('Cell size'), items: [{ small: ['columnWidth', 'rowHeight',
      ribbon.item({ menu: () => autoFitMenu(), icon: 'autofit', label: t('AutoFit'), large: false })] }] },
    { label: t('Borders and shading'), items: [{ small: ['cellColor',
      ribbon.item({ menu: () => cellBordersMenu(), icon: 'borders', label: t('Borders'), large: false }), 'borderColor'] }, { small: ['borderWidth'] }] },
    { label: t('Alignment'), items: [{ small: ['alignTop', 'alignMiddle', 'alignBottom'] }, 'textDirection', 'repeatHeader'] },
    { label: t('Data'), items: ['sort', { small: ['formula', 'tableToText', 'exportTable'] }] },
  ], { contextual: true });

  ribbon.addTab('picture', t('Picture'), [
    { label: t('Adjust'), items: [
      ribbon.item({ menu: () => correctionsMenu(), icon: 'corrections', label: t('Corrections') }),
      ribbon.item({ menu: () => pictureColorMenu(), icon: 'picturecolor', label: t('Color') }),
      ribbon.item({ menu: () => artisticEffectsMenu(), icon: 'artisticeffects', label: t('Artistic effects') }),
      { small: [ribbon.item({ menu: () => transparencyMenu(), icon: 'transparency', label: t('Transparency'), large: false }),
        'changePicture', 'resetPicture'] }, { small: ['removeBackground', 'savePicture'] }] },
    { label: t('Picture styles'), items: [
      ribbon.item({ menu: (node) => pictureStylesMenu(node), direct: true, icon: 'picturestyles', label: t('Picture styles') }),
      ribbon.item({ menu: () => pictureEffectsMenu(), icon: 'pictureeffects', label: t('Picture effects') })] },
    { label: t('Arrange'), items: [
      { menu: () => [
        ['inline', t('In line with text'), 'wrapinline'], ['left', t('Left, text on the right'), 'wrapleft'],
        ['right', t('Right, text on the left'), 'wrapright'],
        ['block', t('Top and bottom'), 'wrapblock'],
        ['behind', t('Behind text'), 'wrapbehind'], ['front', t('In front of text'), 'wrapfront'],
      ].map(([mode, label, iconName]) => ({
        label, icon: iconName, checked: (editor.currentImage()?.dataset.wrap || 'inline') === mode, run: () => setImageWrap(mode),
      })), icon: 'wrap', label: t('Wrap text') },
      { menu: () => [['left', t('Align left'), 'alignleft'], ['center', t('Center'), 'aligncenter'], ['right', t('Align right'), 'alignright']]
        .map(([align, label, iconName]) => ({
          label, icon: iconName, run: () => setImageAlign(align),
          checked: editor.currentImage()?.dataset.wrap === 'block' && (editor.currentImage()?.dataset.align || 'left') === align,
        })), icon: 'position', label: t('Position') },
      { small: ['rotateLeft', 'rotateRight'] }, { small: ['flipH', 'flipV'] }] },
    { label: t('Media'), items: ['playMedia'] },
    { label: t('Picture size'), items: ['crop', { small: [
      ribbon.item({ menu: () => cropShapeMenu(), icon: 'cropshape', label: t('Crop to shape'), large: false }),
      'imageSize', 'compressPictures'] }] },
    { label: t('Accessibility'), items: ['altText', { small: ['caption'] }] },
  ], { contextual: true });

  // audio and video (Word: Playback; Writer: Media Playback; Pages: Movie/Audio)
  ribbon.addTab('playback', t('Playback'), [
    { label: t('Preview'), items: ['playMedia'] },
    { label: t('Editing'), items: ['playbackOptions', 'posterFrame'] },
    { label: t('Options'), items: [{ small: ['mediaLoop', 'mediaAlternate', 'mediaMute'] }, {
      small: [ribbon.item({ menu: () => volumeMenu(), icon: 'volume', label: t('Volume'), large: false })] }] },
    { label: t('Media'), items: [{ small: ['replaceMedia', 'saveMedia', 'openOnline'] }] },
  ], { contextual: true });

  for (const id of ['save', 'undo', 'redo']) ribbon.addQuick(id);
  ribbon.addCollapseButton();
  ribbon.select('home');
}

function styleSample(style, max = 15) {
  const sample = el('span', { class: 'style-sample', style: {
    fontFamily: style.family ? `${quoteFamily(style.family)}, ${DEFAULT_FONT}` : '', fontWeight: style.bold ? 'bold' : 'normal',
    fontStyle: style.italic ? 'italic' : 'normal', color: style.color || '',
    fontSize: style.size ? `${Math.min(max, Math.max(9, style.size * 0.75))}pt` : '',
    fontVariant: style.smallCaps ? 'small-caps' : '', textTransform: style.allCaps ? 'uppercase' : '',
    textDecoration: style.underline ? 'underline' : '',
  } }, 'AaBbCc');
  return sample;
}

function applyStyle(style) {
  if (style.type === 'character') editor.applyCharacterStyle(style.id);
  else editor.applyParagraphStyle(style);
  syncRibbon();
}

function styleButton(style, inMenu = false) {
  const button = el('button', {
    type: 'button', class: 'style-button', title: styleLabel(style),
    onmousedown: (e) => e.preventDefault(),
    onclick: () => (inMenu ? runFromMenu(() => applyStyle(style)) : applyStyle(style)),
  }, styleSample(style), el('span', { class: 'style-name' }, styleLabel(style)));
  button.dataset.style = style.id;
  return button;
}

// The style gallery: the quick styles as in Word (the menu shows them all).
function fillStyleGallery() {
  styleGallery.replaceChildren();
  for (const style of doc.styles.styles.filter((s) => s.quick).slice(0, 6)) styleGallery.append(styleButton(style));
}

function styleMenu() {
  const grid = el('div', { class: 'style-gallery style-gallery-full' }, doc.styles.styles.filter((s) => s.quick).map((s) => styleButton(s, true)));
  const items = [{ element: grid }, { separator: true }];
  const current = doc.styles.styleOf(editor.styleAtCursor()?.block);
  const others = doc.styles.styles.filter((s) => !s.quick);
  if (others.length) {
    items.push({ label: t('More styles'), run: () => popupMenu(document.querySelector('.style-more') || document.body, others.map((style) => ({
      label: styleLabel(style) + (style.type === 'character' ? '  a' : '  ¶'), run: () => applyStyle(style),
      style: { fontWeight: style.bold ? 'bold' : 'normal', fontStyle: style.italic ? 'italic' : 'normal', color: style.color || '' },
    }))) });
  }
  items.push({ label: t('Create a style from the selection...'), run: () => newStyleFromSelection() });
  items.push({ label: t('Modify style...'), run: () => modifyStyle() });
  items.push({ label: t('Clear character style'), run: () => editor.applyCharacterStyle('') });
  items.push({ label: t('Delete style'), enabled: current && !isBuiltIn(current.id), run: () => deleteStyle(current) });
  return items;
}

async function newStyleFromSelection() {
  const block = editor.styleAtCursor()?.block;
  const cs = block ? getComputedStyle(block) : null;
  const base = doc.styles.styleOf(block);
  const style = {
    ...base, id: doc.styles.newId(), name: t('Style %1', doc.styles.styles.filter((s) => !isBuiltIn(s.id)).length + 1), headingLevel: 0,
    next: 'normal', quick: true,
  };
  if (cs) {
    style.size = Math.round(parseFloat(cs.fontSize) * 0.75 * 2) / 2;
    style.bold = Number(cs.fontWeight) >= 600;
    style.italic = cs.fontStyle === 'italic';
    style.align = ['center', 'right', 'justify'].includes(cs.textAlign) ? cs.textAlign : 'left';
  }
  const result = await styleDialog(style, doc.styles, true, fonts);
  if (!result) return;
  doc.styles.set(result);
  stylesChanged();
  applyStyle(doc.styles.get(result.id));
}

async function modifyStyle() {
  const style = doc.styles.styleOf(editor.styleAtCursor()?.block);
  const result = await styleDialog(style, doc.styles, false, fonts);
  if (!result) return;
  editor.history.record();
  doc.styles.set(result);
  stylesChanged();
  markModified();
}

async function deleteStyle(style) {
  if (!await confirm(t('Delete style'), t('Delete the style "%1"? Its paragraphs get the style "Normal".', styleLabel(style)))) return;
  editor.edit(() => {
    for (const p of editor.root.querySelectorAll(`[data-style="${CSS.escape(style.id)}"]`)) {
      if (p.nodeName === 'SPAN' && p.attributes.length === 1) p.replaceWith(...p.childNodes);
      else delete p.dataset.style;
    }
  });
  doc.styles.remove(style.id);
  stylesChanged();
}

function stylesChanged() {
  applyStyles();
  fillStyleGallery();
  view.schedule();
  markModified();
}

// ---------------------------------------------------------------------------
// Lists (as in Word)
// ---------------------------------------------------------------------------

function listArea() {
  return editor.currentArea() || editor.root;
}

// The list items of the selection; with "create", the paragraphs become a list first.
function selectedListItems(create = null) {
  let items = editor.selectedItems();
  if (!items.length && create) {
    document.execCommand(create === 'bullet' ? 'insertUnorderedList' : 'insertOrderedList');
    items = editor.selectedItems();
  }
  return items;
}

// The list and level at the cursor: {top, level, levels} (null outside lists).
function listAtCursor() {
  const li = editor.selectedItems()[0];
  if (!li) return null;
  const area = listArea();
  const top = topList(li, area);
  return top ? { li, top, level: levelOf(li, area), levels: definitionOf(top) } : null;
}

// Changes the levels of the selected items: change(level, index, levels) -> new level.
function changeListLevels(kind, change) {
  editor.edit(() => {
    const area = listArea();
    const groups = new Map();
    for (const li of selectedListItems(kind)) {
      const top = topList(li, area);
      if (!top) continue;
      if (!groups.has(top)) groups.set(top, new Set());
      groups.get(top).add(levelOf(li, area));
    }
    for (const [top, used] of groups) {
      const levels = definitionOf(top);
      for (const l of used) levels[l] = cleanLevel(change(levels[l], l, levels), l);
      applyDefinition(top, levels, area);
    }
  });
}

// The selected items become paragraphs again.
function removeList() {
  editor.edit(() => {
    const area = listArea();
    for (const li of selectedListItems().reverse()) {
      let node = li;
      for (let i = 0; i < MAX_LEVELS + 1 && node?.nodeName === 'LI'; i++) node = promoteItem(node, area);
    }
  });
}

function setItemsLevel(target) {
  editor.edit(() => {
    const area = listArea();
    for (const li of selectedListItems()) {
      let level = levelOf(li, area);
      for (let i = 0; i < MAX_LEVELS && level < target; i++, level++) demoteItem(li, area);
      for (let i = 0; i < MAX_LEVELS && level > target; i++, level--) promoteItem(li, area);
    }
  });
}

function listLevelMenu(anchor) {
  const info = listAtCursor();
  const levels = info?.levels || Array.from({ length: MAX_LEVELS }, (_, l) => defaultLevel(l));
  popupMenu(anchor, levels.map((l, i) => ({
    label: `${t('Level %1').replace('%1', String(i + 1))}   ${markerText(levels, i, levels.map((x) => x.start))}`,
    checked: info?.level === i,
    run: () => setItemsLevel(i),
  })));
}

function ribbonAnchor(id) {
  return document.querySelector(`.rb-split[data-command="${id}"]`) || document.body;
}

function bulletMenu() {
  const info = listAtCursor();
  const current = info && info.levels[info.level].format === 'bullet' ? info.levels[info.level] : null;
  const items = [{ element: el('div', { class: 'popup-note' }, t('Bullet library')) }];
  const grid = el('div', { class: 'list-library' });
  grid.append(el('button', { type: 'button', class: 'list-library-item none', onmousedown: (e) => e.preventDefault(), onclick: () => runFromMenu(removeList) }, t('None')));
  for (const b of BULLET_LIBRARY) {
    const node = el('button', {
      type: 'button', class: 'list-library-item' + (current && current.text === b.text ? ' checked' : ''),
      onmousedown: (e) => e.preventDefault(),
      onclick: () => runFromMenu(() => changeListLevels('bullet', (old) => ({ ...old, format: 'bullet', text: b.text, font: b.font, picture: '' }))),
    }, b.text);
    if (b.font) node.style.fontFamily = `"${b.font}"`;
    grid.append(node);
  }
  items.push({ element: grid });
  // as in Word: the bullets of the document that are not in the library (own symbols, pictures)
  const own = documentBullets().filter((b) => b.picture || !BULLET_LIBRARY.some((x) => x.text === b.text && x.font === b.font));
  if (own.length) {
    const docGrid = el('div', { class: 'list-library' });
    for (const b of own) {
      const node = el('button', {
        type: 'button', class: 'list-library-item' + (current && current.text === b.text && current.picture === b.picture ? ' checked' : ''),
        onmousedown: (e) => e.preventDefault(),
        onclick: () => runFromMenu(() => changeListLevels('bullet', (old) => ({ ...old, format: 'bullet', text: b.text, font: b.font, color: b.color, picture: b.picture }))),
      }, b.picture ? el('img', { src: b.picture, class: 'list-library-picture', alt: '' }) : b.text);
      if (b.font) node.style.fontFamily = `"${b.font}"`;
      if (b.color) node.style.color = b.color;
      docGrid.append(node);
    }
    items.push({ element: el('div', { class: 'popup-note' }, t('Document bullets')) }, { element: docGrid });
  }
  items.push({ separator: true });
  items.push({ label: t('Change list level'), enabled: !!info, run: () => listLevelMenu(ribbonAnchor('bullets')) });
  items.push({ label: t('Define new bullet...'), run: () => defineBullet() });
  return items;
}

function numberMenu() {
  const info = listAtCursor();
  const current = info && info.levels[info.level].format !== 'bullet' ? info.levels[info.level] : null;
  const items = [{ element: el('div', { class: 'popup-note' }, t('Numbering library')) }];
  const grid = el('div', { class: 'list-library numbers' });
  grid.append(el('button', { type: 'button', class: 'list-library-item none', onmousedown: (e) => e.preventDefault(), onclick: () => runFromMenu(removeList) }, t('None')));
  for (const n of NUMBER_LIBRARY) {
    const sample = [1, 2, 3].map((k) => n.text.replace('%1', formatListNumber(k, n.format))).join('\n');
    const level = info?.level ?? 0;
    const checked = current && current.format === n.format && current.text === n.text.replace('%1', `%${level + 1}`);
    grid.append(el('button', {
      type: 'button', class: 'list-library-item' + (checked ? ' checked' : ''),
      onmousedown: (e) => e.preventDefault(),
      onclick: () => runFromMenu(() => changeListLevels('number', (old, l) => ({ ...old, format: n.format, text: n.text.replace('%1', `%${l + 1}`), font: old.format === 'bullet' ? '' : old.font }))),
    }, sample));
  }
  items.push({ element: grid }, { separator: true });
  items.push({ label: t('Change list level'), enabled: !!info, run: () => listLevelMenu(ribbonAnchor('numbers')) });
  items.push({ label: t('Define new number format...'), run: () => defineNumberFormat() });
  items.push({ label: t('Set numbering value...'), enabled: !!info, run: () => setNumberingValue() });
  return items;
}

function multiLevelMenu() {
  const items = [{ element: el('div', { class: 'popup-note' }, t('List library')) }];
  for (const [cls, label] of [['ml-legal', '1. / 1.1. / 1.1.1.'], ['ml-outline', '1. / a) / i)'], ['ml-classic', 'I. / A. / 1. / a) / i)'], ['ml-bullets', '• / o / ▪']]) {
    items.push({ label, run: () => setMultiLevel(cls) });
  }
  items.push({ separator: true });
  items.push({ label: t('Change list level'), enabled: !!listAtCursor(), run: () => listLevelMenu(document.querySelector('.rb-menu[title="' + CSS.escape(t('Multilevel list')) + '"]') || document.body) });
  items.push({ label: t('Define new multilevel list...'), run: () => defineMultilevel() });
  // numbered headings (Word's lists linked to the heading styles, Writer's heading numbering)
  items.push({ separator: true });
  items.push({ element: el('div', { class: 'popup-note' }, t('Heading numbering')) });
  const current = JSON.stringify(view.page.headingNumbering || null);
  for (const [name, label] of [['decimal', '1 / 1.1 / 1.1.1'], ['decimal-dot', '1. / 1.1. / 1.1.1.'], ['outline', 'I. / A. / 1. / a.'],
    ['chapter', `${t('Chapter')} 1 / 1.1`], ['article', `${t('Article')} I. / ${t('Section')} 1.01`]]) {
    const levels = headingSchemeOf(name);
    items.push({ label, checked: current === JSON.stringify(levels), run: () => setHeadingNumbering(levels) });
  }
  items.push({ label: t('Define heading numbering...'), run: () => defineHeadingNumbering() });
  items.push({ label: t('No heading numbering'), enabled: !!view.page.headingNumbering, run: () => setHeadingNumbering(null) });
  items.push({ separator: true });
  items.push({ label: t('Unnumbered entry'), run: () => unnumberedEntry() });
  items.push({ label: t('Move item up'), shortcut: 'Alt+Shift+↑', run: () => moveItem(true) });
  items.push({ label: t('Move item down'), shortcut: 'Alt+Shift+↓', run: () => moveItem(false) });
  items.push({ label: t('Convert numbers to text'), enabled: !!listAtCursor(), run: () => numbersToText() });
  return items;
}

function headingSchemeOf(name) {
  return headingScheme(name, { chapter: t('Chapter'), article: t('Article'), section: t('Section') });
}

// Numbered headings for the document (null: none).
function setHeadingNumbering(levels) {
  view.page = { ...view.page, headingNumbering: cleanHeadingNumbering(levels) };
  if (!view.page.headingNumbering) delete view.page.headingNumbering;
  editor.headingNumbering = view.page.headingNumbering || null;
  editor.renumber();
  view.layoutNow();
  markModified(true);
  if (view.mode === 'outline') buildOutline();
}

async function defineHeadingNumbering() {
  const levels = view.page.headingNumbering || headingSchemeOf('decimal');
  const block = editor.selectedBlocks()[0];
  const level = /^H[1-6]$/.test(block?.nodeName || '') ? Number(block.nodeName[1]) - 1 : 0;
  const result = await multilevelDialog(levels, level);
  if (result) setHeadingNumbering(result);
}

// LibreOffice's "Insert Unnumbered Entry": the item keeps its place in the list without a
// number; a numbered heading loses its number (and back).
function unnumberedEntry() {
  if (view.mode === 'read') return;
  const block = editor.selectedBlocks()[0];
  if (/^H[1-6]$/.test(block?.nodeName || '') && editor.root.contains(block)) {
    editor.edit(() => block.toggleAttribute('data-nonum'));
    editor.renumber();
    return;
  }
  const li = editor.selectedItems()[0];
  if (!li) return;
  editor.edit(() => editor.keepSelection(() => removeNumber(li, listArea())));
}

// Word's Alt+Shift+Up/Down and LibreOffice's "Move Item Up/Down": the list item (with its
// sub-items) or the paragraph changes places with the one before or after it.
function moveItem(up) {
  if (view.mode === 'read') return;
  const li = editor.selectedItems()[0];
  let unit = li;
  if (!unit) {
    unit = editor.selectedBlocks()[0];
    // a paragraph in a list item (an unnumbered entry) moves within the item
  }
  if (!unit) return;
  const sibling = (n) => {
    let x = up ? n.previousElementSibling : n.nextElementSibling;
    while (x && (x.classList.contains('ws-push') || (li && x.nodeName !== 'LI'))) x = up ? x.previousElementSibling : x.nextElementSibling;
    return x;
  };
  const other = sibling(unit);
  if (!other || (!li && /^(OL|UL)$/.test(unit.parentElement?.nodeName || ''))) return;
  editor.edit(() => editor.keepSelection(() => {
    if (up) other.before(unit);
    else other.after(unit);
  }));
  editor.renumber();
  view.schedule();
}

// The numbers of the list at the cursor become text (paragraphs with the indents of the list).
function numbersToText() {
  const info = listAtCursor();
  if (!info) return;
  const area = listArea();
  editor.edit(() => {
    const paragraphs = [];
    for (const li of info.top.querySelectorAll('li')) {
      const level = levelOf(li, area);
      const def = info.levels[level] || info.levels[0];
      const p = document.createElement('p');
      for (const n of [...li.childNodes]) {
        if (n.nodeType === 1 && /^(OL|UL)$/.test(n.nodeName)) continue;
        if (n.nodeType === 1 && /^(P|DIV|H[1-6])$/.test(n.nodeName)) p.append(...n.cloneNode(true).childNodes, ' ');
        else p.append(n.cloneNode(true));
      }
      const marker = li.getAttribute('data-marker') || '';
      if (marker.trim()) p.prepend(marker + (def.follow === 'tab' ? '\t' : def.follow === 'space' ? ' ' : ''));
      p.style.marginLeft = `${def.indent}pt`;
      p.style.textIndent = `${def.pos - def.indent}pt`;
      if (!p.textContent && !p.querySelector('img, br')) p.append(document.createElement('br'));
      paragraphs.push(p);
    }
    info.top.replaceWith(...paragraphs);
    const r = document.createRange();
    r.selectNodeContents(paragraphs[paragraphs.length - 1]);
    r.collapse(false);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(r);
  });
  view.schedule();
}

function setMultiLevel(cls) {
  const levels = Array.from({ length: MAX_LEVELS }, (_, l) => cleanLevel({ ...defaultLevel(l, cls === 'ml-bullets'), ...MULTILEVEL_LIBRARY[cls](l) }, l));
  editor.edit(() => {
    const area = listArea();
    const tops = new Set(selectedListItems(cls === 'ml-bullets' ? 'bullet' : 'number').map((li) => topList(li, area)).filter(Boolean));
    for (const top of tops) applyDefinition(top, levels, area);
  });
}

// A definition for a list and the lists that continue it.
function applyDefinition(top, levels, area) {
  for (const list of continuedLists(top, area)) setDefinition(list, levels);
}

// The different bullets used in the lists of the document.
function documentBullets() {
  const seen = new Map();
  for (const top of listArea().querySelectorAll('[data-list]')) {
    for (const l of definitionOf(top)) {
      if (l.format !== 'bullet') continue;
      const key = `${l.text}|${l.font}|${l.color}|${l.picture.length}:${l.picture.slice(-32)}`;
      if (!seen.has(key) && seen.size < 12) seen.set(key, l);
    }
  }
  return [...seen.values()];
}

async function defineBullet() {
  const info = listAtCursor();
  const level = info?.level ?? 0;
  const base = info?.levels[level] || defaultLevel(level, true);
  const result = await bulletDialog(base, level, { pickPicture: pickBulletPicture });
  if (result) {
    changeListLevels('bullet', (old) => ({ ...old, format: 'bullet', text: result.text, font: result.font, color: result.color,
      align: result.align, picture: result.picture }));
  }
}

// A picture for a bullet: the chosen image as a small PNG (at most 64 pixels).
async function pickBulletPicture() {
  const file = await ws.pickFile([{ name: plain(t('Insert image')), extensions: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg'] }]);
  if (!file) return null;
  const ext = file.name.split('.').pop().toLowerCase();
  const type = { jpg: 'jpeg', jpeg: 'jpeg', png: 'png', gif: 'gif', bmp: 'bmp', webp: 'webp', svg: 'svg+xml' }[ext] || 'png';
  const url = URL.createObjectURL(new Blob([file.data], { type: `image/${type}` }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, 64 / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round((img.naturalWidth || 16) * scale));
    canvas.height = Math.max(1, Math.round((img.naturalHeight || 16) * scale));
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  } catch {
    message(t('Define new bullet'), t('The picture could not be read.'));
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function defineNumberFormat() {
  const info = listAtCursor();
  const level = info?.level ?? 0;
  const levels = info?.levels || Array.from({ length: MAX_LEVELS }, (_, l) => defaultLevel(l));
  const result = await numberFormatDialog(levels, level);
  if (!result) return;
  changeListLevels('number', (old, l) => (l === level || !info ? { ...old, ...result, pos: old.pos, indent: old.indent, follow: old.follow,
    text: result.text.replace(`%${level + 1}`, `%${l + 1}`) } : old));
}

async function defineMultilevel() {
  const info = listAtCursor();
  const levels = info?.levels || Array.from({ length: MAX_LEVELS }, (_, l) => defaultLevel(l));
  const result = await multilevelDialog(levels, info?.level ?? 0);
  if (!result) return;
  editor.edit(() => {
    const area = listArea();
    const kind = result[0].format === 'bullet' ? 'bullet' : 'number';
    const tops = new Set(selectedListItems(kind).map((li) => topList(li, area)).filter(Boolean));
    for (const top of tops) applyDefinition(top, result, area);
  });
}

async function adjustListIndents() {
  const info = listAtCursor();
  if (!info) return;
  const result = await indentDialog(info.levels[info.level]);
  if (result) changeListLevels(null, (old, l) => (l === info.level ? { ...old, ...result } : old));
}

// The number of an item as the list counts it now (from the drawn number).
function currentNumber(info) {
  const def = info.levels[info.level];
  if (def.format === 'bullet' || def.format === 'none') return def.start;
  const items = [...info.top.querySelectorAll('li')].filter((li) => levelOf(li, listArea()) === info.level && li.hasAttribute('data-marker'));
  let n = def.start;
  for (const li of items) {
    if (li.hasAttribute('value')) n = Number(li.getAttribute('value'));
    if (li === info.li) return n;
    n++;
  }
  return def.start;
}

// The list from an item on as a list of its own (a top-level item); returns the new list.
function splitListAt(li) {
  const list = li.parentElement;
  if (!li.previousElementSibling) return list;
  const rest = list.cloneNode(false);
  rest.removeAttribute('start');
  rest.removeAttribute('data-continue');
  for (let n = li; n;) {
    const next = n.nextSibling;
    rest.append(n);
    n = next;
  }
  list.after(rest);
  return rest;
}

function restartNumbering(value = null) {
  const info = listAtCursor();
  if (!info) return;
  editor.edit(() => {
    const start = value ?? info.levels[info.level].start;
    if (info.level === 0 && info.li.parentElement === info.top) {
      const list = splitListAt(info.li);
      list.removeAttribute('data-continue');
      if (start !== info.levels[0].start) list.setAttribute('start', String(start));
      else list.removeAttribute('start');
      info.li.removeAttribute('value');
    } else {
      info.li.setAttribute('value', String(start));
    }
  });
}

function continueNumbering() {
  const info = listAtCursor();
  if (!info) return;
  editor.edit(() => {
    info.li.removeAttribute('value');
    if (info.level === 0 && info.li.parentElement === info.top && !info.li.previousElementSibling) {
      info.top.setAttribute('data-continue', '');
      info.top.removeAttribute('start');
    }
  });
}

async function setNumberingValue() {
  const info = listAtCursor();
  if (!info) return;
  const first = info.level === 0 && !info.li.previousElementSibling;
  const result = await numberingValueDialog(currentNumber(info), first);
  if (!result) return;
  if (result.mode === 'continue') continueNumbering();
  else restartNumbering(result.value);
}

// The context menu of list items.
function listMenu(event) {
  const li = event.target.closest?.('li');
  if (!li || !editor.areaOf(li)) return false;
  event.preventDefault();
  const anchor = { getBoundingClientRect: () => new DOMRect(event.clientX, event.clientY, 0, 0) };
  popupMenu(anchor, [
    { label: t('Adjust list indents...'), run: () => adjustListIndents() },
    { separator: true },
    { label: t('Restart at 1'), run: () => restartNumbering() },
    { label: t('Continue numbering'), run: () => continueNumbering() },
    { label: t('Set numbering value...'), run: () => setNumberingValue() },
  ]);
  return true;
}

// Mirrors the format at the cursor into the ribbon.
function syncRibbon() {
  ribbon.update();
  const info2 = editor.styleAtCursor();
  if (!info2) return;
  const cs = info2.style;
  if (document.activeElement !== fontBox.input) fontBox.value = cs.fontFamily.split(',')[0].replace(/["']/g, '').trim();
  if (document.activeElement !== sizeBox.input) sizeBox.value = sizeText(Math.round(parseFloat(cs.fontSize) * 0.75 * 2) / 2);
  const block = info2.block;
  if (block) {
    const bs = getComputedStyle(block);
    const lh = parseFloat(bs.lineHeight) / parseFloat(bs.fontSize) / SINGLE_LINE * 100;
    const nearest = [100, 115, 150, 200, 250, 300].reduce((a, b) => (Math.abs(b - lh) < Math.abs(a - lh) ? b : a));
    if (document.activeElement !== lineSpacingBox) lineSpacingBox.value = String(nearest);
    if (document.activeElement !== spaceBeforeBox) spaceBeforeBox.value = String(Math.round(parseFloat(bs.marginTop) * 0.75));
    if (document.activeElement !== spaceAfterBox) spaceAfterBox.value = String(Math.round(parseFloat(bs.marginBottom) * 0.75));
    const style = doc.styles.styleOf(block);
    for (const b of styleGallery.children) b.classList.toggle('checked', b.dataset.style === style?.id);
  }
  ribbon.showContextual('table', inTable());
  ribbon.showContextual('picture', !!editor.currentImage());
  ribbon.showContextual('playback', isMediaPicture(editor.currentImage()));
  updateContextMenu();
}

function updateContextMenu() {
  const items = [];
  if (inTable()) {
    for (const id of ['rowAbove', 'rowBelow', 'columnLeft', 'columnRight', 'deleteRow', 'deleteColumn', 'merge', 'split']) {
      items.push({ id, label: commands[id].label });
    }
  }
  contextExtra = items;
}

// ---------------------------------------------------------------------------
// Status bar, views and zoom
// ---------------------------------------------------------------------------

let pageLabel;
let wordsLabel;
let langLabel;
let zoomSlider;
let zoomLabel;

function buildStatusBar() {
  const bar = document.getElementById('statusbar');
  pageLabel = el('span', { class: 'sb-item' });
  wordsLabel = el('button', { type: 'button', class: 'sb-item sb-link', onclick: () => wordCount() });
  langLabel = el('button', { type: 'button', class: 'sb-item sb-link sb-lang', title: t('Language'), onclick: () => languageDialog() });
  const viewButtons = el('div', { class: 'sb-views' }, ['viewRead', 'viewPrint', 'viewWeb', 'viewOutline'].map((id) => {
    const c = commands[id];
    const b = el('button', { type: 'button', class: 'sb-button', title: c.label, onclick: () => { c.run(); syncRibbon(); } }, icon(c.icon, 16));
    b.dataset.view = id;
    return b;
  }));
  zoomSlider = el('input', { type: 'range', min: 10, max: 500, step: 1, class: 'sb-zoom', title: t('Zoom'),
    oninput: () => setZoom(Number(zoomSlider.value) / 100) });
  zoomLabel = el('button', { type: 'button', class: 'sb-item sb-link', onclick: async () => {
    const z = await prompt(t('Zoom'), t('Zoom') + ' (%)', Math.round(view.zoom * 100), { type: 'number', min: 10, max: 500 });
    if (z) setZoom(z / 100);
  } });
  bar.append(pageLabel, wordsLabel, langLabel, el('div', { class: 'sb-spacer' }), viewButtons,
    el('button', { type: 'button', class: 'sb-button', title: t('Zoom out'), onclick: () => stepZoom(-1) }, icon('zoomout', 16)),
    zoomSlider,
    el('button', { type: 'button', class: 'sb-button', title: t('Zoom in'), onclick: () => stepZoom(1) }, icon('zoomin', 16)),
    zoomLabel);
}

let statusTimer = 0;
function updateStatus() {
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    if (doc.kind === 'pdf') {
      const i = pdfView.info;
      wordsLabel.textContent = i ? [`PDF ${i.version}`, i.pdfa ? `PDF/A-${i.pdfa}` : '', i.encrypted ? t('Encrypted') : ''].filter(Boolean).join('   ') : '';
      updatePageLabel();
      return;
    }
    if (doc.kind === 'code') {
      const text = codeView.value;
      wordsLabel.textContent = [t('Lines: %1', codeView.lineCount.toLocaleString(language())),
        t('Characters: %1', text.length.toLocaleString(language())), languageName(codeView.language)].filter(Boolean).join('   ');
      updatePageLabel();
      return;
    }
    const words = countWords(editor.plainText());
    wordsLabel.textContent = t('Words: %1', words.toLocaleString(language())) + (editor.trackChanges ? `   ${t('Track changes: on')}` : '');
    updatePageLabel();
  }, 200);
}

function updatePageLabel() {
  updateLanguageLabel();
  if (doc.kind === 'pdf') {
    pageLabel.textContent = pdfView.info ? t('Page %1 of %2', pdfView.currentPage() + 1, pdfView.info.pages.length) : '';
    return;
  }
  if (doc.kind === 'code') {
    const c = codeView.cursor();
    pageLabel.textContent = t('Line %1, column %2', c.line, c.column);
    return;
  }
  const r = editor.range() || editor.lastRange;
  const page = editor.hasFocusInside() && r ? view.pageOf(r.startContainer) : view.visiblePage();
  pageLabel.textContent = view.printLayout ? t('Page %1 of %2', page + 1, view.pageCount) : '';
}

// ---------------------------------------------------------------------------
// The language of the text (textlang.js): shown in the status bar, changed in a dialog
// ---------------------------------------------------------------------------

function updateLanguageLabel() {
  // the language of the document on the editor: hyphenation and spelling of text without its own
  if (editor.root.getAttribute('lang') !== documentLanguage()) editor.root.setAttribute('lang', documentLanguage());
  if (!langLabel) return;
  if (doc.kind !== 'rich') {
    langLabel.hidden = true;
    return;
  }
  langLabel.hidden = false;
  const r = editor.range() || editor.lastRange;
  const info = r && editor.root.contains(r.startContainer) ? languageAt(r, documentLanguage()) : { lang: documentLanguage(), mixed: false };
  const text = info.mixed ? t('Several languages') : textLanguageName(info.lang, language());
  if (langLabel.textContent !== text) langLabel.textContent = text;
  langLabel.classList.toggle('sb-noproof', !!info.noProof && !info.mixed);
  langLabel.title = info.noProof ? `${t('Language')}: ${t('Do not check spelling or grammar')}` : t('Language');
}

async function languageDialog() {
  if (doc.kind !== 'rich') return;
  const range = editor.range() || editor.lastRange;
  const info = (range && languageAt(range, documentLanguage())) || { lang: documentLanguage() };
  const ui = language();
  const codes = [...new Set([...TEXT_LANGUAGES, info.lang, documentLanguage()].filter(Boolean))];
  const names = codes.map((code) => [code, textLanguageName(code, ui)]).sort((a, b) => a[1].localeCompare(b[1], ui));
  const current = info.mixed ? '' : codes.find((c) => c.toLowerCase() === info.lang.toLowerCase()) || '';
  const list = el('select', { size: 12, class: 'lang-list', 'aria-label': t('Mark selected text as:') },
    names.map(([code, name]) => el('option', { value: code, selected: code === current }, code === documentLanguage() ? `${name}  (${t('Default')})` : name)));
  const filter = el('input', { type: 'search', placeholder: t('Search'), oninput: () => {
    const q = filter.value.trim().toLowerCase();
    let first = null;
    for (const o of list.options) {
      o.hidden = !!q && !o.textContent.toLowerCase().includes(q) && !o.value.toLowerCase().startsWith(q);
      if (!o.hidden && !first) first = o;
    }
    if (first && list.selectedOptions[0]?.hidden !== false) first.selected = true;
  } });
  const noProof = el('input', { type: 'checkbox', checked: !!info.noProof });
  const content = el('div', { class: 'lang-dialog' },
    el('label', null, t('Mark selected text as:')), filter, list,
    el('label', { class: 'check' }, noProof, t('Do not check spelling or grammar')),
    el('p', { class: 'hint' }, t('Spelling, grammar and the thesaurus use the language of the text.')));
  list.addEventListener('dblclick', () => content.closest('.dialog')?.querySelector('button.primary')?.click());
  setTimeout(() => list.selectedOptions[0]?.scrollIntoView({ block: 'center' }), 0);
  const result = await dialog(t('Language'), content, [
    { label: t('Set as default'), value: 'default' },
    { label: t('OK'), value: 'ok', primary: true },
    { label: t('Cancel'), value: null },
  ]);
  const code = list.value;
  if (!result || !code) return;
  if (result === 'default') {
    if (!await confirm(t('Language'), t('Make %1 the default language of this document? Text without a language of its own uses it.', textLanguageName(code, ui)))) return;
    doc.lang = code;
    markModified(true);
  } else {
    // the language of the document is not written on the text
    editor.setLanguage(code.toLowerCase() === documentLanguage().toLowerCase() ? '' : code, noProof.checked);
  }
  spelling.reset?.();
  spelling.check();
  grammar.check();
  updateLanguageLabel();
}

export function countWords(text) {
  const m = text.match(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu);
  return m ? m.length : 0;
}

// Formatted text or source code (code view): the code view has only the View tab.
function setKind(kind) {
  if (doc.kind === 'pdf' && kind !== 'pdf') pdfView.close();
  doc.kind = kind;
  const code = kind === 'code';
  const pdf = kind === 'pdf';
  document.body.dataset.kind = kind;
  document.getElementById('scroller').hidden = code || pdf;
  document.getElementById('code-view').hidden = !code;
  document.getElementById('pdf-view').hidden = !pdf;
  if (pdf) {
    document.getElementById('outline-pane').hidden = true;
    commentsPane.show(false);
    grammar.clear();
    spelling.clear();
    hideFind();
    ribbon.select('pdf');
  } else if (code) {
    document.getElementById('outline-pane').hidden = true;
    commentsPane.show(false);
    grammar.clear();
    spelling.clear();
    hideFind();
    ribbon.select('view');
  } else {
    document.getElementById('outline-pane').hidden = view.mode !== 'outline';
    if (ribbon.current === 'view' || ribbon.current === 'pdf') ribbon.select('home');
  }
  ribbon.update();
}

// Commands that work in the code view (the others format text).
const CODE_COMMANDS = new Set(['newDoc', 'open', 'save', 'saveAs', 'settings', 'about', 'quit', 'undo', 'redo', 'cut', 'copy',
  'paste', 'selectAll', 'zoomIn', 'zoomOut', 'zoomReset', 'find', 'replace']);
// Commands of the PDF view besides its own (pdf…).
const PDF_COMMANDS = new Set(['newDoc', 'open', 'save', 'saveAs', 'print', 'settings', 'about', 'quit', 'undo', 'redo', 'copy',
  'selectAll', 'zoomIn', 'zoomOut', 'zoomReset', 'fitWidth', 'find']);

function commandAllowed(id) {
  if (doc.kind === 'code') return CODE_COMMANDS.has(id);
  if (doc.kind === 'pdf') return PDF_COMMANDS.has(id) || id.startsWith('pdf') || id === 'properties';
  return !id.startsWith('pdf');
}

function setView(mode) {
  view.setMode(mode);
  document.getElementById('outline-pane').hidden = mode !== 'outline';
  if (mode === 'outline') buildOutline();
  for (const b of document.querySelectorAll('.sb-views button')) {
    b.classList.toggle('checked', b.dataset.view === `view${mode[0].toUpperCase()}${mode.slice(1)}`);
  }
  ribbon.update();
  updateStatus();
}

function setZoom(zoom) {
  const z = Math.min(5, Math.max(0.1, zoom));
  document.getElementById('code-view').style.setProperty('--code-zoom', String(z));
  if (doc.kind === 'pdf') pdfView.setZoom(z);
  else view.setZoom(z);
  zoomSlider.value = String(Math.round(z * 100));
  zoomLabel.textContent = `${Math.round(z * 100)} %`;
  clearTimeout(setZoom.timer);
  setZoom.timer = setTimeout(() => ws.setSettings({ zoom: z }), 500);
}

function stepZoom(direction) {
  const z = doc.kind === 'pdf' ? pdfView.zoom : view.zoom;
  const next = direction > 0 ? ZOOM_STEPS.find((s) => s > z + 0.001) : [...ZOOM_STEPS].reverse().find((s) => s < z - 0.001);
  if (next) setZoom(next);
}

function fitWidth() {
  if (doc.kind === 'pdf') {
    pdfView.fitWidth();
    setZoom(pdfView.zoom);
    return;
  }
  const g = view.geometry();
  setZoom((view.scroller.clientWidth - 48) / g.W);
}

function buildOutline() {
  const pane = document.getElementById('outline-pane');
  const headings = [...editor.root.querySelectorAll('h1, h2, h3, h4, h5, h6')];
  pane.replaceChildren(el('div', { class: 'pane-title' }, t('Outline view')));
  if (!headings.length) {
    pane.append(el('div', { class: 'pane-empty' }, t('The document has no headings. Apply a heading style first.')));
    return;
  }
  for (const h of headings) {
    const level = Number(h.nodeName[1]);
    pane.append(el('button', {
      type: 'button', class: 'outline-item', style: { paddingLeft: `${8 + (level - 1) * 14}px` },
      onclick: () => {
        h.scrollIntoView({ block: 'start' });
        placeCaret(h, true);
      },
    }, h.textContent.trim() || t('(empty heading)')));
  }
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

function connectEvents() {
  editor.addEventListener('change', () => {
    view.schedule();
    markModified();
    updateStatus();
    if (view.mode === 'outline') scheduleOutline();
    scheduleComments();
    grammar.schedule();
    spelling.schedule();
  });
  editor.addEventListener('content', () => {
    markCitations(editor.root);
    grammar.schedule(100);
    spelling.schedule(100);
  });
  editor.root.addEventListener('contextmenu', (event) => grammarMenu(event) || spellingMenu(event) || noteMenu(event) || listMenu(event) || textBoxMenu(event) || synonymMenu(event));
  editor.root.addEventListener('mousedown', (event) => {
    if (view.mode === 'read') return;
    if (dragTextBox(event, { zoom: view.printLayout ? view.zoom : 1, root: editor.root, done: (fn) => editor.edit(fn) })) return;
    watchTextBoxResize(event);
    dragFreeImage(event);
  });
  // A double click on a formula edits it.
  editor.root.addEventListener('dblclick', (event) => {
    const math = mathOf(event.target);
    if (!math || view.mode === 'read' || !editor.root.contains(math)) return;
    event.preventDefault();
    editEquation(math);
  });
  // A double click on the picture of an audio or video file plays it.
  editor.root.addEventListener('dblclick', (event) => {
    const img = event.target.closest?.('img[data-media], img[data-media-url]');
    if (!isMediaPicture(img)) return;
    event.preventDefault();
    playMedia(img);
  });
  // audio and video files dropped on the document
  editor.addEventListener('mediafiles', async (event) => {
    for (const file of event.detail) await addMediaFile(file.name, new Uint8Array(await file.arrayBuffer()));
  });
  view.scroller.addEventListener('scroll', () => mediaPlayer.close());
  // A double click on a citation edits it.
  editor.root.addEventListener('dblclick', (event) => {
    const cite = event.target.closest?.('span[data-cite]');
    if (!cite || doc.kind === 'code') return;
    event.preventDefault();
    const r = document.createRange();
    r.selectNode(cite);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    insertCitation();
  });
  editor.addEventListener('selection', () => {
    syncRibbon();
    updatePageLabel();
  });
  editor.addEventListener('history', () => ribbon.update());
  editor.addEventListener('autolist', () => toast(t('List created automatically. Ctrl+Z keeps the typed text.')));
  editor.addEventListener('table-command', (e) => commands[e.detail]?.run());
  view.addEventListener('layout', () => {
    updatePageLabel();
    if (commentsPane.visible && !commentsPane.host.contains(document.activeElement)) commentsPane.render();
  });
  view.addEventListener('scroll', () => {
    if (!editor.hasFocusInside()) updatePageLabel();
  });

  document.addEventListener('keydown', (e) => {
    if (!document.getElementById('dialog-layer').hidden) return;
    if (e.key === 'Escape' && !document.getElementById('backstage').hidden) {
      showBackstage(false);
      return;
    }
    const inCode = doc.kind === 'code';
    for (const [id, c] of Object.entries(commands)) {
      if (c.shortcut && matchesShortcut(e, c.shortcut)) {
        if (!commandAllowed(id)) return;
        // the text box of the code view handles undo, redo and the clipboard itself
        if (inCode && ['Mod+Z', 'Mod+Y', 'Mod+C', 'Mod+X', 'Mod+V', 'Mod+A'].includes(c.shortcut) &&
          document.activeElement === codeView.input) return;
        // the editor handles undo, redo and the clipboard itself
        if (['Mod+Z', 'Mod+Y', 'Mod+C', 'Mod+X', 'Mod+V', 'Mod+A'].includes(c.shortcut) && editor.hasFocusInside()) return;
        if (c.shortcut === 'Mod+Enter') return;  // page break: the editor
        e.preventDefault();
        c.run();
        syncRibbon();
        return;
      }
    }
    if (e.key === 'F7' && !inCode) {
      e.preventDefault();
      commands.spelling.run();
    }
  });

  document.getElementById('scroller').addEventListener('wheel', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    stepZoom(e.deltaY < 0 ? 1 : -1);
  }, { passive: false });

  // Clicking beside the text (on the sheet) puts the cursor into the text.
  document.getElementById('scroller').addEventListener('mousedown', (e) => {
    if (e.target.closest('#editor') || e.target.closest('.sheet-header, .sheet-footer')) return;
    if (e.button !== 0 || view.mode === 'read') return;
    e.preventDefault();
    const r = document.caretRangeFromPoint(Math.min(Math.max(e.clientX, editor.root.getBoundingClientRect().left + 2),
      editor.root.getBoundingClientRect().right - 2), e.clientY);
    editor.root.focus({ preventScroll: true });
    if (r && editor.root.contains(r.startContainer)) {
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
    }
  });

  // Headers and footers are edited directly on the sheet (double click).
  document.getElementById('scroller').addEventListener('dblclick', (e) => {
    const part = e.target.closest('.sheet-header, .sheet-footer');
    if (part) startHeaderFooterEditing(part);
  });

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => ribbon.update());
}

let commentsTimer = 0;
function scheduleComments() {
  if (!commentsPane.visible) return;
  clearTimeout(commentsTimer);
  commentsTimer = setTimeout(() => {
    if (!commentsPane.host.contains(document.activeElement)) commentsPane.render();
  }, 300);
}

let outlineTimer = 0;
function scheduleOutline() {
  clearTimeout(outlineTimer);
  outlineTimer = setTimeout(buildOutline, 500);
}

// ---------------------------------------------------------------------------
// Formatting commands
// ---------------------------------------------------------------------------

// The colours of the split buttons (as in Word: the last chosen colour).
let lastTextColor = '#ff0000';
let lastHighlight = '#ffff00';
let textColorButton = null;
let highlightButton = null;

function chooseTextColor(anchor) {
  colorPalette(anchor, {
    value: rgbToHex(currentStyle()?.color) || '', title: t('Font color'),
    onPick: (color) => {
      lastTextColor = color;
      textColorButton.setColor(color || '#000000');
      editor.setInlineStyle('color', color);
    },
  });
}

// A font size as text, with the decimal comma of the language (10,5).
function sizeText(n) {
  return language() === 'en' ? String(n) : String(n).replace('.', ',');
}

// Sorting as in Word ("Sort Text"): the items of the list at the cursor, the selected paragraphs
// or the rows of the table at the cursor (sort.js).
async function sortCommand() {
  const r = editor.range() || editor.lastRange;
  const target = r ? sortTarget(r, editor.areaOf(r.startContainer) || editor.root) : null;
  if (!target) {
    await message(t('Sort Text'), t('Put the cursor in a list or a table, or select the paragraphs to sort.'));
    return;
  }
  if (target.merged) {
    await message(t('Sort Text'), t('Tables with vertically merged cells cannot be sorted.'));
    return;
  }
  const options = await sortDialog(target);
  if (!options) return;
  editor.edit(() => target.apply({ ...options, lang: language() }));
  editor.focus();
}

// The highlight: the same palette as the font colour (theme, standard, recent and more colours),
// with "No Color" in place of "Automatic".
function chooseHighlight(anchor) {
  colorPalette(anchor, {
    value: rgbToHex(currentStyle()?.backgroundColor) || '', empty: 'none', title: t('Highlight'),
    onPick: (color) => {
      if (color) {
        lastHighlight = color;
        highlightButton.setColor(color);
      }
      editor.setInlineStyle('background-color', color);
    },
  });
}

// Underline and strikethrough as in Word: the button applies the last chosen line, the arrow
// opens the line styles, the colour and (underline) the font dialog.
const lastLine = { underline: { style: '', thickness: '', color: '' }, strikeThrough: { style: '', thickness: '', color: '' } };

function toggleLine(command) {
  editor.setLine(command, editor.queryState(command) ? null : lastLine[command]);
  syncRibbon();
}

function applyLine(command, props) {
  lastLine[command] = props;
  editor.setLine(command, props);
  editor.focus();
  syncRibbon();
}

const LINE_STYLES = () => [
  ['underline', t('Single underline'), '', ''],
  ['underline', t('Double underline'), 'double', ''],
  ['underline', t('Thick underline'), '', THICK],
  ['underline', t('Dotted underline'), 'dotted', ''],
  ['underline', t('Dashed underline'), 'dashed', ''],
  ['underline', t('Wavy underline'), 'wavy', ''],
  ['underline', t('Thick dotted underline'), 'dotted', THICK],
  ['underline', t('Thick dashed underline'), 'dashed', THICK],
  ['underline', t('Thick wavy underline'), 'wavy', THICK],
  ['strikeThrough', t('Single strikethrough'), '', ''],
  ['strikeThrough', t('Double strikethrough'), 'double', ''],
  ['strikeThrough', t('Thick strikethrough'), '', THICK],
];
const THICK = '0.14em';

function lineMenu(command) {
  const current = editor.lineAtCursor(command);
  const css = command === 'underline' ? 'underline' : 'line-through';
  const items = LINE_STYLES().filter(([c]) => c === command).map(([, label, style, thickness]) => ({
    label,
    style: { textDecorationLine: css, textDecorationStyle: style || 'solid', textDecorationThickness: thickness || 'auto', textUnderlineOffset: '2px' },
    checked: !!current && current.style === style && (current.thickness === thickness || (!thickness && current.thickness === '')),
    run: () => applyLine(command, { ...(current || {}), color: current?.color || '', style, thickness }),
  }));
  items.push({ separator: true });
  if (command === 'underline') items.push({ label: t('More Underlines...'), icon: 'fontdialog', run: () => openFontDialog() });
  items.push({ label: command === 'underline' ? t('Underline Color') : t('Strikethrough Color'), icon: 'textcolor', run: () => {
    const anchor = document.querySelector(`[data-command="${command === 'underline' ? 'underline' : 'strike'}"]`) || document.body;
    colorPalette(anchor, {
      value: current?.color || '', title: command === 'underline' ? t('Underline Color') : t('Strikethrough Color'),
      onPick: (color) => applyLine(command, { ...(current || lastLine[command]), color }),
    });
  } });
  if (current) items.push({ label: command === 'underline' ? t('No Underline') : t('No Strikethrough'), run: () => { editor.setLine(command, null); editor.focus(); syncRibbon(); } });
  return items;
}

function rgbToHex(value) {
  return normalizeColor(value) || null;
}

async function characterSpacing() {
  const style = currentStyle();
  const current = style ? Math.round(100 + (parseFloat(style.letterSpacing) || 0) / parseFloat(style.fontSize) * 100) : 100;
  const value = await prompt(t('Character spacing'), t('Spacing in percent:'), current, { type: 'number', min: 50, max: 300 });
  if (value !== null) editor.setInlineStyle('letter-spacing', `${(value - 100) / 100}em`);
}

// Word's "Paragraph" dialog for the selected paragraphs: only the values that were changed in the
// dialog are applied, so that different paragraphs keep their other differences.
async function openParagraphDialog() {
  const block = editor.selectedBlocks()[0];
  if (!block) return;
  const cs = getComputedStyle(block);
  const pt = (v) => Math.round((parseFloat(v) || 0) * 0.75 * 10) / 10;
  const inline = block.style.lineHeight;
  const lineSpacing = atLeastPoints(inline) ? { rule: 'atLeast', value: atLeastPoints(inline) }
    : inline && !/^[\d.]+$/.test(inline) ? { rule: 'exact', value: pt(cs.lineHeight) }
    : { rule: 'multiple', value: cs.lineHeight === 'normal' ? 1 : Math.round(parseFloat(cs.lineHeight) / parseFloat(cs.fontSize) / SINGLE_LINE * 100) / 100 };
  const options = paragraphOptions(block);
  const current = {
    align: ['center', 'right', 'justify'].includes(cs.textAlign) ? cs.textAlign : cs.textAlign === 'end' ? 'right' : 'left',
    rtl: options.rtl, left: pt(block.style.marginLeft), right: pt(block.style.marginRight), firstLine: pt(cs.textIndent),
    before: pt(cs.marginTop), after: pt(cs.marginBottom), lineSpacing, ...options,
  };
  const r = await paragraphDialog(current);
  if (!r) return;
  const css = {};
  if (r.align !== current.align) css['text-align'] = r.align === 'left' ? null : r.align;
  if (r.left !== current.left) css['margin-left'] = r.left ? `${Math.round(r.left * 10) / 10}pt` : null;
  if (r.right !== current.right) css['margin-right'] = r.right ? `${Math.round(r.right * 10) / 10}pt` : null;
  if (r.firstLine !== current.firstLine) css['text-indent'] = r.firstLine ? `${Math.round(r.firstLine * 10) / 10}pt` : null;
  if (r.before !== current.before) css['margin-top'] = `${r.before}pt`;
  if (r.after !== current.after) css['margin-bottom'] = `${r.after}pt`;
  if (JSON.stringify(r.lineSpacing) !== JSON.stringify(current.lineSpacing)) {
    css['line-height'] = r.lineSpacing.rule === 'exact' ? `${r.lineSpacing.value}pt` : r.lineSpacing.rule === 'atLeast' ? atLeastCss(r.lineSpacing.value) : String(Math.round(r.lineSpacing.value * SINGLE_LINE * 1000) / 1000);
  }
  const changed = {};
  for (const key of ['rtl', 'keepNext', 'keepLines', 'pageBreakBefore', 'widowControl', 'noHyphen', 'shading']) {
    if (r[key] !== current[key]) changed[key] = r[key];
  }
  if (JSON.stringify(r.borders) !== JSON.stringify(current.borders)) changed.borders = r.borders;
  if (JSON.stringify(r.tabs) !== JSON.stringify(current.tabs)) changed.tabs = r.tabs;
  editor.history.record();
  if (Object.keys(css).length) editor.setBlockStyle(css);
  if (Object.keys(changed).length) editor.setParagraphOptions(changed);
  editor.history.record(true);
  view.schedule();
}

// A drop cap for the paragraph at the cursor.
async function openDropCap() {
  const block = editor.selectedBlocks()[0];
  if (!block || !block.textContent.trim()) {
    message(t('Drop Cap'), t('Place the cursor in a paragraph with text first.'));
    return;
  }
  const r = await dropCapDialog(dropCapOf(block));
  if (r === undefined) return;
  editor.setParagraphOptions({ dropCap: r });
  view.schedule();
}

// The borders menu of Home -> Paragraph (as in Word).
function bordersMenu() {
  const set = (sides) => {
    const block = editor.selectedBlocks()[0];
    const current = block ? paragraphOptions(block).borders : {};
    const any = Object.values(current)[0] || { style: 'solid', width: 0.75, color: '#000000' };
    const borders = {};
    for (const side of sides) borders[side] = { ...any, space: undefined };
    editor.setParagraphOptions({ borders });
    view.schedule();
  };
  const add = (side) => {
    const block = editor.selectedBlocks()[0];
    const current = block ? paragraphOptions(block).borders : {};
    const on = new Set(Object.keys(current));
    if (on.has(side)) on.delete(side);
    else on.add(side);
    set([...on]);
  };
  return [
    { label: t('Bottom border'), icon: 'borderbottom', run: () => add('bottom') },
    { label: t('Top border'), icon: 'bordertop', run: () => add('top') },
    { label: t('Left border'), icon: 'borderleft', run: () => add('left') },
    { label: t('Right border'), icon: 'borderright', run: () => add('right') },
    { label: t('No border'), icon: 'bordernone', run: () => set([]) },
    { label: t('Outside borders'), icon: 'borderoutside', run: () => set(['top', 'right', 'bottom', 'left']) },
    { separator: true },
    { label: t('Borders and Shading...'), run: () => openParagraphDialog() },
  ];
}

// The watermark menu of Design (presets as in Word).
function watermarkMenu() {
  const preset = (text) => ({ text, color: '#c0c0c0', layout: 'diagonal', font: '', semitransparent: true });
  return [
    ...[t('CONFIDENTIAL'), t('DRAFT'), t('SAMPLE'), t('URGENT'), t('DO NOT COPY')].map((text) => ({
      label: text, checked: view.page.watermark?.text === text, run: () => setPage({ watermark: preset(text) }),
    })),
    { separator: true },
    { label: t('Custom Watermark...'), run: () => openWatermark() },
    { label: t('Remove Watermark'), enabled: !!view.page.watermark, run: () => setPage({ watermark: null }) },
  ];
}

// Formatting marks: paragraph marks, tabs and hidden text (not printed).
function toggleMarks() {
  editor.root.classList.toggle('ws-show-marks');
  ribbon.update();
}

// Automatic hyphenation of the document (Layout -> Hyphenation).
function setHyphenation(on) {
  setPage({ hyphenate: on });
  view.schedule();
}

function choosePageColor(anchor) {
  colorPalette(anchor, {
    value: view.page.color || '', empty: 'none', title: t('Page Color'),
    onPick: (color) => setPage({ color: color || '' }),
  });
}

async function openPageBorders() {
  const r = await pageBorderDialog(view.page.border);
  if (r !== undefined) setPage({ border: r });
}

async function openWatermark() {
  const r = await watermarkDialog(view.page.watermark, fonts);
  if (r !== undefined) setPage({ watermark: r });
}

async function openFontDialog() {
  const cs = currentStyle();
  if (!cs) return;
  const line = cs.textDecorationLine || '';
  const ul = editor.lineAtCursor('underline');
  const current = {
    family: cs.fontFamily.split(',')[0].replace(/["']/g, '').trim(),
    size: Math.round(parseFloat(cs.fontSize) * 0.75 * 2) / 2,
    bold: Number(cs.fontWeight) >= 600, italic: cs.fontStyle === 'italic',
    underline: ul ? ul.style || 'solid' : 'none',
    underlineColor: ul?.color ? rgbToHex(ul.color) : null, color: rgbToHex(cs.color),
    strike: !!editor.lineAtCursor('strikeThrough'), overline: line.includes('overline'),
    caps: cs.fontVariantCaps === 'small-caps' ? 'small-caps' : (cs.textTransform !== 'none' ? cs.textTransform : 'none'),
    position: cs.verticalAlign === 'super' || cs.verticalAlign === 'sub' ? cs.verticalAlign
      : parseFloat(cs.verticalAlign) > 0 ? 'raised' : parseFloat(cs.verticalAlign) < 0 ? 'lowered' : 'baseline',
    positionBy: Math.abs(Math.round((parseFloat(cs.verticalAlign) || 0) * 0.75 * 2) / 2) || 3,
    fx: editor.effectsAtCursor(),
    spacing: Math.round((parseFloat(cs.letterSpacing) || 0) / parseFloat(cs.fontSize) * 100),
    scale: parseFloat(cs.fontStretch) || 100, kerning: cs.fontKerning !== 'none',
    features: cs.fontFeatureSettings || '',
  };
  const r = await fontDialog(current, fonts);
  if (!r) return;
  // Only the properties that were changed in the dialog are applied.
  const before = fontProps(current);
  for (const [p, v] of Object.entries(fontProps(r))) {
    if (v !== before[p] && (v !== '' || p === 'color')) editor.setInlineStyle(p, v);
  }
  // underline and strikethrough: <u> and <s> with their own line styles (see lineMenu)
  if (r.underline !== current.underline || (r.underlineColor || null) !== current.underlineColor) {
    editor.setLine('underline', r.underline === 'none' ? null
      : { style: r.underline === 'solid' ? '' : r.underline, thickness: ul?.thickness || '', color: r.underlineColor || '' });
  }
  if (r.strike !== current.strike) editor.setLine('strikeThrough', r.strike ? lastLine.strikeThrough : null);
  if ([...r.fx].sort().join(' ') !== [...current.fx].sort().join(' ')) editor.setEffects(r.fx);
}

// The CSS properties of the values of the font dialog.
function fontProps(r) {
  return {
    'font-family': r.family ? quoteFamily(r.family) : '', 'font-size': `${r.size}pt`,
    'font-weight': r.bold ? 'bold' : 'normal', 'font-style': r.italic ? 'italic' : 'normal',
    'text-decoration-line': r.overline ? 'overline' : 'none',
    color: r.color || '', 'font-variant-caps': r.caps === 'small-caps' ? 'small-caps' : 'normal',
    'text-transform': ['uppercase', 'lowercase', 'capitalize'].includes(r.caps) ? r.caps : 'none',
    'vertical-align': r.position === 'raised' ? `${r.positionBy}pt` : r.position === 'lowered' ? `${-r.positionBy}pt` : r.position,
    'letter-spacing': r.spacing ? `${r.spacing / 100}em` : 'normal',
    'font-stretch': `${r.scale}%`, 'font-kerning': r.kerning ? 'auto' : 'none',
    'font-feature-settings': r.features || 'normal',
  };
}

function codeCommand(name) {
  codeView.focus();
  if (name === 'selectAll') codeView.input.select();
  else document.execCommand(name);
}

async function pasteFromClipboard(mode) {
  if (doc.kind === 'code') {
    codeView.focus();
    const clip = await readClipboard();
    if (clip.text) document.execCommand('insertText', false, clip.text);
    return;
  }
  editor.focus();
  // The web view does not let the page read the clipboard: the program reads it.
  const clip = await readClipboard();
  editor.paste(clip, mode || editor.pasteMode);
}

// The paste options of Word: in the menu of the Paste button and in the button that appears
// after pasting (Ctrl opens it; K, M and T choose).
const PASTE_MODES = () => {
  const modes = [['keep', t('Keep Source Formatting'), 'pastekeep'], ['merge', t('Merge Formatting'), 'pastemerge'], ['text', t('Keep Text Only'), 'pastetext']];
  // the key of each option: the first letter of its name (K, M, T; in German U, A, N), or 1-3
  const letters = modes.map(([, label]) => label[0].toUpperCase());
  const unique = new Set(letters).size === letters.length;
  return modes.map((m, i) => [...m, unique ? letters[i] : String(i + 1)]);
};

function pasteMenu() {
  return [
    ...PASTE_MODES().map(([mode, label, iconName, key]) => ({ label: `${label} (${key})`, icon: iconName, run: () => pasteFromClipboard(mode) })),
    { separator: true },
    { label: t('Default paste:'), enabled: false, run: () => {} },
    ...PASTE_MODES().map(([mode, label]) => ({
      label: `   ${label}`, checked: editor.pasteMode === mode,
      run: () => {
        editor.pasteMode = mode;
        settings.pasteMode = mode;
        ws.setSettings({ pasteMode: mode });
      },
    })),
  ];
}

let pasteOptions = null;   // {button, clip, mode}

function hidePasteOptions() {
  pasteOptions?.button.remove();
  pasteOptions = null;
}

function showPasteOptions(clip, mode) {
  hidePasteOptions();
  if (clip.html === '' && !clip.text) return;
  // the place of the cursor (a collapsed range has no box in WebKit at the end of a text)
  const sel = window.getSelection();
  if (!sel.rangeCount) return;
  const r = sel.getRangeAt(0);
  let rect = r.getClientRects()[0] || r.getBoundingClientRect();
  if (!rect || (!rect.width && !rect.height && !rect.left)) {
    const node = r.startContainer;
    const before = node.nodeType === Node.TEXT_NODE ? node : node.childNodes[r.startOffset - 1];
    if (before) {
      const m = document.createRange();
      m.selectNodeContents(before);
      const rects = before.nodeType === Node.TEXT_NODE ? m.getClientRects() : [before.getBoundingClientRect()];
      rect = rects[rects.length - 1];
    }
  }
  if (!rect || (!rect.width && !rect.height && !rect.left)) return;
  const button = el('button', {
    type: 'button', class: 'paste-options', title: t('Paste Options'), 'aria-label': t('Paste Options'),
    onmousedown: (e) => e.preventDefault(),
    onclick: () => openPasteOptions(),
  }, icon('paste', 16), el('span', null, `(${navigator.platform.startsWith('Mac') ? '⌘' : t('Ctrl')})`), el('span', null, '▾'));
  button.style.left = `${Math.min(window.innerWidth - 90, rect.right + 4)}px`;
  button.style.top = `${Math.min(window.innerHeight - 30, rect.bottom + 2)}px`;
  document.body.append(button);
  pasteOptions = { button, clip, mode };
}

function openPasteOptions() {
  if (!pasteOptions) return;
  const { clip, mode: current } = pasteOptions;
  const menu = popupMenu(pasteOptions.button, PASTE_MODES().filter(([mode]) => clip.html || mode === 'text').map(([mode, label, iconName, key]) => ({
    label: `${label} (${key})`, icon: iconName, checked: mode === current, run: () => repaste(mode),
  })));
  menu.classList.add('paste-menu');
}

function repaste(mode) {
  if (!pasteOptions) return;
  const { clip, mode: current } = pasteOptions;
  if (mode === current) return;
  editor.repaste(clip, mode);
}

async function readClipboard() {
  try {
    const clip = await ws.readClipboard();
    if (clip && (clip.text || clip.html)) return clip;
  } catch {
    // not available on this system
  }
  try {
    return { text: await navigator.clipboard.readText(), html: '' };
  } catch {
    return { text: '', html: '' };
  }
}

// ---------------------------------------------------------------------------
// Insert
// ---------------------------------------------------------------------------

async function insertTable() {
  const size = await insertTableDialog();
  if (!size) return;
  const table = tables.createTable(size.rows, size.columns);
  editor.insertBlock(table);
  const first = table.querySelector('td');
  if (first) placeCaret(first, true);
}

async function insertImage() {
  const file = await ws.pickFile([{ name: plain(t('Insert image')), extensions: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg'] }]);
  if (!file) return;
  const ext = file.name.split('.').pop().toLowerCase();
  const type = { jpg: 'jpeg', jpeg: 'jpeg', png: 'png', gif: 'gif', bmp: 'bmp', webp: 'webp', svg: 'svg+xml' }[ext] || 'png';
  const blob = new Blob([file.data], { type: `image/${type}` });
  editor.insertImageFile(new File([blob], file.name, { type: blob.type }));
}

// ---------------------------------------------------------------------------
// Audio and video
// ---------------------------------------------------------------------------

const mediaPlayer = new MediaPlayer();

const recorder = systemRecorder(ws);

function mediaItemOf(img) {
  return img?.dataset.media ? doc.media.get(img.dataset.media) : null;
}

// a picture that stands for audio, video or an online video
function isMediaPicture(img) {
  return !!(img && (mediaItemOf(img) || img.dataset.mediaUrl));
}

async function pickMediaFile() {
  const all = [...AUDIO_EXTENSIONS, ...VIDEO_EXTENSIONS];
  try {
    return await ws.pickFile([{ name: plain(t('Audio and video (%1);;All files (*)', '')).split(' (')[0], extensions: all }]);
  } catch {
    message(t('Insert audio or video'), t('The file is too large.'));
    return null;
  }
}

// Adds a media file to the document and puts its picture at the cursor.
async function addMediaFile(name, data) {
  if (!data?.length) return;
  if (data.length > MAX_MEDIA_SIZE) {
    message(t('Insert audio or video'), t('The file is too large.'));
    return;
  }
  const item = { name, video: isVideoFile(name), data };
  const poster = await posterOf(item);
  const id = doc.media.add(item);
  // Shown at three quarters of its size in pixels (like a picture of 96 dpi in points).
  const scale = Math.min(0.75, 420 / poster.width);
  editor.insertImage(poster.src, poster.width * scale, poster.height * scale, { media: String(id) });
}

async function insertMedia() {
  const file = await pickMediaFile();
  if (file) await addMediaFile(file.name, file.data);
}

async function insertOnlineVideo() {
  const result = await onlineVideoDialog();
  if (!result) return;
  const poster = onlinePoster(result.info, result.title);
  editor.insertImage(poster.src, poster.width * 0.75, poster.height * 0.75, { mediaUrl: result.info.url });
  const img = [...editor.root.querySelectorAll('img[data-media-url]')].find((i) => i.src === poster.src);
  if (img) mediaEdit(() => img.setAttribute('alt', result.title || `${t('Video:')} ${result.info.provider}`));
}

async function recordAudio() {
  const result = await recordDialog(recorder);
  if (!result) return;
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '-');
  await addMediaFile(`${t('Recording')} ${stamp}.${result.extension}`, result.data);
}

function openOnlineVideo(img) {
  const info = img?.dataset.mediaUrl ? parseOnlineVideo(img.dataset.mediaUrl) : null;
  if (!info) return;
  const start = Number(img.dataset.mediaStart) || 0;
  let url = info.url;
  if (start && info.provider === 'YouTube') url = `https://www.youtube.com/watch?v=${info.id}&t=${Math.round(start)}s`;
  else if (start && info.provider === 'Vimeo') url = `${info.url}#t=${Math.round(start)}s`;
  ws.openExternal(url);
}

function playMedia(img) {
  if (img?.dataset.mediaUrl) {
    openOnlineVideo(img);
    return;
  }
  const item = mediaItemOf(img);
  if (item) mediaPlayer.open(img, item);
}

// A change of the media picture as one step to undo.
function mediaEdit(fn) {
  editor.edit(fn);
  ribbon.update();
}

async function editPlayback() {
  const img = editor.currentImage();
  const item = mediaItemOf(img);
  if (!item) return;
  const o = await playbackDialog(item, mediaOptions(img));
  if (!o) return;
  mediaEdit(() => setMediaOptions(img, o));
}

function toggleMediaOption(which) {
  const img = editor.currentImage();
  if (!mediaItemOf(img)) return;
  const o = mediaOptions(img);
  if (which === 'muted') o.muted = !o.muted;
  else o.loop = o.loop === which ? '' : which;
  mediaEdit(() => setMediaOptions(img, o));
}

function volumeMenu() {
  const img = editor.currentImage();
  const o = mediaOptions(img);
  return [[100, t('High')], [60, t('Medium')], [30, t('Low')], [0, t('Mute')]].map(([v, label]) => ({
    label: v ? `${label} (${v} %)` : label, checked: v ? !o.muted && o.volume === v : o.muted || o.volume === 0,
    run: () => {
      if (!mediaItemOf(img)) return;
      mediaEdit(() => setMediaOptions(img, { ...mediaOptions(img), volume: v || mediaOptions(img).volume, muted: v === 0 }));
    },
  }));
}

// The picture of a video: a frame of it or a picture from a file (the shown size is kept).
async function choosePosterFrame() {
  const img = editor.currentImage();
  const item = mediaItemOf(img);
  if (!item?.video && !img?.dataset.mediaUrl) return;
  const choice = item?.video ? await posterFrameDialog(item) : { file: true };
  if (!choice) return;
  let src = null;
  if (choice.file) {
    const file = await ws.pickFile([{ name: plain(t('Insert image')), extensions: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp'] }]);
    if (!file) return;
    const ext = file.name.split('.').pop().toLowerCase();
    const type = { jpg: 'jpeg', jpeg: 'jpeg', gif: 'gif', bmp: 'bmp', webp: 'webp' }[ext] || 'png';
    src = await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.readAsDataURL(new Blob([file.data], { type: `image/${type}` }));
    });
  } else {
    src = (await posterOf(item, choice.time)).src;
  }
  const width = Number(img.getAttribute('width')) || img.width;
  const probe = new Image();
  probe.src = src;
  await probe.decode().catch(() => {});
  mediaEdit(() => {
    img.src = src;
    if (width && probe.naturalWidth) {
      img.setAttribute('width', String(Math.round(width)));
      img.setAttribute('height', String(Math.round(width * probe.naturalHeight / probe.naturalWidth)));
    }
  });
}

async function replaceMedia() {
  const img = editor.currentImage();
  if (!mediaItemOf(img)) return;
  const file = await pickMediaFile();
  if (!file) return;
  if (file.data.length > MAX_MEDIA_SIZE) {
    message(t('Insert audio or video'), t('The file is too large.'));
    return;
  }
  const item = { name: file.name, video: isVideoFile(file.name), data: file.data };
  const poster = await posterOf(item);
  const width = Number(img.getAttribute('width')) || poster.width * 0.75;
  const id = String(doc.media.add(item));
  mediaEdit(() => {
    img.dataset.media = id;
    img.src = poster.src;
    img.setAttribute('width', String(Math.round(width)));
    img.setAttribute('height', String(Math.round(width * poster.height / poster.width)));
    setMediaOptions(img, { ...mediaOptions(img), start: 0, end: 0 });
  });
}

async function saveMediaAs() {
  const item = mediaItemOf(editor.currentImage());
  if (!item) return;
  const ext = item.name.includes('.') ? item.name.split('.').pop().toLowerCase() : 'bin';
  const path = await ws.saveDialog(item.name, [{ name: ext.toUpperCase(), extensions: [ext] }]);
  if (!path) return;
  await ws.writeFile(path, item.data, false);
  toast(t('Media saved'));
}

async function insertShape() {
  const shape = await shapeDialog();
  if (!shape) return;
  editor.insertImage(images.drawShape(shape), shape.width, shape.height);
}

// ---------------------------------------------------------------------------
// Formulas
// ---------------------------------------------------------------------------

// Inserts a formula at the cursor, or edits the one given (or the one selected).
async function editEquation(existing = null) {
  const r = editor.range() || editor.lastRange;
  const target = existing || (r && mathOf(r.startContainer)) || null;
  const result = await equationDialog(target?.dataset.math || '', target?.dataset.display === 'block');
  if (!result || !result.source) return;
  const span = createMath(result.source, result.display);
  editor.edit(() => {
    if (target && target.isConnected) {
      target.replaceWith(span);
    } else {
      const range = r && editor.root.contains(r.startContainer) ? r : null;
      if (range) {
        range.deleteContents();
        range.insertNode(span);
      } else {
        (editor.root.lastElementChild || editor.root).append(span);
      }
    }
    // the cursor after the formula (with a character to stand on at the end of a paragraph)
    if (!span.nextSibling) span.after(document.createTextNode('\u200b'));
    const after = document.createRange();
    after.setStartAfter(span);
    after.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(after);
  });
  editor.root.focus();
}

// ---------------------------------------------------------------------------
// Text boxes
// ---------------------------------------------------------------------------

function currentTextBox() {
  return textBoxOf(cursorNode());
}

function insertTextBox() {
  const box = createTextBox({ wrap: 'right' });
  editor.insertBlock(box, { after: false });
  const r = document.createRange();
  r.setStart(box.firstElementChild, 0);
  r.collapse(true);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
  editor.root.focus();
}

async function editTextBox(box = currentTextBox()) {
  if (!box) return;
  const props = await textBoxDialog(textBoxProps(box), t('Text box properties...').replace(/\.\.\.$/, ''));
  if (props) editor.edit(() => applyTextBoxProps(box, props));
}

function removeTextBox(box) {
  editor.edit(() => box.remove());
}

function textBoxMenu(event) {
  const box = textBoxOf(event.target);
  if (!box || !editor.root.contains(box)) return false;
  event.preventDefault();
  const anchor = { getBoundingClientRect: () => new DOMRect(event.clientX, event.clientY, 0, 0) };
  popupMenu(anchor, [
    { label: t('Text box properties...'), run: () => editTextBox(box) },
    { label: t('Delete text box'), run: () => removeTextBox(box) },
  ]);
  return true;
}

// Resizing a box with its handle (CSS resize) changes its style outside of an edit: the new size
// is applied again as one step that can be undone.
function watchTextBoxResize(event) {
  const box = event.target;
  if (event.button !== 0 || !isTextBox(box)) return;
  const before = { width: box.style.width, height: box.style.height };
  const up = () => {
    document.removeEventListener('mouseup', up, true);
    const after = { width: box.style.width, height: box.style.height };
    if (after.width === before.width && after.height === before.height) return;
    box.style.width = before.width;
    box.style.height = before.height;
    editor.edit(() => {
      box.style.width = after.width;
      if (after.height) box.style.height = after.height;
      else box.style.removeProperty('height');
    });
  };
  document.addEventListener('mouseup', up, true);
}

async function insertLink() {
  const r = editor.range() || editor.lastRange;
  const existing = r && (r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement).closest('a');
  const url = await prompt(t('Link...').replace(/\.\.\.$/, ''), 'URL:', existing?.getAttribute('href') || 'https://');
  if (url === null) return;
  if (!url.trim()) {
    editor.exec('unlink');
    return;
  }
  let href;
  try {
    href = new URL(url.trim()).href;
  } catch {
    href = new URL(`https://${url.trim()}`).href;
  }
  if (r && r.collapsed) editor.edit(() => document.execCommand('insertHTML', false, `<a href="${href.replace(/"/g, '&quot;')}">${href.replace(/</g, '&lt;')}</a>`));
  else editor.exec('createLink', href);
}

// ---------------------------------------------------------------------------
// Text columns
// ---------------------------------------------------------------------------

function cursorNode() {
  const r = editor.range() || editor.lastRange;
  return r && editor.root.contains(r.startContainer) ? r.startContainer : null;
}

function currentColumns() {
  const section = sectionOf(editor.root, cursorNode());
  return section ? parseColumns(section.dataset.columns) : equalColumns(1);
}

function setColumns(def, scope, node = cursorNode()) {
  if (!node) {
    message(t('Columns'), t('Columns can only be set in the text of the document.'));
    return;
  }
  editor.edit(() => applyColumns(editor.root, def, scope, node));
  view.layoutNow();
  if (scope === 'here' && def.count > 1) toast(t('The new columns start on a new page.'));
}

async function moreColumns() {
  const node = cursorNode();
  const result = await columnsDialog(currentColumns(), !!sectionOf(editor.root, node));
  if (result) setColumns(result.def, result.scope, node);
}

// ---------------------------------------------------------------------------
// Reference management
// ---------------------------------------------------------------------------

const sourceFiles = {
  pick: (filters) => ws.pickFile(filters),
  save: (name, filters) => ws.saveDialog(doc.path ? doc.path.replace(/[^\\/]*$/, name) : name, filters),
  write: (path, text) => ws.writeFile(path, new TextEncoder().encode(text), false),
};

async function manageSources() {
  const library = await libraryDialog(doc.library, sourceFiles);
  if (!library) return;
  doc.library = library;
  markModified(true);
  refreshCitations(false);
}

// Writes the citations and the reference list again (one undo step, only if something changed).
function refreshCitations(always) {
  const probe = editor.root.cloneNode(true);
  if (!updateCitations(probe, doc.library, t) && !always) return;
  editor.edit(() => updateCitations(editor.root, doc.library, t));
}

// The citation in or selected by a range.
function citationIn(range) {
  if (!range) return null;
  const node = range.startContainer;
  const element = node?.nodeType === Node.TEXT_NODE ? node.parentElement : node;
  const inside = element?.closest?.('span[data-cite]');
  if (inside) return inside;
  const selected = node?.nodeType === Node.ELEMENT_NODE ? node.childNodes[range.startOffset] : null;
  return selected?.matches?.('span[data-cite]') && range.toString() === selected.textContent ? selected : null;
}

async function insertCitation() {
  const saved = (editor.range() || editor.lastRange)?.cloneRange();
  if (doc.library.isEmpty) {
    await manageSources();
    if (doc.library.isEmpty) return;
  }
  const existing = citationIn(saved);
  const old = existing ? parseCite(existing.dataset.cite) : null;
  const result = await citationDialog(doc.library, old?.keys, old?.locator);
  if (!result) return;
  editor.edit(() => {
    if (existing) {
      existing.dataset.cite = makeCite(result.keys, result.locator);
    } else {
      const span = document.createElement('span');
      span.dataset.cite = makeCite(result.keys, result.locator);
      span.textContent = '\u2026';
      const r = saved && editor.root.contains(saved.startContainer) ? saved : editor.range();
      if (!r) return;
      r.deleteContents();
      r.insertNode(span);
      // The cursor goes behind the citation (into a text node, so that typing is not part of it).
      const after = document.createTextNode('');
      span.after(after);
      placeCaret(after, false);
    }
    updateCitations(editor.root, doc.library, t);
  });
}

function insertBibliography() {
  if (editor.root.querySelector('[data-bibliography]')) {
    refreshCitations(true);
    return;
  }
  editor.edit(() => {
    const p = document.createElement('p');
    p.dataset.bibliography = '1';
    const r = editor.range() || editor.lastRange;
    let block = r ? editor.blockOf(r.startContainer) : null;
    while (block && block.parentElement !== editor.root && !isSection(block.parentElement)) block = block.parentElement;
    if (block) block.before(p);
    else editor.root.append(p);
    updateCitations(editor.root, doc.library, t);
  });
}

function insertToc() {
  const headings = [...editor.root.querySelectorAll('h1, h2, h3, h4, h5, h6')];
  if (!headings.length) {
    message(t('Table of contents'), t('The document has no headings. Apply a heading style first.'));
    return;
  }
  editor.edit(() => {
    const old = [...editor.root.querySelectorAll('p[data-toc="1"]')];
    const entries = headings.map((h) => {
      const p = document.createElement('p');
      p.dataset.toc = '1';
      p.dataset.level = h.nodeName[1];
      const page = view.printLayout ? view.pageOf(h) + Number(view.hf.firstNumber || 1) : '';
      const number = h.getAttribute('data-hn');
      p.append(el('span', { class: 'ws-toc-text' }, `${number ? `${number} ` : ''}${h.textContent.trim() || t('(empty heading)')}`),
        el('span', { class: 'ws-toc-page' }, String(page)));
      return p;
    });
    const fragment = document.createDocumentFragment();
    fragment.append(...entries);
    if (old.length) {
      old[0].before(fragment);
      old.forEach((p) => p.remove());
    } else {
      const r = editor.range() || editor.lastRange;
      let block = r ? editor.blockOf(r.startContainer) : editor.root.firstElementChild;
      while (block && block.parentElement !== editor.root && !isSection(block.parentElement)) block = block.parentElement;
      if (block) block.before(fragment);
      else editor.root.prepend(fragment);
    }
  });
  // The page numbers are right only after the layout: update them once more.
  requestAnimationFrame(() => {
    view.layoutNow();
    const entries = [...editor.root.querySelectorAll('p[data-toc="1"]')];
    entries.forEach((p, i) => {
      const page = p.querySelector('.ws-toc-page');
      if (page && headings[i] && view.printLayout) page.textContent = String(view.pageOf(headings[i]) + Number(view.hf.firstNumber || 1));
    });
  });
}

// ---------------------------------------------------------------------------
// Headers and footers
// ---------------------------------------------------------------------------

function editHeaderFooter(part) {
  if (!view.printLayout) setView('print');
  const page = view.visiblePage();
  const sheet = view.sheets.children[page];
  const node = sheet?.querySelector(part === 'header' ? '.sheet-header' : '.sheet-footer');
  if (node) startHeaderFooterEditing(node);
}

function startHeaderFooterEditing(node) {
  if (view.hfEditing) finishHeaderFooterEditing();
  const part = node.dataset.part;
  const kind = node.dataset.kind;
  view.hfEditing = { node, part, kind };
  node.innerHTML = view.hf[part][kind] || '<p><br></p>';
  node.contentEditable = 'true';
  editor.areas.add(node);
  node.classList.add('editing');
  document.body.classList.add('hf-editing');
  node.focus();
  placeCaret(node, false);
  const finish = (e) => {
    if (e.type === 'keydown' && e.key !== 'Escape') return;
    if (e.type === 'mousedown' && node.contains(e.target)) return;
    document.removeEventListener('mousedown', finish, true);
    node.removeEventListener('keydown', finish);
    finishHeaderFooterEditing();
  };
  node.addEventListener('keydown', finish);
  setTimeout(() => document.addEventListener('mousedown', finish, true), 0);
  toast(`${t(part === 'header' ? 'Header' : 'Footer')}: Esc`);
}

function finishHeaderFooterEditing() {
  const editing = view.hfEditing;
  if (!editing) return;
  const { node, part, kind } = editing;
  const holder = document.createElement('div');
  holder.innerHTML = node.innerHTML;
  const html = holder.textContent.trim() || holder.querySelector('img') ? holder.innerHTML : '';
  if (html !== (view.hf[part][kind] || '')) {
    view.hf[part][kind] = html;
    markModified(true);
  }
  node.contentEditable = 'false';
  editor.areas.delete(node);
  node.classList.remove('editing');
  document.body.classList.remove('hf-editing');
  view.hfEditing = null;
  view.layoutNow();
  editor.focus();
}

function pageNumberMenu() {
  const anchor = document.querySelector('.rb-button[aria-label="' + CSS.escape(commands.pageNumber.label) + '"]') || document.body;
  const add = (part, align) => () => {
    const text = `<p style="text-align:${align}">{PAGE}</p>`;
    view.hf[part].primary = text;
    if (view.hf.differentFirstPage) view.hf[part].first = text;
    if (view.hf.differentOddEven) view.hf[part].even = text;
    view.layoutNow();
    markModified(true);
  };
  popupMenu(anchor, [
    { label: `${t('Header')}: ${t('Left')}`, icon: 'alignleft', run: add('header', 'left') },
    { label: `${t('Header')}: ${t('Center')}`, icon: 'aligncenter', run: add('header', 'center') },
    { label: `${t('Header')}: ${t('Right')}`, icon: 'alignright', run: add('header', 'right') },
    { separator: true },
    { label: `${t('Footer')}: ${t('Left')}`, icon: 'alignleft', run: add('footer', 'left') },
    { label: `${t('Footer')}: ${t('Center')}`, icon: 'aligncenter', run: add('footer', 'center') },
    { label: `${t('Footer')}: ${t('Right')}`, icon: 'alignright', run: add('footer', 'right') },
    { separator: true },
    { label: t('Page %1 of %2', '{PAGE}', '{PAGES}'), run: () => {
      view.hf.footer.primary = `<p style="text-align:center">${t('Page %1 of %2', '{PAGE}', '{PAGES}')}</p>`;
      view.layoutNow();
      markModified(true);
    } },
    { separator: true },
    { label: t('Options...'), run: () => headerFooterOptions() },
  ]);
}

async function headerFooterOptions() {
  const result = await headerFooterOptionsDialog(view.hf);
  if (!result) return;
  Object.assign(view.hf, result);
  view.layoutNow();
  markModified(true);
}

// ---------------------------------------------------------------------------
// Page setup
// ---------------------------------------------------------------------------

function setPage(patch) {
  const page = { ...view.page, ...patch, margins: { ...view.page.margins, ...(patch.margins || {}) } };
  if (patch.size && PAPER_SIZES[patch.size]) [page.width, page.height] = PAPER_SIZES[patch.size];
  view.setPage(page);
  markModified(true);
  ribbon.update();
}

function setOrientation(orientation) {
  setPage({ orientation });
}

async function pageSetup() {
  const result = await pageSetupDialog(view.page);
  if (result) setPage(result);
}

// ---------------------------------------------------------------------------
// Tables and pictures
// ---------------------------------------------------------------------------

// The cells of the selection (or the cell of the cursor).
function selectedCells(cell) {
  const r = editor.range() || editor.lastRange;
  if (!r || r.collapsed) return [cell];
  const all = tables.cellsOfTable(cell);
  const selected = all.filter((c) => r.intersectsNode(c));
  return selected.length ? selected : [cell];
}

function mergeCells() {
  const cell = editor.currentCell();
  if (!cell) {
    message(t('Table'), t('Place the cursor in a table first.'));
    return;
  }
  const r = editor.range() || editor.lastRange;
  const endNode = r.endContainer.nodeType === 1 ? r.endContainer : r.endContainer.parentElement;
  let other = endNode.closest('td, th');
  if (!other || other === cell) {
    // without a selection over several cells: merge with the cell to the right
    other = cell.nextElementSibling;
  }
  if (!other) return;
  editor.edit(() => tables.mergeCells(cell, other));
}

async function columnWidth() {
  const cell = editor.currentCell();
  if (!cell) return message(t('Table'), t('Place the cursor in a table first.'));
  const cm = await prompt(t('Column width'), t('Width in centimetres:'), (cell.offsetWidth / (96 / 2.54)).toFixed(2),
    { type: 'number', min: 0.2, max: 100, step: 0.1 });
  if (cm) editor.edit(() => tables.setColumnWidth(cell, cm * 96 / 2.54));
}

async function rowHeight() {
  const cell = editor.currentCell();
  if (!cell) return message(t('Table'), t('Place the cursor in a table first.'));
  const cm = await prompt(t('Row height'), t('Height in centimetres:'), (cell.closest('tr').offsetHeight / (96 / 2.54)).toFixed(2),
    { type: 'number', min: 0, max: 100, step: 0.1 });
  if (cm !== null) editor.edit(() => tables.setRowHeight(cell, cm * 96 / 2.54));
}

function commandAnchor(id) {
  return document.querySelector('.rb-button[aria-label="' + CSS.escape(commands[id].label) + '"]:not([hidden])') || document.body;
}

async function cellColor() {
  const cell = editor.currentCell();
  if (!cell) return message(t('Table'), t('Place the cursor in a table first.'));
  colorPalette(commandAnchor('cellColor'), {
    value: rgbToHex(getComputedStyle(cell).backgroundColor) || '', empty: 'none', title: t('Cell color...'),
    onPick: (color) => editor.edit(() => tables.setCellStyle(selectedCells(cell), { 'background-color': color || '' })),
  });
}

async function borderColor() {
  const cell = editor.currentCell();
  if (!cell) return message(t('Table'), t('Place the cursor in a table first.'));
  colorPalette(commandAnchor('borderColor'), {
    value: rgbToHex(getComputedStyle(cell).borderTopColor) || '', title: t('Border color...'),
    onPick: (color) => editor.edit(() => tables.setCellStyle(tables.cellsOfTable(cell), { 'border-color': color || '#000000' })),
  });
}

async function borderWidth() {
  const cell = editor.currentCell();
  if (!cell) return message(t('Table'), t('Place the cursor in a table first.'));
  const px = await prompt(t('Border width'), t('Width in pixels:'), parseFloat(getComputedStyle(cell).borderTopWidth) || 1,
    { type: 'number', min: 0, max: 20 });
  if (px === null) return;
  editor.edit(() => {
    const color = getComputedStyle(cell).borderTopColor;
    tables.setCellStyle(tables.cellsOfTable(cell), { border: px ? `${px}px solid ${color}` : 'none' });
  });
}

async function exportTable() {
  const cell = editor.currentCell();
  if (!cell) return message(t('Table'), t('Place the cursor in a table first.'));
  const path = await ws.saveDialog('table.xlsx', [
    { name: t('Excel workbook'), extensions: ['xlsx'] },
    { name: t('OpenDocument spreadsheet'), extensions: ['ods'] },
    { name: t('Excel 97-2003 workbook'), extensions: ['xls'] },
    { name: t('CSV file'), extensions: ['csv'] },
  ]);
  if (!path) return;
  const extension = (/\.([^.\\/]+)$/.exec(path)?.[1] || 'csv').toLowerCase();
  const data = await exportSheet(cell.closest('table'), extension);
  await ws.writeFile(path, data, false);
  toast(t('Table exported'));
}

// The table of the cursor (with a message when there is none).
function currentTable() {
  const cell = editor.currentCell();
  if (!cell) {
    message(t('Table'), t('Place the cursor in a table first.'));
    return null;
  }
  return cell.closest('table');
}

const LOOK_LABELS = () => ({
  header: t('Header row'), total: t('Total row'), banded: t('Banded rows'),
  first: t('First column'), last: t('Last column'), bandedColumns: t('Banded columns'),
});

function tableStyleLabel(id) {
  if (id === 'grid') return t('Table Grid');
  if (id === 'plain') return t('Plain Table');
  if (id === 'simple') return t('Simple Table');
  const [family, color] = id.split('-');
  const families = { light: t('Light'), list: t('List'), gridcolor: t('Grid'), dark: t('Dark') };
  const colors = { blue: t('Blue'), orange: t('Orange'), gray: t('Gray'), gold: t('Gold'), green: t('Green'), teal: t('Teal') };
  return `${families[family] || family} – ${colors[color] || color}`;
}

// A small table drawn with a style (for the gallery).
function tableStylePreview(id, look) {
  const table = tables.createTable(4, 5);
  table.className = 'table-style-preview';
  table.style.width = '';
  table.querySelector(':scope > colgroup')?.remove();
  for (const cell of table.querySelectorAll('td')) cell.replaceChildren();
  tables.applyTableStyle(table, id, look);
  table.removeAttribute('data-table-style');
  table.removeAttribute('data-table-look');
  return table;
}

// Table styles with the style options (Word's "Table Style Options").
function tableStylesMenu(anchor) {
  const table = currentTable();
  if (!table) return;
  const look = tables.tableLook(table);
  const current = table.getAttribute('data-table-style');
  const grid = el('div', { class: 'table-style-grid' }, tables.tableStyleIds().map((id) => el('button', {
    type: 'button', class: 'table-style-item' + (id === current ? ' checked' : ''), title: tableStyleLabel(id),
    'aria-label': tableStyleLabel(id), 'data-table-style': id,
    onmousedown: (e) => e.preventDefault(),
    onclick: () => runFromMenu(() => editor.edit(() => tables.applyTableStyle(table, id, look))),
  }, tableStylePreview(id, look))));
  const labels = LOOK_LABELS();
  const options = tables.LOOK_OPTIONS.map((k) => ({
    label: labels[k], checked: look.includes(k),
    run: () => {
      const next = look.includes(k) ? look.filter((x) => x !== k) : [...look, k];
      editor.edit(() => {
        if (table.hasAttribute('data-table-style')) tables.applyTableStyle(table, undefined, next);
        else table.setAttribute('data-table-look', next.join(' '));
      });
    },
  }));
  popupMenu(anchor, [{ element: grid }, { separator: true }, ...options, { separator: true },
    { label: t('Clear table style'), icon: 'clearformat', enabled: !!current, run: () => editor.edit(() => tables.clearTableStyle(table)) }]);
}

async function tablePropertiesCommand() {
  const table = currentTable();
  if (!table) return;
  const result = await tablePropertiesDialog(tables.tableProperties(table));
  if (result) editor.edit(() => tables.setTableProperties(table, result));
}

function autoFitMenu() {
  const run = (mode) => () => {
    const table = currentTable();
    if (table) editor.edit(() => tables.autoFit(table, mode));
  };
  return [
    { label: t('AutoFit contents'), icon: 'autofitcontents', run: run('contents') },
    { label: t('AutoFit window'), icon: 'autofitwindow', run: run('window') },
    { label: t('Fixed column width'), icon: 'colwidth', run: run('fixed') },
    { separator: true },
    { label: t('Distribute rows'), icon: 'distributerows', run: () => { const tb = currentTable(); if (tb) editor.edit(() => tables.distributeRows(tb)); } },
    { label: t('Distribute columns'), icon: 'distributecols', run: () => { const tb = currentTable(); if (tb) editor.edit(() => tables.distributeColumns(tb)); } },
  ];
}

function cellBordersMenu() {
  const presets = [
    ['all', t('All borders'), 'borderall'], ['outside', t('Outside borders'), 'borderoutside'],
    ['inside', t('Inside borders'), 'borderinside'], ['none', t('No border'), 'bordernone'],
    ['top', t('Top border'), 'bordertop'], ['bottom', t('Bottom border'), 'borderbottom'],
    ['left', t('Left border'), 'borderleft'], ['right', t('Right border'), 'borderright'],
    ['insideH', t('Inside horizontal border'), 'borderinsideh'], ['insideV', t('Inside vertical border'), 'borderinsidev'],
  ];
  return presets.map(([preset, label, iconName]) => ({
    label, icon: iconName,
    run: () => {
      const cell = editor.currentCell();
      if (!cell) return message(t('Table'), t('Place the cursor in a table first.'));
      const cells = selectedCells(cell);
      // a single cell: the preset applies to the whole table (as Word does without a selection)
      const target = cells.length > 1 ? cells : tables.cellsOfTable(cell);
      const color = rgbToHex(getComputedStyle(cell).borderTopColor) || '#000000';
      const width = Math.max(1, parseFloat(getComputedStyle(cell).borderTopWidth) || 1);
      editor.edit(() => tables.setCellBorders(target, preset, `${width}px solid ${color}`));
    },
  }));
}

function splitTableCommand() {
  const cell = editor.currentCell();
  if (!cell) return message(t('Table'), t('Place the cursor in a table first.'));
  editor.edit(() => {
    const p = tables.splitTable(cell);
    if (p) placeCaret(p, false);
  });
}

function deleteTableCommand() {
  const table = currentTable();
  if (!table) return;
  editor.edit(() => {
    const p = document.createElement('p');
    p.append(document.createElement('br'));
    // a caption directly before or after the table goes with it
    for (const sibling of [table.previousElementSibling, table.nextElementSibling]) {
      if (sibling?.dataset.style === 'caption' && sibling.querySelector('span.ws-seq[data-seq="table"]')) sibling.remove();
    }
    table.replaceWith(p);
    placeCaret(p, false);
  });
}

async function convertTextToTable() {
  const blocks = editor.selectedBlocks().filter((b) => !b.closest('td, th') && b.parentElement !== null);
  if (!blocks.length) {
    message(t('Convert text to table'), t('Select the paragraphs to convert first.'));
    return;
  }
  const separator = await separatorDialog(t('Convert text to table'));
  if (separator === null) return;
  editor.edit(() => {
    const table = tables.textToTable(blocks, separator);
    blocks[0].before(table);
    for (const b of blocks) b.remove();
    if (!table.nextElementSibling) {
      const p = document.createElement('p');
      p.append(document.createElement('br'));
      table.after(p);
    }
    const first = table.querySelector('td');
    if (first) placeCaret(first, true);
  });
}

async function convertTableToText() {
  const table = currentTable();
  if (!table) return;
  const separator = await separatorDialog(t('Convert table to text'));
  if (separator === null) return;
  editor.edit(() => {
    const paragraphs = tables.tableToText(table, separator);
    table.before(...paragraphs);
    table.remove();
    if (paragraphs[0]) placeCaret(paragraphs[0], false);
  });
}

// Word's Table > Formula: inserts a formula field into the cell (or changes the one there).
async function insertFormula() {
  const cell = editor.currentCell();
  if (!cell) return message(t('Table'), t('Place the cursor in a table first.'));
  const existing = cell.querySelector('span.ws-formula');
  // the default formula as in Word: numbers above → SUM(ABOVE), else numbers left → SUM(LEFT)
  let guess = '=SUM(ABOVE)';
  if (!existing) {
    const above = tables.evaluateFormula(cell, '=COUNT(ABOVE)', docLanguage());
    const left = tables.evaluateFormula(cell, '=COUNT(LEFT)', docLanguage());
    if (!above && left) guess = '=SUM(LEFT)';
  }
  const result = await formulaDialog(existing ? { formula: existing.dataset.formula, numberFormat: existing.dataset.numberFormat }
    : { formula: guess }, tables.FORMULA_FUNCTIONS, tables.NUMBER_FORMATS);
  if (!result) return;
  editor.edit(() => {
    if (existing) {
      existing.dataset.formula = result.formula;
      if (result.numberFormat) existing.dataset.numberFormat = result.numberFormat;
      else delete existing.dataset.numberFormat;
    } else {
      const span = tables.createFormula(result.formula, result.numberFormat);
      const r = editor.range() || editor.lastRange;
      if (r && cell.contains(r.startContainer)) {
        r.collapse(true);
        r.insertNode(span);
      } else {
        (cell.querySelector('p') || cell).append(span);
      }
      placeCaretAfter(span);
    }
    tables.updateFormulas(editor.root, docLanguage(), t('!Error'));
  });
}

function placeCaretAfter(node) {
  const r = document.createRange();
  r.setStartAfter(node);
  r.collapse(true);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
}

function updateAllFields() {
  editor.edit(() => {
    tables.updateFormulas(editor.root, docLanguage(), t('!Error'));
    numberCaptions(editor.root);
    for (const kind of ['figure', 'table', 'equation']) if (editor.root.querySelector(`p[data-toc="${kind}"]`)) buildTableOfFigures(kind, null, true);
  });
  toast(t('Fields updated'));
}

function docLanguage() {
  return editor.lang || document.documentElement.lang || language();
}

const CAPTION_LABELS = () => ({ figure: t('Figure'), table: t('Table'), equation: t('Equation') });

// Insert caption: for the table, picture or equation at the cursor (above or below it), or a
// caption paragraph at the cursor.
async function insertCaption(kind) {
  const cell = editor.currentCell();
  const img = editor.currentImage();
  const r = editor.range() || editor.lastRange;
  const block = r ? editor.blockOf(r.startContainer) : null;
  const math = block?.querySelector?.('.ws-math');
  const guess = kind || (cell ? 'table' : img ? 'figure' : math ? 'equation' : 'figure');
  const result = await captionDialog(guess, CAPTION_LABELS());
  if (!result) return;
  editor.edit(() => {
    const caption = createCaption(result.kind, result.excludeLabel ? '' : result.label, result.text,
      { format: result.format, separator: result.separator });
    let target = cell ? cell.closest('table') : img ? (img.closest('p, h1, h2, h3, h4, h5, h6') || img) : block;
    while (target && target.parentElement && target.parentElement !== editor.root && !isSection(target.parentElement) &&
           !['TD', 'TH'].includes(target.parentElement.nodeName) && !target.parentElement.classList.contains('ws-col')) {
      target = target.parentElement;
    }
    if (target && !cell && !img && !math) {
      // no object: the caption is a new paragraph after the current one (or replaces an empty one)
      if (isEmptyParagraph(target)) target.replaceWith(caption);
      else target.after(caption);
    } else if (target) {
      if (result.position === 'above') target.before(caption);
      else target.after(caption);
    } else {
      editor.root.append(caption);
    }
    numberCaptions(editor.root);
    // the caret at the end of the caption text
    const range = document.createRange();
    range.selectNodeContents(caption);
    range.collapse(false);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  });
}

function isEmptyParagraph(node) {
  return node?.nodeName === 'P' && !node.textContent.trim() && !node.querySelector('img, table, .ws-math, sup');
}

// A table of figures (Word's "Insert Table of Figures"): one entry per caption of a kind.
async function insertTableOfFigures() {
  const result = await tableOfFiguresDialog(CAPTION_LABELS());
  if (!result) return;
  if (!captionsOf(editor.root, result.kind).length) {
    message(t('Table of Figures'), t('The document has no captions of this kind. Insert a caption first.'));
    return;
  }
  editor.edit(() => buildTableOfFigures(result.kind, result.pages));
}

function buildTableOfFigures(kind, pages, update = false) {
  const old = [...editor.root.querySelectorAll(`p[data-toc="${kind}"]`)];
  if (pages === null) pages = !old.length || !!old[0].querySelector('.ws-toc-page')?.textContent;
  if (update && !old.length) return;
  const items = captionsOf(editor.root, kind).filter(({ caption }) => !caption.closest('[data-toc]'));
  const entries = items.map(({ caption, text }) => {
    const p = document.createElement('p');
    p.dataset.toc = kind;
    p.dataset.level = '1';
    p.classList.add('ws-tof');
    const page = pages && view.printLayout ? view.pageOf(caption) + Number(view.hf.firstNumber || 1) : '';
    p.append(el('span', { class: 'ws-toc-text' }, text), el('span', { class: 'ws-toc-page' }, String(page)));
    return p;
  });
  if (!entries.length) {
    const p = document.createElement('p');
    p.dataset.toc = kind;
    p.append(el('span', { class: 'ws-toc-text' }, t('No table of figures entries found.')), el('span', { class: 'ws-toc-page' }, ''));
    entries.push(p);
  }
  const fragment = document.createDocumentFragment();
  fragment.append(...entries);
  if (old.length) {
    old[0].before(fragment);
    old.forEach((p) => p.remove());
  } else {
    const r = editor.range() || editor.lastRange;
    let block = r ? editor.blockOf(r.startContainer) : editor.root.firstElementChild;
    while (block && block.parentElement !== editor.root && !isSection(block.parentElement)) block = block.parentElement;
    if (block) block.before(fragment);
    else editor.root.prepend(fragment);
  }
  if (pages && view.printLayout) {
    requestAnimationFrame(() => {
      view.layoutNow();
      const list = [...editor.root.querySelectorAll(`p[data-toc="${kind}"]`)];
      list.forEach((p, i) => {
        const pageNode = p.querySelector('.ws-toc-page');
        if (pageNode && items[i]) pageNode.textContent = String(view.pageOf(items[i].caption) + Number(view.hf.firstNumber || 1));
      });
    });
  }
}

// ---------------------------------------------------------------------------
// Picture format (Word's "Picture Format", Writer's "Image", Pages' "Image")
// ---------------------------------------------------------------------------

// Runs an async change of the picture of the cursor as one undo step.
async function changePicture(fn) {
  const img = editor.currentImage();
  if (!img) {
    message(t('Picture'), t('Click an image first.'));
    return;
  }
  editor.history.record();
  try {
    await fn(img);
  } catch (e) {
    message(t('Picture'), String(e?.message || e));
  }
  editor.changed('command');
  editor.history.record(true);
  view.schedule();
}

function correctionsMenu() {
  const items = [];
  for (const b of [-40, -20, 20, 40]) {
    items.push({ label: `${t('Brightness:')} ${b > 0 ? '+' : ''}${b} %`, icon: b > 0 ? 'brightnessup' : 'brightnessdown',
      run: () => changePicture((img) => images.adjust(img, { brightness: b })) });
  }
  items.push({ separator: true });
  for (const c of [-40, -20, 20, 40]) {
    items.push({ label: `${t('Contrast:')} ${c > 0 ? '+' : ''}${c} %`, icon: c > 0 ? 'contrastup' : 'contrastdown',
      run: () => changePicture((img) => images.adjust(img, { contrast: c })) });
  }
  items.push({ separator: true });
  for (const v of [-50, -25, 25, 50]) {
    items.push({ label: `${v > 0 ? t('Sharpen:') : t('Soften:')} ${Math.abs(v)} %`, icon: v > 0 ? 'sharpen' : 'soften',
      run: () => changePicture((img) => images.sharpen(img, v)) });
  }
  return items;
}

function pictureColorMenu() {
  const run = (mode, value) => () => changePicture((img) => images.recolor(img, mode, value));
  return [
    { label: t('Grayscale'), icon: 'grayscale', run: run('grayscale') },
    { label: t('Sepia'), swatch: '#a0805a', run: run('sepia') },
    { label: t('Washout'), swatch: '#e8e8e8', run: run('washout') },
    { label: t('Black and white'), swatch: '#000000', run: run('bw') },
    { separator: true },
    { label: `${t('Saturation:')} 0 %`, run: run('saturation', 0) },
    { label: `${t('Saturation:')} 50 %`, run: run('saturation', 0.5) },
    { label: `${t('Saturation:')} 200 %`, run: run('saturation', 2) },
    { separator: true },
    ...[['#4472c4', t('Blue')], ['#ed7d31', t('Orange')], ['#70ad47', t('Green')], ['#7f6000', t('Gold')]].map(([color, name]) => ({
      label: `${t('Recolor:')} ${name}`, swatch: color, run: run('tint', color),
    })),
    { separator: true },
    { label: t('Set transparent color'), icon: 'transparentcolor', run: () => pickTransparentColor() },
  ];
}

function pictureEffectsMenu() {
  const run = (fn) => () => changePicture(fn);
  const accents = [['#4472c4', t('Blue')], ['#ed7d31', t('Orange')], ['#70ad47', t('Green')], ['#ffc000', t('Gold')], ['#a5a5a5', t('Gray')]];
  return [
    ...accents.map(([color, name]) => ({ label: `${t('Glow:')} ${name}`, swatch: color, run: run((img) => images.glow(img, color, 8)) })),
    { separator: true },
    ...[5, 10, 25].map((px) => ({ label: `${t('Soft edges:')} ${px} pt`, icon: 'softedges', run: run((img) => images.softEdges(img, px * 4 / 3)) })),
    { separator: true },
    { label: t('Reflection: tight'), icon: 'reflection', run: run((img) => images.reflection(img, 0.3, 1)) },
    { label: t('Reflection: half'), icon: 'reflection', run: run((img) => images.reflection(img, 0.5, 3)) },
    { label: t('Reflection: full'), icon: 'reflection', run: run((img) => images.reflection(img, 1, 5)) },
  ];
}

function artisticEffectsMenu() {
  const run = (kind, amount) => () => changePicture((img) => images.artistic(img, kind, amount));
  return [
    { label: t('Blur'), icon: 'soften', run: run('blur', 50) },
    { label: t('Pencil sketch'), icon: 'artisticeffects', run: run('pencil', 50) },
    { label: t('Mosaic'), icon: 'transparency', run: run('mosaic', 50) },
    { label: t('Posterize'), icon: 'picturecolor', run: run('posterize', 60) },
    { label: t('Emboss'), icon: 'contrastup', run: run('emboss', 50) },
  ];
}

function transparencyMenu() {
  return [15, 30, 50, 65, 80].map((p) => ({
    label: `${t('Transparency:')} ${p} %`, icon: 'transparency', run: () => changePicture((img) => images.setTransparency(img, p)),
  }));
}

// The next click on the picture chooses the colour that becomes transparent.
function pickTransparentColor() {
  const img = editor.currentImage();
  if (!img) return message(t('Picture'), t('Click an image first.'));
  toast(t('Click the color in the picture that should become transparent.'));
  img.classList.add('ws-pick-color');
  const done = () => {
    img.classList.remove('ws-pick-color');
    if (!img.classList.length) img.removeAttribute('class');
    document.removeEventListener('mousedown', pick, true);
    document.removeEventListener('keydown', cancel, true);
  };
  const pick = (e) => {
    if (e.target !== img) {
      done();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const r = img.getBoundingClientRect();
    const fx = (e.clientX - r.left) / (r.width || 1);
    const fy = (e.clientY - r.top) / (r.height || 1);
    done();
    editor.selectedImage = img;
    changePicture(() => images.setTransparentColor(img, fx, fy));
  };
  const cancel = (e) => { if (e.key === 'Escape') done(); };
  setTimeout(() => {
    document.addEventListener('mousedown', pick, true);
    document.addEventListener('keydown', cancel, true);
  }, 0);
}

const PICTURE_STYLE_LABELS = () => ({
  none: t('No style'), simpleFrame: t('Simple frame'), thinFrame: t('Thin frame'), whiteFrame: t('White frame with shadow'),
  thickFrame: t('Thick frame'), rounded: t('Rounded corners'), roundedFrame: t('Rounded frame'), softShadow: t('Soft shadow'),
  roundedShadow: t('Rounded with shadow'), oval: t('Oval'), ovalFrame: t('Oval with frame'), accentFrame: t('Accent frame'),
});

function pictureStylesMenu(anchor) {
  const img = editor.currentImage();
  if (!img) return message(t('Picture'), t('Click an image first.'));
  const labels = PICTURE_STYLE_LABELS();
  const grid = el('div', { class: 'picture-style-grid' }, Object.keys(images.PICTURE_STYLES).map((id) => {
    const sample = el('img', { src: img.src, alt: '', class: 'picture-style-sample' });
    images.applyPictureStyle(sample, id);
    // the effects at the size of the sample
    if (sample.style.borderWidth) sample.style.borderWidth = `${Math.max(1, Math.round(parseFloat(sample.style.borderWidth) / 2))}px`;
    if (sample.style.borderRadius && sample.style.borderRadius.endsWith('px')) sample.style.borderRadius = '6px';
    if (sample.style.boxShadow) sample.style.boxShadow = '2px 2px 3px rgba(0, 0, 0, 0.45)';
    return el('button', {
      type: 'button', class: 'picture-style-item', title: labels[id], 'aria-label': labels[id], 'data-picture-style': id,
      onmousedown: (e) => e.preventDefault(),
      onclick: () => runFromMenu(() => {
        editor.selectedImage = img;
        changePicture((target) => images.applyPictureStyle(target, id));
      }),
    }, sample);
  }));
  popupMenu(anchor, [{ element: grid }, { separator: true },
    { label: t('Picture border...'), icon: 'bordercolor', run: () => pictureBorder(img) }]);
}

function pictureBorder(img) {
  colorPalette(commandAnchor('pictureSize') || document.body, {
    value: rgbToHex(img.style.borderTopColor) || '', empty: 'none', title: t('Picture border...'),
    onPick: (color) => {
      editor.selectedImage = img;
      changePicture((target) => {
        if (!color) target.style.removeProperty('border');
        else target.style.border = `${Math.max(1, parseFloat(target.style.borderTopWidth) || 2)}px solid ${color}`;
        if (!target.getAttribute('style')) target.removeAttribute('style');
      });
    },
  });
}

function cropShapeMenu() {
  return [['ellipse', t('Oval'), 'shapeellipse'], ['rounded', t('Rounded rectangle'), 'shaperounded'],
    ['triangle', t('Triangle'), 'shapetriangle'], ['diamond', t('Diamond'), 'shapediamond'], ['hexagon', t('Hexagon'), 'shapehexagon']]
    .map(([kind, label, iconName]) => ({ label, icon: iconName, run: () => changePicture((img) => images.cropToShape(img, kind)) }));
}

async function pictureSize() {
  const img = editor.currentImage();
  if (!img) return message(t('Picture'), t('Click an image first.'));
  const width = Number(img.getAttribute('width')) || img.width || img.naturalWidth;
  const height = Number(img.getAttribute('height')) || img.height || Math.round(width * img.naturalHeight / (img.naturalWidth || 1));
  const result = await pictureSizeDialog({ width, height, naturalWidth: img.naturalWidth || width, naturalHeight: img.naturalHeight || height });
  if (!result) return;
  editor.selectedImage = img;
  changePicture((target) => {
    target.setAttribute('width', String(result.width));
    const proportional = Math.abs(result.height - result.width * (target.naturalHeight || 1) / (target.naturalWidth || 1)) < 2;
    if (proportional) target.removeAttribute('height');
    else target.setAttribute('height', String(result.height));
  });
}

async function pictureAltText() {
  const img = editor.currentImage();
  if (!img) return message(t('Picture'), t('Click an image first.'));
  const result = await altTextDialog(img.getAttribute('alt'));
  if (result === null) return;
  editor.edit(() => img.setAttribute('alt', result));
}

async function compressPictures() {
  const img = editor.currentImage();
  const result = await compressDialog();
  if (!result) return;
  const targets = result.all || !img ? [...editor.root.querySelectorAll('img')].filter((i) => !i.dataset.media) : [img];
  if (!targets.length) return message(t('Compress pictures'), t('The document has no pictures.'));
  editor.history.record();
  let before = 0;
  let after = 0;
  for (const target of targets) {
    try {
      const r = await images.compress(target, result.ppi);
      before += r.before;
      after += r.after;
    } catch {
      // a picture that cannot be decoded stays as it is
    }
  }
  editor.changed('command');
  editor.history.record(true);
  view.schedule();
  toast(`${t('Compress pictures')}: ${Math.round(before * 0.75 / 1024)} KB → ${Math.round(after * 0.75 / 1024)} KB`);
}

async function changePictureFile() {
  const img = editor.currentImage();
  if (!img) return message(t('Picture'), t('Click an image first.'));
  const file = await ws.pickFile([{ name: plain(t('Insert image')), extensions: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg'] }]);
  if (!file) return;
  const ext = file.name.split('.').pop().toLowerCase();
  const type = { jpg: 'jpeg', jpeg: 'jpeg', png: 'png', gif: 'gif', bmp: 'bmp', webp: 'webp', svg: 'svg+xml' }[ext] || 'png';
  const src = await new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(new Blob([file.data], { type: `image/${type}` }));
  });
  editor.selectedImage = img;
  changePicture(async (target) => {
    const width = Number(target.getAttribute('width')) || target.width;
    target.src = src;
    await target.decode().catch(() => {});
    // the size of the old picture: its width, the height of the new one
    if (width) target.setAttribute('width', String(width));
    target.removeAttribute('height');
  });
}

async function savePictureAs() {
  const img = editor.currentImage();
  if (!img) return message(t('Picture'), t('Click an image first.'));
  const jpeg = /^data:image\/jpeg/.test(img.src);
  const path = await ws.saveDialog(jpeg ? 'picture.jpg' : 'picture.png', [
    { name: 'PNG', extensions: ['png'] }, { name: 'JPEG', extensions: ['jpg', 'jpeg'] },
  ]);
  if (!path) return;
  const wantJpeg = /\.jpe?g$/i.test(path);
  let data = img.src;
  if (wantJpeg !== jpeg || !/^data:image\/(png|jpeg);base64,/.test(data)) {
    const image = new Image();
    image.src = img.src;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const ctx = canvas.getContext('2d');
    if (wantJpeg) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.drawImage(image, 0, 0);
    data = canvas.toDataURL(wantJpeg ? 'image/jpeg' : 'image/png', 0.92);
  }
  const binary = atob(data.slice(data.indexOf(',') + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  await ws.writeFile(path, bytes, false);
  toast(t('Picture saved'));
}

function setImageAlign(align) {
  const img = editor.currentImage();
  if (!img) return;
  editor.edit(() => {
    img.dataset.wrap = 'block';
    if (align === 'left') delete img.dataset.align;
    else img.dataset.align = align;
    delete img.dataset.offsetX;
    delete img.dataset.offsetY;
  });
}

function setImageWrap(mode) {
  const img = editor.currentImage();
  if (!img) return;
  editor.edit(() => {
    if (mode === 'inline') delete img.dataset.wrap;
    else img.dataset.wrap = mode;
    if (mode !== 'block') delete img.dataset.align;
    if (mode !== 'behind' && mode !== 'front') {
      delete img.dataset.offsetX;
      delete img.dataset.offsetY;
    }
  });
}

// Pictures behind or in front of the text are moved with the mouse (their offset from the
// paragraph). While dragging only a transform moves; the offset is set at the end (one undo step).
function dragFreeImage(event) {
  const img = event.target;
  if (event.button !== 0 || img.nodeName !== 'IMG' || !['behind', 'front'].includes(img.dataset.wrap)) return;
  if (view.mode === 'read') return;
  event.preventDefault();
  const x0 = event.clientX;
  const y0 = event.clientY;
  const z = view.printLayout ? view.zoom : 1;
  let dx = 0;
  let dy = 0;
  const move = (e) => {
    dx = (e.clientX - x0) / z;
    dy = (e.clientY - y0) / z;
    img.style.translate = `${dx}px ${dy}px`;
  };
  const up = () => {
    document.removeEventListener('mousemove', move, true);
    document.removeEventListener('mouseup', up, true);
    img.style.removeProperty('translate');
    if (!img.getAttribute('style')) img.removeAttribute('style');
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    editor.edit(() => {
      img.dataset.offsetX = String(Math.round((parseFloat(img.dataset.offsetX) || 0) + dx));
      img.dataset.offsetY = String(Math.round((parseFloat(img.dataset.offsetY) || 0) + dy));
    });
  };
  document.addEventListener('mousemove', move, true);
  document.addEventListener('mouseup', up, true);
}

// ---------------------------------------------------------------------------
// Review
// ---------------------------------------------------------------------------

function spellingOn() {
  return settings.spellcheck !== false;
}

// The language of text without a language of its own: the document's (from the file), else the
// first proofing language of the settings, else the language of the interface.
function documentLanguage() {
  return doc.lang || (settings.spellLanguages || [])[0] || language();
}

function blockLanguage(block) {
  return block.closest('[lang]')?.getAttribute('lang') || documentLanguage();
}

function toggleSpelling() {
  settings.spellcheck = !spellingOn();
  ws.setSettings({ spellcheck: settings.spellcheck });
  grammar.check();
  spelling.check();
  ribbon.update();
}

// The context menu of a wrong word: the suggestions and "Add to dictionary", then the usual entries.
function spellingMenu(event) {
  const wrong = spelling.wordAtPoint(event.clientX, event.clientY);
  if (!wrong) return false;
  event.preventDefault();
  const anchor = { getBoundingClientRect: () => new DOMRect(event.clientX, event.clientY, 0, 0) };
  const range = wrong.range.cloneRange();
  ws.spellSuggest([wrong.lang], wrong.word).catch(() => []).then((suggestions) => {
    const items = suggestions.slice(0, 6).map((s) => ({
      label: s,
      run: () => {
        if (range.toString() !== wrong.word) return;
        editor.edit(() => replaceRange(range, s));
        spelling.schedule(0);
      },
    }));
    if (!items.length) items.push({ label: t('(No suggestions)'), enabled: false, run: () => {} });
    items.push({
      label: t('Add to dictionary'),
      run: () => {
        ws.spellAdd(wrong.word);
        spelling.accept(wrong.word);
      },
    });
    items.push({ separator: true }, ...editMenuItems(true));
    popupMenu(anchor, items);
  });
  return true;
}

// ---------------------------------------------------------------------------
// Thesaurus (thesaurus-ui.js, src-tauri/src/thesaurus.rs)
// ---------------------------------------------------------------------------

// The language of the text of a range, for the thesaurus.
function languageOfRange(range) {
  return (range && languageAt(range, documentLanguage())?.lang) || documentLanguage();
}

function openThesaurus(target) {
  if (doc.kind !== 'rich') return;
  if (thesaurusPane.visible && !target) {
    thesaurusPane.close();
    return;
  }
  const range = editor.range() || editor.lastRange;
  target ||= wordAt(range) || { word: '', range: range?.cloneRange() };
  thesaurusPane.open(target, languageOfRange(target.range));
  ribbon.update();
}

// A synonym in place of the word (or the selection) it was looked up for.
function insertSynonym(text, target) {
  if (!text) return;
  let range = target?.range;
  if (!range || !editor.root.contains(range.startContainer) || range.toString().trim() !== target.word) {
    range = editor.range() || editor.lastRange;  // the text changed: at the cursor
  }
  if (!range) return;
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  editor.edit(() => editor.insertTextHere(text));
  // the new word is the target of the next "Insert"
  const after = editor.range();
  if (after?.startContainer.nodeType === Node.TEXT_NODE && after.startOffset >= text.length) {
    const r = document.createRange();
    r.setStart(after.startContainer, after.startOffset - text.length);
    r.setEnd(after.startContainer, after.startOffset);
    if (r.toString() === text) thesaurusPane.target = { word: text, range: r };
  }
  spelling.schedule?.(0);
}

// The context menu of a word: up to six synonyms, "Thesaurus...", then the usual entries.
function synonymMenu(event) {
  const caret = document.caretRangeFromPoint?.(event.clientX, event.clientY);
  const sel = window.getSelection();
  const selected = sel && !sel.isCollapsed && sel.rangeCount ? sel.getRangeAt(0) : null;
  const target = selected && selected.isPointInRange(caret?.startContainer, caret?.startOffset) ? wordAt(selected) : wordAt(caret);
  if (!target || !/\p{L}/u.test(target.word)) return false;
  event.preventDefault();
  const anchor = { getBoundingClientRect: () => new DOMRect(event.clientX, event.clientY, 0, 0) };
  const lang = languageOfRange(target.range);
  ws.thesaurusLookup(lang, target.word).catch(() => null).then((result) => {
    const seen = new Set();
    const synonyms = [];
    for (const m of result?.meanings || []) {
      for (const term of m.terms) {
        const text = termText(term, target.word);
        if (text && !seen.has(text.toLowerCase()) && synonyms.length < 6) {
          seen.add(text.toLowerCase());
          synonyms.push(text);
        }
      }
    }
    const items = [{ label: t('Synonyms'), enabled: false, run: () => {} }];
    if (synonyms.length) items.push(...synonyms.map((s) => ({ label: s, run: () => insertSynonym(s, target) })));
    else items.push({ label: t('(No suggestions)'), enabled: false, run: () => {} });
    items.push({ label: t('Thesaurus...'), run: () => openThesaurus(target) }, { separator: true }, ...editMenuItems(true));
    popupMenu(anchor, items);
  });
  return true;
}

// Cut, copy, paste and select all (the web view has no menu of its own here).
function editMenuItems(editable) {
  const sel = window.getSelection();
  const selected = !!sel && !sel.isCollapsed;
  const items = [
    { label: t('Cut'), enabled: editable && selected, run: () => document.execCommand('cut') },
    { label: t('Copy'), enabled: selected, run: () => document.execCommand('copy') },
    { label: t('Paste'), enabled: editable, run: () => pasteFromClipboard() },
    { separator: true },
    { label: t('Select all'), run: () => document.execCommand('selectAll') },
  ];
  if (contextExtra.length && editor.hasFocusInside()) {
    items.push({ separator: true });
    for (const item of contextExtra) items.push({ label: item.label, enabled: item.enabled !== false, run: () => commands[item.id]?.run() });
  }
  return items;
}

// The usual context menu wherever no other menu was shown.
function standardMenu(event) {
  if (event.defaultPrevented) return;
  event.preventDefault();
  const target = event.target;
  const field = target.closest?.('input, textarea');
  if (field && !/^(text|search|url|email|number|)$/.test(field.type || '') && field.tagName === 'INPUT') return;
  const editable = !!(field || target.closest?.('[contenteditable="true"], #editor'));
  const sel = window.getSelection();
  if (!editable && (!sel || sel.isCollapsed)) return;
  const anchor = { getBoundingClientRect: () => new DOMRect(event.clientX, event.clientY, 0, 0) };
  const items = editMenuItems(editable && !(field && field.readOnly));
  if (field) {
    // in a field of a dialog: paste plain text there
    const paste = items.find((i) => i.label === t('Paste'));
    paste.run = async () => {
      field.focus();
      const clip = await ws.readClipboard().catch(() => null);
      if (clip?.text) document.execCommand('insertText', false, clip.text);
    };
    items.splice(5);
  }
  popupMenu(anchor, items);
}

// The context menu of a grammar issue: the message, the correction and "Ignore". It replaces
// the usual menu (the spelling suggestions are not needed for these marks).
function grammarMenu(event) {
  const issue = grammar.issueAtPoint(event.clientX, event.clientY);
  if (!issue) return false;
  event.preventDefault();
  const anchor = { getBoundingClientRect: () => new DOMRect(event.clientX, event.clientY, 0, 0) };
  const items = [{ element: el('div', { class: 'popup-note' }, t(issue.message)) }, { separator: true }];
  for (const r of issue.replacements) {
    items.push({
      label: r === '' ? t('Remove') : r === ' ' ? t('One space') : r,
      run: () => {
        if (!issue.range.toString() && r === '') return;
        editor.edit(() => replaceRange(issue.range, r));
        grammar.check();
      },
    });
  }
  items.push({ label: t('Ignore'), run: () => grammar.ignore(issue) });
  popupMenu(anchor, items);
  return true;
}

// ---- track changes ----

function setTrackChanges(on) {
  editor.trackChanges = on;
  doc.trackChanges = on;
  markModified(true);
  ribbon.update();
  updateStatus();
}

function markupVisible() {
  return !editor.root.classList.contains('ws-no-markup');
}

function showMarkup(on) {
  editor.root.classList.toggle('ws-no-markup', !on);
  editor.changed('markup');
  ribbon.update();
}

// The changes at the cursor or in the selection.
function revisionsAt() {
  const r = editor.range() || editor.lastRange;
  return r && editor.root.contains(r.commonAncestorContainer) ? revisionsIn(editor.root, r) : [];
}

function reviewChanges(list, fn) {
  if (!list.length) {
    toast(t('There are no changes here.'));
    return;
  }
  editor.edit(() => list.forEach(fn));
  if (fn === accept || fn === reject) stepChange(1, true);
}

function stepChange(dir, quiet = false) {
  const all = revisions(editor.root).filter((e) => e.isConnected);
  if (!all.length) {
    if (!quiet) toast(t('The document has no tracked changes.'));
    return;
  }
  const r = editor.range() || editor.lastRange;
  let target;
  if (r) {
    const point = document.createRange();
    point.setStart(dir > 0 ? r.endContainer : r.startContainer, dir > 0 ? r.endOffset : r.startOffset);
    const after = (e) => point.comparePoint(e, 0) >= 0 && !e.contains(point.startContainer);
    target = dir > 0 ? all.find((e) => after(e) && !(e.contains(r.startContainer))) : [...all].reverse().find((e) => !after(e) && !e.contains(point.startContainer));
  }
  target ||= dir > 0 ? all[0] : all[all.length - 1];
  const sel = window.getSelection();
  const nr = document.createRange();
  nr.selectNodeContents(target);
  sel.removeAllRanges();
  sel.addRange(nr);
  target.scrollIntoView({ block: 'center' });
  const d = describe(target);
  toast(`${d.kind === 'insert' ? t('Inserted') : t('Deleted')}: ${d.author}${d.date ? `, ${new Date(d.date).toLocaleString(language())}` : ''}`);
}

function commentAuthor() {
  return settings.author || info.userName || t('Unknown author');
}

function showComments(on) {
  commentsPane.show(on);
  ribbon.update();
}

function newComment() {
  const r = editor.range() || editor.lastRange;
  if (!r || !editor.root.contains(r.commonAncestorContainer)) {
    return message(t('New comment'), t('Place the cursor in the text first.'));
  }
  if (r.collapsed) {
    editor.focus();
    editor.selectWordAtCursor();
  }
  const current = editor.range();
  if (!current || current.collapsed) return message(t('New comment'), t('Select the text that the comment is about.'));
  const id = comments.add(commentAuthor());
  if (!editor.edit(() => markSelection(editor, id))) {
    comments.remove(id);
    return;
  }
  showComments(true);
  commentsPane.edit(id);
}

function stepComment(delta) {
  if (!commentsPane.visible) showComments(true);
  if (!commentsPane.step(delta)) toast(t('The document has no comments.'));
}

// Speech of the system (speech.rs): reading aloud when the web view has no voices (WebKitGTK),
// dictation.
let speechInfo = null;
let nativeSpeaking = false;
let dictating = false;

async function systemSpeech() {
  if (!speechInfo) speechInfo = await ws.speechInfo?.().catch(() => null) || { engine: '', dictation: '' };
  return speechInfo;
}

function webVoices() {
  if (!window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') return false;
  // WebKitGTK has speechSynthesis but often no voice: then the speech program of the system reads
  return speechSynthesis.getVoices().length > 0 || info?.platform !== 'linux';
}

async function readAloud() {
  if (nativeSpeaking) {
    nativeSpeaking = false;
    await ws.stopSpeaking();
    ribbon.update();
    return;
  }
  if (window.speechSynthesis?.speaking) {
    speechSynthesis.cancel();
    ribbon.update();
    return;
  }
  const engine = webVoices() ? '' : (await systemSpeech()).engine;
  if (!engine && (!window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined')) {
    message(t('Read aloud'), info?.platform === 'linux'
      ? t('Speech output is not available on this system. Install speech-dispatcher or espeak-ng.')
      : t('Speech output is not available on this system.'));
    return;
  }
  const r = editor.range() || editor.lastRange;
  let text = r && !r.collapsed ? r.toString() : '';
  if (!text && r) {
    const rest = document.createRange();
    rest.setStart(r.startContainer, r.startOffset);
    rest.setEndAfter(editor.root.lastChild);
    text = rest.toString();
  }
  if (!text.trim()) text = editor.plainText();
  if (!text.trim()) {
    message(t('Read aloud'), t('There is no text to read.'));
    return;
  }
  const lang = (settings.spellLanguages || [])[0] || language();
  if (engine) {
    try {
      await ws.speak(text.slice(0, 32000), lang);
    } catch (e) {
      toast(t('Speech output failed: %1', String(e)));
      return;
    }
    nativeSpeaking = true;
    ribbon.update();
    const watch = setInterval(async () => {
      if (nativeSpeaking && await ws.speaking()) return;
      clearInterval(watch);
      nativeSpeaking = false;
      ribbon.update();
    }, 500);
    return;
  }
  const utterance = new SpeechSynthesisUtterance(text.slice(0, 32000));
  utterance.lang = lang;
  utterance.onend = () => ribbon.update();
  utterance.onerror = (e) => {
    ribbon.update();
    if (e.error !== 'canceled' && e.error !== 'interrupted') toast(t('Speech output failed: %1', e.error));
  };
  speechSynthesis.speak(utterance);
  ribbon.update();
}

// Dictation of the system: it types into the editor, which keeps the focus.
async function dictate() {
  const how = (await systemSpeech()).dictation;
  if (how === 'keyboard') {
    message(t('Dictate'), t('Tap the microphone key of the on-screen keyboard to dictate.'));
    return;
  }
  if (!how) {
    message(t('Dictate'), info?.platform === 'linux'
      ? t('Dictation needs nerd-dictation with a speech model (VOSK) on Linux.')
      : t('Dictation is not available on this system.'));
    return;
  }
  editor.focus();
  try {
    const on = await ws.dictate();
    // Windows and macOS show their own dictation window and end it themselves
    dictating = how === 'nerd-dictation' && on;
    if (how === 'nerd-dictation') toast(on ? t('Dictation is on. Speak now.') : t('Dictation is off.'));
  } catch (e) {
    message(t('Dictate'), t('Dictation could not be started: %1', String(e)));
  }
  ribbon.update();
}

function wordCount() {
  const text = editor.plainText();
  const words = countWords(text);
  const chars = text.replace(/\n/g, '').length;
  const charsNoSpaces = text.replace(/\s/g, '').length;
  const paragraphs = text.split(/\n+/).filter((p) => p.trim()).length;
  const rows = [
    [t('Pages'), view.printLayout ? view.pageCount : '–'], [t('Words: %1', '').replace(/[:\s]+$/, ''), words],
    [t('Characters: %1', '').replace(/[:\s]+$/, ''), chars], [t('Characters (without spaces)'), charsNoSpaces],
    [t('Paragraph'), paragraphs],
  ];
  dialog(t('Word count'), el('table', { class: 'stats' },
    rows.map(([label, value]) => el('tr', null, el('td', null, label), el('td', null, String(value))))));
}

// ---------------------------------------------------------------------------
// Find and replace
// ---------------------------------------------------------------------------

let findBar;
let findInput;
let replaceInput;
let findStatus;
let matchCase;

function buildFindBar() {
  findInput = el('input', { type: 'search', placeholder: t('Find:').replace(/:$/, ''), onkeydown: (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      doFind(e.shiftKey);
    }
    if (e.key === 'Escape') hideFind();
  }, oninput: () => { findStatus.textContent = ''; } });
  replaceInput = el('input', { type: 'text', placeholder: t('Replace with'), onkeydown: (e) => {
    if (e.key === 'Escape') hideFind();
    if (e.key === 'Enter') replaceOne();
  } });
  matchCase = el('input', { type: 'checkbox' });
  findStatus = el('span', { class: 'find-status' });
  findBar = el('div', { id: 'find-bar', hidden: true },
    el('div', { class: 'find-row' }, findInput,
      el('button', { type: 'button', title: t('Previous'), onclick: () => doFind(true) }, '▲'),
      el('button', { type: 'button', title: t('Next'), onclick: () => doFind(false) }, '▼'),
      el('label', { class: 'check', title: t('Match case') }, matchCase, 'Aa'),
      el('button', { type: 'button', title: t('Close'), onclick: () => hideFind() }, '✕')),
    el('div', { class: 'find-row replace-row' }, replaceInput,
      el('button', { type: 'button', onclick: () => replaceOne() }, t('Replace')),
      el('button', { type: 'button', onclick: () => replaceAll() }, t('Replace all'))),
    findStatus);
  document.getElementById('workspace').append(findBar);
}

function showFind(replace) {
  findBar.hidden = false;
  findBar.classList.toggle('with-replace', replace && doc.kind !== 'pdf');
  if (doc.kind === 'pdf') {
    const selected = pdfView.selectedText();
    if (selected && selected.length < 200 && !selected.includes('\n')) findInput.value = selected;
    findInput.focus();
    findInput.select();
    return;
  }
  const r = editor.range();
  if (doc.kind === 'code') {
    const ta = codeView.input;
    const selected = ta.value.slice(ta.selectionStart, ta.selectionEnd);
    if (selected && selected.length < 200 && !selected.includes('\n')) findInput.value = selected;
  } else if (r && !r.collapsed && r.toString().length < 200) findInput.value = r.toString();
  findInput.focus();
  findInput.select();
}

function hideFind() {
  if (!findBar || findBar.hidden) return;
  findBar.hidden = true;
  if (doc.kind === 'code') codeView.focus();
  else if (doc.kind === 'pdf') pdfView.container.focus({ preventScroll: true });
  else editor.focus();
}

// Finding in the code view: in the text of the text box.
function codeFind(backward) {
  const ta = codeView.input;
  const query = findInput.value;
  if (!query) return false;
  const text = matchCase.checked ? ta.value : ta.value.toLowerCase();
  const q = matchCase.checked ? query : query.toLowerCase();
  let at = backward ? text.lastIndexOf(q, ta.selectionStart - 1) : text.indexOf(q, ta.selectionEnd);
  if (at < 0) at = backward ? text.lastIndexOf(q) : text.indexOf(q);  // from the other end
  if (at < 0) {
    findStatus.textContent = t('Not found');
    return false;
  }
  findStatus.textContent = '';
  ta.focus({ preventScroll: true });
  ta.setSelectionRange(at, at + query.length);
  // scroll the match into view: the line at a third of the height
  const line = ta.value.slice(0, at).split('\n').length - 1;
  const lineHeight = parseFloat(getComputedStyle(ta).lineHeight) || 18;
  ta.scrollTop = Math.max(0, line * lineHeight - ta.clientHeight / 3);
  findInput.focus();
  return true;
}

function codeReplace(all) {
  const ta = codeView.input;
  const query = findInput.value;
  if (!query) return;
  const same = (a) => (matchCase.checked ? a === query : a.toLowerCase() === query.toLowerCase());
  if (!all) {
    if (same(ta.value.slice(ta.selectionStart, ta.selectionEnd))) {
      ta.focus();
      document.execCommand('insertText', false, replaceInput.value);
    }
    codeFind(false);
    return;
  }
  const flags = matchCase.checked ? 'g' : 'gi';
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags);
  const count = (ta.value.match(pattern) || []).length;
  if (!count) {
    findStatus.textContent = t('Not found');
    return;
  }
  ta.focus();
  ta.select();
  // one undo step for the whole replacement
  document.execCommand('insertText', false, ta.value.replace(pattern, () => replaceInput.value));
  findStatus.textContent = t('%1 replaced', count);
}

function doFind(backward) {
  if (doc.kind === 'code') return codeFind(backward);
  if (doc.kind === 'pdf') {
    pdfView.find(findInput.value, backward, matchCase.checked).then((found) => {
      findStatus.textContent = found ? '' : t('Not found');
    });
    return null;
  }
  const range = findNext(editor.root, findInput.value, { caseSensitive: matchCase.checked }, backward);
  if (!range) {
    findStatus.textContent = t('Not found');
    return null;
  }
  findStatus.textContent = '';
  selectRange(range);
  editor.lastRange = range.cloneRange();
  return range;
}

function replaceOne() {
  if (doc.kind === 'code') return codeReplace(false);
  const sel = window.getSelection();
  const r = sel.rangeCount ? sel.getRangeAt(0) : null;
  const query = findInput.value;
  const same = r && editor.root.contains(r.startContainer) &&
    (matchCase.checked ? r.toString() === query : r.toString().toLowerCase() === query.toLowerCase());
  if (same) {
    editor.edit(() => replaceRange(r, replaceInput.value));
  }
  doFind(false);
}

function replaceAll() {
  if (doc.kind === 'code') return codeReplace(true);
  const ranges = findAll(editor.root, findInput.value, { caseSensitive: matchCase.checked });
  if (!ranges.length) {
    findStatus.textContent = t('Not found');
    return;
  }
  editor.edit(() => {
    // from the end, so that earlier ranges stay valid
    for (const r of ranges.reverse()) replaceRange(r, replaceInput.value);
  });
  findStatus.textContent = t('%1 replaced', ranges.length);
}

// ---------------------------------------------------------------------------
// File view (backstage)
// ---------------------------------------------------------------------------

function buildBackstage() {
  const stage = document.getElementById('backstage');
  const nav = el('nav', { class: 'bs-nav' },
    el('button', { type: 'button', class: 'bs-back', onclick: () => showBackstage(false) }, icon('back', 24), t('Back')),
    ...['newDoc', 'open', 'save', 'saveAs', 'exportPdf', 'exportHtml', 'exportLatex', 'print', 'properties'].map((id) => bsItem(id)),
    el('div', { class: 'bs-gap' }),
    ...['settings', 'about', ...(info.mobile ? [] : ['quit'])].map((id) => bsItem(id)));
  const pane = el('div', { class: 'bs-pane' });
  stage.append(nav, pane);
}

function bsItem(id) {
  const c = commands[id];
  return el('button', { type: 'button', class: 'bs-item', onclick: () => {
    showBackstage(false);
    c.run();
  } }, icon(c.icon, 20), el('span', null, c.label.replace(/\.\.\.$/, '')));
}

async function showBackstage(show) {
  const stage = document.getElementById('backstage');
  if (!show) {
    stage.hidden = true;
    editor.focus();
    return;
  }
  const pane = stage.querySelector('.bs-pane');
  const recent = await ws.recent();
  pane.replaceChildren(
    el('h1', null, t('Welcome to Words')),
    el('div', { class: 'bs-templates' },
      el('button', { type: 'button', class: 'bs-template', onclick: () => {
        showBackstage(false);
        commands.newDoc.run();
      } }, el('div', { class: 'bs-template-page' }), el('span', null, t('Blank document')))),
    el('h2', null, t('Recent')),
    recent.length
      ? el('div', { class: 'bs-recent' }, recent.map((p) => el('button', {
        type: 'button', class: 'bs-recent-item', title: p,
        onclick: async () => {
          showBackstage(false);
          if (await maySaveFirst()) await openPath(p);
        },
      }, icon(fileIcon(p), 20), el('span', { class: 'bs-recent-name' }, basename(p)), el('span', { class: 'bs-recent-path' }, dirname(p)))))
      : el('p', { class: 'bs-empty' }, t('No recently opened documents.')));
  stage.hidden = false;
  stage.querySelector('.bs-back').focus();
}

function fileIcon(p) {
  return /\.pdf$/i.test(p) ? 'pdf' : 'new';
}

function basename(p) {
  return p.split(/[\\/]/).pop();
}

function dirname(p) {
  const parts = p.split(/[\\/]/);
  parts.pop();
  return parts.join(p.includes('\\') ? '\\' : '/');
}

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

// Loads the comments of a file; marks of unknown comments are removed and changed ids renumbered.
function applyComments(html, list) {
  const ids = comments.load(list);
  if (!html.includes('data-comment')) return html;
  const holder = document.createElement('div');
  holder.innerHTML = html;
  for (const span of holder.querySelectorAll('[data-comment]')) {
    const id = ids.get(span.dataset.comment);
    if (id && !comments.get(id).parent) span.dataset.comment = String(id);
    else delete span.dataset.comment;
  }
  return holder.innerHTML;
}

function newDocument() {
  setKind('rich');
  doc.path = null;
  doc.name = t('Untitled');
  doc.format = settings.defaultFormat === 'html' ? 'html' : settings.defaultFormat === 'txtp' ? 'txtp' : 'wsd';
  doc.styles = new StyleSet();
  doc.extras = [];
  doc.properties = cleanProperties({});
  doc.lang = '';
  editor.trackChanges = false;
  doc.library = new Library();
  doc.media = new MediaStore();
  mediaPlayer.close();
  comments.clear();
  doc.lineEnding = null;
  view.page = defaultPage();
  view.hf = defaultHeaderFooter();
  view.noteFormats = defaultNoteFormats();
  editor.headingNumbering = null;
  applyStyles();
  fillStyleGallery();
  editor.setHtml('<p><br></p>');
  view.layoutNow();
  commentsPane.render();
  editor.history.markSaved();
  updateTitle();
  updateStatus();
}

async function newDocumentAsk() {
  if (await maySaveFirst()) newDocument();
}

function isModified() {
  if (doc.kind === 'code') return !!doc.codeModified;
  if (doc.kind === 'pdf') return pdfView.modified;
  return editor.history.isModified() || doc.settingsModified;
}

// Changes outside the text (page setup, headers) do not go through the undo history.
function markModified(outsideText = false) {
  if (outsideText) doc.settingsModified = true;
  updateTitle();
}

function updateTitle() {
  const title = `${doc.name}${isModified() ? ' •' : ''} – Words`;
  document.title = title;
  ws.setTitle(title, isModified());
}

// Asks whether to save the changes. Returns false if the user cancelled.
async function maySaveFirst() {
  if (!isModified()) return true;
  const answer = await dialog(t('Unsaved changes'), el('div', { class: 'message' }, t('Do you want to save the changes to "%1"?', doc.name)), [
    { label: t('Cancel'), value: null },
    { label: t("Don't save"), value: 'discard' },
    { label: t('Save'), value: 'save', primary: true },
  ]);
  if (answer === 'save') return save(false);
  return answer === 'discard';
}


function extensionOf(p) {
  const m = /\.([^.\\/]+)$/.exec(p || '');
  return m ? m[1].toLowerCase() : '';
}

function documentState() {
  return {
    html: editor.html(), page: view.page, hf: view.hf, noteFormats: view.noteFormats, styles: doc.styles, extras: doc.extras,
    comments: comments.used(editor.root), library: doc.library, media: doc.media, properties: doc.properties,
    trackChanges: editor.trackChanges, markup: markupVisible(),
    lang: documentLanguage(),
  };
}

const OPEN_FILTERS = () => [
  { name: plain(t('Supported documents (*.txtp *.txt %1)', '')).replace(/\s*\(.*\)$/, ''),
    extensions: [...new Set(['wsd', 'txtp', 'docx', 'doc', 'odt', 'rtf', 'epub', 'pdf', 'html', 'htm', 'txt', ...TEXT_EXTENSIONS, ...CODE_EXTENSIONS])] },
  { name: `${t('Words document')} (.wsd)`, extensions: ['wsd'] },
  { name: 'TextPAD (.txtp)', extensions: ['txtp'] },
  { name: t('Word document (.docx)'), extensions: ['docx'] },
  { name: t('Word 97-2003 document (.doc)'), extensions: ['doc'] },
  { name: t('OpenDocument Text (.odt)'), extensions: ['odt'] },
  { name: t('Rich Text Format (.rtf)'), extensions: ['rtf'] },
  { name: plain(t('PDF document (*.pdf)')).replace(/\s*\(.*\)$/, '') + ' (.pdf)', extensions: ['pdf'] },
  { name: t('E-book (.epub)'), extensions: ['epub'] },
  { name: 'HTML', extensions: ['html', 'htm'] },
  { name: plain(t('Plain text')), extensions: ['txt'] },
  { name: t('Source code'), extensions: CODE_EXTENSIONS },
  { name: plain(t('All files (*)')).replace(/\s*\(.*\)$/, ''), extensions: ['*'] },
];

async function openDialog() {
  if (!await maySaveFirst()) return;
  let file;
  try {
    file = await ws.openDialog(OPEN_FILTERS());
  } catch (err) {
    return openFailed(t('Untitled'), err);
  }
  if (file) await loadFile(file);
}

async function openPath(p) {
  let file;
  try {
    file = await ws.readFile(p);
  } catch (err) {
    return openFailed(basename(p), err);
  }
  await loadFile(file);
}

function openFailed(name, err) {
  const text = String(err?.message || err).includes('TOO_LARGE')
    ? t('The file is larger than the supported limit of 64 MiB.')
    : String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  return message(t('Open failed'), t('Could not open "%1":\n%2', name, text));
}

async function loadFile(file) {
  const ext = extensionOf(file.name);
  const bytes = file.data;
  try {
    let parsed;
    let format;
    if (ext === 'wsd' || ext === 'txtp') {
      parsed = parseTxtp(new TextDecoder('utf-8').decode(bytes));
      format = ext;
    } else if (ext === 'html' || ext === 'htm') {
      const { text } = decodeText(bytes);
      parsed = parseHtml(text);
      format = 'html';
    } else if (ext === 'docx') {
      parsed = await parseDocx(bytes);
      format = 'docx';
    } else if (ext === 'odt') {
      parsed = await parseOdt(bytes);
      format = 'odt';
    } else if (ext === 'rtf') {
      parsed = parseRtf(bytes);
      format = 'rtf';
    } else if (ext === 'epub') {
      parsed = await parseEpub(bytes);
      format = 'epub';
    } else if (ext === 'doc') {
      // .doc files are sometimes RTF (also those written by TextPAD) or DOCX
      const head = String.fromCharCode(...bytes.subarray(0, 5));
      if (head === '{\\rtf') parsed = parseRtf(bytes);
      else if (head.startsWith('PK')) parsed = await parseDocx(bytes);
      else parsed = parseDoc(bytes);
      format = 'doc';
    } else if (ext === 'pdf') {
      await openPdf(file);
      return;
    } else if (CODE_EXTENSIONS.includes(ext)) {
      const { text, ok } = decodeText(bytes);
      if (!ok && !await confirm(t('Open document'), t('The file is not valid UTF-8 text and cannot be edited safely.'))) return;
      openCode(file, text, languageOf(ext));
      return;
    } else {
      const { text, ok } = decodeText(bytes);
      if (!ok && !await confirm(t('Open document'), t('The file is not valid UTF-8 text and cannot be edited safely.'))) return;
      parsed = parseText(text);
      doc.lineEnding = parsed.lineEnding;
      format = 'txt';
    }
    setKind('rich');
    doc.path = file.path;
    doc.name = file.name;
    doc.format = format;
    doc.styles = parsed.styles || new StyleSet();
    doc.extras = parsed.extras || [];
    doc.properties = cleanProperties(parsed.properties);
    doc.lang = parsed.lang || '';
    editor.trackChanges = !!parsed.trackChanges;
    doc.library = parsed.library || new Library();
    doc.media = parsed.media || new MediaStore();
    doc.settingsModified = false;
    view.page = parsed.page || defaultPage();
    view.hf = parsed.hf || defaultHeaderFooter();
    view.noteFormats = cleanNoteFormats(parsed.noteFormats || defaultNoteFormats());
    view.page.headingNumbering = cleanHeadingNumbering(view.page.headingNumbering);
    if (!view.page.headingNumbering) delete view.page.headingNumbering;
    editor.headingNumbering = view.page.headingNumbering || null;
    applyStyles();
    fillStyleGallery();
    editor.setHtml(applyComments(parsed.html || '<p><br></p>', parsed.comments));
    view.layoutNow();
    editor.history.markSaved();
    view.scroller.scrollTop = 0;
    if (comments.map.size) showComments(true);
    else commentsPane.render();
    placeCaret(editor.root.firstElementChild, true);
    if (view.mode === 'outline') buildOutline();
    updateTitle();
    updateStatus();
    syncRibbon();
  } catch (err) {
    const text = String(err?.message || err);
    message(t('Open failed'), t('Could not open "%1":\n%2', file.name, text));
  }
}

// A source file in the code view. The line endings are kept when it is saved.
function openCode(file, text, lang) {
  const crlf = (text.match(/\r\n/g) || []).length;
  const lf = (text.match(/\n/g) || []).length - crlf;
  doc.lineEnding = crlf > lf ? '\r\n' : lf ? '\n' : null;
  setKind('code');
  doc.path = file.path;
  doc.name = file.name;
  doc.format = 'code';
  doc.language = lang;
  doc.codeModified = false;
  doc.extras = [];
  comments.clear();
  editor.setHtml('<p><br></p>');
  codeView.setText(text.replace(/\r\n?/g, '\n'), lang);
  codeView.focus();
  updateTitle();
  updateStatus();
  syncRibbon();
}

async function saveCode(askForPath) {
  let path = doc.path;
  if (askForPath || !path) {
    const ext = extensionOf(doc.name) || 'txt';
    path = await ws.saveDialog(doc.path || doc.name, [
      { name: languageName(doc.language) || plain(t('Plain text')), extensions: [ext] },
      { name: plain(t('Plain text')), extensions: ['txt'] },
    ]);
    if (!path) return false;
  }
  const ending = settings.lineEndings === 'crlf' ? '\r\n' : settings.lineEndings === 'lf' ? '\n'
    : doc.lineEnding || (info.platform === 'win32' ? '\r\n' : '\n');
  try {
    await ws.writeFile(path, codeView.value.replace(/\n/g, ending));
  } catch (err) {
    message(t('Save failed'), t('Could not save "%1":\n%2', basename(path), String(err?.message || err)));
    return false;
  }
  doc.path = path;
  doc.name = basename(path);
  const lang = languageOf(extensionOf(path));
  if (lang !== doc.language) {
    doc.language = lang;
    codeView.language = lang;
    codeView.render();
  }
  doc.codeModified = false;
  updateTitle();
  updateStatus();
  toast(t('Document saved'));
  return true;
}

const SAVE_FORMATS = () => [
  { format: 'wsd', name: `${t('Words document')} (.wsd)`, extensions: ['wsd'] },
  { format: 'txtp', name: 'TextPAD (.txtp)', extensions: ['txtp'] },
  { format: 'docx', name: t('Word document (.docx)'), extensions: ['docx'] },
  { format: 'odt', name: t('OpenDocument Text (.odt)'), extensions: ['odt'] },
  { format: 'rtf', name: t('Rich Text Format (.rtf)'), extensions: ['rtf'] },
  { format: 'epub', name: t('E-book (.epub)'), extensions: ['epub'] },
  { format: 'html', name: 'HTML (.html)', extensions: ['html', 'htm'] },
  { format: 'txt', name: plain(t('Plain text')) + ' (.txt)', extensions: ['txt'] },
];

// Saves the document. Returns true when it was saved.
async function save(askForPath) {
  if (doc.kind === 'code') return saveCode(askForPath);
  if (doc.kind === 'pdf') return savePdf(askForPath);
  let path = doc.path;
  let format = doc.format;
  if (askForPath || !path || !['wsd', 'txtp', 'docx', 'odt', 'rtf', 'epub', 'html', 'txt'].includes(format)) {
    const formats = SAVE_FORMATS();
    const preferred = formats.find((f) => f.format === format) || formats[0];
    const ordered = [preferred, ...formats.filter((f) => f !== preferred)];
    const base = doc.path ? doc.path.replace(/\.[^.\\/]+$/, '') : doc.name.replace(/\.[^.]+$/, '');
    path = await ws.saveDialog(`${base}.${preferred.extensions[0]}`, ordered.map(({ name, extensions }) => ({ name, extensions })));
    if (!path) return false;
    const ext = extensionOf(path);
    const known = { htm: 'html', html: 'html', txt: 'txt', txtp: 'txtp', wsd: 'wsd', docx: 'docx', odt: 'odt', rtf: 'rtf', epub: 'epub' };
    if (known[ext]) {
      format = known[ext];
    } else if (TEXT_EXTENSIONS.includes(ext)) {
      format = 'txt';
    } else {
      format = 'wsd';  // an unknown extension: the own format
    }
  }
  const state = documentState();
  let data;
  try {
    if (format === 'wsd' || format === 'txtp') {
      data = await writeTxtp(state, format === 'wsd' ? 'wordspace' : 'textpad', info.version);
    } else if (format === 'docx' || format === 'odt' || format === 'rtf') {
      const title = doc.name.replace(/\.[^.]+$/, '');
      const writer = { docx: writeDocx, odt: writeOdt, rtf: writeRtf }[format];
      // These formats keep headers, footers and comments; the citations stay as text.
      // audio and video: DOCX and ODT store the files, RTF only online videos
      if ((!state.library.isEmpty || (format === 'rtf' && /data-media="/.test(state.html))) && !await warnLostFeatures(format.toUpperCase(),
        { ...state, hf: defaultHeaderFooter(), comments: [], mediaKept: format !== 'rtf' })) return false;
      data = await writer({ ...state, title });
    } else if (format === 'epub') {
      if (!await warnLostFeatures('EPUB', { ...state, mediaKept: true })) return false;
      data = await writeEpub({ ...state, title: doc.name.replace(/\.[^.]+$/, '') });
    } else if (format === 'html') {
      if (!await warnLostFeatures('HTML', state)) return false;
      data = writeHtml(state, doc.name.replace(/\.[^.]+$/, ''));
    } else {
      if (hasFormatting(state.html) && !await confirm(t('Formatting will be lost'),
        t('This document contains formatting that plain text cannot store. Save it anyway?'))) return false;
      const ending = settings.lineEndings === 'crlf' ? '\r\n' : settings.lineEndings === 'lf' ? '\n'
        : doc.lineEnding || (info.platform === 'win32' ? '\r\n' : '\n');
      data = htmlToText(state.html, ending, state.noteFormats, state.page?.headingNumbering);
    }
    await ws.writeFile(path, data);
  } catch (err) {
    message(t('Save failed'), t('Could not save "%1":\n%2', basename(path), String(err?.message || err)));
    return false;
  }
  doc.path = path;
  doc.name = basename(path);
  doc.format = format;
  doc.settingsModified = false;
  editor.history.markSaved();
  updateTitle();
  toast(t('Document saved'));
  return true;
}

// Headers and footers live only in Words' own format and in printouts.
async function warnLostFeatures(formatName, state) {
  const lost = [];
  const hf = state.hf;
  if (['header', 'footer'].some((p) => hf[p].primary || hf[p].first || hf[p].even)) lost.push(t('headers and footers'));
  if (state.comments.length) lost.push(t('comments'));
  if (state.library && !state.library.isEmpty) lost.push(t('the sources of the citations'));
  if (!state.mediaKept && /data-media="/.test(state.html)) lost.push(t('audio and video (only their pictures are kept)'));
  if (!lost.length) return true;
  return confirm(t('Features will be lost'), t('The format "%1" cannot store the following parts of this document: %2.\nSave it anyway?', formatName, lost.join(', ')));
}

// The pages for printing and PDF, laid out by the page view (in the print layout).
function printDocumentHtml() {
  if (view.hfEditing) finishHeaderFooterEditing();
  const mode = view.mode;
  if (!view.printLayout) view.setMode('print');
  else view.layoutNow();
  const html = printHtml(view, documentState(), doc.name.replace(/\.[^.]+$/, ''));
  if (mode !== view.mode) view.setMode(mode);
  return html;
}

function notAvailable(err) {
  return String(err?.message || err).includes('NOT_AVAILABLE');
}

// The positions of headings, links and blocks on the printed pages (points from the top left
// corner of a page), for bookmarks, links and the tags of PDF/A level a.
function printStructure() {
  const g = view.geometry();
  const step = g.H + PAGE_GAP;
  const base = editor.root.getBoundingClientRect();
  const zoom = view.zoom;
  const place = (r) => {
    const y = (r.top - base.top) / zoom + g.mt;
    const page = Math.max(0, Math.min(view.pageCount - 1, Math.floor(y / step)));
    const x = (r.left - base.left) / zoom + g.ml;
    const top = y - page * step;
    return { page, rect: [x * 0.75, top * 0.75, (x + r.width / zoom) * 0.75, (top + r.height / zoom) * 0.75] };
  };
  const outline = [...editor.root.querySelectorAll('h1, h2, h3, h4, h5, h6')].filter((h) => h.textContent.trim()).map((h) => {
    const { page, rect } = place(h.getBoundingClientRect());
    return { title: `${h.getAttribute('data-hn') ? `${h.getAttribute('data-hn')} ` : ''}${h.textContent.trim().replace(/\s+/g, ' ')}`, level: Number(h.nodeName[1]), page, top: rect[1] };
  });
  const links = [];
  for (const a of editor.root.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href');
    let target = null;
    if (href.startsWith('#')) {
      const node = bookmarkTarget(editor.root, href.slice(1));
      if (!node || !editor.root.contains(node)) continue;
      target = place(node.getBoundingClientRect());
    } else if (!/^(https?:|mailto:)/i.test(href)) continue;
    for (const r of a.getClientRects()) {
      if (r.width < 1 || r.height < 1) continue;
      const { page, rect } = place(r);
      links.push({ page, rect, uri: target ? '' : href, targetPage: target ? target.page : -1, targetTop: target ? target.rect[1] : 0 });
    }
  }
  const TAGS = { P: 'P', LI: 'P', TD: 'P', TH: 'P', PRE: 'Code', BLOCKQUOTE: 'BlockQuote', CAPTION: 'Caption', FIGCAPTION: 'Caption', IMG: 'Figure' };
  const selector = 'p, h1, h2, h3, h4, h5, h6, li, td, th, pre, blockquote, caption, figcaption, img';
  const blocks = [];
  for (const node of editor.root.querySelectorAll(selector)) {
    if (node.nodeName !== 'IMG' && node.querySelector(selector.replace(', img', ''))) continue;  // only the innermost blocks
    const tag = /^H[1-6]$/.test(node.nodeName) ? node.nodeName : TAGS[node.nodeName] || 'P';
    let rects;
    if (node.nodeName === 'IMG') rects = [node.getBoundingClientRect()];
    else {
      const range = document.createRange();
      range.selectNodeContents(node);
      rects = [...range.getClientRects()];
    }
    // one block per page (a paragraph can continue on the next page)
    const byPage = new Map();
    for (const r of rects) {
      if (r.width < 0.5 || r.height < 0.5) continue;
      const { page, rect } = place(r);
      const b = byPage.get(page);
      byPage.set(page, b ? [Math.min(b[0], rect[0]), Math.min(b[1], rect[1]), Math.max(b[2], rect[2]), Math.max(b[3], rect[3])] : rect);
    }
    for (const [page, rect] of byPage) blocks.push({ page, rect, tag, alt: node.nodeName === 'IMG' ? node.getAttribute('alt') || '' : '' });
  }
  return { outline, links, blocks };
}

let lastPdfExport = { version: '', pdfa: '' };
let lastHtmlExport = { layout: 'window', media: true, headers: true, comments: false };

// Export as HTML (formats/html.js): a copy as one web page; the document keeps its file and format.
async function exportHtmlFile() {
  if (doc.kind !== 'rich') return;
  if (view.hfEditing) finishHeaderFooterEditing();
  const state = documentState();
  const hasMedia = /data-media="/.test(state.html);
  const hasHf = ['header', 'footer'].some((p) => state.hf[p].primary || state.hf[p].first);
  const layout = el('select', null,
    el('option', { value: 'window', selected: lastHtmlExport.layout === 'window' }, t('Fit to the window')),
    el('option', { value: 'page', selected: lastHtmlExport.layout === 'page' }, t('Width of the page')));
  const check = (key, label, available) => {
    const box = el('input', { type: 'checkbox', checked: available && lastHtmlExport[key], disabled: !available });
    return [box, el('label', { class: 'check' }, box, label)];
  };
  const [media, mediaRow] = check('media', t('Embed audio and video (larger file)'), hasMedia);
  const [headers, headersRow] = check('headers', t('Headers and footers'), hasHf);
  const [notes, notesRow] = check('comments', t('Comments'), state.comments.length > 0);
  const ok = await dialog(t('Export as HTML'), el('div', { class: 'pdf-form' },
    el('label', { class: 'field' }, el('span', null, t('Layout')), layout), mediaRow, headersRow, notesRow,
    el('p', { class: 'dialog-note' }, t('Pictures are embedded in the file.'))), okCancel());
  if (!ok) return;
  lastHtmlExport = {
    layout: layout.value, media: hasMedia ? media.checked : lastHtmlExport.media,
    headers: hasHf ? headers.checked : lastHtmlExport.headers, comments: state.comments.length ? notes.checked : lastHtmlExport.comments,
  };
  const base = doc.path ? doc.path.replace(/\.[^.\\/]+$/, '') : doc.name.replace(/\.[^.]+$/, '');
  const path = await ws.saveDialog(`${base}.html`, [{ name: 'HTML', extensions: ['html', 'htm'] }]);
  if (!path) return;
  try {
    const data = exportHtml(state, {
      ...lastHtmlExport, title: doc.properties.title || doc.name.replace(/\.[^.]+$/, ''), properties: doc.properties, page: view.page,
    });
    await ws.writeFile(path, new TextEncoder().encode(data), false);
    toast(t('HTML exported'));
  } catch (err) {
    message(t('Export as HTML'), `${t('The file could not be written.')}\n${String(err?.message || err)}`);
  }
}

// Export as LaTeX: a .tex file, or a ZIP archive with the .tex file and its pictures.
async function exportLatexFile() {
  if (doc.kind !== 'rich') return;
  if (view.hfEditing) finishHeaderFooterEditing();
  const state = { ...documentState(), properties: doc.properties };
  const base = doc.path ? doc.path.replace(/\.[^.\\/]+$/, '') : doc.name.replace(/\.[^.]+$/, '');
  const pictures = /<img\b/i.test(state.html);
  const filters = [{ name: 'LaTeX', extensions: ['tex'] }, { name: `LaTeX ${t('with pictures')} (ZIP)`, extensions: ['zip'] }];
  const path = await ws.saveDialog(`${base}.${pictures ? 'zip' : 'tex'}`, pictures ? filters.reverse() : filters);
  if (!path) return;
  try {
    let data;
    if (/\.zip$/i.test(path)) {
      const name = (path.split(/[\\/]/).pop() || 'document').replace(/\.zip$/i, '').replace(/[^\p{L}\p{N}._-]+/gu, '_') || 'document';
      data = await exportLatexZip(state, name);
    } else {
      data = new TextEncoder().encode((await writeLatex(state)).text);
    }
    await ws.writeFile(path, data, false);
    toast(pictures && !/\.zip$/i.test(path) ? t('LaTeX exported (the pictures are only in the ZIP archive)') : t('LaTeX exported'));
  } catch (err) {
    message(t('Export as LaTeX'), `${t('The file could not be written.')}\n${String(err?.message || err)}`);
  }
}

const PDFA_LEVELS = ['1a', '1b', '2a', '2b', '2u', '3a', '3b', '3u', '4', '4e', '4f'];

// Choice of the PDF version and the PDF/A level. current: the version of an opened file.
async function pdfVersionDialog(title, choice, current) {
  const version = el('select', null,
    el('option', { value: '' }, current ? t('Keep (%1)', current) : t('Standard')),
    ['1.4', '1.5', '1.6', '1.7', '2.0'].map((v) => el('option', { value: v, selected: v === choice.version }, `PDF ${v}`)));
  const pdfa = el('select', null,
    el('option', { value: '' }, t('None')),
    PDFA_LEVELS.map((v) => el('option', { value: v, selected: v === choice.pdfa }, `PDF/A-${v}`)));
  const note = el('p', { class: 'dialog-note' });
  const sync = () => {
    version.disabled = !!pdfa.value;
    note.textContent = pdfa.value
      ? t('PDF/A files are meant for long-term archiving: fonts are embedded, colours are defined and encryption is not allowed.')
      : '';
  };
  pdfa.addEventListener('change', sync);
  sync();
  const ok = await dialog(title, el('div', { class: 'pdf-form' },
    el('label', { class: 'field' }, el('span', null, t('PDF version')), version),
    el('label', { class: 'field' }, el('span', null, 'PDF/A'), pdfa), note), okCancel());
  if (!ok) return null;
  return { version: pdfa.value ? '' : version.value, pdfa: pdfa.value };
}

// File > Properties: title, author, subject and keywords of the document (or of the open PDF).
async function documentProperties() {
  if (doc.kind === 'pdf') {
    await pdfAction(() => pdfView.properties());
    return;
  }
  const fields = {};
  const row = (key, label) => {
    fields[key] = el('input', { value: doc.properties[key] || '' });
    return el('label', { class: 'field' }, el('span', null, label), fields[key]);
  };
  const ok = await dialog(t('Document properties'), el('div', { class: 'pdf-form' },
    row('title', t('Title')), row('author', t('Author')), row('subject', t('Subject')), row('keywords', t('Keywords'))), okCancel());
  if (!ok) return;
  const values = cleanProperties(Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.value])));
  if (PROPERTY_KEYS.every((k) => values[k] === doc.properties[k])) return;
  doc.properties = values;
  markModified(true);
}

async function exportPdf() {
  if (info.platform === 'android') {
    // Android: the print dialog of the system saves the pages as a PDF file
    const go = await dialog(t('Export as PDF'), el('p', { class: 'message' },
      t('Choose "Save as PDF" as the printer in the next dialog.')), okCancel());
    if (go) await printDocument();
    return;
  }
  const choice = await pdfVersionDialog(t('Export as PDF'), lastPdfExport, '');
  if (!choice) return;
  lastPdfExport = choice;
  const base = doc.path ? doc.path.replace(/\.[^.\\/]+$/, '') : doc.name.replace(/\.[^.]+$/, '');
  const path = await ws.saveDialog(`${base}.pdf`, [{ name: plain(t('PDF document (*.pdf)')).replace(/\s*\(.*\)$/, ''), extensions: ['pdf'] }]);
  if (!path) return;
  try {
    const mode = view.mode;
    if (!view.printLayout) view.setMode('print');
    const html = printDocumentHtml();
    const structure = printStructure();
    if (mode !== view.mode) view.setMode(mode);
    const state = documentState();
    const lang = (settings.spellLanguages || [])[0] || language();
    const options = {
      version: choice.version, pdfa: choice.pdfa, ...doc.properties, title: doc.properties.title || doc.name.replace(/\.[^.]+$/, ''),
      lang, ...structure, sourceName: '', source: '',
    };
    if (/^3|^4f/.test(choice.pdfa)) {
      options.sourceName = `${basename(base)}.wsd`;
      options.source = await writeTxtp(state, 'wordspace', info.version);
    }
    await ws.exportPdf(html, path, options);
    toast(t('PDF exported'));
  } catch (err) {
    if (notAvailable(err)) message(t('Export as PDF'), t('This function is not available on this system yet.'));
    else message(t('Export as PDF'), `${t('The PDF file could not be written.')}\n${String(err?.message || err)}`);
  }
}

// ---------------------------------------------------------------------------
// PDF files
// ---------------------------------------------------------------------------

async function openPdf(file) {
  if (!await pdfView.open(file)) return;
  setKind('pdf');
  doc.path = file.path;
  doc.name = file.name;
  doc.format = 'pdf';
  doc.extras = [];
  comments.clear();
  setZoom(view.zoom);
  if (pdfView.outline.length && !info.mobile) showPdfOutline(true);
  if (pdfView.info.repaired) toast(t('The file was damaged and has been repaired.'));
  updateTitle();
  updateStatus();
  ribbon.update();
  pdfView.container.focus({ preventScroll: true });
}

function pdfAction(fn) {
  return Promise.resolve()
    .then(fn)
    .catch((err) => message('PDF', String(err?.message || err)))
    .finally(() => {
      ribbon.update();
      updateTitle();
      updateStatus();
    });
}

function pdfMarkup(kind) {
  if (pdfView.selectedText()) return pdfAction(() => pdfView.markup(kind));
  pdfView.setTool(pdfView.tool === kind ? 'select' : kind);
  return null;
}

async function pdfInsertImage() {
  const file = await ws.pickFile([{ name: t('Pictures'), extensions: ['png', 'jpg', 'jpeg'] }]);
  if (file) await pdfAction(() => pdfView.insertImage(file));
}

async function pdfDeletePage() {
  const page = pdfView.currentPage();
  if (await confirm(t('Delete page'), t('Delete page %1?', page + 1))) await pdfAction(() => pdfView.deletePage());
}

function showPdfOutline(show) {
  const pane = document.getElementById('outline-pane');
  pane.hidden = !show;
  if (!show) return;
  pane.replaceChildren(el('div', { class: 'pane-title' }, t('Bookmarks')));
  const items = pdfView.outline;
  if (!items.length) {
    pane.append(el('div', { class: 'pane-empty' }, t('The document has no bookmarks.')));
    return;
  }
  const add = (list, level, parent) => {
    for (const item of list) {
      const children = el('div', { class: 'pdf-outline-children', hidden: !item.open && level > 0 });
      const toggle = item.children.length
        ? el('button', { type: 'button', class: 'pdf-outline-toggle', onclick: () => {
          children.hidden = !children.hidden;
          toggle.textContent = children.hidden ? '▸' : '▾';
        } }, children.hidden ? '▸' : '▾')
        : el('span', { class: 'pdf-outline-toggle' });
      parent.append(el('div', { class: 'pdf-outline-item', style: `padding-left:${level * 12}px` }, toggle,
        el('button', { type: 'button', class: 'outline-item', title: item.title, onclick: () => {
          if (item.page >= 0) pdfView.scrollTo(item.page, item.top);
          else if (/^(https?:|mailto:)/i.test(item.uri)) ws.openExternal(item.uri);
        } }, item.title || '–')), children);
      add(item.children, level + 1, children);
    }
  };
  add(items, 0, pane);
}

function togglePdfOutline() {
  showPdfOutline(document.getElementById('outline-pane').hidden);
  ribbon.update();
}

async function savePdf(askForPath) {
  let path = doc.path;
  let choice = { version: '', pdfa: '' };
  if (askForPath || !path) {
    choice = await pdfVersionDialog(t('Save as'), { version: '', pdfa: '' }, pdfView.info.version);
    if (!choice) return false;
    path = await ws.saveDialog(path || doc.name, [{ name: plain(t('PDF document (*.pdf)')).replace(/\s*\(.*\)$/, ''), extensions: ['pdf'] }]);
    if (!path) return false;
    if (choice.pdfa && pdfView.info.encrypted &&
      !await confirm('PDF/A', t('PDF/A does not allow encryption. The file will be saved without its password protection.'))) return false;
  }
  try {
    const data = choice.pdfa || choice.version
      ? await ws.pdfConvert(pdfView.id, choice.version, choice.pdfa)
      : await ws.pdfSave(pdfView.id, 'incremental', null);
    await ws.writeFile(path, data);
    pdfView.setInfo(await ws.pdfSaved(pdfView.id), true);
  } catch (err) {
    message(t('Save failed'), t('Could not save "%1":\n%2', basename(path), String(err?.message || err)));
    return false;
  }
  doc.path = path;
  doc.name = basename(path);
  updateTitle();
  updateStatus();
  toast(t('Document saved'));
  return true;
}

async function printPdf() {
  let result;
  try {
    toast(t('Preparing the pages…'));
    result = await ws.print(await pdfView.printHtml());
  } catch (err) {
    if (notAvailable(err)) message(t('Print'), t('This function is not available on this system yet.'));
    else message(t('Print'), t('The document could not be printed.'));
    return;
  }
  if (result?.success) toast(t('Document sent to the printer'));
  else if (result && result.reason && !/cancel/i.test(result.reason)) message(t('Print'), t('The document could not be printed.'));
}

// "Edit as text": the PDF file becomes a new text document.
async function pdfToText() {
  if (!await maySaveFirst()) return;
  let converted;
  try {
    converted = await ws.pdfToHtml(pdfView.id);
  } catch (err) {
    message(t('Edit as text'), String(err?.message || err));
    return;
  }
  const name = doc.name.replace(/\.pdf$/i, '');
  newDocument();
  const w = Math.round(converted.pageWidth * 10) / 10;
  const h = Math.round(converted.pageHeight * 10) / 10;
  const size = Object.entries(PAPER_SIZES).find(([, [a, b]]) => (Math.abs(a - w) < 2 && Math.abs(b - h) < 2) || (Math.abs(a - h) < 2 && Math.abs(b - w) < 2));
  view.page = { ...defaultPage(), size: size ? size[0] : 'Custom', width: w, height: h, orientation: w > h ? 'landscape' : 'portrait' };
  editor.setHtml(converted.html || '<p><br></p>');
  view.layoutNow();
  editor.history.markSaved();
  doc.name = name;
  doc.settingsModified = true;
  updateTitle();
  updateStatus();
  syncRibbon();
}

const PDFA_PROBLEMS = () => ({
  'not-pdfa': t('The file does not claim to be a PDF/A file.'),
  'no-identification': t('The PDF/A identification in the metadata (XMP) is missing.'),
  'other-level': t('The file claims another PDF/A level: %1.'),
  version: t('The PDF version %1 is not allowed for this level.'),
  encrypted: t('The file is encrypted.'),
  'no-id': t('The file identifier is missing.'),
  'no-output-intent': t('The output intent (colour profile) is missing.'),
  'need-appearances': t('Form fields have no fixed appearance (NeedAppearances).'),
  xfa: t('The file contains an XFA form.'),
  'optional-content': t('The file contains layers (optional content), not allowed in PDF/A-1.'),
  action: t('Forbidden action: %1.'),
  'embedded-files': t('Embedded files are only allowed from PDF/A-3 on.'),
  'not-marked': t('The file is not marked as tagged.'),
  'no-structure': t('The structure tree (tags) is missing.'),
  'no-language': t('The language of the document is not set.'),
  lzw: t('LZW compression is not allowed.'),
  jpx: t('JPEG 2000 pictures are not allowed in PDF/A-1.'),
  'external-stream': t('The file refers to external data.'),
  transparency: t('Transparency is not allowed in PDF/A-1 (%1).'),
  'font-not-embedded': t('Font not embedded: %1.'),
  'no-unicode': t('The text of the font %1 cannot be mapped to Unicode.'),
  'annotation-type': t('Annotation type not allowed: %1.'),
  'annotation-flags': t('Annotation is not printed or is hidden: %1.'),
  'annotation-appearance': t('Annotation without appearance: %1.'),
});

async function pdfCheck() {
  const level = el('select', null, PDFA_LEVELS.map((v) => el('option', { value: v, selected: v === (pdfView.info.pdfa || '2B').toLowerCase() }, `PDF/A-${v}`)));
  const ok = await dialog(t('PDF/A check'), el('label', { class: 'field' }, el('span', null, t('Check against')), level), okCancel());
  if (!ok) return;
  let problems;
  try {
    problems = await ws.pdfCheck(pdfView.id, level.value);
  } catch (err) {
    message(t('PDF/A check'), String(err?.message || err));
    return;
  }
  const texts = PDFA_PROBLEMS();
  const list = problems.map((p) => {
    const [code, ...rest] = p.split('|');
    const detail = rest.join('|');
    return (texts[code] || code).replace('%1', detail || '–');
  });
  const body = list.length
    ? el('div', null, el('p', { class: 'message' }, t('The file does not meet the requirements of PDF/A-%1:', level.value)),
      el('ul', { class: 'pdf-problems' }, list.map((x) => el('li', null, x))))
    : el('p', { class: 'message' }, t('No problems were found for PDF/A-%1.', level.value));
  const answer = await dialog(t('PDF/A check'), body, list.length
    ? [{ label: t('Close'), value: null }, { label: t('Save as PDF/A...'), value: 'convert', primary: true }]
    : [{ label: t('OK'), value: null, primary: true }]);
  if (answer === 'convert') savePdf(true);
}

async function printDocument() {
  let result;
  try {
    result = await ws.print(printDocumentHtml());
  } catch (err) {
    if (notAvailable(err)) message(t('Print'), t('This function is not available on this system yet.'));
    else message(t('Print'), t('The document could not be printed.'));
    return;
  }
  if (result?.success) toast(t('Document sent to the printer'));
  else if (result && result.reason && !/cancel/i.test(result.reason)) message(t('Print'), t('The document could not be printed.'));
}

async function openSettings() {
  const languages = await ws.spellLanguages();
  const result = await settingsDialog(settings, languages);
  if (!result) return;
  const languageChanged = (result.language || 'system') !== (settings.language || 'system');
  settings = await ws.setSettings(result);
  editor.autoList = settings.autoList !== false;
  spelling.reset();
  grammar.check();
  setListLanguage((settings.spellLanguages || [])[0] || language());
  editor.renumber();
  if (languageChanged) message(t('Language changed'), t('The new interface language takes effect after restarting Words.'));
  ribbon.update();
}

function about() {
  message(t('About AUTEVICO Bureau Words'), t('AUTEVICO Bureau Words %1\n\nPart of AUTEVICO Bureau.\nLicensed under the GNU General Public License v3 or later.', info.version));
}

main();
