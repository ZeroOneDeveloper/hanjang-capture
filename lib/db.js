// IndexedDB storage shared by the service worker, popup and editor.
// "captures" holds small metadata (+ thumbnail, edits); "frames" holds the raw screenshots.

const DB_NAME = 'hanjang';
const VERSION = 1;
let dbPromise = null;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('captures')) db.createObjectStore('captures', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('frames')) db.createObjectStore('frames', { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

const finished = (tx) =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });

const result = (req) =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

export async function saveCapture(meta, blobs) {
  const db = await open();
  const tx = db.transaction(['captures', 'frames'], 'readwrite');
  tx.objectStore('captures').put(meta);
  tx.objectStore('frames').put({ id: meta.id, blobs });
  await finished(tx);
}

export async function getCapture(id) {
  const db = await open();
  return result(db.transaction('captures').objectStore('captures').get(id));
}

export async function getFrames(id) {
  const db = await open();
  const rec = await result(db.transaction('frames').objectStore('frames').get(id));
  return rec ? rec.blobs : null;
}

export async function updateCapture(id, patch) {
  const db = await open();
  const tx = db.transaction('captures', 'readwrite');
  const store = tx.objectStore('captures');
  const req = store.get(id);
  req.onsuccess = () => {
    if (req.result) store.put({ ...req.result, ...patch });
  };
  await finished(tx);
}

export async function listCaptures() {
  const db = await open();
  const all = await result(db.transaction('captures').objectStore('captures').getAll());
  return all.sort((a, b) => b.createdAt - a.createdAt);
}

export async function deleteCapture(id) {
  const db = await open();
  const tx = db.transaction(['captures', 'frames'], 'readwrite');
  tx.objectStore('captures').delete(id);
  tx.objectStore('frames').delete(id);
  await finished(tx);
}

export async function clearCaptures() {
  const db = await open();
  const tx = db.transaction(['captures', 'frames'], 'readwrite');
  tx.objectStore('captures').clear();
  tx.objectStore('frames').clear();
  await finished(tx);
}

export async function pruneCaptures(keep) {
  const all = await listCaptures();
  for (const rec of all.slice(keep)) await deleteCapture(rec.id);
}
