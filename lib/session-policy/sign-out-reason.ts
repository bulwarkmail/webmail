/**
 * Why Bulwark signed the user out on its own, for the login page to say.
 * Kept in sessionStorage: the tab that signed out shows it once.
 */

import { writeStoredJson } from '@/lib/stored-record';

export type SessionEndReason =
  | { kind: 'idle'; minutes: number; draftsUnsaved?: boolean }
  | { kind: 'max'; hours: number; draftsUnsaved?: boolean };

const KEY = 'session_end_reason';

export function rememberSessionEnd(reason: SessionEndReason): void {
  writeStoredJson(KEY, reason, 'session');
}

/** Takes a reason back: an account is signed in after all. */
export function clearSessionEnd(): void {
  writeStoredJson(KEY, null, 'session');
}

/** The reason, once; null when the user wasn't signed out by a session limit. */
export function consumeSessionEnd(): SessionEndReason | null {
  try {
    const raw = window.sessionStorage.getItem(KEY);
    window.sessionStorage.removeItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const drafts = parsed.draftsUnsaved === true ? { draftsUnsaved: true } : {};
    if (parsed.kind === 'idle' && typeof parsed.minutes === 'number') return { kind: 'idle', minutes: parsed.minutes, ...drafts };
    if (parsed.kind === 'max' && typeof parsed.hours === 'number') return { kind: 'max', hours: parsed.hours, ...drafts };
    return null;
  } catch {
    return null;
  }
}
