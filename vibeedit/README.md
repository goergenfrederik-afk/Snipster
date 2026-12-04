# Vibeedit

Video-Editor mit **Live-Vorschau**, den du per **Chat** steuerst („Markiere alle Autos in Rot“, „Füge Namen + km/h hinzu“, „Minimap oben links“, „Schwarz-weiß“ …).

## Starten (Mac)
```bash
cd vibeedit
ANTHROPIC_API_KEY=sk-ant-... npm start     # Node >= 18
# dann http://localhost:3000 öffnen (Chrome oder Safari)
```
Video per Drag & Drop laden. Das Video bleibt lokal; nur einige Vorschau-Frames und deine Anweisung gehen an die Claude API (`VIBEEDIT_MODEL` ändert das Modell).

## Was geht
- Ebenen: Text, Highlight (Objekte farbig markieren), Linie/Pfeil, Schweif (optional Farbe nach Tempo), Namens-/Tempo-Labels, Minimap mit Streckenpunkten
- Globale Edits: Farbfilter, Tempo (0.25–4×), Zuschnitt
- Timeline mit Ebenen (Klick = ein/aus, ✕ = löschen), Undo/Redo (⌘Z / ⇧⌘Z), Leertaste = Play/Pause
- Export als Datei (nimmt die Vorschau in Echtzeit auf → das Ergebnis ist exakt das, was du siehst). Tab dabei im Vordergrund lassen.
- „Demo-Ebenen“ zeigt alle Ebenentypen ohne KI.

## Wie es funktioniert
Claude bekommt Frames + das Projekt-JSON und liefert per Tool-Call das neue Projekt (Ebenen mit Keyframe-Tracks); der Browser rendert das live auf ein Canvas.
Tracking ist nur so genau wie die Frames (ca. alle 0,8 s, linear interpoliert).
