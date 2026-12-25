import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { Email } from "@/lib/jmap/types";

/**
 * Message bodies requested ahead of the click that opens them.
 *
 * A mouse press on a row comes roughly a tenth of a second before the click
 * that follows it, and Chromium sends a fetch() only once the task that made
 * it has ended: the click's task ends after its whole render pass, the
 * press's task at once. So the body is requested on the press and the open
 * takes over the request already on its way. A request nobody claims within
 * PREFETCH_TTL_MS is dropped (the press may have started a drag or a
 * selection instead).
 */
const PREFETCH_TTL_MS = 5_000;
const RESOLVED_CACHE_LIMIT = 30;
const pending = new Map<string, { at: number; email: Promise<Email | null> }>();
const resolved = new Map<string, { state: string; email: Email }>();

const keyFor = (client: IJMAPClient, emailId: string, accountId: string | undefined) =>
  `${client.getServerUrl?.() ?? ""}|${client.getAccountId()}|${accountId ?? ""}|${emailId}`;

function resolvedAccountId(client: IJMAPClient, accountId: string | undefined): string {
  return accountId || client.getAccountId();
}

function liveEmailState(client: IJMAPClient, accountId: string | undefined): string | undefined {
  if (!client.isPushStreamLive?.()) return undefined;
  return client.getKnownState?.('Email', resolvedAccountId(client, accountId));
}

function dropStale(now: number): void {
  for (const [key, entry] of pending) if (now - entry.at > PREFETCH_TTL_MS) pending.delete(key);
}

/** Asks for the message, and keeps it when the Email state didn't change meanwhile: a change makes the copy an old one. */
function fetchAndStore(client: IJMAPClient, emailId: string, accountId: string | undefined, key: string): Promise<Email | null> {
  const state = liveEmailState(client, accountId);
  // Throws on a failed request (getEmail's throwOnError): null then means the
  // message isn't there, which the open tells apart from "could not ask".
  return client.getEmail(emailId, accountId, { throwOnError: true }).then((email) => {
    if (email && state && liveEmailState(client, accountId) === state) {
      if (resolved.has(key)) resolved.delete(key);
      resolved.set(key, { state, email });
      if (resolved.size > RESOLVED_CACHE_LIMIT) {
        const oldest = resolved.keys().next().value;
        if (oldest !== undefined) resolved.delete(oldest);
      }
      return { ...email };
    }
    return email;
  });
}

function cachedResolved(client: IJMAPClient, accountId: string | undefined, key: string): Email | null {
  const entry = resolved.get(key);
  if (!entry) return null;
  const currentState = liveEmailState(client, accountId);
  if (!currentState || entry.state !== currentState) {
    resolved.delete(key);
    return null;
  }
  resolved.delete(key);
  resolved.set(key, entry);
  return { ...entry.email };
}

/** Starts fetching a message's content, unless that request is already on its way or cached for the current Email state. */
export function prefetchEmailContent(client: IJMAPClient, emailId: string, accountId?: string): void {
  const now = Date.now();
  dropStale(now);
  const key = keyFor(client, emailId, accountId);
  if (pending.has(key)) return;
  if (cachedResolved(client, accountId, key)) return;
  const email = fetchAndStore(client, emailId, accountId, key);
  // A prefetch nobody claims must not surface as an unhandled rejection; the
  // open that claims it still sees the failure.
  email.catch(() => {});
  pending.set(key, { at: now, email });
}

/** The message's content: cached for the current live Email state, the request a press already started, else a new one. */
export function requestEmailContent(client: IJMAPClient, emailId: string, accountId?: string): Promise<Email | null> {
  const key = keyFor(client, emailId, accountId);
  const entry = pending.get(key);
  pending.delete(key);
  if (entry && Date.now() - entry.at <= PREFETCH_TTL_MS) return entry.email;
  const cached = cachedResolved(client, accountId, key);
  if (cached) return Promise.resolve(cached);
  return fetchAndStore(client, emailId, accountId, key);
}

/** Clears cached message bodies and in-flight prefetches. */
export function forgetEmailPrefetches(): void {
  pending.clear();
  resolved.clear();
}
