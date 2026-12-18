import { Scanner } from './scanner.js';
import { Editor } from './editor.js';
import { jpegToPdf } from './pdf.js';

const $ = s => document.querySelector(s);
const MAX_SIDE = 4000;
const scanner = new Scanner();
const out = $('#out');
let srcCanvas = null, filter = 'color', rot = 0;

/* ---------- small UI helpers ---------- */
const status = t => { $('#status').textContent = t; };
const busy = on => { $('#busy').hidden = !on; };
let toastTimer;
function fail(e) {
  console.error(e);
  const t = $('#toast');
  t.textContent = `${e.message || e}. Try another photo or adjust the corners.`;
  t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 6000);
}

/* ---------- theme: light | dark | system (system follows the OS and updates live via CSS) ---------- */
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  document.querySelector(`input[name=theme][value=${t}]`).checked = true;
  try { localStorage.setItem('theme', t); } catch { /* storage blocked: choice just won't persist */ }
}
let saved = null; try { saved = localStorage.getItem('theme'); } catch { /* ignore */ }
applyTheme(['light', 'dark', 'system'].includes(saved) ? saved : 'system');
document.querySelectorAll('input[name=theme]').forEach(r => { r.onchange = () => applyTheme(r.value); });

/* ---------- live preview: coalesces bursts into at most one crop in flight ---------- */
let inflight = false, dirty = false;
async function recrop() {
  if (inflight) { dirty = true; return; }
  inflight = true; busy(true);
  try {
    do {
      dirty = false;
      const img = await scanner.crop(editor.points, filter, rot);
      out.width = img.width; out.height = img.height;
      out.getContext('2d').putImageData(img, 0, 0);
      $('#size').textContent = `${img.width} × ${img.height}px`;
      document.querySelectorAll('.dl').forEach(b => { b.disabled = false; });
    } while (dirty);
  } catch (e) { fail(e); }
  inflight = false; busy(false);
}
const editor = new Editor($('#stage'), { onMove: recrop, onCommit: recrop });

/* ---------- loading a photo ---------- */
async function load(source) {
  try {
    status('Detecting edges…');
    $('#intake').hidden = true; $('#work').hidden = false;
    document.querySelectorAll('.dl').forEach(b => { b.disabled = true; });
    busy(true);
    const bmp = source instanceof Blob
      ? await createImageBitmap(source, { imageOrientation: 'from-image' })
      : source;
    const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    srcCanvas = document.createElement('canvas');
    srcCanvas.width = Math.round(bmp.width * k); srcCanvas.height = Math.round(bmp.height * k);
    const g = srcCanvas.getContext('2d', { willReadFrequently: true });
    g.drawImage(bmp, 0, 0, srcCanvas.width, srcCanvas.height);
    rot = 0;
    const found = await scanner.load(g.getImageData(0, 0, srcCanvas.width, srcCanvas.height));
    editor.setImage(srcCanvas, found || [[0, 0], [srcCanvas.width, 0], [srcCanvas.width, srcCanvas.height], [0, srcCanvas.height]]);
    status(found ? 'Document found. Adjust the corners if needed.' : 'No document found. Drag the corners into place.');
    await recrop();
  } catch (e) { fail(e); busy(false); status('Something went wrong.'); }
}

/* Detect again on the original photo, without reloading it */
$('#detect').onclick = async () => {
  try {
    busy(true);
    const g = srcCanvas.getContext('2d');
    const found = await scanner.load(g.getImageData(0, 0, srcCanvas.width, srcCanvas.height));
    if (found) { editor.setPoints(found); status('Corners reset to the detected document.'); }
    else status('No document found in this photo.');
    await recrop();
  } catch (e) { fail(e); busy(false); }
};
$('#full').onclick = () => { editor.fullImage(); recrop(); status('Selection set to the whole photo.'); };
$('#new').onclick = () => { $('#work').hidden = true; $('#intake').hidden = false; status('Ready.'); };

/* ---------- inputs: pick, camera, drop, paste, sample ---------- */
for (const id of ['#file', '#cam']) {
  $(id).onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) load(f); };
}
$('#sample').onclick = () => load(makeSample());
const imageFrom = list => [...(list || [])].find(f => f.type.startsWith('image/'));
addEventListener('dragover', e => { e.preventDefault(); $('#intake').classList.add('over'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) $('#intake').classList.remove('over'); });
addEventListener('drop', e => { e.preventDefault(); $('#intake').classList.remove('over'); const f = imageFrom(e.dataTransfer.files); if (f) load(f); });
addEventListener('paste', e => { const f = imageFrom(e.clipboardData.files); if (f) load(f); });

/* ---------- result options ---------- */
document.querySelectorAll('input[name=filter]').forEach(r => { r.onchange = () => { filter = r.value; recrop(); }; });
$('#rl').onclick = () => { rot = (rot + 3) % 4; recrop(); };
$('#rr').onclick = () => { rot = (rot + 1) % 4; recrop(); };

function save(blob, ext) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = `scan.${ext}`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const toBlob = (type, q) => new Promise(res => out.toBlob(res, type, q));
document.querySelectorAll('.dl').forEach(b => {
  b.onclick = async () => {
    const fmt = b.dataset.fmt;
    if (fmt === 'png') save(await toBlob('image/png'), 'png');
    else if (fmt === 'jpeg') save(await toBlob('image/jpeg', 0.92), 'jpg');
    else save(jpegToPdf(new Uint8Array(await (await toBlob('image/jpeg', 0.92)).arrayBuffer()), out.width, out.height), 'pdf');
    status(`Saved as ${fmt === 'jpeg' ? 'JPG' : fmt.toUpperCase()}.`);
  };
});

/* ---------- demo photo: a skewed page on a desk ---------- */
function makeSample() {
  const c = document.createElement('canvas'); c.width = 1000; c.height = 750;
  const g = c.getContext('2d');
  g.fillStyle = '#6b4a2f'; g.fillRect(0, 0, 1000, 750);
  const q = [[170, 90], [830, 150], [900, 640], [110, 600]];
  g.save(); g.shadowColor = 'rgba(0,0,0,.6)'; g.shadowBlur = 25; g.shadowOffsetX = 10; g.shadowOffsetY = 12;
  g.beginPath(); q.forEach((p, i) => i ? g.lineTo(...p) : g.moveTo(...p)); g.closePath();
  g.fillStyle = '#f4f1ea'; g.fill(); g.restore();
  g.strokeStyle = '#555'; g.lineWidth = 6; g.lineCap = 'round';
  const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  for (let i = 0; i < 11; i++) {
    const t = 0.12 + i * 0.075, l = lerp(q[0], q[3], t), r = lerp(q[1], q[2], t);
    g.beginPath(); g.moveTo(...lerp(l, r, 0.08)); g.lineTo(...lerp(l, r, i % 4 === 3 ? 0.55 : 0.9)); g.stroke();
  }
  return c;
}

/* ---------- engine readiness ---------- */
scanner.ready.then(() => status('Ready.')).catch(e => { fail(e); status('Scanner engine failed to load.'); });
