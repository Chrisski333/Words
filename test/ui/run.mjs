// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// UI test of the program in WebKitGTK (Linux) through tauri-driver and WebKitWebDriver:
//   xvfb-run node test/ui/run.mjs src-tauri/target/debug/words
// Needs tauri-driver (cargo install tauri-driver) and WebKitWebDriver (package webkitgtk-webdriver, before Ubuntu 26.04 webkit2gtk-driver) and
// Hunspell dictionaries (src-tauri/dictionaries or /usr/share/hunspell) for en-US.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const app = path.resolve(process.argv[2] || 'src-tauri/target/debug/words');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'words-ui-'));
// Stand-ins for the speech programs of the system (speech.rs): they write down what they get.
const bin = path.join(work, 'bin');
fs.mkdirSync(bin);
fs.writeFileSync(path.join(bin, 'spd-say'), `#!/bin/sh
if [ "$1" = "--cancel" ]; then echo cancel >> "${work}/speech.log"; exit 0; fi
echo "$@" >> "${work}/speech.log"
sleep 3
`, { mode: 0o755 });
fs.writeFileSync(path.join(bin, 'nerd-dictation'), `#!/bin/sh
echo "$1" >> "${work}/speech.log"
if [ "$1" = "end" ]; then touch "${work}/dictation-end"; exit 0; fi
while [ ! -f "${work}/dictation-end" ]; do sleep 0.1; done
rm -f "${work}/dictation-end"
`, { mode: 0o755 });
const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: work, XDG_CONFIG_HOME: path.join(work, 'config'), XDG_DATA_HOME: path.join(work, 'data') };
const driver = spawn('tauri-driver', [], { env, stdio: 'ignore' });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const BASE = 'http://127.0.0.1:4444';

async function req(method, url, body) {
  const r = await fetch(BASE + url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (j.value && j.value.error) throw new Error(`${j.value.error}: ${j.value.message}`);
  return j.value;
}

async function session(args) {
  for (let i = 0; ; i++) {
    try {
      const v = await req('POST', '/session', { capabilities: { alwaysMatch: { 'tauri:options': { application: app, args } } } });
      const id = v.sessionId;
      const s = {
        exec: (script) => req('POST', `/session/${id}/execute/sync`, { script, args: [] }),
        run: (code) => req('POST', `/session/${id}/execute/async`, {
          script: `const done = arguments[arguments.length - 1]; (async () => { ${code} })().then(done, (e) => done({ error: String(e && (e.stack || e)) }))`,
          args: [],
        }),
        keys: async (css, text) => {
          const e = await req('POST', `/session/${id}/element`, { using: 'css selector', value: css });
          return req('POST', `/session/${id}/element/${Object.values(e)[0]}/value`, { text });
        },
        // keys typed where the caret is (without moving it, unlike keys())
        press: (text) => req('POST', `/session/${id}/actions`, { actions: [{ type: 'key', id: 'keyboard',
          actions: [...text].flatMap((c) => [{ type: 'keyDown', value: c }, { type: 'keyUp', value: c }]) }] }),
        shot: () => req('GET', `/session/${id}/screenshot`),
        // mouse actions: [[x, y, 'down' | 'up' | 'move', duration]]
        mouse: (steps) => req('POST', `/session/${id}/actions`, { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: steps.flatMap(([x, y, kind, duration = 0]) => [
          { type: 'pointerMove', x: Math.round(x), y: Math.round(y), origin: 'viewport', duration },
          ...(kind === 'down' ? [{ type: 'pointerDown', button: 0 }] : kind === 'up' ? [{ type: 'pointerUp', button: 0 }] : []),
        ]) }] }),
        end: () => req('DELETE', `/session/${id}`).catch(() => {}),
      };
      await s.run("while (document.getElementById('app').hidden) await new Promise((r) => setTimeout(r, 100));");
      await wait(500);
      return s;
    } catch (err) {
      if (i > 40) throw err;
      await wait(500);
    }
  }
}

const results = [];
async function test(name, fn) {
  // WORDS_TEST_ONLY: run only the tests whose names contain this text
  if (process.env.WORDS_TEST_ONLY && !name.includes(process.env.WORDS_TEST_ONLY)) return;
  try {
    await fn();
    results.push(['ok', name]);
    if (process.env.WORDS_TEST_PROGRESS) console.error('ok', name);
  } catch (err) {
    results.push(['FAIL', name, err.message || String(err?.stack || err)]);
    if (process.env.WORDS_TEST_PROGRESS) console.error('FAIL', name, err.message);
  }
}

