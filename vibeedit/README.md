# 🎬 Vibeedit – Videos bearbeiten, indem du mit Claude oder Codex redest

**Vibecoden ❌ Vibeediten ✅**
Du sagst deiner KI, was am Video passieren soll. Vibeedit zeigt jede Änderung sofort in einer Live-Vorschau an und sagt dir, wie schnell es ging.

> „Markiere alle Autos in Rot, setz Namen und km/h an die vorderen drei und füg oben links eine Minimap hinzu.“

Du brauchst **keinen API-Key**. Vibeedit verbindet sich als MCP-Server mit der **Claude-App**, **Claude Code** oder **Codex (ChatGPT)**. Die KI läuft über dein normales Abo.

---

## Was Vibeedit kann

| | |
|---|---|
| 💬 **Chat im Editor** | Tippen oder 🎙️ sprechen: „Mach Untertitel“, „Unterstreiche das Wort Rauchen“. Claude oder Codex setzt es live um. |
| ⭕ **Fortschrittskreis** | Während die KI arbeitet, zeigt ein Kreis auf dem Video, wie viel Prozent fertig sind und wie lange es dauert. |
| ⚡ **Live-Vorschau** | Jede Änderung ist in ~30–50 ms sichtbar. Die KI meldet dir, wie lange es gedauert hat. |
| ✦ **Effekt-Karten** | Über 50 Karten mit einem Klick: Titel-Animationen, Untertitel-Stile, Sticker, Bauchbinde, Blitz, Schwarzblende, Glitch, VHS, Filmkorn, Kino-Balken, Light Leak, Konfetti, Herzen, Schnee, Regen, Speedlines, Zoom-Puls, Kamera-Wackeln, Looks |
| 🎙️ **Auto-Untertitel** | Aus dem Ton des Videos, Wort für Wort getimt (lokal mit whisper.cpp). Einzelne Wörter hervorheben, unterstreichen, durchstreichen, färben, ändern oder löschen. 6 Stile: TikTok, Box, Karaoke, Wort für Wort, Minimal, Neon |
| ✨ **Quality Booster** | Entrauschen, Schärfen, bessere Farben, Hochskalieren auf 1080p/2K/4K. Mit Vorher/Nachher-Vergleich |
| 🎬 **Animationen** | Text rein: Pop, Hüpfen, Zoom, Unschärfe, Drehen, Schreibmaschine, Glitch, Welle. Raus: Ausblenden, Pop, Zoom … Dazu Leuchten, Farbverlauf, 6 Schriften |
| 🎯 **Analyse-Ebenen** | Markierungen, Spotlight, Verpixeln, Linien/Pfeile, Tempo-Schweif, Namens-/km/h-Labels, Minimap, Fortschrittsbalken, Kamera-Zoom |
| 🎛️ **Auch per Hand** | Ebenen ziehen und skalieren auf der Timeline, Objekte in der Vorschau verschieben, Inspector mit Reglern |
| 👥 **Mehrere KIs** | Claude und Codex können gleichzeitig am selben Video arbeiten. |
| 📤 **Export** | H.264-MP4 mit Originalton (mit ffmpeg), sonst Browser-Aufnahme |
| 🖥️ **Mac-Programm** | `Vibeedit.app` auf dem Schreibtisch: Doppelklick, und der Editor öffnet sich in einem eigenen Fenster. |
| 🔒 **Privat** | Alles läuft auf deinem Mac (`localhost`). Nichts wird hochgeladen außer den Standbildern, die du deiner KI-App selbst zeigst. |

---

## Installation (Mac, 2 Minuten)

1. **Node.js** installieren (falls noch nicht da): <https://nodejs.org> → „LTS“, oder `brew install node`
2. **ffmpeg** (empfohlen, für MP4-Export mit Ton und Quality Booster): `brew install ffmpeg`
   **whisper.cpp** (optional, für Auto-Untertitel): `brew install whisper-cpp`. Das Sprachmodell (~470 MB) lädt Vibeedit beim ersten Mal selbst.
3. Im Terminal:
   ```bash
   cd vibeedit
   npm run setup     # trägt Vibeedit in Claude Desktop, Claude Code und Codex ein + legt Vibeedit.app auf den Schreibtisch
   npm start         # öffnet den Editor im Browser (http://localhost:7337)
   ```
