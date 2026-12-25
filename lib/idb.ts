/** The answer of an IndexedDB request. */
export function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Resolves when a write is on disk; rejects when the transaction aborts (a quota error among others). */
export function transactionDone(tx: IDBTransaction): Promise<void> {
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new DOMException('The transaction was aborted', 'AbortError'));
    tx.onerror = () => reject(tx.error ?? new DOMException('The transaction failed', 'UnknownError'));
  });
  // Whoever waits on a request of the transaction hears of the failure first.
  done.catch(() => undefined);
  return done;
}

/** Runs `run` with the database `open` gives, and closes it after. */
export async function withDb<T>(open: () => Promise<IDBDatabase>, run: (db: IDBDatabase) => Promise<T>): Promise<T> {
  const db = await open();
  try {
    return await run(db);
  } finally {
    db.close();
  }
}
