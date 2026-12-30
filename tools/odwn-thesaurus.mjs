// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// A Dutch thesaurus in the MyThes format (as the LibreOffice thesauri, read by
// src-tauri/src/thesaurus.rs), made from the Open Dutch WordNet (Postma, Van Miltenburg, Segers,
// Schoen, Vossen 2016; https://github.com/cltl/OpenDutchWordnet, CC BY-SA 4.0). The words of one
// synset are synonyms; the words of its hypernyms follow as "(ruimer begrip)".
//
// Senses that come only from machine translation of English synsets are left out when the
// option "reviewed" is set (their quality is uneven).
//
//   odwnToMythes(xml, { reviewed }) -> text of the .dat file

const POS = { noun: 'zelfstandig naamwoord', verb: 'werkwoord', adjective: 'bijvoeglijk naamwoord', adverb: 'bijwoord' };
const MACHINE = /^(google|bing|opus|google-translate|google\+bing|google\+opus|bing\+opus|google\+bing\+opus)$/;
const MAX_TERMS = 30;

function attr(tag, name) {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'") : '';
}

export function odwnToMythes(xml, options = {}) {
  // lexical entries: lemma, part of speech, synsets of the senses
  const senses = new Map(); // lemma -> [{pos, synset}]
  const members = new Map(); // synset -> [lemma]
  const entryRe = /<LexicalEntry\b([^>]*)>([\s\S]*?)<\/LexicalEntry>/g;
  for (let m; (m = entryRe.exec(xml));) {
    const pos = attr(m[1], 'partOfSpeech');
    const lemma = attr(/<Lemma\b[^>]*>/.exec(m[2])?.[0] || '', 'writtenForm').trim();
    if (!lemma || lemma.includes('|')) continue;
    for (const s of m[2].matchAll(/<Sense\b[^>]*>/g)) {
      const synset = attr(s[0], 'synset');
      const provenance = attr(s[0], 'provenance');
      if (!synset || (options.reviewed && MACHINE.test(provenance))) continue;
      if (!senses.has(lemma)) senses.set(lemma, []);
      const list = senses.get(lemma);
      if (!list.some((x) => x.synset === synset)) list.push({ pos, synset });
      if (!members.has(synset)) members.set(synset, []);
      if (!members.get(synset).includes(lemma)) members.get(synset).push(lemma);
    }
  }
  // the hypernyms of the synsets
  const hypernyms = new Map();
  const synsetRe = /<Synset\b([^>]*)>([\s\S]*?)<\/Synset>/g;
  for (let m; (m = synsetRe.exec(xml));) {
    const id = attr(m[1], 'id');
    const targets = [...m[2].matchAll(/<SynsetRelation\b[^>]*relType="has_hyperonym"[^>]*>/g)].map((r) => attr(r[0], 'target'));
    if (targets.length) hypernyms.set(id, targets);
  }
  let out = 'UTF-8\n';
  let count = 0;
  for (const lemma of [...senses.keys()].sort((a, b) => a.localeCompare(b, 'nl'))) {
    const lines = [];
    for (const { pos, synset } of senses.get(lemma)) {
      const terms = (members.get(synset) || []).filter((w) => w !== lemma);
      const broader = [];
      for (const h of hypernyms.get(synset) || []) {
        for (const w of members.get(h) || []) if (w !== lemma && !terms.includes(w) && !broader.includes(w)) broader.push(w);
      }
      const all = [...terms.slice(0, MAX_TERMS), ...broader.slice(0, 5).map((w) => `${w} (ruimer begrip)`)];
      if (!terms.length) continue;  // only broader terms: no synonym
      lines.push(`(${POS[pos] || '-'})|${all.join('|')}`);
    }
    if (!lines.length) continue;
    out += `${lemma}|${lines.length}\n${lines.join('\n')}\n`;
    count++;
  }
  return { text: out, count };
}
