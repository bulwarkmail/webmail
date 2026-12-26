/**
 * Something one page leaves in sessionStorage for the next one, which takes it
 * once. After five minutes it is no longer what the user is waiting for.
 */
const PENDING_TTL_MS = 5 * 60 * 1000;

export function savePending<T>(key: string, value: T): void {
  try {
    sessionStorage.setItem(key, JSON.stringify({ ...value, createdAt: Date.now() }));
  } catch {
    // Storage can be unavailable in hardened/private browser modes.
  }
}

function isFresh(parsed: { createdAt?: unknown }): boolean {
  return typeof parsed.createdAt === 'number' && Date.now() - parsed.createdAt <= PENDING_TTL_MS;
}

export function consumePending<T>(key: string, validate: (value: unknown) => value is T): T | null {
  try {
    const raw = sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isFresh(parsed as object) && validate(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function hasPending<T>(key: string, validate: (value: unknown) => value is T): boolean {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return false;
    const parsed: unknown = JSON.parse(raw);
    if (!isFresh(parsed as object)) {
      sessionStorage.removeItem(key);
      return false;
    }
    return validate(parsed);
  } catch {
    return false;
  }
}
