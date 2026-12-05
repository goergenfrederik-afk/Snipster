// Vibeedit – Projektmodell. Wird im Browser UND im Node-Server benutzt.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.VEModel = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TYPES = {
    text: { label: 'Text', icon: 'T', color: '#8b5cf6', space: 'screen' },
    captions: { label: 'Untertitel', icon: '≡', color: '#a855f7', space: 'screen' },
    highlight: { label: 'Markierung', icon: '▣', color: '#ef4444', space: 'world' },
    spotlight: { label: 'Spotlight', icon: '◎', color: '#f59e0b', space: 'world' },
    blur: { label: 'Verpixeln', icon: '▦', color: '#64748b', space: 'world' },
    line: { label: 'Linie / Pfeil', icon: '↗', color: '#eab308', space: 'world' },
    trail: { label: 'Schweif', icon: '〰', color: '#06b6d4', space: 'world' },
    tag: { label: 'Label', icon: '⌂', color: '#3b82f6', space: 'world' },
    minimap: { label: 'Minimap', icon: '◳', color: '#22c55e', space: 'screen' },
    progress: { label: 'Fortschritt', icon: '▬', color: '#14b8a6', space: 'screen' },
    zoom: { label: 'Kamera-Zoom', icon: '⊕', color: '#ec4899', space: 'camera' },
    sticker: { label: 'Sticker', icon: '★', color: '#f97316', space: 'screen' },
    lowerthird: { label: 'Bauchbinde', icon: '▭', color: '#0ea5e9', space: 'screen' },
    effect: { label: 'Effekt', icon: '✦', color: '#d946ef', space: 'effect' },
  };

  // Effekt-Arten für type "effect"
  const EFFECTS = {
    shake: 'Wackeln (Kamera)', zoompulse: 'Zoom-Puls (Beat)', flash: 'Blitz', fadeblack: 'Schwarzblende', glitch: 'Glitch',
    grain: 'Filmkorn', vhs: 'VHS-Look', letterbox: 'Kino-Balken', lightleak: 'Light Leak', confetti: 'Konfetti',
    snow: 'Schnee', rain: 'Regen', speedlines: 'Anime-Speedlines', grade: 'Farblook (Zeitraum)', blurfx: 'Unschärfe (Zeitraum)', hearts: 'Herzen',
  };
  const DEFAULT_ENHANCE = { enabled: false, strength: 0.6, denoise: true, upscale: null };

  const DEFAULT_FILTER = { brightness: 1, contrast: 1, saturate: 1, blur: 0, grayscale: 0, sepia: 0, hue: 0, vignette: 0 };
  const defaultProject = () => ({ filter: { ...DEFAULT_FILTER }, enhance: { ...DEFAULT_ENHANCE }, speed: 1, trim: { start: 0, end: null }, layers: [] });

  const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && isFinite(+v) ? +v : d);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const uid = (p) => (p || 'l') + '_' + Math.random().toString(36).slice(2, 8);

  function sortTrack(tr) {
    if (!Array.isArray(tr)) return [];
    return tr.filter((k) => k && typeof k === 'object').map((k) => ({ ...k, t: num(k.t, 0) })).sort((a, b) => a.t - b.t);
  }

  function normalizeLayer(l, duration) {
    l = { ...l };
    if (!TYPES[l.type]) l.type = 'text';
    l.id = typeof l.id === 'string' && l.id ? l.id : uid(l.type);
    if (l.type === 'effect' && !EFFECTS[l.kind]) l.kind = 'flash';
    l.name = typeof l.name === 'string' && l.name ? l.name
      : l.type === 'effect' ? EFFECTS[l.kind].replace(/ \(.*\)$/, '')
      : l.type === 'sticker' ? 'Sticker ' + (l.emoji || '')
      : l.type === 'lowerthird' && l.title ? 'Bauchbinde ' + l.title
      : l.type === 'text' && l.text ? String(l.text).split('\n')[0].slice(0, 24)
      : TYPES[l.type].label;
    l.start = Math.max(0, num(l.start, 0));
    l.end = num(l.end, duration || 1e6);
    if (l.end < l.start) l.end = l.start;
    if (l.visible === undefined) l.visible = true;
    if (l.track) l.track = sortTrack(l.track);
    for (const key of ['objects', 'dots']) if (Array.isArray(l[key])) l[key] = l[key].filter(Boolean).map((o) => ({ ...o, track: sortTrack(o.track) }));
    if (Array.isArray(l.segments)) l.segments = l.segments.filter((s) => s && s.text != null).map((s) => ({ ...s, start: num(s.start, 0), end: num(s.end, 0), text: String(s.text) })).sort((a, b) => a.start - b.start);
    if (Array.isArray(l.path)) l.path = l.path.filter((p) => p && isFinite(p.x) && isFinite(p.y));
    return l;
  }

  function normalize(p, duration) {
    const out = defaultProject();
    if (!p || typeof p !== 'object') return out;
    const f = p.filter || {};
    for (const k of Object.keys(DEFAULT_FILTER)) out.filter[k] = num(f[k], DEFAULT_FILTER[k]);
    const e = p.enhance || {};
    out.enhance = { enabled: !!e.enabled, strength: clamp(num(e.strength, 0.6), 0, 1), denoise: e.denoise !== false, upscale: ['1080p', '1440p', '4k'].includes(e.upscale) ? e.upscale : null };
    out.speed = clamp(num(p.speed, 1), 0.25, 4);
    const tr = p.trim || {};
    out.trim.start = Math.max(0, num(tr.start, 0));
    out.trim.end = tr.end == null ? null : Math.max(out.trim.start, num(tr.end, null) ?? 0);
    const seen = new Set();
    out.layers = (Array.isArray(p.layers) ? p.layers : []).filter((l) => l && typeof l === 'object').map((l) => {
      const n = normalizeLayer(l, duration);
      while (seen.has(n.id)) n.id = uid(n.type);
      seen.add(n.id);
      return n;
    });
    return out;
  }

  // Ausgabegröße (Quality Booster kann hochskalieren)
  const UPSCALE = { '1080p': 1080, '1440p': 1440, '4k': 2160 };
  function outputSize(project, w, h) {
    let W = w, H = h; const e = project && project.enhance;
    if (e && e.enabled && UPSCALE[e.upscale]) { const short = Math.min(w, h), target = UPSCALE[e.upscale]; if (target > short) { W = (w * target) / short; H = (h * target) / short; } }
    W = Math.round(W); H = Math.round(H);
    return { w: W - (W % 2), h: H - (H % 2) };
  }

  /* ───── Untertitel-Wörter: *hervorheben*  _unterstreichen_  ~durchstreichen~  [#ff0000]farbig ───── */
  const MARK = { '*': 'hl', _: 'ul', '~': 'st' };
  function parseWord(raw) {
    let s = String(raw); const m = {};
    for (let k = 0; k < 5; k++) {
      const cm = /^\[(#[0-9a-fA-F]{3,8}|[a-zA-Z]+)\](.+)$/.exec(s);
      if (cm) { m.color = cm[1]; s = cm[2]; continue; }
      const mm = /^([*_~])(.+)\1([.,!?:;…"')»]*)$/.exec(s);
      if (mm) { m[MARK[mm[1]]] = true; s = mm[2] + mm[3]; continue; }
      break;
    }
    return { text: s, ...m };
  }
  function serializeWord(w) {
    let s = w.text;
    if (w.st) s = `~${s}~`; if (w.ul) s = `_${s}_`; if (w.hl) s = `*${s}*`;
    if (w.color) s = `[${w.color}]${s}`;
    return s;
  }
  const plainWord = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  // Wendet eine Wort-Aktion auf ein Segment an. match: Wort (ohne Satzzeichen, egal ob groß/klein) oder Index.
  function editSegmentWords(seg, match, action, value, onlyFirst) {
    const toks = String(seg.text).split(/\s+/).filter(Boolean), words = Array.isArray(seg.words) ? seg.words.slice() : null;
    let hits = 0; const out = [], outW = [];
    toks.forEach((tk, i) => {
      const w = parseWord(tk);
      const hit = (typeof match === 'number' ? i === match : plainWord(w.text) === plainWord(match) && plainWord(match) !== '') && !(onlyFirst && hits);
      if (hit) {
        hits++;
        if (action === 'remove') return;
        if (action === 'highlight') w.hl = !w.hl || value === true;
        if (action === 'underline') w.ul = !w.ul || value === true;
        if (action === 'strike') w.st = !w.st || value === true;
        if (action === 'color') w.color = value || null;
        if (action === 'replace') w.text = String(value ?? w.text);
        if (action === 'plain') { delete w.hl; delete w.ul; delete w.st; delete w.color; }
      }
      out.push(serializeWord(w)); if (words) outW.push(words[i]);
    });
    const res = { ...seg, text: out.join(' ') };
    if (words) res.words = outW.filter(Boolean);
    return { seg: res, hits };
  }

  return { TYPES, EFFECTS, outputSize, parseWord, serializeWord, editSegmentWords, plainWord, DEFAULT_FILTER, DEFAULT_ENHANCE, defaultProject, normalize, normalizeLayer, uid, num, clamp };
});
