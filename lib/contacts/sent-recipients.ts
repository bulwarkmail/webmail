import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Email } from '@/lib/jmap/types';

// The Sent folder of each client's own account, looked up once: a message
// composed from another account's identity searches through that account's
// client, where the Sent folder id of the account in view means nothing.
const sentMailboxByClient = new WeakMap<IJMAPClient, Promise<string | null>>();

// A shared account's Sent folder, for a message sent from that account's
// address: the raw JMAP id, or null when it has none or can't be read.
const sharedSentMailboxByClient = new WeakMap<IJMAPClient, Map<string, Promise<string | null>>>();

export function sharedSentMailboxOf(client: IJMAPClient, accountId: string): Promise<string | null> {
  let byAccount = sharedSentMailboxByClient.get(client);
  if (!byAccount) {
    byAccount = new Map();
    sharedSentMailboxByClient.set(client, byAccount);
  }
  let pending = byAccount.get(accountId);
  if (!pending) {
    pending = client.getMailboxes(accountId).then((mailboxes) => {
      const sent = mailboxes.find((m) => m.role === 'sent' && m.isShared && m.accountId === accountId);
      return sent ? sent.originalId || sent.id : null;
    });
    const cache = byAccount;
    pending.catch(() => cache.delete(accountId));
    byAccount.set(accountId, pending);
  }
  return pending;
}

/** The people written to in these messages (To and Cc), newest first, one per address. */
export function recipientsOf(emails: Array<Pick<Email, 'to' | 'cc'>>) {
  // getEmails sorts receivedAt desc, so keeping the first occurrence per
  // address yields the most recent one plus its display name.
  const byEmail = new Map<string, { name: string; email: string }>();
  for (const email of emails) {
    for (const r of [...(email.to || []), ...(email.cc || [])]) {
      if (!r.email) continue;
      const key = r.email.toLowerCase().trim();
      // `.invalid` stands in for an address an import didn't have (lib/mail-import/pst/extract.ts).
      if (!key || key.endsWith('.invalid') || byEmail.has(key)) continue;
      byEmail.set(key, { name: (r.name || '').trim(), email: r.email });
    }
  }
  return Array.from(byEmail.values());
}

/** The Sent folder of the client's own account, or null when it has none. */
export function sentMailboxOf(client: IJMAPClient): Promise<string | null> {
  let pending = sentMailboxByClient.get(client);
  if (!pending) {
    pending = client.getMailboxes().then(
      (mailboxes) => mailboxes.find((m) => m.role === 'sent' && !m.isShared)?.id ?? null,
    );
    // A failed lookup is retried on the next search instead of sticking.
    pending.catch(() => sentMailboxByClient.delete(client));
    sentMailboxByClient.set(client, pending);
  }
  return pending;
}
