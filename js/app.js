import { Scanner } from './scanner.js';
import { Editor } from './editor.js';
import { Camera } from './camera.js';
import { pagesToPdf } from './pdf.js';
import { loadPages, savePages } from './store.js';

const $ = s => document.querySelector(s);
const MAX_SIDE = 4000;
const scanner = new Scanner();
const out = $('#out');
let srcCanvas = null, filter = 'color', rot = 0;

/* ---------- small UI helpers ---------- */
const status = t => { $('#status').textContent = t; };
const busy = on => { $('#busy').hidden = !on; };
let toastTimer;
function fail(e, tip = 'Try another photo or adjust the corners.') {
  console.error(e);
  const t = $('#toast');
  t.textContent = `${e.message || e}. ${tip}`;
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
  if (!editor.valid) { // the result on screen is stale: don't let it be downloaded or added
    document.querySelectorAll('.dl, #addpage').forEach(b => { b.disabled = true; });
    status('The corners cross. Drag them back so the outline is a four-sided shape.'); return;
  }
  if (inflight) { dirty = true; return; }
  inflight = true; busy(true);
  try {
    do {
      dirty = false;
      const img = await scanner.crop(editor.points, filter, rot);
      if (!editor.valid) break; // the corners were crossed while this was being computed: it is stale
      out.width = img.width; out.height = img.height;
      out.getContext('2d').putImageData(img, 0, 0);
      if ($('#status').textContent.startsWith('The corners cross')) status('Selection updated.');
      $('#size').textContent = `${img.width} × ${img.height}px`;
      document.querySelectorAll('.dl, #addpage').forEach(b => { b.disabled = false; });
    } while (dirty);
  } catch (e) { fail(e); }
  inflight = false; busy(false);
}
// While a corner is dragged the result changes size on every move; freeze the result card so the page
// (and on phones, the editor under the finger) does not jump around.
const resultCard = out.closest('.card');
const editor = new Editor($('#stage'), {
  onStart: () => { resultCard.style.height = resultCard.offsetHeight + 'px'; resultCard.style.overflow = 'hidden'; },
  onMove: recrop,
  onCommit: async () => { await recrop(); resultCard.style.height = resultCard.style.overflow = ''; },
});

