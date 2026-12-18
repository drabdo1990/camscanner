// Keeps the page list across reloads in IndexedDB (localStorage is too small for JPEGs).
// The whole list is one record: simple, and fine for tens of pages.
// shortcut: rewrites everything on each change, switch to one record per page for very long documents.
const open = () => new Promise((resolve, reject) => {
  const r = indexedDB.open('camscanner', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});

/** Resolves to the saved pages, or [] if nothing is saved or storage is unavailable. */
export async function loadPages() {
  try {
    const db = await open();
    return await new Promise((resolve, reject) => {
      const q = db.transaction('kv').objectStore('kv').get('pages');
      q.onsuccess = () => resolve(q.result || []);
      q.onerror = () => reject(q.error);
    }).finally(() => db.close());
  } catch { return []; }
}

/** Resolves true if saved, false if storage is blocked or full. */
export async function savePages(pages) {
  try {
    const db = await open();
    return await new Promise(resolve => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(pages, 'pages');
      tx.oncomplete = () => resolve(true);
      tx.onerror = tx.onabort = () => resolve(false);
    }).finally(() => db.close());
  } catch { return false; }
}
