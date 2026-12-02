// Cards may contain two full bundles. Keep them in IndexedDB rather than
// sharing the small Web Storage quota used by notes and UI preferences.
import type { AsyncCardStorage } from './qa-portable';

const databaseName = 'trace-blueprint-qa-cards';
const storeName = 'cards';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transact<T>(mode: IDBTransactionMode, command: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const database = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = database.transaction(storeName, mode);
      const request = command(tx.objectStore(storeName));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error ?? request.error ?? new Error('QA card storage transaction aborted.'));
    });
  } finally {
    database.close();
  }
}

function legacyValue(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

function legacyKeys(): string[] {
  try {
    return Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
      .filter((key): key is string => key !== null);
  } catch { return []; }
}

export const browserCardStorage: AsyncCardStorage = {
  async getItem(key) {
    const legacy = legacyValue(key);
    try {
      const value = await transact<unknown>('readonly', store => store.get(key));
      if (value === undefined) return legacy;
      if (typeof value !== 'string') throw new Error('Stored QA card is not text.');
      return value;
    } catch (error) {
      if (legacy !== null) return legacy;
      throw error;
    }
  },
  async setItem(key, value) {
    try {
      await transact('readwrite', store => store.put(value, key));
    } catch (error) {
      throw new Error('The browser could not store this QA card. Check that site storage is available and has free space.', { cause: error });
    }
  },
  async keys() {
    const legacy = legacyKeys();
    const keys = await transact('readonly', store => store.getAllKeys()).catch(error => {
      if (legacy.length) return [];
      throw error;
    });
    const result = new Set<string>(legacy);
    for (const key of keys) {
      if (typeof key === 'string') result.add(key);
    }
    return [...result];
  },
};
