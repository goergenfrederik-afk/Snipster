'use strict';
/* Vibeedit – Editor-Oberfläche */
const { TYPES, EFFECTS, normalize, normalizeLayer, uid, num, clamp, DEFAULT_FILTER, parseWord, editSegmentWords } = VEModel;
const { renderFrame } = VERender;
const $ = (id) => document.getElementById(id);
const TOKEN = window.VE_TOKEN;
const CID = sessionStorage.veCid || (sessionStorage.veCid = uid('b'));
const H = { 'content-type': 'application/json', 'x-vibeedit-token': TOKEN };
const api = (p, body) => fetch(p, { method: 'POST', headers: H, body: JSON.stringify(body || {}) }).then((r) => r.json().catch(() => ({})));

const st = {
  project: VEModel.defaultProject(), rev: 0, video: null, canUndo: false, canRedo: false, agents: [], activity: [], ffmpeg: false,
  stats: {}, setup: null, exportDir: '', selected: null, loadedRev: null, loop: true, exportJob: null, inspDirty: false,
  chat: [], live: { listening: [], live: [], queued: 0 }, job: null, whisper: false, compare: false, localProg: null, exportProg: null,
};

const video = document.createElement('video'); video.playsInline = true; video.preload = 'auto';
const cap = document.createElement('video'); cap.playsInline = true; cap.preload = 'auto'; cap.muted = true;
const thumbV = document.createElement('video'); thumbV.preload = 'auto'; thumbV.muted = true;
const canvas = $('canvas'), ctx = canvas.getContext('2d');

