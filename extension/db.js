// Captures live in the extension's own IndexedDB, shared by the service worker
// and the result page. Nothing is uploaded anywhere.

const DB_NAME = 'tallshot';
const STORE = 'captures';
const KEEP = 15;

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const store = req.result.createObjectStore(STORE, { keyPath: 'id' });
      store.createIndex('createdAt', 'createdAt');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run(mode, fn) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const result = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(result && 'result' in result ? result.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export const saveCapture = (record) => run('readwrite', (s) => s.put(record));
export const getCapture = (id) => run('readonly', (s) => s.get(id));
export const deleteCapture = (id) => run('readwrite', (s) => s.delete(id));

// Keep only the newest KEEP captures so old screenshots don't pile up.
export async function pruneCaptures() {
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const req = tx.objectStore(STORE).index('createdAt').openCursor(null, 'prev');
      let seen = 0;
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        if (++seen > KEEP) cursor.delete();
        cursor.continue();
      };
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
