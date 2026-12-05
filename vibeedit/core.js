// Vibeedit – lokaler Editor-Server (Zustand, Live-Vorschau, Export, KI-Tools).
// Läuft nur auf 127.0.0.1. Keine npm-Abhängigkeiten.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const M = require('./public/model.js');

const PORT = +process.env.VIBEEDIT_PORT || 7337;
const HOST = '127.0.0.1';
const URL_BASE = `http://localhost:${PORT}`;
const HOME = process.env.VIBEEDIT_HOME || path.join(os.homedir(), '.vibeedit');
const MEDIA = path.join(HOME, 'media');
const SESSION = path.join(HOME, 'session.json');
const PUB = path.join(__dirname, 'public');
const EXPORT_DIR = process.env.VIBEEDIT_EXPORT_DIR || path.join(os.homedir(), process.platform === 'darwin' ? 'Movies' : 'Videos', 'Vibeedit');
const VERSION = require('./package.json').version;

fs.mkdirSync(MEDIA, { recursive: true });

function getToken() {
  const f = path.join(HOME, 'token');
  try { return fs.readFileSync(f, 'utf8').trim(); } catch {}
  const t = crypto.randomBytes(18).toString('hex');
  try { fs.writeFileSync(f, t, { flag: 'wx', mode: 0o600 }); return t; } catch { return fs.readFileSync(f, 'utf8').trim(); }
}

/* ───────────────────────── Schema-Doku für die KI ───────────────────────── */
const SCHEMA = `KOORDINATEN: alles normalisiert auf das Videobild, x/y/w/h in 0..1, Ursprung oben links, y nach unten. Bei Objekten ist (x,y) die MITTE. Zeiten in Sekunden des Originalvideos.
Jede Ebene: {id?, name, type, start, end, visible?, fade? (weiches Ein-/Ausblenden in s, z.B. 0.2; Standard 0 = sofort)}.
Tracks sind Keyframe-Listen [{t, ...}], linear interpoliert. Ein Objekt ist nur zwischen seinem ersten und letzten Keyframe (±0,25 s) sichtbar. Verschwindet ein Objekt zwischendurch, nimm zwei Objekte.

SCHNELL MIT DER ANALYSE: Statt Positionen abzuschreiben, nenne das Objekt aus der Video-Analyse: objects:[{ref:"Ball"}] (Vibeedit setzt track/Umriss für alle Szenen selbst ein; bei shape "poly" den Umriss). Für text/sticker, die einem Objekt folgen: follow:{ref:"Person", anchor:"top"|"center"|"bottom", dx, dy}. Steht das Objekt nicht in der Analyse, gibt es einen Fehler – dann selbst messen.
TYPEN:
- text: {text ("\\n" = Zeilenumbruch), x, y, size (Anteil Bildhöhe, z.B. 0.045), color, bg (Pillen-Hintergrund|null), stroke, weight, font:"sans"|"serif"|"mono"|"rounded"|"impact"|"hand", glow:true|"#farbe", gradient:["#ff5ca8","#7c5cff"], rotate (Grad),
    anim (rein): "pop"|"fade"|"slide"|"bounce"|"zoom"|"blur"|"spin"|"typewriter"|"glitch"|"wave"|"none", out (raus): "fade"|"pop"|"slide"|"zoom"|"blur"|null, track?:[{t,x,y}]}
- captions: Untertitel, aktuelles Wort hervorgehoben. {segments:[{start,end,text, words?:[{start,end}] (Zeit je Wort, optional)}], style:"tiktok"|"box"|"karaoke"|"pop"|"minimal"|"neon", y:0.74, size:0.052, color, highlightColor:"#ffd400", uppercase:true, font}
    Wort-Markierungen im text: *wort* = hervorheben, _wort_ = unterstreichen, ~wort~ = durchstreichen, [#ff0000]wort = eigene Farbe. Für einzelne Wörter am besten das Tool caption_words nutzen.
- highlight: Objekte farbig markieren ODER umfärben. {color:"#ff2d2d", alpha:0.45, shape:"box"|"ellipse"|"outline"|"ring"|"brackets"|"poly", mode?:"tint", feather?:0.006, objects:[{label? (nur wenn der Nutzer eine Beschriftung will – sonst weglassen), track:[{t,x,y,w,h}] ODER bei shape "poly": track:[{t, pts:[[x,y],[x,y],…]}]}]}
    mode:"tint" = echt UMFÄRBEN („mach den Teppich blau“, „Flasche rot“): Farbe wird übernommen, Struktur/Helligkeit des Videos bleibt – sieht aus wie wirklich eingefärbt (alpha 0.85).
    shape:"ring" = leuchtender Kreis UM das Objekt („Kreis um den Ball“), width = Linienstärke (0.005).
    shape:"poly" = genauer Umriss als Polygon (6–16 Punkte, normalisiert) – ideal für Flächen wie Teppich, Boden, Wand, Kleidung. Gleiche Punktzahl in allen Keyframes, dann wird weich interpoliert.
- spotlight: alles abdunkeln außer Objekten. {dim:0.6, shape:"ellipse"|"box", objects:[{track:[{t,x,y,w,h}]}]}
- blur: Bereiche verpixeln/weichzeichnen (Gesichter, Kennzeichen). {mode:"pixelate"|"blur", amount:0.03, objects:[{track:[{t,x,y,w,h}]}]}
- line: Linie/Pfeil, wächst beim Erscheinen. {x1,y1,x2,y2 ODER track:[{t,x1,y1,x2,y2}], color, width:0.005, arrow:true, dash:false}
- trail: Schweif hinter einem Objekt. {color, colorBySpeed:true (grün=langsam, rot=schnell), seconds:1.5, width:0.008, objects:[{track:[{t,x,y}]}]}
- tag: Namens-/Tempo-Label mit Linie zum Objekt. {dx:0.1, dy:-0.03, size:0.016, objects:[{num?, label, color?, track:[{t,x,y,v?}]}]}  (v = km/h)
- minimap: Streckenkarte. {x,y,w,h (oben links, Anteil), title, subtitle, path:[{x,y}] (0..1 innerhalb der Karte, 20–40 Punkte), closed:true, dots:[{label,color,track:[{t,p}]}]}  (p = Position 0..1 entlang der Strecke)
- progress: Fortschrittsbalken. {position:"top"|"bottom", color, height:0.006}
- zoom: Kamerafahrt/Zoom. {track:[{t,x,y,scale}] ODER x,y,scale; fade:0.5 = weiche Ein-/Ausfahrt}
- sticker: Emoji/Sticker. {emoji:"🔥", x, y, size:0.12, anim:"pop"|"bounce"|"zoom"|"spin"|"fade", loop:"float"|"spin"|"bounce"|"pulse"|"shake"|"wiggle"|null, rotate, out?, track?:[{t,x,y}]}
- lowerthird: animierte Bauchbinde (Name/Titel). {title, subtitle, color:"#7c5cff" (Akzent), x:0.06, y:0.8, size:0.034, font}
- effect: Effekt für einen Zeitraum. {kind, intensity:0..1 (Standard 0.6)}. kind:
    "shake" Kamerawackeln · "zoompulse" Zoom im Takt {bpm:120} · "flash" weißer Blitz (kurz, 0.2–0.5 s; color) · "fadeblack" Blende {dir:"dip"|"in"|"out", color}
    "glitch" · "vhs" · "grain" Filmkorn · "letterbox" Kino-Balken {amount:0.12} · "lightleak" · "speedlines" Anime-Linien {x,y}
    "confetti" · "snow" · "rain" · "hearts" {emoji} · "grade" Farblook nur in diesem Zeitraum {look:"bw"|"noir"|"sepia"|"warm"|"cool"|"vivid"|"fade"|"teal"} · "blurfx" Unschärfe
GLOBAL (set_globals): filter {brightness,contrast,saturate (1=normal), blur(px), grayscale, sepia (0..1), hue (Grad), vignette (0..1)}, speed 0.25..4, trim {start,end},
  enhance (Quality Booster): {enabled:true, strength:0..1 (0.6), denoise:true, upscale:null|"1080p"|"1440p"|"4k"} – entrauscht, schärft, verbessert Farben und skaliert beim Export hoch.`;

const INSTRUCTIONS = `Vibeedit ist ein lokaler Video-Editor mit Live-Vorschau im Browser. Du bearbeitest das Video des Nutzers über diese Tools; jede Änderung erscheint sofort in der Vorschau.

GANZES VIDEO: Aufträge gelten IMMER für das ganze Video (0 s bis Ende), nicht nur für die Stelle, an der die Wiedergabe gerade steht – außer der Nutzer nennt ausdrücklich eine Stelle oder Zeit („hier“, „jetzt“, „an dieser Stelle“, „ab Sekunde 10“). Sieh dir dafür Frames über die GESAMTE Länge an (get_frames ohne start/end, count 12–16) und setze Ebenen über alle passenden Szenen; bei wiederkehrenden Objekten/Personen in jeder Szene, in der sie vorkommen.

ABLAUF:
1. vibeedit_status aufrufen. Ist kein Video geladen: open_video mit dem Dateipfad (oder den Nutzer bitten, das Video in die Vorschau zu ziehen).
2. watch_video, um das GANZE Video zu sehen (Kontaktbögen mit 2 Bildern/s + Szenenliste, dauert ~1 s). Dann für präzises Tracking get_frames mit times im relevanten Abschnitt (alle 0,25–0,5 s). Nie aus wenigen Frames schließen, dass etwas nicht vorkommt.
3. Änderungen mit add_layer / update_layer / remove_layer / set_globals machen (kleine, gezielte Änderungen statt alles neu).
4. Mit get_frames(rendered:true) prüfen, ob es gut aussieht, und nachbessern.
5. Auf Wunsch export_video.

UNTERTITEL: „Mach Untertitel“ → auto_captions (erkennt die Sprache aus dem Ton, mit Zeit je Wort). Einzelne Wörter unterstreichen/hervorheben/entfernen/ersetzen → caption_words.
QUALITÄT: „Mach die Qualität besser“ → set_globals({enhance:{enabled:true}}), bei Bedarf upscale.
EFFEKTE & ANIMATIONEN: Ebenen vom Typ effect, sticker, lowerthird und text mit anim/out. Setze Effekte gezielt und professionell ein (z. B. flash 0,3 s auf einen Schnitt, zoompulse im Takt, letterbox + grade für Kino-Look).

LIVE-MODUS (Chat im Editor): Der Nutzer kann im Vibeedit-Fenster tippen oder sprechen. Wenn du den Live-Modus startest (oder der Nutzer darum bittet):
  wait_for_user_request aufrufen → Anfrage bearbeiten → zwischendurch report_progress (Prozent + kurzer Satz) → reply_to_user (kurze Antwort mit Zeitangabe) → SOFORT wieder wait_for_user_request. Beende die Schleife nur, wenn der Nutzer es verlangt.

WICHTIG – GESCHWINDIGKEIT: Jede Tool-Antwort enthält Zeitangaben (⚡ verarbeitet, Vorschau aktualisiert, Gesamtzeit des Auftrags). Sag dem Nutzer nach jeder Bearbeitung kurz, wie schnell es ging, z. B. „Fertig – Vorschau in 0,04 s aktualisiert, Auftrag gesamt 12,3 s“.

Antworte dem Nutzer auf Deutsch, kurz.

${SCHEMA}`;

const LIVE_PROMPT = `Starte den Vibeedit-Live-Modus: Rufe vibeedit_status auf und dann wait_for_user_request. Jede Anfrage, die ich im Vibeedit-Fenster tippe oder spreche, bearbeitest du direkt mit den Vibeedit-Tools (report_progress für den Fortschritt, reply_to_user für die Antwort mit Zeitangabe). Danach sofort wieder wait_for_user_request – so lange, bis ich „Stopp“ sage.`;

/* ───────────────────────── Zustand ───────────────────────── */
const S = {
  project: M.defaultProject(),
  rev: 0,
  undo: [], redo: [],
  video: null, // {path, name, rev, duration, width, height}
  clients: new Map(), // id -> {res, connected}
  agents: new Map(), // name -> {name, lastSeen, taskStart, lastCall, edits}
  activity: [],
  pending: new Map(),
  ackWaiters: [],
  videoWaiters: [],
  jobs: new Map(),
  ffmpeg: null,
  stats: { edits: 0, previewMsSum: 0, previewMsN: 0 },
  chat: [], // {id, role:'user'|'ai', text, at, agent?, status?}
  inbox: [], // noch nicht abgeholte Nutzer-Nachrichten
  listeners: [], // wartende KI-Aufrufe (wait_for_user_request)
  job: null, // laufender Auftrag für den Fortschrittskreis
  whisper: null,
  claude: null, // Pfad zur Claude-Code-CLI (eingebaute KI)
  auto: { running: false, session: null, proc: null },
};
let videoRev = 0;

function load() {
  try {
    const d = JSON.parse(fs.readFileSync(SESSION, 'utf8'));
    if (d.video && d.video.path && fs.existsSync(d.video.path)) { S.video = { ...d.video, rev: ++videoRev }; S.project = M.normalize(d.project, d.video.duration); }
  } catch {}
}
let saveTimer;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { fs.writeFileSync(SESSION, JSON.stringify({ project: S.project, video: S.video && { path: S.video.path, name: S.video.name, duration: S.video.duration, width: S.video.width, height: S.video.height } })); } catch {}
  }, 300);
}

function broadcast(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of S.clients.values()) c.res.write(msg);
}
const publicVideo = () => S.video && { name: S.video.name, rev: S.video.rev, size: (() => { try { return fs.statSync(S.video.path).size; } catch { return 0; } })(), duration: S.video.duration, width: S.video.width, height: S.video.height, path: S.video.path };
const agentList = () => [...S.agents.values()].filter((a) => a.name !== 'Du' && Date.now() - a.lastSeen < 45000).map((a) => ({ name: a.name, kind: a.kind, busy: !!a.busy, live: isLive(a) }));
const isLive = (a) => S.listeners.some((l) => l.agent === a.name) || Date.now() - (a.liveAt || 0) < 15 * 60 * 1000 && !a.liveEnded;
const liveInfo = () => ({ auto: autoName(), provider: provider(), geminiKey: !!geminiKey(), geminiModel: settings.geminiModel || null, aiMode: aiMode(), analyzing: !!S.analyzing, analyzed: !!S.analysis, autoBusy: S.auto.running, listening: [...new Set(S.listeners.map((l) => l.agent))], live: [...S.agents.values()].filter((a) => a.name !== 'Du' && Date.now() - a.lastSeen < 45000 && isLive(a)).map((a) => a.name), queued: S.inbox.length });
function fullState() {
  return { project: S.project, rev: S.rev, video: publicVideo(), canUndo: S.undo.length > 0, canRedo: S.redo.length > 0, agents: agentList(), activity: S.activity.slice(-60), chat: S.chat.slice(-80), live: liveInfo(), job: S.job && jobOut(), whisper: !!S.whisper, ffmpeg: !!S.ffmpeg, stats: statsOut(), exportDir: EXPORT_DIR, version: VERSION, setup: { node: process.execPath, mcp: path.join(__dirname, 'mcp.js'), dir: __dirname, platform: process.platform } };
}
const statsOut = () => ({ edits: S.stats.edits, avgPreviewMs: S.stats.previewMsN ? Math.round(S.stats.previewMsSum / S.stats.previewMsN) : null });

function activity(entry) {
  const prev = entry.id && S.activity.find((a) => a.id === entry.id);
  if (prev) Object.assign(prev, entry); else { entry.id = entry.id || M.uid('a'); entry.at = Date.now(); S.activity.push(entry); if (S.activity.length > 300) S.activity.shift(); }
  broadcast('activity', prev || entry);
  return prev || entry;
}

function commit(project, label, source) {
  S.undo.push(JSON.stringify(S.project)); if (S.undo.length > 100) S.undo.shift();
  S.redo = [];
  S.project = M.normalize(project, S.video && S.video.duration);
  S.rev++;
  save();
  broadcast('project', { project: S.project, rev: S.rev, canUndo: true, canRedo: false, source, label });
  return S.rev;
}
function waitAck(rev, timeout = 2500) {
  if (![...S.clients.values()].some((c) => c.hasVideo)) return Promise.resolve(null);
  const t0 = performance.now();
  return new Promise((resolve) => {
    const w = { rev, resolve: () => resolve(performance.now() - t0) };
    S.ackWaiters.push(w);
    setTimeout(() => { S.ackWaiters = S.ackWaiters.filter((x) => x !== w); resolve(null); }, timeout);
  });
}


/* ───────────────────────── Chat & Fortschritt ───────────────────────── */
const jobOut = () => S.job && { id: S.job.id, agent: S.job.agent, text: S.job.text, percent: Math.round(S.job.percent), message: S.job.message, started: S.job.startedAt, status: S.job.status, ms: S.job.ms, fromChat: !!S.job.fromChat };
function pushChat(m) {
  m.id = m.id || M.uid('m'); m.at = m.at || Date.now();
  S.chat.push(m); if (S.chat.length > 300) S.chat.shift();
  broadcast('chat', m);
  return m;
}
function updateChat(id, patch) { const m = S.chat.find((x) => x.id === id); if (m) { Object.assign(m, patch); broadcast('chat', m); } }
let jobIdle;
function startJob(agent, text, fromChat, msgIds) {
  if (S.job && S.job.status === 'running' && S.job.agent === agent && !fromChat) return S.job;
  S.job = { id: M.uid('j'), agent, text, fromChat, msgIds: msgIds || [], startedAt: Date.now(), t0: performance.now(), percent: fromChat ? 3 : 5, message: fromChat ? 'Anfrage erhalten…' : 'Arbeitet…', status: 'running', reported: false };
  broadcast('job', jobOut());
  return S.job;
}
function bumpJob(agent, message, percent) {
  const j = S.job; if (!j || j.status !== 'running' || j.agent !== agent) return;
  if (percent != null) { j.percent = M.clamp(percent, j.percent, 99); j.reported = true; }
  else if (!j.reported) j.percent = Math.min(90, j.percent + (90 - j.percent) * 0.22);
  if (message) j.message = message;
  broadcast('job', jobOut());
  clearTimeout(jobIdle);
  // Ohne Chat-Auftrag endet der Kreis automatisch, wenn die KI kurz nichts mehr tut
  jobIdle = setTimeout(() => { if (S.job === j && j.status === 'running') endJob(j.fromChat ? null : 'Fertig'); }, j.fromChat ? 180000 : 7000);
}
function endJob(message) {
  const j = S.job; if (!j || j.status !== 'running') return null;
  clearTimeout(jobIdle);
  j.status = 'done'; j.percent = 100; j.ms = performance.now() - j.t0; if (message) j.message = message;
  for (const id of j.msgIds) updateChat(id, { status: 'done' });
  broadcast('job', jobOut());
  return j;
}
function deliverInbox() {
  while (S.inbox.length && S.listeners.length) {
    const l = S.listeners.shift(), msgs = S.inbox.splice(0);
    l.resolve(msgs);
  }
  // Niemand im Live-Modus? Dann übernimmt die eingebaute KI (Claude Code im Hintergrund).
  if (S.inbox.length && !S.listeners.length && autoName() && !S.auto.running) runAuto(S.inbox.splice(0));
  else if (S.analysisPending && !S.inbox.length && !S.listeners.length && autoName() && !S.auto.running) runAnalysis();
  broadcast('live', liveInfo());
}

