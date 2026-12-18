// Live camera: shows the stream, outlines the document as it is found, and captures
// only that area (the corners are handed to the editor so no second detection is needed).
const DET_SIDE = 480;      // frames are shrunk to this before detection
const INTERVAL = 140;      // ms between detections
const STEADY_FRAMES = 6;   // consecutive steady detections before auto-capture (~1s)
const STEADY_TOL = 0.01;   // max corner movement between detections, as a fraction of the frame diagonal

const sleep = ms => new Promise(r => setTimeout(r, ms));

export class Camera {
  #root; #scanner; #onCapture; #vid; #poly; #stage; #hint; #stream = null; #running = false; #pts = null; #steady = 0;

  /** root: the #camera section. onCapture(canvas, corners|null) is called once per capture. */
  constructor(root, scanner, onCapture) {
    this.#root = root; this.#scanner = scanner; this.#onCapture = onCapture;
    this.#vid = root.querySelector('video');
    this.#stage = root.querySelector('.camstage');
    this.#poly = root.querySelector('polygon');
    this.#hint = root.querySelector('.camhint');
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
    this.#running = true; this.#steady = 0; this.#pts = null;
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
      this.#update(found && found.map(p => [p[0] / k, p[1] / k]), Math.hypot(vw, vh));
      await sleep(Math.max(0, INTERVAL - (performance.now() - t0)));
    }
  }

  #update(pts, diag) {
    const prev = this.#pts;
    this.#steady = pts && prev && pts.every((p, i) => Math.hypot(p[0] - prev[i][0], p[1] - prev[i][1]) < STEADY_TOL * diag)
      ? this.#steady + 1 : 0;
    this.#pts = pts;
    this.#poly.setAttribute('points', pts ? pts.map(p => p.join(',')).join(' ') : '');
    const auto = this.#root.querySelector('.autocap').checked;
    this.#hint.textContent = !pts ? 'Point the camera at a document on a contrasting surface.'
      : auto ? (this.#steady >= STEADY_FRAMES ? 'Capturing…' : 'Document found. Hold steady…')
      : 'Document found. Press Capture.';
    if (pts && auto && this.#steady >= STEADY_FRAMES) this.#capture();
  }

  #capture() {
    if (!this.#running) return;
    const v = this.#vid, c = document.createElement('canvas');
    c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d').drawImage(v, 0, 0);
    const pts = this.#pts; // video pixels, same space as the full-size frame
    this.stop();
    this.#onCapture(c, pts);
  }
}
