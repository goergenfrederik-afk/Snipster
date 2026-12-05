// Vibeedit – Renderer. Zeichnet Video + alle Ebenen auf ein Canvas.
// Identisch für Vorschau, Frame-Analyse und Export (WYSIWYG).
(function () {
  'use strict';
  const { num, clamp, TYPES } = VEModel;
  const lerp = (a, b, f) => a + (b - a) * f;
  const ease = (f) => (f < 0.5 ? 2 * f * f : 1 - Math.pow(-2 * f + 2, 2) / 2);
  const FONT = '-apple-system,BlinkMacSystemFont,"SF Pro Display","Inter",system-ui,sans-serif';

  function sampleTrack(track, t, keys, pad = 0.25) {
    if (!track || !track.length) return null;
    const first = track[0], last = track[track.length - 1];
    if (t < first.t - pad || t > last.t + pad) return null;
    if (t <= first.t) return { ...first };
    if (t >= last.t) return { ...last };
    let i = 0;
    while (i < track.length - 2 && track[i + 1].t < t) i++;
    const a = track[i], b = track[i + 1], f = (t - a.t) / Math.max(1e-6, b.t - a.t), o = { t };
    for (const k of keys) { const av = a[k] ?? b[k], bv = b[k] ?? a[k]; if (av != null) o[k] = typeof av === 'number' ? lerp(av, bv, f) : av; }
    return o;
  }

  function rr(c, x, y, w, h, r) { c.beginPath(); if (c.roundRect) c.roundRect(x, y, w, h, Math.max(0, Math.min(r, w / 2, h / 2))); else c.rect(x, y, w, h); }

  // Ein-/Ausblenden nur, wenn die Ebene ein fade hat (sonst sofort voll sichtbar – auch genau am Startpunkt)
  function layerAlpha(L, t, def = 0) {
    const f = num(L.fade, def);
    if (f <= 0) return 1;
    return clamp(Math.min((t - L.start) / f, (L.end - t) / f), 0, 1);
  }

  function filterString(f) {
    const p = [];
    if (f.brightness !== 1) p.push(`brightness(${f.brightness})`);
    if (f.contrast !== 1) p.push(`contrast(${f.contrast})`);
    if (f.saturate !== 1) p.push(`saturate(${f.saturate})`);
    if (f.grayscale) p.push(`grayscale(${f.grayscale})`);
    if (f.sepia) p.push(`sepia(${f.sepia})`);
    if (f.hue) p.push(`hue-rotate(${f.hue}deg)`);
    if (f.blur) p.push(`blur(${f.blur}px)`);
    return p.join(' ') || 'none';
  }

  /* ───── Kamera ───── */
  function cameraAt(project, t) {
    let cam = { x: 0.5, y: 0.5, scale: 1 };
    for (const L of project.layers) {
      if (L.type !== 'zoom' || L.visible === false || t < L.start || t > L.end) continue;
      const s = L.track && L.track.length ? sampleTrack(L.track, t, ['x', 'y', 'scale'], 1e9) : { x: num(L.x, 0.5), y: num(L.y, 0.5), scale: num(L.scale, 1.6) };
      if (!s) continue;
      const a = ease(layerAlpha(L, t, 0.5));
      cam = { x: lerp(0.5, num(s.x, 0.5), a), y: lerp(0.5, num(s.y, 0.5), a), scale: lerp(1, Math.max(1, num(s.scale, 1.6)), a) };
    }
    return cam;
  }
  function applyCamera(c, cam, W, H) {
    const s = Math.max(1, cam.scale), hw = 0.5 / s;
    const cx = clamp(cam.x, hw, 1 - hw), cy = clamp(cam.y, hw, 1 - hw);
    c.translate(W / 2, H / 2); c.scale(s, s); c.translate(-cx * W, -cy * H);
  }

  /* ───── Ebenen ───── */
  function drawText(c, L, t, W, H) {
    let x = num(L.x, 0.5), y = num(L.y, 0.5);
    if (L.track && L.track.length) { const s = sampleTrack(L.track, t, ['x', 'y'], 1e9); if (s) { x = s.x; y = s.y; } }
    const size = num(L.size, 0.045) * H, anim = L.anim || 'pop', k = clamp((t - L.start) / 0.35, 0, 1);
    let scale = 1, dy = 0, text = String(L.text ?? '');
    if (anim === 'pop') scale = 0.6 + 0.4 * (1 + 2.2 * Math.pow(k - 1, 3) + 1.2 * Math.pow(k - 1, 2));
    if (anim === 'slide') dy = (1 - ease(k)) * size * 1.5;
    if (anim === 'typewriter') text = text.slice(0, Math.ceil(text.length * clamp((t - L.start) / Math.max(0.3, text.length * 0.04), 0, 1)));
    c.save();
    c.translate(x * W, y * H + dy); c.scale(scale, scale);
    c.font = `${L.weight || 800} ${size}px ${FONT}`;
    c.textAlign = 'center'; c.textBaseline = 'middle';
    const lines = text.split('\n'), lh = size * 1.18;
    const w = Math.max(1, ...lines.map((s) => c.measureText(s).width));
    if (L.bg) { c.fillStyle = L.bg; c.shadowColor = '#0006'; c.shadowBlur = size * 0.4; rr(c, -w / 2 - size * 0.55, -lines.length * lh / 2 - size * 0.3, w + size * 1.1, lines.length * lh + size * 0.6, size * 0.45); c.fill(); c.shadowBlur = 0; }
    lines.forEach((s, i) => {
      const yy = (i - (lines.length - 1) / 2) * lh;
      if (L.stroke || !L.bg) { c.lineWidth = size * 0.2; c.strokeStyle = L.stroke || '#000c'; c.lineJoin = 'round'; c.strokeText(s, 0, yy); }
      c.fillStyle = L.color || '#fff'; c.fillText(s, 0, yy);
    });
    c.restore();
  }

  function wrapWords(c, words, maxW) {
    const lines = [[]]; let w = 0; const space = c.measureText(' ').width;
    words.forEach((word, i) => {
      const ww = c.measureText(word).width;
      if (lines[lines.length - 1].length && w + space + ww > maxW) { lines.push([]); w = 0; }
      lines[lines.length - 1].push({ word, i, ww }); w += (w ? space : 0) + ww;
    });
    return { lines, space };
  }

  function drawCaptions(c, L, t, W, H) {
    const seg = (L.segments || []).find((s) => t >= s.start && t <= s.end);
    if (!seg) return;
    const size = num(L.size, 0.052) * H, y = num(L.y, 0.74) * H, upper = L.uppercase !== false;
    const words = seg.text.split(/\s+/).filter(Boolean).map((w) => (upper ? w.toUpperCase() : w));
    const prog = clamp((t - seg.start) / Math.max(0.01, seg.end - seg.start), 0, 0.9999), cur = Math.floor(prog * words.length);
    c.save();
    c.font = `900 ${size}px ${FONT}`; c.textBaseline = 'middle'; c.textAlign = 'left'; c.lineJoin = 'round';
    const { lines, space } = wrapWords(c, words, W * num(L.maxWidth, 0.84));
    const lh = size * 1.22, top = y - (lines.length - 1) * lh / 2;
    lines.forEach((ln, li) => {
      const lw = ln.reduce((a, o) => a + o.ww, 0) + space * (ln.length - 1);
      let x = W / 2 - lw / 2;
      for (const o of ln) {
        const active = o.i === cur && L.highlight !== false, yy = top + li * lh;
        c.save();
        if (active) { const cx = x + o.ww / 2; c.translate(cx, yy); c.scale(1.08, 1.08); c.translate(-cx, -yy); }
        if (active && L.box) { c.fillStyle = L.highlightColor || '#ffd400'; rr(c, x - size * 0.15, yy - size * 0.62, o.ww + size * 0.3, size * 1.2, size * 0.2); c.fill(); }
        c.lineWidth = size * 0.22; c.strokeStyle = L.stroke || '#000'; c.strokeText(o.word, x, yy);
        c.fillStyle = active ? (L.box ? (L.color || '#fff') : (L.highlightColor || '#ffd400')) : (L.color || '#fff');
        c.fillText(o.word, x, yy);
        c.restore();
        x += o.ww + space;
      }
    });
    c.restore();
  }

  function drawHighlight(c, L, t, W, H) {
    const col = L.color || '#ff2d2d', alpha = num(L.alpha, 0.45), shape = L.shape || 'box';
    for (const o of L.objects || []) {
      const s = sampleTrack(o.track, t, ['x', 'y', 'w', 'h']); if (!s) continue;
      const w = Math.max(0.005, num(s.w, 0.06)) * W, h = Math.max(0.005, num(s.h, 0.06)) * H, x = s.x * W - w / 2, y = s.y * H - h / 2;
      c.save(); c.fillStyle = col; c.strokeStyle = col; c.lineWidth = Math.max(2, H * 0.003);
      if (shape === 'ellipse') { c.beginPath(); c.ellipse(s.x * W, s.y * H, w / 2, h / 2, 0, 0, 7); }
      else if (shape === 'brackets') {
        const k = Math.min(w, h) * 0.28; c.lineWidth = Math.max(3, H * 0.004); c.lineCap = 'round'; c.beginPath();
        for (const [px, py, dx, dy] of [[x, y, 1, 1], [x + w, y, -1, 1], [x, y + h, 1, -1], [x + w, y + h, -1, -1]]) { c.moveTo(px + dx * k, py); c.lineTo(px, py); c.lineTo(px, py + dy * k); }
        c.shadowColor = col; c.shadowBlur = 10; c.stroke(); c.restore(); labelAbove(c, o.label, s.x * W, y, H); continue;
      } else rr(c, x, y, w, h, Math.min(w, h) * 0.22);
      if (shape !== 'outline') { const base = c.globalAlpha; c.globalAlpha = base * alpha; c.fill(); c.globalAlpha = base * 0.95; c.stroke(); }
      else { c.lineWidth = Math.max(3, H * 0.004); c.shadowColor = col; c.shadowBlur = 10; c.stroke(); }
      c.restore();
      labelAbove(c, o.label, s.x * W, y, H);
    }
  }
  function labelAbove(c, label, x, y, H) {
    if (!label) return;
    c.save(); c.font = `700 ${H * 0.018}px ${FONT}`; c.fillStyle = '#fff'; c.strokeStyle = '#000b'; c.lineWidth = 3; c.textAlign = 'center'; c.textBaseline = 'bottom';
    c.strokeText(label, x, y - 4); c.fillText(label, x, y - 4); c.restore();
  }

  function drawSpotlight(c, L, t, W, H) {
    const dim = num(L.dim, 0.6);
    c.save(); c.beginPath(); c.rect(-W, -H, W * 3, H * 3);
    let any = false;
    for (const o of L.objects || []) {
      const s = sampleTrack(o.track, t, ['x', 'y', 'w', 'h']); if (!s) continue; any = true;
      const w = num(s.w, 0.2) * W, h = num(s.h, 0.2) * H;
      if (L.shape === 'box') { c.moveTo(s.x * W - w / 2, s.y * H - h / 2); c.rect(s.x * W - w / 2, s.y * H - h / 2, w, h); }
      else { c.moveTo(s.x * W + w / 2, s.y * H); c.ellipse(s.x * W, s.y * H, w / 2, h / 2, 0, 0, Math.PI * 2); }
    }
    if (!any && !(L.objects || []).length) { c.restore(); return; }
    c.fillStyle = `rgba(0,0,0,${dim})`; c.fill('evenodd'); c.restore();
  }

  const tmp = typeof document !== 'undefined' ? document.createElement('canvas') : null;
  function drawBlur(c, L, t, W, H, src, project) {
    if (!src || !tmp) return;
    const sw = src.videoWidth || src.width, sh = src.videoHeight || src.height;
    for (const o of L.objects || []) {
      const s = sampleTrack(o.track, t, ['x', 'y', 'w', 'h']); if (!s) continue;
      const w = num(s.w, 0.1), h = num(s.h, 0.1), x = s.x - w / 2, y = s.y - h / 2;
      c.save();
      if (L.mode === 'blur') {
        c.beginPath(); rr(c, x * W, y * H, w * W, h * H, Math.min(w * W, h * H) * 0.2); c.clip();
        c.filter = `${filterString(project.filter)} blur(${Math.max(4, num(L.amount, 0.02) * W)}px)`.replace('none ', '');
        c.drawImage(src, 0, 0, W, H);
      } else {
        const cells = Math.max(2, Math.round((w * W) / Math.max(4, num(L.amount, 0.03) * W)));
        tmp.width = cells; tmp.height = Math.max(2, Math.round(cells * (h * H) / (w * W)));
        const tc = tmp.getContext('2d'); tc.imageSmoothingEnabled = true;
        tc.drawImage(src, x * sw, y * sh, w * sw, h * sh, 0, 0, tmp.width, tmp.height);
        c.imageSmoothingEnabled = false; c.filter = filterString(project.filter);
        c.drawImage(tmp, x * W, y * H, w * W, h * H);
      }
      c.restore();
    }
  }

  function drawLine(c, L, t, W, H) {
    const s = L.track && L.track.length ? sampleTrack(L.track, t, ['x1', 'y1', 'x2', 'y2'], 1e9) : L;
    if (!s || s.x1 == null) return;
    const x1 = s.x1 * W, y1 = s.y1 * H, x2 = s.x2 * W, y2 = s.y2 * H, lw = Math.max(2, num(L.width, 0.005) * H);
    // Zeichen-Animation: die Linie wächst in den ersten 0,4 s
    const g = L.draw === false ? 1 : ease(clamp((t - L.start) / 0.4, 0, 1));
    const ex = lerp(x1, x2, g), ey = lerp(y1, y2, g);
    c.save(); c.strokeStyle = c.fillStyle = L.color || '#ffd400'; c.lineWidth = lw; c.lineCap = 'round';
    if (L.dash) c.setLineDash([lw * 2.5, lw * 2]);
    c.shadowColor = '#0009'; c.shadowBlur = 6;
    c.beginPath(); c.moveTo(x1, y1); c.lineTo(ex, ey); c.stroke();
    if (L.arrow && g > 0.6) { c.setLineDash([]); const a = Math.atan2(y2 - y1, x2 - x1), hs = lw * 4; c.beginPath(); c.moveTo(ex, ey); c.lineTo(ex - hs * Math.cos(a - 0.45), ey - hs * Math.sin(a - 0.45)); c.lineTo(ex - hs * Math.cos(a + 0.45), ey - hs * Math.sin(a + 0.45)); c.closePath(); c.fill(); }
    c.restore();
  }

  function drawTrail(c, L, t, W, H) {
    const secs = num(L.seconds, 1.5), lw = Math.max(2, num(L.width, 0.008) * H), step = 1 / 24;
    for (const o of L.objects || []) {
      const tr = o.track; if (!tr || !tr.length) continue;
      const pts = [];
      for (let u = Math.max(tr[0].t, t - secs); u <= t + 1e-6; u += step) { const s = sampleTrack(tr, Math.min(u, t), ['x', 'y']); if (s) pts.push({ x: s.x * W, y: s.y * H, u }); }
      if (pts.length < 2) continue;
      // Tempo relativ zum gesamten Track (stabile Farben)
      let mx = 1e-6; for (let i = 1; i < tr.length; i++) mx = Math.max(mx, Math.hypot((tr[i].x - tr[i - 1].x) * W, (tr[i].y - tr[i - 1].y) * H) / Math.max(1e-3, tr[i].t - tr[i - 1].t));
      c.save(); c.lineCap = 'round';
      for (let i = 1; i < pts.length; i++) {
        const age = clamp(1 - (t - pts[i].u) / secs, 0, 1), v = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y) / step;
        c.globalAlpha = age;
        c.strokeStyle = L.colorBySpeed ? `hsl(${Math.round(120 * (1 - clamp(v / mx, 0, 1)))} 95% 55%)` : (L.color || '#00e5ff');
        c.shadowColor = c.strokeStyle; c.shadowBlur = L.glow === false ? 0 : lw;
        c.lineWidth = lw * (0.35 + 0.65 * age);
        c.beginPath(); c.moveTo(pts[i - 1].x, pts[i - 1].y); c.lineTo(pts[i].x, pts[i].y); c.stroke();
      }
      c.restore();
    }
  }

  function drawTag(c, L, t, W, H) {
    const fs = num(L.size, 0.016) * H, dx = num(L.dx, 0.1) * W, dy = num(L.dy, -0.03) * H;
    for (const o of L.objects || []) {
      const s = sampleTrack(o.track, t, ['x', 'y', 'v']); if (!s) continue;
      const px = s.x * W, py = s.y * H, name = String(o.label || '').toUpperCase(), sub = s.v != null ? Math.round(s.v) + ' km/h' : (o.sub || '');
      c.save(); c.font = `700 ${fs}px ${FONT}`;
      const nw = c.measureText(name).width; c.font = `500 ${fs * 0.72}px ${FONT}`; const sw = sub ? c.measureText(sub).width : 0;
      const badge = o.num != null ? fs * 1.6 : 0, pad = fs * 0.55, w = badge + pad + Math.max(nw, sw) + pad, h = fs * (sub ? 2.3 : 1.7);
      const right = dx >= 0, bx = right ? px + dx : px + dx - w, by = py + dy - h / 2;
      c.strokeStyle = '#fffd'; c.lineWidth = Math.max(1, H * 0.0016);
      c.beginPath(); c.moveTo(px, py); c.lineTo(right ? bx : bx + w, by + h / 2); c.stroke();
      c.beginPath(); c.arc(px, py, fs * 0.22, 0, 7); c.fillStyle = '#fff'; c.fill();
      c.fillStyle = L.bg || '#0c0c10ee'; rr(c, bx, by, w, h, fs * 0.3); c.fill();
      let tx = bx + pad;
      if (badge) { c.fillStyle = o.color || L.accent || '#fff'; rr(c, bx, by, badge, h, fs * 0.3); c.fill(); c.fillStyle = '#000'; c.font = `800 ${fs}px ${FONT}`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(String(o.num), bx + badge / 2, by + h / 2); tx = bx + badge + pad; }
      c.textAlign = 'left'; c.textBaseline = 'middle'; c.fillStyle = '#fff'; c.font = `700 ${fs}px ${FONT}`;
      c.fillText(name, tx, by + (sub ? h * 0.33 : h / 2));
      if (sub) { c.fillStyle = '#aab'; c.font = `500 ${fs * 0.72}px ${FONT}`; c.fillText(sub, tx, by + h * 0.72); }
      c.restore();
    }
  }

  function drawMinimap(c, L, t, W, H) {
    const x = num(L.x, 0.03) * W, y = num(L.y, 0.03) * H, w = num(L.w, 0.3) * W, h = num(L.h, 0.2) * H, path = L.path || [];
    c.save(); c.fillStyle = L.bg || '#0a0a0ee6'; c.shadowColor = '#0008'; c.shadowBlur = 12; rr(c, x, y, w, h, H * 0.012); c.fill(); c.shadowBlur = 0;
    c.strokeStyle = '#ffffff22'; c.lineWidth = 1; c.stroke();
    const padL = w * 0.1, padT = h * 0.2, iw = w - padL * 2, ih = h - padT - h * 0.14;
    const P = (p) => [x + padL + p.x * iw, y + padT + p.y * ih];
    c.font = `700 ${H * 0.011}px ${FONT}`; c.fillStyle = '#fff'; c.textAlign = 'left'; c.textBaseline = 'top';
    if (L.title) c.fillText(String(L.title), x + w * 0.06, y + h * 0.06);
    if (L.subtitle) { c.fillStyle = '#8a8a99'; c.font = `500 ${H * 0.008}px ${FONT}`; c.textBaseline = 'bottom'; c.fillText(String(L.subtitle), x + w * 0.06, y + h - h * 0.05); }
    if (path.length > 1) {
      const closed = L.closed !== false;
      c.beginPath(); path.forEach((p, i) => { const [a, b] = P(p); i ? c.lineTo(a, b) : c.moveTo(a, b); }); if (closed) c.closePath();
      c.lineJoin = 'round'; c.lineCap = 'round'; c.strokeStyle = '#000'; c.lineWidth = H * 0.009; c.stroke(); c.strokeStyle = L.trackColor || '#e8e8ee'; c.lineWidth = H * 0.0045; c.stroke();
      const pts = path.map(P); if (closed) pts.push(pts[0]);
      const cum = [0]; for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
      const total = cum[cum.length - 1] || 1;
      for (const d of L.dots || []) {
        const s = sampleTrack(d.track, t, ['p'], 1e9); if (!s) continue;
        const target = (((s.p % 1) + 1) % 1) * total; let i = 1; while (i < cum.length - 1 && cum[i] < target) i++;
        const f = (target - cum[i - 1]) / Math.max(1e-6, cum[i] - cum[i - 1]), dx = lerp(pts[i - 1][0], pts[i][0], f), dy = lerp(pts[i - 1][1], pts[i][1], f);
        c.beginPath(); c.arc(dx, dy, H * 0.0065, 0, 7); c.fillStyle = d.color || '#ff3b3b'; c.fill(); c.strokeStyle = '#fff'; c.lineWidth = 1.5; c.stroke();
        if (d.label) { c.fillStyle = '#fff'; c.font = `700 ${H * 0.0085}px ${FONT}`; c.textBaseline = 'middle'; c.textAlign = 'left'; c.fillText(String(d.label), dx + H * 0.009, dy - H * 0.008); }
      }
    }
    c.restore();
  }

  function drawProgress(c, L, t, W, H, src, project, opts) {
    const s = project.trim.start || 0, e = project.trim.end ?? opts.duration ?? 1, f = clamp((t - s) / Math.max(0.01, e - s), 0, 1);
    const h = Math.max(3, num(L.height, 0.006) * H), y = L.position === 'top' ? 0 : H - h;
    c.save(); c.fillStyle = L.track || '#ffffff33'; c.fillRect(0, y, W, h); c.fillStyle = L.color || '#7c5cff'; c.fillRect(0, y, W * f, h); c.restore();
  }

  const DRAW = { text: drawText, captions: drawCaptions, highlight: drawHighlight, spotlight: drawSpotlight, blur: drawBlur, line: drawLine, trail: drawTrail, tag: drawTag, minimap: drawMinimap, progress: drawProgress };

  /* ───── Haupt-Renderfunktion ───── */
  function renderFrame(c, src, t, project, W, H, opts = {}) {
    c.save();
    c.fillStyle = '#000'; c.fillRect(0, 0, W, H);
    const cam = cameraAt(project, t);
    c.save(); applyCamera(c, cam, W, H);
    if (src && (src.readyState === undefined || src.readyState >= 2)) { c.filter = filterString(project.filter); c.drawImage(src, 0, 0, W, H); c.filter = 'none'; }
    const run = (space) => {
      for (const L of project.layers) {
        if (L.visible === false || t < L.start || t > L.end || L.type === 'zoom' || TYPES[L.type].space !== space) continue;
        const fn = DRAW[L.type]; if (!fn) continue;
        c.save(); c.globalAlpha = layerAlpha(L, t);
        try { fn(c, L, t, W, H, src, project, opts); } catch (e) { if (opts.onError) opts.onError(L, e); }
        c.restore();
      }
    };
    run('world');
    c.restore();
    const v = project.filter.vignette;
    if (v > 0) { const g = c.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.3, W / 2, H / 2, Math.hypot(W, H) / 2); g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, `rgba(0,0,0,${clamp(v, 0, 1)})`); c.fillStyle = g; c.fillRect(0, 0, W, H); }
    run('screen');
    c.restore();
  }

  self.VERender = { renderFrame, sampleTrack, filterString };
})();
