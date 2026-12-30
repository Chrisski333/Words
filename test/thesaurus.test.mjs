// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// The Dutch thesaurus made from the Open Dutch WordNet (tools/odwn-thesaurus.mjs) and the Dutch
// Wiktionary (tools/wiktionary-thesaurus.mjs).

import test from 'node:test';
import assert from 'node:assert/strict';
import { odwnToMythes } from '../tools/odwn-thesaurus.mjs';
import { ThesaurusEntries } from '../tools/wiktionary-thesaurus.mjs';

const XML = `<LexicalResource><Lexicon>
  <LexicalEntry id="huis-n-1" partOfSpeech="noun"><Lemma writtenForm="huis"/>
    <Sense id="a" provenance="cdb2.2_Manual" synset="s-1"/><Sense id="b" provenance="google" synset="s-3"/></LexicalEntry>
  <LexicalEntry id="woning-n-1" partOfSpeech="noun"><Lemma writtenForm="woning"/>
    <Sense id="c" provenance="cdb2.2_Auto" synset="s-1"/></LexicalEntry>
  <LexicalEntry id="gebouw-n-1" partOfSpeech="noun"><Lemma writtenForm="gebouw"/>
    <Sense id="d" provenance="odwn" synset="s-2"/></LexicalEntry>
  <LexicalEntry id="kast-n-1" partOfSpeech="noun"><Lemma writtenForm="kast"/>
    <Sense id="e" provenance="google" synset="s-3"/></LexicalEntry>
</Lexicon>
<Synset id="s-1"><SynsetRelations><SynsetRelation relType="has_hyperonym" target="s-2"/></SynsetRelations></Synset>
</LexicalResource>`;

test('synsets become MyThes entries', () => {
  const { text, count } = odwnToMythes(XML);
  assert.equal(count, 3);
  const lines = text.split('\n');
  assert.equal(lines[0], 'UTF-8');
  assert.deepEqual(lines.slice(lines.indexOf('huis|2'), lines.indexOf('huis|2') + 3),
    ['huis|2', '(zelfstandig naamwoord)|woning|gebouw (ruimer begrip)', '(zelfstandig naamwoord)|kast']);
  assert.ok(!lines.includes('gebouw|1'));   // no synonym, only a broader term elsewhere
});

test('machine-translated senses are left out on request', () => {
  const { text } = odwnToMythes(XML, { reviewed: true });
  assert.ok(text.includes('huis|1\n(zelfstandig naamwoord)|woning|gebouw (ruimer begrip)\n'));
  assert.ok(!text.includes('kast'));
});

test('Wiktionary synonyms by meaning, antonyms, the other way round, WordNet after them', () => {
  const entries = new ThesaurusEntries();
  odwnToMythes(XML, { entries });
  const line = (o) => JSON.stringify({ lang_code: 'nl', lang: 'Nederlands', ...o }).replace('"lang_code":"nl"', '"lang_code": "nl"');
  entries.addWiktionary(line({ word: 'snel', pos: 'adj', synonyms: [{ word: 'vlug' }, { word: 'rap' }], antonyms: [{ word: 'traag' }],
    senses: [{ glosses: ['in korte tijd'] }] }));
  entries.addWiktionary(line({ word: 'huis', pos: 'noun', synonyms: [{ word: 'woonhuis', sense_index: 1 }, { word: 'firma', sense_index: 2 }],
    senses: [{ glosses: ['gebouw bestemd om in te wonen'] }, { glosses: ['onderneming'] }] }));
  entries.addWiktionary(line({ word: 'auto', pos: 'noun', synonyms: [{ word: 'wagen' }] }));
  entries.addWiktionary(JSON.stringify({ word: 'fast', lang_code: 'en', synonyms: [{ word: 'quick' }] }));
  entries.addWiktionary('{ broken');
  const { text } = entries.toMythes();
  const lines = text.split('\n');
  const entry = (w) => {
    const i = lines.findIndex((l) => l.startsWith(`${w}|`));
    return i < 0 ? null : lines.slice(i, i + 1 + Number(lines[i].split('|')[1]));
  };
  assert.deepEqual(entry('snel'), ['snel|1', '(bijvoeglijk naamwoord)|vlug|rap|traag (tegengesteld)']);
  assert.deepEqual(entry('huis'), ['huis|4', '(zelfstandig naamwoord – gebouw bestemd om in te wonen)|woonhuis',
    '(zelfstandig naamwoord – onderneming)|firma', '(zelfstandig naamwoord)|woning|gebouw (ruimer begrip)', '(zelfstandig naamwoord)|kast']);
  // "wagen" has no synonyms of its own: it gets "auto"; "vlug" gets "snel"
  assert.deepEqual(entry('wagen'), ['wagen|1', '(zelfstandig naamwoord)|auto']);
  assert.deepEqual(entry('vlug'), ['vlug|1', '(bijvoeglijk naamwoord)|snel']);
  assert.equal(entry('fast'), null);
});