/* ───────────────────────── Eingebaute KI: Claude Code im Hintergrund ───────────────────────── */
const AGENT_DIR = path.join(HOME, 'agent');
function detectClaude() {
  const h = os.homedir();
  const cands = [process.env.CLAUDE_PATH, path.join(h, '.local/bin/claude'), path.join(h, '.claude/local/claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude', path.join(h, '.npm-global/bin/claude'), path.join(h, '.bun/bin/claude'), path.join(h, 'Library/pnpm/claude'), 'claude'].filter(Boolean);
  const done = (p) => { S.claude = p; broadcast('live', liveInfo()); setTimeout(warmAuto, 500); setTimeout(wantAnalysis, 1500); };
  (function next(i) {
    if (i >= cands.length) {
      // Letzter Versuch: über die Login-Shell suchen (PATH aus ~/.zshrc)
      const sh = process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash';
      return execFile(sh, ['-lic', 'command -v claude'], { timeout: 8000 }, (err, so) => { const p = String(so || '').trim().split('\n').pop(); if (!err && p && p.startsWith('/')) done(p); });
    }
    execFile(cands[i], ['--version'], { timeout: 8000 }, (err, so) => { if (!err && /claude/i.test(String(so))) done(cands[i]); else next(i + 1); });
  })(0);
}
const AUTO_SYS = `Du bist die KI im Video-Editor Vibeedit – ein Profi-Cutter mit scharfem Blick. Der Nutzer schreibt oder spricht im Vibeedit-Fenster; jede Nachricht kommt von dort. Begrüßungen, Smalltalk und reine Fragen beantwortest du sofort und kurz, ohne Tools.

SCHNELLWEG (Ziel: fertig in ~10 s): Beim Laden wurde das Video schon gründlich analysiert – die Analyse (Elemente mit eingemessenem track/polys pro Szene) steht in deinem Verlauf bzw. kommt per video_analysis. Steht das gewünschte Objekt dort drin, setze die Ebene SOFORT mit EINEM add_layer und objects:[{ref:"<Name aus der Analyse>"}] bzw. follow:{ref:…} – Vibeedit setzt die eingemessenen Positionen selbst ein, du schreibst KEINE Koordinaten ab – OHNE watch_video, OHNE get_frames, OHNE Kontrolle. Mehrere Ebenen in einem Auftrag: alle add_layer-Aufrufe gleichzeitig. report_progress nur bei Aufträgen, die länger als 20 s dauern. Einfache Aufträge (Text, Emoji an fester Stelle, Look, Filter, Tempo, Schnitt, Untertitel, Effekte) ebenfalls sofort, ohne Hinsehen und ohne Kontrolle. Den langen Ablauf unten nur, wenn das Objekt NICHT in der Analyse steht oder der Nutzer sagt, dass etwas nicht stimmt. Der SCHNELLWEG hat Vorrang vor dem ABLAUF weiter unten.

GRÜNDLICHER ABLAUF – nur wenn der Schnellweg nicht geht (Objekte/Personen markieren, färben, verfolgen, beschreiben, schneiden, Effekte passend setzen):
1. watch_video aufrufen (ganzes Video, ohne start/end) – einmal pro Video reicht, solange es sich nicht ändert. Damit siehst du ALLE Szenen mit 2 Bildern/s.
2. Gehe ALLE Kontaktbögen durch und finde JEDE Stelle, an der das gesuchte Objekt vorkommt – auch kleine, im Hintergrund, teilweise verdeckt, in der Hand, nur kurz. Behaupte nie, etwas sei nicht im Video, bevor du alle Bögen geprüft hast. Ist das Wort mehrdeutig (z. B. „Flasche“ = jede Flasche, Dose, Becher?), nimm die naheliegendste Deutung und markiere alle Treffer.
3. Für jede Szene mit Treffer: get_frames mit times alle 0,25–0,5 s im Zeitraum dieser Szene (width 640) und schätze Mitte x,y und Größe w,h präzise. Ein Objekt pro Szene/Auftritt (Track endet, wo das Objekt verschwindet oder ein Schnitt kommt).
4. Ebene setzen. „X rot/blau/… machen oder färben“ = highlight mit mode "tint", color (z. B. "#1e5bff" für blau), shape "poly" mit dem Umriss des Objekts (bei kleinen, runden Dingen auch "ellipse"). Großflächiges wie Teppich/Boden/Wand IMMER als "poly" entlang der sichtbaren Kanten. Nur „markieren“ = halbtransparente Box/Ellipse; „umranden“ = shape "outline"; „Kreis um X“/„einkreisen“ = shape "ring" (w/h = Größe des Objekts, der Ring wird automatisch etwas größer). Schnelle Objekte (Ball, Auto, Sportler, Richtungswechsel): Keyframes alle 0,1–0,15 s, besonders an Umkehrpunkten (Aufprall, höchster Punkt). Lieber sichtbar und ungefähr richtig als gar nicht – wenn der Nutzer etwas färben will, färbe es.
5. Kontrolle (nur im gründlichen Ablauf): get_frames rendered:true an 2–3 Zeitpunkten; sitzt etwas daneben, mit update_layer korrigieren.
Aufträge gelten fürs GANZE Video, außer der Nutzer nennt eine Stelle („hier“, „jetzt“, „ab Sekunde 10“).

ANTWORT: Nutze NICHT wait_for_user_request und NICHT reply_to_user – deine Textantwort erscheint automatisch im Chat. Bei längeren Aufträgen report_progress (Prozent). Antworte am Ende kurz auf Deutsch (1–3 Sätze): was du gemacht hast (z. B. „Flasche in 3 Szenen rot markiert: 2–6 s, 11–14 s, 20–24 s“). Nenne KEINE Dauer oder Zeitmessung – Vibeedit zeigt die echte gemessene Zeit selbst unter deiner Antwort an (die Hinweise zur Geschwindigkeit weiter unten gelten hier nicht). Stelle keine Rückfragen, wenn eine sinnvolle Annahme möglich ist.\n\n` + INSTRUCTIONS;
const log = (m) => console.log(`[vibeedit ${new Date().toLocaleString('de-DE')}] ` + m);
const TOKEN_FILE = path.join(HOME, 'claude-token');
const AUTH_HELP = 'Claude Code ist auf diesem Mac nicht (mehr) angemeldet. Einmalig im Terminal eingeben:  cd ~/Vibeedit && npm run login  – danach antwortet Claude hier wieder automatisch.';
const isAuthErr = (t) => /authenticat|oauth|401|log ?in|credential|api key|invalid.*token/i.test(String(t || ''));
const SETTINGS_FILE = path.join(HOME, 'settings.json');
const settings = (() => { try { return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); } catch { return {}; } })();
const aiMode = () => 'smart'; // immer Schlau-Modus (stärkstes Modell)
// Schlau = stärkstes Modell mit mehr Nachdenken; Schnell = flinkes Modell
// Stärkstes Modell zuerst; ist es im Abo nicht enthalten, automatisch das nächste (wird gemerkt, nach 24 h neu probiert)
const MODEL_CHAIN = ['opus', 'sonnet', ''];
const modelIdx = () => { const f = settings.modelFallback; return f && Date.now() - f.at < 24 * 3600e3 ? Math.min(f.idx, MODEL_CHAIN.length - 1) : 0; };
const autoModel = () => process.env.VIBEEDIT_MODEL || MODEL_CHAIN[modelIdx()];
const isModelErr = (t) => /selected model|model.{0,40}(not exist|not found|not available|nicht verfügbar|no access|not have access|not allowed|not supported|unavailable)|(invalid|unknown|unsupported) model|access to (this|the) model|model_not|not_found_error/i.test(String(t || ''));
// Modell nicht verfügbar: aufs nächste umschalten, Prozess neu starten und die Anfrage nochmal schicken
function modelFailed(t, detail) {
  const A = S.auto, i = modelIdx();
  if (!process.env.VIBEEDIT_MODEL && i < MODEL_CHAIN.length - 1 && (t.modelRetries || 0) < 2) {
    t.modelRetries = (t.modelRetries || 0) + 1;
    settings.modelFallback = { idx: i + 1, at: Date.now() }; saveSettings();
    log(`Modell ${MODEL_CHAIN[i] || 'Standard'} nicht verfügbar (${String(detail).slice(0, 160)}) → nehme ${MODEL_CHAIN[i + 1] || 'Standardmodell'}`);
    if (A.proc) { try { A.proc.kill('SIGTERM'); } catch {} A.proc = null; }
    bumpJob(JOB(), 'Wechsle auf ein verfügbares Claude-Modell…');
    return sendTurn(t);
  }
  finishTurn('Claude konnte kein verfügbares Modell nutzen: ' + String(detail).replace(/\s+/g, ' ').slice(0, 220), true);
}
const autoEffort = () => process.env.VIBEEDIT_EFFORT || (aiMode() === 'fast' ? 'low' : 'medium');
function setAiMode(mode) {
  settings.aiMode = mode === 'fast' ? 'fast' : 'smart';
  try { fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2)); } catch {}
  // Läuft gerade nichts: sofort mit neuem Modell neu starten (Gespräch bleibt erhalten), sonst nach der Antwort
  if (S.auto.turn) S.auto.restartAfter = true; else if (S.auto.proc) { try { S.auto.proc.kill('SIGTERM'); } catch {} setTimeout(warmAuto, 600); }
  broadcast('live', liveInfo());
}
// Claude Code läuft dauerhaft im Hintergrund (ein Prozess, Nachrichten per stdin) → kein Kaltstart pro Nachricht.
const JOB = () => (provider() === 'gemini' ? 'Gemini' : 'Claude Code');
function agentProc() {
  const A = S.auto;
  if (A.proc && !A.proc.killed && A.proc.exitCode == null) return A.proc;
  if (!S.claude) return null;
  fs.mkdirSync(AGENT_DIR, { recursive: true });
  const cfg = path.join(AGENT_DIR, 'mcp.json');
  fs.writeFileSync(cfg, JSON.stringify({ mcpServers: { vibeedit: { command: process.execPath, args: [path.join(__dirname, 'mcp.js')], env: { VIBEEDIT_PORT: String(PORT), VIBEEDIT_HOME: HOME } } } }));
  const tools = TOOLS.map((t) => 'mcp__vibeedit__' + t.name).filter((n) => !/wait_for_user_request|reply_to_user/.test(n));
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    ...(autoModel() ? ['--model', autoModel()] : []), '--effort', autoEffort(),
    '--system-prompt', AUTO_SYS, '--tools', '', '--setting-sources', '', '--disable-slash-commands',
    '--strict-mcp-config', '--mcp-config', cfg, ...(A.session ? ['--resume', A.session] : []), '--allowedTools', ...tools];
  const env = { ...process.env, PATH: [path.dirname(process.execPath), path.dirname(S.claude), '/opt/homebrew/bin', '/usr/local/bin', process.env.PATH || '/usr/bin:/bin'].join(':') };
  // Langlebiger Login-Token aus „npm run login“ (claude setup-token) – zuverlässiger als die normale Anmeldung im Hintergrund
  A.withToken = false;
  if (!A.noToken) { try { const tok = fs.readFileSync(TOKEN_FILE, 'utf8').replace(/\s+/g, ''); if (tok) { env.CLAUDE_CODE_OAUTH_TOKEN = tok; A.withToken = true; delete env.ANTHROPIC_API_KEY; delete env.ANTHROPIC_AUTH_TOKEN; } } catch {} }
  else delete env.CLAUDE_CODE_OAUTH_TOKEN;
  const proc = spawn(S.claude, args, { cwd: AGENT_DIR, env, stdio: ['pipe', 'pipe', 'pipe'] });
  A.proc = proc; A.err = ''; A.resumed = !!A.session;
  let out = '';
  proc.stdout.on('data', (d) => {
    out += d; let i;
    while ((i = out.indexOf('\n')) >= 0) {
      const line = out.slice(0, i); out = out.slice(i + 1);
      let ev; try { ev = JSON.parse(line); } catch { continue; }
      if (ev.session_id) A.session = ev.session_id;
      const t = A.turn; if (!t || t.proc !== proc) continue;
      if (ev.type === 'assistant' && ev.message && Array.isArray(ev.message.content)) {
        if (!t.first) { t.first = performance.now(); }
        for (const c of ev.message.content) {
          if (c.type === 'text' && c.text.trim()) { t.lastText = c.text.trim(); bumpJob(JOB(), t.lastText.split('\n')[0].slice(0, 90)); }
          if (c.type === 'tool_use') { t.tools++; bumpJob(JOB(), TOOL_VERB[String(c.name).replace('mcp__vibeedit__', '')] || 'Arbeitet…'); }
        }
      }
      if (ev.type === 'result') {
        const r = ev.result != null ? String(ev.result) : t.lastText;
        if (ev.is_error && isModelErr(r)) { modelFailed(t, r); continue; }
        // Anmeldefehler: verständlich erklären und Prozess beenden, damit der nächste Versuch neue Zugangsdaten liest
        if (ev.is_error && isAuthErr(r)) { try { proc.kill('SIGTERM'); } catch {} authFailed(t, r); }
        else finishTurn(r, !!ev.is_error);
      }
    }
  });
  proc.stderr.on('data', (d) => { A.err += d; if (A.err.length > 20000) A.err = A.err.slice(-10000); });
  proc.stdin.on('error', () => {});
  const gone = () => {
    if (A.proc === proc) A.proc = null;
    const t = A.turn; if (!t || t.proc !== proc) return;
    const e = (A.err || '').trim();
    // Alte Sitzung nicht mehr vorhanden → einmal frisch starten
    if (A.resumed && !t.retried && !t.first && /session|conversation/i.test(e) && /not found|no conversation|invalid/i.test(e)) { A.session = null; t.retried = true; return sendTurn(t); }
    if (t.stopped) return finishTurn('Abgebrochen.', false);
    const tail = e.split('\n').slice(-3).join(' ').slice(0, 300);
    if (isModelErr(e)) return modelFailed(t, tail);
    if (isAuthErr(tail)) return authFailed(t, tail);
    finishTurn( `Claude konnte die Anfrage nicht bearbeiten${tail ? ': ' + tail : '.'}`, true);
  };
  proc.on('error', (e) => { A.err += e.message; gone(); });
  proc.on('close', gone);
  return proc;
}
// Anmeldefehler: einmal mit der anderen Anmeldung probieren (Vibeedit-Schlüssel ↔ normale Claude-Anmeldung), sonst erklären
function authFailed(t, detail) {
  const A = S.auto;
  const hasTok = fs.existsSync(TOKEN_FILE);
  if (!t.authRetried && (A.withToken || hasTok)) { t.authRetried = true; A.noToken = A.withToken; if (A.proc) { try { A.proc.kill('SIGTERM'); } catch {} } return sendTurn(t); }
  A.noToken = false;
  log('Anmeldefehler: ' + String(detail).slice(0, 300));
  finishTurn(AUTH_HELP + '\n\nDetails: ' + String(detail).replace(/\s+/g, ' ').slice(0, 200), true);
}
function sendTurn(t) {
  if (provider() === 'gemini') return geminiRun(t);
  const proc = agentProc();
  if (!proc) return finishTurn('Claude Code wurde nicht gefunden.', true);
  t.proc = proc;
  proc.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: t.prompt }] } }) + '\n');
}
function finishTurn(reply, isErr) {
  const A = S.auto, t = A.turn; if (!t) return;
  A.turn = null; clearTimeout(t.kill);
  if (t.knowsKey && !isErr) A.knows = t.knowsKey;
  const ms = performance.now() - t.t0;
  reply = (reply || t.lastText || '').trim() || (isErr ? 'Fehler.' : 'Fertig.');
  const who = autoName() || 'KI';
  if (t.onResult) { const txt = t.onResult(reply, isErr, ms); if (txt) pushChat({ role: 'ai', agent: who, text: txt, ms, error: isErr || undefined }); }
  else pushChat({ role: 'ai', agent: who, text: reply, ms, error: isErr || undefined });
  endJob(isErr ? 'Fehler' : 'Fertig');
  for (const m of t.msgs) updateChat(m.id, { status: 'done' });
  log(`${autoName() || 'KI'}-Antwort in ${(ms / 1000).toFixed(1)} s (erste Reaktion ${t.first ? ((t.first - t.t0) / 1000).toFixed(1) + ' s' : '–'}, ${t.tools} Tools)`);
  A.running = false;
  S.analyzing = false;
  if (A.restartAfter) { A.restartAfter = false; if (A.proc) { try { A.proc.kill('SIGTERM'); } catch {} } if (!S.inbox.length) setTimeout(warmAuto, 600); }
  deliverInbox();
}
function runAuto(msgs) {
  const text = msgs.map((m) => m.text).join('\n');
  const A = S.auto;
  A.running = true;
  // Nach 3 h Pause neu anfangen: sonst wird der Verlauf immer länger und Claude langsamer
  if (A.lastTurn && Date.now() - A.lastTurn > 3 * 3600e3) { S.gem = null; A.knows = null; }
  if (A.session && A.lastTurn && Date.now() - A.lastTurn > 3 * 3600e3) { A.session = null; A.knows = null; if (A.proc) { try { A.proc.kill('SIGTERM'); } catch {} } }
  A.lastTurn = Date.now();
  for (const m of msgs) updateChat(m.id, { status: 'working', agent: autoName() || 'KI' });
  startJob(JOB(), text.slice(0, 80), true, msgs.map((m) => m.id));
  bumpJob(JOB(), provider() === 'gemini' ? 'Gemini denkt…' : A.proc ? 'Claude denkt…' : 'Claude startet…');
  broadcast('live', liveInfo());
  const prompt = `${text}\n\n(Vibeedit: ${S.video ? 'Video „' + S.video.name + '“, Länge ' + (S.video.duration || 0).toFixed(1) + ' s. Bearbeite das GANZE Video (0–' + (S.video.duration || 0).toFixed(1) + ' s), außer ich nenne eine Stelle. Nur bei „hier/jetzt/an dieser Stelle“ gilt die Wiedergabeposition ' + (S.playhead != null ? S.playhead.toFixed(2) : '0') + ' s.' : 'noch kein Video geladen.'})`;
  const t = { msgs, prompt, t0: performance.now(), first: 0, tools: 0, lastText: '' };
  if (S.notes && S.notes.length) { t.prompt += `\n\n(Zwischendurch passiert: ${S.notes.join(' ')})`; S.notes = []; }
  if (S.analysis && S.analysis.key && A.knows !== S.analysis.key && S.video) {
    t.prompt += `\n\n(Vibeedit-Videoanalyse dieses Videos – eingemessene Positionen (track/polys) direkt übernehmen, siehe SCHNELLWEG):\n${JSON.stringify(S.analysis.data).slice(0, 40000)}`;
    t.knowsKey = S.analysis.key;
  }
  t.kill = setTimeout(() => { t.stopped = true; stopAuto(); }, 15 * 60 * 1000);
  A.turn = t;
  sendTurn(t);
}