/* ───────── Hilfen ───────── */
const dur = () => (st.loadedRev && isFinite(video.duration) ? video.duration : (st.video && st.video.duration) || 0);
const trimStart = () => st.project.trim.start || 0;
const trimEnd = () => Math.min(st.project.trim.end ?? dur(), dur());
const pad = (n, l = 2) => String(n).padStart(l, '0');
const tc = (t) => { t = Math.max(0, t || 0); const m = Math.floor(t / 60), s = t - m * 60; return `${pad(m)}:${pad(Math.floor(s))}.${pad(Math.floor((s % 1) * 100))}`; };
const fmtMs = (ms) => (ms == null ? '–' : ms < 1 ? '<1 ms' : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 2 : 1).replace('.', ',')} s`);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) { if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v != null && v !== false) e.setAttribute(k, v === true ? '' : v); }
  for (const k of kids.flat()) if (k != null) e.append(k.nodeType ? k : document.createTextNode(k));
  return e;
};
const getLayer = (id) => st.project.layers.find((l) => l.id === id);
const agentKind = (name) => (/claude/i.test(name) ? 'claude' : /codex|chatgpt|openai/i.test(name) ? 'codex' : name === 'Du' ? 'me' : 'other');
const avatarTxt = (name) => (name === 'Du' ? 'Du' : /codex/i.test(name) ? 'Cx' : /claude code/i.test(name) ? 'CC' : (name || 'K')[0].toUpperCase());
function seekEl(v, t) {
  return new Promise((res) => {
    if (Math.abs(v.currentTime - t) < 1e-4 && v.readyState >= 2) return res();
    const done = () => { clearTimeout(to); v.removeEventListener('seeked', done); res(); };
    const to = setTimeout(done, 4000);
    v.addEventListener('seeked', done); v.currentTime = t;
  });
}
const whenReady = (v) => (v.readyState >= 2 ? Promise.resolve() : new Promise((r) => v.addEventListener('loadeddata', r, { once: true })));

/* ───────── Toasts ───────── */
function toast(html, { ms, err, action, timeout = 3800 } = {}) {
  const t = el('div', { class: 'toast' + (err ? ' err' : '') });
  t.innerHTML = `<span>${html}</span>` + (ms ? `<span class="ms">⚡ ${ms}</span>` : '');
  if (action) t.append(el('button', { onclick: action.fn }, action.label));
  $('toasts').append(t);
  while ($('toasts').children.length > 2) $('toasts').firstChild.remove();
  setTimeout(() => { t.style.transition = 'opacity .3s'; t.style.opacity = 0; setTimeout(() => t.remove(), 300); }, timeout);
}

/* ───────── Verbindung zum Server ───────── */
function connect() {
  const es = new EventSource(`/events?token=${TOKEN}&cid=${CID}`);
  const on = (n, f) => es.addEventListener(n, (e) => f(JSON.parse(e.data)));
  on('state', applyState);
  on('project', (d) => {
    st.canUndo = d.canUndo; st.canRedo = d.canRedo; updateUndo();
    const before = new Set(st.project.layers.map((l) => l.id));
    setProject(d.project, d.rev);
    if (d.source && d.source !== 'Du') {
      $('canvas').classList.add('glow'); setTimeout(() => $('canvas').classList.remove('glow'), 900);
      st.project.layers.filter((l) => !before.has(l.id)).forEach((l) => { const n = document.querySelector(`.layer[data-id="${l.id}"]`); if (n) n.classList.add('flash'); });
    }
  });
  on('activity', upsertActivity);
  on('agents', (a) => { st.agents = a; renderAgents(); renderConnect(); });
  on('busy', setWorking);
  on('stats', (s) => { st.stats = s; renderStats(); });
  on('video-meta', (v) => { st.video = v; renderDoc(); });
  on('ffmpeg', () => { st.ffmpeg = true; renderConnect(); });
  on('cmd', handleCmd);
  on('chat', upsertChat);
  on('chat-reset', () => { st.chat = []; renderChat(); });
  on('live', (l) => { st.live = l; renderLive(); renderConnect(); });
  on('job', (j) => { st.job = j; jobChanged(); });
  on('whisper', () => { st.whisper = true; renderConnect(); });
  on('update', (u) => {
    if (u.status === 'installing') toast(`⬇️ Update auf Version ${u.version} wird installiert…`);
    else if (u.status === 'restarting') toast(`✅ Update ${u.version} installiert – Vibeedit startet neu…`);
    else if (u.status === 'error') toast('Update fehlgeschlagen: ' + esc(u.error || ''), { err: true });
  });
  es.onopen = () => document.body.classList.remove('offline');
  es.onerror = () => document.body.classList.add('offline');
}

function applyState(d) {
  // Nach einem automatischen Update läuft eine neue Server-Version → Seite neu laden, damit alles zusammenpasst
  if (st.version && d.version && d.version !== st.version) { location.reload(); return; }
  Object.assign(st, { video: d.video, canUndo: d.canUndo, canRedo: d.canRedo, agents: d.agents, activity: d.activity || [], ffmpeg: d.ffmpeg, stats: d.stats || {}, setup: d.setup, exportDir: d.exportDir, chat: d.chat || [], live: d.live || st.live, version: d.version, job: d.job && d.job.status === 'running' ? d.job : null, whisper: d.whisper });
  if (!st.video || st.video.rev !== st.loadedRev) loadVideo();
  setProject(d.project, d.rev);
  updateUndo(); renderAgents(); renderStats(); renderFeed(); renderConnect(); renderDoc(); renderChat(); renderLive(); jobChanged();
}

function setProject(p, rev) {
  st.project = normalize(p, dur());
  st.rev = rev;
  video.playbackRate = st.project.speed;
  if (st.selected && st.selected !== '__video' && !getLayer(st.selected)) st.selected = null;
  renderTlBar();
  drawNow();
  renderLayers(); renderTimeline();
  if (document.activeElement && $('inspector').contains(document.activeElement)) st.inspDirty = true; else renderInspector();
  $('speedPill').hidden = st.project.speed === 1; $('speedPill').textContent = st.project.speed + '×';
  $('bCompare').hidden = !st.project.enhance.enabled || !st.loadedRev;
  renderFxState();
  api('/api/ui/ack', { cid: CID, rev, videoRev: st.loadedRev });
}

function commit(label, log = true) {
  return api('/api/ui/project', { project: st.project, label, log });
}

/* ───────── Video laden ───────── */
function loadVideo() {
  const v = st.video;
  st.loadedRev = null;
  $('empty').style.display = v ? 'none' : '';
  canvas.classList.toggle('hidden', !v);
  for (const b of ['bPlay', 'bExport', 'bAdd']) $(b).disabled = !v;
  if (!v) { video.removeAttribute('src'); video.load(); renderDoc(); return; }
  const src = `/media/current?token=${TOKEN}&v=${v.rev}`;
  // Video einmal komplett in den Speicher laden: Vorschau, Frame-Analyse und Filmstreifen teilen sich dann keine
  // Netzwerkverbindungen mehr (sonst blockiert Chrome nach vielen Sprüngen und das Video spielt nicht mehr ab)
  const rev = v.rev;
  if (st.blobUrl) { URL.revokeObjectURL(st.blobUrl); st.blobUrl = null; }
  video.src = src; cap.src = src; thumbV.src = src;
  if (!v.size || v.size < 600e6) {
    fetch(src).then((r) => (r.ok ? r.blob() : null)).then((b) => {
      if (!b || !st.video || st.video.rev !== rev) return;
      const url = URL.createObjectURL(b), t = video.currentTime, playing = !video.paused;
      st.blobUrl = url;
      const swap = (el, keep) => { el.src = url; if (keep) el.addEventListener('loadedmetadata', () => { el.currentTime = t; if (playing) el.play().catch(() => {}); }, { once: true }); };
      swap(video, true); swap(cap); swap(thumbV);
    }).catch(() => {});
  }
  video.onloadedmetadata = () => {
    if (st.loadedRev === v.rev) return; // nur Quelle gewechselt (Speicher statt Netzwerk) – nichts neu aufbauen
    const s = Math.min(1, 1920 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * s); canvas.height = Math.round(video.videoHeight * s);
    st.loadedRev = v.rev;
    api('/api/ui/video-meta', { rev: v.rev, cid: CID, duration: video.duration, width: video.videoWidth, height: video.videoHeight, fresh: !v.duration }).then(makeFilmstrip);
    st.project = normalize(st.project, video.duration);
    video.currentTime = Math.max(0.01, trimStart());
    renderTimeline(); renderLayers(); renderInspector(); renderDoc();
  };
  // Bei Lade-/Netzwerkfehlern still neu laden statt aufzugeben; nur echte Format-Probleme melden
  let retries = 0;
  video.onerror = () => {
    const code = video.error && video.error.code;
    if (code !== 4 && retries < 3 && st.video) { retries++; const t = video.currentTime; setTimeout(() => { video.src = st.blobUrl || src; video.addEventListener('loadedmetadata', () => { video.currentTime = t; }, { once: true }); }, 300); return; }
    if (code === 4 && !st.loadedRev) toast('Dieses Video kann der Browser nicht abspielen. Tipp: als MP4 (H.264) speichern.', { err: true, timeout: 8000 });
    else if (code !== 4) toast('Video konnte nicht geladen werden – bitte Vibeedit neu öffnen.', { err: true, timeout: 8000 });
  };
}

function renderDoc() {
  const v = st.video;
  $('docname').innerHTML = v ? `<span>${esc(v.name)}</span><span class="meta">${v.duration ? tc(v.duration).slice(0, 5) + ' · ' : ''}${v.width ? v.width + '×' + v.height : ''}</span>` : '<span class="muted">Kein Video</span>';
  $('tDur').textContent = tc(dur());
}

/* ───────── Wiedergabe ───────── */
function drawNow() {
  if (!st.loadedRev) return;
  renderFrame(ctx, video, video.currentTime, st.project, canvas.width, canvas.height, { duration: dur(), compare: st.compare ? 0.5 : 0 });
}
function loop() {
  if (st.loadedRev) {
    if (!video.paused) {
      if (video.currentTime >= trimEnd() - 0.01) { if (st.loop) video.currentTime = trimStart(); else video.pause(); }
      else if (video.currentTime < trimStart() - 0.05) video.currentTime = trimStart();
    }
    if (!st.exporting || !video.paused) drawNow();
    updatePlayhead();
  }
  tickRing();
  requestAnimationFrame(loop);
}
function updatePlayhead() {
  const t = video.currentTime;
  $('tNow').textContent = tc(t); $('hudTc').textContent = tc(t);
  $('playhead').style.left = 14 + timeToX(t) + 'px';
  $('playIcon').innerHTML = video.paused ? '<path d="M8 5l11 7-11 7z" class="fill"/>' : '<path d="M7 5h4v14H7zM13 5h4v14h-4z" class="fill"/>';
}
async function togglePlay() {
  if (!st.loadedRev) return;
  if (video.paused) {
    if (video.currentTime >= trimEnd() - 0.05 || video.currentTime < trimStart()) video.currentTime = trimStart();
    try { await video.play(); } catch { video.muted = true; updateMute(); await video.play().catch(() => {}); }
  } else video.pause();
}
const step = (d) => { video.pause(); video.currentTime = clamp(video.currentTime + d, 0, dur()); };
function updateMute() { $('muteIcon').innerHTML = video.muted ? '<path d="M11 5L6 9H3v6h3l5 4z" class="fill"/><path d="M16 9l6 6M22 9l-6 6"/>' : '<path d="M11 5L6 9H3v6h3l5 4z" class="fill"/><path d="M16 9a4 4 0 010 6M19 6a8 8 0 010 12"/>'; }

/* ───────── Ebenenliste ───────── */
function renderLayers() {
  const box = $('layers');
  if (!st.project.layers.length) { box.innerHTML = '<div class="empty-small">Noch keine Ebenen.<br>Sag Claude, was du willst – oder klick „＋ Neu“.</div>'; return; }
  box.innerHTML = '';
  [...st.project.layers].reverse().forEach((L) => {
    const T = TYPES[L.type];
    const row = el('div', { class: 'layer' + (L.id === st.selected ? ' sel' : '') + (L.visible === false ? ' off' : ''), 'data-id': L.id, onclick: () => select(L.id) },
      el('div', { class: 'ic', style: `background:${T.color}` }, T.icon),
      el('div', { class: 'nm' }, el('div', {}, L.name), el('small', {}, `${T.label} · ${L.start.toFixed(1)}–${Math.min(L.end, dur() || L.end).toFixed(1)} s`)),
      el('div', { class: 'act' },
        el('button', { class: 'icon', title: 'Ein-/Ausblenden', onclick: (e) => { e.stopPropagation(); L.visible = L.visible === false; commit(`„${L.name}“ ${L.visible ? 'eingeblendet' : 'ausgeblendet'}`); } }, svgEye(L.visible !== false)),
        el('button', { class: 'icon', title: 'Löschen', onclick: (e) => { e.stopPropagation(); removeLayer(L.id); } }, svgTrash())));
    box.append(row);
  });
}
const svg = (inner) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.innerHTML = inner; return s; };
const svgEye = (on) => svg(on ? '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>' : '<path d="M3 3l18 18M10.6 5.1A9.8 9.8 0 0112 5c6 0 10 7 10 7a17 17 0 01-3 3.7M6.6 6.6A17 17 0 002 12s4 7 10 7a9.6 9.6 0 005.4-1.6"/>');
const svgTrash = () => svg('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 002 2h6a2 2 0 002-2l1-12M9 7V4h6v3"/>');
function select(id) { st.selected = id; renderLayers(); renderTimeline(); renderInspector(); renderTlBar(); }
function renderTlBar() {
  const id = st.selected, L = id && id !== '__video' ? getLayer(id) : null;
  $('film').classList.toggle('sel', id === '__video');
  $('tlbar').hidden = !(L || (id === '__video' && st.video));
  $('tlSelName').textContent = id === '__video' ? 'Video ausgewählt' : L ? L.name : '';
}
function deleteSelected() {
  if (st.selected === '__video') {
    if (!st.video || !confirm('Video aus Vibeedit entfernen? (Die Datei auf deinem Mac bleibt erhalten.)')) return;
    st.selected = null; renderTlBar(); return api('/api/ui/closevideo');
  }
  if (st.selected) removeLayer(st.selected);
}
function removeLayer(id) {
  const L = getLayer(id); if (!L) return;
  st.project.layers = st.project.layers.filter((l) => l.id !== id);
  if (st.selected === id) st.selected = null;
  commit(`„${L.name}“ gelöscht`);
}

/* ───────── Neue Ebene ───────── */
const ADD = [
  ['text', 'Titel / Text', (t, d) => ({ name: 'Titel', text: 'Dein Text', x: 0.5, y: 0.18, size: 0.06, color: '#ffffff', bg: null, anim: 'pop', start: t, end: Math.min(d, t + 3) })],
  ['captions', 'Untertitel', (t, d) => ({ name: 'Untertitel', start: 0, end: d, segments: [{ start: t, end: Math.min(d, t + 2.5), text: 'Hier steht dein Untertitel' }] })],
  ['highlight', 'Markierung', (t, d) => ({ name: 'Markierung', color: '#ff2d2d', alpha: 0.4, shape: 'outline', start: t, end: Math.min(d, t + 3), objects: [{ track: [{ t, x: 0.5, y: 0.5, w: 0.25, h: 0.15 }, { t: Math.min(d, t + 3), x: 0.5, y: 0.5, w: 0.25, h: 0.15 }] }] })],
  ['spotlight', 'Spotlight', (t, d) => ({ name: 'Spotlight', dim: 0.6, start: t, end: Math.min(d, t + 3), objects: [{ track: [{ t, x: 0.5, y: 0.5, w: 0.4, h: 0.3 }, { t: Math.min(d, t + 3), x: 0.5, y: 0.5, w: 0.4, h: 0.3 }] }] })],
  ['blur', 'Verpixeln', (t, d) => ({ name: 'Verpixelt', mode: 'pixelate', amount: 0.03, start: t, end: Math.min(d, t + 3), objects: [{ track: [{ t, x: 0.5, y: 0.4, w: 0.2, h: 0.12 }, { t: Math.min(d, t + 3), x: 0.5, y: 0.4, w: 0.2, h: 0.12 }] }] })],
  ['line', 'Pfeil', (t, d) => ({ name: 'Pfeil', x1: 0.3, y1: 0.65, x2: 0.6, y2: 0.45, arrow: true, color: '#ffd400', width: 0.006, start: t, end: Math.min(d, t + 3) })],
  ['zoom', 'Kamera-Zoom', (t, d) => ({ name: 'Zoom', x: 0.5, y: 0.5, scale: 1.6, fade: 0.5, start: t, end: Math.min(d, t + 2.5) })],
  ['progress', 'Fortschrittsbalken', (t, d) => ({ name: 'Fortschritt', position: 'top', color: '#7c5cff', height: 0.006, start: 0, end: d })],
  ['sticker', 'Sticker / Emoji', (t, d) => ({ name: 'Sticker', emoji: '🔥', x: 0.8, y: 0.25, size: 0.12, anim: 'pop', loop: 'float', start: t, end: Math.min(d, t + 3) })],
  ['lowerthird', 'Bauchbinde', (t, d) => ({ name: 'Bauchbinde', title: 'Dein Name', subtitle: 'Was du machst', color: '#7c5cff', start: t, end: Math.min(d, t + 4) })],
  ['effect', 'Effekt', (t, d) => ({ name: 'Glitch', kind: 'glitch', intensity: 0.6, start: t, end: Math.min(d, t + 1.5) })],
];
function buildAddMenu() {
  const m = $('addMenu');
  for (const [type, label, make] of ADD) {
    m.append(el('button', { onclick: () => {
      m.classList.remove('open');
      const L = normalizeLayer({ type, ...make(video.currentTime, dur()) }, dur());
      st.project.layers.push(L); st.selected = L.id;
      commit(`${label} hinzugefügt`);
      toast(`${esc(label)} hinzugefügt · zum Verschieben ziehen`);
    } }, el('span', { class: 'ic', style: `background:${TYPES[type].color}` }, TYPES[type].icon), label));
  }
  $('bAdd').onclick = (e) => { e.stopPropagation(); m.classList.toggle('open'); };
  document.addEventListener('click', () => m.classList.remove('open'));
}

/* ───────── Inspector ───────── */
function field(label, ...input) { return el('div', { class: 'field' }, el('label', {}, label), el('div', { class: 'row' }, ...input)); }
function slider(obj, key, min, max, stepv, label, commitLabel, fmt = (v) => (+v).toFixed(2)) {
  const val = el('span', { class: 'val' }, fmt(num(obj[key], min)));
  const r = el('input', { type: 'range', min, max, step: stepv, value: num(obj[key], min) });
  r.oninput = () => { obj[key] = +r.value; val.textContent = fmt(r.value); drawNow(); };
  r.onchange = () => commit(commitLabel, false);
  return field(label, r, val);
}
function color(obj, key, label, def, commitLabel) {
  const c = el('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(obj[key]) ? obj[key] : def });
  c.oninput = () => { obj[key] = c.value; drawNow(); };
  c.onchange = () => commit(commitLabel, false);
  return field(label, c);
}
function seg(obj, key, label, options, commitLabel, def) {
  const cur = obj[key] ?? def;
  const s = el('div', { class: 'seg' }, ...options.map(([v, t]) => el('button', { class: v === cur ? 'on' : '', onclick: () => { obj[key] = v; commit(commitLabel, false); } }, t)));
  return field(label, s);
}
function toggle(obj, key, label, commitLabel, def = false) {
  const cb = el('input', { type: 'checkbox', style: 'width:auto' }); cb.checked = obj[key] ?? def;
  cb.onchange = () => { obj[key] = cb.checked; commit(commitLabel, false); };
  return field(label, cb);
}
function numIn(obj, key, label, commitLabel, stepv = 0.1) {
  const i = el('input', { type: 'number', step: stepv, value: +num(obj[key], 0).toFixed(2) });
  i.onchange = () => { obj[key] = +i.value; commit(commitLabel, false); };
  return field(label, i);
}

function renderInspector() {
  st.inspDirty = false;
  const box = $('inspector'); box.innerHTML = '';
  const L = st.selected && getLayer(st.selected);
  if (!L) return renderGlobal(box);
  const T = TYPES[L.type];
  $('inspTitle').textContent = T.label;
  const nm = el('input', { value: L.name }); nm.onchange = () => { L.name = nm.value; commit('Umbenannt', false); };
  box.append(field('Name', nm), numIn(L, 'start', 'Start (s)', 'Zeit geändert'), numIn(L, 'end', 'Ende (s)', 'Zeit geändert'), slider(L, 'fade', 0, 1.5, 0.05, 'Einblenden', 'Übergang geändert', (v) => (+v).toFixed(2) + ' s'));
  const sec = (t) => box.append(el('div', { class: 'section-t' }, t));
  const c = 'Ebene angepasst';
  switch (L.type) {
    case 'text': {
      sec('Text');
      const ta = el('textarea', { rows: 3, style: 'font-family:inherit;font-size:13px' }); ta.value = L.text || '';
      ta.oninput = () => { L.text = ta.value; drawNow(); }; ta.onchange = () => commit('Text geändert', false);
      box.append(ta, slider(L, 'size', 0.02, 0.14, 0.002, 'Größe', c), color(L, 'color', 'Farbe', '#ffffff', c));
      const bgOn = el('input', { type: 'checkbox', style: 'width:auto' }); bgOn.checked = !!L.bg;
      const bgC = el('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(L.bg) ? L.bg : '#ffffff' });
      bgOn.onchange = () => { L.bg = bgOn.checked ? bgC.value : null; if (bgOn.checked && (L.color || '#ffffff').toLowerCase() === '#ffffff') L.color = '#111111'; commit(c, false); };
      bgC.onchange = () => { if (bgOn.checked) { L.bg = bgC.value; commit(c, false); } };
      box.append(field('Hintergrund', bgOn, bgC), selectField(L, 'font', 'Schrift', FONT_OPTS, c, 'sans'), selectField(L, 'anim', 'Animation rein', ANIM_IN, c, 'pop'), selectField(L, 'out', 'Animation raus', ANIM_OUT, c, ''),
        toggle(L, 'glow', 'Leuchten', c), gradientField(L, c),
        slider(L, 'x', 0, 1, 0.005, 'Position X', c), slider(L, 'y', 0, 1, 0.005, 'Position Y', c), el('div', { class: 'muted', style: 'font-size:11.5px' }, 'Tipp: In der Vorschau ziehen zum Verschieben.'));
      break;
    }
    case 'captions':
      sec('Stil'); box.append(selectField(L, 'style', 'Stil', CAP_STYLES, c, L.box ? 'box' : 'tiktok'), slider(L, 'size', 0.03, 0.1, 0.002, 'Größe', c), slider(L, 'y', 0.1, 0.95, 0.005, 'Höhe', c), color(L, 'color', 'Farbe', '#ffffff', c), color(L, 'highlightColor', 'Aktiv', '#ffd400', c), toggle(L, 'uppercase', 'GROSS', c, (L.style || '') !== 'minimal'), selectField(L, 'font', 'Schrift', FONT_OPTS, c, 'sans'));
      sec('Texte & Wörter'); box.append(el('div', { class: 'muted', style: 'font-size:11.5px' }, 'Klick auf ein Wort: unterstreichen, hervorheben, entfernen …'), segEditor(L));
      box.append(el('div', { class: 'btnrow' }, el('button', { onclick: () => { const t = video.currentTime; L.segments = [...(L.segments || []), { start: +t.toFixed(2), end: +Math.min(dur(), t + 2).toFixed(2), text: 'Neuer Untertitel' }]; commit('Untertitel hinzugefügt'); } }, '＋ Untertitel hier'), el('button', { onclick: () => runAutoCaptions() }, '🎙️ Aus Ton erzeugen')));
      break;
    case 'highlight':
      sec('Stil'); box.append(color(L, 'color', 'Farbe', '#ff2d2d', c), slider(L, 'alpha', 0, 1, 0.05, 'Deckkraft', c), seg(L, 'shape', 'Form', [['box', 'Box'], ['ellipse', 'Oval'], ['outline', 'Rahmen'], ['ring', 'Kreis'], ['brackets', 'Ecken']], c, 'box'));
      break;
    case 'spotlight':
      sec('Stil'); box.append(slider(L, 'dim', 0, 0.95, 0.05, 'Abdunkeln', c), seg(L, 'shape', 'Form', [['ellipse', 'Oval'], ['box', 'Box']], c, 'ellipse'));
      break;
    case 'blur':
      sec('Stil'); box.append(seg(L, 'mode', 'Art', [['pixelate', 'Pixel'], ['blur', 'Weich']], c, 'pixelate'), slider(L, 'amount', 0.005, 0.08, 0.001, 'Stärke', c));
      break;
    case 'line':
      sec('Stil'); box.append(color(L, 'color', 'Farbe', '#ffd400', c), slider(L, 'width', 0.002, 0.02, 0.0005, 'Dicke', c, (v) => (+v * 1000).toFixed(1)), toggle(L, 'arrow', 'Pfeilspitze', c), toggle(L, 'dash', 'Gestrichelt', c));
      break;
    case 'trail':
      sec('Stil'); box.append(toggle(L, 'colorBySpeed', 'Tempo-Farbe', c), color(L, 'color', 'Farbe', '#00e5ff', c), slider(L, 'seconds', 0.3, 4, 0.1, 'Länge', c, (v) => (+v).toFixed(1) + ' s'), slider(L, 'width', 0.002, 0.03, 0.0005, 'Dicke', c, (v) => (+v * 1000).toFixed(1)));
      break;
    case 'tag':
      sec('Stil'); box.append(slider(L, 'size', 0.008, 0.04, 0.001, 'Größe', c), slider(L, 'dx', -0.3, 0.3, 0.005, 'Abstand X', c), slider(L, 'dy', -0.2, 0.2, 0.005, 'Abstand Y', c));
      break;
    case 'minimap':
      sec('Position'); box.append(slider(L, 'x', 0, 1, 0.005, 'X', c), slider(L, 'y', 0, 1, 0.005, 'Y', c), slider(L, 'w', 0.1, 0.9, 0.005, 'Breite', c), slider(L, 'h', 0.05, 0.6, 0.005, 'Höhe', c));
      break;
    case 'progress':
      sec('Stil'); box.append(color(L, 'color', 'Farbe', '#7c5cff', c), seg(L, 'position', 'Position', [['top', 'Oben'], ['bottom', 'Unten']], c, 'bottom'), slider(L, 'height', 0.002, 0.03, 0.001, 'Höhe', c, (v) => (+v * 1000).toFixed(0)));
      break;
    case 'sticker': {
      sec('Sticker');
      const em = el('input', { value: L.emoji || '🔥', style: 'font-size:18px' }); em.onchange = () => { L.emoji = em.value; commit('Sticker geändert', false); };
      box.append(field('Emoji / Text', em), el('div', { class: 'words' }, ...STICKERS.map((e) => el('span', { class: 'word', style: 'font-size:16px', onclick: () => { L.emoji = e; commit('Sticker geändert', false); } }, e))),
        slider(L, 'size', 0.04, 0.4, 0.005, 'Größe', c), selectField(L, 'anim', 'Animation rein', ANIM_IN.filter(([v]) => !['typewriter', 'wave', 'glitch'].includes(v)), c, 'pop'), selectField(L, 'loop', 'Bewegung', LOOPS, c, ''), selectField(L, 'out', 'Animation raus', ANIM_OUT, c, ''),
        slider(L, 'rotate', -45, 45, 1, 'Drehung', c, (v) => Math.round(v) + '°'), slider(L, 'x', 0, 1, 0.005, 'Position X', c), slider(L, 'y', 0, 1, 0.005, 'Position Y', c));
      break;
    }
    case 'lowerthird': {
      sec('Bauchbinde');
      const ti = el('input', { value: L.title || '' }); ti.oninput = () => { L.title = ti.value; drawNow(); }; ti.onchange = () => commit('Bauchbinde geändert', false);
      const su = el('input', { value: L.subtitle || '' }); su.oninput = () => { L.subtitle = su.value; drawNow(); }; su.onchange = () => commit('Bauchbinde geändert', false);
      box.append(field('Titel', ti), field('Untertitel', su), color(L, 'color', 'Akzent', '#7c5cff', c), slider(L, 'size', 0.02, 0.07, 0.001, 'Größe', c), selectField(L, 'font', 'Schrift', FONT_OPTS, c, 'sans'), slider(L, 'x', 0, 0.9, 0.005, 'Position X', c), slider(L, 'y', 0.05, 0.95, 0.005, 'Position Y', c));
      break;
    }
    case 'effect': {
      sec('Effekt');
      box.append(selectField(L, 'kind', 'Art', Object.entries(EFFECTS), c, 'flash'), slider(L, 'intensity', 0, 1, 0.01, 'Stärke', c));
      if (L.kind === 'grade') box.append(selectField(L, 'look', 'Look', LOOK_OPTS, c, 'bw'));
      if (L.kind === 'fadeblack') box.append(seg(L, 'dir', 'Richtung', [['dip', 'Durch Schwarz'], ['in', 'Einblenden'], ['out', 'Ausblenden']], c, 'dip'));
      if (L.kind === 'zoompulse') box.append(slider(L, 'bpm', 60, 180, 1, 'Takt (BPM)', c, (v) => Math.round(v)));
      if (L.kind === 'letterbox') box.append(slider(L, 'amount', 0.04, 0.25, 0.005, 'Balken', c));
      if (['flash', 'fadeblack', 'lightleak', 'speedlines'].includes(L.kind)) box.append(color(L, 'color', 'Farbe', L.kind === 'fadeblack' ? '#000000' : L.kind === 'lightleak' ? '#ff7a2f' : '#ffffff', c));
      if (L.kind === 'hearts') { const em = el('input', { value: L.emoji || '❤️' }); em.onchange = () => { L.emoji = em.value; commit(c, false); }; box.append(field('Emoji', em)); }
      break;
    }
    case 'zoom':
      if (!(L.track && L.track.length)) { sec('Kamera'); box.append(slider(L, 'scale', 1, 4, 0.05, 'Zoom', c, (v) => (+v).toFixed(2) + '×'), slider(L, 'x', 0, 1, 0.005, 'Mitte X', c), slider(L, 'y', 0, 1, 0.005, 'Mitte Y', c)); }
      else box.append(el('div', { class: 'muted' }, `Kamerafahrt mit ${L.track.length} Keyframes.`));
      break;
  }
  box.append(el('div', { class: 'btnrow' },
    el('button', { onclick: () => { const copy = normalizeLayer({ ...JSON.parse(JSON.stringify(L)), id: uid(L.type), name: L.name + ' (Kopie)' }, dur()); st.project.layers.push(copy); st.selected = copy.id; commit('Ebene dupliziert'); } }, 'Duplizieren'),
    el('button', { onclick: () => removeLayer(L.id) }, 'Löschen')));
  const ta = el('textarea', { spellcheck: 'false' }); ta.value = JSON.stringify(L, null, 1);
  box.append(el('details', {}, el('summary', {}, 'JSON (für Profis)'), ta, el('button', { class: 'mini', style: 'margin-top:6px', onclick: () => {
    try { const n = normalizeLayer({ ...JSON.parse(ta.value), id: L.id }, dur()); st.project.layers[st.project.layers.indexOf(L)] = n; commit('JSON übernommen'); } catch (e) { toast('Ungültiges JSON: ' + esc(e.message), { err: true }); }
  } }, 'Übernehmen')));
}

function renderGlobal(box) {
  $('inspTitle').textContent = 'Look & Tempo';
  const f = st.project.filter, c = 'Look angepasst';
  box.append(boostCard());
  box.append(el('div', { class: 'section-t' }, 'Farbe & Look'),
    slider(f, 'brightness', 0, 2, 0.01, 'Helligkeit', c), slider(f, 'contrast', 0, 2, 0.01, 'Kontrast', c), slider(f, 'saturate', 0, 3, 0.01, 'Sättigung', c),
    slider(f, 'vignette', 0, 1, 0.01, 'Vignette', c), slider(f, 'grayscale', 0, 1, 0.01, 'Schwarz-Weiß', c), slider(f, 'sepia', 0, 1, 0.01, 'Sepia', c),
    slider(f, 'hue', -180, 180, 1, 'Farbton', c, (v) => Math.round(v) + '°'), slider(f, 'blur', 0, 12, 0.1, 'Weichzeichner', c, (v) => (+v).toFixed(1)));
  box.append(el('div', { class: 'section-t' }, 'Tempo & Zuschnitt'),
    seg(st.project, 'speed', 'Tempo', [[0.5, '0,5×'], [1, '1×'], [1.5, '1,5×'], [2, '2×']], 'Tempo geändert', 1),
    numIn(st.project.trim, 'start', 'Anfang (s)', 'Zuschnitt'), field('Ende (s)', (() => { const i = el('input', { type: 'number', step: 0.1, value: +(st.project.trim.end ?? dur()).toFixed(2) }); i.onchange = () => { st.project.trim.end = +i.value; commit('Zuschnitt', false); }; return i; })()),
    el('div', { class: 'btnrow' }, el('button', { onclick: () => { st.project.filter = { ...DEFAULT_FILTER }; commit('Look zurückgesetzt'); } }, 'Look zurücksetzen')));
}

/* ───────── Timeline ───────── */
const tlW = () => $('timeline').clientWidth - 28;
const timeToX = (t) => (dur() ? (t / dur()) * tlW() : 0);
const xToTime = (x) => clamp((x / Math.max(1, tlW())) * dur(), 0, dur());
function renderRuler() {
  const r = $('ruler'); r.innerHTML = '';
  const d = dur(); if (!d) return;
  const w = tlW(), steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  const major = steps.find((s) => (s / d) * w >= 70) || 600, minor = major / 5;
  for (let t = 0; t <= d + 1e-6; t += minor) {
    const isMajor = Math.abs(t / major - Math.round(t / major)) < 1e-6;
    r.append(el('div', { class: 'tick ' + (isMajor ? 'major' : 'minor'), style: `left:${timeToX(t)}px` }));
    if (isMajor) r.append(el('div', { class: 'lbl', style: `left:${timeToX(t)}px` }, major < 1 ? t.toFixed(2).replace(/0$/, '') + 's' : t >= 60 ? `${Math.floor(t / 60)}:${pad(Math.round(t % 60))}` : Math.round(t) + 's'));
  }
}
function keyTimes(L) {
  const ts = new Set();
  (L.track || []).forEach((k) => ts.add(k.t));
  (L.objects || []).forEach((o) => (o.track || []).forEach((k) => ts.add(k.t)));
  (L.segments || []).forEach((s) => ts.add(s.start));
  return [...ts].slice(0, 80);
}
function renderTimeline() {
  renderRuler(); updateTrim();
  const box = $('tracks'); box.innerHTML = '';
  const d = dur() || 1;
  [...st.project.layers].reverse().forEach((L) => {
    const T = TYPES[L.type], s = clamp(L.start, 0, d), e = clamp(L.end, 0, d);
    const clip = el('div', { class: 'clip' + (L.id === st.selected ? ' sel' : '') + (L.visible === false ? ' off' : ''), 'data-id': L.id, style: `left:${timeToX(s)}px;width:${Math.max(6, timeToX(e) - timeToX(s))}px;background:linear-gradient(180deg,${T.color},${T.color}cc)` }, `${T.icon}  ${L.name}`);
    for (const k of keyTimes(L)) if (k >= s && k <= e) clip.append(el('i', { class: 'kf', style: `left:${timeToX(k) - timeToX(s)}px` }));
    clip.addEventListener('pointerdown', (ev) => clipDrag(ev, L, clip));
    box.append(el('div', { class: 'track' }, clip));
  });
}
function clipDrag(ev, L, clip) {
  ev.stopPropagation();
  if (st.selected !== L.id) select(L.id);
  const r = clip.getBoundingClientRect(), off = ev.clientX - r.left;
  const mode = off < 7 ? 'l' : off > r.width - 7 ? 'r' : 'move';
  const x0 = ev.clientX, s0 = L.start, e0 = Math.min(L.end, dur()); let moved = false;
  const snap = (t) => Math.round(t * 20) / 20;
  const onMove = (e) => {
    const dt = ((e.clientX - x0) / tlW()) * dur(); if (Math.abs(e.clientX - x0) > 2) moved = true;
    if (mode === 'move') { const len = e0 - s0; L.start = snap(clamp(s0 + dt, 0, dur() - len)); L.end = L.start + len; }
    if (mode === 'l') L.start = snap(clamp(s0 + dt, 0, e0 - 0.1));
    if (mode === 'r') L.end = snap(clamp(e0 + dt, s0 + 0.1, dur()));
    const c = document.querySelector(`.clip[data-id="${L.id}"]`);
    if (c) { c.style.left = timeToX(L.start) + 'px'; c.style.width = Math.max(6, timeToX(L.end) - timeToX(L.start)) + 'px'; }
    drawNow();
  };
  const onUp = () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); if (moved) commit(`Zeit von „${L.name}“ angepasst`, false); };
  window.addEventListener('pointermove', onMove); window.addEventListener('pointerup', onUp);
}
function updateTrim() {
  const s = timeToX(trimStart()), e = timeToX(trimEnd()), w = tlW();
  $('shadeL').style.width = s + 'px'; $('shadeR').style.width = Math.max(0, w - e) + 'px';
  $('trimL').style.left = s + 'px'; $('trimR').style.left = e - 10 + 'px';
}
function scrubber(elm) {
  elm.addEventListener('pointerdown', (ev) => {
    if (!st.loadedRev || ev.target.classList.contains('trim-h')) return;
    const r = $('ruler').getBoundingClientRect(), seek = (e) => { video.currentTime = xToTime(e.clientX - r.left); };
    const wasPlaying = !video.paused; video.pause(); seek(ev);
    const up = () => { window.removeEventListener('pointermove', seek); window.removeEventListener('pointerup', up); if (wasPlaying) video.play(); };
    window.addEventListener('pointermove', seek); window.addEventListener('pointerup', up);
  });
}
function trimDrag(handle, side) {
  handle.addEventListener('pointerdown', (ev) => {
    ev.stopPropagation(); if (!st.loadedRev) return;
    const r = $('ruler').getBoundingClientRect();
    const mv = (e) => {
      const t = Math.round(xToTime(e.clientX - r.left) * 20) / 20;
      if (side === 'l') st.project.trim.start = clamp(t, 0, trimEnd() - 0.2); else st.project.trim.end = clamp(t, trimStart() + 0.2, dur());
      video.currentTime = side === 'l' ? st.project.trim.start : st.project.trim.end; updateTrim();
    };
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); commit(`Zugeschnitten auf ${trimStart().toFixed(1)}–${trimEnd().toFixed(1)} s`); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
  });
}
let filmJob = 0;
async function makeFilmstrip() {
  const job = ++filmJob, c = $('filmCanvas'), fc = c.getContext('2d');
  const dpr = devicePixelRatio || 1, w = $('film').clientWidth, h = $('film').clientHeight;
  c.width = w * dpr; c.height = h * dpr; fc.clearRect(0, 0, c.width, c.height);
  if (!st.loadedRev) return;
  const tw = h * (video.videoWidth / video.videoHeight), n = Math.max(1, Math.ceil(w / tw));
  if (st.ffmpeg) {
    // schnell: ffmpeg liefert alle Vorschaubilder auf einmal
    try {
      const r = await fetch(`/api/ui/filmstrip?n=${n}&h=${Math.round(h * dpr)}`, { headers: { 'x-vibeedit-token': TOKEN } });
      if (r.ok && job === filmJob) { const bmp = await createImageBitmap(await r.blob()); fc.drawImage(bmp, 0, 0, n * tw * dpr, h * dpr); bmp.close(); return; }
    } catch {}
  }
  await whenReady(thumbV);
  for (let i = 0; i < n && job === filmJob; i++) {
    await seekEl(thumbV, ((i + 0.5) / n) * dur());
    if (job !== filmJob) return;
    fc.drawImage(thumbV, i * tw * dpr, 0, tw * dpr, h * dpr);
  }
}

/* ───────── Direkt in der Vorschau verschieben ───────── */
function shiftLayer(L, O, dx, dy) {
  const sh = (o, src, kx, ky) => { if (src[kx] != null) o[kx] = clamp(src[kx] + dx, -0.5, 1.5); if (src[ky] != null) o[ky] = clamp(src[ky] + dy, -0.5, 1.5); };
  if (['text', 'minimap', 'zoom'].includes(L.type)) { sh(L, O, 'x', 'y'); if (O.track) L.track = O.track.map((k) => { const n = { ...k }; sh(n, k, 'x', 'y'); return n; }); }
  if (L.type === 'captions') L.y = clamp(num(O.y, 0.74) + dy, 0, 1);
  if (L.type === 'line') { sh(L, O, 'x1', 'y1'); sh(L, O, 'x2', 'y2'); if (O.track) L.track = O.track.map((k) => { const n = { ...k }; sh(n, k, 'x1', 'y1'); sh(n, k, 'x2', 'y2'); return n; }); }
  if (O.objects) L.objects = O.objects.map((o) => ({ ...o, track: o.track.map((k) => { const n = { ...k }; sh(n, k, 'x', 'y'); return n; }) }));
}
function canvasDrag() {
  canvas.addEventListener('pointerdown', (ev) => {
    const L = st.selected && getLayer(st.selected);
    if (!L || L.type === 'progress') { togglePlay(); return; }
    const r = canvas.getBoundingClientRect(), O = JSON.parse(JSON.stringify(L)), x0 = ev.clientX, y0 = ev.clientY; let moved = false;
    canvas.style.cursor = 'grabbing';
    const mv = (e) => { const dx = (e.clientX - x0) / r.width, dy = (e.clientY - y0) / r.height; if (Math.abs(e.clientX - x0) + Math.abs(e.clientY - y0) > 3) moved = true; shiftLayer(L, O, dx, dy); drawNow(); };
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); canvas.style.cursor = ''; if (moved) commit(`„${L.name}“ verschoben`, false); else togglePlay(); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
  });
  canvas.addEventListener('pointermove', () => { canvas.style.cursor = st.selected && getLayer(st.selected) && getLayer(st.selected).type !== 'progress' ? 'move' : 'pointer'; });
}

/* ───────── KI-Präsenz, Aktivität, Statistik ───────── */
function renderAgents() {
  const box = $('agents'); box.innerHTML = '';
  if (!st.agents.length) { box.append(el('div', { class: 'agent none', onclick: () => openTab('connect') }, el('span', { class: 'dot' }), 'KI nicht verbunden')); return; }
  const lv = st.live || {};
  for (const a of st.agents) {
    const live = (lv.listening || []).includes(a.name) || (lv.live || []).includes(a.name);
    box.append(el('div', { class: `agent ${a.kind}${a.busy ? ' busy' : ''}`, title: `${a.name} ist über MCP verbunden${live ? ' und hört auf den Chat (Live-Modus)' : ''}`, onclick: () => openTab('chat') }, el('span', { class: 'av' }, avatarTxt(a.name)), a.name, live ? el('span', { class: 'ear' }, 'LIVE') : null, el('span', { class: 'dot' })));
  }
}
let workTimer;
function setWorking(b) {
  clearTimeout(workTimer);
  if (!b) { workTimer = setTimeout(() => $('working').classList.remove('on'), 350); return; }
  const verb = { get_frames: 'schaut sich das Video an…', export_video: 'exportiert…', open_video: 'öffnet das Video…', vibeedit_status: 'verbindet sich…', get_project: 'liest das Projekt…' }[b.tool] || 'bearbeitet…';
  $('workingText').textContent = `${b.agent} ${verb}`; $('working').classList.add('on');
  st.agents.forEach((a) => { a.busy = a.name === b.agent; }); renderAgents();
}
function renderStats() {
  const s = st.stats || {};
  $('stEdits').textContent = s.edits || 0;
  $('stAvg').textContent = fmtMs(s.avgPreviewMs); $('avgms').textContent = fmtMs(s.avgPreviewMs);
  const last = [...st.activity].reverse().find((a) => a.ms && a.ms.task);
  $('stLast').textContent = last ? fmtMs(last.ms.task) : '–';
}
function chipsFor(a) {
  const m = a.ms || {}, out = [];
  if (m.process != null) out.push(el('span', { class: 'chip fast' }, `⚡ ${fmtMs(m.process)}`));
  if (m.preview != null) out.push(el('span', { class: 'chip fast' }, `Vorschau ${fmtMs(m.preview)}`));
  if (m.task != null) out.push(el('span', { class: 'chip' }, `Auftrag ${fmtMs(m.task)}`));
  if (m.total != null) out.push(el('span', { class: 'chip fast' }, `Dauer ${fmtMs(m.total)}`));
  return out;
}
const ago = (at) => { const s = Math.round((Date.now() - at) / 1000); return s < 10 ? 'gerade eben' : s < 60 ? `vor ${s} s` : s < 3600 ? `vor ${Math.round(s / 60)} min` : new Date(at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }); };
function card(a) {
  const k = agentKind(a.agent);
  const c = el('div', { class: 'card' + (a.status === 'error' ? ' error' : ''), 'data-id': a.id },
    el('div', { class: 'av ' + k }, avatarTxt(a.agent)),
    el('div', { class: 'body' },
      el('div', { class: 't1' }, el('b', {}, a.agent || 'KI'), a.status === 'running' ? el('span', { class: 'spin' }) : null, el('span', { class: 'when', 'data-at': a.at }, ago(a.at))),
      el('div', { class: 'title' }, a.title || ''),
      a.detail ? el('div', { class: 'detail' }, a.detail) : null,
      el('div', { class: 'chips' }, chipsFor(a)),
      a.status === 'running' && a.progress != null ? el('div', { class: 'bar' }, el('i', { style: `width:${Math.round(a.progress * 100)}%` })) : null,
      a.kind === 'export' && a.status === 'done' ? el('a', { onclick: () => api('/api/ui/reveal', { path: a.detail }) }, 'Im Finder zeigen') : null));
  return c;
}
function renderFeed() {
  const f = $('feed');
  const items = st.activity.filter((a) => a.title);
  if (!items.length) { f.innerHTML = '<div class="empty-small">Hier siehst du live, was Claude oder Codex an deinem Video macht – und wie schnell.</div>'; return; }
  f.innerHTML = ''; items.slice(-60).reverse().forEach((a) => f.append(card(a)));
}
function upsertActivity(a) {
  const i = st.activity.findIndex((x) => x.id === a.id);
  if (i >= 0) st.activity[i] = { ...st.activity[i], ...a }; else st.activity.push(a);
  const full = st.activity[i >= 0 ? i : st.activity.length - 1];
  const old = document.querySelector(`.card[data-id="${a.id}"]`);
  if (old) old.replaceWith(card(full)); else renderFeed();
  renderStats();
  if (full.kind === 'export') {
    st.exportProg = full.status === 'running' ? { pct: (full.progress || 0) * 100, msg: full.detail || 'Export läuft…' } : null;
    $('exportBar').style.width = full.status === 'running' ? Math.round((full.progress || 0) * 100) + '%' : '0';
    $('exportLabel').textContent = full.status === 'running' ? `Export ${Math.round((full.progress || 0) * 100)} %` : 'Exportieren';
    if (full.status === 'done' && i >= 0) toast(`Export fertig: <b>${esc(full.detail.split('/').pop())}</b>`, { ms: fmtMs(full.ms && full.ms.total), action: { label: 'Im Finder zeigen', fn: () => api('/api/ui/reveal', { path: full.detail }) }, timeout: 9000 });
    if (full.status === 'error') toast('Export fehlgeschlagen: ' + esc(full.detail), { err: true, timeout: 9000 });
  }
  if (i < 0 && full.agent !== 'Du' && full.status === 'done' && (full.kind === 'edit' || full.kind === 'open')) toast(`<b>${esc(full.agent)}</b>: ${esc(full.title)}`, { ms: full.ms && full.ms.preview != null ? fmtMs(full.ms.preview) + ' bis Vorschau' : null });
}
setInterval(() => document.querySelectorAll('.when[data-at]').forEach((w) => { w.textContent = ago(+w.dataset.at); }), 15000);

/* ───────── Tabs: Verbinden & Ideen ───────── */
function openTab(name) {
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('on', t.dataset.tab === name));
  document.querySelectorAll('.tabbody').forEach((b) => b.classList.toggle('on', b.id === 'tab-' + name));
}
function codeBox(txt) {
  const b = el('div', { class: 'code' }, txt);
  b.append(el('button', { onclick: () => { navigator.clipboard.writeText(txt).then(() => toast('In die Zwischenablage kopiert')); } }, 'Kopieren'));
  return b;
}
function renderConnect() {
  const box = $('tab-connect'); box.innerHTML = '';
  const s = st.setup; if (!s) return;
  const q = (x) => JSON.stringify(x);
  const is = (k) => st.agents.some((a) => a.kind === k);
  const wrap = el('div', { class: 'connect' });
  const lv = st.live || {}, row = (okv, txt) => el('div', { class: okv ? 'status-ok' : 'status-no', style: 'font-size:12.5px;margin:3px 0' }, (okv ? '✅ ' : '○ ') + txt);
  wrap.append(el('div', { class: 'cbox' }, el('h4', {}, '🔌 Verbindung prüfen'),
    row(true, `Vibeedit-Server läuft (Version ${esc(st.version || '')})`),
    row(st.agents.length > 0, st.agents.length ? `Verbunden: ${st.agents.map((a) => a.name).join(', ')}` : 'Keine KI verbunden – Claude/Codex nach dem Einrichten neu starten'),
    row((lv.listening || []).length + (lv.live || []).length > 0, (lv.listening || []).length + (lv.live || []).length ? 'Live-Modus aktiv – der Chat wird bearbeitet' : 'Live-Modus aus – im Chat-Tab steht, wie du ihn startest'),
    row(!!lv.auto, lv.auto ? 'Claude Code gefunden – der Chat hier funktioniert automatisch (über dein Claude-Abo)' : 'Claude Code (Terminal-Programm) nicht gefunden – für den Chat den Live-Modus starten'),
    row(st.ffmpeg, st.ffmpeg ? 'ffmpeg: MP4-Export mit Ton + Quality Booster' : 'ffmpeg fehlt (brew install ffmpeg)'),
    row(st.whisper, st.whisper ? 'whisper.cpp: Auto-Untertitel bereit' : 'Auto-Untertitel: brew install whisper-cpp')));
  wrap.append(el('div', { class: 'cbox' }, el('h4', {}, '🚀 Automatisch einrichten'), el('p', {}, 'Im Terminal im Vibeedit-Ordner ausführen – trägt Vibeedit in Claude Desktop, Claude Code und Codex ein:'), codeBox(`cd ${q(s.dir)} && npm run setup`)));
  wrap.append(el('div', { class: 'cbox' }, el('h4', {}, el('span', { class: 'av' }, 'C'), 'Claude Desktop-App', el('span', { class: is('claude') ? 'status-ok' : 'status-no' }, is('claude') ? '● verbunden' : '○ nicht verbunden')),
    el('p', {}, 'In „Einstellungen → Entwickler → Konfiguration bearbeiten“ (claude_desktop_config.json) eintragen, dann Claude neu starten:'),
    codeBox(JSON.stringify({ mcpServers: { vibeedit: { command: s.node, args: [s.mcp] } } }, null, 2))));
  wrap.append(el('div', { class: 'cbox' }, el('h4', {}, el('span', { class: 'av' }, 'CC'), 'Claude Code'), el('p', {}, 'Einmal im Terminal:'), codeBox(`claude mcp add vibeedit -s user -- ${q(s.node)} ${q(s.mcp)}`)));
  wrap.append(el('div', { class: 'cbox' }, el('h4', {}, el('span', { class: 'av codex' }, 'Cx'), 'Codex (ChatGPT)', el('span', { class: is('codex') ? 'status-ok' : 'status-no' }, is('codex') ? '● verbunden' : '○ nicht verbunden')),
    el('p', {}, 'Im Terminal (oder in ~/.codex/config.toml eintragen):'), codeBox(`codex mcp add vibeedit -- ${q(s.node)} ${q(s.mcp)}`),
    codeBox(`[mcp_servers.vibeedit]\ncommand = ${q(s.node)}\nargs = [${q(s.mcp)}]\ntool_timeout_sec = 600`)));
  wrap.append(el('div', { class: 'cbox' }, el('h4', {}, '🎞️ Export-Qualität'), el('p', {}, st.ffmpeg ? '✅ ffmpeg gefunden: Export als H.264-MP4 mit Originalton, schneller als Echtzeit.' : 'ffmpeg fehlt – Export läuft als Browser-Aufnahme (WebM, Echtzeit). Für MP4 mit Originalton:'), st.ffmpeg ? null : codeBox('brew install ffmpeg')));
  box.append(wrap);
}
/* ───────── Befehle vom Server (KI) ───────── */
async function handleCmd({ id, type, args }) {
  const reply = (data, error) => api('/api/ui/reply', { id, data, error });
  try {
    let data;
    if (type === 'frames') data = await grabFrames(args).finally(() => { st.localProg = null; });
    else if (type === 'seek') { video.pause(); video.currentTime = clamp(args.time, 0, dur()); }
    else if (type === 'pause') video.pause();
    else if (type === 'play') { try { await video.play(); } catch { video.muted = true; updateMute(); await video.play(); } }
    else if (type === 'export') data = await runExport(args);
    reply(data || {});
  } catch (e) { reply(null, e.message || String(e)); }
}

async function grabFrames({ times, rendered, width }) {
  await whenReady(cap);
  const w = Math.round(Math.min(width, cap.videoWidth)), h = Math.round(w * cap.videoHeight / cap.videoWidth);
  const oc = document.createElement('canvas'); oc.width = w; oc.height = h; const o = oc.getContext('2d');
  const frames = [];
  for (const [i, t] of times.entries()) {
    st.localProg = { msg: `${rendered ? 'Prüft das Ergebnis' : 'Schaut sich das Video an'} · Bild ${i + 1}/${times.length}`, pct: (i / times.length) * 100 };
    await seekEl(cap, t);
    if (rendered) renderFrame(o, cap, t, st.project, w, h, { duration: dur() }); else o.drawImage(cap, 0, 0, w, h);
    frames.push({ t, data: oc.toDataURL('image/jpeg', 0.82).split(',')[1] });
  }
  st.localProg = null;
  return { frames };
}

let capAudio = null;
async function runExport({ id, mode, fps, frames, start, speed, width, height }) {
  const project = JSON.parse(JSON.stringify(st.project)), d = dur();
  const vw = (st.video && st.video.width) || video.videoWidth, vh = (st.video && st.video.height) || video.videoHeight;
  const W = width || vw - (vw % 2), Hh = height || vh - (vh % 2);
  if (mode === 'ffmpeg') {
    // OffscreenCanvas: JPEG-Kodierung wartet nicht auf freie Zeit im Haupt-Thread
    const oc = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(W, Hh) : Object.assign(document.createElement('canvas'), { width: W, height: Hh });
    const o = oc.getContext('2d');
    st.exporting = true;
    try {
    // ffmpeg liefert die Originalframes; bemalt werden nur Bilder mit Effekten, der Rest geht direkt durch (schnell)
    const tokenH = { 'x-vibeedit-token': TOKEN };
    const tOf = (i) => Math.min(d - 0.001, start + (i / fps) * speed);
    let plan = ''; for (let i = 0; i < frames + 4; i++) plan += VERender.needsRender(project, tOf(i)) ? '1' : '0';
    await fetch(`/api/ui/export/plan?id=${id}`, { method: 'POST', headers: tokenH, body: plan });
    // Mehrere Worker zeichnen gleichzeitig (ein Kern bleibt fürs Fenster frei)
    const nW = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 4) - 1));
    let pool = [];
    try { for (let k = 0; k < nW; k++) { const wk = new Worker('export-worker.js'); wk.postMessage({ type: 'init', W, H: Hh, project, d }); pool.push(wk); } } catch { pool = []; }
    let msgId = 0;
    const inWorker = (wk, frames) => new Promise((resolve, reject) => {
      const id = ++msgId;
      const on = (e) => { if (e.data.id !== id) return; wk.removeEventListener('message', on); e.data.error ? reject(new Error(e.data.error)) : resolve(e.data.out); };
      wk.addEventListener('message', on); wk.postMessage({ id, frames }, frames.map((f) => f.buf));
    });
    const per = Math.max(2, Math.min(32, Math.floor(56e6 / (W * Hh * 4))));
    const getBatch = async () => {
      const r = await fetch(`/api/ui/export/src?id=${id}&n=${per}`, { headers: tokenH });
      if (r.status === 204) return null; if (!r.ok) throw new Error('Export abgebrochen');
      const ab = await r.arrayBuffer(), dv = new DataView(ab), out = [];
      for (let o = 0; o + 8 <= ab.byteLength;) { const i = dv.getUint32(o, true), n = dv.getUint32(o + 4, true); out.push({ i, buf: ab.slice(o + 8, o + 8 + n) }); o += 8 + n; }
      return out;
    };
    const renderHere = async (batch) => {
      const res = [];
      for (const f of batch) {
        const bmp = await createImageBitmap(new ImageData(new Uint8ClampedArray(f.buf), W, Hh));
        renderFrame(o, bmp, tOf(f.i), project, W, Hh, { duration: d, noEnhance: true }); bmp.close();
        res.push({ i: f.i, buf: o.getImageData(0, 0, W, Hh).data.buffer });
      }
      return res;
    };
    let next = getBatch(), sending = null;
    try {
      for (;;) {
        const batch = await next; if (!batch) break;
        next = getBatch();
        let done;
        if (pool.length) {
          const chunks = pool.map(() => []); batch.forEach((f, k) => chunks[k % pool.length].push({ i: f.i, t: tOf(f.i), buf: f.buf }));
          try { done = (await Promise.all(chunks.map((ch, k) => (ch.length ? inWorker(pool[k], ch) : [])))).flat(); }
          catch (e) { console.warn('Worker-Export fehlgeschlagen, zeichne im Fenster weiter:', e); pool.forEach((w) => w.terminate()); pool = []; done = null; }
        }
        // Fallback (oder falls Worker ausfallen): im Fenster zeichnen – Frames ggf. neu holen geht nicht, daher nur wenn Puffer noch da sind
        if (!done) done = await renderHere(batch.filter((f) => f.buf.byteLength));
        const parts = [];
        for (const f of done) { const h = new DataView(new ArrayBuffer(8)); h.setUint32(0, f.i, true); h.setUint32(4, f.buf.byteLength, true); parts.push(h.buffer, f.buf); }
        if (sending && !(await sending).ok) throw new Error('Export abgebrochen');
        sending = fetch(`/api/ui/export/frames?id=${id}`, { method: 'POST', headers: tokenH, body: new Blob(parts) });
      }
    } finally { pool.forEach((w) => w.terminate()); }
    if (sending && !(await sending).ok) throw new Error('Export abgebrochen');
    return {};
    } finally { st.exporting = false; }
  }
  const oc = document.createElement('canvas'); oc.width = W; oc.height = Hh; const o = oc.getContext('2d');
  await whenReady(cap);
  // Fallback ohne ffmpeg: Aufnahme in Echtzeit im Browser
  const stream = oc.captureStream(fps);
  try {
    if (!capAudio) { const ac = new AudioContext(); capAudio = { ac, dest: ac.createMediaStreamDestination() }; ac.createMediaElementSource(cap).connect(capAudio.dest); }
    await capAudio.ac.resume(); capAudio.dest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
    cap.muted = false;
  } catch {}
  const mime = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1', 'video/webm;codecs=vp9,opus', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m)) || '';
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 10e6 }), chunks = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const end = Math.min(d, start + (frames / fps) * speed);
  cap.playbackRate = speed; await seekEl(cap, start);
  rec.start(250);
  try { await cap.play(); } catch { cap.muted = true; await cap.play(); }
  await new Promise((resolve) => {
    let lastP = 0;
    const draw = () => {
      renderFrame(o, cap, cap.currentTime, project, W, Hh, { duration: d });
      if (performance.now() - lastP > 500) { lastP = performance.now(); api('/api/ui/export/progress', { id, progress: clamp((cap.currentTime - start) / (end - start), 0, 1) }); }
      if (cap.currentTime >= end - 0.02 || cap.ended) return resolve();
      cap.requestVideoFrameCallback ? cap.requestVideoFrameCallback(draw) : requestAnimationFrame(draw);
    };
    draw();
  });
  cap.pause(); cap.muted = true;
  await new Promise((r) => { rec.onstop = r; rec.stop(); });
  const blob = new Blob(chunks, { type: rec.mimeType }), ext = /mp4/.test(rec.mimeType) && /avc1/.test(mime) ? 'mp4' : 'webm';
  const r = await fetch(`/api/ui/export/upload?id=${id}&ext=${ext}`, { method: 'POST', headers: { 'x-vibeedit-token': TOKEN }, body: blob });
  if (!r.ok) throw new Error('Speichern fehlgeschlagen');
  return {};
}

/* ───────── Auswahl-Listen ───────── */
const FONT_OPTS = [['sans', 'Modern (SF)'], ['rounded', 'Rund'], ['serif', 'Serif'], ['impact', 'Impact'], ['mono', 'Mono'], ['hand', 'Handschrift']];
const ANIM_IN = [['pop', 'Pop'], ['fade', 'Einblenden'], ['slide', 'Von unten'], ['bounce', 'Hüpfen'], ['zoom', 'Reinzoomen'], ['blur', 'Aus Unschärfe'], ['spin', 'Drehen'], ['typewriter', 'Schreibmaschine'], ['glitch', 'Glitch'], ['wave', 'Welle'], ['none', 'Keine']];
const ANIM_OUT = [['', 'Keine'], ['fade', 'Ausblenden'], ['pop', 'Pop'], ['slide', 'Nach oben'], ['zoom', 'Rauszoomen'], ['blur', 'Unscharf']];
const CAP_STYLES = [['tiktok', 'TikTok (Wort gelb)'], ['box', 'Box (Wort hinterlegt)'], ['karaoke', 'Karaoke'], ['pop', 'Wort für Wort'], ['minimal', 'Minimal (Netflix)'], ['neon', 'Neon']];
const LOOPS = [['', 'Keine'], ['float', 'Schweben'], ['bounce', 'Hüpfen'], ['pulse', 'Pulsieren'], ['spin', 'Drehen'], ['wiggle', 'Wackeln'], ['shake', 'Zittern']];
const LOOK_OPTS = [['bw', 'Schwarz-Weiß'], ['noir', 'Noir'], ['sepia', 'Sepia'], ['warm', 'Warm'], ['cool', 'Kühl'], ['vivid', 'Lebendig'], ['fade', 'Verblasst'], ['teal', 'Teal & Orange']];
const STICKERS = ['🔥', '😂', '😍', '🤯', '👀', '💯', '❤️', '👍', '⭐', '🚀', '🎉', '⚡', '👉', '✅', '❌', '💸'];

function selectField(obj, key, label, options, commitLabel, def) {
  const s = el('select', {}, ...options.map(([v, t]) => el('option', { value: v }, t)));
  s.value = obj[key] ?? def ?? '';
  s.onchange = () => { obj[key] = s.value === '' ? null : s.value; commit(commitLabel, false); renderInspector(); };
  return field(label, s);
}
function gradientField(L, c) {
  const on = el('input', { type: 'checkbox', style: 'width:auto' }); on.checked = Array.isArray(L.gradient);
  const g = Array.isArray(L.gradient) ? L.gradient : ['#7c5cff', '#ff5ca8'];
  const a = el('input', { type: 'color', value: g[0] }), b = el('input', { type: 'color', value: g[1] });
  const upd = () => { L.gradient = on.checked ? [a.value, b.value] : null; commit(c, false); };
  on.onchange = upd; a.onchange = () => on.checked && upd(); b.onchange = () => on.checked && upd();
  return field('Farbverlauf', on, a, b);
}

/* ───────── Untertitel: Segmente & Wörter bearbeiten ───────── */
function segEditor(L) {
  const box = el('div', { class: 'segs' }), t = video.currentTime;
  (L.segments || []).forEach((sg, si) => {
    const s0 = el('input', { type: 'number', step: 0.05, value: (+sg.start).toFixed(2) }), s1 = el('input', { type: 'number', step: 0.05, value: (+sg.end).toFixed(2) });
    s0.onchange = () => { sg.start = +s0.value; commit('Untertitel-Zeit geändert', false); };
    s1.onchange = () => { sg.end = +s1.value; commit('Untertitel-Zeit geändert', false); };
    const words = el('div', { class: 'words' });
    String(sg.text).split(/\s+/).filter(Boolean).forEach((raw, wi) => {
      const w = parseWord(raw);
      const chip = el('span', { class: 'word' + (w.hl ? ' hl' : '') + (w.ul ? ' ul' : '') + (w.st ? ' st' : ''), style: w.color ? `color:${w.color}` : '' }, w.text);
      chip.onclick = (e) => { e.stopPropagation(); wordMenu(e.clientX, e.clientY, L, si, wi, w); };
      words.append(chip);
    });
    box.append(el('div', { class: 'segrow' + (t >= sg.start && t <= sg.end ? ' cur' : '') },
      el('div', { class: 'tm' }, s0, '–', s1, 's', el('button', { title: 'Hinspringen', onclick: () => { video.pause(); video.currentTime = sg.start + 0.01; } }, '▶'),
        el('button', { title: 'Text bearbeiten', onclick: () => { const v = prompt('Untertitel-Text (Markierungen: *hervorheben* _unterstreichen_ ~durchstreichen~):', sg.text); if (v != null) { sg.text = v; delete sg.words; commit('Untertitel geändert'); } } }, '✎'),
        el('button', { title: 'Löschen', onclick: () => { L.segments.splice(si, 1); commit('Untertitel gelöscht'); } }, '✕')),
      words));
  });
  if (!(L.segments || []).length) box.append(el('div', { class: 'muted' }, 'Noch keine Texte.'));
  return box;
}
let wmenuEl = null;
function closeWordMenu() { if (wmenuEl) { wmenuEl.remove(); wmenuEl = null; } }
document.addEventListener('click', closeWordMenu);
function wordMenu(x, y, L, si, wi, w) {
  closeWordMenu();
  const apply = (action, value, label) => {
    closeWordMenu();
    const r = editSegmentWords(L.segments[si], wi, action, value);
    L.segments[si] = r.seg;
    if (!r.seg.text.trim()) L.segments.splice(si, 1);
    commit(`„${w.text}“ ${label}`);
  };
  const colors = el('div', { class: 'colors' }, ...['#ffd400', '#ff3b5c', '#22d3ee', '#22c55e', '#7c5cff', '#ffffff'].map((col) => el('i', { style: `background:${col}`, onclick: () => apply('color', col, 'gefärbt') })));
  wmenuEl = el('div', { class: 'wmenu', onclick: (e) => e.stopPropagation() },
    el('button', { onclick: () => apply('highlight', null, w.hl ? 'normal' : 'hervorgehoben') }, (w.hl ? '✓ ' : '') + '✨ Hervorheben'),
    el('button', { onclick: () => apply('underline', null, w.ul ? 'normal' : 'unterstrichen') }, (w.ul ? '✓ ' : '') + 'U̲ Unterstreichen'),
    el('button', { onclick: () => apply('strike', null, w.st ? 'normal' : 'durchgestrichen') }, (w.st ? '✓ ' : '') + 'S̶ Durchstreichen'),
    colors,
    el('button', { onclick: () => { const v = prompt('Neues Wort:', w.text); if (v != null && v.trim()) apply('replace', v.trim(), 'ersetzt'); else closeWordMenu(); } }, '✎ Ändern'),
    el('button', { onclick: () => apply('plain', null, 'zurückgesetzt') }, '↺ Normal'),
    el('button', { style: 'color:#f87171', onclick: () => apply('remove', null, 'entfernt') }, '🗑 Wort entfernen'));
  document.body.append(wmenuEl);
  const r = wmenuEl.getBoundingClientRect();
  wmenuEl.style.left = Math.min(x, innerWidth - r.width - 8) + 'px'; wmenuEl.style.top = Math.min(y, innerHeight - r.height - 8) + 'px';
}
async function runAutoCaptions(style) {
  if (!st.loadedRev) return toast('Erst ein Video öffnen.', { err: true });
  toast('🎙️ Untertitel werden aus dem Ton erzeugt…');
  const r = await api('/api/ui/autocaptions', style ? { style } : {});
  if (r.isError || r.error) toast(esc((r.content && r.content[0].text) || r.error).replace(/^❌ /, ''), { err: true, timeout: 12000 });
}

/* ───────── Quality Booster ───────── */
function boostCard() {
  const e = st.project.enhance, c = 'Quality Booster angepasst';
  const sw = el('button', { class: 'switch' + (e.enabled ? ' on' : ''), onclick: () => { e.enabled = !e.enabled; commit(e.enabled ? 'Quality Booster an' : 'Quality Booster aus'); } });
  const card = el('div', { class: 'boost' }, el('h4', {}, '✨ Quality Booster', el('span', { class: 'sw' }, sw)),
    el('p', {}, 'Entrauschen, schärfen, bessere Farben – und beim Export auf Wunsch hochskalieren. Im MP4-Export in voller ffmpeg-Qualität.'));
  if (e.enabled) {
    card.append(slider(e, 'strength', 0, 1, 0.05, 'Stärke', c, (v) => Math.round(v * 100) + ' %'), toggle(e, 'denoise', 'Entrauschen', c, true),
      seg(e, 'upscale', 'Hochskalieren', [[null, 'Aus'], ['1080p', 'HD'], ['1440p', '2K'], ['4k', '4K']], c, null),
      el('button', { class: 'mini', onclick: () => { st.compare = !st.compare; $('bCompare').classList.toggle('on', st.compare); drawNow(); } }, '◐ Vorher / Nachher vergleichen'));
  }
  return card;
}

/* ───────── Effekt-Karten ───────── */
const G = (a, b) => `background:linear-gradient(135deg,${a},${b})`;
const at = () => (st.loadedRev ? video.currentTime : 0);
const span = (len) => { const t = at(); return { start: +t.toFixed(2), end: +Math.min(dur() || t + len, t + len).toFixed(2) }; };
function addLayer(layer, label) {
  if (!st.loadedRev) return toast('Erst ein Video öffnen.', { err: true });
  const L = normalizeLayer(layer, dur());
  st.project.layers.push(L); st.selected = L.id;
  commit(`${label} hinzugefügt`);
  toast(`${esc(label)} hinzugefügt · ab ${tc(L.start).slice(0, 5)}`, { ms: 'sofort' });
}
function setLook(f, label) { st.project.filter = { ...DEFAULT_FILTER, ...f }; commit(`Look: ${label}`); toast(`Look „${esc(label)}“ angewendet`); }
function capLayer() { return st.project.layers.find((l) => l.type === 'captions'); }
const FX = [
  ['⭐ Beliebt', [
    ['🎙️', 'Auto-Untertitel', 'aus dem Ton', G('#7c5cff', '#22d3ee'), () => runAutoCaptions()],
    ['✨', 'Quality Booster', 'schärfer & klarer', G('#ff5ca8', '#7c5cff'), () => { st.project.enhance.enabled = !st.project.enhance.enabled; commit(st.project.enhance.enabled ? 'Quality Booster an' : 'Quality Booster aus'); select(null); }, () => st.project.enhance.enabled],
    ['🎬', 'Kino-Look', 'Balken + Farben', G('#0f172a', '#f59e0b'), () => { setLook({ contrast: 1.12, saturate: 0.85, vignette: 0.35 }, 'Kino'); addLayer({ type: 'effect', kind: 'letterbox', name: 'Kino-Balken', amount: 0.11, start: 0, end: dur() }, 'Kino-Balken'); }],
    ['📱', 'TikTok-Paket', 'Hook + Balken + Puls', G('#ff0050', '#00f2ea'), () => {
      addLayer({ type: 'text', name: 'Hook', text: 'WARTE BIS ZUM ENDE 😳', x: 0.5, y: 0.16, size: 0.065, anim: 'bounce', out: 'pop', glow: true, start: 0, end: Math.min(dur(), 2.5) }, 'Hook-Titel');
      addLayer({ type: 'progress', name: 'Fortschritt', position: 'top', color: '#ff0050', height: 0.007, start: 0, end: dur() }, 'Fortschrittsbalken');
      addLayer({ type: 'effect', kind: 'zoompulse', name: 'Zoom-Puls', intensity: 0.5, bpm: 120, start: 0, end: Math.min(dur(), 3) }, 'Zoom-Puls');
    }],
    ['💬', 'KI fragen', 'per Chat', G('#22c55e', '#0ea5e9'), () => { openTab('chat'); $('chatIn').focus(); }],
  ]],
  ['T Titel & Text', [
    ['Aa', 'Pop-Titel', 'springt rein', G('#7c5cff', '#a855f7'), () => addLayer({ type: 'text', name: 'Titel', text: 'DEIN TITEL', x: 0.5, y: 0.2, size: 0.07, anim: 'pop', out: 'fade', ...span(3) }, 'Pop-Titel')],
    ['✦', 'Neon', 'leuchtet', G('#020617', '#ec4899'), () => addLayer({ type: 'text', name: 'Neon', text: 'NEON', x: 0.5, y: 0.5, size: 0.09, color: '#ff4fd8', glow: '#ff4fd8', stroke: '#000000', font: 'rounded', anim: 'blur', out: 'fade', ...span(3) }, 'Neon-Text')],
    ['🌈', 'Verlauf', 'Farbverlauf', G('#f97316', '#ec4899'), () => addLayer({ type: 'text', name: 'Verlauf', text: 'WOW', x: 0.5, y: 0.45, size: 0.12, gradient: ['#ffd400', '#ff3b5c'], font: 'impact', anim: 'zoom', out: 'zoom', ...span(2.5) }, 'Verlauf-Titel')],
    ['⌨', 'Schreibmaschine', 'tippt sich', G('#334155', '#0f172a'), () => addLayer({ type: 'text', name: 'Tippen', text: 'Es war einmal…', x: 0.5, y: 0.82, size: 0.045, font: 'mono', anim: 'typewriter', bg: '#000000cc', color: '#ffffff', ...span(4) }, 'Schreibmaschine')],
    ['▚', 'Glitch-Titel', 'digital', G('#00e5ff', '#ff004c'), () => addLayer({ type: 'text', name: 'Glitch', text: 'GLITCH', x: 0.5, y: 0.5, size: 0.1, font: 'impact', anim: 'glitch', out: 'fade', ...span(2.5) }, 'Glitch-Titel')],
    ['〰', 'Welle', 'Buchstaben wellen', G('#06b6d4', '#3b82f6'), () => addLayer({ type: 'text', name: 'Welle', text: 'Sommer 2026', x: 0.5, y: 0.3, size: 0.07, font: 'rounded', anim: 'wave', out: 'fade', ...span(3) }, 'Wellen-Text')],
    ['🎞', 'Kino-Titel', 'elegant', G('#111827', '#4b5563'), () => addLayer({ type: 'text', name: 'Kino-Titel', text: 'Ein Film von Dir', x: 0.5, y: 0.5, size: 0.05, font: 'serif', weight: 500, anim: 'fade', out: 'fade', fade: 0.4, ...span(3.5) }, 'Kino-Titel')],
    ['💥', 'Hüpfend', 'Bounce', G('#facc15', '#f97316'), () => addLayer({ type: 'text', name: 'Bounce', text: 'BOOM!', x: 0.5, y: 0.35, size: 0.1, color: '#ffd400', font: 'impact', anim: 'bounce', out: 'pop', rotate: -6, ...span(2) }, 'Bounce-Text')],
    ['▭', 'Bauchbinde', 'Name + Titel', G('#0ea5e9', '#7c5cff'), () => addLayer({ type: 'lowerthird', name: 'Bauchbinde', title: 'Max Mustermann', subtitle: 'Gründer & Creator', color: '#7c5cff', ...span(4) }, 'Bauchbinde')],
  ]],
  ['≡ Untertitel-Stil', CAP_STYLES.map(([v, t], i) => [['Aa', '▇', '♪', '•••', '—', '✦'][i], t.split(' (')[0], t.includes('(') ? t.split('(')[1].replace(')', '') : '', [G('#111', '#ffd400'), G('#111', '#ffd400'), G('#7c5cff', '#22d3ee'), G('#22c55e', '#0ea5e9'), G('#111', '#555'), G('#020617', '#ff4fd8')][i], () => {
    const L = capLayer();
    if (L) { L.style = v; delete L.box; commit(`Untertitel-Stil: ${t}`); toast(`Untertitel-Stil „${esc(t)}“`); }
    else addLayer({ type: 'captions', name: 'Untertitel', style: v, start: 0, end: dur(), segments: [{ start: at(), end: Math.min(dur(), at() + 2.5), text: 'So sehen deine *Untertitel* aus' }] }, 'Untertitel');
  }, () => (capLayer() && (capLayer().style || (capLayer().box ? 'box' : 'tiktok'))) === v])],
  ['✦ Effekte & Übergänge', [
    ['⚡', 'Blitz', 'Übergang', G('#fff', '#a5b4fc'), () => addLayer({ type: 'effect', kind: 'flash', name: 'Blitz', intensity: 0.9, ...span(0.35) }, 'Blitz')],
    ['◼', 'Schwarzblende', 'durch Schwarz', G('#000', '#374151'), () => addLayer({ type: 'effect', kind: 'fadeblack', dir: 'dip', name: 'Schwarzblende', ...span(0.8) }, 'Schwarzblende')],
    ['〜', 'Wackeln', 'Kamera-Shake', G('#ef4444', '#f97316'), () => addLayer({ type: 'effect', kind: 'shake', name: 'Wackeln', intensity: 0.6, ...span(1) }, 'Wackeln')],
    ['⊕', 'Zoom-Puls', 'im Takt', G('#ec4899', '#8b5cf6'), () => addLayer({ type: 'effect', kind: 'zoompulse', name: 'Zoom-Puls', bpm: 120, intensity: 0.6, ...span(4) }, 'Zoom-Puls')],
    ['▚', 'Glitch', 'digital kaputt', G('#00e5ff', '#ff004c'), () => addLayer({ type: 'effect', kind: 'glitch', name: 'Glitch', intensity: 0.7, ...span(1.2) }, 'Glitch')],
    ['📼', 'VHS', 'Retro-Kassette', G('#1e3a8a', '#be185d'), () => addLayer({ type: 'effect', kind: 'vhs', name: 'VHS', intensity: 0.7, ...span(5) }, 'VHS-Look')],
    ['░', 'Filmkorn', 'analog', G('#57534e', '#a8a29e'), () => addLayer({ type: 'effect', kind: 'grain', name: 'Filmkorn', intensity: 0.5, start: 0, end: dur() }, 'Filmkorn')],
    ['▬', 'Kino-Balken', 'Letterbox', G('#000', '#1f2937'), () => addLayer({ type: 'effect', kind: 'letterbox', name: 'Kino-Balken', amount: 0.11, start: 0, end: dur() }, 'Kino-Balken')],
    ['☀', 'Light Leak', 'warmes Licht', G('#ff7a2f', '#ff2f7a'), () => addLayer({ type: 'effect', kind: 'lightleak', name: 'Light Leak', intensity: 0.6, ...span(3) }, 'Light Leak')],
    ['✺', 'Speedlines', 'Anime-Tempo', G('#e5e7eb', '#6b7280'), () => addLayer({ type: 'effect', kind: 'speedlines', name: 'Speedlines', intensity: 0.6, ...span(1.5) }, 'Speedlines')],
    ['🎉', 'Konfetti', 'Party', G('#facc15', '#ec4899'), () => addLayer({ type: 'effect', kind: 'confetti', name: 'Konfetti', intensity: 0.7, ...span(3) }, 'Konfetti')],
    ['❤️', 'Herzen', 'steigen auf', G('#fb7185', '#e11d48'), () => addLayer({ type: 'effect', kind: 'hearts', name: 'Herzen', intensity: 0.6, ...span(3) }, 'Herzen')],
    ['❄', 'Schnee', 'Winter', G('#e0f2fe', '#64748b'), () => addLayer({ type: 'effect', kind: 'snow', name: 'Schnee', intensity: 0.6, ...span(5) }, 'Schnee')],
    ['☂', 'Regen', 'Stimmung', G('#334155', '#0f172a'), () => addLayer({ type: 'effect', kind: 'rain', name: 'Regen', intensity: 0.6, ...span(5) }, 'Regen')],
    ['◐', 'S/W-Moment', 'nur kurz', G('#000', '#fff'), () => addLayer({ type: 'effect', kind: 'grade', look: 'bw', name: 'Schwarz-Weiß', ...span(2) }, 'Schwarz-Weiß-Moment')],
  ]],
  ['★ Sticker', STICKERS.map((e) => [e, '', '', '', () => addLayer({ type: 'sticker', name: 'Sticker ' + e, emoji: e, x: 0.78, y: 0.28, size: 0.13, anim: 'pop', loop: 'float', out: 'pop', ...span(2.5) }, 'Sticker ' + e)])],
  ['🎨 Looks (ganzes Video)', [
    ['🎬', 'Kino', '', G('#0f172a', '#f59e0b'), () => setLook({ contrast: 1.12, saturate: 0.85, vignette: 0.35 }, 'Kino')],
    ['📷', 'Vintage', '', G('#78350f', '#fbbf24'), () => setLook({ sepia: 0.35, contrast: 0.95, saturate: 0.85, vignette: 0.45, brightness: 1.04 }, 'Vintage')],
    ['◐', 'Schwarz-Weiß', '', G('#000', '#d4d4d4'), () => setLook({ grayscale: 1, contrast: 1.15 }, 'Schwarz-Weiß')],
    ['🌈', 'Lebendig', '', G('#22c55e', '#ec4899'), () => setLook({ saturate: 1.45, contrast: 1.08 }, 'Lebendig')],
    ['🌊', 'Teal & Orange', '', G('#0d9488', '#f97316'), () => setLook({ hue: -10, saturate: 1.25, contrast: 1.12, vignette: 0.2 }, 'Teal & Orange')],
    ['🌅', 'Warm', '', G('#f97316', '#facc15'), () => setLook({ sepia: 0.2, saturate: 1.2, brightness: 1.03 }, 'Warm')],
    ['❄', 'Kühl', '', G('#0ea5e9', '#6366f1'), () => setLook({ hue: 12, saturate: 0.92, brightness: 1.03 }, 'Kühl')],
    ['🌙', 'Dramatisch', '', G('#111827', '#7c3aed'), () => setLook({ contrast: 1.35, saturate: 0.75, brightness: 0.92, vignette: 0.55 }, 'Dramatisch')],
    ['↺', 'Zurücksetzen', '', G('#27272a', '#3f3f46'), () => setLook({}, 'Original')],
  ]],
];
function renderFx() {
  const box = el('div', { class: 'fx' }, el('div', { class: 'hint' }, 'Klick auf eine Karte – sie wird an der aktuellen Stelle eingefügt. Danach links feinjustieren oder im Chat sagen, was anders sein soll.'));
  for (const [title, cards] of FX) {
    box.append(el('h5', {}, title));
    const grid = el('div', { class: 'fxgrid' + (title.includes('Sticker') ? ' stickers' : '') });
    for (const [icon, name, sub, bg, fn, isOn] of cards) {
      const b = el('button', { class: 'fxc', title: name || icon, onclick: fn }, el('div', { class: 'art', style: bg || '' }, icon), name ? el('div', { class: 'lb' }, name, sub ? el('small', {}, sub) : null) : null);
      if (isOn) b._isOn = isOn;
      grid.append(b);
    }
    box.append(grid);
  }
  $('tab-fx').append(box);
}
function renderFxState() { document.querySelectorAll('.fxc').forEach((b) => { if (b._isOn) b.classList.toggle('on', !!b._isOn()); }); }

/* ───────── Chat (tippen oder sprechen) ───────── */
const SUGG = ['Mach Untertitel', 'Unterstreiche das Wort …', 'Quality Booster an', 'Gib dem Video einen Kino-Look', 'Markiere alle Autos rot', 'Mach einen Hook-Titel', 'Exportiere als MP4'];
function renderLive() {
  const b = $('livebar'); if (!b) return;
  const lv = st.live || {}, who = (lv.listening && lv.listening[0]) || (lv.live && lv.live[0]);
  b.className = 'livebar' + (who || lv.auto ? ' on' : '');
  b.innerHTML = '';
  // Wer arbeitet im Hintergrund? Claude (Abo) oder Gemini (kostenloser Schlüssel)
  const provBar = el('div', { class: 'aimode prov' }, ...[['claude', '✳︎ Claude (Abo)', 'Nutzt dein Claude-Abo – am stärksten'], ['gemini', '✦ Gemini (gratis)', 'Kostenlos mit eigenem Google-Schlüssel – schont dein Claude-Kontingent']].map(([p, l, tip]) =>
    el('button', { class: (lv.provider || 'claude') === p ? 'on' : '', title: tip, onclick: () => api('/api/ui/provider', { provider: p }) }, l)));
  const keyForm = () => {
    const inp = el('input', { type: 'password', placeholder: 'Gemini-Schlüssel hier einfügen', autocomplete: 'off' });
    const btn = el('button', { class: 'gsave' }, 'Speichern');
    btn.onclick = async () => {
      btn.disabled = true; btn.textContent = 'Prüfe…';
      const r = await fetch('/api/ui/gemini-key', { method: 'POST', headers: { 'content-type': 'application/json', 'x-vibeedit-token': TOKEN }, body: JSON.stringify({ key: inp.value }) }).then((x) => x.json()).catch((e) => ({ error: e.message }));
      btn.disabled = false; btn.textContent = 'Speichern';
      if (r.ok) { st.showKeyForm = false; toast('✅ Gemini verbunden (' + esc(r.model) + ') – kostenlos.', { timeout: 6000 }); renderLive(); } else toast(esc(r.error || 'Fehler'), { err: true, timeout: 12000 });
    };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') btn.onclick(); });
    return el('div', { class: 'gkey' },
      el('div', {}, '1. Kostenlosen Schlüssel holen: ', el('a', { href: 'https://aistudio.google.com/apikey', target: '_blank', rel: 'noopener' }, 'aistudio.google.com/apikey'), ' → „API-Schlüssel erstellen“ → kopieren.'),
      el('div', {}, '2. Hier einfügen:'), el('div', { class: 'grow' }, inp, btn),
      el('div', { class: 'muted' }, 'Der Schlüssel bleibt nur auf deinem Mac. Hinweis: Im Gratis-Tarif darf Google Eingaben (auch Videobilder) zur Verbesserung seiner Dienste nutzen.'));
  };
  if (!who && lv.provider === 'gemini' && (!lv.geminiKey || st.showKeyForm)) {
    b.className = 'livebar on';
    b.append(provBar, el('div', { class: 'st', style: 'margin-top:8px' }, el('b', {}, 'Gemini kostenlos verbinden'), lv.geminiKey ? el('a', { style: 'margin-left:auto', onclick: () => { st.showKeyForm = false; renderLive(); } }, 'Abbrechen') : ''), keyForm());
    return;
  }
  if (!who && lv.auto) {
    const name = lv.auto;
    b.append(provBar, el('div', { class: 'st', style: 'margin-top:8px' }, el('span', { class: 'dot' }), el('span', {}, el('b', {}, name), lv.analyzing ? ' schaut sich dein Video an und analysiert alles… (du kannst schon schreiben)' : lv.autoBusy ? ' arbeitet an deiner Anfrage…' : lv.analyzed ? ' kennt dein Video – schreib oder sprich einfach.' : ' ist bereit – schreib oder sprich einfach.'),
      lv.autoBusy ? el('a', { style: 'margin-left:auto', onclick: () => api('/api/ui/stop') }, 'Stopp') : el('a', { style: 'margin-left:auto', title: 'Die KI vergisst den bisherigen Verlauf', onclick: () => api('/api/ui/newchat') }, 'Neuer Chat')),
      lv.provider === 'gemini' ? el('div', { class: 'muted', style: 'margin-top:4px;font-size:11px' }, `Modell: ${lv.geminiModel || 'Gemini'} · kostenlos · `, el('a', { onclick: () => { st.showKeyForm = true; renderLive(); } }, 'Schlüssel ändern')) : '');
  } else if (who) {
    const busy = st.job && st.job.status === 'running' && st.job.fromChat;
    b.append(el('div', { class: 'st' }, el('span', { class: 'dot' }), el('span', {}, el('b', {}, who), busy ? ' arbeitet an deiner Anfrage…' : lv.listening.length ? ' hört zu – schreib oder sprich einfach.' : ' ist im Live-Modus.')));
  } else {
    const connected = st.agents.length > 0;
    const how = el('div', { class: 'how', hidden: true },
      'Der Chat hier wird von deiner KI-App bearbeitet. Starte dafür einmal den Live-Modus:',
      el('ol', {},
        el('li', {}, el('b', {}, 'Claude Code:'), ' tippe ', el('code', {}, '/mcp__vibeedit__live')),
        el('li', {}, el('b', {}, 'Claude-App:'), ' ＋ → Vibeedit → „Live-Modus“, oder schreib: ', el('code', {}, 'Starte den Vibeedit Live-Modus')),
        el('li', {}, el('b', {}, 'Codex:'), ' schreib: ', el('code', {}, 'Starte den Vibeedit Live-Modus'))),
      el('div', { style: 'margin-top:6px' }, 'Ohne Live-Modus verstehe ich hier schon: Untertitel, Quality Booster, Looks (Kino, Vintage, S/W …), Rückgängig, Export.'),
      el('div', { style: 'margin-top:6px' }, el('a', { onclick: () => navigator.clipboard.writeText('Starte den Vibeedit Live-Modus').then(() => toast('Kopiert – jetzt in Claude oder Codex einfügen')) }, 'Satz kopieren')));
    b.append(el('div', { class: 'st' }, el('span', { class: 'dot' }), el('span', {}, connected ? `${st.agents[0].name} ist verbunden, hört aber gerade nicht zu. ` : 'Keine KI verbunden. '), el('a', { onclick: () => { how.hidden = !how.hidden; } }, 'So geht’s')), how);
    if (lv.queued) b.append(el('div', { class: 'how' }, `📨 ${lv.queued} Anfrage(n) warten – sobald der Live-Modus läuft, werden sie bearbeitet.`));
  }
  renderAgents();
}
function msgEl(m) {
  const meta = el('div', { class: 'meta' });
  if (m.role === 'user') {
    if (m.status === 'queued') meta.append(el('span', {}, '⏳ wartet auf KI'));
    if (m.status === 'working') meta.append(el('span', { class: 'spin' }), el('span', {}, `${m.agent || 'KI'} arbeitet`));
    if (m.status === 'done') meta.append(el('span', {}, '✓ erledigt'));
    if (m.status === 'local') meta.append(el('span', {}, '✓'));
  } else if (m.ms != null) meta.append(el('span', { class: 'chip' }, `⚡ ${fmtMs(m.ms)}`));
  return el('div', { class: 'msg ' + m.role + (m.error ? ' err' : ''), 'data-id': m.id }, m.role === 'ai' ? el('div', { class: 'who' }, m.agent || 'KI') : null, m.text, meta.childNodes.length ? meta : null);
}
function renderChat() {
  const box = $('chat'); box.innerHTML = '';
  if (!st.chat.length) {
    box.append(el('div', { class: 'welcome' }, el('b', {}, 'Sag mir, was ich ändern soll.'), el('br'), 'Tippen oder auf 🎙️ drücken und sprechen.'),
      el('div', { class: 'sugg' }, ...SUGG.map((t) => el('button', { onclick: () => { $('chatIn').value = t.replace(' …', ' '); $('chatIn').focus(); autoGrow(); } }, t))));
    return;
  }
  st.chat.slice(-80).forEach((m) => box.append(msgEl(m)));
  box.scrollTop = box.scrollHeight;
}
function upsertChat(m) {
  const i = st.chat.findIndex((x) => x.id === m.id);
  if (i >= 0) st.chat[i] = m; else st.chat.push(m);
  const old = document.querySelector(`.msg[data-id="${m.id}"]`);
  if (old) old.replaceWith(msgEl(m)); else renderChat();
  if (m.role === 'ai' && i < 0 && !document.querySelector('.tab[data-tab="chat"]').classList.contains('on')) toast(`<b>${esc(m.agent || 'KI')}</b>: ${esc(m.text.slice(0, 140))}`, { timeout: 6000 });
  renderLive();
}
const autoGrow = () => { const t = $('chatIn'); t.style.height = 'auto'; t.style.height = Math.min(120, t.scrollHeight) + 'px'; };

// Schnellbefehle, die ohne KI sofort funktionieren (nur wenn gerade keine KI im Live-Modus ist)
const QUICK = [
  [/untertitel|captions|subtitles/i, /(unterstreich|hervorheb|entfern|lösch|rot|farb|wort)/i, async () => { await runAutoCaptions(); return 'Ich erzeuge die Untertitel aus dem Ton – der Fortschritt steht auf dem Video.'; }],
  [/quality|qualität|booster|schärfer|besser aussehen|hd|4k/i, null, () => { st.project.enhance.enabled = true; if (/4k/i.test(lastQ)) st.project.enhance.upscale = '4k'; commit('Quality Booster an'); return `✨ Quality Booster ist an${st.project.enhance.upscale ? ' (Export in ' + st.project.enhance.upscale + ')' : ''}. Mit „◐ Vorher / Nachher“ unten links kannst du vergleichen.`; }],
  [/rückgängig|undo|zurück/i, null, () => { api('/api/ui/undo'); return '↩︎ Rückgängig gemacht.'; }],
  [/export|speicher|mp4/i, null, () => { $('bExport').click(); return '📤 Export gestartet – der Fortschritt steht auf dem Video.'; }],
  [/kino|cinematic|film-?look/i, null, () => { FX[0][1][2][4](); return '🎬 Kino-Look angewendet.'; }],
  [/schwarz.?wei|s\/w|black.?white/i, null, () => { setLook({ grayscale: 1, contrast: 1.15 }, 'Schwarz-Weiß'); return '◐ Schwarz-Weiß angewendet.'; }],
  [/vintage|retro/i, null, () => { setLook({ sepia: 0.35, contrast: 0.95, saturate: 0.85, vignette: 0.45, brightness: 1.04 }, 'Vintage'); return '📷 Vintage-Look angewendet.'; }],
  [/konfetti/i, null, () => { addLayer({ type: 'effect', kind: 'confetti', name: 'Konfetti', intensity: 0.7, ...span(3) }, 'Konfetti'); return '🎉 Konfetti ab der aktuellen Stelle.'; }],
];
let lastQ = '';
async function sendChat(text) {
  text = String(text || '').trim(); if (!text) return;
  $('chatIn').value = ''; autoGrow();
  const lv = st.live || {};
  const aiReady = (lv.listening && lv.listening.length) || (lv.live && lv.live.length);
  // Schnellbefehle nur, wenn keine KI da ist – sonst macht Claude alles (versteht Sätze besser)
  if (!aiReady && !lv.auto) {
    lastQ = text;
    const q = QUICK.find(([re, not]) => re.test(text) && !(not && not.test(text)));
    if (q) {
      const t0 = performance.now();
      st.chat.push({ id: uid('m'), role: 'user', text, status: 'local' });
      const answer = await q[2]();
      st.chat.push({ id: uid('m'), role: 'ai', agent: 'Vibeedit', text: answer, ms: performance.now() - t0 });
      renderChat(); return;
    }
  }
  await api('/api/ui/chat', { text, playhead: video.currentTime }); // Status kommt per Live-Event
}
let rec = null;
const micUI = (on, txt) => { $('bMic').classList.toggle('rec', on); if (!on) $('bMic').style.setProperty('--lvl', 0); $('interim').innerHTML = txt || ''; $('interim').classList.toggle('on', !!txt); };
// Lautstärke messen: zeigt am Mikro-Knopf, dass Vibeedit dich hört (stoppt NICHT von selbst)
function voiceMeter(stream) {
  let ac; try { ac = new AudioContext(); } catch { return { stop() {}, heard: () => true }; }
  const an = ac.createAnalyser(); an.fftSize = 1024; ac.createMediaStreamSource(stream).connect(an);
  const data = new Float32Array(an.fftSize), t0 = performance.now();
  let floor = 0.004, heard = false, stopped = false, timer = 0;
  const tick = () => {
    if (stopped) return;
    an.getFloatTimeDomainData(data); let sum = 0; for (const v of data) sum += v * v;
    const rms = Math.sqrt(sum / data.length), thr = Math.max(floor * 2.6, 0.012);
    if (performance.now() - t0 < 350) floor = Math.max(floor, rms);
    else if (rms > thr) heard = true;
    $('bMic').style.setProperty('--lvl', Math.min(1, rms / (thr * 3)).toFixed(2));
    timer = setTimeout(tick, 60);
  };
  ac.resume().catch(() => {}); tick();
  return { stop() { if (stopped) return; stopped = true; clearTimeout(timer); ac.close().catch(() => {}); }, heard: () => heard };
}
const MAX_REC = 5 * 60 * 1000; // Sicherheitsgrenze: 5 Minuten
// Erkannten Text ins Eingabefeld schreiben (NICHT abschicken – du schickst selbst mit Enter)
function putSpeech(text, ms) {
  const inp = $('chatIn'), cur = inp.value.trim();
  inp.value = (cur ? cur + ' ' : '') + text.trim(); autoGrow();
  toast(`🎙️ ${ms != null ? `Erkannt in ${(ms / 1000).toFixed(1)} s – ` : ''}Text steht im Eingabefeld. Prüfen und mit <b>Enter</b> abschicken.`, { timeout: 5000 });
}
async function startMic() {
  if (rec) return;
  rec = { stop: () => {}, starting: true };
  micUI(true, '🎙️ Mikrofon wird gestartet…');
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
  catch (e) {
    rec = null; micUI(false);
    return toast(e.name === 'NotAllowedError' || e.name === 'SecurityError' ? 'Mikrofon ist blockiert. Erlaube es: Systemeinstellungen → Datenschutz & Sicherheit → Mikrofon → Google Chrome einschalten. Außerdem links in der Adressleiste (Schloss-Symbol) Mikrofon „Zulassen“. Dann Vibeedit neu öffnen.' : 'Kein Mikrofon gefunden: ' + esc(e.message), { err: true, timeout: 14000 });
  }
  const endStream = () => stream.getTracks().forEach((t) => t.stop());
  const meter = voiceMeter(stream);
  const hint = '🔴 Aufnahme läuft – fertig? Nochmal <b>M</b> drücken (oder Mikro-Knopf)';
  // 1) Lokal mit whisper.cpp (offline, sehr genau)
  if (st.whisper && st.ffmpeg && window.MediaRecorder) {
    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((m) => MediaRecorder.isTypeSupported(m));
    const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined), chunks = [];
    const cap = setTimeout(() => mr.state !== 'inactive' && mr.stop(), MAX_REC);
    rec = { stop: () => mr.state !== 'inactive' && mr.stop() };
    mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    mr.onstop = async () => {
      clearTimeout(cap); meter.stop(); endStream(); rec = null;
      if (!meter.heard()) { micUI(false); return toast('Ich habe nichts gehört. Ist das richtige Mikrofon gewählt? (Systemeinstellungen → Ton → Eingabe)', { timeout: 8000 }); }
      micUI(false, '⏳ Wird in Text umgewandelt…');
      const t0 = performance.now();
      try {
        const r = await fetch('/api/ui/transcribe', { method: 'PUT', headers: { 'x-vibeedit-token': TOKEN }, body: new Blob(chunks, { type: mr.mimeType }) }).then((x) => x.json());
        micUI(false);
        if (r.text) putSpeech(r.text, performance.now() - t0);
        else toast(r.error ? 'Spracherkennung: ' + esc(r.error) : 'Ich habe nichts verstanden – nochmal?', { err: !!r.error, timeout: 8000 });
      } catch (e) { micUI(false); toast('Spracherkennung fehlgeschlagen: ' + esc(e.message), { err: true }); }
    };
    mr.start(250); micUI(true, hint);
    return;
  }
  // 2) Sonst die Spracherkennung des Browsers – läuft weiter, bis du stoppst
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { meter.stop(); endStream(); rec = null; micUI(false); return toast('Dieser Browser kann keine Sprache erkennen. Installiere einmal  brew install whisper-cpp  (läuft lokal), oder nutze die Mac-Diktierfunktion (2× Fn).', { err: true, timeout: 12000 }); }
  let finalText = '', interim = '', errShown = false, wanted = true, r = null;
  const cap = setTimeout(() => { wanted = false; r && r.stop(); }, MAX_REC);
  const finish = () => {
    clearTimeout(cap); meter.stop(); endStream(); micUI(false); rec = null;
    const text = (finalText + interim).trim();
    if (text) putSpeech(text); else if (!errShown) toast('Ich habe nichts verstanden – nochmal?', { timeout: 5000 });
  };
  const begin = () => {
    r = new SR(); r.lang = 'de-DE'; r.interimResults = true; r.continuous = true;
    r.onresult = (e) => {
      interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) { if (e.results[i].isFinal) finalText += e.results[i][0].transcript + ' '; else interim += e.results[i][0].transcript; }
      micUI(true, hint + '<br>' + esc((finalText + interim).trim()));
    };
    r.onerror = (e) => {
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      wanted = false; if (errShown) return; errShown = true;
      const msg = { 'not-allowed': 'Mikrofon blockiert – Systemeinstellungen → Datenschutz & Sicherheit → Mikrofon → Chrome erlauben.', 'service-not-allowed': 'Die Spracherkennung dieses Browsers ist hier nicht verfügbar (am besten Google Chrome nutzen).', network: 'Die Spracherkennung von Chrome braucht Internet.', 'audio-capture': 'Kein Mikrofon gefunden.', 'language-not-supported': 'Deutsch wird von der Spracherkennung nicht unterstützt.' }[e.error];
      toast((msg || 'Spracheingabe: ' + esc(e.error)) + ' Tipp: brew install whisper-cpp – dann erkennt Vibeedit Sprache lokal und offline.', { err: true, timeout: 14000 });
    };
    // Chrome beendet die Erkennung manchmal selbst nach einer Pause → weitermachen, bis du stoppst
    r.onend = () => { if (wanted) { finalText += interim ? interim + ' ' : ''; interim = ''; try { begin(); return; } catch {} } finish(); };
    r.start();
  };
  rec = { stop: () => { wanted = false; r && r.stop(); } };
  try { begin(); micUI(true, hint); }
  catch (e) { clearTimeout(cap); meter.stop(); endStream(); rec = null; micUI(false); toast('Spracheingabe: ' + esc(e.message), { err: true }); }
}
function initChat() {
  const inp = $('chatIn');
  inp.addEventListener('input', autoGrow);
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendChat(inp.value); } });
  $('bSend').onclick = () => sendChat(inp.value);
  $('bMic').onclick = () => (rec ? (!rec.starting && rec.stop()) : startMic());
  renderChat(); renderLive();
}

/* ───────── Fortschrittskreis auf dem Video ───────── */
const ring = { shown: 0, target: 0, doneUntil: 0, last: null };
function jobChanged() {
  const j = st.job;
  if (j && j.status === 'done') { ring.doneUntil = performance.now() + 1800; ring.last = j; }
  renderLive();
}
function tickRing() {
  const now = performance.now(), j = st.job && st.job.status === 'running' ? st.job : null;
  let who = '', msg = '', pct = null, time = '';
  if (st.exportProg) { who = 'Export'; msg = st.exportProg.msg; pct = st.exportProg.pct; }
  else if (j) {
    who = j.agent === 'Du' ? 'Vibeedit' : j.agent; msg = st.localProg ? st.localProg.msg : j.message || 'arbeitet…';
    const el_ = (Date.now() - j.started) / 1000;
    // Ohne gemeldeten Fortschritt langsam weiterlaufen lassen (max. 92 %)
    pct = Math.max(j.percent, Math.min(92, j.percent + el_ * 0.6));
    time = `${el_.toFixed(1).replace('.', ',')} s`;
  } else if (st.localProg) { who = 'KI'; msg = st.localProg.msg; pct = st.localProg.pct; }
  const r = $('ring');
  if (pct != null) {
    ring.target = pct; ring.shown += (ring.target - ring.shown) * 0.12;
    r.classList.add('on'); r.classList.remove('done');
    $('ringWho').textContent = who; $('ringMsg').textContent = msg; $('ringTime').textContent = time;
  } else if (now < ring.doneUntil && ring.last) {
    ring.shown += (100 - ring.shown) * 0.25;
    r.classList.add('on', 'done');
    $('ringWho').textContent = '✓ Fertig'; $('ringMsg').textContent = ring.last.message && ring.last.message !== 'Fertig' ? ring.last.message : (ring.last.text || '');
    $('ringTime').textContent = ring.last.ms != null ? `in ${fmtMs(ring.last.ms)}` : '';
  } else { r.classList.remove('on'); if (!r.classList.contains('on')) ring.shown = 0; return; }
  $('ringArc').style.strokeDashoffset = (213.6 * (1 - clamp(ring.shown, 0, 100) / 100)).toFixed(1);
  $('ringPct').textContent = Math.round(ring.shown) + ' %';
}

/* ───────── Upload ───────── */
function upload(file) {
  if (!file || !/^video\//.test(file.type) && !/\.(mp4|mov|m4v|webm|mkv)$/i.test(file.name)) return toast('Bitte eine Videodatei wählen.', { err: true });
  const xhr = new XMLHttpRequest();
  xhr.open('PUT', `/api/ui/upload?name=${encodeURIComponent(file.name)}`);
  xhr.setRequestHeader('x-vibeedit-token', TOKEN);
  const t = el('div', { class: 'toast' }, el('span', { class: 'spin' }), el('span', {}, `„${file.name}“ wird geladen… 0 %`));
  $('toasts').append(t);
  xhr.upload.onprogress = (e) => { if (e.lengthComputable) t.lastChild.textContent = `„${file.name}“ wird geladen… ${Math.round((e.loaded / e.total) * 100)} %`; };
  xhr.onloadend = () => { t.remove(); if (xhr.status !== 200) toast('Upload fehlgeschlagen.', { err: true }); };
  xhr.send(file);
}

/* ───────── Events ───────── */
function updateUndo() { $('bUndo').disabled = !st.canUndo; $('bRedo').disabled = !st.canRedo; }
$('bUndo').onclick = () => api('/api/ui/undo');
$('bRedo').onclick = () => api('/api/ui/redo');
$('bOpen').onclick = () => $('file').click();
$('pick').onclick = (e) => { e.preventDefault(); $('file').click(); };
$('file').onchange = (e) => { upload(e.target.files[0]); e.target.value = ''; };
$('bPlay').onclick = togglePlay;
$('bStart').onclick = () => { video.pause(); video.currentTime = trimStart(); };
$('bBack').onclick = () => step(-1 / 30);
$('bFwd').onclick = () => step(1 / 30);
$('bLoop').onclick = () => { st.loop = !st.loop; $('bLoop').classList.toggle('on', st.loop); };
$('bMute').onclick = () => { video.muted = !video.muted; updateMute(); };
$('bFull').onclick = () => $('stage').requestFullscreen && $('stage').requestFullscreen();
$('bCompare').onclick = () => { st.compare = !st.compare; $('bCompare').classList.toggle('on', st.compare); drawNow(); };
$('bExport').onclick = async () => {
  const r = await api('/api/ui/export', {});
  if (r.error) toast(esc(r.error), { err: true }); else toast(`Export gestartet → <b>${esc(r.out.split('/').pop())}</b>`);
};
document.querySelectorAll('.tab').forEach((t) => { t.onclick = () => openTab(t.dataset.tab); });
const stage = $('stage');
['dragenter', 'dragover'].forEach((n) => stage.addEventListener(n, (e) => { e.preventDefault(); $('dropping').classList.add('on'); }));
['dragleave', 'drop'].forEach((n) => stage.addEventListener(n, (e) => { e.preventDefault(); if (n === 'drop' || e.target === $('dropping')) $('dropping').classList.remove('on'); }));
stage.addEventListener('drop', (e) => upload(e.dataTransfer.files[0]));
let micDown = 0;
// M gedrückt halten (länger als 0,6 s) und loslassen = Aufnahme beenden
window.addEventListener('keyup', (e) => { if (e.key.toLowerCase() === 'm' && micDown && performance.now() - micDown > 600 && rec && !/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) { const t = () => (rec && !rec.starting ? rec.stop() : rec && setTimeout(t, 50)); t(); } micDown = 0; });
window.addEventListener('keydown', (e) => {
  if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
  const mod = e.metaKey || e.ctrlKey;
  if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
  else if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); api(e.shiftKey ? '/api/ui/redo' : '/api/ui/undo'); }
  else if (mod && e.key.toLowerCase() === 'e') { e.preventDefault(); $('bExport').click(); }
  else if (e.key === 'ArrowLeft') step(e.shiftKey ? -1 : -1 / 30);
  else if (e.key === 'ArrowRight') step(e.shiftKey ? 1 : 1 / 30);
  else if (e.key === 'Home') $('bStart').click();
  else if ((e.key === 'Backspace' || e.key === 'Delete') && st.selected) deleteSelected();
  else if (e.key === 'Escape') select(null);
  else if (!mod && e.key.toLowerCase() === 'm') { e.preventDefault(); if (e.repeat) return; if (rec) { if (!rec.starting) rec.stop(); } else { micDown = performance.now(); startMic(); } }
  else if (e.key === 'Enter' && $('chatIn').value.trim()) { e.preventDefault(); sendChat($('chatIn').value); }
});
document.addEventListener('focusout', () => setTimeout(() => { if (st.inspDirty && !$('inspector').contains(document.activeElement)) renderInspector(); }, 0));
let rz; window.addEventListener('resize', () => { renderTimeline(); clearTimeout(rz); rz = setTimeout(makeFilmstrip, 250); });
scrubber($('ruler'));
// Wie in CapCut: Klick auf das Video wählt es aus (springt nicht), der Strich wird nur selbst gezogen
$('film').addEventListener('pointerdown', (ev) => { if (ev.target.classList.contains('trim-h') || !st.video) return; select('__video'); });
$('tracks').addEventListener('pointerdown', (ev) => { if (ev.target === $('tracks') || ev.target.classList.contains('track')) select(null); });
$('playhead').addEventListener('pointerdown', (ev) => {
  if (!st.loadedRev) return; ev.preventDefault(); ev.stopPropagation();
  const r = $('ruler').getBoundingClientRect(), wasPlaying = !video.paused; video.pause();
  $('playhead').classList.add('drag');
  const seek = (e) => { video.currentTime = xToTime(e.clientX - r.left); };
  const up = () => { $('playhead').classList.remove('drag'); window.removeEventListener('pointermove', seek); window.removeEventListener('pointerup', up); if (wasPlaying) video.play(); };
  window.addEventListener('pointermove', seek); window.addEventListener('pointerup', up);
});
$('tlDel').onclick = () => deleteSelected();
trimDrag($('trimL'), 'l'); trimDrag($('trimR'), 'r');

buildAddMenu(); canvasDrag(); renderFx(); initChat(); updateMute(); connect(); requestAnimationFrame(loop);
window.__ve = { st, video, drawNow };
