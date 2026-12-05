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
  };

  const DEFAULT_FILTER = { brightness: 1, contrast: 1, saturate: 1, blur: 0, grayscale: 0, sepia: 0, hue: 0, vignette: 0 };
  const defaultProject = () => ({ filter: { ...DEFAULT_FILTER }, speed: 1, trim: { start: 0, end: null }, layers: [] });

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
    l.name = typeof l.name === 'string' && l.name ? l.name : TYPES[l.type].label;
    l.start = Math.max(0, num(l.start, 0));
    l.end = num(l.end, duration || 1e6);
    if (l.end < l.start) l.end = l.start;
    if (l.visible === undefined) l.visible = true;
    if (l.track) l.track = sortTrack(l.track);
    for (const key of ['objects', 'dots']) if (Array.isArray(l[key])) l[key] = l[key].filter(Boolean).map((o) => ({ ...o, track: sortTrack(o.track) }));
    if (Array.isArray(l.segments)) l.segments = l.segments.filter((s) => s && s.text != null).map((s) => ({ ...s, start: num(s.start, 0), end: num(s.end, 0), text: String(s.text) }));
    if (Array.isArray(l.path)) l.path = l.path.filter((p) => p && isFinite(p.x) && isFinite(p.y));
    return l;
  }

  function normalize(p, duration) {
    const out = defaultProject();
    if (!p || typeof p !== 'object') return out;
    const f = p.filter || {};
    for (const k of Object.keys(DEFAULT_FILTER)) out.filter[k] = num(f[k], DEFAULT_FILTER[k]);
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

  return { TYPES, DEFAULT_FILTER, defaultProject, normalize, normalizeLayer, uid, num, clamp };
});