4. **Claude Desktop / Codex einmal neu starten** (⌘Q, dann wieder öffnen).

Fertig. Ab jetzt reicht ein Doppelklick auf **Vibeedit** auf dem Schreibtisch. Oben rechts im Editor siehst du **„● Claude“** bzw. **„● Codex“**, sobald die KI verbunden ist, und **LIVE**, wenn sie auf den Chat hört. Den Verbindungs-Check findest du im Tab **„Verbinden“**.

### Von Hand verbinden (falls `npm run setup` nicht klappt)

Die genauen Befehle mit deinen Pfaden stehen im Editor unter **„KI verbinden“** (mit Kopieren-Knopf).

- **Claude Desktop:** Einstellungen → Entwickler → Konfiguration bearbeiten:
  ```json
  { "mcpServers": { "vibeedit": { "command": "/pfad/zu/node", "args": ["/pfad/zu/vibeedit/mcp.js"] } } }
  ```
- **Claude Code:** `claude mcp add vibeedit -s user -- node /pfad/zu/vibeedit/mcp.js`
- **Codex:** `codex mcp add vibeedit -- node /pfad/zu/vibeedit/mcp.js`

---

## So benutzt du es

### Variante A: Einfach die App öffnen (empfohlen, ab 2.2)

1. Doppelklick auf **Vibeedit** auf dem Schreibtisch.
2. Rechts im **💬 Chat** tippen oder auf 🎙️ drücken und sprechen.
3. Vibeedit startet Claude Code automatisch im Hintergrund, mit deinem Claude-Abo und ohne API-Schlüssel. Du musst Claude nicht extra öffnen. Der Kreis auf dem Video zeigt den Fortschritt, die Antwort steht im Chat mit Zeitangabe.
4. „Stopp“ bricht ab, „Neuer Chat“ fängt ein frisches Gespräch an.
5. Vibeedit arbeitet immer im **Schlau-Modus**: stärkstes Modell, denkt gründlich nach – am besten zum Erkennen und Markieren von Dingen im Video.

Sobald du ein Video öffnest, **schaut Claude es sich automatisch an** (ca. 30–60 s, im Kreis auf dem Video zu sehen) und merkt sich alle Szenen und Elemente mit Farbe und Position. Die Analyse wird pro Video gespeichert. Danach setzt er Wünsche wie *„Mach den Teppich blau“* sofort um, und zwar als echtes Umfärben, bei dem die Struktur des Teppichs erhalten bleibt.

Claude sieht sich bei jedem Auftrag das **ganze Video** an (Werkzeug `watch_video`). Dafür bekommt er in etwa 1 Sekunde Kontaktbögen mit 2 Bildern pro Sekunde, jedes mit Zeitstempel, dazu eine Liste der Szenen. Danach schaut er sich die passenden Stellen genauer an und prüft am Ende sein Ergebnis.

Voraussetzung: Claude Code ist installiert (`npm i -g @anthropic-ai/claude-code`). Einmalig `npm run login` im Vibeedit-Ordner ausführen. Das erzeugt mit `claude setup-token` eine Anmeldung, die ein Jahr gilt und nur auf deinem Mac in `~/.vibeedit/claude-token` liegt. `npm run setup` fragt das beim ersten Mal automatisch ab.

**Sprechen:** Mit `brew install whisper-cpp` erkennt Vibeedit deine Sprache lokal auf dem Mac. Ohne whisper nutzt Chrome seine eigene Spracherkennung. Beim ersten Mal fragt der Mac nach dem Mikrofon. Falls du das abgelehnt hast: Systemeinstellungen → Datenschutz & Sicherheit → Mikrofon → Chrome einschalten.

### Kostenlos mit Gemini statt Claude

