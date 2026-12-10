/**
 * Mail (RFC 8621): threads, and in time the mailboxes and messages.
 */
import { getObjects } from './methods';
import { MAIL_CAPABILITY, usingCapabilities } from './protocol';
import { batched } from './request-limits';
import type { JmapTransport } from './transport';

/** A conversation: its messages, oldest first (RFC 8621 section 3). */
export interface JmapThread {
  id: string;
  emailIds: string[];
}

/** What a read sent in several requests does with a request the server refused. */
export type BatchPolicy =
  | { onError: 'throw'; message: string }
  /** Leave that request's objects out and go on with the others. */
  | { onError: 'skip' };

const MAIL_USING = usingCapabilities(MAIL_CAPABILITY);

/** Thread/get of `ids`, in requests of at most maxObjectsInGet ids. */
export async function getThreads(t: JmapTransport, accountId: string, ids: string[], policy: BatchPolicy): Promise<JmapThread[]> {
  const threads: JmapThread[] = [];
  for (const batch of batched(ids, t.limits().maxObjectsInGet)) {
    const result = await getObjects<JmapThread, null>(t, 'Thread', { accountId, ids: batch }, [...MAIL_USING],
      policy.onError === 'skip' ? { onError: 'empty', empty: null } : policy);
    if (result) threads.push(...(result.list || []));
  }
  return threads;
}
