/** The browser's lock manager; null where there is none (a plain http address, an embedded webview). */
export function webLocks(): LockManager | null {
  const locks = typeof navigator !== 'undefined' ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
  return locks && typeof locks.request === 'function' ? locks : null;
}
