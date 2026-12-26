'use client';

import { useEffect, useMemo } from 'react';
import { confirmGroups, useConfirmedGroups } from '@/lib/plugin-sandbox/account-kind';
import { groupReplyAddressesForClients } from '@/lib/group-reply-addresses';
import { useAuthStore } from '@/stores/auth-store';

type GroupClient = Parameters<typeof confirmGroups>[0];

/** The client(s) whose sessions may hold the user's group accounts. */
function groupClients(client: object | null | undefined): object[] {
  const clients = new Set<object>();
  if (client && typeof client === 'object') clients.add(client);
  const state = useAuthStore.getState();
  const all = typeof state.getAllConnectedClients === 'function' ? state.getAllConnectedClients() : null;
  if (all) {
    for (const each of all.values()) {
      if (each && typeof each === 'object') clients.add(each);
    }
  }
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
  useEffect(() => {
    const seen = new Set<object>();
    const confirm = (each: object | null | undefined, id?: string | null) => {
      if (!each || seen.has(each)) return;
      if (typeof (each as Partial<GroupClient>).getAccountId !== 'function') return;
      seen.add(each);
      void confirmGroups(each as GroupClient, id ?? undefined).catch(() => {});
    };
    confirm(client, loginId);
    const state = useAuthStore.getState();
    const all = typeof state.getAllConnectedClients === 'function' ? state.getAllConnectedClients() : null;
    if (all) {
      for (const [id, each] of all) confirm(each as object | null | undefined, id);
    }
  }, [client, loginId]);

  const emailsKey = ownEmails.map((email) => email ?? '').join('\n');
  return useMemo(() => {
    void revision;
    return groupReplyAddressesForClients(groupClients(client), ownEmails);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by the joined addresses
  }, [revision, client, loginId, emailsKey]);
}
