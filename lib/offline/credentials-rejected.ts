import { createListeners } from '@/lib/listeners';

/**
 * A login ended with nobody asking. `refused`: the server refused it, by
 * `invalid_grant` or a lasting 401 after a fresh try (both `certain`), or a 401 at a
 * connect that then failed (not, it's one answer). `session`: the organisation's
 * idle or session limit. The auth store follows with a sign-out that hides the
 * account's data, which waits for the next sign-in. An outage or any other refusal
 * doesn't come here. lib/offline/device-wipe.ts listens, to keep the count for the
 * sign-in page and to delete at once where the organisation asks for that. Free of
 * the stores, so the auth store can call it.
 */

export type ForcedSignOutKind = 'refused' | 'session';

const listeners = createListeners<[accountId: string, certain: boolean, kind: ForcedSignOutKind]>();

export const onCredentialsRejected = listeners.subscribe;

export function noteCredentialsRejected(accountId: string, certain = true, kind: ForcedSignOutKind = 'refused'): void {
  // A sign-out goes on whatever a listener does: notify only reports its error.
  listeners.notify(accountId, certain, kind);
}
