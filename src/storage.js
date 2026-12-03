import { initialState } from './engine.js';

export function openStore(indexedDB = globalThis.indexedDB, databaseName = 'trading-brain-v31') {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('state');
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Archivio in uso da una scheda da aggiornare'));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve({
        read: () => transact(db),
        update: change => transact(db, change)
      });
    };
  });
}
function transact(db, change) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('state', change ? 'readwrite' : 'readonly');
    const storage = tx.objectStore('state');
    const request = storage.get('core');
    let state, failure;
    request.onsuccess = () => {
      try {
        state = request.result ?? initialState();
        if (change) {
          change(state);
          storage.put(state, 'core');
        }
      } catch (error) {
        failure = error;
        tx.abort();
      }
    };
    tx.oncomplete = () => resolve(state);
    tx.onabort = () => reject(failure ?? tx.error ?? new Error('Transazione annullata'));
  });
}
