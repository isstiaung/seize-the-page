// Captures live in the extension's own IndexedDB, shared by the service worker
// and the extension pages. Nothing is uploaded anywhere. Captures stay until
// you delete them (from the result tab or the All screenshots page).

// Named for the app's old name, Tallshot. Never rename it: a new name would
// start an empty library and hide every saved screenshot.
const DB_NAME = 'tallshot';
const STORE = 'captures';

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
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
    });
  } finally {
    db.close();
  }
}

export const saveCapture = (record) => run('readwrite', (s) => s.put(record));
export const getCapture = (id) => run('readonly', (s) => s.get(id));
export const deleteCapture = (id) => run('readwrite', (s) => s.delete(id));

// Newest first.
export async function listCaptures() {
  const all = await run('readonly', (s) => s.index('createdAt').getAll());
  return (all || []).reverse();
}
