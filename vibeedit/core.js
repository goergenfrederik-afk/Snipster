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

TYPEN:
- text: {text ("\\n" = Zeilenumbruch), x, y, size (Anteil Bildhöhe, z.B. 0.045), color, bg (Pillen-Hintergrund|null), stroke, weight, anim: "pop"|"fade"|"slide"|"typewriter"|"none", track?:[{t,x,y}]}
- captions: TikTok-Untertitel, aktuelles Wort hervorgehoben. {segments:[{start,end,text}], y:0.74, size:0.052, color, highlightColor:"#ffd400", box:false, uppercase:true}
- highlight: Objekte farbig markieren. {color:"#ff2d2d", alpha:0.45, shape:"box"|"ellipse"|"outline"|"brackets", objects:[{label?, track:[{t,x,y,w,h}]}]}
- spotlight: alles abdunkeln außer Objekten. {dim:0.6, shape:"ellipse"|"box", objects:[{track:[{t,x,y,w,h}]}]}
- blur: Bereiche verpixeln/weichzeichnen (Gesichter, Kennzeichen). {mode:"pixelate"|"blur", amount:0.03, objects:[{track:[{t,x,y,w,h}]}]}
- line: Linie/Pfeil, wächst beim Erscheinen. {x1,y1,x2,y2 ODER track:[{t,x1,y1,x2,y2}], color, width:0.005, arrow:true, dash:false}
- trail: Schweif hinter einem Objekt. {color, colorBySpeed:true (grün=langsam, rot=schnell), seconds:1.5, width:0.008, objects:[{track:[{t,x,y}]}]}
- tag: Namens-/Tempo-Label mit Linie zum Objekt. {dx:0.1, dy:-0.03, size:0.016, objects:[{num?, label, color?, track:[{t,x,y,v?}]}]}  (v = km/h)
- minimap: Streckenkarte. {x,y,w,h (oben links, Anteil), title, subtitle, path:[{x,y}] (0..1 innerhalb der Karte, 20–40 Punkte), closed:true, dots:[{label,color,track:[{t,p}]}]}  (p = Position 0..1 entlang der Strecke)
- progress: Fortschrittsbalken. {position:"top"|"bottom", color, height:0.006}
- zoom: Kamerafahrt/Zoom. {track:[{t,x,y,scale}] ODER x,y,scale; fade:0.5 = weiche Ein-/Ausfahrt}
GLOBAL (set_globals): filter {brightness,contrast,saturate (1=normal), blur(px), grayscale, sepia (0..1), hue (Grad), vignette (0..1)}, speed 0.25..4, trim {start,end}.`;

const INSTRUCTIONS = `Vibeedit ist ein lokaler Video-Editor mit Live-Vorschau im Browser. Du bearbeitest das Video des Nutzers über diese Tools; jede Änderung erscheint sofort in der Vorschau.

ABLAUF:
1. vibeedit_status aufrufen. Ist kein Video geladen: open_video mit dem Dateipfad (oder den Nutzer bitten, das Video in die Vorschau zu ziehen).
2. get_frames, um das Video zu SEHEN, bevor du Objekte markierst. Für Tracking genug Frames im relevanten Zeitraum anfordern (ca. alle 0,5 s).
3. Änderungen mit add_layer / update_layer / remove_layer / set_globals machen (kleine, gezielte Änderungen statt alles neu).
4. Mit get_frames(rendered:true) prüfen, ob es gut aussieht, und nachbessern.
5. Auf Wunsch export_video.

WICHTIG – GESCHWINDIGKEIT: Jede Tool-Antwort enthält Zeitangaben (⚡ verarbeitet, Vorschau aktualisiert, Gesamtzeit des Auftrags). Sag dem Nutzer nach jeder Bearbeitung kurz, wie schnell es ging, z. B. „Fertig – Vorschau in 0,04 s aktualisiert, Auftrag gesamt 12,3 s“.

