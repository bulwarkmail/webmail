'use client';

import { useEffect, useMemo } from 'react';
import { confirmGroups, useConfirmedGroups } from '@/lib/plugin-sandbox/account-kind';
import { groupReplyAddressesForClients } from '@/lib/group-reply-addresses';
import { useAuthStore } from '@/stores/auth-store';

type GroupClient = Parameters<typeof confirmGroups>[0];

/** The connected clients the auth store exposes, tolerating partial mocks. */
function connectedClients(): Array<[string | undefined, object]> {
  const state = useAuthStore.getState();
  const all = typeof state.getAllConnectedClients === 'function' ? state.getAllConnectedClients() : null;
  if (!all || typeof all !== 'object' || typeof (all as Map<unknown, unknown>).forEach !== 'function') return [];
  const clients: Array<[string | undefined, object]> = [];
  (all as Map<unknown, unknown>).forEach((each, id) => {
    if (each && typeof each === 'object') clients.push([typeof id === 'string' ? id : undefined, each]);
  });
  return clients;
}

/** The client(s) whose sessions may hold the user's group accounts. */
function groupClients(client: object | null | undefined): object[] {
  const clients = new Set<object>();
  if (client && typeof client === 'object') clients.add(client);
  for (const [, each] of connectedClients()) clients.add(each);
  return [...clients];
}

/**
 * Addresses among `ownEmails` that belong to a group account the user is a
 * member of (#2514), to pass to buildReplyRecipients/replyAllReachesMore.
 * Asks the server once per client which shared accounts are groups, and
 * re-renders when that answer lands so a reply composer opens with the
 * group in Cc.
 */
export function useGroupReplyAddresses(
  client: object | null | undefined,
  loginId: string | null | undefined,
  ownEmails: ReadonlyArray<string | null | undefined>,
): string[] {
  const revision = useConfirmedGroups((state) => state.revision);
  // After a reload the other logins connect one by one, also under an open message.
  const connected = useAuthStore((state) => state.connectedAccountsRevision);
  useEffect(() => {
    const seen = new Set<object>();
    const confirm = (each: object | null | undefined, id?: string | null) => {
      if (!each || seen.has(each)) return;
      if (typeof (each as Partial<GroupClient>).getAccountId !== 'function') return;
      seen.add(each);
      try {
        void confirmGroups(each as GroupClient, id ?? undefined).catch(() => {});
      } catch {
        // A partial client (tests, or a session still starting) has no
        // accounts to confirm; leave the group list empty.
      }
    };
    confirm(client, loginId);
    for (const [id, each] of connectedClients()) confirm(each, id);
  }, [client, loginId, connected]);

  const emails = Array.isArray(ownEmails) ? ownEmails : [];
  const emailsKey = emails.map((email) => email ?? '').join('\n');
  return useMemo(() => {
    void revision;
    void connected;
    return groupReplyAddressesForClients(groupClients(client), emails);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by the joined addresses
  }, [revision, connected, client, loginId, emailsKey]);
}
