/**
 * Raw sends (a plugin's api.jmap.sendRaw / submitRaw) whose answer was lost:
 * the message may have gone out. JMAP has no idempotency key, so a second
 * send of the same message would be accepted and deliver it twice. Before
 * one goes, the server is asked the way the offline outbox asks it
 * (lib/store/outbox/dedupe.ts), by the message's Message-ID: only "it isn't
 * there" lets it go. Anything else refuses with SendUnconfirmedError, which a
 * plugin sees by name and code (lib/plugin-sandbox/api-errors.ts).
 *
 * Kept per login for this tab: a plugin that retries does it right away.
 * A lookup that can't tell refuses once more and then forgets the message,
 * so the next send of it is the user's decision and not refused for good.
 */

import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { SendUnconfirmedError } from '@/lib/jmap/email-submission';
import { decideRetry } from '@/lib/store/outbox/dedupe';
import { headerEnd } from '@/lib/outgoing/classification-raw';

/** A message that just went may not show in a lookup yet; looking now could send it twice. */
export const RAW_LOOKUP_WAIT_MS = 30_000;

/** After this long the lookup no longer trusts what it finds, so the entry says nothing. */
const RAW_MEMORY_MS = 24 * 60 * 60 * 1000;
const RAW_MEMORY_MAX = 200;

const unconfirmed = new Map<string, number>();

const keyOf = (login: string | null | undefined, messageId: string) => JSON.stringify([login ?? null, messageId]);

/** The Message-ID in the header block of a raw message, if it has one. */
export function rawMessageId(bytes: Uint8Array): string | undefined {
  const header = headerEnd(bytes);
  if (!header) return undefined;
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, header.end));
  // Folded lines continue with whitespace.
  const match = /(?:^|\n)message-id:[ \t]*((?:[^\r\n]|\r?\n[ \t])*)/i.exec(text);
  const value = match?.[1].replace(/\r?\n[ \t]+/g, ' ').trim();
  return value ? value.replace(/^<|>$/g, '') : undefined;
}

/** A raw send of `messageId` through `login` ended unconfirmed. */
export function noteUnconfirmedRawSend(login: string | null | undefined, messageId: string | undefined): void {
  if (!messageId) return;
  const now = Date.now();
  for (const [key, at] of unconfirmed) {
    if (now - at > RAW_MEMORY_MS) unconfirmed.delete(key);
  }
  const key = keyOf(login, messageId);
  // Re-inserted, so the map stays ordered by the latest attempt.
  unconfirmed.delete(key);
  if (unconfirmed.size >= RAW_MEMORY_MAX) unconfirmed.delete(unconfirmed.keys().next().value as string);
  unconfirmed.set(key, now);
}

/**
 * Before a raw send of `messageId`: throws SendUnconfirmedError when an
 * earlier send of it may have gone out and the server doesn't show that it
 * didn't. `copyKept`: a successful send leaves a copy (sendRaw, not submitRaw).
 */
export async function reconcileRawSend(
  client: IJMAPClient,
  login: string | null | undefined,
  messageId: string | undefined,
  copyKept: boolean,
): Promise<void> {
  if (!messageId) return;
  const key = keyOf(login, messageId);
  const attemptAt = unconfirmed.get(key);
  if (attemptAt === undefined) return;
  if (Date.now() - attemptAt < RAW_LOOKUP_WAIT_MS) throw new SendUnconfirmedError(copyKept);
  const jmap = client.getAccountId();
  const decision = await decideRetry(
    { request: (calls, using) => client.requestNetworkOnly(calls, using) },
    { jmap, submissionJmap: client.submissionAccountFor(jmap), messageId, attemptAt, now: Date.now(), copyKept },
  ).catch(() => null);
  // The lookup itself failed: nothing was learned, so the entry stays.
  if (!decision) throw new SendUnconfirmedError(copyKept);
  // On the server, sent or scheduled: sending again would deliver it twice.
  if (decision.action === 'done') throw new SendUnconfirmedError(copyKept);
  unconfirmed.delete(key);
  // A copy without a submission, or nothing the lookup can judge: refused
  // this once with the entry gone.
  if (decision.action !== 'send') throw new SendUnconfirmedError(copyKept);
}

/** For tests. */
export function resetUnconfirmedRawSends(): void {
  unconfirmed.clear();
}
