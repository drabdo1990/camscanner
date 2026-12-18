// Promise wrapper around the OpenCV worker. The only module that talks to it.
export class Scanner {
  #worker = new Worker(new URL('./worker.js', import.meta.url));
  #pending = new Map();
  #next = 0;
  ready;

  constructor() {
    this.ready = new Promise((resolve, reject) => this.#pending.set('ready', { resolve, reject }));
    this.#worker.onmessage = ({ data: m }) => {
      const key = m.type === 'ready' ? 'ready' : m.id;
      const p = this.#pending.get(key);
      if (!p) return;
      this.#pending.delete(key);
      m.error ? p.reject(new Error(m.error)) : p.resolve(m);
    };
    this.#worker.onerror = e => { // worker failed to start (e.g. opencv.js missing)
      for (const p of this.#pending.values()) p.reject(new Error(e.message || 'Worker failed'));
      this.#pending.clear();
    };
  }

  #call(msg, transfer) {
    return new Promise((resolve, reject) => {
      const id = ++this.#next;
      this.#pending.set(id, { resolve, reject });
      this.#worker.postMessage({ ...msg, id }, transfer);
    });
  }

  /** Send the photo; resolves to detected corners [tl,tr,br,bl] or null. detect=false only stores it. */
  async load(imageData, detect = true) {
    await this.ready;
    const { data, width, height } = imageData;
    return (await this.#call({ type: 'load', buf: data.buffer, w: width, h: height, detect }, [data.buffer])).pts;
  }

  /** Detect corners in one camera frame without keeping it. Resolves to { pts: [tl,tr,br,bl] | null, sharp }. */
  async frame(imageData) {
    await this.ready;
    const { data, width, height } = imageData;
    const { pts, sharp } = await this.#call({ type: 'frame', buf: data.buffer, w: width, h: height }, [data.buffer]);
    return { pts, sharp };
  }

  /** Which way up is the page inside these corners? Resolves { rot: 0..3 clockwise quarter turns | null if unsure, sideways, score }. */
  async orient(pts) {
    return this.#call({ type: 'orient', pts });
  }

  /** Warp the loaded photo. Resolves to ImageData. */
  async crop(pts, filter, rot) {
    const r = await this.#call({ type: 'crop', pts, filter, rot });
    return new ImageData(new Uint8ClampedArray(r.buf), r.w, r.h);
  }
}
