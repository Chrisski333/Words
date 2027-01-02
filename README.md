# AUTEVICO Bureau Words 0.5.5

**AUTEVICO Bureau Words** (kurz **Words**) ist die Textverarbeitung von **AUTEVICO Bureau**. Die
Oberfläche ist in HTML und JavaScript geschrieben, das Programm darum herum in Rust mit
[Tauri 2](https://tauri.app). Words läuft unter Windows, macOS und Linux; Android und iOS/iPadOS
werden vorbereitet. Words ist der Nachfolger von WordSpace (Electron) und TextPAD (C++/Qt) und
liest deren Dateien. Lizenz: GNU General Public License v3 oder neuer.

> **Status:** Version 0.5.5 (frühe Entwicklungsversion). Funktionen und Oberfläche entsprechen
> WordSpace 0.3.2; was noch fehlt, steht unter „Noch offen“.

## Starten und bauen

Voraussetzungen: Node.js (aktuelle LTS-Version), Rust (stable, mindestens 1.92) und die
[Voraussetzungen von Tauri](https://tauri.app/start/prerequisites/) für das jeweilige System
(unter Linux u. a. `libwebkit2gtk-4.1-dev` und `libasound2-dev`).

```bash
npm install
npm run dictionaries   # Wörterbücher und Thesauri (einmalig)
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
npx tauri android init && node tools/android-project.mjs && npx tauri android build --apk
npx tauri ios init && npx tauri ios build
```

`tools/android-project.mjs` ergänzt das erzeugte Android-Projekt um die Symbole, das Druck-Plugin
(`src-tauri/android/PrintPlugin.kt`) und – wenn `ANDROID_KEYSTORE_FILE` gesetzt ist – die Signatur
des Release-Builds.

Bei jedem Push baut GitHub Actions die Pakete für Windows, macOS und Linux sowie ein Android-APK
(Debug) und prüft, dass Words für iOS kompiliert (Reiter „Actions“ → Lauf → „Artifacts“). Ein Tag
`v*` hängt die Desktop-Pakete zusätzlich an das Release dieses Tags.

### Signieren

Die Pakete werden signiert, sobald die passenden Geheimnisse im Repository hinterlegt sind
(Settings → Secrets and variables → Actions); ohne sie bleiben sie unsigniert:

| System | Geheimnisse | Ergebnis |
|---|---|---|
| Windows | `WINDOWS_CERTIFICATE` (Code-Signing-Zertifikat als PFX, Base64), `WINDOWS_CERTIFICATE_PASSWORD` | Installer und Programm signiert, mit Zeitstempel |
| macOS | `APPLE_CERTIFICATE` (Developer-ID-Zertifikat als P12, Base64), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`; zum Beglaubigen zusätzlich `APPLE_ID`, `APPLE_PASSWORD` (app-spezifisches Kennwort), `APPLE_TEAM_ID` | App und DMG signiert und beglaubigt (Notarisierung) |
| Android | `ANDROID_KEYSTORE` (Keystore als JKS, Base64), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` | zusätzlich signiertes Release-APK und AAB (für Google Play) |

Base64 erzeugen z. B. mit `base64 -w0 zertifikat.pfx` (Linux) oder `base64 -i zertifikat.p12` (macOS).
Unsignierte Programme: Unter Windows erscheint beim ersten Start die SmartScreen-Warnung („Weitere
Informationen“ → „Trotzdem ausführen“); unter macOS beim ersten Start mit Rechtsklick → „Öffnen“ starten.

Tests:

```bash
npm test               # JavaScript (Dateiformate, Listen, Übersetzungen, …)
npm run test:rust      # Rust (Rechtschreibung, Druckgeometrie, PDF-Seiten, ICC-Profile, Seitenanalyse)
xvfb-run npm run test:ui   # Oberfläche in WebKitGTK (Linux; tauri-driver und WebKitWebDriver nötig)
```

## Symbol und Farben

Das Programmsymbol (weißes „W“ mit Textzeilen auf grünem Verlauf von `#009933` nach `#00CC66`) wird
mit `npm run icons` (`tools/app_icons.py`) für jedes System passend erzeugt: bis 256 px
(Windows mit allen Größen, die Windows bei 100–200 % Skalierung braucht, damit nichts verkleinert wird; macOS 16–64 px, Linux 32/64 px, iOS, ältere Android-Geräte) liegen die sechs
Textzeilen genau auf ganzen Bildpunkten, damit sie einzeln erkennbar bleiben und nicht zu Blöcken
verschwimmen; macOS in der Form ab macOS 11 (mit
Rand und Schatten), Linux mit kleinem Rand, Android als adaptives Symbol mit Hintergrund-,
Vordergrund- und Monochrom-Ebene sowie rundem Symbol, iOS randlos ohne Transparenz. Die
Akzentfarbe der Oberfläche ist das dunklere Grün `#00853a` (ausreichender Kontrast für weiße
Schrift), im dunklen Design `#00cc66`.

## Funktionen (Stand 0.5.5)

| Bereich | Stand |
|---|---|
| Menüband wie in TextPAD: Tabs *Start*, *Einfügen*, *Referenzen*, *Layout*, *Überprüfen*, *Ansicht*; Gruppen mit Namen, große und kleine Schaltflächen, Formatvorlagen-Galerie; Kontext-Tabs *Tabelle* und *Bild*; einklappbar | umgesetzt |
| Datei-Ansicht (Backstage): Neu, Öffnen, Speichern, Speichern unter, PDF-Export, HTML-Export, LaTeX-Export, Drucken, Einstellungen, zuletzt verwendete Dokumente | umgesetzt |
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
| Menüband wie in Word (0.4.1): Schriftart- und Schriftgrößenfeld mit aufklappbarer Liste (alle Größen von 8 bis 72 und alle Schriften, jede in ihrer eigenen Schrift; die lange Schriftliste öffnet sofort, weil nur die sichtbaren Zeilen erzeugt werden; Eingabe springt zum ersten passenden Eintrag); Pfeil an *Unterstreichen* (einfach, doppelt, dick, gepunktet, gestrichelt, gewellt, auch dick; „Weitere Unterstreichungen…“, Farbe der Unterstreichung) und an *Durchstreichen* (einfach, doppelt, dick, Farbe); Unterstreichung und Durchstreichung behalten am selben Text ihre eigene Art; *Hervorheben* mit derselben Farbauswahl wie die Schriftfarbe. *Schriftgrad vergrößern*/*verkleinern* (Strg+Umschalt+> / <) wie in Word: jeder Teil der Markierung springt zur nächsten Größe der Liste (über 72 pt in Zehnerschritten, unter 8 pt in Einerschritten), unterschiedliche Größen bleiben unterschiedlich; *Groß-/Kleinschreibung* (Aa): Satzanfang groß, kleinbuchstaben, GROSSBUCHSTABEN, Jedes Wort Großschreiben, gROSS/kLEIN umkehren, Umschalt+F3 wechselt reihum; *Formatierung löschen* (Strg+Leertaste) entfernt die Zeichenformatierung, Links und Kommentare bleiben. Während Schriftfeld, Menü oder Dialog den Fokus haben, bleibt die Markierung grau sichtbar. Zeichenformate (Größe, Kapitälchen, Farben, Abstand) werden selbst gesetzt und lassen Schriftart und übrige Formatierung des Textes unverändert Unterstreichungsart, doppeltes Durchstreichen und Linienfarbe bleiben in DOCX, ODT und RTF erhalten | umgesetzt (0.4.1; dickes Durchstreichen und die Durchstreichungsfarbe kennt Word nicht) |
| Sortieren wie in Word („Text sortieren“, Start → Absatz und Tabelle → Daten): Einträge der Liste am Cursor (Untereinträge wandern mit), markierte Absätze oder Tabellenzeilen nach einer Spalte (mit oder ohne Überschriftenzeile); als Text (alphabetisch nach der Sprache der Oberfläche, Zahlen in Namen natürlich: „Punkt 2“ vor „Punkt 10“, wahlweise mit Groß-/Kleinschreibung), als Zahl (1.234,5 und 1,234.5) oder als Datum (31.12.2026, 2026-12-31, 12/31/2026); aufsteigend oder absteigend; rückgängig machbar | umgesetzt (0.4.1; Tabellen mit vertikal verbundenen Zellen werden nicht sortiert) |
| Weitere Listenformate wie in Word: 01/001/0001, 1st, Eins, Erste (in allen sieben Sprachen), ①, Chicago-Symbole; Bildaufzählungszeichen, kursive Nummern, „Liste neu beginnen nach“ | umgesetzt (0.3.2; RTF kennt kein Format 001 und speichert es als 01) |
| Tabellen: einfügen (Raster), Zeilen/Spalten einfügen und löschen, Zellen verbinden und teilen, Spaltenbreite, Zeilenhöhe, Zellfarbe, Rahmen, vertikale Ausrichtung, Kopfzeile wiederholen, Export als XLSX, ODS, XLS (Excel 97–2003) und CSV mit Zahlen, verbundenen Zellen, Zellfarben und fetter Kopfzeile | umgesetzt |
| Bilder: einfügen, Größe, drehen, spiegeln, zuschneiden, Textumfluss; Formen (Rechteck, Ellipse, Dreieck, Raute, Stern, Pfeil) als Bild | umgesetzt |
| Links, Inhaltsverzeichnis aus den Überschriften (erneut ausführen aktualisiert es) | umgesetzt |
| Fuß- und Endnoten: einfügen (Strg+Alt+F / Strg+Alt+D), automatische Nummerierung (1, I, a, A oder Symbole), Bearbeiten direkt auf der Seite (Klick auf die Marke; Esc oder Klick auf die Nummer springt zurück); Fußnoten am Ende ihrer Seite, Endnoten nach dem Text – am Bildschirm, im Druck und im PDF gleich | umgesetzt (in `.wsd`/`.txtp`; HTML und Text hängen die Noten an den Text an) |
| Suchen und Ersetzen (Groß-/Kleinschreibung beachten, alle ersetzen) | umgesetzt |
| Seite einrichten: A4, A3, A5, Letter, Legal, individuell; Hoch-/Querformat; Ränder | umgesetzt |
| Rechtschreibprüfung beim Tippen (rot markiert) mit Vorschlägen und „Zum Wörterbuch hinzufügen“ im Kontextmenü; Hunspell-Wörterbücher (in Rust geprüft) für Deutsch (DE, AT, CH), Englisch (US, GB), Französisch, Italienisch, Niederländisch, Portugiesisch (PT, BR) und Spanisch, dazu die Wörterbücher des Systems unter Linux; Sprache je Absatz oder in den Einstellungen | umgesetzt (0.4.0: auf allen Systemen gleich) |
| Literaturverwaltung: Quellen verwalten (Buch, Artikel, Kapitel, Webseite, …), Import/Export BibTeX und RIS, Zitate (Autor–Jahr oder Nummern, mit Seitenangabe; Doppelklick bearbeitet), Literaturverzeichnis; gespeichert in .wsd/.txtp (kompatibel mit TextPAD) | umgesetzt |
| Audio und Video im Dokument (MP3, WAV, OGG, FLAC, M4A, MP4, WebM, …, bis 40 MB): als Bild im Text (Player-Leiste bzw. erstes Videobild), Abspielen per Doppelklick oder „Abspielen“; Einfügen auch durch Ziehen der Datei ins Dokument; gespeichert in .wsd/.txtp (kompatibel mit TextPAD), seit 0.5.5 auch in DOCX (Mediendatei im Paket), ODT (`draw:plugin` wie Writer) und EPUB (`<video>`/`<audio>`) | umgesetzt |
| Audio und Video wie in Word, Writer und Pages (0.5.5): **Onlinevideo** (Einfügen → Audio oder Video → Onlinevideo: Adresse oder Einbettungscode von YouTube, Vimeo, Dailymotion oder einer anderen https-Adresse; gezeichnetes Vorschaubild ohne Netzabruf, Abspielen im Browser, in DOCX als Words Onlinevideo, in ODT/RTF/EPUB/HTML als Verweis, im PDF als Link); **Audio aufnehmen** (Mikrofon, Pegelanzeige, Vorhören; unter Windows, macOS und Linux über das Programm, unter Android und iOS über die Web-Ansicht); neuer Reiter **Wiedergabe** mit *Wiedergabeoptionen* (Anfang und Ende kürzen mit „Aktuelle Position“, Wiederholen: Endlosschleife oder – bei Videos – vor und zurück, Lautstärke, Stumm), *Posterbild* (ein Bild des Videos oder ein Bild aus einer Datei), *Medien ersetzen*, *Medien speichern unter*, *Im Browser öffnen*; alle Optionen bleiben in .wsd/.txtp, DOCX, ODT und EPUB erhalten | umgesetzt (0.5.5) |
| Textspalten (Layout → Spalten): bis zu vier Spalten je Abschnitt, Abstand, Trennlinie, ausgeglichene Spalten am Abschnittsende; für das ganze Dokument, den Abschnitt oder ab einem Absatz (neue Seite); Spalten mit unterschiedlichen Breiten (z. B. „Links“/„Rechts“) werden auch so angezeigt; in der Seitenansicht, beim Drucken und im PDF; gespeichert in .wsd/.txtp (wie TextPAD), DOCX, ODT und RTF (lesen und schreiben) | umgesetzt (in WebKit teilt Words einen Abschnitt seitenweise auf; ein Absatz am Spaltenende rückt dort ganz auf die nächste Seite; 0.4.0: unterschiedliche Breiten) |
| Bilder links/rechts mit Textumfluss sowie hinter oder vor dem Text (mit der Maus verschiebbar); in DOCX, ODT und .wsd/.txtp gespeichert | umgesetzt |
| Grammatikprüfung beim Tippen (blau markiert): doppelte Wörter, mehrere Leerzeichen, Leerzeichen vor bzw. fehlend nach Satzzeichen, Kleinbuchstabe am Satzanfang, Klammern ohne Gegenstück; Korrektur und „Ignorieren“ im Kontextmenü | umgesetzt |
| Vorlesen (Sprachausgabe der Web-Ansicht; unter Linux ohne Stimmen in WebKitGTK über speech-dispatcher, espeak-ng oder espeak), Wörter zählen | umgesetzt (0.4.0: Linux) |
| Diktieren (Überprüfen → Diktieren, Strg+Alt+V) mit der Diktierfunktion des Systems: Windows-Spracheingabe (Windows-Taste+H), Diktieren von macOS, unter Linux nerd-dictation (offline, mit VOSK-Sprachmodell), unter Android und iOS die Mikrofontaste der Bildschirmtastatur | umgesetzt (0.4.0; unter Linux muss nerd-dictation installiert sein) |
| Änderungen nachverfolgen (Überprüfen → Änderungen nachverfolgen): Einfügungen unterstrichen, Löschungen durchgestrichen, mit Autor und Datum; Markup ein-/ausblenden; vorherige/nächste Änderung, annehmen und ablehnen (einzeln oder alle); gespeichert in `.wsd`, DOCX, ODT und RTF (lesen und schreiben) | umgesetzt (0.4.0) |
| Textfelder (Einfügen → Textfeld): eigene Rahmen mit Text, mit der Maus verschieb- und an der Ecke vergrößerbar; links/rechts mit Textumfluss, zwischen den Absätzen, vor oder hinter dem Text; Rahmen- und Füllfarbe; gespeichert in `.wsd`, DOCX (DrawingML, VML beim Lesen), ODT (`draw:frame`, LibreOffice-Formen beim Lesen) und RTF (`\shp`) | umgesetzt (0.4.0) |
| Formeln (Einfügen → Formel, Alt+Plus): Eingabe in einer LaTeX-ähnlichen Schreibweise mit Schaltflächen für Brüche, Wurzeln, Hoch-/Tiefstellung, Summen, Integrale, Klammern, Matrizen, Fallunterscheidungen und griechische Buchstaben; Vorschau; Darstellung als MathML im Text oder auf eigener Zeile; Doppelklick bearbeitet; gespeichert in `.wsd`, DOCX (Office Math), ODT (MathML-Formelobjekte) und RTF (`\mmath`) – lesbar in Word und LibreOffice | umgesetzt (0.4.0) |
| Dateiformate: Words-Dokument `.wsd` (XML, wie WordSpace), TextPAD-Dokument `.txtp` (lesen und schreiben; Teile, die Words noch nicht kennt, bleiben beim Speichern erhalten), HTML, Text (UTF-8/UTF-16, Windows-1252) | umgesetzt |
| Word-Dokumente `.docx` lesen und schreiben: Formatvorlagen (Standard, Überschriften, eigene), Zeichen- und Absatzformat, Listen (auch mehrstufig, mit Startnummer), Tabellen (verbundene Zellen, Breiten, Farben, Rahmen), Bilder, Links, Seitenumbrüche, Fuß- und Endnoten (mit Zahlenformat), Kopf- und Fußzeilen mit Seitenzahlen, Seitenformat und Ränder, Textspalten je Abschnitt, Bilder mit Textumfluss, Kommentare; Textmarken und interne Links, Sprache von Absätzen und Textstellen, Dokumenteigenschaften (Titel, Autor, Thema, Stichwörter); Änderungsverfolgung (Einfügungen und Löschungen mit Autor und Datum), Textfelder als Rahmen, Formeln (Office Math) | umgesetzt (0.4.0: Textmarken, Sprache, Eigenschaften, Änderungsverfolgung, Textfelder, Formeln) |
| OpenDocument-Texte `.odt` lesen und schreiben (LibreOffice, OpenOffice): Formatvorlagen, Zeichen- und Absatzformat, Listen, Tabellen mit verbundenen Zellen, Bilder (auch mit Textumfluss), Links, Seitenumbrüche, Fuß- und Endnoten, Kopf- und Fußzeilen mit Seitenzahlfeldern, Seitenformat, Bereiche mit Textspalten, Kommentare; Textmarken und interne Links, Sprache von Absätzen und Textstellen, Dokumenteigenschaften (Titel, Autor, Thema, Stichwörter); Änderungsverfolgung (Einfügungen und Löschungen mit Autor und Datum), Textfelder als Rahmen, Formeln (MathML-Objekte) | umgesetzt (0.4.0: Textmarken, Sprache, Eigenschaften, Änderungsverfolgung, Textfelder, Formeln) |
| Rich Text Format `.rtf` lesen und schreiben: Formatvorlagen, Zeichen- und Absatzformat, Listen (Listentabellen von Word und ältere `\pn`-Nummerierung), Tabellen mit verbundenen Zellen, Farben und Rahmen, Bilder (PNG/JPEG), Links, Seitenzahlfelder, Fuß- und Endnoten, Kopf- und Fußzeilen, Seitenformat, Textspalten, Kommentare; Zeichensätze und Unicode; Textmarken und interne Links, Sprache von Absätzen und Textstellen, Dokumenteigenschaften (Titel, Autor, Thema, Stichwörter); Änderungsverfolgung (Einfügungen und Löschungen mit Autor und Datum), Textfelder als Rahmen (`\shp`), Formeln (`\mmath`) | umgesetzt (0.4.0: Textmarken, Sprache, Eigenschaften, Änderungsverfolgung, Textfelder; interne Links werden wieder richtig geschrieben) |
| E-Books `.epub` (EPUB 3) lesen und schreiben: beim Schreiben ein Kapitel mit Formatvorlagen als CSS, Bildern, Noten und Inhaltsverzeichnis aus den Überschriften; beim Lesen alle Kapitel in Lesereihenfolge mit Bildern (kopiergeschützte Bücher werden abgelehnt) | umgesetzt |
| Word 97–2003 `.doc` lesen: Text, Überschriften, Zeichenformat (fett, kursiv, unterstrichen, Größe, Schrift, Farbe, Hervorhebung, hoch/tief), Absatzformat, Listen, Tabellen mit verbundenen Zellen, Links, Fuß- und Endnoten, Seiteneinrichtung, Textspalten, Kopf- und Fußzeilen mit Seitenzahlen, eingebettete und umflossene Bilder (PNG, JPEG, BMP); als `.doc` benannte RTF- und DOCX-Dateien werden erkannt | umgesetzt (WMF-/EMF-Grafiken werden übersprungen; gespeichert wird in einem anderen Format) |
| PDF-Export und Drucken: die Seiten erscheinen genau wie in der Seitenansicht, mit Kopf- und Fußzeilen und Noten; Windows über WebView2, macOS und iOS über WebKit (Seiten zusammengefügt), Linux über WebKitGTK; Drucken mit dem Druckdialog des Systems; Android über den Druckdienst des Systems (PDF-Export dort über „Als PDF speichern“ im Druckdialog) | umgesetzt (0.4.0: Android; dort ohne PDF-Versionen und PDF/A) |
| PDF-Export mit Optionen: PDF 1.4, 1.5, 1.6, 1.7 oder 2.0; PDF/A-1a, 1b, 2a, 2b, 2u, 3a, 3b, 3u, 4, 4e, 4f mit XMP-Metadaten, sRGB-Ausgabebedingung (ICC-Profil), Dateikennung und Dokumentinformation; Lesezeichen aus den Überschriften, Links (Webadressen und Sprungziele im Dokument); bei Stufe a Tags (Strukturbaum mit Absätzen, Überschriften, Bildern mit Alternativtext; Kopf- und Fußzeilen als Artefakte) und Sprache; bei PDF/A-3 und 4f das Words-Dokument als eingebettete Quelldatei | umgesetzt (0.4.0; die Schriften bettet die Web-Ansicht des Systems ein) |
| PDF-Dateien öffnen und anzeigen mit eigenem PDF-Leser in Rust (ohne PDFium): PDF 1.0–2.0, Querverweis-Tabellen und -Ströme, Objektströme, Reparatur beschädigter Dateien, Verschlüsselung RC4 und AES (40–256 Bit, Kennwortabfrage), alle Standardfilter (Flate, LZW, ASCII85/Hex, RunLength, CCITT G3/G4, JBIG2, DCT/JPEG, JPEG 2000), Schriften (TrueType, CFF, Type 1, Type 3, CID, eingebettet oder Ersatz vom System), Farbräume (CMYK mit ICC-Profilen der Datei oder der Ausgabebedingung: Matrix/TRC, lut8, lut16, lutAtoB), Muster und Verläufe, Transparenz und Masken, optionale Inhalte, Anmerkungen; Zoom, Seitenbreite, Lesezeichen-Bereich, Links, Text auswählen und kopieren, Suchen | umgesetzt (0.4.0) |
| PDF bearbeiten: Text löschen, Textzeilen ändern, Text hinzufügen (Schrift wird als Teilmenge eingebettet); Hervorheben, Unterstreichen, Durchstreichen, Notizen, Anmerkungen entfernen; Bilder einfügen (PNG/JPEG), verschieben, skalieren und entfernen; Seiten drehen, einfügen, löschen und verschieben; Formulare ausfüllen; Dokumenteigenschaften; Rückgängig/Wiederholen; Speichern als inkrementelle Aktualisierung (Signaturen bleiben gültig) oder neu geschrieben in einer anderen PDF-Version bzw. als PDF/A; PDF/A-Prüfung; Drucken; „Als Text bearbeiten“ wandelt die PDF-Datei in ein Textdokument um (Absätze, Schriften, Einzüge, Bilder; Textspalten werden zu Spaltenabschnitten, Tabellen zu Tabellen) | umgesetzt (0.4.0; Text in Type-3-Schriften und gedrehter Text sind nicht änderbar) |
| Codeansicht für Quelltexte (CSS, JavaScript, PHP, C, C++, C#, Rust, Python, Swift, XML, TeX): feste Schriftbreite, Zeilennummern, Syntaxhervorhebung (hell und dunkel), Einrückung bei Enter, Tab/Umschalt+Tab, Suchen und Ersetzen, Zeile/Spalte, Zeilen und Zeichen in der Statusleiste; Zeilenenden bleiben erhalten | umgesetzt (einfacher Scanner wie in TextPAD, kein vollständiger Parser; HTML-Dateien öffnen als Dokument) |
| Kommentare: zu markiertem Text hinzufügen, im Bereich neben den Seiten bearbeiten, beantworten, als erledigt markieren, löschen, vorheriger/nächster; Name aus den Einstellungen; gespeichert in `.wsd`/`.txtp`, DOCX (mit Antworten und Status), ODT (mit Antworten und Status) und RTF | umgesetzt |
| Dokumenteigenschaften (Datei → Eigenschaften): Titel, Autor, Thema, Stichwörter; gespeichert in `.wsd`, DOCX, ODT und RTF und übernommen in den PDF-Export | umgesetzt (0.4.0) |
| Rückgängig/Wiederholen, Nachfrage beim Schließen ungespeicherter Dokumente, Dateien per Doppelklick, „Öffnen mit“ oder Kommandozeile öffnen (eine Instanz), Fenstergröße und -position bleiben erhalten | umgesetzt |
| Weitere Formatierung wie in Word, LibreOffice Writer und Pages (0.5.1): **Texteffekte** im Schriftart-Dialog – Kontur, Schatten, Relief, Gravur, ausgeblendeter Text, Zeichenrahmen, Betonungszeichen (Punkt, Kreis, Scheibe, Akzent), Text um eine wählbare Punktzahl höher- oder tiefergestellt; **Absatz-Dialog** (Start und Layout → Absatz) mit den Registern *Einzüge und Abstände* (Ausrichtung, Textrichtung links-nach-rechts/rechts-nach-links, Einzüge, erste Zeile/hängend, Abstand vor/nach, Zeilenabstand mehrfach oder genau, Vorschau), *Zeilen- und Seitenumbruch* (Absatzkontrolle, nicht vom nächsten Absatz trennen, Absatz zusammenhalten, Seitenumbruch oberhalb, keine Silbentrennung), *Rahmen und Schattierung* (je Seite Linie, Breite, Farbe, Abstand; Hintergrundfarbe) und *Tabstopps* (links, zentriert, rechts, dezimal; Füllzeichen Punkte, Striche, Linie); Menü *Rahmenlinien*; Tabulatoren springen zu den Tabstopps (sonst alle 1,25 cm); **Formatierungszeichen** ein-/ausblenden (¶, Tabulatoren, ausgeblendeter Text); **Initiale** (Einfügen → Initiale: im Text oder im Rand, 1–10 Zeilen, Abstand); **automatische Silbentrennung** (Layout → Silbentrennung); der Seitenumbruch beachtet „nicht vom nächsten trennen“ (Überschriften immer), „zusammenhalten“ und die Absatzkontrolle; neuer Reiter **Entwurf** mit *Wasserzeichen* (Vorlagen VERTRAULICH, ENTWURF, MUSTER, DRINGEND, NICHT KOPIEREN oder eigener Text mit Schrift, Farbe, diagonal/waagerecht, halbtransparent), *Seitenfarbe* und *Seitenränder* (Linie, Breite, Farbe, Abstand vom Blattrand) – auf dem Bildschirm, beim Drucken und im PDF; alles bleibt in `.wsd`/`.txtp`, DOCX, ODT und RTF erhalten | umgesetzt (0.5.1; Einschränkungen unter „Noch offen“) |
| Kontextmenü der Oberfläche (Ausschneiden, Kopieren, Einfügen, Alles markieren, Tabellenbefehle); Einfügen mit Formatierung aus der Zwischenablage des Systems | umgesetzt (0.4.0) |
| Text mit der Maus verschieben (Drag-and-Drop im Dokument): markierten Text ziehen, eine Linie zeigt die Einfügestelle; mit Strg (oder Alt) gedrückt wird kopiert; ein Klick in die Markierung setzt den Cursor; ein Schritt zum Rückgängigmachen, mit Änderungsverfolgung als Löschung und Einfügung; Text aus anderen Programmen kann ins Dokument gezogen werden; markierter Text lässt sich in andere Programme ziehen (mit Formatierung als HTML und als reiner Text; wie in Word verschoben, mit Strg kopiert) | umgesetzt (0.5.0; in andere Programme 0.5.1) |
| Einfügeoptionen wie in Word: „Ursprüngliche Formatierung beibehalten“, „An Zielformatierung anpassen“ (Schrift, Größe, Farben und Abstände des Ziels; fett, kursiv, Links, Listen und Tabellen bleiben) und „Nur Text übernehmen“ – im Menü unter der Schaltfläche *Einfügen*, als Schaltfläche „(Strg)“ neben dem eingefügten Text (Strg drücken öffnet sie, dann U/A/N bzw. K/M/T) und als Standard für Strg+V wählbar | umgesetzt (0.5.0) |
| Sprache des Textes: die Statusleiste zeigt die Sprache an der Cursorposition bzw. der Markierung („Mehrere Sprachen“, wenn sie gemischt ist; durchgestrichen bei „Nicht prüfen“); ein Klick darauf oder Überprüfen → Sprache öffnet die Auswahl (über 70 Sprachen und Varianten, mit Suche), „Rechtschreibung und Grammatik nicht prüfen“, „Als Standard festlegen“ (Sprache des Dokuments); ein Dokument kann beliebig viele Sprachen enthalten; Rechtschreibung und Thesaurus folgen der Sprache jedes Wortes; gespeichert in `.wsd`/`.txtp`, DOCX (`w:lang`, `w:noProof`), ODT (`fo:language`) und RTF (`\lang`, `\noproof`) | umgesetzt (0.5.0) |
| Thesaurus (Überprüfen → Thesaurus, Umschalt+F7): Bereich rechts mit den Bedeutungen und Synonymen des Wortes am Cursor; Klick auf ein Synonym schlägt es nach, „Einfügen“ ersetzt das Wort (Großschreibung wird übernommen), Zurück-Schaltfläche, Sprachauswahl, alphabetische Liste, wenn das Wort fehlt; gebeugte Formen werden über die Affixregeln des Hunspell-Wörterbuchs auf ihre Grundform zurückgeführt („schnellere“ → „schnell“, „houses“ → „house“; bei mehreren Grundformen alle mit ihren Bedeutungen); im Kontextmenü eines Wortes bis zu sechs Synonyme; Thesauri von LibreOffice (MyThes) für Deutsch, Englisch, Französisch, Italienisch, Spanisch und Portugiesisch (PT, BR), für Niederländisch aus dem Open Dutch WordNet und dem niederländischen Wiktionary (beide CC BY-SA 4.0, umgewandelt von `tools/odwn-thesaurus.mjs` und `tools/wiktionary-thesaurus.mjs`; rund 100 000 Einträge, Bedeutungen mit kurzer Erklärung), dazu die Thesauri des Systems unter Linux | umgesetzt (0.5.0; Grundformen und Niederländisch 0.5.1) |
| Export als HTML (Datei → Als HTML exportieren): eine Webseite in einer Datei, die Browser ohne weitere Dateien anzeigen – Bilder eingebettet, wahlweise Audio und Video (als Player), Kopf- und Fußzeile, Kommentare (als Liste mit Verweisen), Fuß- und Endnoten, Formatvorlagen, Sprache und Dokumenteigenschaften; Breite wie die Seite oder wie das Fenster; das Dokument behält seine Datei und sein Format | umgesetzt (0.5.0) |
| Fuß- und Endnoten wie in Word, Writer und Pages: Dialog „Fuß- und Endnote“ (Verweise → Fußnoten, oder Rechtsklick auf eine Marke) mit Position (Fußnoten am Seitenende oder unterhalb des Textes, Endnoten am Dokument- oder Abschnittsende), Zahlenformat (1, I, i, a, A, Symbole), Beginnen bei, Nummerierung fortlaufend oder je Seite neu, benutzerdefinierte Zeichen (z. B. *, †) und Trennlinie (Länge, Stärke, Farbe); Fußnoten in Endnoten umwandeln und umgekehrt (einzeln oder alle, auch vertauschen), Nächste/Vorherige Fuß- bzw. Endnote, „Notizen anzeigen“; alles in `.wsd`/`.txtp`, DOCX, ODT und RTF gespeichert | umgesetzt (0.5.2; Endnoten am Abschnittsende und Trennlinie in RTF 0.5.3) |
| Listen und Überschriften wie in Word und Writer: Überschriftennummerierung (1 / 1.1, 1. / 1.1., I. / A. / 1., „Kapitel 1“, „Artikel I / Abschnitt 1.01“ oder selbst definiert mit 9 Ebenen; Writers „Kapitelnummerierung“), Überschrift ohne Nummer („Eintrag ohne Nummer“), Listeneintrag nach oben/unten verschieben (Alt+Umschalt+↑/↓), Nummern in Text umwandeln; Nummern auch im Inhaltsverzeichnis, in den PDF-Lesezeichen und im HTML-/EPUB-/Text-Export; gespeichert in `.wsd`/`.txtp`, DOCX (verknüpfte Liste), ODT (`text:outline-style`) und RTF | umgesetzt (0.5.2) |
| Export als LaTeX (Datei → Als LaTeX exportieren): `.tex`-Datei für pdfLaTeX, XeLaTeX und LuaLaTeX oder ZIP-Archiv mit den Bildern (z. B. für Overleaf) – Seitenformat und Ränder, Sprache (babel), Überschriften mit der Nummerierung des Dokuments, Zeichen- und Absatzformat, Listen mit ihren Zahlenformaten, Tabellen mit verbundenen Zellen und Zellfarben, Bilder, Links und Textmarken, Fuß- und Endnoten mit ihren Optionen, Formeln, Textspalten, Textfelder, Initialen, Inhaltsverzeichnis, Kopf- und Fußzeile mit Seitenzahlen, Wasserzeichen, Seitenfarbe und Dokumenteigenschaften; seit 0.5.3 auch Bilder in allen Formaten (umgewandelt in PNG, mit Bildformatvorlage), Textumfluss (`wrapfig`), Beschriftungen und Abbildungsverzeichnisse, Tabstopps (`tabto`), Kommentare am Rand (`marginnote`), Änderungsverfolgung mit Autoren (`changes`), Zeicheneffekte und Schriftarten (XeLaTeX/LuaLaTeX) | umgesetzt (0.5.2; Erweiterungen 0.5.3) |
| Tabellen wie in Word, Writer und Pages (0.5.3): **Tabellenformatvorlagen** (Kontext-Tab *Tabelle* → Tabellenformatvorlagen: Tabellenraster, einfache Tabellen sowie *Hell*, *Liste*, *Gitternetz* und *Dunkel* in sechs Farben, mit Vorschau) und **Optionen** Kopfzeile, Ergebniszeile, gebänderte Zeilen und Spalten, erste und letzte Spalte; **Tabelleneigenschaften** (Ausrichtung links/zentriert/rechts, Einzug, bevorzugte Breite, Zellenbegrenzungen, „Zeilenwechsel auf Seiten zulassen“, Alternativtext/Titel); **AutoAnpassen** (an Inhalt, an Fenster, feste Spaltenbreite), Zeilen und Spalten gleichmäßig verteilen, Tabelle teilen und löschen; Menü **Rahmenlinien** für Zellen (alle, außen, innen, je Seite, keine); **Text in Tabelle** und **Tabelle in Text** umwandeln (Tabstopps, Semikolons, Kommas, Absatzmarken oder eigenes Zeichen); **Formeln** in Zellen wie in Word (`=SUM(ABOVE)`, `AVERAGE`, `MIN`, `MAX`, `COUNT`, `PRODUCT`, `ABS`, `ROUND`, `INT`, Bezüge wie `A1:B3`, LEFT/RIGHT/BELOW, Zahlenformate) mit **Felder aktualisieren** (F9); alles in `.wsd`/`.txtp`, DOCX (Tabellenformat als Zellformat, `w:jc`, `w:tblInd`, `w:tblLayout`, `w:tblCellMar`, `w:tblLook`, `w:tblCaption`, `w:cantSplit`, Formeln als `=`-Felder), ODT und RTF | umgesetzt (0.5.3) |
| Bilder wie in Word, Writer und Pages (0.5.3): Kontext-Tab *Bild* mit **Korrekturen** (Helligkeit, Kontrast, Schärfen und Weichzeichnen), **Farbe** (Graustufen, Sepia, Ausgewaschen, Schwarzweiß, Sättigung, Einfärben), **Transparenz** und **transparente Farbe bestimmen**, **Bild ändern** (Größe und Format bleiben), **Bild zurücksetzen**, **Als Bild speichern**; **Bildformatvorlagen** (Rahmen dünn/einfach/dick/weiß mit Schatten, abgerundete Ecken, weicher Schatten, Oval, Akzentrahmen), **Bildrahmen** (Linie, Breite, Farbe); **Auf Form zuschneiden** (Ellipse, abgerundetes Rechteck, Dreieck, Raute, Sechseck); Dialog **Größe** (Höhe, Breite, Skalierung, Seitenverhältnis sperren, Originalgröße); Textumfluss **oben und unten** und **Position** (links, zentriert, rechts); **Alternativtext** (mit „Als dekorativ markieren“); **Bilder komprimieren** (E-Mail 96, Web 150, Druck 220 ppi, ein Bild oder alle) | umgesetzt (0.5.3) |
| Überarbeitung 0.5.5: **Zeilenabstand „mindestens“** (Absatz-Dialog; DOCX `atLeast`, ODT `line-height-at-least`, RTF `\\sl` ohne `\\slmult`, TextPAD-Mindesthöhe); **Bundsteg** links oder oben (Seite einrichten; DOCX, ODT als `loext:margin-gutter`, RTF `\\gutter`, LaTeX `bindingoffset`); **Textrichtung in Tabellenzellen** (Tabelle → Textrichtung: von oben nach unten, von unten nach oben; DOCX, ODT, RTF); Wasserzeichen jetzt auch in ODT und RTF (dort als WordArt-Form wie in Word), Seitenfarbe aus RTF gelesen, Initiale „im Rand“ bleibt in ODT erhalten, RTF speichert die Tabellenformatvorlage; Thesaurus führt unregelmäßige Formen auf die Grundform zurück (Deutsch: „ging“ → „gehen“, „besser“ → „gut“; Englisch: „went“ → „go“, „children“ → „child“) | umgesetzt (0.5.5) |
| Überarbeitung 0.5.4: **Tabulatoren** – der Cursor bleibt neben und zwischen Tabulatoren sichtbar, die Pfeiltasten überspringen einen Tabulator wie ein Zeichen, beim Tippen vor zentrierten, rechten und dezimalen Tabstopps springt der Text nicht mehr, die Tab-Taste setzt den Cursor hinter den neuen Tabulator; **Markierung** – markierter Text behält seine Farbe (kein Wechsel zwischen Original und Weiß); **Verschieben mit der Maus** – die Einfügelinie folgt der Maus ruckelfrei, am Fensterrand wird automatisch gescrollt, ein kleines Ziehbild statt eines großen Abbilds; **Bildeffekte** (Bild → Bildeffekte): Leuchten in fünf Farben, weiche Kanten, Spiegelung; **künstlerische Effekte** (Weichzeichner, Bleistiftskizze, Mosaik, Tontrennung, Prägung); **Hintergrund entfernen** (einfarbiger Hintergrund wird durchsichtig); Tabellenformatvorlagen in DOCX unter Words Namen (z. B. „Grid Table 4 Accent 6“) und zurückgelesen, auch aus ODT; RTF speichert Tabellentitel und Umfluss/Position von Bildern; LaTeX setzt zentrierte, rechte und dezimale Tabstopps richtig und kurze Absätze neben ein umflossenes Bild | umgesetzt (0.5.4) |
| Beschriftungen und Verzeichnisse (Verweise → Beschriftungen): **Beschriftung einfügen** für Abbildungen, Tabellen und Formeln (Bezeichnung, Nummernformat 1/A/a/I/i, Position über oder unter dem Element, Bezeichnung weglassen) mit automatischer Nummerierung; **Abbildungsverzeichnis** (Abbildungen, Tabellen oder Formeln, mit Seitenzahlen, wird mit F9 aktualisiert); gespeichert als `SEQ`-Felder in DOCX und RTF, als `text:sequence` in ODT | umgesetzt (0.5.3) |
| Mobile Geräte: Oberfläche für Touch und schmale Bildschirme (Menüband scrollt, Seite in Seitenbreite, sichere Bereiche bei Notch und Home-Indikator), Dateien über die Dateiauswahl des Systems | vorbereitet (0.4.0; noch nicht auf Geräten erprobt) |

## Noch offen

- Android und iOS/iPadOS auf Geräten erproben (Drucken, Speichern zurück in Dateien anderer Apps,
  Diktieren über die Bildschirmtastatur) und für die Stores einreichen – die CI baut die Pakete und
  signiert sie, sobald die Schlüssel hinterlegt sind (siehe „Signieren“)
- PDF-Export unter Android nur über „Als PDF speichern“ im Druckdialog (ohne Auswahl der PDF-Version
  und ohne PDF/A)
- PDF: die Schriften im PDF-Export bettet die Web-Ansicht des Systems ein (unter Windows, macOS und
  Linux vollständig, wie für PDF/A nötig); beim Umwandeln in Text sind Absätze ohne Abstand und
  mit voller letzter Zeile nicht zu trennen, Tabellen ohne sichtbare Lücken zwischen den Spalten
  bleiben Absätze
- Diktieren unter Linux nur mit installiertem nerd-dictation (es gibt keine Diktierfunktion des Systems)
- Thesaurus: unregelmäßige Formen werden nur für Deutsch und Englisch über eine eigene Tabelle auf
  die Grundform zurückgeführt; für den niederländischen Thesaurus lädt
  `npm run dictionaries` rund 140 MB Wiktionary-Daten von kaikki.org (ist die Seite nicht erreichbar,
  enthält er nur das Open Dutch WordNet mit rund 29 600 Einträgen)
- Formatierung: das Wasserzeichen steht in ODT nur in eigenen Angaben (Writer zeigt es nicht), eine
  Initiale „im Rand“ zeigt Writer als Initiale im Text; die Kontur zeigt der Bildschirm immer mit
  schwarzer Linie um weiße Buchstaben; der Bundsteg oben steht in ODT im oberen Rand und in RTF in
  einer eigenen Angabe; noch nicht umgesetzt sind u. a. Zeilennummern, gespiegelte Ränder, gedrehter
  Text außerhalb von Tabellenzellen (in LaTeX bleibt Zelltext waagerecht), Bild-Wasserzeichen und
  Effektrahmen (ClipArt-Seitenränder)
- Audio und Video: RTF behält nur Onlinevideos (eingebettete Dateien bleiben dort als Bild), HTML
  und PDF zeigen Onlinevideos als Verweis; ein Onlinevideo wird im Browser abgespielt, nicht im
  Dokument; Aufnehmen braucht unter Linux ALSA (oder PulseAudio/PipeWire mit ALSA-Anbindung);
  „vor und zurück“ spielt Videos rückwärts in Einzelbildern (ruckelt bei großen Videos)
- Noten: Endnoten „am Ende des Abschnitts“ stehen am Ende ihres Spaltenabschnitts (Words kennt keine
  anderen Abschnitte); ODT speichert sie zusätzlich in den Abschnitten mit Spalten
  (`text:notes-configuration`), „unterhalb des Textes“ nur mit einem eigenen Attribut
- LaTeX-Export: Zeicheneffekte werden angenähert (Kontur, Schatten und Relief mit `contour`,
  Betonungszeichen als Unterstreichung); eigene Schriftarten nur mit XeLaTeX/LuaLaTeX und wenn sie
  installiert sind; ein Tabstopp mit Formatierung im Text dahinter wird wie ein linker gesetzt
- Tabellen und Bilder: Writer kennt die Tabellenformatvorlagen nicht (das Aussehen steht in den
  Zellen); RTF speichert Vorlage, Tabellentitel und Bildumfluss nur mit eigenen Angaben, die
  andere Programme übergehen; abgerundete Ecken und ovale Bilder werden in ODT, RTF und LaTeX in das
  Bild gerechnet, Bildeffekte in allen Formaten; „Hintergrund entfernen“ erkennt nur einfarbige
  Hintergründe (keine Motiverkennung wie in Word); 3D-Drehung fehlt
- Ziehen von Text: der automatische UI-Test kann das Ablegen der Web-Ansicht nicht auslösen
  (WebDriver); geprüft werden die Ereignisse einzeln
- Linux-Pakete (DEB, RPM, AppImage) werden nicht signiert

## Aufbau

- `app/renderer/` – Oberfläche (HTML, CSS, JavaScript-Module): Menüband (`ribbon.js`, Auswahlfelder
  für Schriftart und -größe mit virtueller Liste in `combobox.js`), Editor
  (`editor.js`, `history.js`, Textmarken in `bookmarks.js`), Seiten und Seitenumbruch (`pages.js`),
  Textspalten (`columns.js`), Änderungsverfolgung (`revisions.js`), Textfelder (`textboxes.js`),
  Formeln (`math.js`: Schreibweise, MathML, Office Math, RTF), Formatvorlagen (`styles.js`),
  Rechtschreibung (`spelling.js`) und Grammatik (`grammar.js`), Sprache des Textes (`textlang.js`),
  Thesaurus-Bereich (`thesaurus-ui.js`), Audio und Video (`media.js`, Dialoge in `media-ui.js`), Verschieben mit der Maus (`textdrag.js`), Texteffekte,
  Absatzoptionen, Tabstopps und Initialen (`formatting.js`), Tabellen, Bilder, Suchen, Dialoge,
  Dateiformate (`formats/`), Übersetzungen (`locales/`, erzeugt). `bridge.js` verbindet die
  Oberfläche mit dem Programm (`window.ws`).
- `src-tauri/` – Programm in Rust: Fenster, Dateizugriff (nur auf ausgewählte Dateien),
  Einstellungen, Rechtschreibung (`spell.rs`, Hunspell-Wörterbücher mit `spellbook`), Thesaurus
  (`thesaurus.rs`, MyThes-Dateien, auch gzip-komprimiert; Grundformen mit `stem.rs`, unregelmäßige Formen in `irregular.rs`), Schriften,
  Zwischenablage, Vorlesen und Diktieren (`speech.rs`), Audioaufnahme (`recorder.rs` mit `cpal`), PDF-Export und Drucken je System
  (`printing/`; Android mit dem Kotlin-Plugin in `android/`), Symbole (`icons/`, erzeugt),
  eigener PDF-Leser und -Editor (`pdf/`, u. a. ICC-Profile in `icc.rs`, Umwandeln in Text in
  `convert.rs` mit Seitenanalyse in `layout.rs`; Anbindung an die Oberfläche in `pdfview.rs` und
  `app/renderer/pdf-view.js`).
- `tools/` – Übersetzungstabelle `data.txt` mit `make-locales.js`, Symbol-Vorlagen `icons/icons.py`
  mit `gen_icons.py`, Programmsymbol `app_icons.py`, Wörterbücher `fetch-dictionaries.mjs`,
  PDF-Tabellen `gen_pdf_data.py` (schreibt `src-tauri/src/pdf/data.rs`), Android-Projekt
  ergänzen `android-project.mjs`.
- `test/` – Tests der Oberfläche (`*.test.mjs`) und UI-Test in WebKitGTK (`ui/run.mjs`).

## Lizenz

GNU General Public License, Version 3 oder neuer (siehe `LICENSE`).
