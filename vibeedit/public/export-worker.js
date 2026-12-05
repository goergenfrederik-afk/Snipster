// Vibeedit – Export-Helfer: zeichnet Frames parallel zum Hauptfenster (ein Worker pro Prozessorkern).
'use strict';
importScripts('model.js', 'render.js');
let oc = null, ctx = null, job = null;
onmessage = async ({ data }) => {
  if (data.type === 'init') { job = data; if (!oc || oc.width !== data.W || oc.height !== data.H) { oc = new OffscreenCanvas(data.W, data.H); ctx = oc.getContext('2d', { willReadFrequently: true }); } return; }
  try {
    const { W, H, project, d } = job, out = [];
    for (const f of data.frames) {
      const bmp = await createImageBitmap(new ImageData(new Uint8ClampedArray(f.buf), W, H));
      VERender.renderFrame(ctx, bmp, f.t, project, W, H, { duration: d, noEnhance: true }); bmp.close();
      out.push({ i: f.i, buf: ctx.getImageData(0, 0, W, H).data.buffer });
    }
    postMessage({ id: data.id, out }, out.map((o) => o.buf));
  } catch (e) { postMessage({ id: data.id, error: String(e && e.message || e) }); }
};