Antworte dem Nutzer auf Deutsch, kurz.

${SCHEMA}`;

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
const publicVideo = () => S.video && { name: S.video.name, rev: S.video.rev, duration: S.video.duration, width: S.video.width, height: S.video.height, path: S.video.path };
const agentList = () => [...S.agents.values()].filter((a) => a.name !== 'Du' && Date.now() - a.lastSeen < 45000).map((a) => ({ name: a.name, kind: a.kind, busy: !!a.busy }));
function fullState() {
  return { project: S.project, rev: S.rev, video: publicVideo(), canUndo: S.undo.length > 0, canRedo: S.redo.length > 0, agents: agentList(), activity: S.activity.slice(-60), ffmpeg: !!S.ffmpeg, stats: statsOut(), exportDir: EXPORT_DIR, version: VERSION, setup: { node: process.execPath, mcp: path.join(__dirname, 'mcp.js'), dir: __dirname, platform: process.platform } };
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

/* ───────────────────────── Browser-Kommandos ───────────────────────── */
function pickClient() {
  const list = [...S.clients.values()];
  return list.filter((c) => c.hasVideo).pop() || list.pop();
}
function sendCmd(type, args = {}, timeout = 30000) {
  const c = pickClient();
  if (!c) return Promise.reject(new Error('Die Vorschau ist nicht geöffnet.'));
  const id = M.uid('c');
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { S.pending.delete(id); reject(new Error('Die Vorschau hat nicht rechtzeitig geantwortet.')); }, timeout);
    S.pending.set(id, { resolve: (d) => { clearTimeout(timer); resolve(d); }, reject: (e) => { clearTimeout(timer); reject(e); } });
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
    execFile(cands[i], ['-version'], (err) => { if (err) next(i + 1); else { S.ffmpeg = cands[i]; broadcast('ffmpeg', true); } });
  })(0);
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
  const job = { id: M.uid('x'), status: 'running', progress: 0, started: performance.now(), mode: useFf ? 'ffmpeg' : 'record', frames, fps, agent, out: exportTarget(opts.path, useFf ? 'mp4' : 'webm') };
  S.jobs.set(job.id, job);
  job.act = activity({ agent: agent || 'Du', kind: 'export', title: 'Export läuft', detail: path.basename(job.out), status: 'running', progress: 0 });
  if (useFf) {
    const args = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', '-',
      '-ss', String(ts), '-t', String(srcDur), '-i', S.video.path, '-map', '0:v', '-map', '1:a?',
      '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18',
      '-c:a', 'aac', '-b:a', '192k', ...(p.speed !== 1 ? ['-filter:a', atempo(p.speed)] : []), '-shortest', '-movflags', '+faststart', job.out];
    job.proc = spawn(S.ffmpeg, args, { stdio: ['pipe', 'ignore', 'pipe'] });
    job.err = '';
    job.proc.stderr.on('data', (d) => { job.err += d; });
    job.proc.stdin.on('error', () => {});
    job.proc.on('error', (e) => failJob(job, 'ffmpeg konnte nicht gestartet werden: ' + e.message));
    job.exit = new Promise((r) => job.proc.on('close', (code) => r(code)));
    startDecoder(job, ts, srcDur, fps / p.speed);
  }
  job.done = new Promise((resolve) => { job.finish = resolve; });
  sendCmd('export', { id: job.id, mode: job.mode, fps, frames, start: ts, speed: p.speed }, 6 * 3600 * 1000)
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
function startDecoder(job, ts, srcDur, rate) {
  const W = S.video.width - (S.video.width % 2), Hh = S.video.height - (S.video.height % 2);
  job.q = []; job.decDone = false; job.srcWaiters = [];
  job.dec = spawn(S.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-ss', String(ts), '-t', String(srcDur), '-i', S.video.path, '-an',
    '-vf', `fps=${rate},scale=${W}:${Hh}`, '-q:v', '2', '-f', 'image2pipe', '-c:v', 'mjpeg', '-'], { stdio: ['ignore', 'pipe', 'ignore'] });
  job.dec.on('error', (e) => failJob(job, 'ffmpeg-Decoder: ' + e.message));
  let acc = Buffer.alloc(0);
  const wake = () => { const w = job.srcWaiters; job.srcWaiters = []; w.forEach((f) => f()); };
  job.dec.stdout.on('data', (chunk) => {
    acc = acc.length ? Buffer.concat([acc, chunk]) : chunk;
    for (;;) {
      const end = jpegEnd(acc);
      if (end === -2) { acc = Buffer.alloc(0); break; }
      if (end < 0) break;
      job.q.push(Buffer.from(acc.subarray(0, end))); acc = acc.subarray(end);
    }
    if (job.q.length > 24) job.dec.stdout.pause();
    wake();
  });
  job.dec.on('close', () => { job.decDone = true; wake(); });
}
async function nextSourceFrame(job) {
  while (!job.q.length && !job.decDone && job.status === 'running') await new Promise((r) => job.srcWaiters.push(r));
  const f = job.q.shift();
  if (job.q.length < 8 && job.dec) job.dec.stdout.resume();
  return f || null;
}

async function finishFfmpeg(job) {
  job.proc.stdin.end();
  const code = await job.exit;
  if (code !== 0) return failJob(job, 'ffmpeg-Fehler: ' + job.err.slice(-300));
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
  if (job.status === 'done') return `✅ Export fertig: ${job.out}\n⚡ Dauer: ${fmtMs(job.ms)} (${job.frames} Frames, ${job.fps} fps, ${job.mode === 'ffmpeg' ? 'H.264-MP4 mit Originalton' : 'Browser-Aufnahme'})`;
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
  { name: 'vibeedit_status', description: 'Zeigt den Zustand des Editors: geladenes Video (Name, Länge, Auflösung), Ebenen, ob die Vorschau offen ist. Immer zuerst aufrufen.', inputSchema: { type: 'object', properties: {} } },
  { name: 'open_video', description: 'Lädt eine Videodatei vom Mac in den Editor (ersetzt das aktuelle Projekt). Öffnet bei Bedarf die Vorschau im Browser.', inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Absoluter Pfad oder ~/…' } }, required: ['path'] } },
  { name: 'get_frames', description: 'Liefert Standbilder des Videos als Bilder mit Zeitstempel, damit du siehst, was passiert (Positionen für Tracking schätzen). rendered:true zeigt das Ergebnis MIT allen Bearbeitungen (zur Kontrolle).', inputSchema: { type: 'object', properties: { count: { type: 'number', description: 'Anzahl Frames (1–30, Standard 8), gleichmäßig verteilt' }, start: { type: 'number' }, end: { type: 'number' }, times: { type: 'array', items: { type: 'number' }, description: 'Genaue Zeitpunkte statt count' }, rendered: { type: 'boolean' }, width: { type: 'number', description: 'Bildbreite in px (Standard 640)' } } } },
  { name: 'get_project', description: 'Gibt das komplette Projekt (Ebenen, Filter, Tempo, Zuschnitt) als JSON zurück.', inputSchema: { type: 'object', properties: {} } },
  { name: 'add_layer', description: 'Fügt eine Ebene hinzu (Text, Untertitel, Markierung, Spotlight, Verpixeln, Linie, Schweif, Label, Minimap, Fortschritt, Zoom). Schema:\n' + SCHEMA, inputSchema: { type: 'object', properties: { layer: { type: 'object', description: 'Ebene laut Schema' } }, required: ['layer'] } },
  { name: 'update_layer', description: 'Ändert eine Ebene. patch wird oberflächlich gemerged (Arrays wie objects/track werden ersetzt).', inputSchema: { type: 'object', properties: { id: { type: 'string' }, patch: { type: 'object' } }, required: ['id', 'patch'] } },
  { name: 'remove_layer', description: 'Entfernt eine oder mehrere Ebenen.', inputSchema: { type: 'object', properties: { id: { type: 'string' }, ids: { type: 'array', items: { type: 'string' } } } } },
  { name: 'set_globals', description: 'Setzt globale Einstellungen: filter {brightness,contrast,saturate,blur,grayscale,sepia,hue,vignette}, speed (0.25–4), trim {start,end}. Nur übergebene Werte ändern sich.', inputSchema: { type: 'object', properties: { filter: { type: 'object' }, speed: { type: 'number' }, trim: { type: 'object' } } } },
  { name: 'set_project', description: 'Ersetzt das gesamte Projekt (für große Umbauten). Format wie get_project.', inputSchema: { type: 'object', properties: { project: { type: 'object' } }, required: ['project'] } },
  { name: 'undo', description: 'Macht die letzte(n) Änderung(en) rückgängig.', inputSchema: { type: 'object', properties: { steps: { type: 'number' } } } },
  { name: 'redo', description: 'Stellt rückgängig gemachte Änderungen wieder her.', inputSchema: { type: 'object', properties: { steps: { type: 'number' } } } },
  { name: 'control_preview', description: 'Steuert die Vorschau: play, pause oder seek (springt zu time).', inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['play', 'pause', 'seek'] }, time: { type: 'number' } }, required: ['action'] } },
  { name: 'export_video', description: 'Exportiert das bearbeitete Video. Mit ffmpeg: H.264-MP4 mit Originalton, schneller als Echtzeit. Ohne ffmpeg: Aufnahme im Browser (WebM, Echtzeit). Wartet bis ca. 50 s; danach export_status nutzen.', inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Zieldatei oder Ordner (optional, Standard ~/Movies/Vibeedit)' }, fps: { type: 'number' } } } },
  { name: 'export_status', description: 'Status eines laufenden Exports.', inputSchema: { type: 'object', properties: { id: { type: 'string' } } } },
];

const text = (t) => ({ type: 'text', text: t });
const layerSummary = (L) => `${L.id} · ${M.TYPES[L.type].label} „${L.name}“ ${L.start.toFixed(1)}–${Math.min(L.end, 9999).toFixed(1)} s${L.visible === false ? ' (ausgeblendet)' : ''}`;

async function callTool(name, args = {}, agentName) {
  const agent = agentEntry(agentName);
  const t0 = performance.now(), now = Date.now();
  if (now - agent.lastCall > 30000) agent.taskStart = now;
  agent.lastCall = now;
  const taskMs = () => Date.now() - agent.taskStart;
  const timing = (proc, prev) => `⚡ verarbeitet in ${fmtMs(proc)}${prev != null ? ` · Vorschau aktualisiert nach ${fmtMs(prev)}` : ' · (Vorschau nicht geöffnet)'} · Auftrag bisher ${fmtMs(taskMs())}`;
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
          `Tempo ${S.project.speed}× · Zuschnitt ${S.project.trim.start}–${S.project.trim.end ?? 'Ende'} s · Filter: ${JSON.stringify(S.project.filter)}`,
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
        const t = await edit(p, 'Look & Tempo angepasst');
        return { content: [text(`✅ Übernommen: Tempo ${M.normalize(p).speed}×, Zuschnitt ${JSON.stringify(M.normalize(p).trim)}, Filter ${JSON.stringify(M.normalize(p).filter)}\n${t}`)] };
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
      default:
        throw new Error('Unbekanntes Tool: ' + name);
    }
  }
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
        S.clients.set(id, client);
        res.write(`retry: 1000\nevent: state\ndata: ${JSON.stringify(fullState())}\n\n`);
        const ka = setInterval(() => res.write(': ka\n\n'), 15000);
        req.on('close', () => { clearInterval(ka); if (S.clients.get(id) === client) S.clients.delete(id); });
        return;
      }
      if (p === '/media/current' && S.video) return serveRange(req, res, S.video.path);

      if (req.method === 'POST' || (req.method === 'GET' && (p === '/api/ui/export/src' || p === '/api/ui/filmstrip'))) {
        switch (p) {
          case '/api/agent/call': { const b = await readJson(req); return json(res, 200, await callTool(b.tool, b.args || {}, b.agent)); }
          case '/api/agent/hello': { const b = await readJson(req); const a = agentEntry(b.agent); if (b.bye) a.lastSeen = 0; broadcast('agents', agentList()); return json(res, 200, { ok: true }); }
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
              save(); broadcast('video-meta', publicVideo());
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
          case '/api/ui/export/frame': {
            const job = S.jobs.get(u.searchParams.get('id'));
            const buf = await readBody(req);
            if (!job || job.status !== 'running' || !job.proc) return json(res, 410, { error: 'Export nicht aktiv' });
            const ok = job.proc.stdin.write(buf);
            if (!ok) await new Promise((r) => job.proc.stdin.once('drain', r));
            const i = +u.searchParams.get('i') || 0;
            job.progress = (i + 1) / job.frames;
            if (i % 10 === 0 || i + 1 === job.frames) activity({ id: job.act.id, progress: job.progress, detail: `${i + 1}/${job.frames} Frames · ${fmtMs(performance.now() - job.started)}` });
            return json(res, 200, { ok: true });
          }
          case '/api/ui/export/src': {
            const job = S.jobs.get(u.searchParams.get('id'));
            if (!job || job.status !== 'running' || !job.dec) return json(res, 410, { error: 'Export nicht aktiv' });
            const f = await nextSourceFrame(job);
            if (!f) { res.writeHead(204); return res.end(); }
            res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': f.length, 'cache-control': 'no-store' }); return res.end(f);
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
  load(); detectFfmpeg();
  const server = createServer(TOKEN);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, HOST, () => {
      // zusätzlich IPv6-Loopback, damit „localhost“ in jedem Browser funktioniert
      const v6 = createServer(TOKEN); v6.on('error', () => {}); v6.listen(PORT, '::1');
      resolve(server);
    });
  });
}

/* ───────────────────────── Client (für MCP-Prozesse) ───────────────────────── */
function request(method, p, body) {
  const TOKEN = getToken();
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = http.request({ host: HOST, port: PORT, path: p, method, headers: { host: 'localhost', 'x-vibeedit-token': TOKEN, ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}) } }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => { try { resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString() || '{}') }); } catch (e) { reject(e); } });
    });
    req.on('error', reject);
    req.setTimeout(10 * 60 * 1000, () => req.destroy(new Error('Timeout')));
    if (data) req.write(data);
    req.end();
  });
}
async function ping() { try { const r = await request('GET', '/api/ping'); return r.body.app === 'vibeedit' && r.body.authed; } catch { return false; } }
async function ensureServer() {
  if (await ping()) return true;
  // Server als eigenständigen Hintergrundprozess starten – er läuft weiter, auch wenn die KI-App geschlossen wird.
  const child = spawn(process.execPath, [path.join(__dirname, 'server.js'), '--background'], { detached: true, stdio: 'ignore', env: process.env });
  child.unref();
  for (let i = 0; i < 40; i++) { await sleep(150); if (await ping()) return true; }
  throw new Error(`Vibeedit konnte nicht starten: Port ${PORT} ist von einem anderen Programm belegt. Setze in der MCP-Konfiguration env VIBEEDIT_PORT auf einen freien Port (z. B. 7338).`);
}

module.exports = { start, ensureServer, ping, request, TOOLS, INSTRUCTIONS, URL_BASE, PORT, VERSION, openBrowser, EXPORT_DIR };
