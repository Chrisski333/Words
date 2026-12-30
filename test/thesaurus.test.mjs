// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// The Dutch thesaurus made from the Open Dutch WordNet (tools/odwn-thesaurus.mjs).

import test from 'node:test';
import assert from 'node:assert/strict';
import { odwnToMythes } from '../tools/odwn-thesaurus.mjs';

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
