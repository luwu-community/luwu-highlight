// Persisted exact paint cache (N5) in IndexedDB, keyed by identity + text hash.
// The record carries the identity and the full text, and a read is used only if
// both match exactly. Reads never block first paint: the page takes a hit only
// if it arrives before the engine's first batch. A labelled cached row (A11):
// hit counter here, disable switch in features + the cache knob.
import { textHash, type SeedData } from "./seed";

export const CACHE_DB = "luwu-highlight-paint";
export const CACHE_STORE = "paint";
const CACHE_VERSION = 2;
/** Records kept; the oldest by save time are evicted past this (texts can be large). */
export const CACHE_MAX_RECORDS = 8;

export interface CacheRecord extends SeedData { readonly text: string; readonly savedAt: number }
/** As stored: the spans as a Blob, which the browser writes without serializing them on the page thread, or as an array where Blobs are refused. */
export interface StoredRecord extends Omit<CacheRecord, "pairs"> { readonly pairs: Blob | Uint32Array }

export interface CacheStats {
  hits: number;
  misses: number;
  staleIdentity: number;
  staleText: number;
  late: number;
  writes: number;
  errors: number;
}
export const newCacheStats = (): CacheStats => ({ hits: 0, misses: 0, staleIdentity: 0, staleText: 0, late: 0, writes: 0, errors: 0 });

export const cacheKey = (identity: string, text: string, hash = textHash(text)): string => `${identity}\u0000${hash}`;

/** Opens (and creates) the database; null if IndexedDB is unavailable or blocked. */
export function openCacheDb(): Promise<IDBDatabase | null> {
  return new Promise(resolve => {
    try {
      const request = indexedDB.open(CACHE_DB, CACHE_VERSION);
      // The cache is disposable: any older layout is dropped, not migrated.
      request.onupgradeneeded = () => {
        const db = request.result;
        if (db.objectStoreNames.contains(CACHE_STORE)) db.deleteObjectStore(CACHE_STORE);
        db.createObjectStore(CACHE_STORE).createIndex("savedAt", "savedAt");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = request.onblocked = () => resolve(null);
    } catch { resolve(null); }
  });
}

/** Resolves to a record whose identity and text match exactly, or null. */
export async function readCache(db: Promise<IDBDatabase | null>, identity: string, text: string, stats: CacheStats): Promise<CacheRecord | null> {
  const handle = await db;
  if (handle === null) { stats.errors++; return null; }
  const record = await new Promise<StoredRecord | undefined>(resolve => {
    try {
      const request = handle.transaction(CACHE_STORE, "readonly").objectStore(CACHE_STORE).get(cacheKey(identity, text));
      request.onsuccess = () => resolve(request.result as StoredRecord | undefined);
      request.onerror = () => resolve(undefined);
    } catch { resolve(undefined); }
  });
  if (record === undefined) { stats.misses++; return null; }
  if (record.identity !== identity) { stats.staleIdentity++; return null; }
  if (record.text !== text) { stats.staleText++; return null; }
  try { return { ...record, pairs: record.pairs instanceof Blob ? new Uint32Array(await record.pairs.arrayBuffer()) : record.pairs }; }
  catch { stats.errors++; return null; }
}

// WebKit's ephemeral sessions refuse a Blob inside a record; after one refusal the spans are stored as an array.
let blobRefused = false;

/** `hash`: the record text's textHash, when the caller already has it. */
export async function writeCache(db: Promise<IDBDatabase | null>, record: CacheRecord & { readonly pairs: Uint32Array<ArrayBuffer> }, stats: CacheStats, hash?: string): Promise<void> {
  const handle = await db;
  if (handle === null) return;
  const key = cacheKey(record.identity, record.text, hash);
  if (!blobRefused) {
    if (await putRecord(handle, { ...record, pairs: new Blob([record.pairs]) }, key)) { stats.writes++; return; }
    blobRefused = true;
  }
  if (await putRecord(handle, record, key)) stats.writes++; else stats.errors++;
}

/** One record, then the oldest past CACHE_MAX_RECORDS evicted; resolves true when the transaction completes. */
function putRecord(handle: IDBDatabase, value: StoredRecord, key: string): Promise<boolean> {
  return new Promise(resolve => {
    try {
      const tx = handle.transaction(CACHE_STORE, "readwrite");
      const store = tx.objectStore(CACHE_STORE);
      store.put(value, key);
      const count = store.count();
      count.onsuccess = () => {
        let excess = count.result - CACHE_MAX_RECORDS;
        if (excess <= 0) return;
        // Oldest first, keys only: the texts are never loaded to evict them.
        const cursor = store.index("savedAt").openKeyCursor();
        cursor.onsuccess = () => {
          const c = cursor.result;
          if (c === null || excess-- <= 0) return;
          store.delete(c.primaryKey);
          c.continue();
        };
      };
      tx.oncomplete = () => resolve(true);
      tx.onerror = tx.onabort = () => resolve(false);
    } catch { resolve(false); }
  });
}
