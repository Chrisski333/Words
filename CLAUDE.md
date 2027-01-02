# AUTEVICO Bureau Words – Hinweise für Claude Code

AUTEVICO Bureau Words (kurz Words) ist die Textverarbeitung von AUTEVICO Bureau (GPL-3.0-or-later).
Oberfläche: HTML, CSS und JavaScript (ES-Module, keine Laufzeit-Abhängigkeiten) in `app/renderer/`;
Programm: Rust mit Tauri 2 in `src-tauri/` (Windows, macOS, Linux; Android und iOS/iPadOS vorbereitet).
Vorgänger: WordSpace (Electron) und TextPAD (C++/Qt). Stand und offene Punkte in `README.md` (Deutsch).

## Arbeitsweise

- Code und Kommentare auf Englisch, README und Antworten an den Nutzer auf Deutsch.
- Nach Änderungen: `npm test`, `npm run test:rust`, bei Änderungen am Programm oder an der
  Oberfläche `cargo build --manifest-path src-tauri/Cargo.toml` und `xvfb-run npm run test:ui`.
- README.md bei neuen Funktionen nachführen (Tabelle „Funktionen“, Abschnitt „Noch offen“).
- Das Repository ist öffentlich: keine persönlichen Daten, Zugangsdaten oder lokalen Pfade einchecken.
- Tauri-Versionen: Plattform-Crates (`webkit2gtk`, `webview2-com`, `windows`, `objc2-*`) müssen zu
  den Versionen passen, die `wry` verwendet (siehe `Cargo.lock`).
- Versionen immer aktuell halten: Vor dem Ändern von Abhängigkeiten oder der CI die neuesten Versionen
  nachschlagen (crates.io-API, `npm view`, `git ls-remote --tags` der Actions), nicht aus dem Gedächtnis
  nehmen. Actions mit der neuesten Hauptversion (Node 24), Node.js `lts/*`, Rust stable.
  Dependabot (`.github/dependabot.yml`) schlägt wöchentlich Updates vor.

## Sicherheit

- Die Oberfläche hat keinen direkten Systemzugriff; nur die Befehle in `src-tauri/src/lib.rs`
  (`#[tauri::command]`), aufgerufen über `window.ws` (`app/renderer/bridge.js`). Jeder Befehl braucht
  eine Berechtigung: in `src-tauri/build.rs` (Liste `COMMANDS`) und `capabilities/default.json`
  (`allow-<befehl>`) eintragen. Nur das Fenster `main` hat Berechtigungen, die versteckten
  Druckfenster (`wsprint://`) keine.
- Dateien liest und schreibt das Programm nur, wenn der Nutzer sie ausgewählt hat (Dialog, Liste der
  zuletzt verwendeten Dateien, Kommandozeile, „Öffnen mit“): `files.rs` (`Access`). Pfade sind auf
  Desktop-Systemen Dateipfade, auf Android/iOS URIs der Dateiauswahl (`tauri-plugin-fs`).
- Eingelesenes HTML läuft immer durch `sanitizeFragment` (`app/renderer/sanitize.js`, Positivlisten).
- CSP in `src-tauri/tauri.conf.json`; keine Inline-Skripte.

## Programm (src-tauri)

- `lib.rs` – Befehle, Einstellungen (`settings.rs`, JSON im Konfigurationsordner), Hauptfenster
  (Größe/Position, Schließen erst nach Rückfrage der Oberfläche: Ereignis `close-requested`, Befehl
  `window_close_confirmed`), eine Instanz (`tauri-plugin-single-instance`, Ereignis `open-path`).
- `files.rs` – Dialoge (`tauri-plugin-dialog`), Lesen/Schreiben (atomar über eine temporäre Datei),
  Grenzen 64 MiB lesen. Binärdaten gehen roh über IPC (`tauri::ipc::Response`, Request-Body mit
  Kopfzeilen `x-path`/`x-remember`).
- `spell.rs` – Hunspell-Wörterbücher mit `spellbook` (Kodierung aus `SET` per `encoding_rs`), Ordner:
  Ressourcen `dictionaries/` (von `npm run dictionaries`, nicht im Repository), Datenordner, Linux-System;
  eigene Wörter in `<Datenordner>/words.dic`. Die Oberfläche markiert über `::highlight(ws-spell)`.
  Die Sprache eines Wortes ist das nächste `lang` (Span oder Absatz), sonst `doc.lang`
  (`documentLanguage()` in `app.js`); `spellcheck="false"` heißt „nicht prüfen“.