/* ───────── Kostenlose Alternative: Google Gemini (eigener Schlüssel, Gratis-Kontingent) ───────── */
const GEMINI_KEY_FILE = path.join(HOME, 'gemini-key');
const GEM_API = process.env.VIBEEDIT_GEMINI_API || 'https://generativelanguage.googleapis.com/v1beta';
const provider = () => (settings.provider === 'gemini' ? 'gemini' : 'claude');
const geminiKey = () => { try { return fs.readFileSync(GEMINI_KEY_FILE, 'utf8').trim() || null; } catch { return null; } };
const autoName = () => (provider() === 'gemini' ? (geminiKey() ? 'Gemini' : null) : (S.claude ? 'Claude' : null));
function saveSettings() { try { fs.mkdirSync(HOME, { recursive: true }); fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2)); } catch {} }
function saveGeminiKey(key) { fs.mkdirSync(HOME, { recursive: true }); fs.writeFileSync(GEMINI_KEY_FILE, key + '\n', { mode: 0o600 }); fs.chmodSync(GEMINI_KEY_FILE, 0o600); }
function setProvider(p) {
  const next = p === 'gemini' ? 'gemini' : 'claude';
  if (next === provider()) { broadcast('live', liveInfo()); return; }
  if (S.auto.turn) stopAuto();
  settings.provider = next; saveSettings();
  S.auto.knows = null; S.gem = null;
  if (next === 'gemini' && S.auto.proc) { try { S.auto.proc.kill('SIGTERM'); } catch {} } // Claude im Hintergrund beenden, spart Kontingent
  if (next === 'claude') setTimeout(warmAuto, 500);
  broadcast('live', liveInfo());
  setTimeout(wantAnalysis, 800);
}
// Eingefügten Schlüssel säubern: Leerzeichen/Zeilenumbrüche, Anführungszeichen, „GEMINI_API_KEY=…“, „export …“, „?key=…“
function cleanGeminiKey(raw) {
  let k = String(raw || '').trim().replace(/^export\s+/i, '');
  const m = k.match(/[?&]key=([^&\s]+)/); if (m) k = decodeURIComponent(m[1]);
  k = k.replace(/^[A-Z_]*(?:API_?KEY|KEY)\s*[=:]\s*/i, '').replace(/\s+/g, '').replace(/^["'`]+|["'`;,]+$/g, '');
  return k;
}
function geminiKeyProblem(k) {
  if (!k) return 'Bitte den Schlüssel einfügen.';
  if (/^sk-ant-/.test(k)) return 'Das ist ein Claude-Schlüssel, kein Gemini-Schlüssel. Den Gemini-Schlüssel gibt es auf aistudio.google.com/apikey.';
  if (/^sk-/.test(k)) return 'Das ist ein OpenAI-Schlüssel, kein Gemini-Schlüssel. Den Gemini-Schlüssel gibt es auf aistudio.google.com/apikey.';
  if (k.length < 20) return 'Der Schlüssel ist zu kurz – wurde er vollständig kopiert? (In AI Studio auf das Kopier-Symbol neben dem Schlüssel klicken.)';
  if (!/^[\x21-\x7e]+$/.test(k)) return 'Der Schlüssel enthält ungültige Zeichen – bitte direkt aus AI Studio kopieren.';
  return null;
}
async function gemFetch(url, body, signal) {
  const key = geminiKey.override || geminiKey();
  // Neuere Google-Schlüssel (z. B. „AQ.…“) gehen je nach Konto nur als Header oder nur als ?key= – beides wird unterstützt
  const viaQuery = (geminiKey.authMode || settings.geminiAuth) === 'query';
  if (viaQuery) url += (url.includes('?') ? '&' : '?') + 'key=' + encodeURIComponent(key);
  const headers = { 'content-type': 'application/json' }; if (!viaQuery) headers['x-goog-api-key'] = key;
  const r = await fetch(url, { method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined, signal });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error((j.error && j.error.message) || 'HTTP ' + r.status); e.status = r.status; e.body = j; throw e; }
  return j;
}
// Bestes kostenloses Modell finden: „Flash“ (schlau + schnell) und „Flash-Lite“ (Schnell-Modus)
async function geminiPickModels(key) {
  geminiKey.override = key;
  try {
    let j, auth = 'header';
    const bad = (e) => e.status === 400 || e.status === 401 || e.status === 403;
    try { geminiKey.authMode = 'header'; j = await gemFetch(`${GEM_API}/models?pageSize=200`); }
    catch (e) {
      if (!bad(e)) throw new Error('Google nicht erreichbar: ' + e.message);
      try { geminiKey.authMode = 'query'; j = await gemFetch(`${GEM_API}/models?pageSize=200`); auth = 'query'; }
      catch (e2) { throw new Error('Google lehnt den Schlüssel ab: ' + e.message + ' – Tipp: In AI Studio (aistudio.google.com/apikey) einen neuen Schlüssel erstellen und mit dem Kopier-Symbol kopieren.'); }
    }
    const ok = (j.models || []).filter((m) => (m.supportedGenerationMethods || []).includes('generateContent')).map((m) => m.name.replace(/^models\//, ''));
    const usable = ok.filter((n) => /^gemini/.test(n) && /flash/.test(n) && !/image|tts|audio|live|embed|thinking|exp|computer|robotics|native/.test(n));
    const ver = (n) => { const m = n.match(/gemini-(\d+(?:\.\d+)?)/); return m ? +m[1] : 0; };
    const rank = (list) => list.sort((a, b) => ver(b) - ver(a) || (/preview/.test(a) ? 1 : 0) - (/preview/.test(b) ? 1 : 0) || a.length - b.length);
    const flash = ok.includes('gemini-flash-latest') ? 'gemini-flash-latest' : rank(usable.filter((n) => !/lite/.test(n)))[0];
    const lite = ok.includes('gemini-flash-lite-latest') ? 'gemini-flash-lite-latest' : rank(usable.filter((n) => /lite/.test(n)))[0] || flash;
    if (!flash) throw new Error('Mit diesem Schlüssel ist kein passendes Gemini-Modell verfügbar.');
    // Kurzer Test, ob der Schlüssel wirklich antworten darf
    try { await gemFetch(`${GEM_API}/models/${flash}:generateContent`, { contents: [{ role: 'user', parts: [{ text: 'Antworte nur mit OK' }] }] }); }
    catch (e) {
      // Überlastet heißt: Schlüssel funktioniert, Google ist nur gerade voll → trotzdem speichern (es gibt Ausweich-Modelle)
      if (!(e.status === 503 || e.status === 500 || /overloaded|high demand/i.test(e.message))) throw new Error(e.status === 429 ? 'Schlüssel ok, aber das Gratis-Kontingent ist gerade aufgebraucht – später nochmal versuchen.' : 'Test-Anfrage fehlgeschlagen: ' + e.message);
    }
    settings.geminiModel = flash; settings.geminiLite = lite; settings.geminiAuth = auth; delete settings.gemNoThink;
    // Ausweich-Modelle, falls das Hauptmodell überlastet oder sein Gratis-Kontingent leer ist
    settings.geminiAlts = [...rank(usable.filter((n) => n !== flash && !/lite/.test(n) && !/latest/.test(n))).slice(0, 2), ...(lite && lite !== flash ? [lite] : [])];
    saveSettings();
    return flash;
  } finally { geminiKey.override = null; geminiKey.authMode = null; }
}
// JSON-Schema der Tools → Gemini-Format (freie Objekte werden als JSON-Text übergeben)
const GEM_SKIP = /^(wait_for_user_request|reply_to_user|set_project)$/;
let gemToolsCache = null;
function gemTools() {
  if (gemToolsCache) return gemToolsCache;
  const jsonArgs = {};
  const conv = (sch, tool, key) => {
    if (!sch || typeof sch !== 'object') return { type: 'STRING' };
    const t = sch.type;
    if (t === 'object') {
      const props = sch.properties || {};
      if (!Object.keys(props).length) { if (key) (jsonArgs[tool] = jsonArgs[tool] || new Set()).add(key); return { type: 'STRING', description: (sch.description ? sch.description + ' ' : '') + '(als JSON-Text, z. B. {"type":"text",…})' }; }
      const o = { type: 'OBJECT', properties: {} };
      for (const [k, v] of Object.entries(props)) o.properties[k] = conv(v, tool, tool && !key ? k : null);
      if (sch.required) o.required = sch.required;
      if (sch.description) o.description = sch.description;
      return o;
    }
    const o = { type: { string: 'STRING', number: 'NUMBER', integer: 'INTEGER', boolean: 'BOOLEAN', array: 'ARRAY' }[t] || 'STRING' };
    if (sch.description) o.description = sch.description;
    if (sch.enum) o.enum = sch.enum.map(String);
    if (t === 'array') o.items = conv(sch.items || { type: 'string' }, tool, null);
    return o;
  };
  const decls = TOOLS.filter((t) => !GEM_SKIP.test(t.name)).map((t) => {
    const params = conv(t.inputSchema || { type: 'object', properties: {} }, t.name, null);
    const d = { name: t.name, description: t.description.slice(0, 1000) };
    if (params.properties && Object.keys(params.properties).length) d.parameters = params;
    return d;
  });
  gemToolsCache = { tools: [{ functionDeclarations: decls }], jsonArgs };
  return gemToolsCache;
}
function gemFixArgs(name, args) {
  const a = { ...(args || {}) }, keys = gemTools().jsonArgs[name];
  const tryJson = (v) => { if (typeof v !== 'string') return v; const x = v.trim(); if (!/^[[{]/.test(x)) return v; try { return JSON.parse(x); } catch { try { return JSON.parse(x.replace(/,\s*([}\]])/g, '$1')); } catch { return v; } } };
  if (keys) for (const k of keys) a[k] = tryJson(a[k]);
  // Listen, deren Einträge als JSON-Text kommen (z. B. Objekte in Arrays)
  for (const k of Object.keys(a)) if (Array.isArray(a[k])) a[k] = a[k].map(tryJson);
  return a;
}
// Rezeptbuch mit fertigen Beispiel-Aufrufen: damit kann auch Gemini jede Funktion sicher bedienen
const GEM_COOKBOOK = `
SO RUFST DU DIE FUNKTIONEN AUF – Parameter layer, patch, filter, enhance, trim usw. sind JSON-Text. Beispiele (Zeiten/Positionen natürlich ans Video anpassen):
• „Mach den Teppich blau“ → watch_video → get_frames {"times":[…]} → add_layer {"layer":"{\"type\":\"highlight\",\"name\":\"Teppich blau\",\"start\":0,\"end\":12.5,\"mode\":\"tint\",\"color\":\"#1e5bff\",\"alpha\":0.85,\"shape\":\"poly\",\"objects\":[{\"label\":\"Teppich\",\"track\":[{\"t\":0,\"pts\":[[0.05,0.62],[0.95,0.6],[1,0.98],[0,0.99]]},{\"t\":12.5,\"pts\":[[0.04,0.63],[0.96,0.61],[1,0.98],[0,0.99]]}]}]}"}
• SCHNELL (Objekt steht in der Video-Analyse): „Flasche rot“ → add_layer {"layer":"{\"type\":\"highlight\",\"mode\":\"tint\",\"color\":\"#ff2020\",\"shape\":\"poly\",\"start\":0,\"end\":<Ende>,\"objects\":[{\"ref\":\"Flasche\"}]}"} – Vibeedit setzt die Positionen selbst ein. Genauso: Verpixeln {"type":"blur","mode":"pixelate","objects":[{"ref":"Nummernschild"}]}, Kreis {"type":"highlight","shape":"ring","objects":[{"ref":"Ball"}]}, Schweif {"type":"trail","objects":[{"ref":"Ball"}]}, Emoji über Kopf {"type":"sticker","emoji":"👋","follow":{"ref":"Person","anchor":"top"}}.
• Nicht in der Analyse: highlight mode tint, shape "ellipse"/"poly", objects:[{track:[{t,x,y,w,h},…]}] mit selbst gemessenen Keyframes alle 0,25–0,5 s.
• „Gesicht verpixeln“ → {"type":"blur","mode":"pixelate","amount":0.03,"start":…,"end":…,"objects":[{"track":[{"t":0,"x":0.5,"y":0.3,"w":0.18,"h":0.24},…]}]}
• Titel → {"type":"text","text":"MEIN TRIP","x":0.5,"y":0.2,"size":0.08,"color":"#ffffff","font":"impact","stroke":true,"anim":"pop","out":"fade","start":0,"end":3}
• Untertitel → auto_captions {} (optional {"style":"tiktok"}); einzelne Wörter → caption_words.
• Emoji → {"type":"sticker","emoji":"🔥","x":0.8,"y":0.2,"size":0.12,"anim":"pop","loop":"float","start":2,"end":5}
• Bauchbinde → {"type":"lowerthird","title":"Max Muster","subtitle":"Koch","start":1,"end":5}
• Effekt → {"type":"effect","kind":"flash","start":4.9,"end":5.2} · Kino-Look → {"type":"effect","kind":"letterbox","amount":0.12,"start":0,"end":<Ende>} plus set_globals {"filter":"{\"contrast\":1.1,\"saturate\":0.9}"}
• Zoom auf etwas → {"type":"zoom","start":3,"end":6,"fade":0.5,"track":[{"t":3,"x":0.6,"y":0.4,"scale":1.6}]}
• Schwarz-weiß / heller / Farben → set_globals {"filter":"{\"grayscale\":1}"} bzw. {"filter":"{\"brightness\":1.15}"}
• Qualität besser → set_globals {"enhance":"{\"enabled\":true,\"strength\":0.6,\"denoise\":true}"}
• Kürzen/Schneiden → set_globals {"trim":"{\"start\":2,\"end\":15}"} · Tempo → set_globals {"speed":1.5}
• Etwas ändern/löschen → get_project (IDs ansehen) → update_layer {"id":"…","patch":"{\"color\":\"#00c853\"}"} / remove_layer {"id":"…"} · Rückgängig → undo
• Exportieren → export_video {} und mit export_status nachsehen.
POSITIONEN: Wenn du Objekte intern als Box [ymin,xmin,ymax,xmax] von 0–1000 erkennst, rechne um: x=(xmin+xmax)/2000, y=(ymin+ymax)/2000, w=(xmax-xmin)/1000, h=(ymax-ymin)/1000.
Mehrere unabhängige Aufrufe darfst du gleichzeitig machen (z. B. mehrere add_layer). Rufe nach jeder Änderung NICHT erneut watch_video auf – die Bögen kennst du schon.
Bevor du fertig bist: get_frames {"times":[…],"rendered":true} an 2–3 Stellen und prüfen, ob es wirklich gut aussieht.`;
const GEM_SYS = () => AUTO_SYS.replace(/mcp__vibeedit__\*/g, 'Vibeedit-Funktionen') + '\n' + GEM_COOKBOOK;
// Schlau: Gemini darf nachdenken (genauer); Schnell: kein Nachdenken (sofort)
function gemGenConfig() {
  const g = { temperature: 0.4 };
  if (!settings.gemNoThink) g.thinkingConfig = aiMode() === 'fast' ? { thinkingBudget: /lite/.test(settings.geminiLite || '') ? 0 : 512 } : { thinkingBudget: -1 };
  return g;
}
// Beim Modellwechsel mitten im Gespräch: Denk-Signaturen des alten Modells neutralisieren (sonst lehnt Gemini den Verlauf ab)
function gemSwitchModel(G) {
  for (const c of G.contents) if (c.role === 'model') c.parts = c.parts.filter((p) => !p.thought).map((p) => (p.functionCall ? { ...p, thoughtSignature: 'skip_thought_signature_validator' } : (({ thoughtSignature, ...rest }) => rest)(p)));
  for (const c of G.contents) if (!c.parts.length) c.parts = [{ text: '…' }];
}
async function geminiRun(t) {
  const A = S.auto, key = geminiKey();
  if (!key) return finishTurn('Für Gemini fehlt noch der kostenlose Schlüssel – im Chat oben auf „Gemini“ klicken und ihn einfügen.', true);
  if (!settings.geminiAlts) { try { await geminiPickModels(key); } catch (e) { log('Gemini-Modellsuche: ' + e.message); } }
  let model = settings.geminiModel;
  if (!model) return finishTurn('Gemini ist noch nicht eingerichtet – Schlüssel bitte nochmal einfügen.', true);
  const G = (S.gem = S.gem || { contents: [] });
  // Bilder aus früheren Runden entfernen (spart viel vom Gratis-Kontingent), Verlauf begrenzen
  for (const c of G.contents) c.parts = c.parts.map((p) => (p.inlineData ? { text: '[Bild aus früherem Schritt]' } : p));
  if (G.contents.length > 60) { let i = G.contents.length - 40; while (i < G.contents.length && !(G.contents[i].role === 'user' && G.contents[i].parts.some((p) => p.text && !p.functionResponse))) i++; G.contents = G.contents.slice(i); }
  G.contents.push({ role: 'user', parts: [{ text: t.prompt }] });
  const { tools } = gemTools();
  t.abort = new AbortController();
  bumpJob(JOB(), 'Gemini denkt…');
  try {
    for (let step = 0; step < 40; step++) {
      if (t.stopped) return finishTurn('Abgebrochen.', false);
      let r;
      for (let attempt = 0; ; attempt++) {
        try { r = await gemFetch(`${GEM_API}/models/${model}:generateContent`, { systemInstruction: { parts: [{ text: GEM_SYS() }] }, contents: G.contents, tools, generationConfig: gemGenConfig() }, t.abort.signal); break; }
        catch (e) {
          if (e.name === 'AbortError' || t.stopped) return finishTurn('Abgebrochen.', false);
          if (e.status === 400 && /thinking/i.test(e.message) && !settings.gemNoThink) { settings.gemNoThink = true; saveSettings(); continue; }
          // Modell gibt es nicht (mehr) / nicht für diesen Schlüssel → einmal das beste verfügbare neu suchen
          if (!t.gemRepick && (e.status === 404 || (/model/i.test(e.message) && /not found|not supported|unavailable|does not exist|no longer/i.test(e.message)))) {
            t.gemRepick = true; bumpJob(JOB(), 'Suche ein verfügbares Gemini-Modell…');
            try { await geminiPickModels(key); model = settings.geminiModel; log('Gemini-Modell gewechselt auf ' + model); continue; } catch (e2) { log('Gemini-Modellsuche: ' + e2.message); }
          }
          // Überlastet („The model is overloaded“) oder Kontingent dieses Modells leer → anderes Gemini-Modell nehmen
          const alts = (settings.geminiAlts || []).filter((m) => m !== model && !(t.triedModels || []).includes(m));
          if ((e.status === 503 || e.status === 500 || e.status === 429 || /overloaded|unavailable|high demand/i.test(e.message)) && alts.length) {
            (t.triedModels = t.triedModels || [model]).push(alts[0]);
            log(`Gemini ${model}: ${e.message.slice(0, 120)} → weiche aus auf ${alts[0]}`);
            model = alts[0]; gemSwitchModel(G); bumpJob(JOB(), `Gemini-Modell ausgelastet – nehme ${model}…`); continue;
          }
          const retry = e.status === 429 || e.status === 500 || e.status === 503;
          const wait = Math.min(30, +(((e.body && e.body.error && e.body.error.details) || []).map((d) => d.retryDelay).find(Boolean) || '').replace('s', '') || (attempt + 1) * 5);
          if (retry && attempt < 2 && wait <= 30) { bumpJob(JOB(), `Gemini-Gratis-Limit – warte ${Math.round(wait)} s…`); await sleep(wait * 1000); continue; }
          if (e.status === 429) return finishTurn('Das kostenlose Gemini-Kontingent ist gerade aufgebraucht. Warte kurz (bzw. bis morgen) oder schalte oben auf Claude um.', true);
          if (e.status === 503 || e.status === 500 || /overloaded|high demand/i.test(e.message)) return finishTurn('Google ist gerade überlastet (alle Gemini-Modelle). Bitte in einer Minute nochmal schicken – oder oben auf Claude umschalten.', true);
          if (e.status === 400 && /API key|API_KEY/i.test(e.message)) return finishTurn('Google lehnt den Gemini-Schlüssel ab – bitte neu einfügen (oben im Chat „Gemini“ → Schlüssel ändern).', true);
          throw e;
        }
      }
      if (!t.first) t.first = performance.now();
      const cand = (r.candidates || [])[0], parts = (cand && cand.content && cand.content.parts) || [];
      if (!parts.length) { const why = (cand && cand.finishReason) || (r.promptFeedback && r.promptFeedback.blockReason) || 'leer'; return finishTurn(`Gemini hat keine Antwort geliefert (${why}). Bitte anders formulieren.`, true); }
      G.contents.push({ role: 'model', parts });
      const txt = parts.filter((p) => p.text && !p.thought).map((p) => p.text).join('').trim();
      if (txt) { t.lastText = txt; bumpJob(JOB(), txt.split('\n')[0].slice(0, 90)); }
      const calls = parts.filter((p) => p.functionCall);
      if (!calls.length) return finishTurn(txt || 'Fertig.', false);
      const resp = [], imgs = [];
      for (const c of calls) {
        const name = c.functionCall.name; t.tools++;
        bumpJob(JOB(), TOOL_VERB[name] || 'Arbeitet…');
        let res;
        try { res = GEM_SKIP.test(name) ? { content: [{ type: 'text', text: 'Diese Funktion ist hier nicht verfügbar.' }] } : await callTool(name, gemFixArgs(name, c.functionCall.args), 'Gemini'); }
        catch (e) { res = { content: [{ type: 'text', text: '❌ ' + e.message }], isError: true }; }
        const texts = (res.content || []).filter((x) => x.type === 'text').map((x) => x.text).join('\n');
        resp.push({ functionResponse: { name, response: { result: texts.slice(0, 30000), isError: !!res.isError } } });
        for (const x of res.content || []) if (x.type === 'image') imgs.push({ inlineData: { mimeType: x.mimeType || 'image/jpeg', data: x.data } });
      }
      G.contents.push({ role: 'user', parts: [...resp, ...(imgs.length ? [{ text: `(${imgs.length} Bild(er) zu den Funktionsergebnissen oben, in derselben Reihenfolge wie die Zeitangaben)` }, ...imgs] : [])] });
    }
    finishTurn(t.lastText || 'Ich habe zu viele Schritte gebraucht – bitte den Auftrag kleiner machen.', !t.lastText);
  } catch (e) {
    if (e.name === 'AbortError' || t.stopped) return finishTurn('Abgebrochen.', false);
    log('Gemini-Fehler: ' + e.message);
    finishTurn('Gemini-Fehler: ' + e.message, true);
  }
}

/* ───────── Automatische Video-Analyse beim Laden ───────── */
const ANALYSIS_DIR = path.join(HOME, 'analysis');
function videoKey() {
  try { const st = fs.statSync(S.video.path); return crypto.createHash('sha1').update(`v2|${S.video.path}|${st.size}|${st.mtimeMs}`).digest('hex').slice(0, 16); } catch { return null; }
}
function wantAnalysis() {
  if (!S.video || !S.video.duration) return;
  const key = videoKey(); if (!key) return;
  if (S.analysis && S.analysis.key === key) return;
  try { S.analysis = { key, data: JSON.parse(fs.readFileSync(path.join(ANALYSIS_DIR, key + '.json'), 'utf8')) }; broadcast('live', liveInfo()); return; } catch {}
  S.analysis = null;
  if (!autoName() || process.env.VIBEEDIT_NO_ANALYSIS) return;
  S.analysisPending = key;
  deliverInbox();
}
const ANALYZE_PROMPT = (v) => `[Automatische Video-Analyse – kein Auftrag vom Nutzer] Neues Video geladen: „${v.name}“, ${(v.duration || 0).toFixed(1)} s, ${v.width}×${v.height}.
Ziel: Später soll JEDER Wunsch („mach X rot“, „verpixel Y“, „Emoji über Z“) in EINEM Schritt ohne erneutes Hinsehen gehen. Dafür misst du jetzt alles genau ein – Zeit spielt hier keine Rolle, der Nutzer wartet nicht. Ändere NICHTS am Video.
1. watch_video (ganzes Video). 2. Für jedes Element, das sich bewegt oder bei dem die Lage unklar ist: get_frames mit times (alle 0,25–0,5 s, bei schnellen Dingen 0,1–0,2 s, width 640) und Position genau messen.
Antworte danach NUR mit einem JSON-Objekt (kein Text davor oder danach):
{"summary":"1–2 Sätze, was passiert","palette":["#hex"],"look":"Licht/Stimmung","scenes":[{"start":0,"end":5.5,"desc":"…","elements":[ELEMENT,…]}]}
ELEMENT = {"name":"Flasche","aliases":["Glasflasche","Bier"],"kind":"objekt|fläche|person|gesicht|kleidung|text|tier|möbel|fahrzeug|schild","color":"grün (#1e7a32)","where":"auf dem Tisch","from":0,"to":5.5,
  "track":[{"t":0,"x":0.30,"y":0.49,"w":0.03,"h":0.12},…]   ← Mitte + Größe (0..1), Keyframes von from bis to; bei Bewegung dicht, bei Stillstand Anfang+Ende
  "polys":[{"t":0,"pts":[[x,y],…]},…]   ← Umriss (6–14 Punkte, eng an der Kante, gleiche Punktzahl in allen Keyframes) für JEDES Element, das man färben könnte (Gegenstände, Möbel, Kleidung, Flächen, Fahrzeuge); bei Bewegung mit denselben Zeitpunkten wie track}
Liste pro Szene wirklich ALLE sichtbaren Elemente – Hintergrund, Boden, Teppich, Wände, Fenster, Möbel, Personen (+ Gesicht, Kopf, Kleidung einzeln), Gegenstände in Händen, Flaschen, Schilder, Nummernschilder, Texte. Koordinaten normalisiert, x/y = Mitte, y nach unten. Zeiten in Sekunden. Ein Element, das in mehreren Szenen vorkommt, steht in jeder Szene mit eigenem track.`;
function runAnalysis() {
  const key = S.analysisPending; S.analysisPending = null;
  if (!key || !S.video || videoKey() !== key) return;
  const A = S.auto; A.running = true; S.analyzing = true;
  startJob(JOB(), 'Video-Analyse', true, []);
  bumpJob(JOB(), `${autoName()} schaut sich dein Video an…`);
  broadcast('live', liveInfo());
  const t = { msgs: [], prompt: ANALYZE_PROMPT(S.video), t0: performance.now(), first: 0, tools: 0, lastText: '', knowsKey: key };
  t.onResult = (reply, isErr, ms) => {
    S.analyzing = false;
    if (isErr) { log('Video-Analyse fehlgeschlagen: ' + reply.slice(0, 200)); return null; }
    let data = null;
    try { data = JSON.parse(reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1)); } catch { data = { summary: reply.slice(0, 2000) }; }
    try { fs.mkdirSync(ANALYSIS_DIR, { recursive: true }); fs.writeFileSync(path.join(ANALYSIS_DIR, key + '.json'), JSON.stringify(data)); } catch {}
    S.analysis = { key, data };
    const names = [...new Set((data.scenes || []).flatMap((sc) => (sc.elements || []).map((e) => e.name)).filter(Boolean))];
    log(`Video-Analyse in ${(ms / 1000).toFixed(1)} s: ${(data.scenes || []).length} Szenen, ${names.length} Elemente`);
    return `🎬 Video angesehen und analysiert (${(ms / 1000).toFixed(0)} s). ${data.summary || ''}${(data.scenes || []).length ? `\n${data.scenes.length} Szene(n) · erkannt u. a.: ${names.slice(0, 14).join(', ')}${names.length > 14 ? ' …' : ''}` : ''}\nSag mir einfach, was ich ändern soll.`;
  };
  t.kill = setTimeout(() => { t.stopped = true; stopAuto(); }, 6 * 60 * 1000);
  A.turn = t; A.lastTurn = Date.now();
  sendTurn(t);
}
// Vorwärmen: Claude schon starten, bevor die erste Nachricht kommt
function warmAuto() { if (provider() === 'claude' && S.claude && !S.auto.proc && !S.listeners.length) { try { agentProc(); } catch {} } }
function stopAuto() { const A = S.auto; if (A.turn) { A.turn.stopped = true; if (A.turn.abort) A.turn.abort.abort(); } if (A.proc) { try { A.proc.kill('SIGTERM'); } catch {} } }
/* ───────── Sofort-Umfärben ohne KI-Wartezeit: „Mach den Teppich blau“ → Daten aus der Analyse ───────── */
const COLORS = { rot: '#ff2020', blau: '#1e5bff', grün: '#1fbf4a', gruen: '#1fbf4a', gelb: '#ffd400', orange: '#ff8a00', lila: '#8a2be2', violett: '#8a2be2', pink: '#ff4fa3', rosa: '#ff8cc6', türkis: '#00c2c7', tuerkis: '#00c2c7', braun: '#7a4a21', gold: '#d4a017', golden: '#d4a017', hellblau: '#5ab4ff', dunkelblau: '#1a2f8a', hellgrün: '#7ddf64', dunkelgrün: '#0f6b2c', dunkelrot: '#8b0000', magenta: '#ff00a0', cyan: '#00e5ff' };
const stem = (w) => w.toLowerCase().replace(/[^a-zäöüß0-9 ]/g, '').trim().replace(/(en|n|e|s)$/, '');
function instantEdit(text) {
  if (!S.video || !S.analysis || !S.analysis.data || !S.analysis.data.scenes) return null;
  const q = String(text).toLowerCase().replace(/[.!?,]+/g, ' ').replace(/\s+/g, ' ').trim();
  const cw = Object.keys(COLORS).join('|');
  const m = q.match(new RegExp(`^(?:bitte |kannst du |kannst du bitte )?(?:mach|mache|färb|färbe|faerbe|mal|male)(?: mal| bitte)? (?:den |die |das |dem |alle |jede |jeden |jedes )?(.+?) (?:in |komplett |ganz )?(${cw})(?: an| ein| um| machen| färben)?(?: bitte)?$`));
  if (!m) return null;
  const want = stem(m[1]), color = COLORS[m[2]];
  if (!want || want.split(' ').length > 3) return null;
  const objects = []; let from = Infinity, to = 0, label = m[1];
  for (const sc of S.analysis.data.scenes) for (const el of sc.elements || []) {
    const names = [el.name, ...(el.aliases || [])].filter(Boolean).map(stem);
    if (!names.some((n) => n === want || n.split(' ').pop() === want)) continue;
    const f = M.num(el.from, sc.start), tt = M.num(el.to, sc.end);
    // Grenzen der Szene: Ebene nur dort sichtbar (sonst blitzt das Objekt nach einem Schnitt kurz an der alten Stelle auf)
    const s0 = Math.max(M.num(sc.start, f), f), s1 = Math.min(M.num(sc.end, tt), tt);
    if (Array.isArray(el.polys) && el.polys.length && el.polys.every((k) => Array.isArray(k.pts) && k.pts.length === el.polys[0].pts.length && k.pts.length >= 3)) objects.push({ shape: 'poly', s0, s1, track: el.polys.map((k) => ({ t: M.num(k.t, f), pts: k.pts })) });
    else if (Array.isArray(el.track) && el.track.length) objects.push({ shape: 'ellipse', s0, s1, track: el.track.map((k) => ({ t: M.num(k.t, f), x: k.x, y: k.y, w: k.w, h: k.h })) });
    else continue;
    from = Math.min(from, f); to = Math.max(to, tt); label = el.name;
  }
  if (!objects.length) return null;
  // Eine Ebene pro Szene (genau auf die Szene begrenzt)
  const multi = objects.length > 1;
  const layers = objects.map((o, k) => ({ type: 'highlight', name: `${label} ${m[2]}${multi ? ` (${k + 1})` : ''}`, mode: 'tint', color, alpha: 0.85, shape: o.shape, start: +o.s0.toFixed(2), end: +Math.min(S.video.duration || o.s1, o.s1).toFixed(2), objects: [{ track: o.track }] }));
  return { layers, label, color: m[2], from, to };
}
// „ref“: Objekte über ihren Namen aus der Video-Analyse einsetzen – die KI muss keine Positionen abschreiben (viel schneller)
function findElements(name) {
  const want = stem(String(name || '')); if (!want || !S.analysis || !S.analysis.data) return [];
  const out = [];
  for (const sc of S.analysis.data.scenes || []) for (const el of sc.elements || []) {
    const names = [el.name, ...(el.aliases || [])].filter(Boolean).map(stem);
    if (names.some((n) => n === want || n.split(' ').pop() === want || n.includes(want))) out.push({ el, sc });
  }
  return out;
}
function resolveRefs(layer) {
  if (!layer || typeof layer !== 'object') return;
  const pick = (el, sc, poly) => {
    const f = M.num(el.from, sc.start), from = Math.max(M.num(sc.start, f), f), to = Math.min(M.num(sc.end, M.num(el.to, sc.end)), M.num(el.to, sc.end));
    if (poly && Array.isArray(el.polys) && el.polys.length) return { from, to, track: el.polys.map((k) => ({ t: M.num(k.t, f), pts: k.pts })) };
    if (Array.isArray(el.track) && el.track.length) return { from, to, track: el.track.map((k) => ({ t: M.num(k.t, f), x: k.x, y: k.y, w: k.w, h: k.h })) };
    return null;
  };
  if (Array.isArray(layer.objects)) {
    const objs = [];
    for (const o of layer.objects) {
      const ref = o && (o.ref || o.element);
      if (!ref || (o.track && o.track.length)) { objs.push(o); continue; }
      const hits = findElements(ref);
      if (!hits.length) throw new Error(`„${ref}“ steht nicht in der Video-Analyse – Positionen bitte selbst mit get_frames messen und track angeben.`);
      for (const { el, sc } of hits) { const r = pick(el, sc, layer.shape === 'poly'); if (r) { const { ref: _r, element: _e, ...rest } = o; objs.push({ ...rest, ...r }); } }
    }
    layer.objects = objs;
    if (layer.shape === 'poly' && objs.some((o) => o.track && o.track[0] && !o.track[0].pts)) layer.shape = 'ellipse';
  }
  // follow: Text/Sticker hängt sich an ein Objekt (z. B. Emoji über dem Kopf)
  if (layer.follow && (layer.follow.ref || typeof layer.follow === 'string') && !(layer.track && layer.track.length)) {
    const fo = typeof layer.follow === 'string' ? { ref: layer.follow } : layer.follow;
    const hits = findElements(fo.ref);
    if (!hits.length) throw new Error(`„${fo.ref}“ steht nicht in der Video-Analyse.`);
    const anchor = fo.anchor || 'top', dx = M.num(fo.dx, 0), dy = M.num(fo.dy, anchor === 'top' ? -0.04 : anchor === 'bottom' ? 0.04 : 0);
    const tr = [];
    for (const { el, sc } of hits) { const r = pick(el, sc, false); if (r) for (const k of r.track) tr.push({ t: k.t, x: k.x + dx, y: (anchor === 'top' ? k.y - (k.h || 0) / 2 : anchor === 'bottom' ? k.y + (k.h || 0) / 2 : k.y) + dy }); }
    tr.sort((a, b) => a.t - b.t);
    if (tr.length) { layer.track = tr; if (layer.start == null) layer.start = tr[0].t; if (layer.end == null) layer.end = tr[tr.length - 1].t; layer.x = tr[0].x; layer.y = tr[0].y; }
    delete layer.follow;
  }
}
function userMessage(text) {
  const ie = !S.auto.turn && !S.inbox.length ? instantEdit(text) : null;
  if (ie) {
    const t0 = performance.now();
    const m = pushChat({ role: 'user', text: String(text).slice(0, 4000), status: 'done' });
    (async () => {
      for (const layer of ie.layers) await callTool('add_layer', { layer }, 'Vibeedit');
      const ms = performance.now() - t0;
      pushChat({ role: 'ai', agent: 'Vibeedit', status: 'done', text: `✅ ${ie.label} ist jetzt ${ie.color} (${ie.from.toFixed(1)}–${ie.to.toFixed(1)} s) – aus der Video-Analyse, ⚡ ${fmtMs(ms)}. Sitzt etwas nicht, sag z. B. „die Flasche passt bei 5 s nicht“.` });
      (S.notes = S.notes || []).push(`${ie.label} wurde (vom Nutzer per Sofort-Befehl) ${ie.color} eingefärbt.`);
      log(`Sofort-Umfärben „${text}“ in ${Math.round(ms)} ms`);
    })().catch((e) => { log('Sofort-Umfärben fehlgeschlagen: ' + e.message); S.inbox.push(m); deliverInbox(); });
    return m;
  }
  const m = pushChat({ role: 'user', text: String(text).slice(0, 4000), status: 'queued' });
  S.inbox.push(m);
  deliverInbox();
  return m;
}

/* ───────────────────────── Video ansehen: Kontaktbögen + Szenen (ffmpeg) ───────────────────────── */
const FONT_CANDS = ['/System/Library/Fonts/Supplemental/Arial.ttf', '/System/Library/Fonts/Supplemental/Arial Bold.ttf', '/Library/Fonts/Arial.ttf', '/System/Library/Fonts/Geneva.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/opentype/inter/Inter-Regular.otf', 'C:/Windows/Fonts/arial.ttf'];
const watchFont = () => FONT_CANDS.find((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } });
async function watchVideo(args = {}) {
  const v = S.video, d = v.duration || 0;
  const s0 = M.clamp(M.num(args.start, 0), 0, d), e0 = M.clamp(M.num(args.end, d), s0, d), span = Math.max(0.1, e0 - s0);
  // Dichte: kurze Videos 2 Bilder/s, lange automatisch weniger (max. ~144 Bilder)
  let fps = args.fps ? M.clamp(+args.fps, 0.1, 6) : span <= 45 ? 2 : span <= 90 ? 1 : 0.5;
  fps = Math.min(fps, 144 / span);
  const portrait = v.height > v.width;
  const cols = portrait ? 6 : 4, rows = portrait ? 2 : 4, per = cols * rows;
  const tw = portrait ? 230 : 384, th = Math.round(tw * (v.height / v.width) / 2) * 2;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vibeedit-watch-'));
  try {
    const font = watchFont();
    const label = font ? `,drawtext=fontfile='${font.replace(/\\/g, '/').replace(/:/g, '\\:')}':text='%{eif\\:t+${s0.toFixed(3)}\\:d}.%{eif\\:mod((t+${s0.toFixed(3)})*10\\,10)\\:d}s':x=5:y=5:fontsize=${portrait ? 20 : 22}:fontcolor=white:box=1:boxcolor=black@0.65:boxborderw=4` : '';
    const grid = `,drawgrid=w=iw/4:h=ih/4:t=1:c=white@0.22`;
    const mk = (withLabel) => ['-hide_banner', '-loglevel', 'error', '-y', '-ss', s0.toFixed(3), '-t', span.toFixed(3), '-i', v.path, '-an', '-vf', `fps=${fps.toFixed(4)},scale=${tw}:${th}${grid}${withLabel ? label : ''},tile=${cols}x${rows}:padding=4:color=white`, '-q:v', '4', path.join(tmp, 'sheet_%03d.jpg')];
    // Szenenwechsel parallel erkennen (showinfo schreibt nach stderr)
    const cuts = [];
    const scenesDone = new Promise((resolve) => {
      const p = spawn(S.ffmpeg, ['-hide_banner', '-ss', s0.toFixed(3), '-t', span.toFixed(3), '-i', v.path, '-an', '-vf', "scale=160:-2,select='gt(scene\\,0.14)',showinfo", '-f', 'null', '-']);
      let buf = ''; p.stderr.on('data', (dd) => { buf += dd; });
      p.on('close', () => { let m; const re = /pts_time:([0-9.]+)/g; while ((m = re.exec(buf))) cuts.push(+m[1] + s0); resolve(); }); p.on('error', resolve);
    });
    let labeled = !!label;
    try { await run(S.ffmpeg, mk(labeled)); } catch (e) { if (!labeled) throw e; labeled = false; await run(S.ffmpeg, mk(false)); }
    await scenesDone;
    const uniq = [...new Set(cuts.map((c) => +c.toFixed(2)))].sort((a, b) => a - b).filter((c, i, a) => c > s0 + 0.2 && c < e0 - 0.2 && (i === 0 || c - a[i - 1] > 0.8));
    const bounds = [s0, ...uniq, e0];
    const sceneList = bounds.slice(0, -1).map((b, i) => `Szene ${i + 1}: ${b.toFixed(2)}–${bounds[i + 1].toFixed(2)} s`);
    const files = fs.readdirSync(tmp).filter((f) => f.endsWith('.jpg')).sort();
    const total = Math.max(1, Math.round(span * fps));
    const sheets = files.map((f, i) => {
      const a = s0 + (i * per) / fps, b = Math.min(e0, s0 + ((i + 1) * per - 1) / fps);
      return { caption: `Kontaktbogen ${i + 1}/${files.length}: ${a.toFixed(1)}–${b.toFixed(1)} s (Leserichtung: links→rechts, dann nächste Zeile; Abstand ${(1 / fps).toFixed(2)} s${labeled ? '; Zeit steht oben links in jedem Bild' : ''})`, data: fs.readFileSync(path.join(tmp, f)).toString('base64') };
    });
    const summary = `🎞️ ${v.name}: ${d.toFixed(2)} s, ${v.width}×${v.height}${portrait ? ' (Hochformat)' : ''}. Angesehen: ${s0.toFixed(1)}–${e0.toFixed(1)} s mit ${fps.toFixed(2)} Bildern/s = ${total} Frames auf ${sheets.length} Kontaktbögen (${cols}×${rows}).\n` +
      `${sceneList.length} Szene(n) erkannt:\n${sceneList.join('\n')}\n` +
      `Feines Raster in jedem Bild = Viertel (0.25/0.5/0.75) für Positionen. Koordinaten normalisiert 0..1 (x nach rechts, y nach unten).\n` +
      `Tipp: Für präzises Tracking danach get_frames mit times im relevanten Abschnitt (z. B. alle 0,25–0,5 s, width 640).`;
    return { summary, sheets, frames: total };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

/* ───────────────────────── Auto-Untertitel (whisper.cpp, lokal) ───────────────────────── */
const MODELS = path.join(HOME, 'models');
// Spracheingabe: Wortschatz-Hinweis für whisper + bekannte Halluzinationen bei Stille herausfiltern
const MIC_PROMPT = 'Videoschnitt mit Vibeedit: Untertitel, Effekt, Zoom, Quality Booster, Export, Titel, Sticker, Bauchbinde, Konfetti, Kino-Look, Schnitt, rückgängig.';
const HALLU = /untertitel(ung)? im auftrag d|untertitelung (des|der) (zdf|ard|wdr|swr|br|ndr)|untertitel von stephanie|amara\.org|vielen dank für(s|'s| das) zu(sehen|schauen)|danke fürs zuschauen|^copyright|^(swr|wdr|ard|zdf) \d{4}|^\.+$|^\*.*\*$|^musik$/i;
function cleanMicText(parts) {
  // Teile behalten ihre führenden Leerzeichen (whisper trennt manchmal mitten im Wort: „ unge“ + „sund“)
  return parts.filter((x) => { const t = String(x || '').trim(); return t && !/^\[.*\]$|^\(.*\)$/.test(t) && !HALLU.test(t) && t !== MIC_PROMPT; }).join('').replace(/\s+/g, ' ').trim();
}
// Für die Spracheingabe: „small“ wenn schon da (genauer), sonst „base“ (schnell geladen)
let micDl = null;
async function micModel() {
  const small = path.join(MODELS, 'ggml-small.bin');
  if (fs.existsSync(small) && fs.statSync(small).size > 1e6) return small;
  return whisperModel('base', () => {});
}
// Sprachmodelle im Hintergrund vorladen, damit das erste Sprechen nicht minutenlang hängt
function prefetchModels() {
  if (micDl || !S.whisper) return;
  micDl = whisperModel('base', () => {}).then(() => whisperModel('small', () => {})).then(() => log('Sprachmodelle bereit')).catch((e) => { micDl = null; log('Sprachmodell-Download: ' + e.message); });
}
function detectWhisper() {
  const cands = [process.env.WHISPER_PATH, 'whisper-cli', '/opt/homebrew/bin/whisper-cli', '/usr/local/bin/whisper-cli', 'whisper-cpp', '/opt/homebrew/bin/whisper-cpp', '/usr/local/bin/whisper-cpp'].filter(Boolean);
  (function next(i) {
    if (i >= cands.length) return;
    execFile(cands[i], ['--help'], { timeout: 5000 }, (err, so, se) => { if (/usage|whisper/i.test(String(so) + String(se))) { S.whisper = cands[i]; broadcast('whisper', true); setTimeout(prefetchModels, 3000); } else next(i + 1); });
  })(0);
}
function download(url, file, onProgress, redirects = 0) {
  return new Promise((resolve, reject) => {
    const https = require('https');
    https.get(url, { headers: { 'user-agent': 'vibeedit' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects < 6) { res.resume(); return resolve(download(new URL(res.headers.location, url).href, file, onProgress, redirects + 1)); }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('Download fehlgeschlagen (HTTP ' + res.statusCode + ')')); }
      const total = +res.headers['content-length'] || 0; let got = 0;
      const tmp = file + '.part', w = fs.createWriteStream(tmp);
      res.on('data', (d) => { got += d.length; if (total) onProgress(got / total); });
      res.pipe(w);
      w.on('finish', () => { fs.renameSync(tmp, file); resolve(file); });
      w.on('error', reject); res.on('error', reject);
    }).on('error', reject);
  });
}
const modelDl = new Map(); // laufende Downloads teilen (nie zweimal dieselbe Datei gleichzeitig schreiben)
async function whisperModel(name, onProgress) {
  fs.mkdirSync(MODELS, { recursive: true });
  const file = path.join(MODELS, `ggml-${name}.bin`);
  if (fs.existsSync(file) && fs.statSync(file).size > 1e6) return file;
  let dl = modelDl.get(name);
  if (!dl) { dl = { subs: new Set(), p: null }; dl.p = download(`https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-${name}.bin`, file, (f) => dl.subs.forEach((fn) => fn(f))).finally(() => modelDl.delete(name)); modelDl.set(name, dl); }
  dl.subs.add(onProgress);
  try { await dl.p; } finally { dl.subs.delete(onProgress); }
  return file;
}
const run = (cmd, args, opts = {}) => new Promise((resolve, reject) => {
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts }); let out = '', err = '';
  p.stdout.on('data', (d) => { out += d; if (opts.onOut) opts.onOut(String(d)); }); p.stderr.on('data', (d) => { err += d; if (opts.onOut) opts.onOut(String(d)); });
  p.on('error', reject); p.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(err.slice(-400) || 'Exit ' + code))));
});
// Wörter → Untertitel-Segmente (max. n Wörter, Umbruch an Pausen und Satzende)
function groupWords(words, maxWords = 4) {
  const segs = []; let cur = [];
  const flush = () => { if (cur.length) segs.push({ start: cur[0].start, end: cur[cur.length - 1].end, text: cur.map((w) => w.text).join(' '), words: cur.map((w) => ({ start: +w.start.toFixed(3), end: +w.end.toFixed(3) })) }); cur = []; };
  words.forEach((w, i) => {
    const prev = cur[cur.length - 1];
    if (prev && (w.start - prev.end > 0.55 || cur.length >= maxWords || /[.!?…]$/.test(prev.text))) flush();
    cur.push(w);
    if (i === words.length - 1) flush();
  });
  segs.forEach((sg, i) => { const next = segs[i + 1]; sg.end = +Math.min(sg.end + 0.25, next ? next.start : sg.end + 0.25).toFixed(3); sg.start = +sg.start.toFixed(3); });
  return segs;
}
function parseWhisperJson(j) {
  const words = [];
  for (const sgm of j.transcription || []) {
    const raw = String(sgm.text || ''), txt = raw.trim();
    if (!txt || /^\[.*\]$|^\(.*\)$/.test(txt)) continue;
    const st = (sgm.offsets ? sgm.offsets.from : 0) / 1000, en = (sgm.offsets ? sgm.offsets.to : 0) / 1000;
    if (words.length && !/^\s/.test(raw) && !/^[A-ZÄÖÜ0-9]/.test(txt.slice(0, 1)) && st - words[words.length - 1].end < 0.05) { const w = words[words.length - 1]; w.text += txt; w.end = en; continue; }
    for (const part of txt.split(/\s+/)) words.push({ text: part, start: st, end: Math.max(en, st + 0.05) });
  }
  return words;
}
async function autoCaptions(opts, progress) {
  if (!S.video) throw new Error('Es ist noch kein Video geladen.');
  if (!S.ffmpeg) throw new Error('Für Auto-Untertitel wird ffmpeg gebraucht: brew install ffmpeg');
  if (!S.whisper) throw new Error('Für Auto-Untertitel wird whisper.cpp gebraucht (läuft komplett lokal). Einmal im Terminal: brew install whisper-cpp – danach Vibeedit neu starten.');
  const model = /^[\w.-]+$/.test(opts.model || '') ? opts.model : 'small';
  progress(2, 'Sprachmodell wird geladen…');
  const mfile = await whisperModel(model, (f) => progress(2 + f * 38, `Sprachmodell wird einmalig geladen… ${Math.round(f * 100)} %`));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibeedit-'));
  try {
    const wav = path.join(tmpDir, 'audio.wav'), outBase = path.join(tmpDir, 'out');
    progress(42, 'Ton wird vorbereitet…');
    await run(S.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', S.video.path, '-vn', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wav]);
    progress(48, 'Sprache wird erkannt…');
    const lang = /^[a-z]{2}$|^auto$/.test(opts.language || '') ? opts.language : 'auto';
    await run(S.whisper, ['-m', mfile, '-f', wav, '-l', lang, '-ml', '1', '-sow', '-oj', '-of', outBase, '-t', String(Math.max(2, Math.min(8, os.cpus().length)))], {
      onOut: (d) => { const m = /progress\s*=\s*(\d+)%/.exec(d); if (m) progress(48 + +m[1] * 0.48, `Sprache wird erkannt… ${m[1]} %`); },
    });
    const j = JSON.parse(fs.readFileSync(outBase + '.json', 'utf8'));
    const words = parseWhisperJson(j);
    if (!words.length) throw new Error('Im Video wurde keine Sprache erkannt.');
    return { words, segments: groupWords(words, M.clamp(Math.round(M.num(opts.words_per_line, 4)), 1, 12)), language: (j.result && j.result.language) || lang };
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
}

/* ───────────────────────── Browser-Kommandos ───────────────────────── */
function pickClient() {
  const list = [...S.clients.values()];
  const rev = S.video && S.video.rev;
  return list.filter((c) => c.hasVideo === rev).pop() || list.filter((c) => c.hasVideo).pop() || list.pop();
}
// Befehl an die Vorschau; schließt sich das Fenster mittendrin, übernimmt ein anderes offenes Fenster
function sendCmd(type, args = {}, timeout = 30000, tries = 0) {
  const c = pickClient();
  if (!c) return Promise.reject(new Error('Die Vorschau ist nicht geöffnet.'));
  const id = M.uid('c');
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { S.pending.delete(id); reject(new Error('Die Vorschau hat nicht rechtzeitig geantwortet.')); }, timeout);
    S.pending.set(id, {
      client: c,
      resolve: (d) => { clearTimeout(timer); resolve(d); },
      reject: (e) => { clearTimeout(timer); reject(e); },
      gone: () => { clearTimeout(timer); S.pending.delete(id); if (tries < 2 && S.clients.size) sendCmd(type, args, timeout, tries + 1).then(resolve, reject); else reject(new Error('Die Vorschau wurde geschlossen.')); },
    });
    c.res.write(`event: cmd\ndata: ${JSON.stringify({ id, type, args })}\n\n`);
  });
}
function openBrowser() {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', URL_BASE] : [URL_BASE];
  try { const c = spawn(cmd, args, { stdio: 'ignore', detached: true }); c.on('error', () => {}); c.unref(); } catch {}
}
async function needBrowser() {
  if (S.clients.size) return;
  openBrowser();
  for (let i = 0; i < 60 && !S.clients.size; i++) await sleep(250);
  if (!S.clients.size) throw new Error(`Die Vorschau ist nicht geöffnet. Bitte ${URL_BASE} im Browser öffnen.`);
}
async function needVideo() {
  if (!S.video) throw new Error('Es ist noch kein Video geladen. Nutze open_video mit dem Dateipfad oder zieh ein Video in die Vorschau.');
  await needBrowser();
  if (!S.video.duration || ![...S.clients.values()].some((c) => c.hasVideo === S.video.rev)) {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Das Video konnte in der Vorschau nicht geladen werden (Format nicht unterstützt?).')), 20000);
      S.videoWaiters.push(() => { clearTimeout(t); resolve(); });
    });
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function setVideo(file, name) {
  S.video = { path: file, name: name || path.basename(file), rev: ++videoRev, duration: null, width: null, height: null };
  S.project = M.defaultProject(); S.undo = []; S.redo = []; S.rev++;
  save();
  broadcast('state', fullState());
}

