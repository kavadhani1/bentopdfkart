// Lightweight IndexedDB autosave helper for BentoPDF sessions.
// Includes SHA-256 bit-flip integrity verification and PDF structure checks.
// Gracefully no-ops if IndexedDB is unavailable (e.g. restricted private contexts).

const DB_NAME = 'bentopdf-autosave';
const DB_VERSION = 1;
const STORE_NAME = 'sessions';

export interface AutosaveRecord<T = unknown> {
  key: string;
  updatedAt: number;
  payload: T;
}

function isArrayBufferInstance(value: unknown): value is ArrayBuffer {
  return (
    value instanceof ArrayBuffer ||
    Object.prototype.toString.call(value) === '[object ArrayBuffer]'
  );
}

function bytesContainAscii(
  bytes: Uint8Array,
  start: number,
  end: number,
  ascii: string
): boolean {
  const limit = end - ascii.length;
  for (let i = start; i <= limit; i++) {
    let match = true;
    for (let j = 0; j < ascii.length; j++) {
      if (bytes[i + j] !== ascii.charCodeAt(j)) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
}

export async function computeBufferSha256(buffer: ArrayBuffer): Promise<string> {
  const subtle =
    typeof globalThis !== 'undefined' ? globalThis.crypto?.subtle : undefined;
  if (!subtle || !isArrayBufferInstance(buffer)) {
    return '';
  }
  // Copy into a standard current-realm Uint8Array so cross-realm ArrayBuffers digest cleanly
  const digest = await subtle.digest('SHA-256', new Uint8Array(buffer));
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Verifies a buffer looks like a complete, non-truncated PDF (%PDF- header & %%EOF trailer)
 * before storing or restoring it.
 */
export function isValidPdfBuffer(
  buffer: ArrayBuffer | null | undefined
): boolean {
  if (!isArrayBufferInstance(buffer) || buffer.byteLength < 16) {
    return false;
  }
  const bytes = new Uint8Array(buffer);
  const headEnd = Math.min(1024, bytes.length);
  if (!bytesContainAscii(bytes, 0, headEnd, '%PDF-')) {
    return false;
  }

  const tailStart = Math.max(0, bytes.length - 2048);
  return bytesContainAscii(bytes, tailStart, bytes.length, '%%EOF');
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (db: IDBDatabase | null) => {
      if (settled) return;
      settled = true;
      resolve(db);
    };

    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);

      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'key' });
        }
      };

      req.onsuccess = () => finish(req.result);
      req.onerror = () => {
        console.warn('Autosave IndexedDB open failed:', req.error);
        finish(null);
      };
      req.onblocked = () => {
        console.warn('Autosave IndexedDB open blocked by another tab');
        finish(null);
      };
    } catch (err) {
      console.warn('Autosave IndexedDB unavailable:', err);
      finish(null);
    }
  });
}

export async function saveAutosave<T>(
  key: string,
  payload: T
): Promise<boolean> {
  const db = await openDb();
  if (!db) return false;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      try {
        db.close();
      } catch {
        // Ignore close errors
      }
      resolve(ok);
    };

    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const record: AutosaveRecord<T> = {
        key,
        updatedAt: Date.now(),
        payload,
      };
      store.put(record);
      tx.oncomplete = () => finish(true);
      tx.onerror = () => {
        console.warn('Autosave write failed:', tx.error);
        finish(false);
      };
      tx.onabort = () => {
        console.warn('Autosave write aborted:', tx.error);
        finish(false);
      };
    } catch (err) {
      console.warn('Autosave transaction failed:', err);
      finish(false);
    }
  });
}

export async function loadAutosave<T>(
  key: string
): Promise<AutosaveRecord<T> | null> {
  const db = await openDb();
  if (!db) return null;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (val: AutosaveRecord<T> | null) => {
      if (settled) return;
      settled = true;
      try {
        db.close();
      } catch {
        // Ignore close errors
      }
      resolve(val);
    };

    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () =>
        finish((req.result as AutosaveRecord<T> | undefined) ?? null);
      req.onerror = () => {
        console.warn('Autosave read failed:', req.error);
        finish(null);
      };
      tx.onabort = () => finish(null);
    } catch (err) {
      console.warn('Autosave read transaction failed:', err);
      finish(null);
    }
  });
}

export async function clearAutosave(key: string): Promise<void> {
  const db = await openDb();
  if (!db) return;

  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      try {
        db.close();
      } catch {
        // Ignore close errors
      }
      resolve();
    };

    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.delete(key);
      tx.oncomplete = finish;
      tx.onerror = finish;
      tx.onabort = finish;
    } catch {
      finish();
    }
  });
}

export function formatRelativeTime(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}