- `thesaurus.rs` – MyThes-Thesauri (`th_*.dat`, auch `.dat.gz`, `thes_*.dat`) aus denselben Ordnern
  (Linux zusätzlich `/usr/share/mythes`); beim ersten Nachschlagen einer Sprache gelesen und indiziert
  (Wort → Einträge, sortierte Liste für „alphabetische Liste“). `npm run dictionaries` lädt sie und
  komprimiert sie mit gzip; den niederländischen erzeugen `tools/odwn-thesaurus.mjs` aus dem Open Dutch WordNet
  (Synset und Beinahe-Synonyme → Synonyme, Hyperonyme als „(ruimer begrip)“, Antonyme als „(tegengesteld)“, nur geprüfte
  Bedeutungen) und `tools/wiktionary-thesaurus.mjs` (`ThesaurusEntries`) aus den wiktextract-Daten des niederländischen
  Wiktionary (kaikki.org, gestreamt und entpackt; Bedeutungen je `sense_index` mit kurzer Erklärung im Wortart-Feld,
  Wörter ohne eigene Synonyme bekommen die Wörter, die sie als Synonym nennen; Wiktionary vor WordNet). Lokal hinter
  einem Proxy: `NODE_USE_ENV_PROXY=1 npm run dictionaries`. Befehle `thesaurus_languages`,
  `thesaurus_lookup`. Fehlt ein Wort, sucht `lookup` seine Grundformen (`Lookup.from`, `bases`, `Meaning.base`
  bei mehreren).
- `stem.rs` – Grundformen über die Affixregeln eines Hunspell-Wörterbuchs (`Affixes::load(aff, dic)`, `stems(wort)`):
  ein oder zwei Suffixe, Präfix mit Suffix, Präfix; Flags einzeln, `long`, `num`, `UTF-8`, `AF`-Aliase; `spellbook`
  bietet das nicht. Das Wörterbuch einer Sprache findet `thesaurus.rs` wie `spell.rs`.
- `fonts.rs` (Schriften mit `fontdb`), `clipboard.rs` (HTML/Text mit `arboard`, nur Desktop).
- `recorder.rs` – Audioaufnahme mit `cpal` (nur Desktop): eigener Thread für den Eingabestrom, Mono, etwa
  22 kHz, höchstens 13 Minuten, Pegel für die Anzeige; Befehle `audio_record_start`/`_level`/`_stop` (WAV). Unter
  Android und iOS meldet `audio_record_start` „unsupported“, dann nimmt die Web-Ansicht auf (MediaRecorder). Die
  Mikrofon-Berechtigungen stehen in `Info.plist`/`Info.ios.plist` und werden von `tools/android-project.mjs` eingetragen.
- `irregular.rs` – unregelmäßige Formen für den Thesaurus (Deutsch, Englisch: „ging“ → „gehen“), vor den
  Affixregeln von `stem.rs`.
- `speech.rs` – Vorlesen über `spd-say`/`espeak-ng`/`espeak`, wenn WebKitGTK keine Stimmen hat;
  Diktieren: Windows Win+H (`SendInput`), macOS `startDictation:`, Linux `nerd-dictation`. Der UI-Test
  legt Ersatzprogramme in den `PATH`.
- `printing/` – Druckdokument aus `print.js` in einem versteckten Fenster (eigenes Protokoll
  `wsprint`); `linux.rs` (WebKitGTK-PrintOperation, „Print to File“), `windows.rs` (WebView2
  `PrintToPdf`, `ShowPrintUI`), `apple.rs` (WKWebView `createPDF` je Seite, `pdfmerge.rs` fügt mit
  `lopdf` zusammen und skaliert px → pt; Drucken über PDFKit bzw. `UIPrintInteractionController`),
  `android.rs` (kein verstecktes Fenster: Kotlin-Plugin `src-tauri/android/PrintPlugin.kt` mit
  `PrintManager`, registriert über `printing::android_plugin()`; `tools/android-project.mjs` kopiert es nach
  `tauri android init` ins erzeugte Projekt, samt ProGuard-Regeln und optionaler Release-Signatur). `print.js` macht jede Seite 1 px kürzer als das Papier, sonst
  fügt WebKit leere Seiten ein (`Geometry::step_px`).
