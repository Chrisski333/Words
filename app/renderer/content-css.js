// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// The style sheet of the document content. It is used by the editor, by printing and PDF export
// and by exported HTML files, so that the text looks the same everywhere. The paragraph styles
// (styles.js) come on top of it.

import { FORMATTING_CSS } from './formatting.js';

export const CONTENT_CSS = `
.ws-doc { color: #000; counter-reset: ws-foot ws-end; overflow-wrap: break-word; }
/* the selection as in Word: a light background, the text keeps its own colour (WebKit's default
   turns some text white and leaves other text, e.g. under highlights, in its colour) */
.ws-doc::selection, .ws-doc ::selection { background-color: rgba(0, 110, 230, 0.28); color: inherit; -webkit-text-fill-color: currentcolor; }
.ws-doc p, .ws-doc h1, .ws-doc h2, .ws-doc h3, .ws-doc h4, .ws-doc h5, .ws-doc h6, .ws-doc pre, .ws-doc blockquote { margin-left: 0; margin-right: 0; }
.ws-doc ul, .ws-doc ol { margin: 0 0 8pt; padding-left: var(--wsl-pad, 24pt); }
.ws-doc li[data-marker] { list-style-type: none !important; }
.ws-doc li[data-marker]::before { content: attr(data-marker); display: inline-block; box-sizing: border-box; margin-left: var(--wsl-shift, -18pt);
  text-indent: 0; white-space: pre; font-family: var(--wsl-font, inherit); color: var(--wsl-color, inherit); font-weight: var(--wsl-weight, inherit);
  font-size: var(--wsl-size, inherit); font-style: var(--wsl-style, normal); text-decoration: none; vertical-align: baseline; }
.ws-doc li.wsl-pic[data-marker]::before { background: var(--wsl-pic) no-repeat 0 55% / 0.8em 0.8em; }
.ws-doc li.wsl-follow[data-marker]::before { min-width: var(--wsl-hang, 18pt); padding-right: 3pt; }
.ws-doc li.wsl-right[data-marker]::before { width: 72pt; min-width: 0; padding-right: 0; text-align: right; margin-left: calc(var(--wsl-shift) - 72pt); margin-right: var(--wsl-hang); }
.ws-doc li.wsl-center[data-marker]::before { width: 72pt; min-width: 0; padding-right: 0; text-align: center; margin-left: calc(var(--wsl-shift) - 36pt); margin-right: calc(var(--wsl-hang) - 36pt); }
.ws-doc li > ul, .ws-doc li > ol { margin-bottom: 0; }
.ws-doc li { margin-bottom: 0; }
.ws-doc ul.dash > li:not([data-marker])::marker { content: "\\2013  "; }
.ws-doc ul[data-bullet] > li:not([data-marker])::marker { content: attr(data-bullet) "  "; }
.ws-doc a { color: #0563c1; }
.ws-doc table { border-collapse: collapse; margin: 0 0 8pt; max-width: 100%; }
.ws-doc td, .ws-doc th { border: 1px solid #808080; padding: 4px; vertical-align: top; min-width: 1.5em; text-align: left; font-weight: normal; }
.ws-doc td > p:last-child, .ws-doc th > p:last-child { margin-bottom: 0; }
.ws-doc td[data-text-dir] > *, .ws-doc th[data-text-dir] > * { writing-mode: vertical-rl; margin: 0; }
.ws-doc td[data-text-dir="up"] > *, .ws-doc th[data-text-dir="up"] > * { transform: rotate(180deg); }
.ws-doc img { max-width: 100%; height: auto; }
.ws-doc img[width] { height: auto; }
.ws-doc img[data-wrap="left"], .ws-doc table[data-wrap="left"] { float: left; margin: 0 12px 6px 0; }
.ws-doc img[data-wrap="right"], .ws-doc table[data-wrap="right"] { float: right; margin: 0 0 6px 12px; }
.ws-doc img[data-wrap="block"] { display: block; margin: 6px 0; }
.ws-doc img[data-wrap="block"][data-align="center"] { margin-left: auto; margin-right: auto; }
.ws-doc img[data-wrap="block"][data-align="right"] { margin-left: auto; margin-right: 0; }
.ws-doc img.ws-pick-color { cursor: crosshair; outline: 2px dashed #2b579a; }
.ws-doc :is(p, h1, h2, h3, h4, h5, h6, li):has(img[data-wrap="behind"], img[data-wrap="front"]) { position: relative; }
.ws-doc img[data-wrap="behind"], .ws-doc img[data-wrap="front"] {
  position: absolute; left: attr(data-offset-x px, 0px); top: attr(data-offset-y px, 0px); max-width: none;
}
.ws-doc img[data-wrap="behind"] { z-index: -1; }
.ws-doc img[data-wrap="front"] { z-index: 1; }
.ws-doc .ws-textbox { box-sizing: border-box; width: 240px; border: 1px solid #000; padding: 4px 7px; background: #fff;
  overflow: hidden; margin: 0 0 6px; resize: both; }
.ws-doc .ws-textbox > :first-child { margin-top: 0; }
.ws-doc .ws-textbox > :last-child { margin-bottom: 0; }
.ws-doc .ws-textbox[data-wrap="left"] { float: left; margin: 0 12px 6px 0; }
.ws-doc .ws-textbox[data-wrap="right"] { float: right; margin: 0 0 6px 12px; }
.ws-doc .ws-textbox[data-wrap="front"], .ws-doc .ws-textbox[data-wrap="behind"] { position: absolute; margin: 0; }
.ws-doc .ws-textbox[data-wrap="front"] { z-index: 2; }
.ws-doc .ws-textbox[data-wrap="behind"] { z-index: -1; }
.ws-doc .ws-math { display: inline-block; text-indent: 0; }
.ws-doc p[data-toc].ws-tof, .ws-doc p[data-toc="figure"], .ws-doc p[data-toc="table"], .ws-doc p[data-toc="equation"] { font-weight: normal; padding-left: 0; margin-top: 0; }
.ws-doc .ws-math[data-display="block"] { display: block; text-align: center; margin: 4pt 0; }
.ws-doc .ws-math math { font-family: "Cambria Math", "STIX Two Math", "Latin Modern Math", math, serif; font-size: 1.1em; }
.ws-doc .ws-columns.ws-unequal { display: grid; column-gap: var(--ws-col-gap, 16px); align-items: start; }
.ws-doc .ws-col { min-width: 0; }
.ws-doc .ws-col > :first-child { margin-top: 0; }
.ws-doc .ws-col-sep > .ws-col + .ws-col { border-left: 1px solid #808080; margin-left: calc(var(--ws-col-gap, 16px) / -2); padding-left: calc(var(--ws-col-gap, 16px) / 2); }
.ws-doc pre { font-family: Consolas, "DejaVu Sans Mono", Menlo, monospace; white-space: pre-wrap; }
.ws-doc blockquote { margin-left: 24pt; }
.ws-doc sup.ws-note { cursor: pointer; line-height: 0; font-size: .75em; vertical-align: super; }
.ws-doc .ws-note-item { display: flex; align-items: baseline; gap: 3px; font-size: 9pt; line-height: 1.25; padding-bottom: 2px; color: #000; }
.ws-doc .ws-note-label { flex: none; min-width: 1.3em; font-size: .8em; position: relative; top: -.35em; }
.ws-doc .ws-note-text { flex: 1; min-width: 0; }
.ws-doc .ws-note-text p, .ws-doc .ws-note-text h1, .ws-doc .ws-note-text h2, .ws-doc .ws-note-text h3 { margin: 0; font-size: inherit; }
.ws-doc .ws-note-rule { position: absolute; width: 48mm; height: 0; border-top: .75pt solid #000; }
.ws-doc .ws-push { display: block; }
.ws-doc p[data-toc] { display: flex; align-items: baseline; margin-bottom: 2pt; }
.ws-doc p[data-toc]::after { content: ""; order: 1; flex: 1; border-bottom: 1px dotted #888; margin: 0 4px; min-width: 12px; }
.ws-doc p[data-toc] .ws-toc-page { order: 2; }
.ws-doc p[data-toc][data-level="1"] { font-weight: bold; margin-top: 4pt; }
.ws-doc p[data-toc][data-level="2"] { padding-left: 16pt; }
.ws-doc p[data-toc][data-level="3"] { padding-left: 32pt; }
.ws-doc p[data-toc][data-level="4"], .ws-doc p[data-toc][data-level="5"], .ws-doc p[data-toc][data-level="6"] { padding-left: 48pt; }
/* multilevel lists */
.ws-doc ol.ml-legal, .ws-doc ol.ml-legal ol { list-style: none; counter-reset: ws-ml; padding-left: var(--wsl-pad, 0); }
.ws-doc ol.ml-legal ol { padding-left: var(--wsl-pad, 18pt); }
.ws-doc ol.ml-legal li:not([data-marker]) { counter-increment: ws-ml; }
.ws-doc ol.ml-legal li:not([data-marker])::before { content: counters(ws-ml, ".") ". "; padding-right: 6pt; }
.ws-doc ol.ml-outline { list-style-type: decimal; }
.ws-doc ol.ml-outline ol { list-style-type: lower-alpha; }
.ws-doc ol.ml-outline ol ol { list-style-type: lower-roman; }
.ws-doc ol.ml-outline ol ol ol { list-style-type: decimal; }
.ws-doc ol.ml-classic { list-style-type: upper-roman; }
.ws-doc ol.ml-classic ol { list-style-type: upper-alpha; }
.ws-doc ol.ml-classic ol ol { list-style-type: decimal; }
.ws-doc ol.ml-classic ol ol ol { list-style-type: lower-alpha; }
.ws-doc ol.ml-classic ol ol ol ol { list-style-type: lower-roman; }
.ws-doc ul.ml-bullets { list-style-type: disc; }
.ws-doc ul.ml-bullets ul { list-style-type: circle; }
.ws-doc ul.ml-bullets ul ul { list-style-type: square; }
${FORMATTING_CSS}`;

// Only for printing and PDF: page breaks, no helpers of the editor.
export const PRINT_CSS = `
html, body { margin: 0; padding: 0; background: #fff; }
.ws-doc hr.ws-page-break { break-after: page; border: 0; height: 0; margin: 0; visibility: hidden; }
.ws-doc h1, .ws-doc h2, .ws-doc h3, .ws-doc h4, .ws-doc h5, .ws-doc h6 { break-after: avoid; }
.ws-doc tr, .ws-doc img { break-inside: avoid; }
.ws-doc thead { display: table-header-group; }
.ws-doc p, .ws-doc li { orphans: 2; widows: 2; }
.ws-doc [data-hn]::before { content: attr(data-hn) "\\00a0\\00a0"; }
.ws-doc .ws-hn-tab[data-hn]::before { content: attr(data-hn); display: inline-block; min-width: 1.27cm; padding-right: .4em; box-sizing: border-box; }
`;