Oben im Chat zwischen **✳︎ Claude (Abo)** und **✦ Gemini (gratis)** umschalten. Bei Gemini einmal einen kostenlosen Schlüssel einfügen:
1. [aistudio.google.com/apikey](https://aistudio.google.com/apikey) öffnen und mit dem Google-Konto anmelden. Dann „API-Schlüssel erstellen“ klicken, keine Kreditkarte nötig.
2. Den Schlüssel in Vibeedit einfügen und „Speichern“ klicken. Vibeedit prüft ihn und sucht das beste kostenlose Modell aus.

Gemini nutzt dieselben Werkzeuge wie Claude (Video ansehen, Analyse, Umfärben, Untertitel …). Dein Claude-Kontingent wird dabei nicht angerührt. Das Gratis-Kontingent von Google ist pro Minute und Tag begrenzt. Ist es aufgebraucht, sagt Vibeedit dir das, und du kannst kurz warten oder auf Claude umschalten. Im Gratis-Tarif darf Google Eingaben zur Verbesserung seiner Dienste verwenden. Der Schlüssel liegt nur auf deinem Mac (`~/.vibeedit/gemini-key`).

### Variante A2: Live-Modus über eine offene Claude-App

Wenn Claude Code nicht installiert ist: in Claude Code `/mcp__vibeedit__live` eintippen, oder in der Claude-App bzw. Codex schreiben: *„Starte den Vibeedit Live-Modus“*. Dann hört die offene App auf den Vibeedit-Chat, bis du „Stopp“ schreibst.

Einfache Befehle wie *„Mach Untertitel“*, *„Quality Booster an“*, *„Kino-Look“*, *„Rückgängig“* oder *„Exportieren“* funktionieren auch ohne Live-Modus sofort.

### Variante B: Direkt in Claude oder Codex schreiben

1. Video in den Editor ziehen, **oder** der KI sagen: *„Öffne ~/Movies/rennen.mp4 in Vibeedit“*
2. Sagen, was du willst. Beispiele:
   - *„Mach Untertitel im Karaoke-Stil und unterstreiche das Wort Rauchen“*
   - *„Nimm das Wort ‚ähm‘ überall aus den Untertiteln raus“*
   - *„Markiere alle Autos in Rot“*
   - *„Mach die Qualität besser und exportiere in 4K“*
   - *„Bei jedem Schnitt ein kurzer Blitz und ein Zoom-Puls im Takt“*
   - *„Mach einen Hook-Titel, der reinhüpft, und Konfetti am Ende“*
   - *„Exportiere das Video auf meinen Schreibtisch“*
3. Die KI antwortet z. B.: *„Fertig, Vorschau in 0,04 s aktualisiert, Auftrag gesamt 14,2 s.“*

### Per Klick

**Zeitleiste wie in CapCut:** Den weißen Strich verschiebst du, indem du ihn ziehst oder auf die Zeitskala oben klickst. Ein Klick auf das Video oder eine Ebene wählt sie aus, ohne zu springen. „🗑 Löschen“ oder ⌫ entfernt das Ausgewählte.

Im Tab **„✦ Effekte“** fügt ein Klick auf eine Karte den Effekt an der aktuellen Stelle ein. In den Untertiteln kannst du links im Inspector auf jedes Wort klicken: hervorheben, unterstreichen, durchstreichen, färben, ändern, entfernen.

### Tastenkürzel

| Taste | Aktion |
|---|---|
| Leertaste | Abspielen / Pause |
| ← / → | 1 Frame zurück / vor (mit ⇧: 1 Sekunde) |
| ⌘Z / ⇧⌘Z | Rückgängig / Wiederholen (auch KI-Änderungen) |
| ⌘E | Exportieren |
| ⌫ | Ausgewählte Ebene löschen |
| Esc | Auswahl aufheben |
| M | Aufnahme starten, nochmal M = beenden (oder M gedrückt halten und loslassen). Der Text landet im Eingabefeld. |
| Enter | Text aus dem Eingabefeld abschicken |

---

## Schnell: Aufträge in Sekunden

Beim Laden schaut sich die KI das Video einmal gründlich an und merkt sich, wo jedes Ding in jeder Szene ist (auch wenn es sich bewegt). Danach geht vieles fast sofort:
- **„Mach den Teppich blau“ / „Mach die Flasche rot“** → wird ohne KI-Wartezeit direkt aus der Analyse umgefärbt (unter 1 s).
- **Verpixeln, Kreis um etwas, Schweif, Emoji über dem Kopf, Titel, Looks** → die KI braucht meist nur einen Schritt (ca. 5–10 s).
- Erst wenn etwas nicht in der Analyse steht, schaut sie gründlich nach (dauert länger).

## Automatische Updates

Ab Version 2.6 aktualisiert sich Vibeedit selbst: Beim Start und danach alle 3 Stunden schaut es nach, ob es eine neue Version gibt. Wenn ja, lädt es sie herunter, prüft sie und startet neu. Das passiert nur, wenn gerade keine KI-Antwort und kein Export läuft. Das Fenster lädt danach von allein neu. Die vorige Version liegt zur Sicherheit in `~/.vibeedit/previous-version`.
Abschalten: in `~/.vibeedit/settings.json` den Eintrag `"autoUpdate": false` setzen.

## Wie es funktioniert

```
Claude / Codex  ──MCP (stdio)──▶  mcp.js  ──HTTP──▶  Vibeedit-Server (localhost:7337)  ──Live──▶  Vorschau im Browser
```

- `mcp.js` ist der MCP-Server, den Claude und Codex starten. Er startet den Editor-Server bei Bedarf im Hintergrund.
- `core.js` hält das Projekt (Ebenen, Undo, Autosave in `~/.vibeedit`), stellt die Tools bereit und steuert den Export.
- `public/` enthält den Editor. `render.js` zeichnet Vorschau, Analyse-Frames und Export identisch (WYSIWYG).
- Export: ffmpeg dekodiert das Original, der Browser zeichnet die Effekte darauf und ffmpeg kodiert H.264 mit dem Originalton.

**Tools für die KI:** `vibeedit_status`, `open_video`, `get_frames`, `get_project`, `add_layer`, `update_layer`, `remove_layer`, `set_globals`, `set_project`, `undo`, `redo`, `control_preview`, `export_video`, `export_status`, `auto_captions`, `caption_words`, `wait_for_user_request`, `report_progress`, `reply_to_user`. Dazu der Prompt `live` für den Live-Modus.

### Grenzen

- Die KI sieht Standbilder, hört aber keinen Ton. Gesprochenes erkennt Vibeedit selbst über whisper.cpp (Auto-Untertitel).
- Im Live-Modus fragt die KI-App alle 50 s (Claude Code: alle 4 min) kurz nach neuen Anfragen. Das verbraucht etwas von deinem Abo-Kontingent. Mit „Stopp“ beendest du ihn.
- Der Quality Booster wirkt im MP4-Export in voller Qualität (ffmpeg). Die Vorschau zeigt eine Annäherung.
- Objekt-Positionen schätzt die KI aus den Frames und interpoliert dazwischen. Bei sehr schnellen Szenen hilft: *„Nimm mehr Frames“*.
- Der Editor-Tab muss offen sein, damit die KI Frames sehen und exportieren kann. Er öffnet sich automatisch.

## Probleme?

- **„KI nicht verbunden“:** Claude/Codex nach `npm run setup` komplett neu starten. Im Tab „Verbinden“ siehst du den Status aller Teile.
- **Chat-Nachricht „wartet auf KI“:** Claude Code wurde nicht gefunden. Installieren und mit `claude` einmal anmelden, dann Vibeedit neu öffnen. Oder den Live-Modus (Variante A2) starten.
- **„Claude Code ist nicht angemeldet“ / „OAuth session expired“:** Im Terminal `cd ~/Vibeedit && npm run login`, im Browser bestätigen. Vibeedit übernimmt den Schlüssel selbst, prüft, ob Claude wirklich antwortet, und zeigt sonst den genauen Fehler.
- **Mikrofon geht nicht:** Systemeinstellungen → Datenschutz & Sicherheit → Mikrofon → Chrome einschalten. Außerdem in Chrome links in der Adressleiste das Mikrofon erlauben. Am zuverlässigsten mit `brew install whisper-cpp`.
- **Neue Funktionen fehlen nach dem Update:** Vibeedit ersetzt eine alte, noch laufende Version jetzt automatisch. Falls nicht: Mac neu starten.
- **Desktop-Programm fehlt:** `npm run desktop` im Vibeedit-Ordner.
- **Video spielt nicht:** Der Browser kennt das Format nicht. Als MP4 (H.264) exportieren, z. B. mit QuickTime.
- **Export nur als WebM:** `brew install ffmpeg`, dann den Editor neu starten.
- **Port belegt:** `VIBEEDIT_PORT=7338 npm start`. Den gleichen Wert dann auch in der MCP-Konfiguration als `env` setzen.
