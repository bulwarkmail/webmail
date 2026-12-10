import { StateChange } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { EmailStore } from "@/stores/email/types";

/**
 * When the mail view is showing a non-active account (Pro shell's
 * Thunderbird-style sidebar), redirect read/write operations to that
 * account's JMAP client and mailbox cache. Returns the passed-in values
 * unchanged for the standard single-account flow.
 *
 * Compose/send still routes through the caller's client (the active
 * account), since identity binding for cross-account sending is a separate
 * concern.
 */
// ---------------------------------------------------------------------------
// In-flight refresh coalescing
//
// One push event fans out into the same refreshes back to back: a drop
// handler's refreshCurrentMailbox and the push echo's, fetchMailboxes for the
// Mailbox change, fetchTagCounts, fetchThreadEmailCounts - and every open tab
// repeats the set. Stalwart caps parallel requests per user
// (maxConcurrentRequests, default 4) and refuses the surplus with
// jmap:error:limit, which used to blank the sidebar's folder tree (#780).
//
// Callers that arrive while a run is in flight share its promise, and at most
// ONE follow-up run is queued so a caller whose state change postdates the
// in-flight request still ends up seeing fresh data. Keyed per client so two
// accounts' refreshes never collapse into each other.
// ---------------------------------------------------------------------------
export type InFlightRefresh = { promise: Promise<void>; rerun: boolean };

export const inFlightRefreshes = new WeakMap<object, Map<string, InFlightRefresh>>();

export function coalesceRefresh(client: IJMAPClient, key: string, run: () => Promise<void>): Promise<void> {
  let byKey = inFlightRefreshes.get(client);
  if (!byKey) {
    byKey = new Map();
    inFlightRefreshes.set(client, byKey);
  }
  const existing = byKey.get(key);
  if (existing) {
    existing.rerun = true;
    return existing.promise;
  }
  const entry: InFlightRefresh = { promise: Promise.resolve(), rerun: false };
  const registry = byKey;
  entry.promise = (async () => {
    try {
      await run();
      while (entry.rerun) {
        entry.rerun = false;
        await run();
      }
    } finally {
      registry.delete(key);
    }
  })();
  registry.set(key, entry);
  return entry.promise;
}

// ---------------------------------------------------------------------------
// Tag counts in hidden tabs
//
// Every open tab receives every push, and each recounted every tag on each
// one: two queries per tag, per account, per tab. A hidden tab shows no
// badge, so it only notes the Email states it was told about and recounts
// once when it is looked at again.
//
// On that return the client also re-checks the server's states and, when they
// moved since its last check, replays them as a push. The replay is skipped
// for tag counts when it carries exactly the states the return recount
// already covered.
// ---------------------------------------------------------------------------
export type TagCountStates = { client: IJMAPClient; emailStates: Record<string, string> };

export let tagCountsOnReturn: (TagCountStates & { get: () => EmailStore }) | null = null;

export let tagCountsCoveredOnReturn: TagCountStates | null = null;

export let tagCountsVisibilityListener = false;

export function changedEmailStates(change: StateChange): Record<string, string> {
  const states: Record<string, string> = {};
  for (const [accountId, types] of Object.entries(change.changed)) {
    if (types?.Email) states[accountId] = types.Email;
  }
  return states;
}

export function recountTagCountsOnReturn(): void {
  if (document.hidden || !tagCountsOnReturn) return;
  const { client, emailStates, get } = tagCountsOnReturn;
  tagCountsOnReturn = null;
  tagCountsCoveredOnReturn = { client, emailStates };
  void get().fetchTagCounts(client);
}

/** fetchTagCounts for a push, unless the tab is hidden or the push is the return's replay. */
export function fetchTagCountsForPush(client: IJMAPClient, change: StateChange, get: () => EmailStore): void {
  const emailStates = changedEmailStates(change);
  if (typeof document !== 'undefined' && document.hidden) {
    const pending = tagCountsOnReturn?.client === client ? tagCountsOnReturn.emailStates : {};
    tagCountsOnReturn = { client, emailStates: { ...pending, ...emailStates }, get };
    if (!tagCountsVisibilityListener) {
      tagCountsVisibilityListener = true;
      document.addEventListener('visibilitychange', recountTagCountsOnReturn);
    }
    return;
  }
  const covered = tagCountsCoveredOnReturn;
  tagCountsCoveredOnReturn = null;
  tagCountsOnReturn = null;
  if (
    covered?.client === client &&
    Object.entries(emailStates).every(([accountId, state]) => covered.emailStates[accountId] === state)
  ) {
    return;
  }
  void get().fetchTagCounts(client);
}
