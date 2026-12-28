// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// UI test of the program in WebKitGTK (Linux) through tauri-driver and WebKitWebDriver:
//   xvfb-run node test/ui/run.mjs src-tauri/target/debug/words
// Needs tauri-driver (cargo install tauri-driver) and WebKitWebDriver (webkit2gtk-driver) and
// Hunspell dictionaries (src-tauri/dictionaries or /usr/share/hunspell) for en-US.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const app = path.resolve(process.argv[2] || 'src-tauri/target/debug/words');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'words-ui-'));
const env = { ...process.env, HOME: work, XDG_CONFIG_HOME: path.join(work, 'config'), XDG_DATA_HOME: path.join(work, 'data') };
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
  try {
    await fn();
    results.push(['ok', name]);
  } catch (err) {
    results.push(['FAIL', name, err.message]);
  }
}

const files = path.join(work, 'files');
fs.mkdirSync(files);
fs.writeFileSync(path.join(files, 'a.txt'), 'Hello world\n');
fs.writeFileSync(path.join(files, 'out.pdf'), 'x');
const paragraphs = Array.from({ length: 60 }, (_, i) => `<p>Absatz ${i + 1}: Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.</p>`).join('');
fs.writeFileSync(path.join(files, 'cols.html'), `<!DOCTYPE html><html><body><p>Before</p><div class="ws-columns" data-columns="TPCOL1|2|50.00,50.00|12.50|1|1">${paragraphs}</div><p>After</p></body></html>`);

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
  await test('no script errors', async () => {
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
    assert.equal((saved.match(/class="ws-columns"/g) || []).length, 1);
    assert.equal((saved.match(/Absatz \d+/g) || []).length, 60);
    assert.ok(!saved.includes('data-ws-cont'));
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
fs.rmSync(work, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
