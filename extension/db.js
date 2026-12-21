// Captures live in the extension's own IndexedDB, shared by the service worker
// and the extension pages. Nothing is uploaded anywhere. Captures stay until
// you delete them (from the result tab or the All screenshots page).

// Named for the app's old name, Tallshot. Never rename it: a new name would
// start an empty library and hide every saved screenshot.
const DB_NAME = 'tallshot';
const STORE = 'captures';

// Version 2 adds the edits store: crop and annotations, kept apart from the
// images so that saving an edit never rewrites megabytes of image data.
const EDITS = 'edits';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' }).createIndex('createdAt', 'createdAt');
      }
      if (!db.objectStoreNames.contains(EDITS)) db.createObjectStore(EDITS);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run(mode, fn, stores = STORE) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      const req = fn(Array.isArray(stores) ? tx : tx.objectStore(stores));
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
    });
  } finally {
    db.close();
  }
}

export const saveCapture = (record) => run('readwrite', (s) => s.put(record));

// A capture with its edits (crop and annotations) attached as .edits.
export async function getCapture(id) {
  let record, edits;
  await run('readonly', (tx) => {
    tx.objectStore(STORE).get(id).onsuccess = (e) => (record = e.target.result);
    tx.objectStore(EDITS).get(id).onsuccess = (e) => (edits = e.target.result);
  }, [STORE, EDITS]);
  if (record && edits) record.edits = edits;
  return record;
}

// Tells open pages about new edits ({ id, edits, from }) and deleted captures
// ({ id, deleted }), so none of them exports or saves an outdated version.
export const editsChannel = new BroadcastChannel('seize-the-page-edits');

// Saves only while the capture still exists, so a late save can't leave
// edits behind after a delete.
export async function saveEdits(id, edits, from) {
  await run('readwrite', (tx) => {
    tx.objectStore(STORE).getKey(id).onsuccess = (e) => {
      if (e.target.result !== undefined) tx.objectStore(EDITS).put(edits, id);
    };
  }, [STORE, EDITS]);
  editsChannel.postMessage({ id, edits, from });
}

export async function deleteCapture(id) {
  await run('readwrite', (tx) => {
    tx.objectStore(STORE).delete(id);
    tx.objectStore(EDITS).delete(id);
  }, [STORE, EDITS]);
  editsChannel.postMessage({ id, deleted: true });
}

// Newest first, each with its edits attached.
export async function listCaptures() {
  let all = [];
  const edits = new Map();
  await run('readonly', (tx) => {
    tx.objectStore(STORE).index('createdAt').getAll().onsuccess = (e) => (all = e.target.result || []);
    const cur = tx.objectStore(EDITS).openCursor();
    cur.onsuccess = () => {
      const c = cur.result;
      if (!c) return;
      edits.set(c.key, c.value);
      c.continue();
    };
  }, [STORE, EDITS]);
  for (const r of all) {
    if (edits.has(r.id)) r.edits = edits.get(r.id);
    edits.delete(r.id);
  }
  // Edits whose capture is gone (0.5.0 could leave some): remove them.
  if (edits.size) await run('readwrite', (s) => void [...edits.keys()].forEach((id) => s.delete(id)), EDITS);
  return all.reverse();
}
