// Live camera: shows the stream, outlines the document as it is found, and captures
// only that area (the corners are handed to the app so the result is cropped to the document).
//
// Auto-capture waits for three things, tuned for hand-held phones:
//   1. steady: corners stay inside a small zone for HOLD_MS and are not moving fast,
//   2. enough evidence: at least MIN_SAMPLES detections in that time (a slow phone detects less often),
//   3. focused: the document's sharpness has stopped rising and is near its best (autofocus settled).
const DET_FAST = 560, DET_SLOW = 400; // detection size (long side); drops to the smaller one on slow devices
const SLOW_MS = 330;      // a detection slower than this switches to DET_SLOW
const INTERVAL = 100;     // minimum ms between detections
const HOLD_MS = 900;      // corners must stay put this long
const MIN_SAMPLES = 4;    // ...and be seen this many times
const ANCHOR_TOL = 0.016; // allowed drift from where the hold began, as a fraction of the frame diagonal
const SPEED_MAX = 0.035;  // fastest allowed corner movement, in frame diagonals per second
const SMOOTH = 0.5;       // weight of the new detection when smoothing out detector jitter
const SHARP_NEAR = 0.85;  // current sharpness must be at least this fraction of the best seen in the hold
const SHARP_FLAT = 0.12;  // ...and change by less than this between detections
const SHARP_DECAY = 0.97; // the remembered best fades so a permanent change in sharpness can't block capture forever
const FOCUS_TIMEOUT = 2500; // after this long steady, capture even if sharpness never settles
const SAME_TOL = 0.1;     // after a keep-scanning capture, the page must leave or move this far (fraction of the diagonal) before the next auto-capture
const GRACE = 2;          // detections that may miss in a row (flicker) without breaking the hold

const sleep = ms => new Promise(r => setTimeout(r, ms));
// Largest distance any corner is from its counterpart
const moved = (a, b) => Math.max(...a.map((p, i) => Math.hypot(p[0] - b[i][0], p[1] - b[i][1])));

export class Camera {
  #root; #scanner; #onCapture; #vid; #poly; #stage; #hint; #bar;
  #stream = null; #running = false;
  #side = DET_FAST;
  #smooth = null; #anchor = null; #since = 0; #samples = 0; #lastT = 0;   // steadiness
  #sharp = null; #sharpBest = 0; #sharpPrev = null;                        // focus
  #miss = 0;                                                               // consecutive detections without a document
  #v = 0;                                                                  // averaged corner speed (frame diagonals per second)
  #last = null;                                                            // corners of the last capture, while that page is still in view

