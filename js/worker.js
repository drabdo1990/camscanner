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
const SIDE_RATIO = 1.6, ASPECT_MAX = 3.5; // opposite sides differing more, or a sliver thinner than this, is clutter (a box flap), not a held page
const validQuad = q => {
  if (!q.every((p, i) => Math.abs(cosAt(q[(i + 3) % 4], p, q[(i + 1) % 4])) < COS_MAX)) return false;
  const s = q.map((p, i) => Math.hypot(p[0] - q[(i + 1) % 4][0], p[1] - q[(i + 1) % 4][1]));
  const r = (a, b) => Math.max(a, b) / (Math.min(a, b) + 1e-9);
  return r(s[0], s[2]) <= SIDE_RATIO && r(s[1], s[3]) <= SIDE_RATIO && Math.max(s[0] + s[2], s[1] + s[3]) / (Math.min(s[0] + s[2], s[1] + s[3]) + 1e-9) <= ASPECT_MAX;
};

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

/* ---------- looks ----------
   Phone photos have uneven light, shadows and a color cast. Every look first "flattens" the lighting:
   the paper brightness is estimated on a small copy (a large morphological close erases the ink, then it is
   smoothed), and each pixel is divided by it, so the paper comes out evenly white and the ink keeps its contrast.
   The estimate is floored at BG_FLOOR of the page's typical brightness so big dark areas (photos, black blocks)
   stay dark instead of being washed to white. */
const DIM = 160, BG_FLOOR = 0.4, PAPER_WHITE = 0.95, INK_GAMMA = 1.3, BW_T = 185;
const odd = n => (Math.max(3, Math.round(n)) | 1);

/** Paper brightness map (CV_8UC1, full size) for a gray image. Caller frees it. */
function paperMap(gray) {
  const k = 256 / Math.max(gray.cols, gray.rows), small = new cv.Mat(), bg = new cv.Mat();
  cv.resize(gray, small, new cv.Size(Math.max(8, Math.round(gray.cols * k)), Math.max(8, Math.round(gray.rows * k))), 0, 0, cv.INTER_AREA);
  const ks = odd(Math.max(small.cols, small.rows) / 8), el = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(ks, ks));
  try {
    cv.morphologyEx(small, small, cv.MORPH_CLOSE, el);
    cv.GaussianBlur(small, small, new cv.Size(ks, ks), 0);
    const hist = new Uint32Array(256); for (const v of small.data) hist[v]++;
    let acc = 0, p = 255; const want = small.data.length * 0.9; for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= want) { p = i; break; } }
    const floor = Math.max(1, Math.round(p * BG_FLOOR));
    for (let i = 0; i < small.data.length; i++) if (small.data[i] < floor) small.data[i] = floor;
    cv.resize(small, bg, new cv.Size(gray.cols, gray.rows), 0, 0, cv.INTER_LINEAR);
    return bg;
  } finally { small.delete(); el.delete(); }
}

/** Rewrites an RGBA image in place as the 'color', 'gray' or 'bw' look. */
function enhance(dst, look) {
  const rgb = new cv.Mat(), gray = new cv.Mat(), norm = new cv.Mat();
  let bg = null, bg3 = null, lut = null;
  try {
    cv.cvtColor(dst, rgb, cv.COLOR_RGBA2RGB);
    cv.cvtColor(rgb, gray, cv.COLOR_RGB2GRAY);
    bg = paperMap(gray);
    const scale = 255 / PAPER_WHITE;
    if (cv.mean(bg)[0] < DIM) { // dim photo: brightening amplifies sensor noise, so soften it slightly first
      cv.GaussianBlur(gray, gray, new cv.Size(3, 3), 0); cv.GaussianBlur(rgb, rgb, new cv.Size(3, 3), 0);
    }
    if (look === 'bw') {
      cv.divide(gray, bg, norm, scale, -1);
      cv.GaussianBlur(norm, norm, new cv.Size(3, 3), 0);
      cv.threshold(norm, norm, BW_T, 255, cv.THRESH_BINARY);
      cv.cvtColor(norm, dst, cv.COLOR_GRAY2RGBA);
      return;
    }
    const gam = new Uint8Array(256).map((_, i) => Math.round(255 * Math.pow(i / 255, INK_GAMMA)));
    lut = cv.matFromArray(1, 256, cv.CV_8U, Array.from(gam));
    if (look === 'gray') {
      cv.divide(gray, bg, norm, scale, -1);
      cv.LUT(norm, lut, norm);
      cv.cvtColor(norm, dst, cv.COLOR_GRAY2RGBA);
      return;
    }
    bg3 = new cv.Mat(); cv.cvtColor(bg, bg3, cv.COLOR_GRAY2RGB);
    cv.divide(rgb, bg3, norm, scale, -1);
    whiten(norm);
    cv.LUT(norm, lut, norm);
    cv.cvtColor(norm, dst, cv.COLOR_RGB2RGBA);
  } finally { rgb.delete(); gray.delete(); norm.delete(); if (bg) bg.delete(); if (bg3) bg3.delete(); if (lut) lut.delete(); }
}

