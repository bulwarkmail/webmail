import { readStoredJson } from '@/lib/stored-record';

/**
 * The signed-in session as the auth store keeps it in the browser, for code
 * the auth store imports itself: the last tab that changed it wrote it.
 */
export function persistedAuthState(): { isAuthenticated?: unknown; activeAccountId?: unknown; serverUrl?: unknown } | null {
  return readStoredJson<{ state?: { isAuthenticated?: unknown; activeAccountId?: unknown; serverUrl?: unknown } }>('auth-storage')?.state ?? null;
}