- `pdf/` – eigener PDF-Leser und -Editor (Portierung aus TextPAD, ohne PDFium): `object.rs` (Objekte `Obj`,
  Lexer, Serialisierung), `document.rs` (xref, Objektströme, Reparatur, Seiten, Gliederung, Änderungen
  `set_object`/`add_object`), `crypt.rs` (RC4/AES, R2–R6), `filters.rs` und `jbig2.rs`, `font.rs` (TrueType/CFF/
  Type 1), `loaded_font.rs` (Schriften, CMaps, Systemschriften), `function.rs`, `graphics.rs` (Farbräume, Bilder,
  Verläufe), `render.rs` (Inhaltsinterpreter mit `tiny-skia`, Textsammlung mit Läufen/Glyphen), `editor.rs`
  (Bearbeiten, Rückgängig), `embed.rs` (TrueType-Teilmengen, Type0/Identity-H), `saver.rs` (inkrementell oder
  neu, Version, ohne Verschlüsselung), `convert.rs` (PDF → HTML für „Als Text bearbeiten“), `export.rs`
  (Nachbearbeitung des Exports: Version, PDF/A, Lesezeichen, Links, Tags per BDC/MCID je Block aus
  `printStructure()` in `app.js`), `pdfa.rs` (XMP, sRGB-ICC v2, Prüfung), `icc.rs` (ICC-Profile für CMYK:
  ICCBased und Ausgabebedingung, Zwischenspeicher `Document::profiles`), `layout.rs` (Spalten und Tabellen
  beim Umwandeln in Text), `data.rs` (erzeugt von
  `tools/gen_pdf_data.py`, nicht von Hand ändern). Koordinaten zur Oberfläche: Punkte ab der linken oberen
  Ecke der angezeigten (gedrehten) Seite.
- `pdfview.rs` – Befehle `pdf_*`: Dokumente bleiben über eine Nummer geöffnet (`SESSIONS`); `pdf_render`
  liefert 8 Byte Breite/Höhe + RGBA; `pdf_save`/`pdf_convert` merken die Bytes, `pdf_saved` lädt sie nach dem
  Schreiben als neues Dokument. Neue Befehle: `build.rs`, `capabilities/default.json`, `lib.rs`, `bridge.js`.
- WebKit (macOS, iOS, Linux) kennt `column-height`/`column-wrap` nicht: `columns.js` teilt dort
  Abschnitte mit Spalten seitenweise in Container (`data-ws-cont`), `cleanForSave` fügt sie wieder zusammen.
  Spalten mit unterschiedlichen Breiten (alle Browser) sind ein Raster (`ws-unequal`) aus `div.ws-col` je
  Spalte, gefüllt von `flowColumns()`; auch diese Hilfscontainer entfernt `cleanForSave`.
- Dokumentmodell neuer Elemente: Änderungen `ins`/`del.ws-rev` mit `data-author`/`data-date`
  (`revisions.js`), Textfelder `div.ws-textbox[data-wrap]` (`textboxes.js`), Formeln
  `span.ws-math[data-math]` mit erzeugtem MathML (`math.js`); `sanitize.js` kennt alle drei.

## Übersetzungen

- Oberfläche in sieben Sprachen: de, en, fr, it, nl, pt, es. Texte im Code mit `t('English text')`.
- Quelle: `tools/data.txt`, eine Zeile je Text: `Englischer Quelltext|de|fr|it|nl|pt|es`.
- `npm run locales` erzeugt `app/renderer/locales/*.js` und meldet fehlende Texte als `MISSING '<Text>'`;
  fehlende Zeilen in `data.txt` ergänzen, bis `ok` erscheint. Die erzeugten Dateien nicht von Hand ändern.

## Symbole

- SVG-Vorlagen in `tools/icons/icons.py` (Platzhalter `{fg}`, `{bg}`, `{ac}`, `{rd}` für Farben).
- `npm run icons`: `tools/gen_icons.py` schreibt `app/renderer/icons.js`, `tools/app_icons.py` das
  Programmsymbol für alle Systeme nach `src-tauri/icons/` (braucht `rsvg-convert`). Beide Ausgaben
  nicht von Hand ändern.

## Architektur (Kurzüberblick)