/* ───────────────────────── Export ───────────────────────── */
function detectFfmpeg() {
  const cands = [process.env.FFMPEG_PATH, 'ffmpeg', '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'].filter(Boolean);
  (function next(i) {
    if (i >= cands.length) return;
    execFile(cands[i], ['-version'], (err) => { if (err) next(i + 1); else { S.ffmpeg = cands[i]; broadcast('ffmpeg', true); detectHwEnc(); } });
  })(0);
}
// Hardware-Encoder (Mac: VideoToolbox) – viel schneller als libx264, besonders bei 4K
function detectHwEnc() {
  if (process.platform !== 'darwin' || process.env.VIBEEDIT_NO_HW) return;
  execFile(S.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=256x256:d=0.2', '-c:v', 'h264_videotoolbox', '-b:v', '2M', '-f', 'null', '-'], { timeout: 15000 }, (err) => { S.hwenc = err ? null : 'h264_videotoolbox'; });
}
// Arbeitsgröße fürs Zeichnen der Effekte: höchstens 1920 px lange Seite (Hochskalieren macht danach ffmpeg)
function composeSize(W, H) {
  const k = Math.min(1, 1920 / Math.max(W, H));
  const w = Math.round(W * k), h = Math.round(H * k);
  return { w: w - (w % 2), h: h - (h % 2) };
}
function encoderArgs(W, H, fps, enhanced) {
  if (S.hwenc) { const mbps = Math.max(6, Math.round((W * H * fps * (enhanced ? 0.22 : 0.16)) / 1e6)); return ['-c:v', S.hwenc, '-b:v', mbps + 'M', '-maxrate', Math.round(mbps * 1.5) + 'M', '-allow_sw', '1', '-profile:v', 'high']; }
  return ['-c:v', 'libx264', '-preset', 'superfast', '-crf', enhanced ? '17' : '19', '-threads', '0'];
}
function atempo(speed) {
  const parts = []; let s = speed;
  while (s > 2) { parts.push(2); s /= 2; }
  while (s < 0.5) { parts.push(0.5); s /= 0.5; }
  parts.push(+s.toFixed(4));
  return parts.map((p) => `atempo=${p}`).join(',');
}
function uniquePath(p) {
  if (!fs.existsSync(p)) return p;
  const ext = path.extname(p), base = p.slice(0, -ext.length);
  for (let i = 2; ; i++) if (!fs.existsSync(`${base}-${i}${ext}`)) return `${base}-${i}${ext}`;
}
function exportTarget(requested, ext) {
  let out = requested ? path.resolve(requested.replace(/^~(?=$|\/)/, os.homedir())) : null;
  if (out && fs.existsSync(out) && fs.statSync(out).isDirectory()) out = out.replace(/\/?$/, path.sep);
  if (!out || out.endsWith(path.sep)) {
    const dir = out || EXPORT_DIR, stem = (S.video ? path.parse(S.video.name).name : 'video').replace(/[^\w\-äöüÄÖÜß ]+/g, '_');
    const ts = new Date().toISOString().slice(0, 16).replace('T', '_').replace(':', '-');
    out = path.join(dir, `${stem}-vibeedit-${ts}.${ext}`);
  }
  if (!/\.(mp4|mov|webm|m4v)$/i.test(out)) out += '.' + ext;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  return uniquePath(out);
}

async function startExport(opts, agent) {
  await needVideo();
  for (const j of S.jobs.values()) if (j.status === 'running') throw new Error('Es läuft bereits ein Export.');
  const fps = M.clamp(Math.round(M.num(opts.fps, 30)), 12, 60);
  const p = S.project, dur = S.video.duration, ts = p.trim.start || 0, te = Math.min(p.trim.end ?? dur, dur), srcDur = Math.max(0.1, te - ts);
  const outDur = srcDur / p.speed, frames = Math.max(1, Math.round(outDur * fps));
  const useFf = !!S.ffmpeg && opts.mode !== 'record';
  const outSize = M.outputSize(p, S.video.width, S.video.height), cSize = useFf ? composeSize(outSize.w, outSize.h) : outSize;
  const job = { id: M.uid('x'), status: 'running', progress: 0, started: performance.now(), mode: useFf ? 'ffmpeg' : 'record', frames, fps, agent, out: exportTarget(opts.path, useFf ? 'mp4' : 'webm') };
  S.jobs.set(job.id, job);
  job.act = activity({ agent: agent || 'Du', kind: 'export', title: 'Export läuft', detail: path.basename(job.out), status: 'running', progress: 0 });
  if (useFf) {
    // Rohbilder (RGBA) statt JPEG: spart das Kodieren im Browser und das Dekodieren in ffmpeg
    const args = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${cSize.w}x${cSize.h}`, '-framerate', String(fps), '-i', '-',
      '-ss', String(ts), '-t', String(srcDur), '-i', S.video.path, '-map', '0:v', '-map', '1:a?',
      '-vf', `${postChain(p, outSize.w, outSize.h)},format=yuv420p`, ...encoderArgs(outSize.w, outSize.h, fps, p.enhance.enabled),
      '-c:a', 'aac', '-b:a', '192k', ...(p.speed !== 1 ? ['-filter:a', atempo(p.speed)] : []), '-shortest', '-movflags', '+faststart', job.out];
    job.proc = spawn(S.ffmpeg, args, { stdio: ['pipe', 'ignore', 'pipe'] });
    job.err = '';
    job.proc.stderr.on('data', (d) => { job.err += d; });
    job.proc.stdin.on('error', () => {});
    job.proc.on('error', (e) => failJob(job, 'ffmpeg konnte nicht gestartet werden: ' + e.message));
    job.exit = new Promise((r) => job.proc.on('close', (code) => r(code)));
    startDecoder(job, ts, srcDur, fps / p.speed, p, cSize);
  }
  job.done = new Promise((resolve) => { job.finish = resolve; });
  job.size = outSize;
  sendCmd('export', { id: job.id, mode: job.mode, fps, frames, start: ts, speed: p.speed, width: cSize.w, height: cSize.h }, 6 * 3600 * 1000)
    .then(() => (useFf ? finishFfmpeg(job) : null))
    .catch((e) => failJob(job, e.message));
  return job;
}
// Quellvideo sequenziell mit ffmpeg dekodieren (viel schneller als Seeking im Browser)
function jpegEnd(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return -2;
  let i = 2;
  while (i + 2 <= buf.length) {
    if (buf[i] !== 0xff) return -2;
    const m = buf[i + 1];
    if (m === 0xd9) return i + 2;
    if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01) { i += 2; continue; }
    if (i + 4 > buf.length) return -1;
    const len = buf.readUInt16BE(i + 2);
    if (m === 0xda) {
      // Entropie-Daten bis zum nächsten echten Marker überspringen
      let next = -1;
      for (let j = i + 2 + len; j + 1 < buf.length; j++) {
        if (buf[j] === 0xff && buf[j + 1] !== 0x00 && !(buf[j + 1] >= 0xd0 && buf[j + 1] <= 0xd7)) { next = j; break; }
      }
      if (next < 0) return -1;
      i = next;
      continue;
    }
    i += 2 + len;
  }
  return -1;
}
// Vor dem Zeichnen (Quellauflösung → Arbeitsgröße): nur Entrauschen + Skalieren
function preChain(p, W, H) {
  const e = p.enhance || {}, f = [];
  if (e.enabled && e.denoise !== false) { const d = (0.8 + 2 * e.strength).toFixed(2); f.push(`hqdn3d=${d}:${d}:${(d * 2.5).toFixed(2)}:${(d * 2.5).toFixed(2)}`); }
  f.push(`scale=${W}:${H}:flags=${W * H > S.video.width * S.video.height ? 'lanczos' : 'bicubic'}`);
  return f.join(',');
}
// Nach dem Zeichnen: Schärfen + Farbe, dann auf Endgröße hochskalieren
function postChain(p, W, H) {
  const e = p.enhance || {}, f = [];
  if (e.enabled) f.push(`unsharp=5:5:${(0.35 + 0.9 * e.strength).toFixed(2)}:5:5:0`, `eq=contrast=${(1 + 0.08 * e.strength).toFixed(3)}:saturation=${(1 + 0.15 * e.strength).toFixed(3)}:brightness=${(0.01 * e.strength).toFixed(3)}`);
  f.push(`scale=${W}:${H}:flags=lanczos`);
  return f.join(',');
}
function startDecoder(job, ts, srcDur, rate, p, cSize) {
  const { w: W, h: Hh } = cSize;
  job.q = []; job.decDone = false; job.srcWaiters = [];
  job.dec = spawn(S.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-ss', String(ts), '-t', String(srcDur), '-i', S.video.path, '-an',
    '-vf', `fps=${rate},${preChain(p, W, Hh)},format=rgba`, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { stdio: ['ignore', 'pipe', 'ignore'] });
  // Speicher begrenzen: Puffer richten sich nach der Bildgröße (Rohbilder sind groß)
  const FB = W * Hh * 4; job.FB = FB;
  job.maxQ = Math.max(12, Math.floor(160e6 / FB)); job.maxReady = Math.max(24, Math.floor(320e6 / FB));
  job.dec.on('error', (e) => failJob(job, 'ffmpeg-Decoder: ' + e.message));
  let parts = [], have = 0;
  const wake = () => { const w = job.srcWaiters; job.srcWaiters = []; w.forEach((f) => f()); };
  job.decN = 0; job.ready = new Map(); job.nextOut = 0;
  job.dec.stdout.on('data', (chunk) => {
    parts.push(chunk); have += chunk.length;
    while (have >= FB) {
      const all = parts.length === 1 ? parts[0] : Buffer.concat(parts, have);
      const i = job.decN++, buf = all.subarray(0, FB);
      const rest = all.subarray(FB); parts = rest.length ? [rest] : []; have = rest.length;
      // Frames ohne Effekte gehen direkt zum Encoder – der Browser bekommt nur, was er bemalen muss
      if (job.plan && job.plan[i] === '0') job.ready.set(i, buf); else job.q.push({ i, buf });
    }
    flushOut(job);
    if (job.q.length > job.maxQ || job.ready.size > job.maxReady) job.dec.stdout.pause();
    wake();
  });
  if (process.env.VIBEEDIT_DEBUG === '2') { const iv = setInterval(() => { log(`dec ${job.decN} out ${job.nextOut} ready ${job.ready.size} q ${job.q.length} paused ${job.dec.stdout.isPaused()} flushing ${!!job.flushing}`); if (job.status !== 'running') clearInterval(iv); }, 500); }
  job.dec.on('close', () => { job.decDone = true; job.tDec = performance.now() - job.started; wake(); });
}
async function nextSourceFrames(job, n) {
  while (!job.q.length && !job.decDone && job.status === 'running') await new Promise((r) => job.srcWaiters.push(r));
  const out = job.q.splice(0, n);
  if (job.q.length < job.maxQ / 2 && job.ready.size < job.maxReady / 2 && job.dec) job.dec.stdout.resume();
  return out;
}
// Fertige Frames in der richtigen Reihenfolge an den Encoder geben
async function flushOut(job) {
  if (job.flushing) { job.flushAgain = true; return; }
  job.flushing = true;
  try {
    do {
      job.flushAgain = false;
      while (job.ready.has(job.nextOut) && job.status === 'running') {
        const buf = job.ready.get(job.nextOut); job.ready.delete(job.nextOut); job.nextOut++;
        if (!job.proc.stdin.write(buf)) await new Promise((r) => job.proc.stdin.once('drain', r));
      }
    } while (job.flushAgain);
  } finally { job.flushing = false; }
  job.progress = Math.min(1, job.nextOut / job.frames);
  if (job.nextOut - (job.lastAct || 0) >= 30 || job.nextOut >= job.frames) { job.lastAct = job.nextOut; activity({ id: job.act.id, progress: job.progress, detail: `${job.nextOut}/${job.frames} Frames · ${fmtMs(performance.now() - job.started)}` }); }
  if (job.dec && job.ready.size < job.maxReady / 2 && job.q.length < job.maxQ / 2) job.dec.stdout.resume();
  const w = job.flushWaiters || []; job.flushWaiters = []; w.forEach((f) => f());
}

async function finishFfmpeg(job) {
  job.tBrowser = performance.now() - job.started;
  // Restliche durchgereichte Frames schreiben, bevor der Encoder schließt
  let last = job.nextOut, since = performance.now();
  while (job.status === 'running') {
    await flushOut(job);
    if (job.decDone && !job.ready.size && !job.flushing) break;
    if (job.nextOut !== last) { last = job.nextOut; since = performance.now(); }
    else if (job.decDone && job.ready.size && performance.now() - since > 2000) job.nextOut = Math.min(...job.ready.keys()); // Lücke überspringen statt hängen
    await sleep(25);
  }
  job.proc.stdin.end();
  const code = await job.exit;
  if (code !== 0) return failJob(job, 'ffmpeg-Fehler: ' + job.err.slice(-300));
  if (process.env.VIBEEDIT_DEBUG) log(`Export: Plan da nach ${Math.round(job.tPlan || 0)} ms, Decoder ${Math.round(job.tDec)} ms, Browser ${Math.round(job.tBrowser)} ms, gesamt ${Math.round(performance.now() - job.started)} ms`);
  doneJob(job);
}
function doneJob(job) {
  if (job.status !== 'running') return;
  job.status = 'done'; job.ms = performance.now() - job.started;
  const secs = (job.ms / 1000).toFixed(1);
  activity({ id: job.act.id, title: 'Export fertig', detail: job.out, status: 'done', progress: 1, ms: { total: job.ms } });
  job.finish(job);
  void secs;
}
function failJob(job, msg) {
  if (job.status !== 'running') return;
  job.status = 'error'; job.error = msg;
  try { job.proc && job.proc.kill('SIGKILL'); job.dec && job.dec.kill('SIGKILL'); } catch {}
  activity({ id: job.act.id, title: 'Export fehlgeschlagen', detail: msg, status: 'error' });
  job.finish(job);
}
function jobText(job) {
  if (job.status === 'done') return `✅ Export fertig: ${job.out}\n⚡ Dauer: ${fmtMs(job.ms)} (${job.frames} Frames, ${job.fps} fps, ${job.size ? job.size.w + '×' + job.size.h + ', ' : ''}${job.mode === 'ffmpeg' ? 'H.264-MP4 mit Originalton' : 'Browser-Aufnahme'})`;
  if (job.status === 'error') return `❌ Export fehlgeschlagen: ${job.error}`;
  return `⏳ Export läuft noch (${Math.round(job.progress * 100)} %, ${fmtMs(performance.now() - job.started)} bisher). Job-ID: ${job.id} – mit export_status abfragen.`;
}

/* ───────────────────────── Zeitmessung ───────────────────────── */
const fmtMs = (ms) => (ms == null ? '–' : ms < 1 ? '<1 ms' : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 2 : 1).replace('.', ',')} s`);
function agentEntry(name) {
  name = name || 'KI';
  let a = S.agents.get(name);
  if (!a) { a = { name, kind: /claude/i.test(name) ? 'claude' : /codex|openai|chatgpt/i.test(name) ? 'codex' : 'other', lastSeen: Date.now(), taskStart: 0, lastCall: 0, edits: 0 }; S.agents.set(name, a); broadcast('agents', agentList()); }
  a.lastSeen = Date.now();
  return a;
}

/* ───────────────────────── Tools ───────────────────────── */
const TOOLS = [
  { name: 'watch_video', description: 'Schaut das GANZE Video in Sekunden an: Kontaktbögen mit sehr vielen Frames (Standard 2 pro Sekunde, jedes Bild mit Zeitstempel oben links und feinem 4×4-Raster für Positionen) plus automatische Szenenliste. IMMER zuerst nutzen, bevor du Objekte suchst, markierst oder sagst, was im Video passiert. Optional start/end für einen Abschnitt, fps für mehr/weniger Dichte (max. 6).', inputSchema: { type: 'object', properties: { start: { type: 'number' }, end: { type: 'number' }, fps: { type: 'number', description: 'Bilder pro Sekunde (Standard: 2 bei kurzen Videos, automatisch weniger bei langen)' } } } },
  { name: 'video_analysis', description: 'Gibt die gespeicherte Analyse des aktuellen Videos zurück (Szenen, alle Elemente mit Farbe und Position), falls vorhanden.', inputSchema: { type: 'object', properties: {} } },
  { name: 'vibeedit_status', description: 'Zeigt den Zustand des Editors: geladenes Video (Name, Länge, Auflösung), Ebenen, ob die Vorschau offen ist. Immer zuerst aufrufen.', inputSchema: { type: 'object', properties: {} } },
  { name: 'open_video', description: 'Lädt eine Videodatei vom Mac in den Editor (ersetzt das aktuelle Projekt). Öffnet bei Bedarf die Vorschau im Browser.', inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Absoluter Pfad oder ~/…' } }, required: ['path'] } },
  { name: 'get_frames', description: 'Liefert Standbilder des Videos als Bilder mit Zeitstempel, damit du siehst, was passiert (Positionen für Tracking schätzen). rendered:true zeigt das Ergebnis MIT allen Bearbeitungen (zur Kontrolle).', inputSchema: { type: 'object', properties: { count: { type: 'number', description: 'Anzahl Frames (1–30, Standard 8), gleichmäßig verteilt' }, start: { type: 'number' }, end: { type: 'number' }, times: { type: 'array', items: { type: 'number' }, description: 'Genaue Zeitpunkte statt count' }, rendered: { type: 'boolean' }, width: { type: 'number', description: 'Bildbreite in px (Standard 640)' } } } },
  { name: 'get_project', description: 'Gibt das komplette Projekt (Ebenen, Filter, Tempo, Zuschnitt) als JSON zurück.', inputSchema: { type: 'object', properties: {} } },
  { name: 'add_layer', description: 'Fügt eine Ebene hinzu (Text, Untertitel, Markierung, Spotlight, Verpixeln, Linie, Schweif, Label, Minimap, Fortschritt, Zoom, Sticker, Bauchbinde, Effekt). Schema:\n' + SCHEMA, inputSchema: { type: 'object', properties: { layer: { type: 'object', description: 'Ebene laut Schema' } }, required: ['layer'] } },
  { name: 'update_layer', description: 'Ändert eine Ebene. patch wird oberflächlich gemerged (Arrays wie objects/track werden ersetzt).', inputSchema: { type: 'object', properties: { id: { type: 'string' }, patch: { type: 'object' } }, required: ['id', 'patch'] } },
  { name: 'remove_layer', description: 'Entfernt eine oder mehrere Ebenen.', inputSchema: { type: 'object', properties: { id: { type: 'string' }, ids: { type: 'array', items: { type: 'string' } } } } },
  { name: 'set_globals', description: 'Setzt globale Einstellungen: filter {brightness,contrast,saturate,blur,grayscale,sepia,hue,vignette}, speed (0.25–4), trim {start,end}, enhance (Quality Booster) {enabled, strength 0..1, denoise, upscale null|"1080p"|"1440p"|"4k"}. Nur übergebene Werte ändern sich.', inputSchema: { type: 'object', properties: { filter: { type: 'object' }, speed: { type: 'number' }, trim: { type: 'object' }, enhance: { type: 'object' } } } },
  { name: 'set_project', description: 'Ersetzt das gesamte Projekt (für große Umbauten). Format wie get_project.', inputSchema: { type: 'object', properties: { project: { type: 'object' } }, required: ['project'] } },
  { name: 'undo', description: 'Macht die letzte(n) Änderung(en) rückgängig.', inputSchema: { type: 'object', properties: { steps: { type: 'number' } } } },
  { name: 'redo', description: 'Stellt rückgängig gemachte Änderungen wieder her.', inputSchema: { type: 'object', properties: { steps: { type: 'number' } } } },
  { name: 'control_preview', description: 'Steuert die Vorschau: play, pause oder seek (springt zu time).', inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['play', 'pause', 'seek'] }, time: { type: 'number' } }, required: ['action'] } },
  { name: 'export_video', description: 'Exportiert das bearbeitete Video. Mit ffmpeg: H.264-MP4 mit Originalton, schneller als Echtzeit. Ohne ffmpeg: Aufnahme im Browser (WebM, Echtzeit). Wartet bis ca. 50 s; danach export_status nutzen.', inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Zieldatei oder Ordner (optional, Standard ~/Movies/Vibeedit)' }, fps: { type: 'number' } } } },
  { name: 'export_status', description: 'Status eines laufenden Exports.', inputSchema: { type: 'object', properties: { id: { type: 'string' } } } },
  { name: 'auto_captions', description: 'Erstellt automatisch Untertitel aus dem Ton des Videos (lokal mit whisper.cpp, Zeit je Wort). Ersetzt vorhandene Untertitel. Für „Mach Untertitel“.', inputSchema: { type: 'object', properties: { language: { type: 'string', description: '"de", "en", … oder "auto" (Standard)' }, style: { type: 'string', enum: ['tiktok', 'box', 'karaoke', 'pop', 'minimal', 'neon'] }, words_per_line: { type: 'number', description: 'Wörter pro Einblendung (Standard 4)' }, model: { type: 'string', description: 'whisper-Modell: tiny, base, small (Standard), medium' } } } },
  { name: 'caption_words', description: 'Bearbeitet einzelne Wörter in den Untertiteln: unterstreichen, hervorheben, durchstreichen, färben, ersetzen, entfernen oder Markierung löschen. Groß-/Kleinschreibung und Satzzeichen egal.', inputSchema: { type: 'object', properties: { word: { type: 'string', description: 'Das Wort, z. B. "Raucher"' }, action: { type: 'string', enum: ['underline', 'highlight', 'strike', 'color', 'replace', 'remove', 'plain'] }, value: { type: 'string', description: 'Farbe (#ff0000) bei color, neuer Text bei replace' }, all: { type: 'boolean', description: 'Alle Vorkommen (Standard true), sonst nur das erste' }, time: { type: 'number', description: 'Nur im Untertitel, der zu dieser Sekunde läuft' }, layer_id: { type: 'string' } }, required: ['word', 'action'] } },
  { name: 'wait_for_user_request', description: 'LIVE-MODUS: Wartet, bis der Nutzer im Vibeedit-Fenster eine Anfrage tippt oder spricht, und gibt sie zurück. Dann bearbeiten, report_progress, reply_to_user und sofort wieder wait_for_user_request aufrufen. Kommt nichts, einfach erneut aufrufen.', inputSchema: { type: 'object', properties: { timeout_sec: { type: 'number', description: 'Maximale Wartezeit (Standard passend zur App)' } } } },
  { name: 'report_progress', description: 'Zeigt dem Nutzer den Fortschritt als Kreis mit Prozent auf dem Video. Bei längeren Aufträgen zwischendurch aufrufen.', inputSchema: { type: 'object', properties: { percent: { type: 'number', description: '0–100' }, message: { type: 'string', description: 'Kurz, was gerade passiert, z. B. "Markiere Autos 3/8"' } }, required: ['percent'] } },
  { name: 'reply_to_user', description: 'Antwortet dem Nutzer im Chat des Vibeedit-Fensters (Live-Modus) und schließt den Fortschrittskreis ab. Kurz, auf Deutsch, mit Zeitangabe.', inputSchema: { type: 'object', properties: { message: { type: 'string' } }, required: ['message'] } },
];
const TOOL_VERB = { watch_video: 'Schaut sich das ganze Video an…', get_frames: 'Schaut sich das Video an…', add_layer: 'Fügt eine Ebene hinzu…', update_layer: 'Passt an…', remove_layer: 'Entfernt Ebenen…', set_globals: 'Ändert Look & Tempo…', set_project: 'Baut das Projekt um…', export_video: 'Exportiert…', auto_captions: 'Erstellt Untertitel…', caption_words: 'Bearbeitet Untertitel…', open_video: 'Öffnet das Video…', undo: 'Macht rückgängig…', redo: 'Stellt wieder her…' };
const PROMPTS = [{ name: 'live', title: 'Vibeedit Live-Modus', description: 'Claude hört auf den Chat im Vibeedit-Fenster (tippen oder sprechen) und bearbeitet jede Anfrage sofort.' }];

const text = (t) => ({ type: 'text', text: t });
const layerSummary = (L) => `${L.id} · ${M.TYPES[L.type].label} „${L.name}“ ${L.start.toFixed(1)}–${Math.min(L.end, 9999).toFixed(1)} s${L.visible === false ? ' (ausgeblendet)' : ''}`;

async function callTool(name, args = {}, agentName) {
  const agent = agentEntry(agentName);
  const t0 = performance.now(), now = Date.now();
  if (now - agent.lastCall > 30000) agent.taskStart = now;
  agent.lastCall = now;
  const taskMs = () => Date.now() - agent.taskStart;
  const timing = (proc, prev) => `⚡ verarbeitet in ${fmtMs(proc)}${prev != null ? ` · Vorschau aktualisiert nach ${fmtMs(prev)}` : ' · (Vorschau nicht geöffnet)'} · Auftrag bisher ${fmtMs(taskMs())}`;
  if (TOOL_VERB[name] && agent.name !== 'Du') { if (!S.job || S.job.status !== 'running') startJob(agent.name, TOOL_VERB[name], false); bumpJob(agent.name, TOOL_VERB[name]); }
  agent.busy = true; broadcast('busy', { agent: agent.name, kind: agent.kind, tool: name });
  try {
    return await runTool();
  } catch (e) {
    activity({ agent: agent.name, kind: 'error', title: 'Fehler', detail: e.message, status: 'error' });
    return { content: [text('❌ ' + e.message)], isError: true };
  } finally {
    agent.busy = false; broadcast('busy', null);
  }

  async function edit(project, label, kind = 'edit') {
    const rev = commit(project, label, agent.name);
    const proc = performance.now() - t0;
    const prev = await waitAck(rev);
    if (prev != null) { S.stats.previewMsSum += prev; S.stats.previewMsN++; }
    S.stats.edits++; agent.edits++;
    activity({ agent: agent.name, kind, title: label, status: 'done', ms: { process: proc, preview: prev, task: taskMs() } });
    broadcast('stats', statsOut());
    return timing(proc, prev);
  }

  async function runTool() {
    const P = () => JSON.parse(JSON.stringify(S.project));
    switch (name) {
      case 'vibeedit_status': {
        const v = S.video;
        const lines = [
          `Vibeedit ${VERSION} · Vorschau: ${S.clients.size ? 'geöffnet' : 'nicht geöffnet (' + URL_BASE + ')'} · Export: ${S.ffmpeg ? 'ffmpeg (MP4)' : 'Browser (WebM) – für MP4: brew install ffmpeg'}`,
          v ? `Video: ${v.name} · ${v.duration ? v.duration.toFixed(2) + ' s' : 'lädt…'} · ${v.width || '?'}×${v.height || '?'} · Datei: ${v.path}` : 'Video: keins geladen → open_video(path) aufrufen',
          `Tempo ${S.project.speed}× · Zuschnitt ${S.project.trim.start}–${S.project.trim.end ?? 'Ende'} s · Filter: ${JSON.stringify(S.project.filter)} · Quality Booster: ${S.project.enhance.enabled ? 'an' + (S.project.enhance.upscale ? ' (' + S.project.enhance.upscale + ')' : '') : 'aus'}`,
          `Auto-Untertitel: ${S.whisper ? 'bereit (whisper.cpp)' : 'nicht installiert (brew install whisper-cpp)'} · Chat im Fenster: ${S.inbox.length} wartende Anfrage(n)`,
          `Ebenen (${S.project.layers.length}):`, ...S.project.layers.map((l) => '  ' + layerSummary(l)),
        ];
        if (!S.clients.size) openBrowser();
        return { content: [text(lines.join('\n'))] };
      }
      case 'open_video': {
        const p = path.resolve(String(args.path || '').replace(/^~(?=$|\/)/, os.homedir()));
        if (!fs.existsSync(p) || !fs.statSync(p).isFile()) throw new Error('Datei nicht gefunden: ' + p);
        setVideo(p);
        activity({ agent: agent.name, kind: 'open', title: 'Video geöffnet', detail: path.basename(p), status: 'done' });
        await needVideo();
        const v = S.video;
        return { content: [text(`✅ ${v.name} geladen · ${v.duration.toFixed(2)} s · ${v.width}×${v.height}\n⚡ geladen in ${fmtMs(performance.now() - t0)}. Als Nächstes get_frames, um das Video anzusehen.`)] };
      }
      case 'video_analysis': {
        if (!S.analysis) return { content: [text('Für dieses Video gibt es noch keine Analyse. Nutze watch_video.')] };
        return { content: [text(JSON.stringify(S.analysis.data))] };
      }
      case 'watch_video': {
        await needVideo();
        if (!S.ffmpeg) throw new Error('watch_video braucht ffmpeg (brew install ffmpeg). Nutze solange get_frames mit count 30 über das ganze Video.');
        const act = activity({ agent: agent.name, kind: 'analyze', title: 'Schaut das ganze Video an', status: 'running' });
        const r = await watchVideo(args);
        activity({ id: act.id, status: 'done', ms: { process: performance.now() - t0 } });
        const content = [text(r.summary + `\n⚡ ${r.frames} Frames + Szenenanalyse in ${fmtMs(performance.now() - t0)}`)];
        r.sheets.forEach((sh) => { content.push(text(sh.caption)); content.push({ type: 'image', data: sh.data, mimeType: 'image/jpeg' }); });
        return { content };
      }
      case 'get_frames': {
        await needVideo();
        const d = S.video.duration;
        let times = Array.isArray(args.times) && args.times.length ? args.times.map(Number).filter(isFinite) : null;
        if (!times) {
          const s = M.clamp(M.num(args.start, 0), 0, d), e = M.clamp(M.num(args.end, d), s, d), n = M.clamp(Math.round(M.num(args.count, 8)), 1, 30);
          times = Array.from({ length: n }, (_, i) => (n === 1 ? s : s + (e - s) * (i + 0.5) / n));
        }
        times = times.slice(0, 30).map((t) => M.clamp(t, 0, Math.max(0, d - 0.04)));
        const act = activity({ agent: agent.name, kind: 'analyze', title: `${args.rendered ? 'Prüft Ergebnis' : 'Analysiert Video'} · ${times.length} Frames`, status: 'running' });
        const res = await sendCmd('frames', { times, rendered: !!args.rendered, width: M.clamp(M.num(args.width, 640), 160, 1280) }, 60000);
        const ms = performance.now() - t0;
        activity({ id: act.id, status: 'done', ms: { process: ms } });
        const content = [text(`${res.frames.length} Frames von ${S.video.name} (${S.video.width}×${S.video.height}, ${d.toFixed(2)} s)${args.rendered ? ' MIT Bearbeitungen' : ''}. Koordinaten normalisiert 0..1. ⚡ geladen in ${fmtMs(ms)}`)];
        for (const f of res.frames) { content.push(text(`t = ${f.t.toFixed(2)} s`)); content.push({ type: 'image', data: f.data, mimeType: 'image/jpeg' }); }
        return { content };
      }
      case 'get_project':
        return { content: [text(JSON.stringify({ video: publicVideo(), project: S.project }))] };
      case 'add_layer': {
        if (!args.layer || typeof args.layer !== 'object') throw new Error('layer fehlt.');
        resolveRefs(args.layer);
        if (args.layer.type && !M.TYPES[args.layer.type]) throw new Error(`Unbekannter Typ „${args.layer.type}“. Erlaubt: ${Object.keys(M.TYPES).join(', ')}`);
        const L = M.normalizeLayer(args.layer, S.video && S.video.duration);
        if (S.project.layers.some((l) => l.id === L.id)) L.id = M.uid(L.type);
        const p = P(); p.layers.push(L);
        const t = await edit(p, `${M.TYPES[L.type].label} „${L.name}“ hinzugefügt`);
        return { content: [text(`✅ Ebene hinzugefügt: ${layerSummary(L)}\n${t}`)] };
      }
      case 'update_layer': {
        const p = P(), i = p.layers.findIndex((l) => l.id === args.id);
        if (i < 0) throw new Error(`Ebene ${args.id} nicht gefunden. Vorhanden: ${p.layers.map((l) => l.id).join(', ') || 'keine'}`);
        p.layers[i] = { ...p.layers[i], ...(args.patch || {}), id: p.layers[i].id };
        const t = await edit(p, `„${p.layers[i].name}“ geändert`);
        return { content: [text(`✅ Geändert: ${layerSummary(M.normalizeLayer(p.layers[i]))}\n${t}`)] };
      }
      case 'remove_layer': {
        const ids = new Set([...(args.ids || []), ...(args.id ? [args.id] : [])]);
        const p = P(), before = p.layers.length; p.layers = p.layers.filter((l) => !ids.has(l.id));
        if (p.layers.length === before) throw new Error('Keine passende Ebene gefunden.');
        const t = await edit(p, `${before - p.layers.length} Ebene(n) entfernt`);
        return { content: [text(`✅ ${before - p.layers.length} Ebene(n) entfernt.\n${t}`)] };
      }
      case 'set_globals': {
        const p = P();
        if (args.filter) p.filter = { ...p.filter, ...args.filter };
        if (args.speed != null) p.speed = args.speed;
        if (args.trim) p.trim = { ...p.trim, ...args.trim };
        if (args.enhance) p.enhance = { ...p.enhance, ...args.enhance };
        const t = await edit(p, args.enhance && Object.keys(args).length === 1 ? `Quality Booster ${M.normalize(p).enhance.enabled ? 'an' : 'aus'}` : 'Look & Tempo angepasst');
        return { content: [text(`✅ Übernommen: Tempo ${M.normalize(p).speed}×, Zuschnitt ${JSON.stringify(M.normalize(p).trim)}, Filter ${JSON.stringify(M.normalize(p).filter)}, Quality Booster ${JSON.stringify(M.normalize(p).enhance)}\n${t}`)] };
      }
      case 'set_project': {
        const t = await edit(args.project, 'Projekt neu gesetzt');
        return { content: [text(`✅ Projekt übernommen (${S.project.layers.length} Ebenen).\n${t}`)] };
      }
      case 'undo': case 'redo': {
        const n = M.clamp(Math.round(M.num(args.steps, 1)), 1, 50), from = name === 'undo' ? S.undo : S.redo, to = name === 'undo' ? S.redo : S.undo;
        let k = 0;
        for (; k < n && from.length; k++) { to.push(JSON.stringify(S.project)); S.project = M.normalize(JSON.parse(from.pop()), S.video && S.video.duration); }
        if (!k) throw new Error(name === 'undo' ? 'Nichts zum Rückgängigmachen.' : 'Nichts zum Wiederherstellen.');
        S.rev++; save();
        broadcast('project', { project: S.project, rev: S.rev, canUndo: S.undo.length > 0, canRedo: S.redo.length > 0, source: agent.name, label: name === 'undo' ? 'Rückgängig' : 'Wiederhergestellt' });
        const proc = performance.now() - t0, prev = await waitAck(S.rev);
        activity({ agent: agent.name, kind: 'edit', title: `${name === 'undo' ? 'Rückgängig' : 'Wiederhergestellt'} (${k}×)`, status: 'done', ms: { process: proc, preview: prev } });
        return { content: [text(`✅ ${k} Schritt(e) ${name === 'undo' ? 'rückgängig gemacht' : 'wiederhergestellt'}.\n${timing(proc, prev)}`)] };
      }
      case 'control_preview': {
        await needVideo();
        await sendCmd(args.action, { time: M.num(args.time, 0) }, 10000);
        return { content: [text(`✅ Vorschau: ${args.action}${args.action === 'seek' ? ' → ' + M.num(args.time, 0) + ' s' : ''} · ⚡ ${fmtMs(performance.now() - t0)}`)] };
      }
      case 'export_video': {
        const job = await startExport(args, agent.name);
        await Promise.race([job.done, sleep(50000)]);
        return { content: [text(jobText(job))], isError: job.status === 'error' };
      }
      case 'export_status': {
        const job = args.id ? S.jobs.get(args.id) : [...S.jobs.values()].pop();
        if (!job) throw new Error('Kein Export gefunden.');
        if (job.status === 'running') await Promise.race([job.done, sleep(40000)]);
        return { content: [text(jobText(job))], isError: job.status === 'error' };
      }
      case 'auto_captions': {
        await needVideo();
        if (!S.job || S.job.status !== 'running' || S.job.agent !== agent.name) startJob(agent.name, 'Erstellt Untertitel…', false);
        const act = activity({ agent: agent.name, kind: 'analyze', title: 'Auto-Untertitel', detail: 'Startet…', status: 'running', progress: 0 });
        let lastB = 0;
        const res = await autoCaptions(args, (pct, msg) => {
          if (performance.now() - lastB < 250 && pct < 99) return; lastB = performance.now();
          activity({ id: act.id, progress: pct / 100, detail: msg }); bumpJob(agent.name, msg, pct);
        });
        activity({ id: act.id, status: 'done', detail: `${res.segments.length} Untertitel · ${res.words.length} Wörter · Sprache ${res.language}`, ms: { process: performance.now() - t0 } });
        const p = P(), d = S.video.duration;
        let L = p.layers.find((l) => l.type === 'captions');
        if (L) { L.segments = res.segments; if (args.style) L.style = args.style; }
        else { L = M.normalizeLayer({ type: 'captions', name: 'Untertitel', style: args.style || 'tiktok', start: 0, end: d, segments: res.segments }, d); p.layers.push(L); }
        const t = await edit(p, `Auto-Untertitel: ${res.segments.length} Einblendungen`);
        if (agent.name === 'Du') endJob(`${res.segments.length} Untertitel erstellt`);
        return { content: [text(`✅ ${res.segments.length} Untertitel (${res.words.length} Wörter, Sprache ${res.language}) in Ebene ${L.id}. Vorschau des Texts:\n${res.segments.slice(0, 12).map((s) => `${s.start.toFixed(1)}s ${s.text}`).join('\n')}${res.segments.length > 12 ? '\n…' : ''}\n${t}`)] };
      }
      case 'caption_words': {
        const p = P(), layers = p.layers.filter((l) => l.type === 'captions' && (!args.layer_id || l.id === args.layer_id));
        if (!layers.length) throw new Error('Es gibt noch keine Untertitel. Erst auto_captions oder add_layer(captions).');
        const all = args.all !== false, act = String(args.action || '');
        if (!['underline', 'highlight', 'strike', 'color', 'replace', 'remove', 'plain'].includes(act)) throw new Error('Unbekannte action: ' + act);
        let hits = 0;
        for (const L of layers) {
          L.segments = (L.segments || []).map((sg) => {
            if (args.time != null && !(args.time >= sg.start && args.time <= sg.end)) return sg;
            if (!all && hits) return sg;
            const r = M.editSegmentWords(sg, String(args.word), act, args.value, !all);
            hits += r.hits; return r.seg;
          }).filter((sg) => sg.text.trim());
        }
        if (!hits) {
          const words = [...new Set(layers.flatMap((L) => (L.segments || []).flatMap((sg) => sg.text.split(/\s+/).map((w) => M.parseWord(w).text))))].slice(0, 60);
          throw new Error(`Das Wort „${args.word}“ kommt in den Untertiteln nicht vor. Vorhandene Wörter: ${words.join(', ')}`);
        }
        const verb = { underline: 'unterstrichen', highlight: 'hervorgehoben', strike: 'durchgestrichen', color: 'gefärbt', replace: 'ersetzt', remove: 'entfernt', plain: 'zurückgesetzt' }[act];
        const t = await edit(p, `„${args.word}“ ${verb} (${hits}×)`);
        return { content: [text(`✅ „${args.word}“ ${verb} – ${hits} Stelle(n).\n${t}`)] };
      }
      case 'report_progress': {
        if (!S.job || S.job.status !== 'running' || S.job.agent !== agent.name) startJob(agent.name, args.message || 'Arbeitet…', false);
        bumpJob(agent.name, args.message ? String(args.message).slice(0, 120) : null, M.clamp(M.num(args.percent, 0), 0, 99));
        return { content: [text(`✅ Fortschritt ${Math.round(S.job.percent)} % angezeigt.`)] };
      }
      case 'reply_to_user': {
        const j = S.job && S.job.status === 'running' && S.job.agent === agent.name ? S.job : null;
        const ms = j ? performance.now() - j.t0 : null;
        pushChat({ role: 'ai', agent: agent.name, text: String(args.message || '').slice(0, 4000), ms });
        endJob('Fertig');
        const live = isLive(agent);
        return { content: [text(`✅ Antwort im Vibeedit-Chat angezeigt${ms != null ? ` (Auftrag gesamt ${fmtMs(ms)})` : ''}.${live ? ' Rufe jetzt sofort wieder wait_for_user_request auf.' : ''}`)] };
      }
      default:
        throw new Error('Unbekanntes Tool: ' + name);
    }
  }
}

/* Live-Modus: KI wartet (Long-Poll) auf die nächste Anfrage aus dem Chat */
async function waitForUser(agentName, args, res) {
  const a = agentEntry(agentName); a.liveAt = Date.now(); a.liveEnded = false;
  if (S.job && S.job.status === 'running' && S.job.agent === a.name && S.job.fromChat) endJob('Fertig');
  const def = /claude code/i.test(a.name) ? 240 : 50;
  const timeout = M.clamp(M.num(args.timeout_sec, def), 5, 3600) * 1000;
  let l;
  const msgs = S.inbox.length ? S.inbox.splice(0) : await new Promise((resolve) => {
    l = { agent: a.name, resolve: null };
    const done = (v) => { if (!l.resolve) return; l.resolve = null; S.listeners = S.listeners.filter((x) => x !== l); clearTimeout(tm); clearInterval(beat); broadcast('live', liveInfo()); broadcast('agents', agentList()); resolve(v); };
    l.resolve = done;
    const tm = setTimeout(() => done(null), timeout);
    const beat = setInterval(() => { a.lastSeen = Date.now(); }, 10000);
    res.on('close', () => { if (!res.writableEnded) done(null); });
    S.listeners.push(l); broadcast('live', liveInfo()); broadcast('agents', agentList());
  });
  a.lastSeen = Date.now(); a.liveAt = Date.now();
  if (res.destroyed || res.writableEnded) { if (msgs) S.inbox.unshift(...msgs); broadcast('live', liveInfo()); return null; }
  if (!msgs) return { content: [text('⏳ Noch keine neue Anfrage im Vibeedit-Chat. Rufe wait_for_user_request sofort erneut auf (Live-Modus läuft weiter, bis der Nutzer „Stopp“ sagt).')] };
  for (const m of msgs) updateChat(m.id, { status: 'working', agent: a.name });
  const textAll = msgs.map((m) => m.text).join('\n');
  if (/^\s*(stopp?|stop live|live.?modus (beenden|aus)|beenden)\s*[.!]?\s*$/i.test(textAll)) {
    a.liveEnded = true; for (const m of msgs) updateChat(m.id, { status: 'done' });
    pushChat({ role: 'ai', agent: a.name, text: 'Live-Modus beendet. Sag mir in der Claude-App Bescheid, wenn ich wieder zuhören soll.' });
    broadcast('live', liveInfo()); broadcast('agents', agentList());
    return { content: [text('🛑 Der Nutzer hat den Live-Modus beendet. Rufe wait_for_user_request NICHT mehr auf.')] };
  }
  startJob(a.name, textAll.slice(0, 80), true, msgs.map((m) => m.id));
  broadcast('live', liveInfo());
  return { content: [text(`🗣️ Neue Anfrage aus dem Vibeedit-Chat (Video: ${S.video ? S.video.name + ', ' + (S.video.duration || 0).toFixed(1) + ' s – gilt fürs GANZE Video, außer eine Stelle wird genannt' : 'keins geladen'}; Wiedergabe bei ${S.playhead != null ? S.playhead.toFixed(2) + ' s' : '?'} nur für „hier/jetzt“):\n„${textAll}“\n\nBearbeite sie jetzt mit den Vibeedit-Tools. Bei längeren Aufträgen report_progress (Prozent). Zum Schluss reply_to_user (kurz, mit Zeitangabe) und danach sofort wieder wait_for_user_request.`)] };
}

/* ───────────────────────── HTTP ───────────────────────── */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.ogv': 'video/ogg' };

function readBody(req, limit = 60e6) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > limit) { reject(new Error('zu groß')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
const readJson = async (req) => JSON.parse((await readBody(req)).toString() || '{}');
const json = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(obj)); };

