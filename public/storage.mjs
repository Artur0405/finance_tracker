import { makeId, newLedger, runDue } from './ledger.mjs';

const { account } = JSON.parse(localStorage.getItem('tracker-session'));
const legacyOwner = localStorage.getItem('tracker-local-owner');
if (!legacyOwner) localStorage.setItem('tracker-local-owner', account);
const namespace =
  !legacyOwner || legacyOwner === account
    ? 'finance-tracker'
    : 'finance-tracker-' + account;
export const profileStorageKey = namespace + '-profile';

const db = new Promise((resolve, reject) => {
  const open = indexedDB.open(namespace, 1);
  open.onupgradeneeded = () => open.result.createObjectStore('ledger');
  open.onsuccess = () => resolve(open.result);
  open.onerror = () => reject(open.error);
});

const personal = { id: 'state', name: 'Личный' };
export const profileId =
  new URLSearchParams(location.search).get('profile') ||
  localStorage.getItem(profileStorageKey) ||
  personal.id;

async function record(key, write, action) {
  const database = await db;
  return new Promise((resolve, reject) => {
    const tx = database.transaction('ledger', write ? 'readwrite' : 'readonly');
    const store = tx.objectStore('ledger');
    const req = store.get(key);
    let result, failure;
    req.onsuccess = () => {
      try {
        result = action(req.result, store);
      } catch (error) {
        failure = error;
        tx.abort();
      }
    };
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(failure || tx.error);
  });
}

export function profiles() {
  return record('profiles', false, (list) => list || [personal]);
}
export function createProfile(name, ledger = newLedger()) {
  name = name.trim();
  if (!name || name.length > 80)
    throw Error('Введите имя профиля до 80 символов.');
  return record('profiles', true, (list = [personal], store) => {
    if (list.some((p) => p.name.toLowerCase() === name.toLowerCase()))
      throw Error('Такое имя уже используется.');
    const id = 'profile-' + makeId();
    store.put([...list, { id, name }], 'profiles');
    store.put(ledger, id);
    return id;
  });
}
export function accessLedger(change, target = profileId) {
  return record(target, true, (state, store) => {
    if (
      target !== 'state' &&
      (!/^profile-[a-f0-9]{32}$/.test(target) || !state)
    )
      throw Error('Профиль не найден.');
    state ??= newLedger();
    state.schedules ??= [];
    const now = new Date();
    const local = new Date(+now - now.getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16)
      .replace('T', ' ');
    const due = runDue(state, local);
    if (change) {
      change(state);
      runDue(state, local);
    }
    if (due || change) {
      state.revision = (state.revision || 0) + 1;
      store.put(state, target);
    }
    return state;
  });
}

export function importDevice() {
  return record('batch-device', true, (id, store) => {
    if (id) return id;
    const created = makeId();
    store.put(created, 'batch-device');
    return created;
  });
}
