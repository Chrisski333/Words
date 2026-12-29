import test from 'node:test';
import assert from 'node:assert/strict';
import { dateOf, numberOf, sortOrder } from '../app/renderer/sort.js';

const sorted = (texts, options) => sortOrder(texts, options).map((i) => texts[i]);

test('text: alphabetical, umlauts, numbers in names, stable, empty last', () => {
  assert.deepEqual(sorted(['Zebra', 'äpfel', 'Birne', 'Apfel', ''], { lang: 'de' }), ['äpfel', 'Apfel', 'Birne', 'Zebra', '']);
  assert.deepEqual(sorted(['Punkt 10', 'Punkt 2', 'Punkt 1'], { lang: 'de' }), ['Punkt 1', 'Punkt 2', 'Punkt 10']);
  assert.deepEqual(sorted(['b', 'a', 'c'], { descending: true }), ['c', 'b', 'a']);
  assert.deepEqual(sorted(['b', 'B', 'a'], { caseSensitive: true }), ['a', 'B', 'b']);
});

test('numbers and dates', () => {
  assert.equal(numberOf('1.234,5 €'), 1234.5);
  assert.equal(numberOf('1,234.5'), 1234.5);
  assert.equal(numberOf('Preis: 10,5'), 10.5);
  assert.equal(numberOf('−3 Grad'), -3);
  assert.equal(numberOf('keine'), null);
  assert.deepEqual(sorted(['10', '9', 'x', '-1'], { type: 'number' }), ['-1', '9', '10', 'x']);
  assert.equal(dateOf('31.12.2026'), Date.UTC(2026, 11, 31));
  assert.equal(dateOf('2026-01-05'), Date.UTC(2026, 0, 5));
  assert.equal(dateOf('12/31/26', 'en'), Date.UTC(2026, 11, 31));
  assert.equal(dateOf('31/12/26', 'fr'), Date.UTC(2026, 11, 31));
  assert.deepEqual(sorted(['1.2.2025', '15.1.2025', '3.12.2024'], { type: 'date', lang: 'de' }), ['3.12.2024', '15.1.2025', '1.2.2025']);
});