- `editor.js` – Editor auf `contentEditable`, Auswahl als Zeichen-Offsets, eigenes Rückgängig (`history.js`).
- `bookmarks.js` – Textmarken: `data-bookmark="name …"` am Block, interne Links `<a href="#name">` (Strg+Klick springt);
  Sprache eines Absatzes als `lang`-Attribut; Dokumenteigenschaften `doc.properties` (`PROPERTY_KEYS` in `txtp.js`).
  DOCX, ODT und RTF lesen und schreiben alle drei; Änderungsverfolgung wird beim Lesen angenommen (Gelöschtes fällt weg),
  Textfelder werden zu Absätzen nach dem verankernden Absatz.
- `pages.js` – Seitenansicht: Blätter hinter dem Text, Seitenumbruch durch Abstände bzw. `.ws-push`-Elemente
  zwischen Zeilen; `cleanForSave` entfernt diese Hilfen vor dem Speichern.
- `notes.js` – Fuß- und Endnoten: Der Text einer Note steht im Attribut `data-note` ihrer Marke
  (`<sup class="ws-note">`), so wirken Rückgängig und Kopieren ohne Extra-Verwaltung. Optionen in `noteFormats`
  (`cleanNoteFormats`), u. a. `footPos` page|text und `endPos` document|section (Endnoten nach ihrem
  Spaltenabschnitt, `placeEndnotes` in `pages.js`). `pages.js` reserviert Platz
  für die Fußnoten jeder Seite und stellt die Noten zum Bearbeiten dar (`Editor.areas`).
  Die Nummern stehen nicht in CSS-Zählern, sondern als `data-label` an der Marke (`noteLabels`, von der
  Seitenansicht mit der Seite je Note für „je Seite neu“; `cleanForSave` entfernt sie). Eigene Zeichen:
  `data-custom` an der Marke (zählt nicht mit). Optionen des Dokuments (`noteFormats`): `foot`/`end`
  (Zahlenformat), `footStart`/`endStart`, `footRestart` ('continuous'|'page'), `footPos` ('page'|'text'),
  Trennlinie `ruleLength` (% der Textbreite), `ruleWidth` (pt), `ruleColor`; `convertNotes` wandelt um.
- `headings.js` – Überschriftennummerierung: Definition mit 9 Ebenen wie bei Listen (`lists.js`) in
  `page.headingNumbering` (fehlt: keine Nummern); `numberHeadings` setzt `data-hn` (Anzeige per CSS
  `::before`, `ws-hn-tab` für Tab danach), `data-nonum` = Überschrift ohne Nummer. In DOCX eine mit den
  Überschriften verknüpfte Nummerierung, in ODT `text:outline-style`, in RTF `\ls` an den Überschriften.
- `print.js` – Druck und PDF: jede Seite genau wie in der Seitenansicht (Absätze an den Hilfs-Abständen geteilt).
- `formats/` – `txtp.js` (WordSpace `.wsd` und TextPAD `.txtp`, gleiches XML; unbekannte Abschnitte bleiben
  roh erhalten; `doc.lang` als Attribut `lang` der Wurzel), `html.js` (Speichern als HTML; `exportHtml` für
  „Als HTML exportieren“: Audio/Video als Data-URI, Kopf-/Fußzeile, Kommentare, Seitenbreite), `text.js`, `zip.js` (ZIP lesen/schreiben mit `CompressionStream`, Grenzen gegen
  ZIP-Bomben), `docx-read.js` und `docx-write.js` (Word), `odt-read.js` und `odt-write.js` (OpenDocument), `rtf-read.js` und `rtf-write.js` (RTF), `epub.js` (EPUB), `doc-read.js` (Word 97–2003: Compound File, Piece Table, CHPX/PAPX, SEPX, Kopf-/Fußzeilen, Bilder aus PICF und OfficeArt), `sheet.js` (Tabellen-Export XLSX/ODS/XLS/CSV), `latex.js` (Export als LaTeX: `writeLatex` liefert den Text der `.tex`-Datei und die Bilder, `exportLatexZip` packt beides; Pakete nur, wenn gebraucht; mit pdfLaTeX und XeLaTeX geprüft). Maße: Längen in px (96 dpi), Schriftgrößen in pt,
  Seiten in mm; in DOCX Twips (1/1440 Zoll, px = Twips/15), halbe Punkte für Schriftgrößen, EMU für Bilder.
