// Corner editor: image canvas + SVG outline + 4 focusable handles + magnifier.
// Handles are real <button>s: 44px hit areas, keyboard (arrows / Shift = coarse), screen-reader labels.
const MAG = 120, ZOOM = 3;

export class Editor {
  #stage; #img; #poly; #mag; #handles; #src = null; #scale = 1; #pts = []; #drag = -1; #onMove; #onCommit; #timer;

  constructor(stage, { onMove, onCommit }) {
    this.#stage = stage;
    this.#img = stage.querySelector('.img');
    this.#poly = stage.querySelector('polygon');
    this.#mag = stage.querySelector('.mag');
    this.#handles = [...stage.querySelectorAll('.handle')];
    this.#onMove = onMove; this.#onCommit = onCommit;

    this.#handles.forEach((h, i) => {
      h.addEventListener('pointerdown', e => { h.setPointerCapture(e.pointerId); this.#drag = i; this.#paintMag(); e.preventDefault(); });
      h.addEventListener('pointermove', e => {
        if (this.#drag !== i) return;
        const r = this.#stage.getBoundingClientRect();
        this.#set(i, (e.clientX - r.left) / this.#scale, (e.clientY - r.top) / this.#scale);
      });
      const end = () => { if (this.#drag !== i) return; this.#drag = -1; this.#mag.hidden = true; this.#onCommit(); };
      h.addEventListener('pointerup', end); h.addEventListener('pointercancel', end);
      h.addEventListener('keydown', e => {
        const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (!d) return;
        e.preventDefault();
        const step = (e.shiftKey ? 12 : 2) / this.#scale;
        this.#set(i, this.#pts[i][0] + d[0] * step, this.#pts[i][1] + d[1] * step);
        clearTimeout(this.#timer); this.#timer = setTimeout(this.#onCommit, 250);
      });
    });
    new ResizeObserver(() => this.#src && this.#layout()).observe(stage.parentElement);
  }

  get points() { return this.#pts.map(p => [...p]); }

  setImage(canvas, pts) {
    this.#src = canvas;
    this.#pts = pts.map(p => [...p]);
    this.#layout();
  }

  fullImage() { this.setPoints([[0, 0], [this.#src.width, 0], [this.#src.width, this.#src.height], [0, this.#src.height]]); }
  setPoints(pts) { this.#pts = pts.map(p => [...p]); this.#render(); }

  #layout() {
    const box = this.#stage.parentElement.clientWidth;
    this.#scale = Math.min(box / this.#src.width, (innerHeight * 0.6) / this.#src.height);
    const w = Math.round(this.#src.width * this.#scale), h = Math.round(this.#src.height * this.#scale);
    this.#img.width = w; this.#img.height = h;
    this.#stage.style.width = w + 'px'; this.#stage.style.height = h + 'px';
    this.#stage.querySelector('svg').setAttribute('viewBox', `0 0 ${w} ${h}`);
    this.#img.getContext('2d').drawImage(this.#src, 0, 0, w, h);
    this.#render();
  }

  #set(i, x, y) {
    this.#pts[i] = [Math.min(Math.max(x, 0), this.#src.width), Math.min(Math.max(y, 0), this.#src.height)];
    this.#render();
    if (this.#drag === i) this.#paintMag();
    this.#onMove();
  }

  #render() {
    const s = this.#scale;
    this.#poly.setAttribute('points', this.#pts.map(p => `${p[0] * s},${p[1] * s}`).join(' '));
    this.#handles.forEach((h, i) => { h.style.transform = `translate(${this.#pts[i][0] * s}px,${this.#pts[i][1] * s}px)`; });
  }

  #paintMag() { // above the finger; flips below near the top edge
    const [px, py] = this.#pts[this.#drag], s = this.#scale;
    const x = px * s, y = py * s;
    const top = y - MAG - 48 >= 0 ? y - MAG - 48 : y + 48;
    const left = Math.min(Math.max(x - MAG / 2, 0), this.#stage.clientWidth - MAG);
    Object.assign(this.#mag.style, { left: left + 'px', top: top + 'px' });
    this.#mag.hidden = false;
    const win = MAG / ZOOM / s, g = this.#mag.getContext('2d');
    g.fillStyle = '#000'; g.fillRect(0, 0, MAG, MAG);
    g.drawImage(this.#src, px - win / 2, py - win / 2, win, win, 0, 0, MAG, MAG);
    g.strokeStyle = '#f43f5e'; g.lineWidth = 1.5; g.beginPath();
    g.moveTo(MAG / 2 - 9, MAG / 2); g.lineTo(MAG / 2 + 9, MAG / 2);
    g.moveTo(MAG / 2, MAG / 2 - 9); g.lineTo(MAG / 2, MAG / 2 + 9); g.stroke();
  }
}
