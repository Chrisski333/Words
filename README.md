# AUTEVICO Bureau Words 0.4.0

**AUTEVICO Bureau Words** (kurz **Words**) ist die Textverarbeitung von **AUTEVICO Bureau**. Die
Oberfläche ist in HTML und JavaScript geschrieben, das Programm darum herum in Rust mit
[Tauri 2](https://tauri.app). Words läuft unter Windows, macOS und Linux; Android und iOS/iPadOS
werden vorbereitet. Words ist der Nachfolger von WordSpace (Electron) und TextPAD (C++/Qt) und
liest deren Dateien. Lizenz: GNU General Public License v3 oder neuer.

> **Status:** Version 0.4.0 (frühe Entwicklungsversion). Funktionen und Oberfläche entsprechen
> WordSpace 0.3.2; was noch fehlt, steht unter „Noch offen“.

## Starten und bauen

Voraussetzungen: Node.js (aktuelle LTS-Version), Rust (stable, mindestens 1.92) und die
[Voraussetzungen von Tauri](https://tauri.app/start/prerequisites/) für das jeweilige System
(unter Linux u. a. `libwebkit2gtk-4.1-dev`).

```bash
npm install
npm run dictionaries   # Wörterbücher für die Rechtschreibprüfung (einmalig)
npm run dev            # startet Words
```

Installationspakete (in `src-tauri/target/release/bundle/`):

```bash
npm run build                                       # für das eigene System
npx tauri build --target universal-apple-darwin     # macOS: Apple silicon und Intel
```

Windows: Installer (NSIS, MSI); macOS: App und DMG; Linux: DEB, RPM und AppImage.

Mobil (Android Studio mit SDK und NDK bzw. Xcode nötig):

```bash
npx tauri android init && npx tauri android build --apk
npx tauri ios init && npx tauri ios build
```

Bei jedem Push baut GitHub Actions die Pakete für Windows, macOS und Linux sowie ein Android-APK
(Debug) und prüft, dass Words für iOS kompiliert (Reiter „Actions“ → Lauf → „Artifacts“). Ein Tag
`v*` hängt die Desktop-Pakete zusätzlich an das Release dieses Tags. Die Programme sind nicht
signiert: Unter Windows erscheint beim ersten Start die SmartScreen-Warnung („Weitere Informationen“ →
„Trotzdem ausführen“); unter macOS beim ersten Start mit Rechtsklick → „Öffnen“ starten.

Tests:

```bash
npm test               # JavaScript (Dateiformate, Listen, Übersetzungen, …)
npm run test:rust      # Rust (Rechtschreibung, Druckgeometrie, PDF-Seiten)
xvfb-run npm run test:ui   # Oberfläche in WebKitGTK (Linux; tauri-driver und WebKitWebDriver nötig)
```

## Symbol und Farben

Das Programmsymbol (weißes „W“ mit Textzeilen auf grünem Verlauf von `#009933` nach `#00CC66`) wird
mit `npm run icons` (`tools/app_icons.py`) für jedes System passend erzeugt: Windows mit
vereinfachten kleinen Größen (drei kräftige Zeilen bis 32 px), macOS in der Form ab macOS 11 (mit
Rand und Schatten), Linux mit kleinem Rand, Android als adaptives Symbol mit Hintergrund-,
Vordergrund- und Monochrom-Ebene sowie rundem Symbol, iOS randlos ohne Transparenz. Die
Akzentfarbe der Oberfläche ist das dunklere Grün `#00853a` (ausreichender Kontrast für weiße
Schrift), im dunklen Design `#00cc66`.

## Funktionen (Stand 0.4.0)

| Bereich | Stand |
|---|---|
| Menüband wie in TextPAD: Tabs *Start*, *Einfügen*, *Referenzen*, *Layout*, *Überprüfen*, *Ansicht*; Gruppen mit Namen, große und kleine Schaltflächen, Formatvorlagen-Galerie; Kontext-Tabs *Tabelle* und *Bild*; einklappbar | umgesetzt |
| Datei-Ansicht (Backstage): Neu, Öffnen, Speichern, Speichern unter, PDF-Export, Drucken, Einstellungen, zuletzt verwendete Dokumente | umgesetzt |
| Schnellzugriff (Speichern, Rückgängig, Wiederholen), Statusleiste mit Seite, Wörtern, Ansichten und Zoom-Regler | umgesetzt |
| Eigenes Symbol-Set (SVG-Vorlagen aus TextPAD), passt sich hellem und dunklem Design an | umgesetzt |
| Oberfläche in sieben Sprachen: Deutsch, Englisch, Französisch, Italienisch, Niederländisch, Portugiesisch, Spanisch | umgesetzt |
| Drucklayout mit echten Seiten: Absätze werden zwischen zwei Zeilen auf die nächste Seite umbrochen; Seitenumbruch (Strg+Eingabe) | umgesetzt |
| Kopf- und Fußzeilen (für alle Seiten, erste Seite, gerade Seiten), direkt auf der Seite bearbeitbar (Doppelklick in den Rand); Seitenzahlen `{PAGE}`/`{PAGES}` in den Formaten 1, I, i, a, A mit Startnummer | umgesetzt |
| Zoom 10–500 % (Regler, −/+, Strg+Mausrad, Seitenbreite) | umgesetzt |
| Ansichten: Lesen, Seitenlayout (Druck), Weblayout, Gliederung (Überschriften als Baum, Klick springt zur Stelle) | umgesetzt |
| Zeichenformat: Schriftart (Liste der installierten Schriften), Größe, fett, kursiv, unterstrichen, durchgestrichen, hoch-/tiefgestellt, Kapitälchen, Unterschneidung, Zeichenabstand, Schrift- und Markierungsfarbe; Schriftart-Dialog (Strg+D) mit Unterstreichungsart und -farbe, überstrichen, Groß-/Kleinschreibung, Skalierung und OpenType-Funktionen: Ligaturen, Ziffernformen und -abstand, Stilsätze 1–20, kontextbezogene Alternativen, Brüche, Ordinalzeichen, Null mit Schrägstrich, Zierbuchstaben, Formen für Großbuchstaben (gespeichert in `.wsd`/`.txtp` und DOCX) | umgesetzt |
| Absatzformat: Ausrichtung, Zeilenabstand, Abstand vor/nach, Einzüge | umgesetzt |
| Listen wie in Word: Bibliotheken für Aufzählungszeichen, Nummerierung und mehrstufige Listen (Teilschaltflächen im Menüband), „Neues Aufzählungszeichen definieren“ (Symbol, Schrift, Farbe), „Neues Zahlenformat definieren“ (Zahlenformat, Text um die Nummer, Ausrichtung), „Neue mehrstufige Liste definieren“ (9 Ebenen: Format, Startwert, Nummern übergeordneter Ebenen, rechtliche Nummerierung, Ausrichtung, Einzug, Zeichen nach der Nummer, Schrift, fett, Farbe, Größe), Listeneinzüge anpassen, Listenebene ändern, Nummerierungswert festlegen, neu beginnen mit 1 / Nummerierung fortsetzen (auch über Absätze hinweg), Tab/Umschalt+Tab, Eingabe in leerem Element beendet die Liste, Rücktaste entfernt die Nummer, automatische Listen beim Tippen; Einfügen von Text und Listen in Listen ohne überlagerte Nummern; Definitionen bleiben in `.wsd`/`.txtp`, DOCX, ODT, RTF und HTML erhalten | umgesetzt |
| Formatvorlagen wie in Word: *Standard*, *Kein Leerraum*, *Überschrift 1–6*, *Titel*, *Untertitel*, *Zitat*, *Intensives Zitat*, *Listenabsatz*, *Beschriftung*, *Fußnotentext*, *Endnotentext*, *Kopfzeile*, *Fußzeile*; Zeichenformatvorlagen *Schwache Hervorhebung*, *Hervorhebung*, *Intensive Hervorhebung*, *Fett*, *Schwacher/Intensiver Verweis*, *Buchtitel*, *Fußnoten-/Endnotenzeichen*, *Link*; eigene Absatz- und Zeichenvorlagen; Formatvorlagenkatalog mit Vorschau, Dialog „Formatvorlage ändern“ (Schrift, Kapitälchen/Großbuchstaben, Zeichenabstand, Ausrichtung, Abstände, Einzüge, Rahmen, Schattierung, „Keinen Abstand zwischen Absätzen gleicher Formatierung“, Vorschau); Vorlagen bleiben in `.wsd`/`.txtp`, DOCX, ODT und RTF erhalten (Word- und LibreOffice-Namen werden erkannt) | umgesetzt (0.3.2) |
| Farbauswahl wie in Word: Designfarben mit Abstufungen (heller/dunkler), Standardfarben, zuletzt verwendete Farben, „Automatisch“/„Keine Farbe“, Dialog „Weitere Farben“ mit Wabenpalette und benutzerdefinierten Farben (RGB/HSL, Hex); für Schrift-, Unterstreichungs-, Zellen-, Rahmen-, Form- und Listenfarben | umgesetzt (0.3.2) |
| Weitere Listenformate wie in Word: 01/001/0001, 1st, Eins, Erste (in allen sieben Sprachen), ①, Chicago-Symbole; Bildaufzählungszeichen, kursive Nummern, „Liste neu beginnen nach“ | umgesetzt (0.3.2; RTF kennt kein Format 001 und speichert es als 01) |
| Tabellen: einfügen (Raster), Zeilen/Spalten einfügen und löschen, Zellen verbinden und teilen, Spaltenbreite, Zeilenhöhe, Zellfarbe, Rahmen, vertikale Ausrichtung, Kopfzeile wiederholen, Export als XLSX, ODS, XLS (Excel 97–2003) und CSV mit Zahlen, verbundenen Zellen, Zellfarben und fetter Kopfzeile | umgesetzt |
| Bilder: einfügen, Größe, drehen, spiegeln, zuschneiden, Textumfluss; Formen (Rechteck, Ellipse, Dreieck, Raute, Stern, Pfeil) als Bild | umgesetzt |
| Links, Inhaltsverzeichnis aus den Überschriften (erneut ausführen aktualisiert es) | umgesetzt |
| Fuß- und Endnoten: einfügen (Strg+Alt+F / Strg+Alt+D), automatische Nummerierung (1, I, a, A oder Symbole), Bearbeiten direkt auf der Seite (Klick auf die Marke; Esc oder Klick auf die Nummer springt zurück); Fußnoten am Ende ihrer Seite, Endnoten nach dem Text – am Bildschirm, im Druck und im PDF gleich | umgesetzt (in `.wsd`/`.txtp`; HTML und Text hängen die Noten an den Text an) |
| Suchen und Ersetzen (Groß-/Kleinschreibung beachten, alle ersetzen) | umgesetzt |
| Seite einrichten: A4, A3, A5, Letter, Legal, individuell; Hoch-/Querformat; Ränder | umgesetzt |
| Rechtschreibprüfung beim Tippen (rot markiert) mit Vorschlägen und „Zum Wörterbuch hinzufügen“ im Kontextmenü; Hunspell-Wörterbücher (in Rust geprüft) für Deutsch (DE, AT, CH), Englisch (US, GB), Französisch, Italienisch, Niederländisch, Portugiesisch (PT, BR) und Spanisch, dazu die Wörterbücher des Systems unter Linux; Sprache je Absatz oder in den Einstellungen | umgesetzt (0.4.0: auf allen Systemen gleich) |
| Literaturverwaltung: Quellen verwalten (Buch, Artikel, Kapitel, Webseite, …), Import/Export BibTeX und RIS, Zitate (Autor–Jahr oder Nummern, mit Seitenangabe; Doppelklick bearbeitet), Literaturverzeichnis; gespeichert in .wsd/.txtp (kompatibel mit TextPAD) | umgesetzt |
| Audio und Video im Dokument (MP3, WAV, OGG, FLAC, M4A, MP4, WebM, …, bis 40 MB): als Bild im Text (Player-Leiste bzw. erstes Videobild), Abspielen per Doppelklick oder „Abspielen“; gespeichert in .wsd/.txtp (kompatibel mit TextPAD) | umgesetzt |
| Textspalten (Layout → Spalten): bis zu vier Spalten je Abschnitt, Abstand, Trennlinie, ausgeglichene Spalten am Abschnittsende; für das ganze Dokument, den Abschnitt oder ab einem Absatz (neue Seite); in der Seitenansicht, beim Drucken und im PDF; gespeichert in .wsd/.txtp (wie TextPAD), DOCX, ODT und RTF (lesen und schreiben) | umgesetzt (in WebKit teilt Words einen Abschnitt seitenweise auf; ein Absatz am Spaltenende rückt dort ganz auf die nächste Seite) |
| Bilder links/rechts mit Textumfluss sowie hinter oder vor dem Text (mit der Maus verschiebbar); in DOCX, ODT und .wsd/.txtp gespeichert | umgesetzt |
| Grammatikprüfung beim Tippen (blau markiert): doppelte Wörter, mehrere Leerzeichen, Leerzeichen vor bzw. fehlend nach Satzzeichen, Kleinbuchstabe am Satzanfang, Klammern ohne Gegenstück; Korrektur und „Ignorieren“ im Kontextmenü | umgesetzt |
| Vorlesen (Sprachausgabe des Systems), Wörter zählen | umgesetzt (Vorlesen unter Linux nur, wenn WebKitGTK mit Sprachausgabe gebaut ist) |
| Dateiformate: Words-Dokument `.wsd` (XML, wie WordSpace), TextPAD-Dokument `.txtp` (lesen und schreiben; Teile, die Words noch nicht kennt, bleiben beim Speichern erhalten), HTML, Text (UTF-8/UTF-16, Windows-1252) | umgesetzt |
| Word-Dokumente `.docx` lesen und schreiben: Formatvorlagen (Standard, Überschriften, eigene), Zeichen- und Absatzformat, Listen (auch mehrstufig, mit Startnummer), Tabellen (verbundene Zellen, Breiten, Farben, Rahmen), Bilder, Links, Seitenumbrüche, Fuß- und Endnoten (mit Zahlenformat), Kopf- und Fußzeilen mit Seitenzahlen, Seitenformat und Ränder, Textspalten je Abschnitt, Bilder mit Textumfluss, Kommentare; Textmarken und interne Links, Sprache von Absätzen und Textstellen, Dokumenteigenschaften (Titel, Autor, Thema, Stichwörter); Änderungsverfolgung: übernommen wird der aktuelle Stand (Einfügungen angenommen, Löschungen ausgeblendet); Textfelder: ihr Text folgt als Absätze auf den verankernden Absatz; Formeln (Office Math) als Text | umgesetzt (0.4.0: Textmarken, Sprache, Eigenschaften, Änderungsverfolgung, Textfelder, Formeln als Text) |
| OpenDocument-Texte `.odt` lesen und schreiben (LibreOffice, OpenOffice): Formatvorlagen, Zeichen- und Absatzformat, Listen, Tabellen mit verbundenen Zellen, Bilder (auch mit Textumfluss), Links, Seitenumbrüche, Fuß- und Endnoten, Kopf- und Fußzeilen mit Seitenzahlfeldern, Seitenformat, Bereiche mit Textspalten, Kommentare; Textmarken und interne Links, Sprache von Absätzen und Textstellen, Dokumenteigenschaften (Titel, Autor, Thema, Stichwörter); Änderungsverfolgung: übernommen wird der aktuelle Stand (Einfügungen angenommen, Löschungen ausgeblendet); Textfelder: ihr Text folgt als Absätze auf den verankernden Absatz | umgesetzt (0.4.0: Textmarken, Sprache, Eigenschaften, Änderungsverfolgung, Textfelder) |
| Rich Text Format `.rtf` lesen und schreiben: Formatvorlagen, Zeichen- und Absatzformat, Listen (Listentabellen von Word und ältere `\pn`-Nummerierung), Tabellen mit verbundenen Zellen, Farben und Rahmen, Bilder (PNG/JPEG), Links, Seitenzahlfelder, Fuß- und Endnoten, Kopf- und Fußzeilen, Seitenformat, Textspalten, Kommentare; Zeichensätze und Unicode; Textmarken und interne Links, Sprache von Absätzen und Textstellen, Dokumenteigenschaften (Titel, Autor, Thema, Stichwörter); Änderungsverfolgung: übernommen wird der aktuelle Stand (Einfügungen angenommen, Löschungen ausgeblendet); Textfelder: ihr Text folgt als Absätze auf den verankernden Absatz (`\shptxt`) | umgesetzt (0.4.0: Textmarken, Sprache, Eigenschaften, Änderungsverfolgung, Textfelder; interne Links werden wieder richtig geschrieben) |
| E-Books `.epub` (EPUB 3) lesen und schreiben: beim Schreiben ein Kapitel mit Formatvorlagen als CSS, Bildern, Noten und Inhaltsverzeichnis aus den Überschriften; beim Lesen alle Kapitel in Lesereihenfolge mit Bildern (kopiergeschützte Bücher werden abgelehnt) | umgesetzt |
| Word 97–2003 `.doc` lesen: Text, Überschriften, Zeichenformat (fett, kursiv, unterstrichen, Größe, Schrift, Farbe, Hervorhebung, hoch/tief), Absatzformat, Listen, Tabellen mit verbundenen Zellen, Links, Fuß- und Endnoten, Seiteneinrichtung, Textspalten, Kopf- und Fußzeilen mit Seitenzahlen, eingebettete und umflossene Bilder (PNG, JPEG, BMP); als `.doc` benannte RTF- und DOCX-Dateien werden erkannt | umgesetzt (WMF-/EMF-Grafiken werden übersprungen; gespeichert wird in einem anderen Format) |
| PDF-Export und Drucken: die Seiten erscheinen genau wie in der Seitenansicht, mit Kopf- und Fußzeilen und Noten; Windows über WebView2, macOS und iOS über WebKit (Seiten zusammengefügt), Linux über WebKitGTK; Drucken mit dem Druckdialog des Systems | umgesetzt (Android noch nicht) |
| PDF-Export mit Optionen: PDF 1.4, 1.5, 1.6, 1.7 oder 2.0; PDF/A-1a, 1b, 2a, 2b, 2u, 3a, 3b, 3u, 4, 4e, 4f mit XMP-Metadaten, sRGB-Ausgabebedingung (ICC-Profil), Dateikennung und Dokumentinformation; Lesezeichen aus den Überschriften, Links (Webadressen und Sprungziele im Dokument); bei Stufe a Tags (Strukturbaum mit Absätzen, Überschriften, Bildern mit Alternativtext; Kopf- und Fußzeilen als Artefakte) und Sprache; bei PDF/A-3 und 4f das Words-Dokument als eingebettete Quelldatei | umgesetzt (0.4.0; die Schriften bettet die Web-Ansicht des Systems ein) |
| PDF-Dateien öffnen und anzeigen mit eigenem PDF-Leser in Rust (ohne PDFium): PDF 1.0–2.0, Querverweis-Tabellen und -Ströme, Objektströme, Reparatur beschädigter Dateien, Verschlüsselung RC4 und AES (40–256 Bit, Kennwortabfrage), alle Standardfilter (Flate, LZW, ASCII85/Hex, RunLength, CCITT G3/G4, JBIG2, DCT/JPEG, JPEG 2000), Schriften (TrueType, CFF, Type 1, Type 3, CID, eingebettet oder Ersatz vom System), Farbräume, Muster und Verläufe, Transparenz und Masken, optionale Inhalte, Anmerkungen; Zoom, Seitenbreite, Lesezeichen-Bereich, Links, Text auswählen und kopieren, Suchen | umgesetzt (0.4.0) |
| PDF bearbeiten: Text löschen, Textzeilen ändern, Text hinzufügen (Schrift wird als Teilmenge eingebettet); Hervorheben, Unterstreichen, Durchstreichen, Notizen, Anmerkungen entfernen; Bilder einfügen (PNG/JPEG), verschieben, skalieren und entfernen; Seiten drehen, einfügen, löschen und verschieben; Formulare ausfüllen; Dokumenteigenschaften; Rückgängig/Wiederholen; Speichern als inkrementelle Aktualisierung (Signaturen bleiben gültig) oder neu geschrieben in einer anderen PDF-Version bzw. als PDF/A; PDF/A-Prüfung; Drucken; „Als Text bearbeiten“ wandelt die PDF-Datei in ein Textdokument um (Absätze, Schriften, Einzüge, Bilder) | umgesetzt (0.4.0; Text in Type-3-Schriften und gedrehter Text sind nicht änderbar) |
| Codeansicht für Quelltexte (CSS, JavaScript, PHP, C, C++, C#, Rust, Python, Swift, XML, TeX): feste Schriftbreite, Zeilennummern, Syntaxhervorhebung (hell und dunkel), Einrückung bei Enter, Tab/Umschalt+Tab, Suchen und Ersetzen, Zeile/Spalte, Zeilen und Zeichen in der Statusleiste; Zeilenenden bleiben erhalten | umgesetzt (einfacher Scanner wie in TextPAD, kein vollständiger Parser; HTML-Dateien öffnen als Dokument) |
| Kommentare: zu markiertem Text hinzufügen, im Bereich neben den Seiten bearbeiten, beantworten, als erledigt markieren, löschen, vorheriger/nächster; Name aus den Einstellungen; gespeichert in `.wsd`/`.txtp`, DOCX (mit Antworten und Status), ODT (mit Antworten und Status) und RTF | umgesetzt |
| Dokumenteigenschaften (Datei → Eigenschaften): Titel, Autor, Thema, Stichwörter; gespeichert in `.wsd`, DOCX, ODT und RTF und übernommen in den PDF-Export | umgesetzt (0.4.0) |
| Rückgängig/Wiederholen, Nachfrage beim Schließen ungespeicherter Dokumente, Dateien per Doppelklick, „Öffnen mit“ oder Kommandozeile öffnen (eine Instanz), Fenstergröße und -position bleiben erhalten | umgesetzt |
| Kontextmenü der Oberfläche (Ausschneiden, Kopieren, Einfügen, Alles markieren, Tabellenbefehle); Einfügen mit Formatierung aus der Zwischenablage des Systems | umgesetzt (0.4.0) |
| Mobile Geräte: Oberfläche für Touch und schmale Bildschirme (Menüband scrollt, Seite in Seitenbreite, sichere Bereiche bei Notch und Home-Indikator), Dateien über die Dateiauswahl des Systems | vorbereitet (0.4.0; noch nicht auf Geräten erprobt) |

## Noch offen

- Android: PDF-Export und Drucken (über den Druckdienst von Android), Speichern zurück in Dateien
  anderer Apps prüfen; Android und iOS/iPadOS auf Geräten erproben und für die Stores signieren
- PDF: Farbumrechnung CMYK → RGB ohne ICC-Profile (einfache Formel); Layout beim Umwandeln in
  Text (Tabellen und Spalten werden zu Absätzen); Schriften im PDF-Export bettet die Web-Ansicht des
  Systems ein (für PDF/A müssen sie eingebettet sein – unter Windows, macOS und Linux der Fall)
- DOCX/ODT/RTF: Änderungen nachverfolgen und anzeigen im Editor selbst (beim Öffnen gilt der aktuelle
  Stand), Textfelder als eigene verschiebbare Rahmen (ihr Text wird zu Absätzen), Formeln bearbeiten
  (Office-Math- und ODF-Formeln erscheinen nur als Text bzw. werden ausgelassen)
- Textspalten mit unterschiedlichen Breiten werden gespeichert, aber gleich breit angezeigt
- Vorlesen unter Linux ohne Sprachausgabe von WebKitGTK; Diktieren
- Signierte Installationspakete

## Aufbau

- `app/renderer/` – Oberfläche (HTML, CSS, JavaScript-Module): Menüband (`ribbon.js`), Editor
  (`editor.js`, `history.js`, Textmarken in `bookmarks.js`), Seiten und Seitenumbruch (`pages.js`), Formatvorlagen (`styles.js`),
  Rechtschreibung (`spelling.js`) und Grammatik (`grammar.js`), Tabellen, Bilder, Suchen, Dialoge,
  Dateiformate (`formats/`), Übersetzungen (`locales/`, erzeugt). `bridge.js` verbindet die
  Oberfläche mit dem Programm (`window.ws`).
- `src-tauri/` – Programm in Rust: Fenster, Dateizugriff (nur auf ausgewählte Dateien),
  Einstellungen, Rechtschreibung (`spell.rs`, Hunspell-Wörterbücher mit `spellbook`), Schriften,
  Zwischenablage, PDF-Export und Drucken je System (`printing/`), Symbole (`icons/`, erzeugt),
  eigener PDF-Leser und -Editor (`pdf/`, Anbindung an die Oberfläche in `pdfview.rs` und
  `app/renderer/pdf-view.js`).
- `tools/` – Übersetzungstabelle `data.txt` mit `make-locales.js`, Symbol-Vorlagen `icons/icons.py`
  mit `gen_icons.py`, Programmsymbol `app_icons.py`, Wörterbücher `fetch-dictionaries.mjs`,
  PDF-Tabellen `gen_pdf_data.py` (schreibt `src-tauri/src/pdf/data.rs`).
- `test/` – Tests der Oberfläche (`*.test.mjs`) und UI-Test in WebKitGTK (`ui/run.mjs`).

## Lizenz

GNU General Public License, Version 3 oder neuer (siehe `LICENSE`).
