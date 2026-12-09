import { newLedger } from './ledger.mjs';

const db = new Promise((resolve, reject) => {
  const open = indexedDB.open('finance-tracker', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('ledger');
  open.onsuccess = () => resolve(open.result);
  open.onerror = () => reject(open.error);
});

// IndexedDB serializes concurrent writers, including those in other tabs.
export async function accessLedger(change) {
  const database = await db;
  return new Promise((resolve, reject) => {
    const tx = database.transaction(
      'ledger',
      change ? 'readwrite' : 'readonly',
    );
    const store = tx.objectStore('ledger');
    const request = store.get('state');
    let state, failure;
    request.onsuccess = () => {
      state = request.result ?? newLedger();
      if (!change) return;
      try {
        change(state);
        state.revision = (state.revision ?? 0) + 1;
        store.put(state, 'state');
      } catch (error) {
        failure = error;
        tx.abort();
      }
    };
    tx.oncomplete = () => resolve(state);
    tx.onabort = () =>
      reject(
        failure ||
          tx.error ||
          Error('Не удалось сохранить данные на устройстве.'),
      );
    tx.onerror = () => reject(tx.error || request.error);
  });
}
