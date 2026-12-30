// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// The language of the text (as Word's "Language"): a document can hold text in several
// languages. The language is the lang attribute of a span or a paragraph (saved in DOCX, ODT and
// RTF); text without it has the default language of the proofing settings. spellcheck="false"
// marks text that is not checked ("Do not check spelling or grammar").
//
//   languageAt(range, fallback)   {lang, mixed, noProof} of the cursor or the selection
//   languageName(code, uiLang)    the name of a language in the language of the interface
//   TEXT_LANGUAGES                the languages offered in the dialog

export const TEXT_LANGUAGES = [
  'de-DE', 'de-AT', 'de-CH', 'de-LI', 'de-LU', 'en-US', 'en-GB', 'en-AU', 'en-CA', 'en-IE', 'en-NZ', 'en-ZA', 'en-IN',
  'fr-FR', 'fr-BE', 'fr-CA', 'fr-CH', 'fr-LU', 'it-IT', 'it-CH', 'nl-NL', 'nl-BE', 'pt-PT', 'pt-BR', 'es-ES', 'es-MX',
  'es-AR', 'es-CO', 'es-US', 'ca-ES', 'gl-ES', 'eu-ES', 'da-DK', 'sv-SE', 'nb-NO', 'nn-NO', 'fi-FI', 'is-IS', 'et-EE',
  'lv-LV', 'lt-LT', 'pl-PL', 'cs-CZ', 'sk-SK', 'sl-SI', 'hr-HR', 'sr-RS', 'bs-BA', 'hu-HU', 'ro-RO', 'bg-BG', 'el-GR',
  'tr-TR', 'ru-RU', 'uk-UA', 'be-BY', 'ga-IE', 'cy-GB', 'mt-MT', 'sq-AL', 'mk-MK', 'he-IL', 'ar-SA', 'fa-IR', 'hi-IN',
  'bn-IN', 'ur-PK', 'th-TH', 'vi-VN', 'id-ID', 'ms-MY', 'zh-CN', 'zh-TW', 'ja-JP', 'ko-KR', 'sw-KE', 'af-ZA', 'eo', 'la',
];

// The name of a language code ("de-CH" → "Deutsch (Schweiz)") in the language of the interface.
export function languageName(code, uiLang = 'en') {
  if (!code) return '';
  try {
    const name = new Intl.DisplayNames([uiLang], { type: 'language' }).of(code);
    if (name && name !== code) return name.charAt(0).toLocaleUpperCase(uiLang) + name.slice(1);
  } catch {
    // an unknown code: shown as it is
  }
  return code;
}

// The language of the text at a range: the start of the cursor, or all text of a selection.
export function languageAt(range, fallback = '') {
  if (!range) return null;
  const elementOf = (node) => (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement);
  const of = (node) => {
    const el = elementOf(node);
    const marked = el?.closest('[lang]');
    const lang = marked?.getAttribute('lang') || fallback;
    const noProof = !!el?.closest('[contenteditable] [spellcheck="false"], .ws-doc [spellcheck="false"]') || lang === 'zxx';
    return { lang: lang === 'zxx' ? fallback : lang, noProof };
  };
  if (range.collapsed) return { ...of(range.startContainer), mixed: false };
  const root = range.commonAncestorContainer;
  const texts = [];
  if (root.nodeType === Node.TEXT_NODE) texts.push(root);
  else {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t && texts.length < 5000; t = walker.nextNode()) {
      if (t.data.trim() && range.intersectsNode(t)) texts.push(t);
    }
  }
  if (!texts.length) return { ...of(range.startContainer), mixed: false };
  const first = of(texts[0]);
  let mixed = false;
  let noProof = first.noProof;
  for (const t of texts.slice(1)) {
    const o = of(t);
    if (o.lang.toLowerCase() !== first.lang.toLowerCase()) mixed = true;
    noProof = noProof && o.noProof;
  }
  return { lang: first.lang, mixed, noProof };
}
