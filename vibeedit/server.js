// Vibeedit – lokaler Server. Keine npm-Abhängigkeiten, Node >= 18.
// Dein Video verlässt den Rechner nicht: nur einige Vorschau-Frames + deine Anweisung gehen an die Claude API.
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const MODEL = process.env.VIBEEDIT_MODEL || 'claude-sonnet-5-5';
const API_KEY = process.env.ANTHROPIC_API_KEY || '';
const PUB = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };

const SYSTEM = `Du bist der Editor-Assistent von "Vibeedit", einem Video-Editor mit Live-Vorschau. Der Nutzer beschreibt in normaler Sprache (meist Deutsch), was am Video geändert werden soll. Du bekommst Standbilder des Videos (mit Zeitstempel in Sekunden) und das aktuelle Projekt als JSON. Du antwortest IMMER durch Aufruf des Tools apply_edits (schreibe keinen anderen Text) mit dem KOMPLETTEN neuen Projekt und einer kurzen deutschen Antwort.

KOORDINATEN: Alles ist normalisiert auf das Videobild: x,y,w,h in 0..1, Ursprung oben links, y nach unten. Bei Objekten ist (x,y) die MITTE. Zeiten (t, start, end) sind Sekunden im Originalvideo.

PROJEKT:
{
  "filter": {"brightness":1,"contrast":1,"saturate":1,"blur":0,"grayscale":0,"sepia":0,"hue":0},   // blur in Pixel, hue in Grad
  "speed": 1,                       // Wiedergabegeschwindigkeit 0.25..4
  "trim": {"start":0,"end":null},   // Zuschnitt in Sekunden
  "layers": [ ... ]
}

LAYER-TYPEN (jeder Layer: id, name, type, start, end; start/end = Sichtbarkeit):
- "text": {text, x, y, size (Anteil der Bildhöhe, z.B. 0.04), color, bg (Pillen-Hintergrund oder null), weight, stroke}. Optional "track":[{t,x,y}] zum Bewegen.
- "highlight": markiert Objekte farbig (z.B. "alle Autos rot"). {color:"#ff2d2d", alpha:0.45, shape:"box"|"ellipse"|"outline", objects:[{label?, track:[{t,x,y,w,h}]}]}. Ein Objekt pro Auto/Person.
- "line": Linie/Pfeil. {color, width (Anteil Bildhöhe, z.B. 0.004), arrow:true|false, track:[{t,x1,y1,x2,y2}]} (ein einzelner Keyframe = statisch).
- "trail": Schweif hinter einem Objekt, z.B. Geschwindigkeits-Strich. {color, colorBySpeed:true|false, seconds:1.5, width, objects:[{track:[{t,x,y}]}]}. Bei colorBySpeed: grün=langsam, rot=schnell (relativ zum Track).
- "tag": Namens-Label an einem Objekt. {dx:0.12, dy:-0.03, objects:[{num:"3", label:"VERSTAPPEN", track:[{t,x,y,v?}]}]} v = Tempo in km/h (optional, wird als "242 km/h" angezeigt).
- "minimap": Streckenkarte. {x,y,w,h (links oben, Anteil), title, subtitle, path:[{x,y}...] (Streckenverlauf in 0..1 relativ zur Karte, 20-40 Punkte), closed:true, dots:[{label, color, track:[{t,p}]}]} p=Position entlang der Strecke 0..1.

REGELN:
1. Behalte bestehende Layer, außer der Nutzer will sie ändern/entfernen. Behalte vorhandene ids.
2. Tracking: Schau dir ALLE Frames an und setze pro Objekt mindestens einen Keyframe pro gegebenem Frame-Zeitpunkt, in dem das Objekt sichtbar ist. Zwischen Keyframes wird linear interpoliert. Ein Objekt ist nur von seinem ersten bis letzten Keyframe (+0.25s) sichtbar; ist es zwischendurch weg, nimm zwei getrennte Objekte. Schätze Position und Größe sorgfältig aus den Bildern.
3. Betrifft die Anweisung nur einen Zeitraum, setze start/end passend. Sonst start=0, end=Videolänge.
4. Erfinde nichts, was du nicht siehst (z.B. Namen). Wenn du etwas nicht erkennen kannst, sag es in "message" und mache das Beste daraus.
5. Nutze sinnvolle, gut lesbare Defaults (große Schrift für Hochformat-Videos, Kontrast).
6. "message": 1-3 kurze Sätze auf Deutsch, was du geändert hast.`;

