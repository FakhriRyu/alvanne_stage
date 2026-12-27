import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { CachedAudioEntry, RepoRecord } from '../types/stage';

interface AlvvaneStageDB extends DBSchema {
  repos: {
    key: string;
    value: RepoRecord;
    indexes: { 'by-updated': number };
  };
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
        if (!db.objectStoreNames.contains('repos')) {
          const store = db.createObjectStore('repos', { keyPath: 'id' });
          store.createIndex('by-updated', 'updatedAt');
        }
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

export async function saveRepoRecord(record: RepoRecord): Promise<void> {
  try {
    const db = await getDb();
    await db.put('repos', record);
  } catch (err) {
    console.warn('[Alvvane Storage] Failed to save repo:', err);
  }
}

export async function listRepoRecords(): Promise<RepoRecord[]> {
  try {
    const db = await getDb();
    const all = await db.getAllFromIndex('repos', 'by-updated');
    return all.reverse().slice(0, 12);
  } catch (err) {
    console.warn('[Alvvane Storage] Failed to list repos:', err);
    return [];
  }
}

export async function deleteRepoRecord(id: string): Promise<void> {
  try {
    const db = await getDb();
    await db.delete('repos', id);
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
