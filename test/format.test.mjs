import test from 'node:test';
import assert from 'node:assert/strict';
import { caseText, nextFontSize } from '../app/renderer/editor.js';

test('grow and shrink font as in Word', () => {
  assert.equal(nextFontSize(11, true), 12);
  assert.equal(nextFontSize(10, true), 10.5);
  assert.equal(nextFontSize(28, true), 36);
  assert.equal(nextFontSize(72, true), 80);
  assert.equal(nextFontSize(80, true), 90);
  assert.equal(nextFontSize(13, true), 14);
  assert.equal(nextFontSize(12, false), 11);
  assert.equal(nextFontSize(8, false), 7);
  assert.equal(nextFontSize(1, false), 1);
  assert.equal(nextFontSize(80, false), 72);
  assert.equal(nextFontSize(95, false), 90);
  assert.equal(nextFontSize(1638, true), 1638);
});

test('change case', () => {
  assert.equal(caseText('hallo WELT. noch ein satz', 'sentence', 'de'), 'Hallo welt. Noch ein satz');
  assert.equal(caseText('welt', 'sentence', 'de', 'Hallo '), 'welt');
  assert.equal(caseText('welt', 'sentence', 'de', 'Ende. '), 'Welt');
  assert.equal(caseText("don't stop ME now", 'title', 'en'), "Don't Stop Me Now");
  assert.equal(caseText('Straße', 'upper', 'de'), 'STRASSE');
  assert.equal(caseText('Hallo Welt', 'toggle', 'de'), 'hALLO wELT');
  assert.equal(caseText('İSTANBUL', 'lower', 'tr'), 'istanbul');
});