/** White balance: if most of the page is paper, scale the channels so the paper is neutral. Skipped for photos / colored pages. */
function whiten(img) {
  const small = new cv.Mat(), k = 128 / Math.max(img.cols, img.rows);
  cv.resize(img, small, new cv.Size(Math.max(4, Math.round(img.cols * k)), Math.max(4, Math.round(img.rows * k))), 0, 0, cv.INTER_AREA);
  try {
    const d = small.data, s = [0, 0, 0]; let n = 0;
    for (let i = 0; i < d.length; i += 3) if ((d[i] + d[i + 1] + d[i + 2]) / 3 >= 200) { s[0] += d[i]; s[1] += d[i + 1]; s[2] += d[i + 2]; n++; }
    if (n < d.length / 3 * 0.3) return;
    const a = s.map(v => Math.min(1.6, Math.max(1, 255 / (v / n)))), ch = new cv.MatVector(), out = new cv.MatVector();
    cv.split(img, ch);
    try {
      for (let c = 0; c < 3; c++) { const src = ch.get(c), m = new cv.Mat(); src.convertTo(m, -1, a[c], 0); out.push_back(m); src.delete(); m.delete(); }
      cv.merge(out, img);
    } finally { ch.delete(); out.delete(); }
  } finally { small.delete(); }
}

/* ---------- orientation ----------
   Which way up is the page? Only character-sized dark blobs are used (barcodes, rules and photos are ignored).
   1. Axis: text lines make the blobs' centers bunch up along one axis (rows if the lines are horizontal), so
      whichever axis is more "bunched" is the line direction.
   2. Direction: in Latin script most letters sit on the baseline but many rise above the x-height, so within a
      text line the bottoms of the blobs are lined up more tightly than the tops. If it is the other way round,
      the page is upside down. Digits and capitals are symmetric and give no vote; scripts where this does not hold
      (e.g. Arabic) come out inconclusive, in which case nothing is rotated except to report "sideways". */
const ORIENT_SIDE = 1800, DIR_T = 0.06, MIN_LETTERS = 400, FLAT_R = 1.5, SIDE_R = 0.72; // line-axis ratio: >= FLAT_R lines are horizontal, <= SIDE_R vertical, in between unsure
const quant = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))]; };
const iqr = a => quant(a, 0.75) - quant(a, 0.25);
function bunching(vals, bin) { // coefficient of variation of a histogram of the values
  const lo = Math.min(...vals), n = Math.ceil((Math.max(...vals) - lo) / bin) + 1, h = new Float64Array(n);
  for (const v of vals) h[Math.floor((v - lo) / bin)]++;
  const mean = vals.length / n; let ss = 0; for (const c of h) ss += (c - mean) ** 2;
  return Math.sqrt(ss / n) / mean;
}
/** Residual tilt of the text lines (a few degrees at most, e.g. from slightly-off page corners): rotate the blob centers
    by whichever angle makes the lines bunch up most. Without this, a tilted line smears across its neighbours. */
function deskew(blobs, bin) {
  let best = 0, bestV = -1;
  for (let a = -4; a <= 4; a += 0.25) {
    const t = a * Math.PI / 180, v = bunching(blobs.map(b => b[1] * Math.cos(t) - b[0] * Math.sin(t)), bin);
    if (v > bestV) { bestV = v; best = t; }
  }
  const c = Math.cos(best), s = Math.sin(best);
  return blobs.map(b => [b[0] * c + b[1] * s, b[1] * c - b[0] * s, b[2], b[3]]);
}
/** blobs: [cx, cy, w, h] with text lines horizontal. Per text line, the blob tops are compared with the blob bottoms:
    positive = upright (baseline tight), negative = upside down. Also returns the share of lines voting the same way. */
function uprightScore(blobs, mh) {
  const b = [...blobs].sort((p, q) => p[1] - q[1]), lines = []; let cur = [b[0]], mean = b[0][1];
  for (let i = 1; i < b.length; i++) {
    if (b[i][1] - mean > 0.7 * mh) { lines.push(cur); cur = []; }
    cur.push(b[i]); mean = cur.reduce((s, p) => s + p[1], 0) / cur.length;
  }
  lines.push(cur);
  let sum = 0, n = 0, up = 0;
  for (const l of lines) {
    if (l.length < 6) continue;
    const v = (iqr(l.map(p => p[1] - p[3] / 2)) - iqr(l.map(p => p[1] + p[3] / 2))) / mh;
    sum += v; n++; if (v > 0) up++;
  }
  return n >= 3 ? { score: sum / n, agree: Math.max(up, n - up) / n } : { score: 0, agree: 0 };
}