function serveRange(req, res, file) {
  const st = fs.statSync(file), type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (m) {
    let start = m[1] ? +m[1] : st.size - +m[2], end = m[1] && m[2] ? +m[2] : st.size - 1;
    if (!m[1]) end = st.size - 1;
    if (start >= st.size || start < 0) { res.writeHead(416, { 'content-range': `bytes */${st.size}` }); return res.end(); }
    end = Math.min(end, st.size - 1);
    res.writeHead(206, { 'content-type': type, 'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${st.size}`, 'content-length': end - start + 1 });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': st.size });
  fs.createReadStream(file).pipe(res);
}

function createServer(TOKEN) {
  return http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url, URL_BASE), p = u.pathname;
      const host = (req.headers.host || '').split(':')[0];
      if (!['localhost', '127.0.0.1'].includes(host)) { res.writeHead(403); return res.end(); } // Schutz gegen DNS-Rebinding
      const authed = req.headers['x-vibeedit-token'] === TOKEN || u.searchParams.get('token') === TOKEN;

      if (req.method === 'GET' && p === '/api/ping') return json(res, 200, { ok: true, app: 'vibeedit', version: VERSION, authed });
      if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
        const html = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8').replace('__VE_TOKEN__', TOKEN);
        res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store' }); return res.end(html);
      }
      if (req.method === 'GET' && !p.startsWith('/api/') && p !== '/events' && !p.startsWith('/media/')) {
        const file = path.normalize(path.join(PUB, decodeURIComponent(p)));
        if (!file.startsWith(PUB + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
        res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
        return fs.createReadStream(file).pipe(res);
      }
      if (!authed) { res.writeHead(401); return res.end(); }

      if (p === '/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        const id = u.searchParams.get('cid') || M.uid('b'), client = { id, res, hasVideo: false };
        S.clients.set(id, client); warmAuto();
        res.write(`retry: 1000\nevent: state\ndata: ${JSON.stringify(fullState())}\n\n`);
        const ka = setInterval(() => res.write(': ka\n\n'), 15000);
        req.on('close', () => { clearInterval(ka); if (S.clients.get(id) === client) S.clients.delete(id); for (const pd of [...S.pending.values()]) if (pd.client === client && pd.gone) pd.gone(); });
        return;
      }
      if (p === '/media/current' && S.video) return serveRange(req, res, S.video.path);

      if (req.method === 'POST' || (req.method === 'GET' && (p === '/api/ui/export/src' || p === '/api/ui/filmstrip'))) {
        switch (p) {
          case '/api/agent/call': {
            const b = await readJson(req);
            if (b.tool === 'wait_for_user_request') { const r = await waitForUser(b.agent, b.args || {}, res); return r && json(res, 200, r); }
            return json(res, 200, await callTool(b.tool, b.args || {}, b.agent));
          }
          case '/api/agent/prompt': return json(res, 200, { prompts: PROMPTS, live: LIVE_PROMPT });
          case '/api/ui/chat': {
            const b = await readJson(req), txt = String(b.text || '').trim();
            if (!txt) return json(res, 400, { error: 'leer' });
            if (b.playhead != null) S.playhead = +b.playhead;
            return json(res, 200, { msg: userMessage(txt), live: liveInfo() });
          }
          case '/api/ui/chat/clear': { S.chat = []; S.inbox = []; broadcast('chat-reset', {}); broadcast('live', liveInfo()); return json(res, 200, {}); }
          case '/api/ui/autocaptions': { const b = await readJson(req); return json(res, 200, await callTool('auto_captions', b, 'Du')); }
          case '/api/ui/aimode': { const b = await readJson(req); setAiMode(b.mode); return json(res, 200, { mode: aiMode() }); }
          case '/api/ui/closevideo': { S.video = null; S.project = M.defaultProject(); S.undo = []; S.redo = []; S.rev++; S.analysis = null; save(); broadcast('state', fullState()); activity({ agent: 'Du', kind: 'open', title: 'Video entfernt', status: 'done' }); return json(res, 200, {}); }
          case '/api/ui/provider': { const b = await readJson(req); setProvider(b.provider); return json(res, 200, { provider: provider() }); }
          case '/api/ui/gemini-key': {
            const b = await readJson(req), key = cleanGeminiKey(b.key), problem = geminiKeyProblem(key);
            if (problem) return json(res, 400, { error: problem });
            try { const model = await geminiPickModels(key); saveGeminiKey(key); setProvider('gemini'); return json(res, 200, { ok: true, model }); }
            catch (e) { return json(res, 400, { error: e.message }); }
          }
          case '/api/ui/update-check': { const v = updater ? await updater.check(true) : null; return json(res, 200, { version: VERSION, update: v, state: S.update || null }); }
          case '/api/ui/stop': { stopAuto(); return json(res, 200, {}); }
          case '/api/ui/newchat': { stopAuto(); S.auto.session = null; S.auto.knows = null; S.gem = null; setTimeout(warmAuto, 800); S.chat = []; S.inbox = []; broadcast('chat-reset', {}); broadcast('live', liveInfo()); return json(res, 200, {}); }
          case '/api/admin/agent-reload': { S.auto.noToken = false; stopAuto(); setTimeout(warmAuto, 800); return json(res, 200, { ok: true }); }
          case '/api/admin/shutdown': { json(res, 200, { ok: true }); setTimeout(() => process.exit(0), 100); return; }
          case '/api/ui/playhead': { const b = await readJson(req); S.playhead = +b.t; return json(res, 200, {}); }
          case '/api/agent/hello': { const b = await readJson(req); const a = agentEntry(b.agent); if (b.bye) a.lastSeen = 0; broadcast('agents', agentList()); broadcast('live', liveInfo()); return json(res, 200, { ok: true }); }
          case '/api/agent/tools': return json(res, 200, { tools: TOOLS, instructions: INSTRUCTIONS });
          case '/api/ui/project': {
            const b = await readJson(req);
            const rev = commit(b.project, b.label || 'Bearbeitet', 'Du');
            if (b.log !== false) activity({ agent: 'Du', kind: 'ui', title: b.label || 'Bearbeitet', status: 'done' });
            return json(res, 200, { rev });
          }
          case '/api/ui/undo': case '/api/ui/redo': {
            const r = await callTool(p.endsWith('undo') ? 'undo' : 'redo', {}, 'Du'); return json(res, 200, r);
          }
          case '/api/ui/ack': {
            const b = await readJson(req), c = S.clients.get(b.cid);
            if (c && b.videoRev != null) c.hasVideo = b.videoRev;
            S.ackWaiters = S.ackWaiters.filter((w) => (w.rev <= b.rev ? (w.resolve(), false) : true));
            return json(res, 200, { ok: true });
          }
          case '/api/ui/video-meta': {
            const b = await readJson(req);
            if (S.video && b.rev === S.video.rev) {
              Object.assign(S.video, { duration: b.duration, width: b.width, height: b.height });
              const c = S.clients.get(b.cid); if (c) c.hasVideo = b.rev;
              if (b.fresh) { S.project = M.normalize(S.project, b.duration); }
              save(); broadcast('video-meta', publicVideo()); setTimeout(wantAnalysis, 300);
              const ws = S.videoWaiters; S.videoWaiters = []; ws.forEach((f) => f());
            }
            return json(res, 200, { ok: true });
          }
          case '/api/ui/reply': {
            const b = await readJson(req), pend = S.pending.get(b.id);
            if (pend) { S.pending.delete(b.id); b.error ? pend.reject(new Error(b.error)) : pend.resolve(b.data || {}); }
            return json(res, 200, { ok: true });
          }
          case '/api/ui/export': {
            const b = await readJson(req);
            const job = await startExport(b, 'Du').catch((e) => ({ error: e.message }));
            return json(res, job.error ? 400 : 200, job.error ? job : { id: job.id, out: job.out });
          }
          case '/api/ui/export/plan': {
            const job = S.jobs.get(u.searchParams.get('id'));
            if (!job || job.status !== 'running') return json(res, 410, { error: 'Export nicht aktiv' });
            job.plan = String(await readBody(req)); job.tPlan = performance.now() - job.started;
            // Schon dekodierte Frames ohne Effekte direkt durchreichen
            job.q = job.q.filter((f) => { if (job.plan[f.i] === '0') { job.ready.set(f.i, f.buf); return false; } return true; });
            flushOut(job);
            return json(res, 200, { ok: true, render: (job.plan.match(/1/g) || []).length });
          }
          case '/api/ui/export/frames': {
            const job = S.jobs.get(u.searchParams.get('id'));
            const buf = await readBody(req, 2e9);
            if (!job || job.status !== 'running' || !job.proc) return json(res, 410, { error: 'Export nicht aktiv' });
            for (let o = 0; o + 8 <= buf.length;) { const i = buf.readUInt32LE(o), n = buf.readUInt32LE(o + 4); if (n === job.FB) job.ready.set(i, buf.subarray(o + 8, o + 8 + n)); o += 8 + n; }
            await flushOut(job);
            return json(res, 200, { ok: true });
          }
          case '/api/ui/export/src': {
            const job = S.jobs.get(u.searchParams.get('id'));
            if (!job || job.status !== 'running' || !job.dec) return json(res, 410, { error: 'Export nicht aktiv' });
            const fr = await nextSourceFrames(job, M.clamp(+u.searchParams.get('n') || 1, 1, Math.max(2, Math.floor(64e6 / job.FB))));
            if (!fr.length) { res.writeHead(204); return res.end(); }
            const parts = []; for (const f of fr) { const h = Buffer.alloc(8); h.writeUInt32LE(f.i, 0); h.writeUInt32LE(f.buf.length, 4); parts.push(h, f.buf); }
            const body = Buffer.concat(parts);
            res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': body.length, 'cache-control': 'no-store' }); return res.end(body);
          }
          case '/api/ui/filmstrip': {
            if (!S.ffmpeg || !S.video || !S.video.duration) return json(res, 404, {});
            const n = M.clamp(+u.searchParams.get('n') || 10, 1, 60), h = M.clamp(+u.searchParams.get('h') || 60, 20, 200);
            const args = ['-hide_banner', '-loglevel', 'error', '-i', S.video.path, '-an', '-vf', `fps=${n / S.video.duration},scale=-2:${h},tile=${n}x1`, '-frames:v', '1', '-q:v', '4', '-f', 'image2pipe', '-c:v', 'mjpeg', '-'];
            const out = await new Promise((resolve) => execFile(S.ffmpeg, args, { encoding: 'buffer', maxBuffer: 50e6 }, (err, so) => resolve(err ? null : so)));
            if (!out || !out.length) return json(res, 500, {});
            res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'no-store' }); return res.end(out);
          }
          case '/api/ui/export/progress': {
            const b = await readJson(req), job = S.jobs.get(b.id);
            if (job && job.status === 'running') { job.progress = b.progress; activity({ id: job.act.id, progress: b.progress, detail: `Aufnahme ${Math.round(b.progress * 100)} %` }); }
            return json(res, 200, { ok: true });
          }
          case '/api/ui/export/upload': {
            const job = S.jobs.get(u.searchParams.get('id'));
            if (!job) return json(res, 404, {});
            const ext = (u.searchParams.get('ext') || 'webm').replace(/\W/g, '');
            if (!job.out.endsWith('.' + ext)) job.out = uniquePath(job.out.replace(/\.\w+$/, '.' + ext));
            await new Promise((resolve, reject) => { const w = fs.createWriteStream(job.out); req.pipe(w); w.on('finish', resolve); w.on('error', reject); });
            doneJob(job);
            return json(res, 200, { out: job.out });
          }
          case '/api/ui/export/fail': {
            const b = await readJson(req), job = S.jobs.get(b.id); if (job) failJob(job, b.error || 'Abgebrochen');
            return json(res, 200, {});
          }
          case '/api/ui/reveal': {
            const b = await readJson(req);
            if (b.path && fs.existsSync(b.path) && process.platform === 'darwin') { const c = spawn('open', ['-R', b.path], { stdio: 'ignore', detached: true }); c.on('error', () => {}); c.unref(); }
            return json(res, 200, {});
          }
        }
      }
      if (req.method === 'PUT' && p === '/api/ui/transcribe') {
        // Spracheingabe lokal mit whisper.cpp (funktioniert in jedem Browser, ohne Internet)
        if (!S.ffmpeg || !S.whisper) return json(res, 501, { error: 'whisper/ffmpeg fehlt' });
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibeedit-mic-'));
        try {
          const src = path.join(tmpDir, 'in.webm'), wav = path.join(tmpDir, 'in.wav'), out = path.join(tmpDir, 'out');
          fs.writeFileSync(src, await readBody(req, 30e6));
          await run(S.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', src, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wav]);
          const mfile = await micModel();
          const t0 = performance.now();
          await run(S.whisper, ['-m', mfile, '-f', wav, '-l', 'de', '-nt', '-oj', '-of', out, '-t', String(Math.max(2, Math.min(8, os.cpus().length))), '--prompt', MIC_PROMPT]);
          const j = JSON.parse(fs.readFileSync(out + '.json', 'utf8'));
          const textOut = cleanMicText((j.transcription || []).map((x) => String(x.text || '')));
          log(`Sprache erkannt in ${((performance.now() - t0) / 1000).toFixed(1)} s (${path.basename(mfile)}): ${textOut.slice(0, 80)}`);
          return json(res, 200, { text: textOut });
        } catch (e) { return json(res, 500, { error: e.message }); } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
      }
      if (req.method === 'PUT' && p === '/api/ui/upload') {
        const name = path.basename(u.searchParams.get('name') || 'video.mp4').replace(/[^\w.\-äöüÄÖÜß ]+/g, '_');
        const file = path.join(MEDIA, Date.now() + '-' + name);
        await new Promise((resolve, reject) => { const w = fs.createWriteStream(file); req.pipe(w); w.on('finish', resolve); w.on('error', reject); });
        setVideo(file, name);
        activity({ agent: 'Du', kind: 'open', title: 'Video geöffnet', detail: name, status: 'done' });
        return json(res, 200, { ok: true });
      }
      res.writeHead(404); res.end();
    } catch (e) {
      json(res, 500, { error: e.message });
    }
  });
}