const TOOL = {
  name: 'apply_edits',
  description: 'Wendet Änderungen an: liefert das komplette neue Projekt plus eine kurze Antwort an den Nutzer.',
  input_schema: {
    type: 'object',
    properties: {
      message: { type: 'string', description: 'Kurze deutsche Antwort an den Nutzer' },
      project: {
        type: 'object',
        properties: {
          filter: { type: 'object' },
          speed: { type: 'number' },
          trim: { type: 'object' },
          layers: { type: 'array', items: { type: 'object' } },
        },
        required: ['layers'],
      },
    },
    required: ['message', 'project'],
  },
};

async function chat(body) {
  const { message, history = [], project, frames = [], duration, width, height } = body;
  const content = [];
  for (const f of frames) {
    content.push({ type: 'text', text: `Frame bei t=${Number(f.t).toFixed(2)}s` });
    content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: f.data } });
  }
  content.push({
    type: 'text',
    text: `Videolänge: ${Number(duration).toFixed(2)}s, Format ${width}x${height}.\n\nAktuelles Projekt:\n${JSON.stringify(project)}\n\nAnweisung des Nutzers: ${message}`,
  });
  const messages = [];
  for (const h of history.slice(-6)) messages.push({ role: h.role, content: String(h.text) });
  // Verlauf muss mit user beginnen und abwechseln
  while (messages.length && messages[0].role !== 'user') messages.shift();
  const merged = [];
  for (const m of messages) {
    if (merged.length && merged[merged.length - 1].role === m.role) merged[merged.length - 1].content += '\n' + m.content;
    else merged.push(m);
  }
  if (merged.length && merged[merged.length - 1].role === 'user') merged.pop();
  merged.push({ role: 'user', content });

  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': API_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 16000,
      system: SYSTEM,
      tools: [TOOL],
      tool_choice: { type: 'auto' },
      output_config: { effort: process.env.VIBEEDIT_EFFORT || 'medium' },
      messages: merged,
    }),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data?.error?.message || `API-Fehler ${r.status}`);
  const tu = (data.content || []).find((c) => c.type === 'tool_use');
  if (!tu) throw new Error('Keine Antwort vom Modell erhalten.');
  return tu.input;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > 40e6) { reject(new Error('Anfrage zu groß')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString() || '{}')); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

const json = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };

http.createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url.startsWith('/api/status')) return json(res, 200, { hasKey: !!API_KEY, model: MODEL });
    if (req.method === 'POST' && req.url === '/api/chat') {
      if (!API_KEY) return json(res, 400, { error: 'ANTHROPIC_API_KEY ist nicht gesetzt. Starte den Server mit: ANTHROPIC_API_KEY=sk-ant-... npm start' });
      const out = await chat(await readBody(req));
      return json(res, 200, out);
    }
    if (req.method === 'GET') {
      let p = decodeURIComponent(req.url.split('?')[0]);
      if (p === '/') p = '/index.html';
      const file = path.normalize(path.join(PUB, p));
      if (!file.startsWith(PUB) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
      return fs.createReadStream(file).pipe(res);
    }
    res.writeHead(405); res.end();
  } catch (e) {
    json(res, 500, { error: e.message });
  }
}).listen(PORT, '127.0.0.1', () => {
  console.log(`\n  Vibeedit läuft auf http://localhost:${PORT}  (Modell: ${MODEL})`);
  if (!API_KEY) console.log('  ⚠  ANTHROPIC_API_KEY fehlt – Chat-Bearbeitung ist deaktiviert.\n');
});