/* ---------- loading a photo ---------- */
async function load(source, corners = null) {
  $('#work').classList.toggle('result-first', !!corners); // corners: already found by the live camera
  try {
    status('Detecting edges…');
    $('#intake').hidden = true; $('#camera').hidden = true; $('#work').hidden = false;
    document.querySelectorAll('.dl, #addpage').forEach(b => { b.disabled = true; });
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
    const k2 = srcCanvas.width / bmp.width; // corners come in the camera frame's pixels; the photo may be downscaled
    const img = g.getImageData(0, 0, srcCanvas.width, srcCanvas.height);
    const found = corners ? (await scanner.load(img, false), corners.map(p => [p[0] * k2, p[1] * k2]))
                          : await scanner.load(img);
    editor.setImage(srcCanvas, found || [[0, 0], [srcCanvas.width, 0], [srcCanvas.width, srcCanvas.height], [0, srcCanvas.height]]);
    status(corners ? 'Cropped to the document. Not right? Adjust the corners.' : found ? 'Document found. Adjust the corners if needed.' : 'No document found. Drag the corners into place.');
    const o = await scanner.orient(editor.points).catch(() => null); // text page turned the wrong way? (Latin script; unsure = leave it)
    if (o && o.rot) { rot = o.rot; status('Turned the page upright. Wrong way? Use Rotate left or right.'); }
    else if (o && o.sideways) status('The page looks sideways. Use Rotate left or right.');
    await recrop();
    return true;
  } catch (e) { fail(e); busy(false); status('Something went wrong.'); return false; }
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

/* ---------- live camera ---------- */
const camera = new Camera($('#camera'), scanner, async (canvas, corners) => {
  const ok = await load(canvas, corners);           // crops to the document; the rest of the frame is ignored
  if (ok && corners && $('#keep').checked) {        // scanner mode: bank the page and go straight back to the camera
    await addPage();
    await openCamera(true);
  }
});
const closeCamera = () => { camera.stop(); $('#camera').hidden = true; $('#intake').hidden = false; status('Ready.'); };
async function openCamera(skipSame = false) {
  if (!navigator.mediaDevices?.getUserMedia) { $('#cam').click(); return; } // no live camera API: use the OS camera picker
  $('#intake').hidden = true; $('#work').hidden = true; $('#camera').hidden = false;
  status('Starting camera…');
  try { await camera.start(skipSame); if ($('#camera').hidden) camera.stop(); else status('Camera ready.'); } // closed while starting: release it
  catch (e) { if ($('#camera').hidden) return; closeCamera(); fail(new Error(e.name === 'NotAllowedError' ? 'Camera permission was denied' : 'Could not start the camera'), 'You can still use Choose photo.'); }
}
$('#camopen').onclick = () => openCamera();
$('#camclose').onclick = closeCamera;
addEventListener('pagehide', () => camera.stop());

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
const asPage = async () => ({ jpeg: new Uint8Array(await (await toBlob('image/jpeg', 0.92)).arrayBuffer()), w: out.width, h: out.height });

document.querySelectorAll('.dl').forEach(b => {
  b.onclick = async () => {
    const fmt = b.dataset.fmt;
    if (fmt === 'png') save(await toBlob('image/png'), 'png');
    else if (fmt === 'jpeg') save(await toBlob('image/jpeg', 0.92), 'jpg');
    else save(pagesToPdf([...pages, await asPage()]), 'pdf'); // added pages + the scan on screen
    status(`Saved as ${fmt === 'jpeg' ? 'JPG' : fmt.toUpperCase()}.`);
  };
});

/* ---------- multi-page: pages are stored as JPEG bytes + a small thumbnail ---------- */
const pages = [];
const persist = async () => { if (!await savePages(pages)) status('Could not save pages on this device; they will be lost on reload.'); };
function renderPages() {
  const n = pages.length;
  $('#pages').hidden = n === 0;
  $('#pcount').textContent = `${n} page${n === 1 ? '' : 's'}`;
  $('#pdflabel').textContent = n ? `PDF (${n + 1} pages)` : 'PDF';
  const list = $('#plist'); list.replaceChildren();
  pages.forEach((p, i) => {
    const li = document.createElement('li');
    const img = new Image(); img.src = p.thumb; img.alt = `Page ${i + 1}`;
    const acts = document.createElement('div'); acts.className = 'acts';
    const btn = (icon, label, fn, off) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn ghost icon'; b.setAttribute('aria-label', label); b.disabled = !!off; b.onclick = fn;
      b.innerHTML = `<svg class="ic" aria-hidden="true"><use href="#i-${icon}"/></svg>`;
      return b;
    };
    const num = document.createElement('span'); num.className = 'num'; num.textContent = i + 1;
    acts.append(btn('left', `Move page ${i + 1} earlier`, () => move(i, -1), i === 0), num,
                btn('right', `Move page ${i + 1} later`, () => move(i, 1), i === n - 1),
                btn('trash', `Remove page ${i + 1}`, () => remove(i)));
    li.append(img, acts); list.append(li);
  });
}
function move(i, d) { [pages[i], pages[i + d]] = [pages[i + d], pages[i]]; renderPages(); persist(); status(`Page moved to position ${i + d + 1}.`); }
function remove(i) {
  if (!confirm(`Remove page ${i + 1}?`)) return;
  pages.splice(i, 1); renderPages(); persist(); status('Page removed.');
}
async function addPage() {
  const t = document.createElement('canvas'); t.height = 224; t.width = Math.round(out.width * 224 / out.height);
  t.getContext('2d').drawImage(out, 0, 0, t.width, t.height);
  pages.push({ ...(await asPage()), thumb: t.toDataURL('image/jpeg', 0.7) });
  renderPages(); persist();
  $('#work').hidden = true; $('#intake').hidden = false;
  status(`Page ${pages.length} added. Scan another page or download the PDF.`);
}
$('#addpage').onclick = addPage;
$('#clear').onclick = () => {
  if (!confirm(`Remove all ${pages.length} pages? This cannot be undone.`)) return;
  pages.length = 0; renderPages(); persist(); status('Document cleared.');
};
$('#pdfall').onclick = () => {
  save(pagesToPdf(pages), 'pdf');
  status(`Saved ${pages.length}-page PDF.`);
};

loadPages().then(saved => {
  if (!saved.length) return;
  pages.push(...saved); renderPages();
  status(`Restored ${saved.length} saved page${saved.length === 1 ? '' : 's'}.`);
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
scanner.ready.then(() => { if (!pages.length) status('Ready.'); }).catch(e => { fail(e); status('Scanner engine failed to load.'); });

/* ---------- PWA: offline cache + install button ---------- */
if ('serviceWorker' in navigator) {
  const register = () => navigator.serviceWorker.register('sw.js').catch(e => console.warn('Offline mode unavailable:', e));
  // The page may already be fully loaded by the time this module runs, in which case 'load' never fires again.
  document.readyState === 'complete' ? register() : addEventListener('load', register);
}
let installEvent = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvent = e; $('#install').hidden = false; });
addEventListener('appinstalled', () => { installEvent = null; $('#install').hidden = true; status('Installed.'); });
$('#install').onclick = async () => {
  if (!installEvent) return;
  installEvent.prompt();
  await installEvent.userChoice;
  installEvent = null; $('#install').hidden = true;
};
