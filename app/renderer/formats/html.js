// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// HTML files: reading (sanitized; pictures only when they are embedded as data URIs, nothing is
// loaded from the network or the disk) and writing as a complete page with the styles.

import { CONTENT_CSS } from '../content-css.js';
import { numberHeadings } from '../headings.js';
import { sanitizeFragment } from '../sanitize.js';
import { escapeHtml } from '../ui.js';
import { defaultNoteFormats, kindOf, noteLabels, noteMarks } from '../notes.js';
import { t } from '../i18n.js';
import { MEDIA_DATA, mimeOf, parseOnlineVideo } from '../media.js';
import { pageSizeMm } from '../pages.js';

export function parseHtml(text) {
  const doc = new DOMParser().parseFromString(text, 'text/html');
  const holder = document.createElement('div');
  holder.append(sanitizeFragment(doc.body));
  return { html: holder.innerHTML, title: doc.title || '' };
}

// Notes: the mark keeps its text (data-note) so that Words reads it back as a note; for
// browsers, the label links to a list of the notes after the text (dropped when read back).
export function notesHtml(html, formats, headingNumbering = null) {
  const holder = document.createElement('div');
  holder.innerHTML = html;
  // numbered headings (drawn by the style sheet from data-hn)
  if (headingNumbering) {
    numberHeadings(holder, headingNumbering);
    html = holder.innerHTML;
  }
  const marks = noteMarks(holder);
  if (!marks.length) return { body: html, lists: '' };
  const labels = noteLabels(holder, formats);
  const lists = { foot: [], end: [] };
  marks.forEach((mark, i) => {
    const label = labels.get(mark);
    mark.removeAttribute('contenteditable');
    mark.innerHTML = `<a href="#ws-note-${i + 1}" id="ws-ref-${i + 1}">${escapeHtml(label)}</a>`;
    lists[kindOf(mark)].push(`<div class="ws-note-item" data-kind="${kindOf(mark)}" id="ws-note-${i + 1}"><a class="ws-note-label" href="#ws-ref-${i + 1}">${escapeHtml(label)}</a>` +
      `<div class="ws-note-text">${mark.dataset.note || ''}</div></div>`);
  });
  let out = '';
  if (lists.foot.length) out += `<section class="ws-notes-list"><hr><h2>${escapeHtml(t('Footnotes'))}</h2>${lists.foot.join('')}</section>`;
  if (lists.end.length) out += `<section class="ws-notes-list"><hr><h2>${escapeHtml(t('Endnotes'))}</h2>${lists.end.join('')}</section>`;
  return { body: holder.innerHTML, lists: out };
}

export function writeHtml(doc, title) {
  const notes = notesHtml(doc.html, doc.noteFormats || defaultNoteFormats(), doc.page?.headingNumbering);
  return `<!DOCTYPE html>
<html lang="${escapeHtml(doc.lang || 'en')}">
<head>
<meta charset="utf-8">
<meta name="generator" content="AUTEVICO Bureau Words">
<title>${escapeHtml(title || '')}</title>
<style>
body { max-width: 800px; margin: 2em auto; padding: 0 1em; background: #fff; }
${CONTENT_CSS}
${doc.styles.css('.ws-doc', { notes: '.ws-doc .ws-notes-list' })}
.ws-doc sup.ws-note::after { content: none; }
.ws-doc sup.ws-note a, .ws-doc a.ws-note-label { text-decoration: none; }
.ws-doc .ws-notes-list h2 { font-size: 11pt; }
.ws-doc hr.ws-page-break { border: 0; border-top: 1px dashed #bbb; margin: 2em 0; }
</style>
</head>
<body>
<div class="ws-doc">
${notes.body}
${notes.lists}
</div>
</body>
</html>
`;
}

