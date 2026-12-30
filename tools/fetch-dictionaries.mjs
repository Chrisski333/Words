#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Downloads the Hunspell dictionaries and the thesauri (MyThes) for the languages of the interface
// from the LibreOffice dictionaries (https://github.com/LibreOffice/dictionaries) to
// src-tauri/dictionaries, from where they are installed with the program. Each dictionary keeps
// its own licence (the README and licence files are downloaded with it). The thesauri are stored
// compressed (.dat.gz, read by src-tauri/src/thesaurus.rs). There is no Dutch thesaurus there: it
// is made from the Open Dutch WordNet (CC BY-SA 4.0) by odwn-thesaurus.mjs.
// Run: node tools/fetch-dictionaries.mjs

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { odwnToMythes } from './odwn-thesaurus.mjs';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const OUT = path.join(ROOT, 'src-tauri', 'dictionaries');
const BASE = 'https://raw.githubusercontent.com/LibreOffice/dictionaries/master/';

// [folder and name in the LibreOffice repository, name here, licence and README files]
const DICTIONARIES = [
  ['de/de_DE_frami', 'de_DE', ['de/README_de_DE_frami.txt', 'de/COPYING_GPLv2', 'de/COPYING_OASIS.txt']],
  ['de/de_AT_frami', 'de_AT', []],
  ['de/de_CH_frami', 'de_CH', []],
  ['en/en_US', 'en_US', ['en/README_en_US.txt']],
  ['en/en_GB', 'en_GB', ['en/README_en_GB.txt']],
  ['fr_FR/dictionaries/fr', 'fr_FR', ['fr_FR/dictionaries/README_dict_fr.txt']],
  ['it_IT/it_IT', 'it_IT', ['it_IT/README_it_IT.txt']],
  ['nl_NL/nl_NL', 'nl_NL', ['nl_NL/README.md', 'nl_NL/LICENSE.txt']],
  ['pt_PT/pt_PT', 'pt_PT', ['pt_PT/README_pt_PT.txt', 'pt_PT/LICENSES.txt']],
  ['pt_BR/pt_BR', 'pt_BR', ['pt_BR/README_pt_BR.txt']],
  ['es/es_ES', 'es_ES', ['es/README_hunspell_es.txt', 'es/LICENSE.md']],
];

// [file in the LibreOffice repository, name here, licence and README files]
const THESAURI = [
  ['de/th_de_DE_v2.dat', 'th_de_DE', ['de/README_thesaurus.txt', 'de/COPYING_LGPL_v2.1.txt']],
  ['en/th_en_US_v2.dat', 'th_en_US', ['en/WordNet_license.txt']],
  ['fr_FR/dictionaries/thes_fr.dat', 'th_fr_FR', ['fr_FR/dictionaries/README_thes_fr.txt']],
  ['it_IT/th_it_IT_v2.dat', 'th_it_IT', ['it_IT/README_th_it_IT.txt']],
  ['es/th_es_v2.dat', 'th_es_ES', ['es/README_th_es.txt']],
  ['pt_PT/th_pt_PT.dat', 'th_pt_PT', ['pt_PT/README_th_pt_PT.txt']],
  ['pt_BR/th_pt_BR.dat', 'th_pt_BR', ['pt_BR/license-thes.readme']],
];

async function download(source, target, transform = (b) => b) {
  if (fs.existsSync(target) && fs.statSync(target).size > 0) return false;
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(/^https:/.test(source) ? source : BASE + source);
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
      fs.writeFileSync(target, transform(Buffer.from(await response.arrayBuffer())));
      return true;
    } catch (err) {
      if (attempt >= 4) throw new Error(`${source}: ${err.message}`);
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
}

fs.mkdirSync(OUT, { recursive: true });
let count = 0;
for (const [source, name, extras] of DICTIONARIES) {
  for (const ext of ['aff', 'dic']) {
    if (await download(`${source}.${ext}`, path.join(OUT, `${name}.${ext}`))) count++;
  }
  for (const extra of extras) {
    const target = path.join(OUT, `${name}-${path.basename(extra)}`);
    if (await download(extra, target)) count++;
  }
}
for (const [source, name, extras] of THESAURI) {
  if (await download(source, path.join(OUT, `${name}.dat.gz`), (b) => zlib.gzipSync(b, { level: 9 }))) count++;
  for (const extra of extras) {
    if (await download(extra, path.join(OUT, `${name}-${path.basename(extra)}`))) count++;
  }
}
// Dutch: from the Open Dutch WordNet, with its licence and a note on the changes (CC BY-SA 4.0)
const ODWN = 'https://raw.githubusercontent.com/cltl/OpenDutchWordnet/master/';
const dutch = path.join(OUT, 'th_nl_NL.dat.gz');
if (await download(`${ODWN}resources/odwn/odwn_orbn_gwg-LMF_1.4.xml.gz`, dutch, (gz) => {
  const { text } = odwnToMythes(zlib.gunzipSync(gz).toString('utf8'), { reviewed: true });
  return zlib.gzipSync(Buffer.from(text, 'utf8'), { level: 9 });
})) count++;
if (await download(`${ODWN}LICENSE.md`, path.join(OUT, 'th_nl_NL-LICENSE.md'))) count++;
fs.writeFileSync(path.join(OUT, 'th_nl_NL-README.txt'), `Dutch thesaurus (th_nl_NL.dat.gz)

Made from the Open Dutch WordNet 1.4 (https://github.com/cltl/OpenDutchWordnet) by
tools/odwn-thesaurus.mjs of AUTEVICO Bureau Words: the words of one synset are listed as synonyms,
the words of its hypernyms as "(ruimer begrip)"; senses that were only machine-translated from
English are left out. Licence: Creative Commons Attribution-ShareAlike 4.0 (th_nl_NL-LICENSE.md);
the converted file is distributed under the same licence.

Postma, M., Van Miltenburg, E., Segers, R., Schoen, A., & Vossen, P. (2016). Open Dutch WordNet.
In Proceedings of the 8th Global WordNet Conference (GWC), 302-310.
`);
console.log(`ok (${count} files downloaded to ${path.relative(ROOT, OUT)})`);
