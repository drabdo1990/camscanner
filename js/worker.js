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
function order(p) { // -> [tl, tr, br, bl], also for pages rotated well past 45 degrees
  const cx = p.reduce((s, q) => s + q[0], 0) / 4, cy = p.reduce((s, q) => s + q[1], 0) / 4;
  const s = [...p].sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx)); // clockwise on screen
  const sums = s.map(q => q[0] + q[1]), i = sums.indexOf(Math.min(...sums)); // top-left = smallest x+y
  return [s[i], s[(i + 1) % 4], s[(i + 2) % 4], s[(i + 3) % 4]];
}
function cosAt(a, b, c) { // cosine of the angle at b
  const u = [a[0] - b[0], a[1] - b[1]], v = [c[0] - b[0], c[1] - b[1]];
  return (u[0] * v[0] + u[1] * v[1]) / (Math.hypot(...u) * Math.hypot(...v) + 1e-9);
}

/* ---------- detection ---------- */
// Candidate quads come from several edge/threshold maps. Each is scored by area AND by how well all four
// sides sit on real image edges (the weakest side counts), which rejects clutter and inner rectangles.
const MIN_AREA = 0.06, MAX_AREA = 0.985, EDGE_T = 24, COS_MAX = 0.45;
const validQuad = q => q.every((p, i) => Math.abs(cosAt(q[(i + 3) % 4], p, q[(i + 1) % 4])) < COS_MAX);

/** Fraction of samples along the weakest side that lie within 3px of a strong edge (0..1). */
function support(q, grad) {
  const { cols, rows } = grad, d = grad.data32F, N = 24;
  let worst = 1;
  for (let s = 0; s < 4; s++) {
    const A = q[s], B = q[(s + 1) % 4];
    let hit = 0;
    for (let j = 0; j < N; j++) {
      const t = 0.08 + 0.84 * (j + 0.5) / N;
      const x = Math.round(A[0] + (B[0] - A[0]) * t), y = Math.round(A[1] + (B[1] - A[1]) * t);
      let m = 0;
      for (let dy = -3; dy <= 3 && m <= EDGE_T; dy++) for (let dx = -3; dx <= 3; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < cols && yy < rows && d[yy * cols + xx] > m) m = d[yy * cols + xx];
      }
      if (m > EDGE_T) hit++;
    }
    worst = Math.min(worst, hit / N);
  }
  return worst;
}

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
    const gray = T(new cv.Mat());
    cv.cvtColor(blur, gray, cv.COLOR_RGB2GRAY);
    const kernel = T(cv.Mat.ones(3, 3, cv.CV_8U));
    const srcArea = small.rows * small.cols;

    // Gradient strength: strongest Sobel response over the three colour channels
    const grad = T(cv.Mat.zeros(small.rows, small.cols, cv.CV_32F));
    for (let c = 0; c < 3; c++) {
      const ch = chans.get(c), gx = new cv.Mat(), gy = new cv.Mat(), mag = new cv.Mat();
      cv.Sobel(ch, gx, cv.CV_32F, 1, 0, 3); cv.Sobel(ch, gy, cv.CV_32F, 0, 1, 3);
      cv.magnitude(gx, gy, mag); cv.max(grad, mag, grad);
      ch.delete(); gx.delete(); gy.delete(); mag.delete();
    }

    const cands = [];
    const consider = bin => {
      const contours = new cv.MatVector(), hier = new cv.Mat();
      cv.findContours(bin, contours, hier, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
      for (let i = 0; i < contours.size(); i++) {
        const cnt = contours.get(i);
        if (cnt.rows >= 4) { // CHAIN_APPROX_SIMPLE reduces a clean rectangle to just 4 points
          const hull = new cv.Mat();
          cv.convexHull(cnt, hull, false, true); // closes gaps in broken outlines
          const area = cv.contourArea(hull);
          if (area > srcArea * MIN_AREA && area < srcArea * MAX_AREA) {
            const per = cv.arcLength(hull, true);
            let quad = null;
            for (const eps of [0.02, 0.035, 0.05]) {
              const ap = new cv.Mat();
              cv.approxPolyDP(hull, ap, eps * per, true);
              if (ap.rows === 4) { const d = ap.data32S; quad = [[d[0], d[1]], [d[2], d[3]], [d[4], d[5]], [d[6], d[7]]]; }
              ap.delete();
              if (quad) break;
            }
            if (!quad) { // 5+ corners: accept if it is essentially a (rotated) rectangle
              const r = cv.minAreaRect(hull);
              if (area / (r.size.width * r.size.height + 1e-9) > 0.9) quad = cv.RotatedRect.points(r).map(p => [p.x, p.y]);
            }
            if (quad) {
              const q = order(quad);
              if (validQuad(q)) { const s = support(q, grad); if (s >= 0.4) cands.push({ q, score: area * s * s }); }
            }
          }
          hull.delete();
        }
        cnt.delete();
      }
      contours.delete(); hier.delete();
    };

    for (let c = 0; c < 3; c++) { // low-threshold Canny per colour plane catches faint edges
      const ch = chans.get(c), e = new cv.Mat();
      cv.Canny(ch, e, 10, 20); cv.dilate(e, e, kernel);
      consider(e); ch.delete(); e.delete();
    }
    for (const type of [cv.THRESH_BINARY, cv.THRESH_BINARY_INV]) { // light page on dark desk, and the reverse
      const e = new cv.Mat();
      cv.threshold(gray, e, 0, 255, type | cv.THRESH_OTSU);
      consider(e); e.delete();
    }

    cands.sort((a, b) => b.score - a.score);
    return cands.length ? cands[0].q.map(p => [p[0] / k, p[1] / k]) : null;
  } finally { del.forEach(m => m.delete()); }
}

/** Variance of the Laplacian inside the quad's bounding box: higher means sharper (used to wait for autofocus). */
function sharpness(img, q) {
  const xs = q.map(p => p[0]), ys = q.map(p => p[1]);
  const x0 = Math.max(0, Math.floor(Math.min(...xs))), y0 = Math.max(0, Math.floor(Math.min(...ys)));
  const x1 = Math.min(img.cols, Math.ceil(Math.max(...xs))), y1 = Math.min(img.rows, Math.ceil(Math.max(...ys)));
  if (x1 - x0 < 16 || y1 - y0 < 16) return 0;
  const roi = img.roi(new cv.Rect(x0, y0, x1 - x0, y1 - y0));
  const gray = new cv.Mat(), lap = new cv.Mat(), mean = new cv.Mat(), std = new cv.Mat();
  try {
    cv.cvtColor(roi, gray, cv.COLOR_RGBA2GRAY);
    cv.Laplacian(gray, lap, cv.CV_32F, 3);
    cv.meanStdDev(lap, mean, std);
    return std.data64F[0] ** 2;
  } finally { roi.delete(); gray.delete(); lap.delete(); mean.delete(); std.delete(); }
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
      try { const pts = detect(f); postMessage({ id: m.id, pts, sharp: pts ? sharpness(f, pts) : 0 }); } finally { f.delete(); }
    } else if (m.type === 'crop') {
      const r = crop(src, m.pts, m.filter, m.rot);
      postMessage({ id: m.id, ...r }, [r.buf]);
    }
  } catch (e) { postMessage({ id: m.id, error: String(e.message || e) }); }
};
