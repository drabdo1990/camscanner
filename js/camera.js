// Live camera: shows the stream, outlines the document as it is found, and captures
// only that area (the corners are handed to the app so the result is cropped to the document).
const DET_SIDE = 480;     // frames are shrunk to this before detection
const INTERVAL = 120;     // ms between detections
const STEADY_MS = 800;    // corners must stay put this long before auto-capture
const STEADY_TOL = 0.012; // allowed corner drift from where the hold started, as a fraction of the frame diagonal
const GRACE = 2;          // detections that may miss in a row (flicker) without breaking the hold

const sleep = ms => new Promise(r => setTimeout(r, ms));
// Largest distance any corner is from its counterpart
const moved = (a, b) => Math.max(...a.map((p, i) => Math.hypot(p[0] - b[i][0], p[1] - b[i][1])));

export class Camera {
  #root; #scanner; #onCapture; #vid; #poly; #stage; #hint; #bar;
  #stream = null; #running = false;
  #last = null;     // latest detected corners (video pixels)
  #anchor = null;   // corners where the current hold began
  #since = 0;       // when the hold began (ms)
  #miss = 0;        // consecutive detections without a document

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

  async start() {
    this.#stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false,
    });
    this.#vid.srcObject = this.#stream;
    await this.#vid.play();
    this.#layout();
    this.#running = true; this.#last = this.#anchor = null; this.#since = 0; this.#miss = 0;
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
      const vw = this.#vid.videoWidth, vh = this.#vid.videoHeight, k = Math.min(1, DET_SIDE / Math.max(vw, vh));
      c.width = Math.round(vw * k); c.height = Math.round(vh * k);
      g.drawImage(this.#vid, 0, 0, c.width, c.height);
      let found = null;
      try { found = await this.#scanner.frame(g.getImageData(0, 0, c.width, c.height)); } catch { /* skip this frame */ }
      if (!this.#running) break;
      this.#update(found && found.map(p => [p[0] / k, p[1] / k]), Math.hypot(vw, vh), performance.now());
      await sleep(Math.max(0, INTERVAL - (performance.now() - t0)));
    }
  }

  /** Hold logic: the hold restarts whenever any corner leaves a small zone around where it began. */
  #update(pts, diag, now) {
    if (pts) {
      this.#miss = 0; this.#last = pts;
      if (!this.#anchor || moved(pts, this.#anchor) > STEADY_TOL * diag) { this.#anchor = pts; this.#since = now; }
    } else if (++this.#miss > GRACE) { this.#last = this.#anchor = null; this.#since = 0; }

    const shown = this.#last; // keeps the outline through a missed detection or two
    this.#poly.setAttribute('points', shown ? shown.map(p => p.join(',')).join(' ') : '');
    const auto = this.#root.querySelector('.autocap').checked;
    const progress = shown && this.#anchor ? Math.min(1, (now - this.#since) / STEADY_MS) : 0;
    this.#bar.value = auto ? progress : 0;
    this.#hint.textContent = !shown ? 'Point the camera at a document on a contrasting surface.'
      : !auto ? 'Document found. Press Capture.'
      : progress >= 1 ? 'Capturing…' : 'Document found. Hold steady…';
    if (shown && auto && progress >= 1) this.#capture();
  }

  #capture() {
    if (!this.#running) return;
    const v = this.#vid, c = document.createElement('canvas');
    c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d').drawImage(v, 0, 0);
    const pts = this.#last; // video pixels, same space as the full-size frame
    this.stop();
    this.#onCapture(c, pts);
  }
}
