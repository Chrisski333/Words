// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// A Dutch thesaurus in the MyThes format (as the LibreOffice thesauri, read by
// src-tauri/src/thesaurus.rs), made from the Open Dutch WordNet (Postma, Van Miltenburg, Segers,
// Schoen, Vossen 2016; https://github.com/cltl/OpenDutchWordnet, CC BY-SA 4.0). The words of one
// synset are synonyms, then those of near synonyms; the words of its hypernyms follow as
// "(ruimer begrip)", of its antonyms as "(tegengesteld)".
//
// Senses that come only from machine translation of English synsets are left out when the
// option "reviewed" is set (their quality is uneven).
//
//   odwnToMythes(xml, { reviewed, entries }) -> {text, count} of the .dat file; with "entries" (a
//   ThesaurusEntries of wiktionary-thesaurus.mjs) the meanings are added there instead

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
  // the hypernyms, near synonyms and antonyms of the synsets
  const hypernyms = new Map();
  const near = new Map();
  const antonyms = new Map();
  const synsetRe = /<Synset\b([^>]*)>([\s\S]*?)<\/Synset>/g;
  for (let m; (m = synsetRe.exec(xml));) {
    const id = attr(m[1], 'id');
    for (const r of m[2].matchAll(/<SynsetRelation\b[^>]*>/g)) {
      const type = attr(r[0], 'relType');
      const map = type === 'has_hyperonym' ? hypernyms : /near_synonym$/.test(type) ? near : type === 'near_antonym' ? antonyms : null;
      if (!map) continue;
      if (!map.has(id)) map.set(id, []);
      map.get(id).push(attr(r[0], 'target'));
    }
  }
  let out = 'UTF-8\n';
  let count = 0;
  for (const lemma of [...senses.keys()].sort((a, b) => a.localeCompare(b, 'nl'))) {
    const lines = [];
    for (const { pos, synset } of senses.get(lemma)) {
      const terms = (members.get(synset) || []).filter((w) => w !== lemma);
      const related = (map) => {
        const out = [];
        for (const h of map.get(synset) || []) {
          for (const w of members.get(h) || []) if (w !== lemma && !terms.includes(w) && !out.includes(w)) out.push(w);
        }
        return out;
      };
      for (const w of related(near)) terms.push(w);
      const all = [...terms.slice(0, MAX_TERMS), ...related(hypernyms).slice(0, 5).map((w) => `${w} (ruimer begrip)`),
        ...related(antonyms).slice(0, 5).map((w) => `${w} (tegengesteld)`)];
      if (!terms.length) continue;  // only broader terms: no synonym
      if (options.entries) options.entries.add(lemma, POS[pos] || '-', all, 'odwn');
      else lines.push(`(${POS[pos] || '-'})|${all.join('|')}`);
    }
    if (!lines.length) continue;
    out += `${lemma}|${lines.length}\n${lines.join('\n')}\n`;
    count++;
  }
  return { text: out, count };
}