  /** root: the #camera section. onCapture(canvas, corners|null) is called once per capture. */
  constructor(root, scanner, onCapture) {
    this.#root = root; this.#scanner = scanner; this.#onCapture = onCapture;
    this.#vid = root.querySelector('video');
    this.#stage = root.querySelector('.camstage');
    this.#poly = root.querySelector('polygon');
    this.#hint = root.querySelector('.camhint');
    this.#bar = root.querySelector('progress');
    root.querySelector('.shutter').onclick = () => this.#capture();
    new ResizeObserver(() => this.#layout()).observe(root);
  }

  get active() { return this.#running; }

  /** skipSame: keep-scanning restart; don't auto-capture the page that was just captured while it is still in view. */
  async start(skipSame = false) {
    if (!skipSame) this.#last = null;
    this.#stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 },
        advanced: [{ focusMode: 'continuous' }], // best effort: keeps autofocus tracking on phones that support it
      },
      audio: false,
    });
    this.#vid.srcObject = this.#stream;
    await this.#vid.play();
    this.#layout();
    this.#running = true; this.#side = DET_FAST; this.#resetHold(); this.#smooth = null; this.#miss = 0;
    this.#loop();
  }

  stop() {
    this.#running = false;
    this.#stream?.getTracks().forEach(t => t.stop());
    this.#stream = null; this.#vid.srcObject = null;
  }

  #layout() { // size the stage to the video's aspect so overlay coordinates map 1:1
    const vw = this.#vid.videoWidth, vh = this.#vid.videoHeight;
    if (!vw) return;
    const w = Math.round(Math.min(this.#root.clientWidth - 32, innerHeight * 0.6 * vw / vh));
    this.#stage.style.width = w + 'px'; this.#stage.style.height = Math.round(w * vh / vw) + 'px';
    this.#stage.querySelector('svg').setAttribute('viewBox', `0 0 ${vw} ${vh}`);
  }

  async #loop() {
    const c = document.createElement('canvas'), g = c.getContext('2d', { willReadFrequently: true });
    while (this.#running) {
      const t0 = performance.now();
      const vw = this.#vid.videoWidth, vh = this.#vid.videoHeight, k = Math.min(1, this.#side / Math.max(vw, vh));
      c.width = Math.round(vw * k); c.height = Math.round(vh * k);
      g.drawImage(this.#vid, 0, 0, c.width, c.height);
      let res = { pts: null, sharp: 0 };
      try { res = await this.#scanner.frame(g.getImageData(0, 0, c.width, c.height)); } catch { /* skip this frame */ }
      if (!this.#running) break;
      const took = performance.now() - t0;
      this.#side = took > SLOW_MS ? DET_SLOW : DET_FAST;
      this.#update(res.pts && res.pts.map(p => [p[0] / k, p[1] / k]), res.sharp, Math.hypot(vw, vh), performance.now());
      await sleep(Math.max(0, INTERVAL - (performance.now() - t0)));
    }
  }

  #resetHold() { this.#anchor = null; this.#since = 0; this.#samples = 0; this.#sharp = this.#sharpPrev = null; this.#sharpBest = 0; }

  #update(raw, sharp, diag, now) {
    if (raw) {
      this.#miss = 0;
      const prev = this.#smooth;
      // Smooth detector jitter; a big jump means a new scene, so restart from the raw value
      this.#smooth = prev && moved(raw, prev) < 0.05 * diag ? raw.map((p, i) => [p[0] * SMOOTH + prev[i][0] * (1 - SMOOTH), p[1] * SMOOTH + prev[i][1] * (1 - SMOOTH)]) : raw;
      const inst = prev && this.#lastT ? moved(this.#smooth, prev) / ((now - this.#lastT) / 1000) / diag : 0;
      const speed = this.#v = prev && this.#lastT ? 0.5 * this.#v + 0.5 * inst : 0; // averaged: one jittery sample (hand tremor, detector rounding) is not movement
      this.#lastT = now;
      if (!this.#anchor || moved(this.#smooth, this.#anchor) > ANCHOR_TOL * diag || speed > SPEED_MAX) {
        this.#resetHold(); this.#anchor = this.#smooth; this.#since = now;
      }
      if (++this.#samples > 1) { // the first frame of a hold is often an outlier (about 2x too sharp at stream start); as the remembered best it blocked capture for ~2 s
        this.#sharpPrev = this.#sharp;
        this.#sharp = this.#sharp == null ? sharp : 0.6 * this.#sharp + 0.4 * sharp;
        this.#sharpBest = Math.max(this.#sharp, this.#sharpBest * SHARP_DECAY);
      }
    } else if (++this.#miss > GRACE) { this.#smooth = null; this.#lastT = 0; this.#resetHold(); }

    const shown = this.#smooth && this.#miss <= GRACE ? this.#smooth : null; // keeps the outline through a missed detection or two
    if (this.#last && (this.#miss > GRACE || (shown && moved(shown, this.#last) > SAME_TOL * diag))) this.#last = null; // the page left or moved on: re-arm
    const same = !!this.#last;
    this.#poly.setAttribute('points', shown ? shown.map(p => p.join(',')).join(' ') : '');
    const auto = this.#root.querySelector('.autocap').checked;
    const elapsed = shown && this.#anchor ? now - this.#since : 0;
    const steady = elapsed >= HOLD_MS && this.#samples >= MIN_SAMPLES;
    const focused = this.#sharp != null && this.#sharpPrev != null && this.#sharp >= SHARP_NEAR * this.#sharpBest &&
      Math.abs(this.#sharp - this.#sharpPrev) <= SHARP_FLAT * Math.max(this.#sharp, 0.01);
    const ready = steady && (focused || elapsed >= FOCUS_TIMEOUT);
    this.#bar.value = auto && shown && !same ? Math.min(1, elapsed / HOLD_MS, this.#samples / MIN_SAMPLES) : 0;
    this.#hint.textContent = !shown ? 'Point the camera at a document on a contrasting surface.'
      : same ? 'Page saved. Remove it or move to the next page.'
      : !auto ? 'Document found. Press Capture.'
      : ready ? 'Capturing…' : steady ? 'Focusing…' : 'Document found. Hold steady…';
    if (shown && auto && ready && !same) this.#capture();
  }

  #capture() {
    if (!this.#running) return;
    const v = this.#vid, c = document.createElement('canvas');
    c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d').drawImage(v, 0, 0);
    const pts = this.#smooth && this.#miss <= GRACE ? this.#smooth : null; // video pixels, same space as the full-size frame
    this.#last = pts;
    this.stop();
    navigator.vibrate?.(40); // tiny tick on phones that support it
    this.#onCapture(c, pts);
  }
}
