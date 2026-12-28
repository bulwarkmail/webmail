import { apiFetch } from '@/lib/browser-navigation';
import { isEmbedded } from '@/lib/iframe-bridge';
import { createListeners } from '@/lib/listeners';

/*
 * Opening the admin session for a mail login that may have it without the
 * password ("auto" mode). Several parts of a page ask for it at once: the
 * navigation rail and the top bar, which show the console's button, and the
 * admin pages' own layout. Each one that asked on its own opened a session
 * of its own and wrote its own "admin.login" line, so one visit to /admin
 * showed up as two or three sign-ins in the audit log.
 */

export interface StalwartSignIn {
  permissions?: string[];
  expires?: number;
  serverTime?: number;
  ok: boolean;
  status: number;
  /** Why the server refused, when it said. */
  error?: string;
}

/** How long an opened session answers for the callers that ask right after it. */
const SETTLED_MS = 5000;

const signIns = new Map<number | null, { result: Promise<StalwartSignIn>; settledAt: number | null }>();

async function post(slot: number | null): Promise<StalwartSignIn> {
  const res = await apiFetch('/api/admin/auth', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(slot === null ? {} : { 'X-JMAP-Cookie-Slot': String(slot) }) },
    body: JSON.stringify({ stalwartAuth: true }),
  });
  const body = await res.json().catch(() => ({}));
  if (res.ok) return { ok: true, status: res.status, ...(body?.permissions && { permissions: body.permissions, expires: body.expires, serverTime: body.serverTime }) };
  return { ok: false, status: res.status, ...(typeof body?.error === 'string' ? { error: body.error } : {}) };
}

/**
 * Open the admin session for the mail login in `slot` (the request's own
 * login for null). Callers that ask while a sign-in for that login is under
 * way, or within a few seconds of one that worked, share it. A refusal or a
 * failed request is not kept: the next caller asks again. While the webmail is
 * embedded in another site none is opened: the console has its own window then,
 * which signs in itself.
 */
export function signInAsStalwartAdmin(slot: number | null): Promise<StalwartSignIn> {
  if (isEmbedded()) return Promise.resolve({ ok: false, status: 403 });
  const known = signIns.get(slot);
  if (known && (known.settledAt === null || Date.now() - known.settledAt < SETTLED_MS)) return known.result;

  const entry: { result: Promise<StalwartSignIn>; settledAt: number | null } = { result: post(slot), settledAt: null };
  signIns.set(slot, entry);
  entry.result.then(
    (result) => {
      if (result.ok) entry.settledAt = Date.now();
      else if (signIns.get(slot) === entry) signIns.delete(slot);
    },
    () => { if (signIns.get(slot) === entry) signIns.delete(slot); },
  );
  return entry.result;
}

const endedListeners = createListeners();

/** Calls `listener` once the admin session of this browser was ended from this window. */
export const onAdminSessionEnded = endedListeners.subscribe;

/** Sign out of the admin console. The next sign-in opens a session of its own. */
export async function endAdminSession(): Promise<Response> {
  signIns.clear();
  const res = await apiFetch('/api/admin/auth', { method: 'DELETE' });
  if (res.ok) endedListeners.notify();
  return res;
}

/** For tests: forget the sign-ins made so far. */
export function resetStalwartSignInsForTests(): void {
  signIns.clear();
}
