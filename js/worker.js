'use strict';
// Classic worker (OpenCV.js is not an ES module). Owns every cv.Mat.
importScripts('../opencv.js');

const DETECT_SIDE = 600;
let src = null; // photo, kept here so a crop only needs the corners

// Don't `await cv`: the module is a thenable that resolves to itself and never settles.
const ready = new Promise(res => {
  const t = setInterval(() => {
    if (self.cv && cv.Mat) { clearInterval(t); postMessage({ type: 'ready' }); res(); }
  }, 50);
});

/* ---------- geometry ---------- */
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function order(p) { // -> [tl, tr, br, bl]
  const s = p.map(q => q[0] + q[1]), d = p.map(q => q[0] - q[1]);
  return [p[s.indexOf(Math.min(...s))], p[d.indexOf(Math.max(...d))],
          p[s.indexOf(Math.max(...s))], p[d.indexOf(Math.min(...d))]];
}
function cosAt(a, b, c) { // cosine of the angle at b
  const u = [a[0] - b[0], a[1] - b[1]], v = [c[0] - b[0], c[1] - b[1]];
  return (u[0] * v[0] + u[1] * v[1]) / (Math.hypot(...u) * Math.hypot(...v) + 1e-9);
}
const validQuad = q => q.every((p, i) => Math.abs(cosAt(q[(i + 3) % 4], p, q[(i + 1) % 4])) < 0.3);

/* ---------- detection ---------- */
function detect(img) {
  const del = [];
  const T = m => (del.push(m), m);
  try {
    const k = Math.min(1, DETECT_SIDE / Math.max(img.cols, img.rows)); // never upscale (camera frames are small)
    const small = T(new cv.Mat());
    cv.resize(img, small, new cv.Size(Math.round(img.cols * k), Math.round(img.rows * k)));
    cv.cvtColor(small, small, cv.COLOR_RGBA2RGB);
    const blur = T(new cv.Mat());
    cv.medianBlur(small, blur, 9);
    const chans = T(new cv.MatVector());
    cv.split(blur, chans);
    const kernel = T(cv.Mat.ones(3, 3, cv.CV_8U));
    const srcArea = small.rows * small.cols;
    let best = null, bestArea = 0;

    for (let c = 0; c < 3; c++) {
      const ch = chans.get(c);
      for (let l = 0; l < 2; l++) {
        const edges = new cv.Mat();
        if (l === 0) { cv.Canny(ch, edges, 10, 20); cv.dilate(edges, edges, kernel); }
        else cv.threshold(ch, edges, 128, 255, cv.THRESH_BINARY);
        const contours = new cv.MatVector(), hier = new cv.Mat();
        cv.findContours(edges, contours, hier, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
        for (let i = 0; i < contours.size(); i++) {
          const cnt = contours.get(i), approx = new cv.Mat();
          cv.approxPolyDP(cnt, approx, 0.02 * cv.arcLength(cnt, true), true);
          if (approx.rows === 4 && cv.isContourConvex(approx)) {
            const area = Math.abs(cv.contourArea(approx));
            if (area > srcArea * 0.2 && area < srcArea * 0.98 && area > bestArea) {
              const d = approx.data32S;
              const q = order([[d[0], d[1]], [d[2], d[3]], [d[4], d[5]], [d[6], d[7]]]);
              if (validQuad(q)) { best = q; bestArea = area; }
            }
          }
          cnt.delete(); approx.delete();
        }
        contours.delete(); hier.delete(); edges.delete();
      }
      ch.delete();
    }
    return best && best.map(p => [p[0] / k, p[1] / k]);
  } finally { del.forEach(m => m.delete()); }
}

/* ---------- warp + filter + rotate ---------- */
function crop(img, q, filter, rot) {
  const w = Math.round(Math.max(dist(q[0], q[1]), dist(q[3], q[2])));
  const h = Math.round(Math.max(dist(q[0], q[3]), dist(q[1], q[2])));
  if (w < 8 || h < 8) throw new Error('Selection is too small');
  const from = cv.matFromArray(4, 1, cv.CV_32FC2, q.flat());
  const to = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, w, 0, w, h, 0, h]);
  const M = cv.getPerspectiveTransform(from, to);
  const dst = new cv.Mat(), gray = new cv.Mat();
  try {
    cv.warpPerspective(img, dst, M, new cv.Size(w, h), cv.INTER_LINEAR, cv.BORDER_REPLICATE);
    if (filter === 'gray' || filter === 'bw') {
      cv.cvtColor(dst, gray, cv.COLOR_RGBA2GRAY);
      if (filter === 'bw') cv.adaptiveThreshold(gray, gray, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, 31, 15);
      cv.cvtColor(gray, dst, cv.COLOR_GRAY2RGBA);
    }
    // rot: 0 none, 1 = 90 CW, 2 = 180, 3 = 90 CCW (cv constants only exist after init, and CW is 0)
    if (rot) cv.rotate(dst, dst, [cv.ROTATE_90_CLOCKWISE, cv.ROTATE_180, cv.ROTATE_90_COUNTERCLOCKWISE][rot - 1]);
    const out = new Uint8ClampedArray(dst.data); // copy before dst is freed
    return { buf: out.buffer, w: dst.cols, h: dst.rows };
  } finally { from.delete(); to.delete(); M.delete(); dst.delete(); gray.delete(); }
}

onmessage = async ({ data: m }) => {
  await ready;
  try {
    if (m.type === 'load') {
      if (src) src.delete();
      src = cv.matFromImageData({ data: new Uint8ClampedArray(m.buf), width: m.w, height: m.h });
      postMessage({ id: m.id, pts: m.detect === false ? null : detect(src) });
    } else if (m.type === 'frame') { // live camera frame: detect only, nothing kept
      const f = cv.matFromImageData({ data: new Uint8ClampedArray(m.buf), width: m.w, height: m.h });
      try { postMessage({ id: m.id, pts: detect(f) }); } finally { f.delete(); }
    } else if (m.type === 'crop') {
      const r = crop(src, m.pts, m.filter, m.rot);
      postMessage({ id: m.id, ...r }, [r.buf]);
    }
  } catch (e) { postMessage({ id: m.id, error: String(e.message || e) }); }
};