// Export as HTML: one file that a browser shows without other files. Pictures are embedded (they
// are data URIs already), audio and video optionally (as <audio>/<video> with data URIs), the
// headers and footers of the first page around the text, the comments as a list after it.
// options: {title, layout: 'window' | 'page', media, headers, comments, properties, page}
export function exportHtml(doc, options = {}) {
  const holder = document.createElement('div');
  holder.innerHTML = doc.html;
  // the parts of the editor that are no content
  for (const n of holder.querySelectorAll('[contenteditable]')) n.removeAttribute('contenteditable');
  for (const n of holder.querySelectorAll('[spellcheck]')) n.removeAttribute('spellcheck');
  // audio and video: the player in place of the picture (the picture is its poster)
  if (options.media && doc.media) {
    for (const img of [...holder.querySelectorAll('img[data-media]')]) {
      const item = doc.media.get(img.dataset.media);
      if (!item?.data) continue;
      const src = `data:${mimeOf(item.name)};base64,${base64(item.data)}`;
      const player = document.createElement(item.video ? 'video' : 'audio');
      player.setAttribute('controls', '');
      if (img.dataset.mediaLoop) player.setAttribute('loop', '');
      if (img.dataset.mediaMuted === '1') player.setAttribute('muted', '');
      player.setAttribute('src', src);
      player.setAttribute('title', item.name);
      if (item.video) {
        player.setAttribute('poster', img.getAttribute('src') || '');
        if (img.style.width) player.style.width = img.style.width;
        player.style.maxWidth = '100%';
        img.replaceWith(player);
      } else {
        img.after(player);
      }
    }
  }
  // online videos: the player of the site (embedded) or the poster as a link to the video
  for (const img of [...holder.querySelectorAll('img[data-media-url]')]) {
    const info = parseOnlineVideo(img.dataset.mediaUrl);
    if (!info) continue;
    if (options.media && info.embed !== info.url) {
      const frame = document.createElement('iframe');
      frame.setAttribute('src', info.embed);
      frame.setAttribute('width', img.getAttribute('width') || '480');
      frame.setAttribute('height', img.getAttribute('height') || '270');
      frame.setAttribute('title', img.getAttribute('alt') || info.provider);
      frame.setAttribute('allow', 'fullscreen; picture-in-picture');
      frame.setAttribute('allowfullscreen', '');
      frame.setAttribute('loading', 'lazy');
      frame.style.border = '0';
      frame.style.maxWidth = '100%';
      img.replaceWith(frame);
    } else {
      const a = document.createElement('a');
      a.setAttribute('href', info.url);
      img.replaceWith(a);
      a.append(img);
    }
  }
  for (const img of holder.querySelectorAll('img[data-media], img[data-media-url]')) {
    for (const name of ['data-media', ...MEDIA_DATA]) img.removeAttribute(name);
  }
  // comments: the commented text is marked and linked to its comment in the list after the text
  let commentList = '';
  const comments = options.comments ? (doc.comments || []) : [];
  if (comments.length) {
    const top = comments.filter((c) => !c.parent);
    const number = new Map(top.map((c, i) => [String(c.id), i + 1]));
    for (const span of holder.querySelectorAll('[data-comment]')) {
      const n = number.get(String(span.dataset.comment));
      if (!n) continue;
      span.classList.add('ws-commented');
      if (!holder.querySelector(`#ws-comment-ref-${n}`)) {
        const ref = document.createElement('sup');
        ref.className = 'ws-comment-ref';
        ref.id = `ws-comment-ref-${n}`;
        ref.innerHTML = `<a href="#ws-comment-${n}">[${n}]</a>`;
        const last = [...holder.querySelectorAll(`[data-comment="${span.dataset.comment}"]`)].pop();
        last.after(ref);
      }
    }
    const when = (c) => (c.date ? new Date(c.date).toLocaleString(doc.lang || undefined) : '');
    const entry = (c) => `<p class="ws-comment-head"><b>${escapeHtml(c.author || '')}</b> <span>${escapeHtml(when(c))}</span></p>` +
      `<p class="ws-comment-text">${escapeHtml(c.text || '').replace(/\n/g, '<br>')}</p>`;
    commentList = `<section class="ws-comments-list"><hr><h2>${escapeHtml(t('Comments'))}</h2>` + top.map((c) => {
      const n = number.get(String(c.id));
      const replies = comments.filter((r) => String(r.parent) === String(c.id));
      return `<div class="ws-comment" id="ws-comment-${n}"><a class="ws-note-label" href="#ws-comment-ref-${n}">[${n}]</a><div>${entry(c)}` +
        replies.map((r) => `<div class="ws-comment-reply">${entry(r)}</div>`).join('') + '</div></div>';
    }).join('') + '</section>';
  }
  for (const n of holder.querySelectorAll('[data-comment]')) n.removeAttribute('data-comment');
  const notes = notesHtml(holder.innerHTML, doc.noteFormats || defaultNoteFormats(), doc.page?.headingNumbering);
  // headers and footers of the first page (page numbers have no meaning on one page)
  const hfPart = (part) => {
    const set = doc.hf?.[part];
    const html = (doc.hf?.differentFirstPage ? set?.first : set?.primary) || '';
    if (!html.replace(/<[^>]*>|\{PAGES?\}|&nbsp;|\s/g, '')) return '';
    return `<${part} class="ws-${part}">${html.replace(/\{PAGES?\}/g, '')}</${part}>`;
  };
  const header = options.headers ? hfPart('header') : '';
  const footer = options.headers ? hfPart('footer') : '';
  // the width of the text: as on the page (its width less the margins), or as the window
  let width = 'max-width: 800px; margin: 2em auto; padding: 0 1em;';
  const page = options.page || doc.page;
  if (options.layout === 'page' && page) {
    const mm = (v) => `${Math.round(v * 100) / 100}mm`;
    const m = page.margins || {};
    width = `width: ${mm(pageSizeMm(page)[0])}; box-sizing: border-box; margin: 2em auto; padding: ${mm(m.top ?? 25)} ${mm(m.right ?? 25)} ${mm(m.bottom ?? 20)} ${mm(m.left ?? 25)}; ` +
      'box-shadow: 0 1px 6px rgba(0, 0, 0, .25);';
  }
  const p = options.properties || {};
  const meta = [['author', p.author], ['description', p.subject], ['keywords', p.keywords]]
    .filter(([, v]) => v).map(([name, v]) => `<meta name="${name}" content="${escapeHtml(v)}">\n`).join('');
  return `<!DOCTYPE html>
<html lang="${escapeHtml(doc.lang || 'en')}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="AUTEVICO Bureau Words">
${meta}<title>${escapeHtml(options.title || '')}</title>
<style>
html { background: ${options.layout === 'page' ? '#e8e8e8' : '#fff'}; }
body { margin: 0; padding: 1px 0; }
.ws-doc { ${width} background: #fff; }
${CONTENT_CSS}
${doc.styles.css('.ws-doc', { notes: '.ws-doc .ws-notes-list' })}
.ws-doc sup.ws-note::after { content: none; }
.ws-doc sup.ws-note a, .ws-doc a.ws-note-label, .ws-doc .ws-comment-ref a { text-decoration: none; }
.ws-doc .ws-notes-list h2, .ws-doc .ws-comments-list h2 { font-size: 11pt; }
.ws-doc hr.ws-page-break { border: 0; border-top: 1px dashed #bbb; margin: 2em 0; }
.ws-doc .ws-header { display: block; border-bottom: 1px solid #ddd; margin-bottom: 1.5em; color: #555; }
.ws-doc .ws-footer { display: block; border-top: 1px solid #ddd; margin-top: 1.5em; color: #555; }
.ws-doc .ws-commented { background: #fff3b0; }
.ws-doc .ws-comment { display: flex; gap: .6em; margin: .4em 0; }
.ws-doc .ws-comment p { margin: 0; }
.ws-doc .ws-comment-head span { color: #777; font-size: .9em; }
.ws-doc .ws-comment-reply { margin: .3em 0 0 1.2em; }
.ws-doc audio { display: block; max-width: 100%; }
@media print { html { background: #fff; } .ws-doc { box-shadow: none; margin: 0 auto; } }
</style>
</head>
<body>
<div class="ws-doc">
${header}
${notes.body}
${notes.lists}
${commentList}
${footer}
</div>
</body>
</html>
`;
}

function base64(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}