- `code.js` (Codeansicht: Scanner für die Syntaxhervorhebung, `CodeView` mit Textfeld über eingefärbtem `<pre>`; `doc.kind` 'rich' oder 'code'),
  `comments.js` (Kommentare: Markierung `<span data-comment="id">`, Speicher `Comments`, Bereich `CommentsPane`), `bibliography.js` (Literaturverwaltung: `Library`, BibTeX/RIS, Zitat `<span data-cite="schlüssel;…|seite|id" class="ws-cite" contenteditable="false">`, Verzeichnis `<p data-bibliography>`; Dialoge in `bibliography-ui.js`), `columns.js` (Textspalten: Abschnitt `<div class="ws-columns" data-columns="TPCOL1|…">`, in der Seitenansicht CSS-Mehrspaltensatz mit `column-height`/`column-wrap`, eine Zeile je Seite, in WebKit `splitSections`; Umwandlung für .txtp, DOCX, ODT, RTF), `media.js` (Audio und Video: `MediaStore`, Bild `<img data-media="id">`, Abspieler `MediaPlayer`; seit 0.5.5 Onlinevideo `<img data-media-url="https://…">` (`parseOnlineVideo`, gezeichnetes Vorschaubild `onlinePoster`, Abspielen mit `ws.openExternal`), Wiedergabeoptionen `data-media-loop="loop|alternate"`, `data-media-start`/`-end` (Sekunden), `data-media-volume` (0–100), `data-media-muted="1"` über `mediaOptions`/`setMediaOptions` (Liste `MEDIA_DATA`), Posterbild `posterOf(item, zeit)`, Aufnahme im Browser `WebRecorder`; Dialoge in `media-ui.js`, Aufnahme über `systemRecorder` (Programm, sonst Web-Ansicht); DOCX: Datei als Teil `word/media/mediaN` mit eigener Erweiterung `ws:media`, Onlinevideo als `wp15:webVideoPr`; ODT: `draw:plugin` (Loop, Mute, VolumeDB) plus `ws:media-*`; EPUB: `<video>`/`<audio>`; RTF: nur Onlinevideo in `picprop` (`wsMedia…`)), `grammar.js` (Grammatikregeln, Markierung über die CSS Custom Highlight API `::highlight(ws-grammar)`, eigenes Kontextmenü), `typography.js` (OpenType-Funktionen: `font-feature-settings` ↔ Attribut `features` „liga=0,tnum=1“), `styles.js` (Formatvorlagen wie in Word: Absatz- und Zeichenvorlagen, eingebaute Vorlagen mit Word-IDs/-Namen `WORD_STYLE_IDS`/`WORD_STYLE_NAMES`, `builtInIdOf` erkennt Word- und LibreOffice-Namen; Absatzvorlage `data-style` am Block, Zeichenvorlage `<span data-style>`), `colors.js` (Farbauswahl wie in Word: `colorPalette`, `colorButton`, `moreColorsDialog`), `sort.js` (Sortieren wie Words „Text sortieren“: `sortTarget` für Liste, Absätze oder Tabelle, `sortOrder` nach Text/Zahl/Datum; Dialog `sortDialog`), `combobox.js` (`ComboBox`: Feld mit Pfeil und vollständiger Liste für Schriftart und -größe; nur die sichtbaren Zeilen werden erzeugt), Zeichenformate setzt `editor.formatInline` selbst (`selectedRuns` teilt die Inline-Elemente an den Rändern der Markierung und liefert Läufe ganzer Knoten; nicht `execCommand('fontName')`, das in WebKit die Schrift von Absatz und Spans entfernt), `stepFontSize`/`nextFontSize`, `changeCase`/`caseText`, `clearCharacterFormat`; inaktive Markierung als `::highlight(ws-inactive-selection)`; die Markierung hat eine eigene `::selection`-Regel mit `color: inherit` (content-css.js, app.css), weil WebKits Standard Text teils weiß färbt; Unterstreichen/Durchstreichen als `<u>`/`<s>` mit `text-decoration-style`/`-thickness`/`-color` (`editor.setLine`, `editor.lineAtCursor`; dick = `0.14em`, in DOCX `thick`/`…Heavy`), `numwords.js` (Zahlwörter und Ordnungszahlen für Listenformate in sieben Sprachen), `tables.js` (Tabellen; seit 0.5.3 Tabellenformatvorlagen `applyTableStyle` mit `data-table-style`/`data-table-look` – das Format wird als Zell-CSS eingebacken, DOCX schreibt zusätzlich Words eingebaute Vorlage (`wordTableStyle`: Grid Table 4 Accent 1 …) und liest sie mit `tableStyleFromWord` zurück, ODT als `ws:table-style`, `cellTextFormat` überträgt Farbe/Fett der Zelle beim Schreiben –, `tableProperties`/`setTableProperties` (Ausrichtung über `margin-left/right: auto`, Einzug, Titel `data-title`, Zeilen zusammenhalten `tr { break-inside: avoid }`), `autoFit`, `splitTable`, `setCellBorders`, `textToTable`/`tableToText`, Formeln `<span class="ws-formula" data-formula="=SUM(ABOVE)" data-number-format>` mit `evaluateFormula`/`updateFormulas`), `captions.js` (Beschriftungen `<p data-style="caption">` mit Feld `<span class="ws-seq" data-seq="figure|table|equation" data-seq-format>`, `numberCaptions`, `fieldInstruction`/`fieldSpan` für SEQ- und `=`-Felder in DOCX/RTF; Abbildungsverzeichnis `p[data-toc="figure|table|equation"]`, das Inhaltsverzeichnis ist `p[data-toc="1"]`), `images.js` (Bildbearbeitung auf einer Canvas: `adjust`, `sharpen`, `recolor`, `setTransparency`, `setTransparentColor`, `cropToShape`, `compress`, `resetPicture`; seit 0.5.4 Effekte `glow`, `softEdges`, `reflection` (vergrößern das Bild,
`resetPicture` stellt die Größe wieder her), `artistic` (blur, pencil, mosaic, posterize, emboss), `removeBackground`
(Füllung vom Rand aus); Bildformatvorlagen `PICTURE_STYLES` als CSS `border`/`border-radius`/`box-shadow`, `bakePictureStyle` rechnet sie für ODT/RTF/LaTeX ins Bild; Umfluss `data-wrap="block"` mit `data-align`), `find.js`, `dialogs.js`, `ribbon.js`, `ui.js`.
- `textdrag.js` – Text mit der Maus verschieben/kopieren: HTML5-Drag-and-Drop der Web-Ansicht (`dragstart` setzt
  `text/html` und `text/plain`, damit auch andere Programme den Text annehmen; Ablegen im Dokument übernimmt das Modul,
  nach einem Verschieben in ein anderes Programm entfernt `dragend` den Text). Startet die Web-Ansicht kein echtes
  Ziehen (WebDriver: `dragstart`, danach nur Maus-Ereignisse), führen `mousemove`/`mouseup` es zu Ende.
  `moveText(editor, range, ziel, kopieren)` in einem Rückgängig-Schritt. Seit 0.5.4: die Einfügelinie folgt der Maus
  über `requestAnimationFrame` (`follow`/`tick`), am Rand des Bereichs wird automatisch gescrollt (`autoScroll`),
  ein kleines Ziehbild (`.ws-drag-image`, `setDragImage`) ersetzt das große Bild der Web-Ansicht, `keepSelected`
  setzt die Markierung nur neu, wenn sie sich geändert hat.
  Einfügen: `editor.paste(clip, mode)` mit `mode` 'keep' | 'merge' (`mergeFormatting`) | 'text', Ereignis `pasted`,
  `editor.repaste` für die Schaltfläche „Einfügeoptionen“ (`app.js`), Standard in `settings.pasteMode`.
