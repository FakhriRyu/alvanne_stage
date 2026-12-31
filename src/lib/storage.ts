import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { CachedAudioEntry } from '../types/stage';

interface AlvvaneStageDB extends DBSchema {
  audioCache: {
    key: string;
    value: CachedAudioEntry;
  };
  prefs: {
    key: string;
    value: { key: string; value: unknown };
  };
}

const DB_NAME = 'alvvane-stage-db';
const DB_VERSION = 1;

let dbPromise: Promise<IDBPDatabase<AlvvaneStageDB>> | null = null;

function getDb(): Promise<IDBPDatabase<AlvvaneStageDB>> {
  if (!dbPromise) {
    dbPromise = openDB<AlvvaneStageDB>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('audioCache')) {
          db.createObjectStore('audioCache', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('prefs')) {
          db.createObjectStore('prefs', { keyPath: 'key' });
        }
      },
    });
  }
  return dbPromise;
}

export async function saveCachedAudio(entry: CachedAudioEntry): Promise<void> {
  try {
    const db = await getDb();
    await db.put('audioCache', { ...entry, id: 'latest-vo' });
  } catch (err) {
    console.warn('[Alvvane Storage] Failed to cache audio:', err);
  }
}

export async function loadCachedAudio(): Promise<CachedAudioEntry | null> {
  try {
    const db = await getDb();
    return (await db.get('audioCache', 'latest-vo')) ?? null;
  } catch (err) {
    console.warn('[Alvvane Storage] Failed to load cached audio:', err);
    return null;
  }
}

export async function clearCachedAudio(): Promise<void> {
  try {
    const db = await getDb();
    await db.delete('audioCache', 'latest-vo');
  } catch {
    // ignore
  }
}

export async function getPref<T>(key: string, fallback: T): Promise<T> {
  try {
    const db = await getDb();
    const row = await db.get('prefs', key);
    return row ? (row.value as T) : fallback;
  } catch {
    return fallback;
  }
}

export async function setPref(key: string, value: unknown): Promise<void> {
  try {
    const db = await getDb();
    await db.put('prefs', { key, value });
  } catch {
    // ignore
  }
}