function start() {
  const TOKEN = getToken();
  load(); detectFfmpeg(); detectWhisper(); detectClaude();
  process.on('exit', () => { try { S.auto.proc && S.auto.proc.kill('SIGTERM'); } catch {} });
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => process.exit(0));
  const server = createServer(TOKEN);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, HOST, () => {
      // zusätzlich IPv6-Loopback, damit „localhost“ in jedem Browser funktioniert
      const v6 = createServer(TOKEN); v6.on('error', () => {}); v6.listen(PORT, '::1');
      startUpdates();
      resolve(server);
    });
  });
}

/* ───────────────────────── Automatische Updates ───────────────────────── */
let updater = null;
function startUpdates() {
  try {
    updater = require('./updater').startAutoUpdate({
      version: VERSION,
      enabled: () => settings.autoUpdate !== false,
      isBusy: () => !!(S.auto.turn || S.analyzing || [...S.jobs.values()].some((j) => j.status === 'running')),
      log, logFile: path.join(HOME, 'server.log'),
      onState: (u) => { S.update = u; broadcast('update', u); if (u.status === 'restarting') activity({ agent: 'Vibeedit', kind: 'update', title: `Update auf ${u.version} installiert`, status: 'done' }); },
    });
  } catch (e) { log('Auto-Update nicht verfügbar: ' + e.message); }
}