- `textlang.js` – Sprache des Textes: `languageAt(range, fallback)` → `{lang, mixed, noProof}` für die Statusleiste,
  `languageName`, `TEXT_LANGUAGES`; gesetzt mit `editor.setLanguage(lang, noProof)` (`lang`/`spellcheck` an Spans).
  DOCX `w:lang`/`w:noProof`, ODT `fo:language` (`zxx` = nicht prüfen), RTF `\lang`/`\noproof`; Leser liefern `lang`
  (Standardsprache des Dokuments → `doc.lang`).
- `formatting.js` – Formatierung, die Word, Writer und Pages bieten: Texteffekte als `data-fx="outline shadow emboss
  engrave hidden border emph-dot|emph-circle|emph-disc|emph-accent"` an Spans (`editor.setEffects`, `effectsAtCursor`;
  Kontur als weiße Buchstaben mit Schatten, weil WebKitGTK `-webkit-text-stroke` in folgenden Text zeichnet),
  Höher-/Tieferstellen als `vertical-align: Npt`; Absatzoptionen über CSS am Block (`paragraphOptions`/`setParagraphOptions`:
  `break-after: avoid` = nicht vom nächsten trennen, `break-inside: avoid` = zusammenhalten, `widows/orphans: 1` = ohne
  Absatzkontrolle, `hyphens: manual`, `direction: rtl`, `border-*`/`padding-*`, `background-color`), Tabstopps
  `data-tabs="72l 216c. 360r-"` (Punkte, Ausrichtung l/c/r/d, Füllzeichen . - _; `layoutTabs(root, nur)` packt jedes
  `\t` in ein gewöhnliches, bearbeitbares `span.ws-tab` (nicht `contenteditable=false`, nicht `inline-block`, sonst
  verschwindet der Cursor) und setzt seine Breite über CSS `tab-size: Npx` – das Zeichen springt damit genau zum Stopp;
  `normalizeTabs` behält den Cursor, entfernt WebKits `Apple-tab-span` und hält den Cursor außerhalb der Spans;
  `editor.js` legt den Absatz mit dem Cursor bei jeder Eingabe sofort (synchron) neu aus, damit nichts springt;
  `cleanForSave` macht wieder `\t` daraus), Initialen `data-dropcap="drop|margin"`,
  `data-drop-lines`, `data-drop-gap` (CSS `-webkit-initial-letter`; DOCX/RTF trennen den Buchstaben in einen Rahmen-Absatz,
  `splitFirstLetter`/`joinDropCaps`), `FORMATTING_CSS` (in `CONTENT_CSS`). Seitendesign in `view.page`: `color`,
  `border {style,width,color,offset}`, `watermark {text,font,color,layout,semitransparent}`, `hyphenate` (Klasse
  `ws-hyphenate`), seit 0.5.5 `gutter` (mm) und `gutterPos` (`left`|`top`; `geometry()` rechnet ihn in den Rand);
  gezeichnet von `pageDecoration` (pages.js, auch print.js). Zeilenabstand „mindestens“ als
  `line-height: max(12pt, 1.2em)` (`atLeastCss`/`atLeastPoints` in styles.js; WebKit liest ihn in px zurück).
  Textrichtung einer Tabellenzelle `data-text-dir="down|up"` (CSS `writing-mode` am Inhalt). Seitenumbruch (`plan` in pages.js) beachtet
  `keepNext`, `keepTogether`, `widowControl`. Klasse `ws-show-marks` am Editor zeigt Formatierungszeichen.