/** How many 90-degree clockwise turns make the page upright. Resolves { rot: 0..3 | null, sideways, score }. */
function orient(img, q) {
  const w = Math.round(Math.max(dist(q[0], q[1]), dist(q[3], q[2]))), h = Math.round(Math.max(dist(q[0], q[3]), dist(q[1], q[2])));
  const s = Math.min(1, ORIENT_SIDE / Math.max(w, h)), W = Math.max(8, Math.round(w * s)), H = Math.max(8, Math.round(h * s));
  const from = cv.matFromArray(4, 1, cv.CV_32FC2, q.flat()), to = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, W, 0, W, H, 0, H]);
  const M = cv.getPerspectiveTransform(from, to), dst = new cv.Mat(), gray = new cv.Mat(), norm = new cv.Mat();
  const labels = new cv.Mat(), stats = new cv.Mat(), cents = new cv.Mat(); let bg = null;
  try {
    cv.warpPerspective(img, dst, M, new cv.Size(W, H), cv.INTER_LINEAR, cv.BORDER_REPLICATE);
    cv.cvtColor(dst, gray, cv.COLOR_RGBA2GRAY);
    bg = paperMap(gray);
    cv.divide(gray, bg, norm, 255 / PAPER_WHITE, -1);
    cv.GaussianBlur(norm, norm, new cv.Size(3, 3), 0);
    cv.threshold(norm, norm, BW_T, 255, cv.THRESH_BINARY_INV);
    const n = cv.connectedComponentsWithStats(norm, labels, stats, cents, 8), st = stats.data32S, blobs = [];
    for (let i = 1; i < n; i++) {
      const bw = st[i * 5 + 2], bh = st[i * 5 + 3], area = st[i * 5 + 4], r = bw / bh;
      if (area >= 5 && bh >= 3 && r >= 0.12 && r <= 8 && Math.max(bw, bh) < 0.1 * Math.max(W, H)) blobs.push([st[i * 5] + bw / 2, st[i * 5 + 1] + bh / 2, bw, bh]);
    }
    if (blobs.length < 30) return { rot: null, sideways: false, score: 0 };
    const mh = quant(blobs.map(b => b[3]), 0.5), bin = Math.max(2, mh / 2);
    const ratio = bunching(blobs.map(b => b[1]), bin) / bunching(blobs.map(b => b[0]), bin);
    if (ratio > SIDE_R && ratio < FLAT_R) return { rot: null, sideways: false, score: 0, ratio }; // no clear line direction
    const sideways = ratio <= SIDE_R;
    const set = sideways ? blobs.map(([cx, cy, bw, bh]) => [H - cy, cx, bh, bw]) : blobs; // rotate 90 CW so the lines are horizontal
    const asp = quant(set.map(b => b[2] / b[3]), 0.5); // letter shape, measured with the lines horizontal
    const mhs = sideways ? quant(set.map(b => b[3]), 0.5) : mh;
    const { score, agree } = uprightScore(deskew(set, Math.max(2, mhs / 2)), mhs);
    const letters = asp <= 1.05 && blobs.length >= MIN_LETTERS && agree >= 0.75; // little text, or joined-up scripts (e.g. Arabic) that give fake votes: no direction call
    if (!letters || Math.abs(score) < DIR_T) return { rot: null, sideways, score, ratio, asp, n: blobs.length };
    return { rot: (sideways ? 1 : 0) + (score > 0 ? 0 : 2), sideways, score, ratio, asp, n: blobs.length };
  } finally { from.delete(); to.delete(); M.delete(); dst.delete(); gray.delete(); norm.delete(); labels.delete(); stats.delete(); cents.delete(); if (bg) bg.delete(); }
}

/* ---------- warp + filter + rotate ---------- */
function crop(img, q, filter, rot) {
  const w = Math.round(Math.max(dist(q[0], q[1]), dist(q[3], q[2])));
  const h = Math.round(Math.max(dist(q[0], q[3]), dist(q[1], q[2])));
  if (w < 8 || h < 8) throw new Error('Selection is too small');
  const from = cv.matFromArray(4, 1, cv.CV_32FC2, q.flat());
  const to = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, w, 0, w, h, 0, h]);
  const M = cv.getPerspectiveTransform(from, to);
  const dst = new cv.Mat();
  try {
    cv.warpPerspective(img, dst, M, new cv.Size(w, h), cv.INTER_LINEAR, cv.BORDER_REPLICATE);
    if (filter !== 'original') enhance(dst, filter);
    // rot: 0 none, 1 = 90 CW, 2 = 180, 3 = 90 CCW (cv constants only exist after init, and CW is 0)
    if (rot) cv.rotate(dst, dst, [cv.ROTATE_90_CLOCKWISE, cv.ROTATE_180, cv.ROTATE_90_COUNTERCLOCKWISE][rot - 1]);
    const out = new Uint8ClampedArray(dst.data); // copy before dst is freed
    return { buf: out.buffer, w: dst.cols, h: dst.rows };
  } finally { from.delete(); to.delete(); M.delete(); dst.delete(); }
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
    } else if (m.type === 'orient') {
      postMessage({ id: m.id, ...orient(src, m.pts) });
    } else if (m.type === 'crop') {
      const r = crop(src, m.pts, m.filter, m.rot);
      postMessage({ id: m.id, ...r }, [r.buf]);
    }
  } catch (e) { postMessage({ id: m.id, error: String(e.message || e) }); }
};