/* ───────────────────────── Client (für MCP-Prozesse) ───────────────────────── */
function request(method, p, body, signal) {
  const TOKEN = getToken();
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = http.request({ host: HOST, port: PORT, path: p, method, signal, headers: { host: 'localhost', 'x-vibeedit-token': TOKEN, ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}) } }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => { try { resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString() || '{}') }); } catch (e) { reject(e); } });
    });
    req.on('error', reject);
    req.setTimeout(65 * 60 * 1000, () => req.destroy(new Error('Timeout')));
    if (data) req.write(data);
    req.end();
  });
}
async function pingInfo() { try { const r = await request('GET', '/api/ping'); return r.body.app === 'vibeedit' ? r.body : null; } catch { return null; } }
async function ping() { const b = await pingInfo(); return !!(b && b.authed); }
// Läuft noch eine ältere Vibeedit-Version (z. B. nach einem Update)? Dann beenden, damit die neue startet.
async function stopOldServer() {
  try { await request('POST', '/api/admin/shutdown', {}); } catch {}
  for (let i = 0; i < 20; i++) { await sleep(150); if (!(await pingInfo())) return; }
  if (process.platform !== 'win32') {
    await new Promise((r) => execFile('lsof', ['-ti', `tcp:${PORT}`, '-sTCP:LISTEN'], (err, so) => {
      for (const pid of String(so || '').split(/\s+/).filter(Boolean)) { try { if (+pid !== process.pid) process.kill(+pid, 'SIGTERM'); } catch {} }
      r();
    }));
    for (let i = 0; i < 20; i++) { await sleep(150); if (!(await pingInfo())) return; }
  }
}
async function ensureServer() {
  const info = await pingInfo();
  if (info && info.authed && info.version === VERSION) return true;
  if (info) await stopOldServer();
  // Server als eigenständigen Hintergrundprozess starten – er läuft weiter, auch wenn die KI-App geschlossen wird.
  // Ausgaben ins Protokoll ~/.vibeedit/server.log (bei über 5 MB neu beginnen)
  let fd = 'ignore';
  try {
    fs.mkdirSync(HOME, { recursive: true });
    const lf = path.join(HOME, 'server.log');
    try { if (fs.statSync(lf).size > 5e6) fs.renameSync(lf, lf + '.old'); } catch {}
    fd = fs.openSync(lf, 'a');
  } catch {}
  const child = spawn(process.execPath, [path.join(__dirname, 'server.js'), '--background'], { detached: true, stdio: ['ignore', fd, fd], env: process.env });
  child.unref(); if (typeof fd === 'number') fs.closeSync(fd);
  for (let i = 0; i < 80; i++) { await sleep(150); if (await ping()) return true; }
  throw new Error(`Vibeedit konnte nicht starten: Port ${PORT} ist von einem anderen Programm belegt. Setze in der MCP-Konfiguration env VIBEEDIT_PORT auf einen freien Port (z. B. 7338).`);
}

module.exports = { start, ensureServer, ping, pingInfo, stopOldServer, request, TOOLS, INSTRUCTIONS, LIVE_PROMPT, PROMPTS, URL_BASE, PORT, VERSION, openBrowser, EXPORT_DIR, groupWords, parseWhisperJson };
