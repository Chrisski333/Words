// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Synonyms from the Dutch Wiktionary (https://nl.wiktionary.org, CC BY-SA 4.0), as extracted by
// wiktextract (https://kaikki.org/nlwiktionary/), for the Dutch thesaurus. The synonyms of a
// word are grouped by its meanings (with the first words of the explanation); antonyms follow as
// "(tegengesteld)", broader terms as "(ruimer begrip)". A word that has no synonyms of its own in
// Wiktionary gets the words that list it as a synonym.
//
//   const entries = new ThesaurusEntries();
//   entries.addWiktionary(line)        each line of the JSONL data (other languages are skipped)
//   entries.add(word, label, terms)    a meaning from another source (odwn-thesaurus.mjs)
//   entries.toMythes() -> {text, count}

const POS = {
  noun: 'zelfstandig naamwoord', verb: 'werkwoord', adj: 'bijvoeglijk naamwoord', adv: 'bijwoord', name: 'eigennaam',
  phrase: 'uitdrukking', intj: 'tussenwerpsel', prep: 'voorzetsel', pron: 'voornaamwoord', conj: 'voegwoord', num: 'telwoord',
  det: 'lidwoord', article: 'lidwoord', particle: 'partikel', proverb: 'spreekwoord',
};
const MAX_TERMS = 30;
const MAX_GLOSS = 48;

function clean(text) {
  return String(text || '').replace(/[|()\r\n]/g, ' ').replace(/\s+/g, ' ').trim();
}

// The first words of an explanation ("in korte tijd", "prettig in voorkomen, aangenaam …").
function shortGloss(gloss) {
  let g = clean(gloss).replace(/[.;:]+$/, '');
  if (g.length > MAX_GLOSS) g = `${g.slice(0, MAX_GLOSS).replace(/[\s,]+\S*$/, '')} …`;
  return g;
}

function usable(word, own) {
  return word && word !== own && word.length <= 60 && !/[|=<>{}[\]]/.test(word) && /\p{L}/u.test(word);
}

export class ThesaurusEntries {
  constructor() {
    this.entries = new Map();  // word -> [{label, terms: [], source}]
  }

  // A meaning of a word; terms may carry notes ("vlug (tegengesteld)"). A meaning from Wiktionary
  // is merged into one of the same word with the same label (the meanings of a WordNet are kept
  // apart: each is a synset).
  add(word, label, terms, source = '') {
    const list = terms.filter(Boolean);
    if (!list.length) return;
    if (!this.entries.has(word)) this.entries.set(word, []);
    const meanings = this.entries.get(word);
    const same = source !== 'odwn' && meanings.find((m) => m.source === source && m.label === label);
    if (same) {
      for (const t of list) if (!same.terms.includes(t)) same.terms.push(t);
    } else {
      meanings.push({ label, terms: [...list], source });
    }
  }

  // One line of the wiktextract data of the Dutch Wiktionary.
  addWiktionary(line) {
    if (!line || !line.includes('"lang_code": "nl"')) return;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      return;
    }
    if (o.lang_code !== 'nl' || !o.word) return;
    const word = clean(o.word);
    const pos = POS[o.pos] || '-';
    const senses = o.senses || [];
    // the relations of the entry and of its senses, with the number of the sense (1 based)
    const relations = [];
    const collect = (list, kind, index) => {
      for (const r of list || []) {
        const w = clean(r.word);
        if (!usable(w, word)) continue;
        const i = Number(r.sense_index) || index || 0;
        relations.push({ w, kind, index: i });
      }
    };
    for (const kind of ['synonyms', 'antonyms', 'hypernyms']) collect(o[kind], kind, 0);
    senses.forEach((s, i) => {
      for (const kind of ['synonyms', 'antonyms', 'hypernyms']) collect(s[kind], kind, i + 1);
    });
    if (!relations.some((r) => r.kind === 'synonyms')) return;
    // one meaning per sense that has synonyms; the rest without a sense
    const indexes = [...new Set(relations.filter((r) => r.kind === 'synonyms').map((r) => r.index))].sort((a, b) => a - b);
    for (const index of indexes) {
      const gloss = index && senses[index - 1]?.glosses?.[0] ? shortGloss(senses[index - 1].glosses[0]) : '';
      const label = gloss ? `${pos} – ${gloss}` : pos;
      const of = (kind) => relations.filter((r) => r.kind === kind && (r.index === index || (!r.index && index === indexes[0])))
        .map((r) => r.w).filter((w, i, a) => a.indexOf(w) === i);
      const synonyms = of('synonyms');
      const terms = [...synonyms.slice(0, MAX_TERMS), ...of('hypernyms').slice(0, 5).map((w) => `${w} (ruimer begrip)`),
        ...of('antonyms').slice(0, 5).map((w) => `${w} (tegengesteld)`)];
      this.add(word, label, terms, 'wiktionary');
      // the other way round: each synonym gets the word
      for (const s of synonyms) {
        this.reverse ||= [];
        this.reverse.push([s, pos, word]);
      }
    }
  }

  // MyThes text: words sorted, each with its meanings (first those of Wiktionary, which are made
  // for the word, then the synsets of the WordNet).
  toMythes() {
    // synonyms the other way round, for words without synonyms of their own in Wiktionary
    for (const [word, pos, term] of this.reverse || []) {
      const own = this.entries.get(word) || [];
      if (own.some((m) => m.source === 'wiktionary' || (m.source !== 'reverse' && m.terms.includes(term)))) continue;
      this.add(word, pos, [term], 'reverse');
    }
    this.reverse = [];
    let out = 'UTF-8\n';
    let count = 0;
    for (const word of [...this.entries.keys()].sort((a, b) => a.localeCompare(b, 'nl'))) {
      const all = this.entries.get(word);
      const rank = { wiktionary: 0, reverse: 1 };
      const meanings = [...all].sort((a, b) => (rank[a.source] ?? 2) - (rank[b.source] ?? 2))
        .filter((m) => m.terms.some((t) => !/\((tegengesteld|ruimer begrip)\)$/.test(t)));
      // a meaning whose synonyms all stand in an earlier one adds nothing
      const kept = [];
      for (const m of meanings) {
        const plain = m.terms.filter((t) => !t.includes(' ('));
        if (kept.length && plain.every((t) => kept.some((k) => k.terms.includes(t)))) continue;
        kept.push(m);
      }
      if (!kept.length) continue;
      out += `${word}|${kept.length}\n${kept.map((m) => `(${m.label})|${m.terms.slice(0, MAX_TERMS + 10).join('|')}`).join('\n')}\n`;
      count++;
    }
    return { text: out, count };
  }
}
