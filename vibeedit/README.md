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

### Variante A: Im Vibeedit-Fenster tippen oder sprechen (Live-Modus)

1. Live-Modus einmal starten:
   - **Claude Code:** `/mcp__vibeedit__live` eintippen
   - **Claude-App:** im Eingabefeld ＋ → Vibeedit → „Live-Modus“, oder schreiben: *„Starte den Vibeedit Live-Modus“*
   - **Codex:** *„Starte den Vibeedit Live-Modus“*
2. Im Vibeedit-Fenster rechts im **💬 Chat** schreiben oder auf 🎙️ drücken und sprechen.
3. Die KI arbeitet, der Kreis auf dem Video zeigt den Fortschritt, die Antwort steht im Chat mit Zeitangabe.
4. Beenden: *„Stopp“* in den Chat schreiben.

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

---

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
- **Chat-Nachricht „wartet auf KI“:** Der Live-Modus läuft nicht. Starte ihn wie oben beschrieben. Die Nachricht wird dann automatisch bearbeitet.
- **Mikrofon geht nicht:** In Chrome oben links in der Adressleiste das Mikrofon erlauben. Alternativ die Mac-Diktierfunktion nutzen (2× Fn).
- **Desktop-Programm fehlt:** `npm run desktop` im Vibeedit-Ordner.
- **Video spielt nicht:** Der Browser kennt das Format nicht. Als MP4 (H.264) exportieren, z. B. mit QuickTime.
- **Export nur als WebM:** `brew install ffmpeg`, dann den Editor neu starten.
- **Port belegt:** `VIBEEDIT_PORT=7338 npm start`. Den gleichen Wert dann auch in der MCP-Konfiguration als `env` setzen.
