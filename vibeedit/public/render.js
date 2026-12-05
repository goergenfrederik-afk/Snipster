// Vibeedit – Renderer. Zeichnet Video + alle Ebenen auf ein Canvas.
// Identisch für Vorschau, Frame-Analyse und Export (WYSIWYG).
(function () {
  'use strict';
  const { num, clamp, TYPES, parseWord } = VEModel;
  const lerp = (a, b, f) => a + (b - a) * f;
  const ease = (f) => (f < 0.5 ? 2 * f * f : 1 - Math.pow(-2 * f + 2, 2) / 2);
  const FONT = '-apple-system,BlinkMacSystemFont,"SF Pro Display","Inter",system-ui,sans-serif';
  const FONTS = { sans: FONT, serif: '"New York","Iowan Old Style",Georgia,serif', mono: '"SF Mono",Menlo,ui-monospace,monospace', rounded: 'ui-rounded,"SF Pro Rounded","Nunito",' + FONT, impact: 'Impact,"Haettenschweiler","Arial Black",sans-serif', hand: '"Marker Felt","Chalkboard SE","Comic Sans MS",cursive' };
  const fontOf = (L) => FONTS[L.font] || FONT;
  const rnd = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
  const isDoc = typeof document !== 'undefined';
  // Im Browser-Fenster ein <canvas>, in einem Worker (paralleler Export) ein OffscreenCanvas
  const mkCanvas = (w, h) => { if (isDoc) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; } return typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : null; };
  const scratch = {};
  function snap(c, key = 'a') {
    const src = c.canvas, w = src.width, h = src.height;
    let s = scratch[key]; if (!s || s.width !== w || s.height !== h) s = scratch[key] = mkCanvas(w, h);
    const sc = s.getContext('2d'); sc.setTransform(1, 0, 0, 1, 0, 0); sc.globalCompositeOperation = 'copy'; sc.drawImage(src, 0, 0); sc.globalCompositeOperation = 'source-over';
    return s;
  }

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

  /* ───── Kamera (Zoom-Ebenen + Wackeln + Zoom-Puls) ───── */
  const active = (L, t) => L.visible !== false && t >= L.start && t <= L.end;
  function cameraAt(project, t) {
    let cam = { x: 0.5, y: 0.5, scale: 1, sx: 0, sy: 0, rot: 0 };
    for (const L of project.layers) {
      if (L.type !== 'zoom' || !active(L, t)) continue;
      const s = L.track && L.track.length ? sampleTrack(L.track, t, ['x', 'y', 'scale'], 1e9) : { x: num(L.x, 0.5), y: num(L.y, 0.5), scale: num(L.scale, 1.6) };
      if (!s) continue;
      const a = ease(layerAlpha(L, t, 0.5));
      cam = { ...cam, x: lerp(0.5, num(s.x, 0.5), a), y: lerp(0.5, num(s.y, 0.5), a), scale: lerp(1, Math.max(1, num(s.scale, 1.6)), a) };
    }
    for (const L of project.layers) {
      if (L.type !== 'effect' || !active(L, t)) continue;
      const k = num(L.intensity, 0.6) * layerAlpha(L, t, 0.15);
      if (L.kind === 'shake') {
        const amp = 0.012 * k;
        cam.sx += amp * (Math.sin(t * 43.1) * 0.6 + Math.sin(t * 71.7 + 1.3) * 0.4);
        cam.sy += amp * (Math.sin(t * 37.3 + 2.1) * 0.6 + Math.sin(t * 59.9) * 0.4);
        cam.rot += 0.006 * k * Math.sin(t * 29.7);
        cam.scale = Math.max(cam.scale, 1 + amp * 3);
      } else if (L.kind === 'zoompulse') {
        const ph = (((t - L.start) * num(L.bpm, 120)) / 60) % 1;
        cam.scale *= 1 + 0.07 * k * Math.exp(-ph * 5);
      }
    }
    return cam;
  }
  function applyCamera(c, cam, W, H) {
    const s = Math.max(1, cam.scale), hw = 0.5 / s;
    const cx = clamp(cam.x, hw, 1 - hw), cy = clamp(cam.y, hw, 1 - hw);
    c.translate(W / 2 + cam.sx * W, H / 2 + cam.sy * H); if (cam.rot) c.rotate(cam.rot); c.scale(s, s); c.translate(-cx * W, -cy * H);
  }

  /* ───── Ebenen ───── */
  // Ein-/Aus-Animationen für Text, Sticker usw.
  function animState(L, t, size) {
    const kin = clamp((t - L.start) / 0.38, 0, 1), kout = L.out ? clamp((L.end - t) / 0.32, 0, 1) : 1;
    const o = { scale: 1, dx: 0, dy: 0, alpha: 1, blur: 0, rot: 0 };
    const back = (k) => 1 + 2.2 * Math.pow(k - 1, 3) + 1.2 * Math.pow(k - 1, 2);
    switch (L.anim || 'pop') {
      case 'pop': o.scale = 0.6 + 0.4 * back(kin); o.alpha = Math.min(1, kin * 3); break;
      case 'fade': o.alpha = ease(kin); break;
      case 'slide': o.dy = (1 - ease(kin)) * size * 1.5; o.alpha = ease(kin); break;
      case 'bounce': { const k = clamp((t - L.start) / 0.7, 0, 1); o.dy = -Math.abs(Math.cos(k * Math.PI * 2.5)) * (1 - k) * size * 2.2; o.alpha = Math.min(1, k * 5); break; }
      case 'zoom': o.scale = 2.6 - 1.6 * ease(kin); o.alpha = ease(kin); break;
      case 'blur': o.blur = (1 - ease(kin)) * size * 0.5; o.alpha = ease(kin); break;
      case 'spin': o.rot = (1 - ease(kin)) * -Math.PI; o.scale = 0.3 + 0.7 * ease(kin); o.alpha = kin; break;
    }
    if (kout < 1) {
      const e = ease(kout);
      if (L.out === 'fade') o.alpha *= e;
      else if (L.out === 'pop' || L.out === 'zoom') { o.scale *= L.out === 'zoom' ? 1 + (1 - e) * 1.5 : e; o.alpha *= e; }
      else if (L.out === 'slide') { o.dy -= (1 - e) * size * 1.5; o.alpha *= e; }
      else if (L.out === 'blur') { o.blur += (1 - e) * size * 0.5; o.alpha *= e; }
      else o.alpha *= e;
    }
    return o;
  }

  function drawText(c, L, t, W, H) {
    let x = num(L.x, 0.5), y = num(L.y, 0.5);
    if (L.track && L.track.length) { const s = sampleTrack(L.track, t, ['x', 'y'], 1e9); if (s) { x = s.x; y = s.y; } }
    const size = num(L.size, 0.045) * H, anim = L.anim || 'pop', A = animState(L, t, size);
    let text = String(L.text ?? '');
    if (anim === 'typewriter') text = text.slice(0, Math.ceil(text.length * clamp((t - L.start) / Math.max(0.3, text.length * 0.04), 0, 1)));
    c.save();
    c.globalAlpha *= A.alpha;
    if (A.blur > 0.3) c.filter = `blur(${A.blur.toFixed(1)}px)`;
    c.translate(x * W + A.dx, y * H + A.dy); if (A.rot) c.rotate(A.rot); c.scale(A.scale, A.scale);
    if (L.rotate) c.rotate((num(L.rotate, 0) * Math.PI) / 180);
    c.font = `${L.weight || 800} ${size}px ${fontOf(L)}`;
    c.textAlign = 'center'; c.textBaseline = 'middle';
    const lines = text.split('\n'), lh = size * 1.18;
    const w = Math.max(1, ...lines.map((s) => c.measureText(s).width));
    if (L.bg) { c.fillStyle = L.bg; c.shadowColor = '#0006'; c.shadowBlur = size * 0.4; rr(c, -w / 2 - size * 0.55, -lines.length * lh / 2 - size * 0.3, w + size * 1.1, lines.length * lh + size * 0.6, size * 0.45); c.fill(); c.shadowBlur = 0; }
    let fill = L.color || '#fff';
    if (Array.isArray(L.gradient) && L.gradient.length >= 2) { const g = c.createLinearGradient(-w / 2, 0, w / 2, 0); L.gradient.forEach((col, i) => g.addColorStop(i / (L.gradient.length - 1), col)); fill = g; }
    const glitch = anim === 'glitch' && (t - L.start < 0.6 || rnd(Math.floor(t * 12)) < 0.12);
    lines.forEach((s, i) => {
      const yy = (i - (lines.length - 1) / 2) * lh;
      const drawStr = (dx, col, stroke = true) => {
        if (anim === 'wave') {
          let xx = -c.measureText(s).width / 2; c.textAlign = 'left';
          [...s].forEach((ch, j) => { const oy = Math.sin(t * 6 - j * 0.45) * size * 0.12; if (stroke && (L.stroke || !L.bg)) c.strokeText(ch, xx + dx, yy + oy); c.fillStyle = col; c.fillText(ch, xx + dx, yy + oy); xx += c.measureText(ch).width; });
          c.textAlign = 'center'; return;
        }
        if (stroke && (L.stroke || !L.bg)) c.strokeText(s, dx, yy);
        c.fillStyle = col; c.fillText(s, dx, yy);
      };
      c.lineWidth = size * 0.2; c.strokeStyle = L.stroke || '#000c'; c.lineJoin = 'round';
      if (glitch) {
        const j = (rnd(Math.floor(t * 30) + i) - 0.5) * size * 0.35;
        c.globalCompositeOperation = 'lighter'; drawStr(j, '#ff004c', false); drawStr(-j, '#00e5ff', false); c.globalCompositeOperation = 'source-over';
      }
      if (L.glow) { c.shadowColor = L.glow === true ? (L.color || '#fff') : L.glow; c.shadowBlur = size * 0.6; }
      drawStr(0, fill);
      c.shadowBlur = 0;
    });
    c.restore();
  }

  function wrapWords(c, words, maxW) {
    const lines = [[]]; let w = 0; const fs = parseFloat(/(\d+(?:\.\d+)?)px/.exec(c.font)?.[1] || 20), space = Math.max(c.measureText(' ').width, fs * 0.3);
    words.forEach((wd, i) => {
      const ww = c.measureText(wd.text).width;
      if (lines[lines.length - 1].length && w + space + ww > maxW) { lines.push([]); w = 0; }
      lines[lines.length - 1].push({ ...wd, i, ww }); w += (w ? space : 0) + ww;
    });
    return { lines, space };
  }

  // Untertitel. Stile: tiktok (Standard), box, karaoke, pop, minimal, neon. Wörter können markiert sein (siehe parseWord).
  function drawCaptions(c, L, t, W, H) {
    const seg = (L.segments || []).find((s) => t >= s.start && t <= s.end);
    if (!seg) return;
    const style = L.style || (L.box ? 'box' : 'tiktok');
    const size = num(L.size, 0.052) * H, y = num(L.y, 0.74) * H, upper = L.uppercase ?? style !== 'minimal';
    const words = seg.text.split(/\s+/).filter(Boolean).map((raw) => { const w = parseWord(raw); if (upper) w.text = w.text.toUpperCase(); return w; });
    if (!words.length) return;
    let cur;
    if (Array.isArray(seg.words) && seg.words.length === words.length) { cur = -1; seg.words.forEach((w, i) => { if (t >= num(w.start, seg.start)) cur = i; }); }
    else cur = Math.floor(clamp((t - seg.start) / Math.max(0.01, seg.end - seg.start), 0, 0.9999) * words.length);
    const wordStart = (i) => (Array.isArray(seg.words) && seg.words[i] ? num(seg.words[i].start, seg.start) : seg.start + ((seg.end - seg.start) * i) / words.length);
    const hlCol = L.highlightColor || '#ffd400', base = L.color || '#fff';
    c.save();
    c.font = `${style === 'minimal' ? 700 : 900} ${size}px ${fontOf(L)}`; c.textBaseline = 'middle'; c.textAlign = 'left'; c.lineJoin = 'round';
    const { lines, space } = wrapWords(c, words, W * num(L.maxWidth, 0.84));
    const lh = size * 1.22, top = y - (lines.length - 1) * lh / 2;
    if (style === 'minimal') {
      const mw = Math.max(...lines.map((ln) => ln.reduce((a, o) => a + o.ww, 0) + space * (ln.length - 1)));
      c.fillStyle = L.bg || '#000000a6'; rr(c, W / 2 - mw / 2 - size * 0.5, top - lh / 2 - size * 0.12, mw + size, lines.length * lh + size * 0.24, size * 0.35); c.fill();
    }
    lines.forEach((ln, li) => {
      const lw = ln.reduce((a, o) => a + o.ww, 0) + space * (ln.length - 1);
      let x = W / 2 - lw / 2;
      for (const o of ln) {
        const isCur = o.i === cur && L.highlight !== false, done = o.i < cur, yy = top + li * lh;
        if (style === 'pop' && o.i > cur) { x += o.ww + space; continue; }
        c.save();
        let sc = 1;
        if (isCur && style !== 'minimal') { const k = clamp((t - wordStart(o.i)) / 0.15, 0, 1); sc = style === 'pop' ? 0.6 + 0.5 * k - 0.02 * k : 1.08; }
        if (sc !== 1) { const cx = x + o.ww / 2; c.translate(cx, yy); c.scale(sc, sc); c.translate(-cx, -yy); }
        if (isCur && style === 'box') { c.fillStyle = hlCol; rr(c, x - size * 0.15, yy - size * 0.62, o.ww + size * 0.3, size * 1.2, size * 0.2); c.fill(); }
        let col = o.color || (o.hl ? (L.markColor || hlCol) : base);
        if (isCur && style !== 'box' && style !== 'minimal') col = o.color || hlCol;
        if (style === 'karaoke' && (done || isCur)) col = o.color || hlCol;
        if (style === 'minimal' && isCur) col = o.color || hlCol;
        if (style !== 'minimal') { c.lineWidth = size * 0.22; c.strokeStyle = L.stroke || '#000'; c.strokeText(o.text, x, yy); }
        if (style === 'neon' && (isCur || o.hl)) { c.shadowColor = col; c.shadowBlur = size * 0.7; }
        c.fillStyle = col; c.fillText(o.text, x, yy); c.shadowBlur = 0;
        if (o.ul || o.st) {
          const ly = o.ul ? yy + size * 0.5 : yy, th = Math.max(2, size * 0.09);
          if (style !== 'minimal') { c.fillStyle = '#000'; c.fillRect(x - th * 0.5, ly - th, o.ww + th, th * 2); }
          c.fillStyle = o.st ? (L.strikeColor || '#ff3b3b') : col; c.fillRect(x, ly - th / 2, o.ww, th);
        }
        c.restore();
        x += o.ww + space;
      }
    });
    c.restore();
  }

  // Umriss-Punkte zwischen Keyframes interpolieren (gleiche Punktzahl → punktweise, sonst nächster Keyframe)
  function samplePoly(track, t) {
    const k = (track || []).filter((p) => Array.isArray(p.pts) && p.pts.length >= 3).sort((a, b) => a.t - b.t);
    if (!k.length || t < k[0].t - 0.25 || t > k[k.length - 1].t + 0.25) return null;
    if (t <= k[0].t) return k[0].pts; if (t >= k[k.length - 1].t) return k[k.length - 1].pts;
    let i = 0; while (i < k.length - 1 && k[i + 1].t < t) i++;
    const a = k[i], b = k[i + 1], f = (t - a.t) / Math.max(1e-6, b.t - a.t);
    if (a.pts.length !== b.pts.length) return f < 0.5 ? a.pts : b.pts;
    return a.pts.map((p, j) => [p[0] + (b.pts[j][0] - p[0]) * f, p[1] + (b.pts[j][1] - p[1]) * f]);
  }
  function drawHighlight(c, L, t, W, H) {
    const col = L.color || '#ff2d2d', shape = L.shape || 'box', tint = L.mode === 'tint', alpha = num(L.alpha, tint ? 0.85 : 0.45);
    for (const o of L.objects || []) {
      // Umfärben: Farbe übernehmen, Helligkeit/Struktur des Videos behalten (wirkt wie echt eingefärbt)
      if (shape === 'poly' || tint) {
        const pts = shape === 'poly' ? samplePoly(o.track, t) : null;
        const s = pts ? null : sampleTrack(o.track, t, ['x', 'y', 'w', 'h']);
        if (!pts && !s) continue;
        c.save(); c.beginPath();
        if (pts) { pts.forEach(([px, py], j) => (j ? c.lineTo(px * W, py * H) : c.moveTo(px * W, py * H))); c.closePath(); }
        else { const w = Math.max(0.005, num(s.w, 0.06)) * W, h = Math.max(0.005, num(s.h, 0.06)) * H; if (shape === 'ellipse') c.ellipse(s.x * W, s.y * H, w / 2, h / 2, 0, 0, 7); else rr(c, s.x * W - w / 2, s.y * H - h / 2, w, h, Math.min(w, h) * 0.18); }
        c.fillStyle = col;
        const feather = num(L.feather, 0.006) * H; if (feather > 0.5) c.filter = `blur(${feather.toFixed(1)}px)`;
        if (tint) { c.globalCompositeOperation = 'color'; c.globalAlpha *= alpha; c.fill(); c.globalCompositeOperation = 'soft-light'; c.globalAlpha *= 0.5; c.fill(); }
        else if (shape !== 'poly' || L.fill !== false) { c.globalAlpha *= alpha; c.fill(); }
        c.filter = 'none';
        if (!tint && shape === 'poly') { c.globalAlpha = 0.95; c.strokeStyle = col; c.lineWidth = Math.max(2, H * 0.003); c.stroke(); }
        c.restore();
        if (pts && o.label && !tint && L.labels !== false) { const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]); labelAbove(c, o.label, ((Math.min(...xs) + Math.max(...xs)) / 2) * W, Math.min(...ys) * H, H); }
        continue;
      }
      const s = sampleTrack(o.track, t, ['x', 'y', 'w', 'h']); if (!s) continue;
      const w = Math.max(0.005, num(s.w, 0.06)) * W, h = Math.max(0.005, num(s.h, 0.06)) * H, x = s.x * W - w / 2, y = s.y * H - h / 2;
      c.save(); c.fillStyle = col; c.strokeStyle = col; c.lineWidth = Math.max(2, H * 0.003);
      if (shape === 'ellipse') { c.beginPath(); c.ellipse(s.x * W, s.y * H, w / 2, h / 2, 0, 0, 7); }
      else if (shape === 'ring' || shape === 'circle') {
        // Kreis/Ring UM das Objekt (etwas größer als das Objekt, leuchtender Rand)
        c.beginPath(); c.ellipse(s.x * W, s.y * H, w * 0.62, h * 0.62, 0, 0, 7);
        c.lineWidth = Math.max(3, H * num(L.width, 0.005)); c.shadowColor = col; c.shadowBlur = 12; c.stroke(); c.restore();
        if (L.labels !== false) labelAbove(c, o.label, s.x * W, s.y * H - h * 0.62, H); continue;
      }
      else if (shape === 'brackets') {
        const k = Math.min(w, h) * 0.28; c.lineWidth = Math.max(3, H * 0.004); c.lineCap = 'round'; c.beginPath();
        for (const [px, py, dx, dy] of [[x, y, 1, 1], [x + w, y, -1, 1], [x, y + h, 1, -1], [x + w, y + h, -1, -1]]) { c.moveTo(px + dx * k, py); c.lineTo(px, py); c.lineTo(px, py + dy * k); }
        c.shadowColor = col; c.shadowBlur = 10; c.stroke(); c.restore(); labelAbove(c, o.label, s.x * W, y, H); continue;
      } else rr(c, x, y, w, h, Math.min(w, h) * 0.22);
      if (shape !== 'outline') { const base = c.globalAlpha; c.globalAlpha = base * alpha; c.fill(); c.globalAlpha = base * 0.95; c.stroke(); }
      else { c.lineWidth = Math.max(3, H * 0.004); c.shadowColor = col; c.shadowBlur = 10; c.stroke(); }
      c.restore();
      if (L.labels !== false) labelAbove(c, o.label, s.x * W, y, H);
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

  const tmp = mkCanvas(1, 1);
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

  function drawSticker(c, L, t, W, H) {
    let x = num(L.x, 0.5), y = num(L.y, 0.5);
    if (L.track && L.track.length) { const s = sampleTrack(L.track, t, ['x', 'y'], 1e9); if (s) { x = s.x; y = s.y; } }
    const size = num(L.size, 0.12) * H, A = animState({ ...L, anim: L.anim || 'pop' }, t, size), u = t - L.start;
    let dy = 0, rot = (num(L.rotate, 0) * Math.PI) / 180, sc = 1;
    switch (L.loop) {
      case 'float': dy = Math.sin(u * 2.2) * size * 0.08; rot += Math.sin(u * 1.6) * 0.06; break;
      case 'spin': rot += u * 2.5; break;
      case 'bounce': dy = -Math.abs(Math.sin(u * 4)) * size * 0.2; break;
      case 'pulse': sc = 1 + Math.sin(u * 6) * 0.08; break;
      case 'shake': rot += Math.sin(u * 30) * 0.12; break;
      case 'wiggle': rot += Math.sin(u * 8) * 0.18; break;
    }
    c.save(); c.globalAlpha *= A.alpha;
    c.translate(x * W + A.dx, y * H + A.dy + dy); c.rotate(rot + A.rot); c.scale(A.scale * sc, A.scale * sc);
    c.font = `${size}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",${FONT}`; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.shadowColor = '#0007'; c.shadowBlur = size * 0.12; c.shadowOffsetY = size * 0.04;
    c.fillStyle = L.color || '#fff'; c.fillText(String(L.emoji || '🔥'), 0, 0);
    c.restore();
  }

  function drawLowerThird(c, L, t, W, H) {
    const size = num(L.size, 0.034) * H, x = num(L.x, 0.06) * W, y = num(L.y, 0.8) * H, acc = L.color || '#7c5cff';
    const kin = clamp((t - L.start) / 0.6, 0, 1), kout = clamp((L.end - t) / 0.45, 0, 1), k = Math.min(ease(kin), ease(kout));
    if (k <= 0) return;
    c.save();
    c.font = `800 ${size}px ${fontOf(L)}`; const tw = c.measureText(String(L.title || '')).width;
    c.font = `500 ${size * 0.62}px ${fontOf(L)}`; const sw = c.measureText(String(L.subtitle || '')).width;
    const pad = size * 0.55, bw = Math.max(tw, sw) + pad * 2, bh = size * (L.subtitle ? 2.15 : 1.5), bar = size * 0.22;
    c.fillStyle = acc; c.fillRect(x, y - bh / 2, bar, bh * clamp(k * 1.6, 0, 1));
    c.save(); c.beginPath(); c.rect(x + bar, y - bh / 2, bw * k, bh); c.clip();
    c.fillStyle = L.bg || '#0b0b10e8'; c.fillRect(x + bar, y - bh / 2, bw, bh);
    const off = (1 - k) * -bw * 0.4;
    c.textAlign = 'left'; c.textBaseline = 'middle';
    c.fillStyle = L.textColor || '#fff'; c.font = `800 ${size}px ${fontOf(L)}`; c.fillText(String(L.title || ''), x + bar + pad + off, y - (L.subtitle ? bh * 0.17 : 0));
    if (L.subtitle) { c.fillStyle = L.subColor || '#b8b8c8'; c.font = `500 ${size * 0.62}px ${fontOf(L)}`; c.fillText(String(L.subtitle), x + bar + pad + off, y + bh * 0.24); }
    c.restore(); c.restore();
  }

  /* ───── Effekte ───── */
  const noiseTiles = [];
  function noiseTile(i) {
    if (!noiseTiles.length && mkCanvas(1, 1)) for (let k = 0; k < 4; k++) {
      const nc = mkCanvas(256, 256), x = nc.getContext('2d'), img = x.createImageData(256, 256);
      for (let p = 0; p < img.data.length; p += 4) { const v = Math.random() * 255; img.data[p] = img.data[p + 1] = img.data[p + 2] = v; img.data[p + 3] = 255; }
      x.putImageData(img, 0, 0); noiseTiles.push(nc);
    }
    return noiseTiles[i % 4];
  }
  const LOOKS = { bw: 'grayscale(1) contrast(1.12)', noir: 'grayscale(1) contrast(1.55) brightness(0.9)', sepia: 'sepia(0.85) contrast(1.05)', warm: 'sepia(0.25) saturate(1.25) hue-rotate(-8deg)', cool: 'hue-rotate(12deg) saturate(0.9) brightness(1.04)', vivid: 'saturate(1.6) contrast(1.1)', fade: 'contrast(0.85) brightness(1.08) saturate(0.8)', teal: 'saturate(1.15) contrast(1.15)' };
  function effectFilter(project, t, W) {
    const p = [];
    for (const L of project.layers) {
      if (L.type !== 'effect' || !active(L, t)) continue;
      const k = num(L.intensity, 0.6) * layerAlpha(L, t, 0.15);
      if (L.kind === 'grade') p.push(LOOKS[L.look] || LOOKS.bw);
      if (L.kind === 'blurfx') p.push(`blur(${(k * 14 * W / 1280).toFixed(1)}px)`);
    }
    return p.join(' ');
  }
  function drawEffect(c, L, t, W, H) {
    const k = num(L.intensity, 0.6), u = t - L.start, len = Math.max(0.05, L.end - L.start), fr = Math.floor(t * 24), m = Math.min(W, H);
    switch (L.kind) {
      // Teal & Orange: Schatten blaugrün, Hauttöne/Lichter warm (Filter allein kann das nicht)
      case 'grade': { if (L.look !== 'teal') break; c.globalCompositeOperation = 'soft-light'; c.globalAlpha *= 0.55 * Math.min(1, k + 0.3); c.fillStyle = '#00808a'; c.fillRect(0, 0, W, H); break; }
      case 'flash': { const p = clamp(u / Math.min(len, 0.6), 0, 1); c.globalAlpha *= k * Math.pow(1 - p, 2) * 1.4; c.fillStyle = L.color || '#fff'; c.fillRect(0, 0, W, H); break; }
      case 'fadeblack': { const p = clamp(u / len, 0, 1), dir = L.dir || 'dip'; const a = dir === 'in' ? 1 - p : dir === 'out' ? p : 1 - Math.abs(2 * p - 1); c.globalAlpha *= clamp(a, 0, 1); c.fillStyle = L.color || '#000'; c.fillRect(0, 0, W, H); break; }
      case 'letterbox': { const h = num(L.amount, 0.12) * H * ease(clamp(u / 0.5, 0, 1)) * ease(clamp((L.end - t) / 0.5, 0, 1)); c.fillStyle = '#000'; c.fillRect(0, 0, W, h); c.fillRect(0, H - h, W, h); break; }
      case 'grain': {
        const tile = noiseTile(fr); if (!tile) break;
        c.globalAlpha *= 0.12 + 0.35 * k; c.globalCompositeOperation = 'overlay';
        const pat = c.createPattern(tile, 'repeat'); c.translate(rnd(fr) * 256, rnd(fr + 7) * 256); c.fillStyle = pat; c.fillRect(-256, -256, W + 512, H + 512);
        break;
      }
      case 'vhs': {
        const copy = snap(c);
        c.globalCompositeOperation = 'screen'; c.globalAlpha = 0.28 * k; c.drawImage(copy, m * 0.006 * k, 0, W, H); c.drawImage(copy, -m * 0.004 * k, 0, W, H);
        c.globalCompositeOperation = 'source-over'; c.globalAlpha = 1;
        c.fillStyle = `rgba(0,0,0,${0.18 * k})`; for (let yy = 0; yy < H; yy += Math.max(2, Math.round(H / 240))) c.fillRect(0, yy, W, 1);
        const by = rnd(fr) * H, bh = H * (0.02 + 0.05 * rnd(fr + 3)); const tile = noiseTile(fr);
        if (tile && rnd(fr + 11) < 0.7) { c.globalAlpha = 0.35 * k; c.drawImage(tile, 0, 0, 256, 32, 0, by, W, bh); c.globalAlpha = 1; }
        c.fillStyle = '#fff'; c.font = `700 ${H * 0.035}px "VT323","SF Mono",Menlo,monospace`; c.textBaseline = 'top'; c.shadowColor = '#000'; c.shadowBlur = 4;
        c.fillText('PLAY ▶', W * 0.05, H * 0.06);
        const secs = Math.floor(t); c.fillText(`00:${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}`, W * 0.05, H * 0.88);
        break;
      }
      case 'glitch': {
        if (rnd(fr * 1.7) > 0.35 + 0.5 * k) break;
        const copy = snap(c), n = 3 + Math.round(8 * k);
        for (let i = 0; i < n; i++) { const y = rnd(fr * 13 + i) * H, h = H * (0.01 + 0.07 * rnd(fr * 7 + i)), dx = (rnd(fr * 3 + i) - 0.5) * W * 0.12 * k; c.drawImage(copy, 0, y, W, h, dx, y, W, h); }
        c.globalCompositeOperation = 'lighter'; c.globalAlpha = 0.25 * k;
        c.fillStyle = '#ff004c'; c.fillRect(0, rnd(fr + 5) * H, W, H * 0.015);
        c.fillStyle = '#00e5ff'; c.fillRect(0, rnd(fr + 9) * H, W, H * 0.01);
        break;
      }
      case 'lightleak': {
        c.globalCompositeOperation = 'screen';
        const ph = u * 0.35;
        for (const [col, ox, oy, r] of [[L.color || '#ff7a2f', 0.1 + 0.25 * Math.sin(ph), 0.2 + 0.15 * Math.cos(ph * 1.3), 0.7], ['#ff2f7a', 0.9 - 0.2 * Math.cos(ph * 0.8), 0.75, 0.55]]) {
          const g = c.createRadialGradient(ox * W, oy * H, 0, ox * W, oy * H, r * Math.max(W, H)); g.addColorStop(0, col); g.addColorStop(1, 'rgba(0,0,0,0)');
          c.globalAlpha = k * (0.45 + 0.15 * Math.sin(u * 2)); c.fillStyle = g; c.fillRect(0, 0, W, H);
        }
        break;
      }
      case 'speedlines': {
        const n = Math.round(40 + 60 * k), cx = num(L.x, 0.5) * W, cy = num(L.y, 0.5) * H, R = Math.hypot(W, H);
        c.fillStyle = L.color || '#fff'; c.globalAlpha *= 0.55 * k;
        for (let i = 0; i < n; i++) {
          const a = rnd(i * 3.1 + fr * 0.71) * Math.PI * 2, r0 = m * (0.32 + 0.25 * rnd(i + fr)), wd = 0.004 + 0.01 * rnd(i * 5 + fr);
          c.beginPath(); c.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0); c.lineTo(cx + Math.cos(a - wd) * R, cy + Math.sin(a - wd) * R); c.lineTo(cx + Math.cos(a + wd) * R, cy + Math.sin(a + wd) * R); c.fill();
        }
        break;
      }
      case 'confetti': case 'snow': case 'rain': case 'hearts': {
        const kind = L.kind, N = Math.round((kind === 'rain' ? 140 : 70) * (0.3 + k));
        const cols = L.colors || ['#ff3b5c', '#ffd400', '#22d3ee', '#7c5cff', '#22c55e', '#ff8a3d'];
        for (let i = 0; i < N; i++) {
          const x0 = rnd(i), ph = rnd(i + 0.5), spd = kind === 'rain' ? 1.6 + rnd(i + 2) : kind === 'snow' ? 0.08 + 0.12 * rnd(i + 2) : 0.18 + 0.3 * rnd(i + 2);
          let p = (u * spd + ph) % 1.2 - 0.1; const sz = m * (kind === 'rain' ? 0.002 : kind === 'snow' ? 0.004 + 0.006 * rnd(i + 4) : 0.012 + 0.012 * rnd(i + 4));
          if (kind === 'hearts') p = 1.1 - p;
          const x = (x0 + (kind === 'snow' ? 0.02 * Math.sin(u * 1.5 + i) : kind === 'hearts' ? 0.03 * Math.sin(u * 2 + i) : 0)) * W, y = p * H;
          c.save(); c.translate(x, y);
          if (kind === 'confetti') { c.rotate(u * (2 + 4 * rnd(i + 6)) + i); c.scale(1, Math.cos(u * 6 + i)); c.fillStyle = cols[i % cols.length]; c.fillRect(-sz / 2, -sz / 4, sz, sz / 2); }
          else if (kind === 'snow') { c.globalAlpha *= 0.85; c.fillStyle = '#fff'; c.beginPath(); c.arc(0, 0, sz, 0, 7); c.fill(); }
          else if (kind === 'rain') { c.globalAlpha *= 0.45; c.strokeStyle = '#cfe8ff'; c.lineWidth = sz; c.beginPath(); c.moveTo(0, 0); c.lineTo(-m * 0.006, m * 0.045); c.stroke(); }
          else { c.globalAlpha *= clamp(p * 1.4, 0, 1); c.font = `${sz * 1.6}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`; c.textAlign = 'center'; c.fillText(L.emoji || '❤️', 0, 0); }
          c.restore();
        }
        break;
      }
    }
  }

  const DRAW = { sticker: drawSticker, lowerthird: drawLowerThird, text: drawText, captions: drawCaptions, highlight: drawHighlight, spotlight: drawSpotlight, blur: drawBlur, line: drawLine, trail: drawTrail, tag: drawTag, minimap: drawMinimap, progress: drawProgress };

  /* ───── Quality Booster (Vorschau-Annäherung; im MP4-Export macht das ffmpeg in echter Qualität) ───── */
  function enhanceFilter(project, opts) {
    const e = project.enhance;
    if (!e || !e.enabled || opts.noEnhance) return '';
    const s = num(e.strength, 0.6);
    return `contrast(${(1 + 0.1 * s).toFixed(3)}) saturate(${(1 + 0.18 * s).toFixed(3)}) brightness(${(1 + 0.02 * s).toFixed(3)})`;
  }
  const join = (...f) => f.filter((x) => x && x !== 'none').join(' ') || 'none';

  /* ───── Haupt-Renderfunktion ───── */
  const EFFECT_TOP = new Set(['flash', 'fadeblack']);
  function renderFrame(c, src, t, project, W, H, opts = {}) {
    c.save();
    c.fillStyle = '#000'; c.fillRect(0, 0, W, H);
    const cam = cameraAt(project, t);
    const ready = src && (src.readyState === undefined || src.readyState >= 2);
    const base = join(filterString(project.filter), effectFilter(project, t, W));
    c.save(); applyCamera(c, cam, W, H);
    if (ready) { c.filter = join(enhanceFilter(project, opts), base); c.drawImage(src, 0, 0, W, H); c.filter = 'none'; }
    const run = (space, filterFn) => {
      for (const L of project.layers) {
        if (!active(L, t) || L.type === 'zoom' || TYPES[L.type].space !== space || (filterFn && !filterFn(L))) continue;
        const fn = space === 'effect' ? drawEffect : DRAW[L.type]; if (!fn) continue;
        c.save(); c.globalAlpha = layerAlpha(L, t, space === 'effect' ? 0.15 : 0);
        // Objekte mit eigener Zeitspanne (from/to, z. B. eine Szene) nur darin zeigen
        const LL = Array.isArray(L.objects) && L.objects.some((o) => o && (o.from != null || o.to != null)) ? { ...L, objects: L.objects.filter((o) => (o.from == null || t >= o.from) && (o.to == null || t < o.to)) } : L;
        try { fn(c, LL, t, W, H, src, project, opts); } catch (e) { if (opts.onError) opts.onError(L, e); }
        c.restore();
      }
    };
    run('world');
    c.restore();
    // Vorher/Nachher-Vergleich (linke Hälfte ohne Quality Booster)
    const cmp = opts.compare && project.enhance && project.enhance.enabled && ready ? clamp(num(opts.compare, 0.5), 0.02, 0.98) : 0;
    if (cmp) { c.save(); c.beginPath(); c.rect(0, 0, W * cmp, H); c.clip(); c.save(); applyCamera(c, cam, W, H); c.filter = base; c.drawImage(src, 0, 0, W, H); c.filter = 'none'; c.restore(); c.restore(); }
    const v = project.filter.vignette;
    if (v > 0) { const g = c.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.3, W / 2, H / 2, Math.hypot(W, H) / 2); g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, `rgba(0,0,0,${clamp(v, 0, 1)})`); c.fillStyle = g; c.fillRect(0, 0, W, H); }
    run('effect', (L) => !EFFECT_TOP.has(L.kind));
    run('screen');
    run('effect', (L) => EFFECT_TOP.has(L.kind));
    if (cmp) {
      c.fillStyle = '#fff'; c.fillRect(W * cmp - 1, 0, 2, H);
      c.font = `700 ${H * 0.022}px ${FONT}`; c.textBaseline = 'top';
      for (const [txt, x, al] of [['VORHER', W * cmp - H * 0.02, 'right'], ['NACHHER ✨', W * cmp + H * 0.02, 'left']]) { c.textAlign = al; c.fillStyle = '#000a'; const tw = c.measureText(txt).width; rr(c, al === 'right' ? x - tw - H * 0.012 : x - H * 0.012, H * 0.03, tw + H * 0.024, H * 0.036, H * 0.01); c.fill(); c.fillStyle = '#fff'; c.fillText(txt, x, H * 0.037); }
    }
    c.restore();
  }

  // Muss dieses Bild überhaupt bemalt werden? (sonst geht es im Export direkt durch ffmpeg)
  function needsRender(project, t) {
    const fs = filterString(project.filter); if ((fs && fs !== 'none') || (project.filter && project.filter.vignette > 0)) return true;
    return project.layers.some((L) => L.visible !== false && t >= L.start - 0.05 && t <= L.end + 0.05);
  }
  self.VERender = { renderFrame, sampleTrack, filterString, LOOKS, needsRender };
})();