- `thesaurus-ui.js` – Thesaurus-Bereich (`ThesaurusPane`), `wordAt(range)`, `termText` (ohne Anmerkungen, Großschreibung
  wie das ersetzte Wort); Kontextmenü „Synonyme“ in `app.js` (`synonymMenu`).
- `lists.js` – Listen wie in Word: `<ol>/<ul>/<li>` bleiben, die oberste Liste trägt die Definition (9 Ebenen, JSON) in `data-list`,
  `data-continue` setzt die vorige Liste fort, `li[value]` setzt einen Nummerierungswert. `renumberLists` berechnet die Nummern
  (`li[data-marker]`, gezeichnet über `::before`, CSS-Variablen `--wsl-*`), `repairLists` räumt ungültige Verschachtelung auf
  (z. B. nach dem Einfügen); `cleanForSave` entfernt die berechneten Attribute. Dialoge in `lists-ui.js`.
- `app.js` – Befehle, Menüband, Statusleiste, Backstage, Öffnen/Speichern. `doc.kind` 'rich', 'code' oder 'pdf';
  `commandAllowed` schaltet die Befehle je Art frei (`CODE_COMMANDS`, `PDF_COMMANDS`, `pdf…`).
- `pdf-view.js` – PDF-Ansicht: Seiten als Canvas (gezeichnet, wenn sichtbar), Ebene darüber für Auswahl,
  Treffer, Links, Bilder und Formularfelder; Werkzeuge (`tool`) und Bearbeitungen über `ws.pdfEdit`.