const files = path.join(work, 'files');
fs.mkdirSync(files);
fs.writeFileSync(path.join(files, 'a.txt'), 'Hello world\n');
fs.writeFileSync(path.join(files, 'out.pdf'), 'x');
const paragraphs = Array.from({ length: 60 }, (_, i) => `<p>Absatz ${i + 1}: Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.</p>`).join('');
// A small PDF file: text, a link and a text field.
{
  const content = 'BT /F1 24 Tf 40 700 Td (Hello PDF world) Tj ET';
  const objects = [
    '<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[6 0 R]>>>>',
    '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>/Annots[7 0 R 6 0 R]>>',
    `<</Length ${content.length}>>stream\n${content}\nendstream`,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>',
    '<</Type/Annot/Subtype/Widget/FT/Tx/T(name)/V(Anna)/Rect[40 600 240 624]/P 3 0 R/F 4/DA(/Helv 12 Tf 0 g)>>',
    '<</Type/Annot/Subtype/Link/Rect[40 690 200 730]/A<</S/URI/URI(https://example.org)>>/F 4>>',
  ];
  let pdf = '%PDF-1.7\n';
  const offsets = [];
  objects.forEach((o, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  pdf += `trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  fs.writeFileSync(path.join(files, 'test.pdf'), pdf, 'latin1');
}
fs.writeFileSync(path.join(files, 'cols.html'), `<!DOCTYPE html><html><body><p>Before</p><div class="ws-columns" data-columns="TPCOL1|2|50.00,50.00|12.50|1|1">${paragraphs}</div><p>After</p>` +
  `<div class="ws-columns" data-columns="TPCOL1|2|30.00,70.00|12.50|1|1">${paragraphs.replace(/Absatz/g, 'Spalte')}</div><p>End</p></body></html>`);

try {
  let s = await session([path.join(files, 'a.txt'), path.join(files, 'out.pdf')]);

  await test('file from the command line', async () => {
    assert.match(await s.exec('return document.title'), /^a\.txt – Words/);
    assert.match(await s.exec("return document.getElementById('editor').innerText"), /Hello world/);
  });
  await test('program information', async () => {
    const info = await s.run('return await ws.info()');
    assert.equal(info.platform, 'linux');
    assert.match(info.version, /^\d+\.\d+\.\d+/);
  });
  await test('access only to chosen files', async () => {
    assert.match(String((await s.run("try { await ws.readFile('/etc/hostname'); return 'read'; } catch (e) { return String(e); }"))), /Access denied/);
    assert.match(String((await s.run("try { await ws.writeFile('/tmp/words-x.txt', 'a'); return 'written'; } catch (e) { return String(e); }"))), /Access denied/);
  });
  await test('fonts of the system', async () => {
    const fonts = await s.run('return await ws.fontFamilies()');
    assert.ok(Array.isArray(fonts) && fonts.length > 0);
  });
  await test('spelling (Hunspell)', async () => {
    const langs = await s.run('return await ws.spellLanguages()');
    assert.ok(langs.includes('en-US'), JSON.stringify(langs));
    assert.deepEqual(await s.run("return await ws.spellCheck(['en-US'], ['hello', 'wrold'])"), [true, false]);
    assert.ok((await s.run("return await ws.spellSuggest(['en-US'], 'wrold')")).includes('world'));
  });
  await test('PDF export (WebKitGTK)', async () => {
    const target = path.join(files, 'out.pdf');
    await s.run(`await ws.readFile(${JSON.stringify(target)})`); // opened, so it may be written
    const page = '<div class="ws-page"><p>Page</p></div>';
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>@page { size: 210mm 297mm; margin: 0; } html, body { margin: 0; } .ws-page { position: relative; width: 210mm; height: calc(297mm - 1px); overflow: hidden; break-after: page; } .ws-page:last-child { break-after: auto; }</style></head><body>${page}${page}${page}</body></html>`;
    const r = await s.run(`return await ws.exportPdf(${JSON.stringify(html)}, ${JSON.stringify(target)})`);
    assert.equal(r, true, JSON.stringify(r));
    const pdf = fs.readFileSync(target, 'latin1');
    assert.ok(pdf.startsWith('%PDF-'));
    const pages = (pdf.match(/\/Type\s*\/Page(?!s)/g) || []).length;
    assert.equal(pages, 3);
    // PDF/A-2a with bookmarks and tags
    const options = { version: '', pdfa: '2a', title: 'Probe', lang: 'en-US',
      outline: [{ title: 'Chapter', level: 1, page: 1, top: 20 }],
      blocks: [{ page: 0, rect: [0, 0, 595, 100], tag: 'H1', alt: '' }], links: [] };
    assert.equal(await s.run(`return await ws.exportPdf(${JSON.stringify(html)}, ${JSON.stringify(target)}, ${JSON.stringify(options)})`), true);
    const info = await s.run(`const f = await ws.readFile(${JSON.stringify(target)}); const r = await ws.pdfOpen(f.data); await ws.pdfClose(r.info.id);
      return [r.info.pdfa, r.info.version, r.info.title, r.info.outline.map((o) => o.title + ':' + o.page)]`);
    assert.deepEqual(info, ['2A', '1.7', 'Probe', ['Chapter:1']]);
  });
  await test('spelling marks and context menu', async () => {
    await s.exec("const e = document.getElementById('editor'); e.focus(); const r = document.createRange(); r.selectNodeContents(e); r.collapse(false); getSelection().removeAllRanges(); getSelection().addRange(r);");
    await s.keys('#editor', ' Thiss is a tset and the the end.');
    await wait(2500);
    const marks = await s.exec("const h = CSS.highlights.get('ws-spell'); return h ? [...h].map((r) => r.toString()) : []");
    assert.deepEqual(marks.sort(), ['Thiss', 'tset']);
    const grammar = await s.exec("const h = CSS.highlights.get('ws-grammar'); return h ? h.size : 0");
    assert.equal(grammar, 1);
    await s.exec(`const range = [...CSS.highlights.get('ws-spell')].find((r) => r.toString() === 'tset'); const b = range.getBoundingClientRect();
      range.startContainer.parentElement.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 3, clientY: b.top + b.height / 2, button: 2 }));`);
    await wait(800);
    const items = await s.exec("return [...document.querySelectorAll('.popup-menu .popup-item')].map((b) => b.textContent)");
    assert.ok(items.includes('test'), JSON.stringify(items));
    assert.ok(items.includes('Add to dictionary') && items.includes('Paste'), JSON.stringify(items));
    await s.exec("[...document.querySelectorAll('.popup-menu .popup-item')].find((b) => b.textContent === 'test').click()");
    await wait(1500);
    assert.match(await s.exec("return document.getElementById('editor').innerText"), /a test and/);
  });
  await test('DOCX, ODT and RTF: bookmarks, languages, properties', async () => {
    const r = await s.run(`
      const [dw, dr, ow, or, rw, rr, st, pg, nt] = await Promise.all(['formats/docx-write.js', 'formats/docx-read.js',
        'formats/odt-write.js', 'formats/odt-read.js', 'formats/rtf-write.js', 'formats/rtf-read.js', 'styles.js', 'pages.js', 'notes.js']
        .map((f) => import(new URL(f, location.href).href)));
      const doc = {
        html: '<p data-bookmark="ziel">Ziel</p><p lang="en-US">English text</p><p>Deutsch <span lang="fr-FR">bonjour</span> und <span spellcheck="false">XYZ</span></p><ul><li data-bookmark="punkt">Punkt</li></ul><p><a href="#ziel">Sprung</a></p>' +
          '<p>Rev <ins class="ws-rev" data-author="Anna" data-date="2026-01-02T03:04:00Z">neu</ins><del class="ws-rev" data-author="Ben" data-date="2026-01-02T03:04:00Z">alt</del></p>' +
          '<div class="ws-textbox" data-wrap="right" style="width: 200px; border: 1px solid #ff0000; background-color: #ffff00"><p>Im Kasten</p><p>Zweiter</p></div><p>Daneben</p>' +
          '<div class="ws-textbox" data-wrap="front" style="width: 150px; height: 80px; margin-left: 30px; margin-top: 40px; border: none"><p>Frei</p></div><p>Ende</p>' +
          '<p>Formel <span class="ws-math" data-math="\\\\frac{a+b}{2}+x^{2}-\\\\sqrt[3]{y}"></span> fertig</p>' +
          '<p><span class="ws-math" data-display="block" data-math="\\\\sum_{i=1}^{n} i^2=\\\\left(\\\\alpha\\\\le\\\\beta\\\\right)"></span></p>',
        trackChanges: true,
        page: pg.defaultPage(), hf: pg.defaultHeaderFooter(), styles: new st.StyleSet(), noteFormats: nt.defaultNoteFormats(),
        extras: [], comments: [], lang: 'de-DE',
        properties: { title: 'Titel', author: 'Autorin', subject: 'Thema', keywords: 'eins, zwei' },
      };
      const out = { files: {} };
      const tm = await import(new URL('math.js', location.href).href);
      const tb = await import(new URL('textboxes.js', location.href).href);
      const tx = await import(new URL('formats/txtp.js', location.href).href);
      const wsd = [(d) => tx.writeTxtp(d, 'wordspace', '0'), (b) => tx.parseTxtp(typeof b === 'string' ? b : new TextDecoder().decode(b))];
      for (const [name, write, read] of [['docx', dw.writeDocx, dr.parseDocx], ['odt', ow.writeOdt, or.parseOdt], ['rtf', rw.writeRtf, rr.parseRtf], ['wsd', ...wsd]]) {
        let bytes = await write(doc);
        if (typeof bytes === 'string') bytes = new TextEncoder().encode(bytes);
        out.files[name] = btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
        const back = await read(bytes);
        const holder = document.createElement('div');
        holder.innerHTML = back.html;
        out[name] = {
          bookmarks: [...holder.querySelectorAll('[data-bookmark]')].map((e) => e.dataset.bookmark).join(','),
          lang: [...holder.querySelectorAll('[lang]')].map((e) => e.getAttribute('lang')).join(','),
          noProof: [...holder.querySelectorAll('[spellcheck="false"]')].map((e) => e.textContent).join(','),
          docLang: back.lang,
          link: holder.querySelector('a')?.getAttribute('href'),
          props: Object.values(back.properties || {}).join('|'),
          revisions: [...holder.querySelectorAll('ins, del')].map((e) => [e.nodeName, e.dataset.author, e.textContent, (e.dataset.date || '').slice(0, 10)].join(':')).join(','),
          track: back.trackChanges,
          math: [...holder.querySelectorAll('span.ws-math')].map((m) => (m.dataset.display || 'inline') + ':' + tm.toLinear(tm.treeOf(m))).join(','),
          boxes: [...holder.querySelectorAll('div.ws-textbox')].map((b) => {
            const p = tb.textBoxProps(b);
            return [p.wrap, Math.round(p.width), Math.round(p.height), Math.round(p.x), Math.round(p.y), p.border || '-', p.fill || '-', b.textContent, b.nextElementSibling?.textContent].join(':');
          }).join(','),
        };
      }
      return out;
    `);
    assert.ok(!r.error, r.error);
    // WORDS_FORMATS_OUT=<dir>: keep the written files (to check them with other programs)
    if (process.env.WORDS_FORMATS_OUT) for (const [f, b64] of Object.entries(r.files)) fs.writeFileSync(path.join(process.env.WORDS_FORMATS_OUT, `test.${f}`), Buffer.from(b64, 'base64'));
    for (const f of ['docx', 'odt', 'rtf', 'wsd']) {
      assert.deepEqual(r[f], { bookmarks: 'ziel,punkt', lang: 'en-US,fr-FR', noProof: 'XYZ', docLang: 'de-DE', link: '#ziel', props: 'Titel|Autorin|Thema|eins, zwei',
        revisions: 'INS:Anna:neu:2026-01-02,DEL:Ben:alt:2026-01-02', track: true,
        boxes: 'right:200:0:0:0:#ff0000:#ffff00:Im KastenZweiter:Daneben,front:150:80:30:40:-:-:Frei:Ende',
        math: 'inline:\\frac{a+b}{2}+x^2-\\sqrt[3]{y},block:\\sum_{i=1}^ni^2=\\left(\\alpha\\le\\beta\\right)' }, f);
    }
  });
  await test('tracked changes and text boxes are read', async () => {
    const r = await s.run(`
      const [zip, dr, or, rr] = await Promise.all(['formats/zip.js', 'formats/docx-read.js', 'formats/odt-read.js', 'formats/rtf-read.js']
        .map((f) => import(new URL(f, location.href).href)));
      const text = async (html) => { const d = document.createElement('div'); d.innerHTML = html; return [...d.children].map((c) => c.textContent).join(' ').replace(/\\s+/g, ' ').trim(); };
      const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
      const dz = new zip.ZipWriter();
      dz.add('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
      dz.add('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
      dz.add('word/document.xml', '<?xml version="1.0"?><w:document ' + W + '><w:body><w:p><w:r><w:t xml:space="preserve">Alt </w:t></w:r><w:del w:id="1"><w:r><w:delText>weg</w:delText></w:r></w:del><w:ins w:id="2"><w:r><w:t>Neu</w:t></w:r></w:ins>' +
        '<w:r><w:drawing><wp:anchor><a:graphic><a:graphicData><wps:wsp><wps:txbx><w:txbxContent><w:p><w:r><w:t>Box text</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r></w:p></w:body></w:document>');
      const docx = await text((await dr.parseDocx(await dz.finish())).html);
      const T = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/"';
      const oz = new zip.ZipWriter();
      oz.add('mimetype', 'application/vnd.oasis.opendocument.text', false);
      oz.add('content.xml', '<?xml version="1.0"?><office:document-content ' + T + '><office:body><office:text><text:tracked-changes><text:changed-region text:id="c1"><text:deletion><text:p>weg</text:p></text:deletion></text:changed-region></text:tracked-changes>' +
        '<text:p>Alt <text:change text:change-id="c1"/>Neu<draw:frame><draw:text-box><text:p>Box text</text:p></draw:text-box></draw:frame></text:p></office:text></office:body></office:document-content>');
      const odt = await text((await or.parseOdt(await oz.finish())).html);
      const rtfSource = '{\\\\rtf1\\\\ansi{\\\\info{\\\\title T}}Alt {\\\\deleted weg}Neu{\\\\shp{\\\\*\\\\shpinst{\\\\sp{\\\\sn shapeType}{\\\\sv 202}}{\\\\shptxt Box text\\\\par}}{\\\\shprslt Fallback}}\\\\par}';
      const rtf = await text((await rr.parseRtf(new TextEncoder().encode(rtfSource))).html);
      return { docx, odt, rtf };
    `);
    assert.ok(!r.error, r.error);
    for (const f of ['docx', 'odt', 'rtf']) assert.equal(r[f], 'Box text Alt wegNeu', f);
  });
  await test('track changes: typing, deleting, accept, reject', async () => {
    const click = (label) => s.exec(`document.querySelector('[aria-label="${label}"]').click()`);
    const html = () => s.exec("return [...document.querySelectorAll('#editor ins, #editor del')].map((e) => e.nodeName + ':' + e.textContent).join(',')");
    const text = () => s.exec("return document.getElementById('editor').innerText.trim()");
    await s.exec("const e = document.getElementById('editor'); e.focus(); getSelection().selectAllChildren(e);");
    await s.keys('#editor', 'Alpha beta');
    await click('Track changes');
    await s.keys('#editor', '\uE009\uE010\uE000');
    await s.keys('#editor', ' gamma');
    await s.keys('#editor', '\uE009\uE011\uE000');
    for (let i = 0; i < 5; i++) await s.keys('#editor', '\uE017');
    await wait(300);
    assert.equal(await html(), 'DEL:Alpha,INS: gamma');
    await click('Reject all changes');
    assert.equal(await text(), 'Alpha beta');
    await s.keys('#editor', '\uE009z\uE000');
    assert.equal(await html(), 'DEL:Alpha,INS: gamma');
    await click('Accept all changes');
    assert.equal(await text(), 'beta gamma');
    await click('Track changes');
  });
  await test('text box: insert, type, properties', async () => {
    await s.exec("const e = document.getElementById('editor'); e.focus(); getSelection().selectAllChildren(e);");
    await s.keys('#editor', 'Text next to the box');
    await s.exec(`document.querySelector('[aria-label="Text box"]').click()`);
    await s.keys('#editor', 'Inside');
    const r = await s.exec(`const b = document.querySelector('#editor div.ws-textbox');
      return b && [b.dataset.wrap, b.textContent, b.nextElementSibling?.textContent.trim(), getComputedStyle(b).float].join('|')`);
    assert.equal(r, 'right|Inside|Text next to the box|right');
    await s.run(`const tb = await import(new URL('textboxes.js', location.href).href);
      const b = document.querySelector('#editor div.ws-textbox');
      tb.applyTextBoxProps(b, { ...tb.textBoxProps(b), wrap: 'front', x: 20, y: 30 });`);
    assert.equal(await s.exec("return getComputedStyle(document.querySelector('#editor div.ws-textbox')).position"), 'absolute');
  });
  await test('equation: insert, render, edit', async () => {
    await s.exec("const e = document.getElementById('editor'); e.innerHTML = '<p><br></p>'; e.focus(); getSelection().selectAllChildren(e.firstChild);");
    await s.keys('#editor', 'Formula ');
    await s.exec(`document.querySelector('button[aria-label^="Equation"]').click()`);
    await wait(300);
    await s.exec(`const i = document.querySelector('.equation-input'); i.value = '\\\\frac{a}{b}'; i.dispatchEvent(new Event('input'));
      document.querySelector('.equation-button[title="Superscript"]')?.click();`);
    await s.keys('.equation-input', '2');
    assert.ok(await s.exec("return !!document.querySelector('.equation-preview mfrac')"));
    await s.exec("[...document.querySelectorAll('.dialog-backdrop')].pop().querySelector('button.primary').click()");
    await wait(300);
    const r = await s.exec(`const m = document.querySelector('#editor span.ws-math');
      return m && [m.dataset.math, !!m.querySelector('math mfrac'), !!m.querySelector('msup'), m.getAttribute('contenteditable')].join('|')`);
    assert.equal(r, '\\frac{a}{b}^{2}|true|true|false');
  });
  await test('font and size lists show all entries', async () => {
    await s.exec("const e = document.getElementById('editor'); e.innerHTML = '<p>Größe ändern</p>'; e.focus(); getSelection().selectAllChildren(e.firstChild);");
    await s.exec("document.querySelector('.rb-combo.rb-size .rb-combo-arrow').click()");
    await wait(200);
    const sizes = await s.exec("return [...document.querySelectorAll('.rb-combo-list .rb-combo-row')].map((r) => r.textContent)");
    assert.ok(sizes.length >= 14 && sizes.includes('8') && sizes.includes('72'), sizes.join(' '));
    await s.exec("[...document.querySelectorAll('.rb-combo-list .rb-combo-row')].find((r) => r.textContent === '20').click()");
    await wait(300);
    const px = parseFloat(await s.exec("return getComputedStyle(document.querySelector('#editor p span') || document.querySelector('#editor p')).fontSize"));
    assert.ok(Math.abs(px * 0.75 - 20) < 0.01, String(px));
    assert.equal(await s.exec("return document.querySelector('.rb-combo.rb-size input').value"), '20');
    assert.equal(await s.exec("return document.querySelectorAll('.rb-combo-list').length"), 0);
    // fonts: the list holds all fonts but builds only the rows in view
    await s.exec("document.querySelector('.rb-combo.rb-font .rb-combo-arrow').click()");
    await wait(200);
    const fonts = await s.exec("const l = document.querySelector('.rb-combo-list'); return [l.querySelectorAll('.rb-combo-row').length, l.firstChild.offsetHeight / 24]");
    assert.ok(fonts[1] >= 2 && fonts[0] <= 22 && fonts[0] >= Math.min(2, fonts[1]), JSON.stringify(fonts));
    await s.keys('.rb-combo.rb-font input', '\uE007'); // Enter: keeps the font of the field
    await wait(200);
    assert.equal(await s.exec("return document.querySelectorAll('.rb-combo-list').length"), 0);
  });
  await test('underline and strikethrough menus, highlight palette', async () => {
    await s.exec("const e = document.getElementById('editor'); e.innerHTML = '<p>eins zwei drei</p>'; e.focus(); const r = document.createRange(); r.setStart(e.firstChild.firstChild, 5); r.setEnd(e.firstChild.firstChild, 9); getSelection().removeAllRanges(); getSelection().addRange(r);");
    await s.exec("document.querySelector('[data-command=\"underline\"] .rb-split-arrow').click()");
    await wait(200);
    const labels = await s.exec("return [...document.querySelectorAll('.popup-menu .popup-label')].map((l) => l.textContent)");
    assert.ok(labels.length >= 10, labels.join(' | '));
    await s.exec("[...document.querySelectorAll('.popup-menu .popup-item')][3].click()"); // dotted
    await wait(300);
    const u = await s.exec("const u = document.querySelector('#editor u'); return u ? [u.textContent, u.style.textDecorationStyle] : null");
    assert.deepEqual(u, ['zwei', 'dotted']);
    // double strikethrough on the same word keeps the dotted underline
    await s.exec("document.querySelector('[data-command=\"strike\"] .rb-split-arrow').click()");
    await wait(200);
    await s.exec("[...document.querySelectorAll('.popup-menu .popup-item')][1].click()");
    await wait(300);
    const both = await s.exec("const u = document.querySelector('#editor u'), x = document.querySelector('#editor s, #editor strike'); return [u?.style.textDecorationStyle, x?.style.textDecorationStyle, x?.textContent]");
    assert.deepEqual(both, ['dotted', 'double', 'zwei']);
    // the button removes the strikethrough again
    await s.exec("document.querySelector('[data-command=\"strike\"] .rb-button:not(.rb-split-arrow)').click()");
    await wait(300);
    assert.equal(await s.exec("return document.querySelectorAll('#editor s, #editor strike').length"), 0);
    assert.equal(await s.exec("return document.querySelector('#editor u')?.style.textDecorationStyle"), 'dotted');
    // DOCX keeps the underline style
    const ulFormat = await s.run("const { mergeFormat } = await import('./formats/docx-write.js'); return mergeFormat({}, document.querySelector('#editor u')).underline;");
    assert.equal(ulFormat, 'dotted');
    // highlight: the colour palette of the font colour
    await s.exec("document.querySelector('[data-command=\"highlight\"] .rb-split-arrow').click()");
    await wait(200);
    assert.ok(await s.exec("return document.querySelectorAll('.popup-menu .cp-theme .cp-swatch').length") > 20);
    await s.exec("document.querySelector('.popup-menu .cp-row .cp-swatch').click()");
    await wait(300);
    assert.ok(await s.exec("return [...document.querySelectorAll('#editor span')].some((x) => x.style.backgroundColor)"));
  });
  await test('sort list items and table rows', async () => {
    await s.exec("const e = document.getElementById('editor'); e.innerHTML = '<ul><li>Kirsche</li><li>apfel<ul><li>unten</li></ul></li><li>Banane</li></ul><table><tbody><tr><th>Name</th><th>Zahl</th></tr><tr><td>a</td><td>10</td></tr><tr><td>b</td><td>9</td></tr><tr><td>c</td><td>-1</td></tr></tbody></table>'; e.focus(); const r = document.createRange(); r.setStart(e.querySelector('li').firstChild, 2); r.collapse(true); getSelection().removeAllRanges(); getSelection().addRange(r);");
    await s.exec("document.querySelector('button.rb-button[aria-label=\"Sort...\"]').click()");
    await wait(300);
    await s.exec("[...document.querySelectorAll('.dialog-backdrop')].pop().querySelector('button.primary').click()");
    await wait(300);
    assert.deepEqual(await s.exec("return [...document.querySelectorAll('#editor > ul > li')].map((li) => li.firstChild.textContent)"), ['apfel', 'Banane', 'Kirsche']);
    assert.equal(await s.exec("return document.querySelector('#editor > ul > li ul li')?.textContent"), 'unten');
    // undo restores the order
    await s.keys('#editor', '\uE009z\uE009');
    await wait(300);
    assert.equal(await s.exec("return document.querySelector('#editor > ul > li').firstChild.textContent"), 'Kirsche');
    // table: by the second column as numbers, descending, with the header row
    await s.exec("const c = document.querySelectorAll('#editor td')[1]; const r = document.createRange(); r.setStart(c.firstChild, 1); r.collapse(true); getSelection().removeAllRanges(); getSelection().addRange(r);");
    await s.exec("document.querySelector('button.rb-button[aria-label=\"Sort...\"]').click()");
    await wait(300);
    await s.exec("const d = [...document.querySelectorAll('.dialog-backdrop')].pop(); const [by, type, order] = d.querySelectorAll('select'); by.value = '1'; type.value = 'number'; order.value = 'desc'; d.querySelector('button.primary').click();");
    await wait(300);
    assert.deepEqual(await s.exec("return [...document.querySelectorAll('#editor tr')].map((r) => r.cells[0].textContent)"), ['Name', 'a', 'b', 'c']);
  });
  await test('character formats keep the font; grow, shrink, change case, clear', async () => {
    const select = "const e = document.getElementById('editor'); e.focus(); getSelection().selectAllChildren(e.firstChild);";
    const html = (h) => s.exec(`document.getElementById('editor').innerHTML = ${JSON.stringify(h)}; ${select}`);
    const fontOf = "return getComputedStyle(document.evaluate('//*[@id=\"editor\"]//text()[contains(., \"schöne\")]', document, null, 9, null).singleNodeValue.parentElement)";
    // the size and small caps do not change the font (WebKit's fontName removed it)
    await html('<p style="font-family: serif">Hallo <span style="font-family: monospace">schöne</span> Welt</p>');
    await s.exec("const b = document.querySelector('.rb-combo.rb-size input'); b.focus(); b.value = '20'; b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));");
    await wait(300);
    assert.match(await s.exec(fontOf + '.fontFamily'), /monospace/);
    assert.ok(Math.abs(parseFloat(await s.exec(fontOf + '.fontSize')) * 0.75 - 20) < 0.01);
    assert.equal(await s.exec("return document.querySelector('#editor p').style.fontFamily"), 'serif');
    await s.exec(select + "document.querySelector('button.rb-button[aria-label=\"Small caps\"]').click()");
    await wait(300);
    assert.match(await s.exec(fontOf + '.fontFamily'), /monospace/);
    assert.equal(await s.exec(fontOf + '.fontVariantCaps'), 'small-caps');
    // the selection stays visible while the size box has the focus
    await s.exec(select + "document.querySelector('.rb-combo.rb-size input').focus()");
    await wait(100);
    assert.equal(await s.exec("return !window.CSS?.highlights || CSS.highlights.has('ws-inactive-selection')"), true);
    await s.exec("document.getElementById('editor').focus()");
    // grow and shrink: every part gets its own next size
    await html('<p>klein <span style="font-size: 28pt">gross</span></p>');
    await s.exec("document.querySelector('button.rb-button[aria-label=\"Grow Font\"]').click()");
    await wait(300);
    const sizes = () => s.exec("return [...document.querySelectorAll('#editor p *')].filter((x) => x.firstChild?.nodeType === 3).map((x) => x.textContent + ':' + Math.round(parseFloat(getComputedStyle(x).fontSize) * 0.75 * 2) / 2)");
    assert.deepEqual(await sizes(), ['klein :12', 'gross:36']);
    await s.exec("document.querySelector('button.rb-button[aria-label=\"Shrink Font\"]').click()");
    await s.exec("document.querySelector('button.rb-button[aria-label=\"Shrink Font\"]').click()");
    await wait(300);
    assert.deepEqual(await sizes(), ['klein :10.5', 'gross:26']);
    // change case: menu and Shift+F3
    await html('<p>hallo <b>schöne</b> welt. noch was</p>');
    await s.exec("document.querySelector('button.rb-case').click()");
    await wait(200);
    await s.exec("document.querySelectorAll('.popup-menu .popup-item')[0].click()");
    await wait(300);
    assert.equal(await s.exec("return document.querySelector('#editor p').innerHTML"), 'Hallo <b>schöne</b> welt. Noch was');
    await s.exec("document.querySelector('button.rb-case').click()");
    await wait(200);
    await s.exec("document.querySelectorAll('.popup-menu .popup-item')[2].click()");
    await wait(300);
    assert.equal(await s.exec("return document.querySelector('#editor p').textContent"), 'HALLO SCHÖNE WELT. NOCH WAS');
    assert.equal(await s.exec("return getSelection().toString()"), 'HALLO SCHÖNE WELT. NOCH WAS');
    // clear formatting keeps links and comments
    await html('<p><b>fett</b> <a href="https://example.org"><i>link</i></a> <span data-comment="c1" style="color: red">notiz</span></p>');
    await s.exec("document.querySelector('button.rb-button[aria-label=\"Clear Formatting\"]').click()");
    await wait(300);
    assert.equal(await s.exec("return document.querySelector('#editor p').innerHTML"), 'fett <a href="https://example.org">link</a> <span data-comment="c1">notiz</span>');
  });
  await test('move text with the mouse; paste options', async () => {
    // dialogs left open by earlier tests would take the mouse
    await s.exec("for (const d of document.querySelectorAll('.dialog-backdrop')) (d.querySelector('button.primary') || d.querySelector('button'))?.click();");
    await wait(200);
    await s.exec("const e = document.getElementById('editor'); e.innerHTML = '<p>Erstes Wort hier.</p><p>Zweiter Absatz ganz unten.</p>'; e.focus(); const t = e.firstChild.firstChild; const r = document.createRange(); r.setStart(t, 0); r.setEnd(t, 7); getSelection().removeAllRanges(); getSelection().addRange(r);");
    await wait(200);
    const pos = await s.exec("const e = document.getElementById('editor'); const a = getSelection().getRangeAt(0).getBoundingClientRect(); const t = e.children[1].firstChild; const r = document.createRange(); r.setStart(t, 15); r.setEnd(t, 16); const b = r.getBoundingClientRect(); return [a.left + 12, a.top + a.height / 2, b.left + 1, b.top + b.height / 2]");
    await s.mouse([[pos[0], pos[1], 'down'], [pos[0] + 8, pos[1] + 4, 'move', 100], [pos[2], pos[3], 'move', 300], [pos[2], pos[3], 'up']]);
    await wait(400);
    assert.deepEqual(await s.exec("return [...document.querySelectorAll('#editor p')].map((p) => p.textContent)"), ['Wort hier.', 'Zweiter Absatz Erstes ganz unten.']);
    assert.equal(await s.exec("return getSelection().toString()"), 'Erstes ');
    // the drag of the web view (synthetic events: WebDriver cannot drop): the data for other
    // programs, a drop in the document, a move into another program
    const dragged = await s.exec(`
      const e = document.getElementById('editor');
      e.innerHTML = '<p>Eins <b>zwei</b> drei.</p><p>Vier.</p>'; e.focus();
      const t = e.firstChild;
      const r = document.createRange(); r.setStart(t.firstChild, 5); r.setEnd(t.childNodes[2], 0);
      getSelection().removeAllRanges(); getSelection().addRange(r);
      const dt = new DataTransfer();
      t.querySelector('b').dispatchEvent(new DragEvent('dragstart', { dataTransfer: dt, bubbles: true, cancelable: true }));
      const data = [dt.getData('text/plain'), dt.getData('text/html')];
      const end = e.children[1].firstChild; const b = document.createRange(); b.setStart(end, 4); b.setEnd(end, 5);
      const rect = b.getBoundingClientRect();
      e.children[1].dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true, clientX: rect.left + 1, clientY: rect.top + rect.height / 2 }));
      const caret = !!document.querySelector('.ws-drop-caret');
      e.children[1].dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true, clientX: rect.left + 1, clientY: rect.top + rect.height / 2 }));
      t.dispatchEvent(new DragEvent('dragend', { dataTransfer: dt, bubbles: true }));
      return [...data, caret, [...e.querySelectorAll('p')].map((p) => p.innerHTML), !!document.querySelector('.ws-drop-caret')];`);
    assert.deepEqual(dragged, ['zwei', '<b>zwei</b>', true, ['Eins  drei.', 'Vier<b>zwei</b>.'], false]);
    const outside = await s.exec(`
      const e = document.getElementById('editor');
      e.innerHTML = '<p>Eins zwei drei.</p>'; e.focus();
      const r = document.createRange(); r.setStart(e.firstChild.firstChild, 5); r.setEnd(e.firstChild.firstChild, 10);
      getSelection().removeAllRanges(); getSelection().addRange(r);
      const dt = new DataTransfer();
      e.firstChild.dispatchEvent(new DragEvent('dragstart', { dataTransfer: dt, bubbles: true, cancelable: true }));
      Object.defineProperty(dt, 'dropEffect', { value: 'move' });   // as the other program reports it
      e.firstChild.dispatchEvent(new DragEvent('dragend', { dataTransfer: dt, bubbles: true }));
      return e.firstChild.textContent;`);
    assert.equal(outside, 'Eins drei.');
    await s.keys('#editor', '\uE009z\uE000');
    await wait(200);
    assert.equal(await s.exec("return document.querySelector('#editor p').textContent"), 'Eins zwei drei.');
    // a click into the selection puts the cursor there
    await s.exec("const e = document.getElementById('editor'); getSelection().selectAllChildren(e.firstChild);");
    const p = await s.exec("const b = document.querySelector('#editor p').getBoundingClientRect(); return [b.left + 20, b.top + b.height / 2]");
    await s.mouse([[p[0], p[1], 'down'], [p[0], p[1], 'up']]);
    await wait(200);
    assert.equal(await s.exec("return getSelection().isCollapsed"), true);
    // paste: keep the source format, then merge formatting and text only from the options button
    await s.exec("const e = document.getElementById('editor'); e.innerHTML = '<p style=\"font-family: monospace\">Ziel: </p>'; e.focus(); const r = document.createRange(); r.selectNodeContents(e.firstChild); r.collapse(false); getSelection().removeAllRanges(); getSelection().addRange(r); const dt = new DataTransfer(); dt.setData('text/html', '<span style=\"font-family: serif; color: red; font-size: 20pt\"><b>fett</b> rot</span>'); dt.setData('text/plain', 'fett rot'); e.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));");
    await wait(400);
    assert.match(await s.exec("return document.querySelector('#editor p').innerHTML"), /color: red/);
    assert.ok(await s.exec("return !!document.querySelector('.paste-options')"));
    await s.exec("document.querySelector('.paste-options').click()");
    await wait(200);
    await s.exec("document.querySelectorAll('.popup-menu .popup-item')[1].click()");
    await wait(400);
    const merged = await s.exec("return document.querySelector('#editor p').innerHTML");
    assert.ok(!/color|serif|20pt/.test(merged) && /<b>fett<\/b>/.test(merged), merged);
    await s.exec("document.querySelector('.paste-options').click()");
    await wait(200);
    await s.exec("document.querySelectorAll('.popup-menu .popup-item')[2].click()");
    await wait(400);
    assert.equal(await s.exec("return document.querySelector('#editor p').innerHTML"), 'Ziel: fett rot');
    await s.keys('#editor', 'x');
    await wait(100);
    assert.equal(await s.exec("return !!document.querySelector('.paste-options')"), false);
  });
  await test('language of the text in the status bar and the language dialog', async () => {
    await s.exec("const e = document.getElementById('editor'); e.innerHTML = '<p>Hallo world und mehr</p>'; e.focus(); const t = e.firstChild.firstChild; const r = document.createRange(); r.setStart(t, 6); r.setEnd(t, 11); getSelection().removeAllRanges(); getSelection().addRange(r);");
    await wait(300);
    const label = () => s.exec("return document.querySelector('.sb-lang').textContent");
    const before = await label();
    assert.ok(before.length > 1, before);
    await s.exec("document.querySelector('.sb-lang').click()");
    await wait(300);
    await s.exec("const list = document.querySelector('.lang-list'); list.value = 'en-GB'; document.querySelector('.dialog-backdrop button.primary').click();");
    await wait(400);
    assert.equal(await s.exec("return [...document.querySelectorAll('#editor span[lang]')].map((e) => e.lang + ':' + e.textContent).join()"), 'en-GB:world');
    const english = await s.exec("return new Intl.DisplayNames([document.documentElement.lang || 'en'], { type: 'language' }).of('en-GB')");
    assert.equal((await label()).toLowerCase(), english.toLowerCase());
    // the cursor in other text shows its language; a selection over both: several languages
    await s.exec("const p = document.querySelector('#editor p'); const r = document.createRange(); r.setStart(p.firstChild, 2); r.collapse(true); getSelection().removeAllRanges(); getSelection().addRange(r);");
    await wait(300);
    assert.equal(await label(), before);
    await s.exec("getSelection().selectAllChildren(document.querySelector('#editor p'));");
    await wait(300);
    assert.notEqual(await label(), before);
    assert.notEqual((await label()).toLowerCase(), english.toLowerCase());
    // do not check spelling
    await s.exec("const sp = document.querySelector('#editor span[lang]'); getSelection().selectAllChildren(sp); document.querySelector('.sb-lang').click()");
    await wait(300);
    await s.exec("const d = document.querySelector('.dialog-backdrop'); d.querySelector('input[type=checkbox]').click(); d.querySelector('button.primary').click();");
    await wait(300);
    assert.equal(await s.exec("return document.querySelector('#editor span[spellcheck=\"false\"]')?.textContent"), 'world');
    assert.ok(await s.exec("return document.querySelector('.sb-lang').classList.contains('sb-noproof')"));
  });
  await test('export as HTML', async () => {
    const r = await s.run(`
      const [h, st, pg, nt, md] = await Promise.all(['formats/html.js', 'styles.js', 'pages.js', 'notes.js', 'media.js'].map((f) => import(new URL(f, location.href).href)));
      const media = new md.MediaStore();
      const id = media.add({ name: 'klang.mp3', video: false, data: new Uint8Array([1, 2, 3]) });
      const hf = pg.defaultHeaderFooter();
      hf.header.primary = '<p>Kopf {PAGE}</p>';
      const doc = {
        html: '<p lang="fr-FR" spellcheck="false">Bonjour <span data-comment="1">kommentiert</span> <img src="data:image/png;base64,AA==" data-media="' + id + '"></p><p>Note<sup class="ws-note" data-note="Text der Note" contenteditable="false"></sup></p>',
        page: pg.defaultPage(), hf, styles: new st.StyleSet(), noteFormats: nt.defaultNoteFormats(), media, lang: 'de-DE',
        comments: [{ id: 1, author: 'Anna', date: '2026-01-02T03:04:00Z', text: 'Prüfen', parent: 0 }, { id: 2, author: 'Ben', date: '', text: 'Erledigt', parent: 1 }],
      };
      const html = h.exportHtml(doc, { title: 'Titel <1>', layout: 'page', media: true, headers: true, comments: true, properties: { author: 'Autorin' } });
      const parsed = new DOMParser().parseFromString(html, 'text/html');
      return {
        lang: parsed.documentElement.lang, title: parsed.title, author: parsed.querySelector('meta[name=author]')?.content,
        audio: parsed.querySelector('audio')?.getAttribute('src'), header: parsed.querySelector('header')?.textContent,
        comment: parsed.querySelector('.ws-comments-list')?.textContent, ref: parsed.querySelector('.ws-comment-ref a')?.getAttribute('href'),
        note: parsed.querySelector('.ws-notes-list')?.textContent, editable: parsed.querySelectorAll('[contenteditable], [spellcheck], [data-media], [data-comment]').length,
        pageWidth: /width: 210mm/.test(html), frLang: parsed.querySelector('p[lang]')?.lang,
      };
    `);
    assert.ok(!r.error, r.error);
    assert.equal(r.lang, 'de-DE');
    assert.equal(r.title, 'Titel <1>');
    assert.equal(r.author, 'Autorin');
    assert.equal(r.audio, 'data:audio/mpeg;base64,AQID');
    assert.equal(r.header.trim(), 'Kopf');
    assert.match(r.comment, /Anna.*Prüfen.*Ben.*Erledigt/s);
    assert.equal(r.ref, '#ws-comment-1');
    assert.match(r.note, /Text der Note/);
    assert.equal(r.editable, 0);
    assert.ok(r.pageWidth);
    assert.equal(r.frLang, 'fr-FR');
  });
  await test('formatting: effects, paragraph options, tabs, drop caps, page design in all formats', async () => {
    const r = await s.run(`
      const [dw, dr, ow, or, rw, rr, st, pg, nt, tx, fm] = await Promise.all(['formats/docx-write.js', 'formats/docx-read.js',
        'formats/odt-write.js', 'formats/odt-read.js', 'formats/rtf-write.js', 'formats/rtf-read.js', 'styles.js', 'pages.js', 'notes.js', 'formats/txtp.js', 'formatting.js']
        .map((f) => import(new URL(f, location.href).href)));
      const page = { ...pg.defaultPage(), gutter: 12, color: '#fff2cc', hyphenate: true, border: { style: 'double', width: 1.5, color: '#1f4e79', offset: 24 },
        watermark: { text: 'ENTWURF', font: '', color: '#c0c0c0', layout: 'diagonal', semitransparent: true } };
      const doc = {
        html: '<p>A <span data-fx="outline">kontur</span> <span data-fx="emboss">relief</span> <span data-fx="hidden">verborgen</span> <span data-fx="border">rahmen</span> <span data-fx="emph-dot">betont</span> <span data-fx="shadow">schatten</span> <span style="vertical-align: 3pt">hoch</span></p>' +
          '<p style="break-after: avoid; break-inside: avoid; widows: 1; orphans: 1; hyphens: manual; -webkit-hyphens: manual">Optionen</p>' +
          '<p style="border-top: 0.75pt solid #ff0000; padding-top: 1pt; border-bottom: 1.5pt double #0000ff; padding-bottom: 4pt">Rahmen</p>' +
          '<p data-tabs="72l 216c. 360r-">Eins\\tZwei\\tDrei\\tVier</p>' +
          '<p data-dropcap="drop" data-drop-lines="3" data-drop-gap="2">Initiale mit Text</p>' +
          '<p style="line-height: max(18pt, 1.2em)">Mindestens</p>',
        page, hf: pg.defaultHeaderFooter(), styles: new st.StyleSet(), noteFormats: nt.defaultNoteFormats(), extras: [], comments: [], lang: 'de-DE', properties: {},
      };
      const wsd = [(d) => tx.writeTxtp(d, 'wordspace', '0'), (b) => tx.parseTxtp(typeof b === 'string' ? b : new TextDecoder().decode(b))];
      const out = {};
      for (const [name, write, read] of [['docx', dw.writeDocx, dr.parseDocx], ['odt', ow.writeOdt, or.parseOdt], ['rtf', rw.writeRtf, rr.parseRtf], ['wsd', ...wsd]]) {
        let bytes = await write(doc);
        if (typeof bytes === 'string') bytes = new TextEncoder().encode(bytes);
        const back = await read(bytes);
        const h = document.createElement('div');
        h.innerHTML = back.html;
        const ps = [...h.querySelectorAll('p')];
        const byText = (t) => ps.find((p) => p.textContent.includes(t));
        const fx = [...h.querySelectorAll('[data-fx]')].map((e) => e.getAttribute('data-fx') + '=' + e.textContent).join(',');
        const raised = [...h.querySelectorAll('span')].find((e) => e.textContent === 'hoch');
        const o = fm.paragraphOptions(byText('Optionen'));
        const b = fm.paragraphOptions(byText('Rahmen')).borders;
        const tabs = fm.paragraphOptions(byText('Eins')).tabs;
        const drop = byText('nitiale');
        out[name] = {
          fx, raise: raised ? raised.style.verticalAlign : '',
          options: [o.keepNext, o.keepLines, o.widowControl, o.noHyphen].join(),
          borders: Object.entries(b).map(([k, v]) => k + ':' + v.style + ':' + v.width + ':' + v.color).sort().join(','),
          tabs: tabs.map((t) => Math.round(t.pos) + t.align[0] + (t.leader || '')).join(' '),
          tabText: byText('Eins').textContent,
          drop: drop ? [drop.dataset.dropcap, drop.dataset.dropLines, drop.textContent].join(':') : '',
          atLeast: byText('Mindestens')?.style.lineHeight || '',
          gutter: [back.page.gutter || 0, back.page.gutterPos || 'left', back.page.margins.left, back.page.margins.top].join('|'),
          page: [back.page.color || '', back.page.hyphenate || false, back.page.border ? back.page.border.style + ':' + back.page.border.color : '', back.page.watermark?.text || ''].join('|'),
        };
      }
      return out;
    `);
    assert.ok(!r.error, r.error);
    for (const f of ['docx', 'odt', 'rtf', 'wsd']) {
      const x = r[f];
      assert.match(x.fx, /outline=kontur/, f);
      assert.match(x.fx, /emboss=relief/, f);
      assert.match(x.fx, /hidden=verborgen/, f);
      assert.match(x.fx, /border=rahmen/, f);
      assert.match(x.fx, /emph-dot=betont/, f);
      assert.match(x.fx, /shadow=schatten/, f);
      assert.equal(x.raise, '3pt', f);
      assert.equal(x.options, 'true,true,false,true', f);
      assert.equal(x.borders, 'bottom:double:1.5:#0000ff,top:solid:0.75:#ff0000', f);
      assert.equal(x.tabs, '72l 216cdot 360rhyphen', f);
      assert.equal(x.tabText, 'Eins\tZwei\tDrei\tVier', f);
      assert.equal(x.drop, 'drop:3:Initiale mit Text', f);
      const [color, hyph, border, mark] = x.page.split('|');
      assert.equal(hyph, 'true', f);
      assert.equal(border, 'double:#1f4e79', f);
      assert.equal(color, '#fff2cc', f);
      assert.equal(x.gutter, '12|left|25|25', f);
      assert.match(x.atLeast, /^max\((18pt|24px), 1\.2em\)$/, f);
      assert.equal(mark, 'ENTWURF', f);
    }
  });
  await test('notes options, custom marks, heading numbering and LaTeX in all formats', async () => {
    const r = await s.run(`
      const [dw, dr, ow, or, rw, rr, st, pg, nt, tx, hd, lx] = await Promise.all(['formats/docx-write.js', 'formats/docx-read.js',
        'formats/odt-write.js', 'formats/odt-read.js', 'formats/rtf-write.js', 'formats/rtf-read.js', 'styles.js', 'pages.js', 'notes.js', 'formats/txtp.js',
        'headings.js', 'formats/latex.js']
        .map((f) => import(new URL(f, location.href).href)));
      const page = { ...pg.defaultPage(), headingNumbering: hd.headingScheme('decimal') };
      const noteFormats = { ...nt.defaultNoteFormats(), foot: 'lowerRoman', footStart: 3, endStart: 2, footRestart: 'page', footPos: 'text', ruleLength: 50, ruleWidth: 1.5, ruleColor: '#ff0000' };
      const doc = {
        html: '<h1>Einleitung</h1><p>Text<sup class="ws-note" data-kind="foot" data-note="&lt;p&gt;Erste&lt;/p&gt;"></sup> und' +
          '<sup class="ws-note" data-kind="foot" data-custom="*" data-note="&lt;p&gt;Stern&lt;/p&gt;"></sup> und' +
          '<sup class="ws-note" data-kind="end" data-note="&lt;p&gt;Ende&lt;/p&gt;"></sup>.</p>' +
          '<h2>Teil</h2><h2 data-nonum="">Ohne Nummer</h2><h1>Schluss</h1>',
        page, hf: pg.defaultHeaderFooter(), styles: new st.StyleSet(), noteFormats, extras: [], comments: [], lang: 'de-DE', properties: { title: 'T' },
      };
      const wsd = [(d) => tx.writeTxtp(d, 'wordspace', '0'), (b) => tx.parseTxtp(typeof b === 'string' ? b : new TextDecoder().decode(b))];
      const out = {};
      for (const [name, write, read] of [['docx', dw.writeDocx, dr.parseDocx], ['odt', ow.writeOdt, or.parseOdt], ['rtf', rw.writeRtf, rr.parseRtf], ['wsd', ...wsd]]) {
        let bytes = await write(doc);
        if (typeof bytes === 'string') bytes = new TextEncoder().encode(bytes);
        if (name === 'docx' || name === 'odt') {
          // every XML part is well-formed
          const zr = new (await import(new URL('formats/zip.js', location.href).href)).ZipReader(bytes);
          for (const part of zr.entries.keys()) {
            if (!/\.(xml|rels)$/.test(part)) continue;
            const x = new DOMParser().parseFromString(await zr.text(part), 'application/xml');
            if (x.getElementsByTagName('parsererror').length) throw new Error(name + ': ' + part + ' is not well-formed');
          }
        }
        const back = await read(bytes);
        const h = document.createElement('div');
        h.innerHTML = back.html;
        hd.numberHeadings(h, back.page.headingNumbering || null);
        const f = nt.cleanNoteFormats(back.noteFormats);
        out[name] = {
          marks: [...h.querySelectorAll('sup.ws-note')].map((m) => m.dataset.kind + ':' + (m.dataset.custom || '') + ':' + new DOMParser().parseFromString(m.dataset.note || '', 'text/html').body.textContent.trim()).join(','),
          numbers: [...h.querySelectorAll('h1, h2')].map((x) => (x.getAttribute('data-hn') || '-') + ' ' + x.textContent).join('|'),
          formats: [f.foot, f.footStart, f.endStart, f.footRestart, f.footPos, f.ruleLength, f.ruleWidth, f.ruleColor].join(','),
          labels: [...nt.noteLabels(h, back.noteFormats).values()].join(','),
        };
      }
      const latex = await lx.writeLatex({ ...doc, html: doc.html + '<ol><li>Eins<ol><li>Zwei</li></ol></li></ol><table><tr><td colspan="2">A&amp;B</td></tr><tr><td>1</td><td>2</td></tr></table><p>50% $ #_</p>' });
      out.latex = latex.text;
      return out;
    `);
    assert.ok(!r.error, r.error);
    const expect = { docx: 'lowerRoman,3,2,page,text', odt: 'lowerRoman,3,2,page,text', rtf: 'lowerRoman,3,2,page,text', wsd: 'lowerRoman,3,2,page,text' };
    for (const f of ['docx', 'odt', 'rtf', 'wsd']) {
      const x = r[f];
      assert.equal(x.marks, 'foot::Erste,foot:*:Stern,end::Ende', f);
      assert.equal(x.numbers, '1 Einleitung|1.1 Teil|- Ohne Nummer|2 Schluss', f);
      assert.ok(x.formats.startsWith(expect[f]), `${f}: ${x.formats}`);
      assert.equal(x.labels, 'iii,*,II', f);
      assert.ok(x.formats.endsWith('50,1.5,#ff0000'), `${f}: ${x.formats}`);
    }
    const tex = r.latex;
    for (const part of ['\\documentclass', '\\usepackage[ngerman]{babel}', '\\section{Einleitung}', '\\subsection*{Ohne Nummer}', '\\footnote{Erste}',
      '\\renewcommand{\\thefootnote}{*}', '\\endnote{Ende}', '\\theendnotes', '\\begin{enumerate}', '\\multicolumn{2}', 'A\\&B', '50\\% \\$ \\#\\_',
      '\\usepackage[perpage]{footmisc}', '\\renewcommand{\\thefootnote}{\\roman{footnote}}', '\\setcounter{footnote}{2}', '\\end{document}']) {
      assert.ok(tex.includes(part), `LaTeX without ${part}`);
    }
  });

  await test('tables, pictures, captions and formulas in all formats', async () => {
    const r = await s.run(`
      const [dw, dr, ow, or, rw, rr, st, pg, nt, tx, tb, cp, im, lx] = await Promise.all(['formats/docx-write.js', 'formats/docx-read.js',
        'formats/odt-write.js', 'formats/odt-read.js', 'formats/rtf-write.js', 'formats/rtf-read.js', 'styles.js', 'pages.js', 'notes.js', 'formats/txtp.js',
        'tables.js', 'captions.js', 'images.js', 'formats/latex.js']
        .map((f) => import(new URL(f, location.href).href)));
      // a table with a style, properties, a formula and a caption; a picture with a style and alt text
      const holder = document.createElement('div');
      const table = tb.createTable(3, 2);
      const cells = [...table.querySelectorAll('td, th')];
      ['A', 'B', '1', '2', '3', '4'].forEach((v, i) => { cells[i].innerHTML = v; });
      cells[5].replaceChildren(tb.createFormula('=SUM(ABOVE)', '0.00'));
      cells[2].dataset.textDir = 'up';
      cells[3].dataset.textDir = 'down';
      tb.setTableProperties(table, { align: 'right', padding: 9, allowBreak: false, title: 'Zahlen' });
      table.setAttribute('data-table-style', 'gridcolor-green');
      tb.applyTableStyle(table);
      tb.updateFormulas(table, 'de-DE');
      const caption = cp.createCaption('table', 'Tabelle', 'Werte');
      const c = document.createElement('canvas');
      c.width = 40; c.height = 30;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#3366cc'; ctx.fillRect(0, 0, 40, 30);
      const img = document.createElement('img');
      img.src = c.toDataURL('image/png');
      img.setAttribute('width', '40');
      img.alt = 'Blaues Feld';
      img.dataset.wrap = 'block';
      img.dataset.align = 'center';
      im.applyPictureStyle(img, 'thinFrame');
      const p = document.createElement('p');
      p.append(img);
      const figure = cp.createCaption('figure', 'Abbildung', 'Bild');
      holder.append(caption, table, p, figure);
      cp.numberCaptions(holder);
      const page = pg.defaultPage();
      const doc = { html: holder.innerHTML, page, hf: pg.defaultHeaderFooter(), styles: new st.StyleSet(), noteFormats: nt.defaultNoteFormats(),
        extras: [], comments: [], lang: 'de-DE', properties: { title: 'T' } };
      const wsd = [(d) => tx.writeTxtp(d, 'wordspace', '0'), (b) => tx.parseTxtp(typeof b === 'string' ? b : new TextDecoder().decode(b))];
      const out = { formula: table.querySelector('.ws-formula').textContent };
      for (const [name, write, read] of [['docx', dw.writeDocx, dr.parseDocx], ['odt', ow.writeOdt, or.parseOdt], ['rtf', rw.writeRtf, rr.parseRtf], ['wsd', ...wsd]]) {
        let bytes = await write(doc);
        if (typeof bytes === 'string') bytes = new TextEncoder().encode(bytes);
        const back = await read(bytes);
        const h = document.createElement('div');
        h.innerHTML = back.html;
        const t2 = h.querySelector('table');
        const props = t2 ? tb.tableProperties(t2) : {};
        const f = h.querySelector('.ws-formula');
        const im2 = h.querySelector('img');
        out[name] = {
          align: props.align, padding: Math.round(props.padding || 0), allowBreak: props.allowBreak, title: props.title,
          formula: f ? f.dataset.formula + '|' + (f.dataset.numberFormat || '') + '|' + f.textContent : '',
          seq: [...h.querySelectorAll('.ws-seq')].map((x) => x.dataset.seq + ':' + x.textContent).join(','),
          header: t2 ? getComputedStyle(t2.querySelector('td, th')).backgroundColor + '' : '',
          alt: im2?.getAttribute('alt') || '', wrap: im2?.dataset.wrap || '', imgAlign: im2?.dataset.align || '',
          border: im2 ? im2.style.border || im2.style.borderStyle || '' : '',
          tableStyle: t2?.getAttribute('data-table-style') || '',
          textDir: t2 ? [...t2.querySelectorAll('td, th')].map((c) => c.dataset.textDir || '-').join(',') : '',
        };
      }
      const side = '<p><img src="' + img.src + '" width="120" height="90" data-wrap="left">Kurz.</p>';
      const tex = await lx.writeLatex({ ...doc, html: doc.html + '<p data-tabs="72l">Eins\tZwei</p><p data-tabs="150c 300r 400d">A\tMitte\tRechts\t12,50</p>' + side + '<p data-toc="figure"></p>' });
      out.latex = tex.text;
      // picture tools
      const before = img.src;
      await im.adjust(img, { brightness: 20 });
      await im.sharpen(img, 50);
      await im.recolor(img, 'grayscale');
      out.changed = img.src !== before && im.hasOriginal(img);
      im.resetPicture(img);
      out.reset = img.src === before;
      // picture effects: glow and reflection add room, reset brings the size back
      const w0 = img.getAttribute('width');
      await im.glow(img, '#ff0000', 8);
      const grown = Number(img.getAttribute('width')) > Number(w0);
      await im.reflection(img, 0.5, 2);
      await im.softEdges(img, 5);
      for (const kind of ['blur', 'pencil', 'mosaic', 'posterize', 'emboss']) await im.artistic(img, kind, 50);
      im.resetPicture(img);
      out.effects = grown && img.src === before && img.getAttribute('width') === w0;
      // background removal: a blue square on white; the white becomes transparent
      const bc = document.createElement('canvas');
      bc.width = 40; bc.height = 40;
      const bx = bc.getContext('2d');
      bx.fillStyle = '#ffffff'; bx.fillRect(0, 0, 40, 40);
      bx.fillStyle = '#2040c0'; bx.fillRect(10, 10, 20, 20);
      const bimg = document.createElement('img');
      bimg.src = bc.toDataURL('image/png');
      const removed = await im.removeBackground(bimg);
      const check = await new Promise((resolve) => { const i2 = new Image(); i2.onload = () => { const c2 = document.createElement('canvas'); c2.width = 40; c2.height = 40;
        const x2 = c2.getContext('2d'); x2.drawImage(i2, 0, 0); resolve([x2.getImageData(2, 2, 1, 1).data[3], x2.getImageData(20, 20, 1, 1).data[3]]); }; i2.src = bimg.src; });
      out.background = removed && check[0] === 0 && check[1] === 255;
      return out;
    `);
    assert.ok(!r.error, r.error);
    assert.equal(r.formula, '2,00');
    for (const f of ['docx', 'odt', 'rtf', 'wsd']) {
      const x = r[f];
      assert.equal(x.align, 'right', f);
      assert.equal(x.allowBreak, false, f);
      assert.equal(x.formula, '=SUM(ABOVE)|0.00|2,00', f);
      assert.equal(x.seq, 'table:1,figure:1', f);
      assert.equal(x.alt, 'Blaues Feld', f);
      assert.equal(x.wrap, 'block', f);
      assert.equal(x.imgAlign, 'center', f);
      assert.equal(x.title, 'Zahlen', f);
      assert.equal(x.tableStyle, 'gridcolor-green', f);
      assert.equal(x.textDir, '-,-,up,down,-,-', f);
      assert.equal(x.padding, 9, f);
      assert.notEqual(x.header, 'rgba(0, 0, 0, 0)', f);
    }
    if (process.env.WORDS_LATEX_OUT) (await import('node:fs')).writeFileSync(process.env.WORDS_LATEX_OUT, r.latex);
    for (const part of ['\\captionof{table}', '\\tabto{72pt}', '\\listoffigures', '\\usepackage{tabto}', '\\includegraphics',
      '\\tabto{150pt}\\makebox[0pt][c]{Mitte}', '\\makebox[0pt][r]{Rechts}', '\\makebox[0pt][r]{12},50', '\\begin{minipage}']) {
      assert.ok(r.latex.includes(part), `LaTeX without ${part}`);
    }
    assert.ok(r.changed && r.reset, 'picture tools');
    assert.ok(r.effects, 'picture effects');
    assert.ok(r.background, 'remove background');
  });
  await test('audio and video: online video, playback options and all formats', async () => {
    const r = await s.run(`
      const [md, dw, dr, ow, or, rw, rr, ew, tx, st, pg, nt, san] = await Promise.all(['media.js', 'formats/docx-write.js', 'formats/docx-read.js',
        'formats/odt-write.js', 'formats/odt-read.js', 'formats/rtf-write.js', 'formats/rtf-read.js', 'formats/epub.js', 'formats/txtp.js',
        'styles.js', 'pages.js', 'notes.js', 'sanitize.js'].map((f) => import(new URL(f, location.href).href)));
      const parse = (x) => { const i = md.parseOnlineVideo(x); return i ? [i.provider, i.id, i.start, i.url].join('|') : null; };
      const urls = {
        watch: parse('https://www.youtube.com/watch?v=abcDEF12345&t=1m5s'),
        short: parse('https://youtu.be/abcDEF12345?t=30'),
        embed: parse('<iframe width="560" src="https://www.youtube-nocookie.com/embed/abcDEF12345?start=7"></iframe>'),
        vimeo: parse('https://vimeo.com/123456789'),
        other: parse('https://example.org/film.mp4'),
        http: parse('http://example.org/film.mp4'),
        script: parse('javascript:alert(1)'),
      };
      const times = [md.formatTime(65.5), md.parseTime('1:05'), md.parseTime('90'), md.parseTime('x')];
      // a short WAV file (silence) and an online video
      const wav = new Uint8Array(44 + 800);
      const dv = new DataView(wav.buffer);
      [..."RIFF"].forEach((c, i) => { wav[i] = c.charCodeAt(0); });
      dv.setUint32(4, 36 + 800, true);
      [..."WAVEfmt "].forEach((c, i) => { wav[8 + i] = c.charCodeAt(0); });
      dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, 8000, true);
      dv.setUint32(28, 16000, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
      [..."data"].forEach((c, i) => { wav[36 + i] = c.charCodeAt(0); });
      dv.setUint32(40, 800, true);
      const media = new md.MediaStore();
      const id = media.add({ name: 'ton.wav', video: false, data: wav });
      const poster = md.onlinePoster(md.parseOnlineVideo('https://youtu.be/abcDEF12345'), 'Ein Film');
      const a = document.createElement('img');
      a.src = (await md.posterOf(media.get(id))).src;
      a.dataset.media = String(id);
      md.setMediaOptions(a, { loop: 'loop', start: 1.5, end: 4, volume: 40, muted: false });
      const v = document.createElement('img');
      v.src = poster.src;
      v.setAttribute('width', '240');
      v.dataset.mediaUrl = 'https://www.youtube.com/watch?v=abcDEF12345';
      md.setMediaOptions(v, { loop: '', start: 0, end: 0, volume: 100, muted: true });
      const holder = document.createElement('div');
      const p = document.createElement('p');
      p.append('Ton ', a, ' Film ', v);
      holder.append(p);
      const clean = document.createElement('div');
      clean.append(san.sanitizeFragment('<p><img src="' + poster.src + '" data-media-url="javascript:alert(1)" data-media-volume="x" data-media-loop="loop"></p>'));
      const doc = { html: holder.innerHTML, page: pg.defaultPage(), hf: pg.defaultHeaderFooter(), styles: new st.StyleSet(),
        noteFormats: nt.defaultNoteFormats(), extras: [], comments: [], lang: 'de-DE', media, properties: { title: 'T' }, title: 'T' };
      const wsd = [(d) => tx.writeTxtp(d, 'wordspace', '0'), (b) => tx.parseTxtp(typeof b === 'string' ? b : new TextDecoder().decode(b))];
      const out = { urls, times, posterW: poster.width, clean: [...clean.querySelector('img')?.attributes || []].map((x) => x.name).sort().join(',') };
      for (const [name, write, read] of [['docx', dw.writeDocx, dr.parseDocx], ['odt', ow.writeOdt, or.parseOdt], ['rtf', rw.writeRtf, rr.parseRtf],
        ['epub', ew.writeEpub, ew.parseEpub], ['wsd', ...wsd]]) {
        let bytes = await write(doc);
        if (typeof bytes === 'string') bytes = new TextEncoder().encode(bytes);
        const back = await read(bytes);
        const h = document.createElement('div');
        h.innerHTML = back.html;
        const store = back.media || (back.extras || []).length && null;
        const imgs = [...h.querySelectorAll('img[data-media], img[data-media-url]')];
        out[name] = imgs.map((i) => {
          const o = md.mediaOptions(i);
          const item = i.dataset.media && back.media ? back.media.get(i.dataset.media) : null;
          return [i.dataset.mediaUrl || (item ? item.name + ':' + item.data.length : 'lost'), o.loop, o.start, o.end, o.volume, o.muted].join('|');
        });
        if (name === 'odt') out.odtPlugin = new TextDecoder().decode(bytes).includes('draw:plugin') || 'zipped';
      }
      return out;`);
    assert.equal(r.urls.watch, 'YouTube|abcDEF12345|65|https://www.youtube.com/watch?v=abcDEF12345&t=65s');
    assert.equal(r.urls.short, 'YouTube|abcDEF12345|30|https://www.youtube.com/watch?v=abcDEF12345&t=30s');
    assert.equal(r.urls.embed, 'YouTube|abcDEF12345|7|https://www.youtube.com/watch?v=abcDEF12345&t=7s');
    assert.ok(r.urls.vimeo?.startsWith('Vimeo|123456789|'), r.urls.vimeo);
    assert.ok(r.urls.other?.endsWith('https://example.org/film.mp4'), r.urls.other);
    assert.ok(r.urls.http?.endsWith('|https://example.org/film.mp4'), r.urls.http);
    assert.equal(r.urls.script, null);
    assert.deepEqual(r.times, ['1:05.5', 65, 90, null]);
    assert.equal(r.posterW, 480);
    assert.ok(!/data-media-url|data-media-volume/.test(r.clean), r.clean);
    const audio = 'ton.wav:844|loop|1.5|4|40|false';
    const video = 'https://www.youtube.com/watch?v=abcDEF12345||0|0|100|true';
    for (const f of ['docx', 'odt', 'epub', 'wsd']) assert.deepEqual(r[f], [audio, video], f);
    assert.deepEqual(r.rtf, [video], 'rtf keeps online videos');
  });
  await test('audio and video in the editor: online video dialog, playback tab, recording', async () => {
    await s.exec("const e = document.getElementById('editor'); e.innerHTML = '<p>Video: </p>'; e.focus(); const r = document.createRange(); r.selectNodeContents(e.firstChild); r.collapse(false); getSelection().removeAllRanges(); getSelection().addRange(r);");
    await s.exec(`document.querySelector('[data-tab="insert"]').click()`);
    await s.exec(`document.querySelector('.rb-large-split[data-command="media"] .rb-large-arrow').click()`);
    await wait(200);
    const items = await s.exec("return [...document.querySelectorAll('.popup-menu .popup-item')].map((b) => b.textContent.trim()).join('|')");
    assert.ok(/Online video/.test(items) && /Record audio/.test(items), items);
    await s.exec("[...document.querySelectorAll('.popup-menu .popup-item')].find((b) => /Online video/.test(b.textContent)).click()");
    await wait(300);
    const d = "[...document.querySelectorAll('.dialog-backdrop')].pop()";
    await s.exec(`const t = ${d}.querySelector('textarea'); t.value = 'ftp://x'; t.dispatchEvent(new Event('input'));`);
    assert.ok(await s.exec(`return ${d}.querySelector('.media-hint').classList.contains('error')`));
    await s.exec(`const d = ${d}; const t = d.querySelector('textarea'); t.value = 'https://youtu.be/abcDEF12345'; t.dispatchEvent(new Event('input'));
      d.querySelector('input').value = 'Mein Film'; d.querySelector('button.primary').click();`);
    await wait(400);
    const img = await s.exec("const i = document.querySelector('#editor img[data-media-url]'); return i && [i.dataset.mediaUrl, i.alt].join('|')");
    assert.equal(img, 'https://www.youtube.com/watch?v=abcDEF12345|Mein Film');
    await s.exec("const i = document.querySelector('#editor img[data-media-url]'); i.click();");
    await wait(300);
    assert.ok(await s.exec("const t = document.querySelector('[data-tab=\"playback\"]'); return !!t && !t.hidden"), 'playback tab');
    // recording: without a microphone the dialog says so and inserts nothing
    await s.exec(`document.querySelector('[data-tab="insert"]').click(); document.querySelector('.rb-large-split[data-command="media"] .rb-large-arrow').click()`);
    await wait(200);
    await s.exec(`[...document.querySelectorAll('.popup-menu .popup-item')].find((b) => /Record audio/.test(b.textContent)).click()`);
    await wait(300);
    await s.exec(`${d}.querySelector('.record-button').click()`);
    await wait(1500);
    const state = await s.exec(`const d = ${d}; return d.querySelector('.record-button').textContent + '|' + d.querySelector('.hint').textContent`);
    await s.exec(`const d = ${d}; if (/Stop/.test(d.querySelector('.record-button').textContent)) d.querySelector('.record-button').click();`);
    await wait(800);
    await s.exec(`${d}.querySelector('button:not(.primary):not(.record-button)').click()`);
    await wait(300);
    assert.ok(/microphone could not be used|Recording|Recorded|Nothing was recorded/.test(state), state);
    // the command itself is allowed (a missing permission would read "not allowed")
    assert.ok(!/not allowed|permission/i.test(state), state);
    assert.equal(await s.exec("return document.querySelectorAll('.record-dialog').length"), 0);
  });
  await test('endnotes at the end of the section', async () => {
    const r = await s.run(`
      const [dw, dr, rw, rr, ow, or, nt, pg, st] = await Promise.all(['formats/docx-write.js', 'formats/docx-read.js', 'formats/rtf-write.js', 'formats/rtf-read.js',
        'formats/odt-write.js', 'formats/odt-read.js', 'notes.js', 'pages.js', 'styles.js'].map((f) => import(new URL(f, location.href).href)));
      const doc = { html: '<p>x</p>', page: pg.defaultPage(), hf: pg.defaultHeaderFooter(), styles: new st.StyleSet(),
        noteFormats: { ...nt.defaultNoteFormats(), endPos: 'section', footPos: 'text' }, extras: [], comments: [], lang: 'de-DE', properties: {} };
      const out = {};
      for (const [name, write, read] of [['docx', dw.writeDocx, dr.parseDocx], ['odt', ow.writeOdt, or.parseOdt], ['rtf', rw.writeRtf, rr.parseRtf]]) {
        let bytes = await write(doc);
        if (typeof bytes === 'string') bytes = new TextEncoder().encode(bytes);
        const back = await read(bytes);
        out[name] = nt.cleanNoteFormats(back.noteFormats).endPos + ',' + nt.cleanNoteFormats(back.noteFormats).footPos;
      }
      return out;
    `);
    assert.ok(!r.error, r.error);
    for (const f of ['docx', 'odt', 'rtf']) assert.equal(r[f], 'section,text', f);
  });
  await test('notes, lists and heading numbering in the editor', async () => {
    // a message left open by an earlier test
    await s.exec("for (const b of document.querySelectorAll('#dialog-layer .dialog-buttons button')) { b.click(); break; } return 1");
    await wait(300);
    // move a list item down with Alt+Shift+Down
    await s.exec("const e = document.getElementById('editor'); e.innerHTML = '<ol><li>A</li><li>B</li><li>C</li></ol>'; e.focus(); const r = document.createRange(); r.setStart(e.querySelector('li').firstChild, 0); r.collapse(true); getSelection().removeAllRanges(); getSelection().addRange(r); e.dispatchEvent(new InputEvent('input', { bubbles: true })); return 1");
    await wait(400);
    await s.exec("document.getElementById('editor').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', altKey: true, shiftKey: true, bubbles: true, cancelable: true })); return 1");
    await wait(500);
    assert.equal(await s.exec("return [...document.querySelectorAll('#editor li')].map((l) => l.textContent).join('')"), 'BAC',
      await s.exec("const sel = getSelection(); return JSON.stringify([sel.anchorNode?.nodeName, sel.anchorNode?.textContent, document.activeElement?.id, document.getElementById('dialog-layer').hidden, document.getElementById('backstage').hidden, document.getElementById('dialog-layer').textContent.slice(0, 200)])"));
    // footnote options: start at 5, roman numbers, then insert a footnote
    await s.exec("const e = document.getElementById('editor'); e.innerHTML = '<p>Text hier</p>'; e.focus(); const r = document.createRange(); r.setStart(e.firstChild.firstChild, 4); r.collapse(true); getSelection().removeAllRanges(); getSelection().addRange(r); return 1");
    await s.exec("document.querySelector('button[aria-label=\"Footnote and Endnote...\"]').click(); return 1");
    await wait(600);
    const fields = await s.exec("return [...document.querySelectorAll('.dialog label')].map((l) => l.textContent.trim())");
    assert.ok(fields.some((f) => f.startsWith('Start at')) && fields.some((f) => f.startsWith('Custom mark')), fields.join('|'));
    await s.exec(`const field = (text) => [...document.querySelectorAll('.dialog label')].find((l) => l.textContent.trim().startsWith(text)).querySelector('input, select');
      const start = field('Start at'); start.value = '5'; start.dispatchEvent(new Event('input', { bubbles: true })); start.dispatchEvent(new Event('change', { bubbles: true }));
      const fmt = field('Number format'); fmt.value = 'roman'; fmt.dispatchEvent(new Event('change', { bubbles: true }));
      [...document.querySelectorAll('.dialog .dialog-buttons button')].find((b) => b.textContent === 'Insert').click(); return 1`);
    await wait(800);
    const label = await s.exec("const m = document.querySelector('#editor sup.ws-note'); return m ? m.dataset.kind + ':' + m.getAttribute('data-label') : 'none'");
    assert.equal(label, 'foot:V');
    // endnotes at the end of their section: the note stands after the columns, before the next text
    await s.exec("document.querySelector('button[aria-label=\"Footnote and Endnote...\"]').click(); return 1");
    await wait(600);
    await s.exec(`const field = (text) => [...document.querySelectorAll('.dialog label')].find((l) => l.textContent.trim().startsWith(text)).querySelector('input, select');
      const which = field('Notes'); which.value = 'end'; which.dispatchEvent(new Event('change', { bubbles: true }));
      const pos = field('Endnotes'); pos.value = 'section'; pos.dispatchEvent(new Event('change', { bubbles: true }));
      [...document.querySelectorAll('.dialog .dialog-buttons button')].find((b) => b.textContent === 'Apply').click(); return 1`);
    await wait(500);
    await s.exec(`const e = document.getElementById('editor');
      e.innerHTML = '<div class="ws-columns" data-columns="TPCOL1|2|50.00,50.00|12.50|1|1"><p>Spalte<sup class="ws-note" data-kind="end" data-note="&lt;p&gt;Abschnittsnote&lt;/p&gt;"></sup></p><p>Zwei</p></div><p>Danach</p>';
      e.dispatchEvent(new InputEvent('input', { bubbles: true })); return 1`);
    await wait(1500);
    const order = await s.exec(`const item = [...document.querySelectorAll('.ws-note-item')].find((i) => i.textContent.includes('Abschnittsnote'));
      const after = [...document.querySelectorAll('#editor > p')].find((p) => p.textContent === 'Danach');
      const section = document.querySelector('#editor .ws-columns');
      if (!item || !after) return 'missing';
      const it = item.getBoundingClientRect().top, at = after.getBoundingClientRect().top, sb = section.getBoundingClientRect().bottom;
      return (it > sb - 2 ? 'after-section' : 'inside') + ',' + (it < at ? 'before-text' : 'after-text')`);
    assert.equal(order, 'after-section,before-text');
    // heading numbering from the multilevel list menu
    await s.exec("const e = document.getElementById('editor'); e.innerHTML = '<h1>Eins</h1><h2>Zwei</h2><h1>Drei</h1>'; e.focus(); const r = document.createRange(); r.setStart(e.querySelector('h2').firstChild, 1); r.collapse(true); getSelection().removeAllRanges(); getSelection().addRange(r); e.dispatchEvent(new InputEvent('input', { bubbles: true })); return 1");
    const opened = await s.exec("const b = document.querySelector('.rb-menu[title=\"Multilevel list\"]'); if (!b) return 'no button'; b.click(); return 'ok'");
    assert.equal(opened, 'ok');
    await wait(500);
    const items = await s.exec("return [...document.querySelectorAll('.popup-menu .popup-item')].map((x) => x.textContent.trim()).filter(Boolean)");
    assert.ok(items.some((t) => t.includes('Unnumbered entry')), items.join('|'));
    await s.exec("const x = [...document.querySelectorAll('.popup-menu .popup-item')].find((m) => m.textContent.trim().startsWith('1 / 1.1 / 1.1.1')); if (!x) throw new Error('no scheme'); x.click(); return 1");
    await wait(600);
    assert.equal(await s.exec("return [...document.querySelectorAll('#editor h1, #editor h2')].map((h) => h.getAttribute('data-hn')).join(',')"), '1,1.1,2');
  });

  await test('formatting in the editor: font effects, paragraph dialog, tabs, drop cap, keep with next, design', async () => {
    // font dialog: effects and raised position
    await s.exec("const e = document.getElementById('editor'); e.innerHTML = '<p>Ein Wort hier</p>'; e.focus(); const t = e.firstChild.firstChild; const r = document.createRange(); r.setStart(t, 4); r.setEnd(t, 8); getSelection().removeAllRanges(); getSelection().addRange(r);");
    await s.keys('#editor', '\uE009d\uE009');
    await wait(600);
    const labels = await s.exec("return [...document.querySelectorAll('.dialog label')].map((l) => l.textContent.trim())");
    assert.ok(labels.includes('Outline') && labels.includes('Hidden'), labels.join('|'));
    await s.exec(`const box = (text) => [...document.querySelectorAll('.dialog label')].find((l) => l.textContent.trim() === text).querySelector('input');
      box('Outline').click(); box('Character border').click();
      [...document.querySelectorAll('.dialog .dialog-buttons button')].find((b) => b.textContent === 'OK').click(); return 1`);
    await wait(500);
    assert.equal(await s.exec("return document.querySelector('#editor [data-fx]')?.getAttribute('data-fx') + '=' + document.querySelector('#editor [data-fx]')?.textContent"), 'outline border=Wort');
    // tabs: a right tab with dots goes to its stop
    await s.exec("const e = document.getElementById('editor'); e.innerHTML = '<p data-tabs=\"300r.\">Kapitel\\t12</p><p>A\\tB</p>'; e.dispatchEvent(new InputEvent('input', { bubbles: true })); return 1");
    await wait(800);
    const tab = await s.exec(`const p = document.querySelector('#editor p'); const tab = p.querySelector('.ws-tab'); const num = p.lastChild;
      const r = document.createRange(); r.selectNodeContents(num); const box = r.getBoundingClientRect(); const left = p.getBoundingClientRect().left;
      return [tab ? tab.dataset.leader : 'none', Math.round(box.right - left), document.querySelectorAll('#editor p')[1].querySelector('.ws-tab') ? 1 : 0]`);
    assert.equal(tab[0], 'dot');
    assert.ok(Math.abs(tab[1] - 400) < 3, `right tab ends at ${tab[1]}`);
    assert.equal(tab[2], 1);
    // the saved text has its tab characters back
    const saved = await s.run("const m = await import(new URL('sanitize.js', location.href).href); return m.cleanForSave(document.getElementById('editor')).innerHTML");
    assert.ok(saved.includes('Kapitel\t12') && !saved.includes('ws-tab'), saved);
    // the caret next to a tab is shown and moves over it as over one character
    await s.exec(`const e = document.getElementById('editor'); e.innerHTML = '<p data-tabs="144l">Name\\tWert</p><p data-tabs="300r">A\\tBetrag</p>';
      e.focus(); e.dispatchEvent(new InputEvent('input', { bubbles: true })); return 1`);
    await wait(400);
    await s.exec(`const t = document.querySelector('#editor p').lastChild; const r = document.createRange(); r.setStart(t, 0); r.collapse(true);
      getSelection().removeAllRanges(); getSelection().addRange(r); return 1`);
    await wait(200);
    const caret = "const sel = getSelection(); const r = sel.getRangeAt(0); const rc = r.getClientRects()[0] || r.getBoundingClientRect(); " +
      "const p = (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement).closest('p'); " +
      "return [Math.round(rc.left - p.getBoundingClientRect().left), Math.round(rc.height), !!(sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement).closest('.ws-tab')]";
    const atWert = await s.exec(caret);
    assert.ok(Math.abs(atWert[0] - 192) < 4 && atWert[1] > 8 && !atWert[2], `caret after the tab: ${atWert}`);
    await s.press('\uE012');
    await wait(200);
    const beforeTab = await s.exec(caret);
    assert.ok(beforeTab[0] < 80 && beforeTab[1] > 8 && !beforeTab[2], `caret before the tab: ${beforeTab}`);
    // typing before a right tab keeps the text at the stop, without jumps
    await s.exec(`const p = document.querySelectorAll('#editor p')[1]; const r = document.createRange(); r.selectNodeContents(p); r.collapse(false);
      getSelection().removeAllRanges(); getSelection().addRange(r); return 1`);
    const rightEdge = "const p = document.querySelectorAll('#editor p')[1]; const r = document.createRange(); r.selectNodeContents(p); " +
      "const rects = [...r.getClientRects()]; return Math.round(Math.max(...rects.map((x) => x.right)) - p.getBoundingClientRect().left)";
    for (const key of ['1', '2', '\uE003']) {
      await s.press(key);
      const right = await s.exec(rightEdge);
      assert.ok(Math.abs(right - 400) < 3, `right tab after '${key}' ends at ${right}`);
    }
    // the Tab key inserts a tab and the caret stays after it
    await s.press('\uE004');
    await wait(200);
    const afterKey = await s.exec("const p = document.querySelectorAll('#editor p')[1]; const sel = getSelection(); const n = sel.anchorNode; " +
      "const el = n.nodeType === 1 ? n : n.parentElement; return [p.querySelectorAll('.ws-tab').length, !!el.closest('.ws-tab'), " +
      "(() => { const r = sel.getRangeAt(0).cloneRange(); r.setStart(p, 0); return r.toString().endsWith('\\t'); })()]");
    assert.deepEqual(afterKey, [2, false, true], `Tab key: ${afterKey}`);
    // selected text keeps its colour (no white text on the selection)
    assert.ok(await s.exec("return [...document.querySelectorAll('style')].some((x) => /\\.ws-doc ::selection[^}]*color: inherit/.test(x.textContent))"), 'selection colour');
    // paragraph dialog: keep with next, first line, borders
    await s.exec("const e = document.getElementById('editor'); e.innerHTML = '<p>Absatz eins</p>'; e.focus(); const r = document.createRange(); r.setStart(e.firstChild.firstChild, 2); r.collapse(true); getSelection().removeAllRanges(); getSelection().addRange(r);");
    await s.exec("document.querySelector('button[aria-label=\"Paragraph...\"]').click(); return 1");
    await wait(600);
    const tabs = await s.exec("return [...document.querySelectorAll('.dialog .dlg-tabs button')].map((b) => b.textContent)");
    assert.deepEqual(tabs, ['Indents and Spacing', 'Line and Page Breaks', 'Borders and Shading', 'Tabs']);
    await s.exec(`document.querySelectorAll('.dialog .dlg-tabs button')[1].click();
      const box = (text) => [...document.querySelectorAll('.dialog label')].find((l) => l.textContent.trim() === text).querySelector('input');
      box('Keep with next').click(); box('Keep lines together').click();
      [...document.querySelectorAll('.dialog .dialog-buttons button')].find((b) => b.textContent === 'OK').click(); return 1`);
    await wait(500);
    assert.equal(await s.exec("return document.querySelector('#editor p').style.breakAfter + ',' + document.querySelector('#editor p').style.breakInside"), 'avoid,avoid');
    // drop cap
    await s.exec("document.querySelector('button[aria-label=\"Drop Cap...\"]').click(); return 1");
    await wait(600);
    await s.exec("[...document.querySelectorAll('.dialog .dialog-buttons button')].find((b) => b.textContent === 'OK').click(); return 1");
    await wait(500);
    const drop = await s.exec(`const p = document.querySelector('#editor p'); return [p.dataset.dropcap, p.dataset.dropLines, getComputedStyle(p, '::first-letter').getPropertyValue('-webkit-initial-letter')]`);
    assert.equal(drop[0], 'drop');
    assert.equal(drop[1], '3');
    assert.match(drop[2], /3/);
    // keep with next in the page view: a heading at the end of a page goes with its text
    await s.exec(`const e = document.getElementById('editor'); let html = '';
      for (let i = 0; i < 200; i++) html += '<p>Zeile ' + i + '</p>';
      e.innerHTML = html; e.dispatchEvent(new InputEvent('input', { bubbles: true })); return 1`);
    await wait(1500);
    const lastOnPage = await s.exec(`const sheets = document.querySelectorAll('.sheet'); const ps = [...document.querySelectorAll('#editor > p')];
      const top2 = sheets[1].getBoundingClientRect().top; const before = ps.filter((p) => p.getBoundingClientRect().top < top2); return before.length`);
    await s.exec(`const ps = [...document.querySelectorAll('#editor > p')]; const h = document.createElement('h2'); h.textContent = 'Überschrift';
      ps[${lastOnPage - 1}].before(h); document.getElementById('editor').dispatchEvent(new InputEvent('input', { bubbles: true })); return 1`);
    await wait(1500);
    const keep = await s.exec(`const h = document.querySelector('#editor h2'); const n = h.nextElementSibling; const sheets = [...document.querySelectorAll('.sheet')];
      const pageOf = (el) => sheets.findIndex((s) => { const r = s.getBoundingClientRect(); const t = el.getBoundingClientRect().top + 2; return t >= r.top && t < r.bottom; });
      return [pageOf(h), pageOf(n)]`);
    assert.equal(keep[0], keep[1], `heading on page ${keep[0]}, its text on page ${keep[1]}`);
    // design: page colour, border, watermark on the sheets
    await s.exec("document.querySelector('[data-tab=design]').click(); return 1");
    await wait(300);
    const designItems = await s.exec("return [...document.querySelectorAll('.ribbon-page:not([hidden]) .rb-label')].map((l) => l.firstChild.textContent)");
    assert.ok(designItems.includes('Watermark') && designItems.includes('Page Color') && designItems.includes('Page Borders...'), designItems.join('|'));
    await s.exec("[...document.querySelectorAll('.ribbon-page:not([hidden]) .rb-button')].find((b) => b.querySelector('.rb-label')?.firstChild?.textContent === 'Watermark').click(); return 1");
    await wait(300);
    await s.exec("[...document.querySelectorAll('.popup-menu .popup-item')].find((i) => i.textContent === 'DRAFT').click(); return 1");
    await wait(800);
    assert.equal(await s.exec("return document.querySelector('.sheet .ws-watermark')?.textContent"), 'DRAFT');
    await s.exec("document.querySelector('[data-tab=home]').click(); return 1");
  });
  await test('thesaurus: lookup, pane, insert, context menu', async () => {
    const langs = await s.run("return await ws.thesaurusLanguages()");
    assert.ok(Array.isArray(langs), JSON.stringify(langs));
    if (!langs.includes('de-DE') || !langs.includes('en-US')) {
      console.error('skipped: no thesauri (npm run dictionaries)');
      return;
    }
    const de = await s.run("return await ws.thesaurusLookup('de-AT', 'schnell')");
    assert.equal(de.lang, 'de-DE');
    assert.ok(de.meanings.some((m) => m.terms.some((t) => /^rasch/.test(t))), JSON.stringify(de.meanings).slice(0, 300));
    const en = await s.run("return await ws.thesaurusLookup('en-GB', 'happy')");
    assert.ok(en.meanings.some((m) => m.terms.includes('glad')), JSON.stringify(en.meanings).slice(0, 300));
    // an inflected word: its base form
    const inflected = await s.run("return await ws.thesaurusLookup('de-DE', 'schnellere')");
    assert.equal(inflected.from, 'schnellere');
    assert.ok(inflected.bases.includes('schnell') && inflected.meanings.length > 0, JSON.stringify(inflected).slice(0, 300));
    const none = await s.run("return await ws.thesaurusLookup('de-DE', 'Xyzzyquux')");
    assert.equal(none.meanings.length, 0);
    assert.ok(none.nearby.length > 0);
    // the pane: Shift+F7 on a word, then insert a synonym in its place (capital first letter kept)
    await s.exec("const e = document.getElementById('editor'); e.innerHTML = '<p lang=\"de-DE\">Das ging Schnell vorbei.</p>'; e.focus(); const t = e.firstChild.firstChild; const r = document.createRange(); r.setStart(t, 11); r.collapse(true); getSelection().removeAllRanges(); getSelection().addRange(r);");
    await s.keys('#editor', '\uE008\uE037\uE008');
    await wait(1000);
    assert.equal(await s.exec("return document.getElementById('thesaurus-pane').hidden"), false);
    assert.equal(await s.exec("return document.querySelector('.th-input').value"), 'Schnell');
    const words = await s.exec("return [...document.querySelectorAll('.th-word')].map((b) => b.firstChild.textContent)");
    assert.ok(words.includes('rasch'), words.join());
    await s.exec("[...document.querySelectorAll('.th-term')].find((r) => r.querySelector('.th-word').firstChild.textContent === 'rasch').querySelector('.th-insert').click()");
    await wait(300);
    assert.equal(await s.exec("return document.querySelector('#editor p').textContent"), 'Das ging Rasch vorbei.');
    // a click on a synonym looks it up; back returns
    await s.exec("document.querySelector('.th-word').click()");
    await wait(500);
    assert.notEqual(await s.exec("return document.querySelector('.th-input').value"), 'Schnell');
    await s.exec("document.querySelector('.th-search .th-icon').click()");
    await wait(500);
    assert.equal(await s.exec("return document.querySelector('.th-input').value"), 'Schnell');
    await s.exec("document.querySelector('.th-close').click()");
    assert.equal(await s.exec("return document.getElementById('thesaurus-pane').hidden"), true);
    // English text in the document: its own thesaurus
    await s.exec("const e = document.getElementById('editor'); e.innerHTML = '<p>Sie war <span lang=\"en-US\">happy</span>.</p>'; const t = e.querySelector('span').firstChild; const r = document.createRange(); r.setStart(t, 2); r.collapse(true); getSelection().removeAllRanges(); getSelection().addRange(r);");
    const b = await s.exec("const r = document.querySelector('#editor span').getBoundingClientRect(); return [r.left + 5, r.top + r.height / 2]");
    await s.exec(`document.querySelector('#editor span').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: ${b[0]}, clientY: ${b[1]} }))`);
    await wait(800);
    const items = await s.exec("return [...document.querySelectorAll('.popup-menu .popup-item')].map((i) => i.textContent)");
    assert.equal(items[0], 'Synonyms');
    assert.ok(items.includes('Thesaurus...'), items.join('|'));
    const first = items[1];
    assert.ok(en.meanings.some((m) => m.terms.some((t) => t.replace(/\s*\([^)]*\)/g, '').trim() === first)), items.join('|'));
    await s.exec("document.querySelectorAll('.popup-menu .popup-item')[1].click()");
    await wait(300);
    assert.equal(await s.exec("return document.querySelector('#editor p').textContent"), `Sie war ${first}.`);
  });
  await test('read aloud and dictation with the programs of the system', async () => {
    const log = () => (fs.existsSync(path.join(work, 'speech.log')) ? fs.readFileSync(path.join(work, 'speech.log'), 'utf8') : '');
    const info = await s.run('return await ws.speechInfo()');
    assert.deepEqual(info, { engine: 'spd-say', dictation: 'nerd-dictation' });
    await s.run("await ws.speak('Hallo Welt', 'de-DE')");
    await wait(500);
    assert.match(log(), /--wait --language de -- Hallo Welt/);
    assert.equal(await s.run('return await ws.speaking()'), true);
    await s.run('await ws.stopSpeaking()');
    assert.equal(await s.run('return await ws.speaking()'), false);
    assert.match(log(), /cancel/);
    // through the command, when WebKitGTK has no voices
    if (await s.exec('return window.speechSynthesis ? speechSynthesis.getVoices().length : 0') === 0) {
      await s.exec("const e = document.getElementById('editor'); e.innerHTML = '<p>Vorlesen bitte</p>'; e.focus(); getSelection().selectAllChildren(e);");
      await s.exec("document.querySelector('button.rb-button[aria-label=\\'Read aloud\\'], button.rb-button[aria-label=Vorlesen]').click()");
      await wait(800);
      assert.match(log(), /-- Vorlesen bitte/);
      await s.exec("document.querySelector('button.rb-button[aria-label=\\'Read aloud\\'], button.rb-button[aria-label=Vorlesen]').click()");
      await wait(500);
      assert.equal(await s.run('return await ws.speaking()'), false);
    }
    assert.equal(await s.run('return await ws.dictate()'), true);
    await wait(300);
    assert.equal(await s.run('return await ws.dictate()'), false);
    assert.match(log(), /begin\nend/);
  });
  await test('no script errors', async () => {
    assert.deepEqual(await s.exec('return window.__errs || []'), []);
  });
  await s.end();

  s = await session([path.join(files, 'test.pdf')]);
  await test('PDF view: pages, text, links, fields', async () => {
    await wait(2000);
    assert.equal(await s.exec('return document.body.dataset.kind'), 'pdf');
    assert.match(await s.exec('return document.title'), /^test\.pdf – Words/);
    const canvas = await s.exec("const c = document.querySelector('#pdf-view .pdf-canvas'); return [c.width, c.height]");
    assert.ok(canvas[0] > 100 && canvas[1] > 100, JSON.stringify(canvas));
    // a dark pixel of the text
    const dark = await s.exec(`const c = document.querySelector('#pdf-view .pdf-canvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 100) n++; return n`);
    assert.ok(dark > 100, `dark pixels: ${dark}`);
    assert.equal(await s.exec("return document.querySelectorAll('#pdf-view .pdf-link').length"), 1);
    const id = await s.exec("return document.querySelector('#pdf-view .pdf-page') ? 1 : 0");
    assert.equal(id, 1);
  });
  await test('PDF view: find, edit, undo, save, PDF/A', async () => {
    await s.exec("document.querySelector('[data-tab=\"pdf\"]').click(); return 1");
    const found = await s.run('const i = await ws.pdfInfo(1).catch(() => null); return i ? i.pages.length : 0');
    assert.equal(found, 1);
    const page = await s.run('const d = await ws.pdfPage(1, 0); return { text: d.chars.map((c) => c[0]).join(""), fields: d.fields.map((f) => f.value), links: d.links.map((l) => l.uri) }');
    assert.match(page.text, /HelloPDFworld|Hello PDF world/);
    assert.deepEqual(page.fields, ['Anna']);
    assert.deepEqual(page.links, ['https://example.org']);
    // select all and delete in the view, then undo
    const key = (opts, target = "document.getElementById('pdf-view')") =>
      s.exec(`${target}.dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify({ bubbles: true, cancelable: true, ...opts })})); return 1`);
    await key({ key: 'a', ctrlKey: true });
    await wait(500);
    await key({ key: 'Delete' });
    await wait(1500);
    assert.match(await s.exec('return document.title'), /•/);
    assert.equal(await s.run('const d = await ws.pdfPage(1, 0); return d.chars.length'), 0);
    await key({ key: 'z', ctrlKey: true }, 'document');
    await wait(1500);
    assert.ok((await s.run('const d = await ws.pdfPage(1, 0); return d.chars.length')) > 10);
    // find
    await key({ key: 'f', ctrlKey: true }, 'document');
    await wait(300);
    await s.keys('#find-bar input', 'world\uE007');
    await wait(1000);
    assert.equal(await s.exec("return document.querySelectorAll('#pdf-view .pdf-match').length"), 1);
    await s.exec("document.querySelector('#find-bar button[title=\"Close\"]').click(); return 1");
    const target = JSON.stringify(path.join(files, 'test.pdf'));
    const saved = await s.run(`const data = await ws.pdfConvert(1, '', '2b'); await ws.writeFile(${target}, data); const i = await ws.pdfSaved(1); return [i.pdfa, i.version, i.modified]`);
    assert.deepEqual(saved, ['2B', '1.7', false]);
    const problems = await s.run('return await ws.pdfCheck(1, "2b")');
    assert.ok(problems.includes('font-not-embedded|Helvetica'), JSON.stringify(problems));
    assert.ok(!problems.some((p) => p.startsWith('no-output-intent') || p.startsWith('no-identification')), JSON.stringify(problems));
    const html = await s.run('return (await ws.pdfToHtml(1)).html');
    assert.match(html, /Hello PDF world/);
  });
  if (process.env.WORDS_SHOT) {
    const shot = await s.shot();
    fs.writeFileSync(process.env.WORDS_SHOT, Buffer.from(shot, 'base64'));
  }
  await test('no script errors in the PDF view', async () => {
    assert.deepEqual(await s.exec('return window.__errs || []'), []);
  });
  await s.end();

  s = await session([path.join(files, 'cols.html')]);
  await test('columns over several pages (WebKit)', async () => {
    await wait(1500);
    const parts = await s.exec("return [...document.querySelectorAll('#editor .ws-columns')].length");
    assert.ok(parts >= 2, `containers: ${parts}`);
    await s.exec("document.getElementById('editor').focus();");
    await s.keys('#editor', 'X');
    await wait(800);
    await s.keys('#editor', '\uE009s\uE000'); // Ctrl+S
    await wait(2500);
    const saved = fs.readFileSync(path.join(files, 'cols.html'), 'utf8');
    assert.equal((saved.match(/class="ws-columns"/g) || []).length, 2);
    assert.equal((saved.match(/Absatz \d+/g) || []).length, 60);
    assert.equal((saved.match(/Spalte \d+/g) || []).length, 60);
    const body = saved.slice(saved.indexOf('<body'));  // (the style sheet names the classes)
    assert.ok(!body.includes('data-ws-cont') && !body.includes('ws-col"') && !body.includes('ws-unequal'),
      (body.match(/.{0,120}(data-ws-cont|ws-col"|ws-unequal).{0,80}/) || [''])[0]);
  });
  await test('columns of different widths', async () => {
    const r = await s.exec(`const secs = [...document.querySelectorAll('#editor .ws-columns.ws-unequal')];
      return secs.map((sec) => [...sec.querySelectorAll(':scope > .ws-col')].map((c) => Math.round(c.getBoundingClientRect().width) + ':' + c.children.length).join('/')).join(' ')`);
    const pages = r.split(' ').filter(Boolean);
    assert.ok(pages.length >= 2, r);
    for (const page of pages) {
      const [a, b] = page.split('/').map((x) => x.split(':').map(Number));
      assert.ok(b[0] > a[0] * 2 && b[0] < a[0] * 2.7, `widths ${page}`);
      assert.ok(a[1] > 0 && b[1] > 0, `both columns have text: ${page}`);
    }
    // the text follows in order: column 1, column 2, next page
    const order = await s.exec("return [...document.querySelectorAll('#editor .ws-unequal .ws-col > p')].map((p) => Number(p.textContent.match(/\\d+/)[0]))");
    assert.deepEqual(order, order.slice().sort((x, y) => x - y));
    assert.equal(order.length, 60);
  });
  await test('unsaved changes are asked about before closing', async () => {
    await s.keys('#editor', 'Y');
    await wait(500);
    await s.exec('setTimeout(() => ws.quit(), 10); return 1');
    await wait(1500);
    assert.match(await s.exec("return document.querySelector('.dialog-backdrop')?.innerText || ''"), /Unsaved changes/);
  });
  await s.end();
} finally {
  driver.kill();
}

for (const [state, name, detail] of results) console.log(`${state.padEnd(4)} ${name}${detail ? `\n     ${detail}` : ''}`);
const failed = results.filter((r) => r[0] !== 'ok').length;
console.log(failed ? `${failed} of ${results.length} failed` : `all ${results.length} passed`);
// programs started by the test (the stand-ins for the speech programs) may still write for a moment
try {
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
} catch (err) {
  console.log(`(the test folder ${work} could not be removed: ${err.code})`);
}
process.exit(failed ? 1 : 0);
