/**
 * Group addresses among the user's own (#2514).
 *
 * Stalwart gives every member of a group an identity with the group's
 * address, listed among the member's own identities. Reply all has to keep
 * that address in To/Cc: the group's other members are part of the
 * conversation, and dropping it silently leaves them out.
 *
 * A group is recognised the way the rest of the app recognises one: a
 * non-personal account in the session whose principal the server confirms
 * as a group (lib/plugin-sandbox/account-kind.ts). Its address is the
 * account name. Nothing is guessed while the server has not answered.
 */
import { confirmGroups, useConfirmedGroups } from '@/lib/plugin-sandbox/account-kind';
import { cachedIdentitiesForAccount } from '@/hooks/use-pro-multi-account-identities';
import type { Identity } from '@/lib/jmap/types';
import { comparableAddress, uniqueAddresses } from '@/lib/rfc5322-mailbox';
import { useAuthStore } from '@/stores/auth-store';

type GroupClient = Parameters<typeof confirmGroups>[0];

/** The address the session gives an account: its account name. */
function accountAddress(client: GroupClient, accountId: string): string {
  const info = typeof client.getAccountInfo === 'function' ? client.getAccountInfo(accountId) : null;
  const infoName = typeof info?.name === 'string' ? info.name.trim() : '';
  if (infoName) return infoName;
  const sharedRaw = typeof client.getSharedAccounts === 'function' ? client.getSharedAccounts() : [];
  const shared = Array.isArray(sharedRaw) ? sharedRaw.find((account) => account?.id === accountId) : undefined;
  return typeof shared?.name === 'string' ? shared.name.trim() : '';
}

/** Addresses of the group accounts the server has confirmed for `client`. */
export function confirmedGroupAddresses(client: unknown): string[] {
  if (!client || typeof client !== 'object') return [];
  const confirmed = useConfirmedGroups.getState().groups.get(client);
  if (!confirmed || confirmed.size === 0) return [];
  const typed = client as GroupClient;
  return uniqueAddresses([...confirmed].map((id) => accountAddress(typed, id))).filter((address) => address.includes('@'));
}

/**
 * The addresses of `ownEmails` that belong to a confirmed group account of
 * one of `clients`: the addresses Reply all keeps in To/Cc (#2514).
 */
export function groupReplyAddressesForClients(
  clients: Iterable<unknown>,
  ownEmails: ReadonlyArray<string | null | undefined>,
): string[] {
  const own = new Set(uniqueAddresses([...(Array.isArray(ownEmails) ? ownEmails : [])]).map(comparableAddress));
  if (own.size === 0) return [];
  const groups: string[] = [];
  for (const client of clients) {
    for (const address of confirmedGroupAddresses(client)) {
      if (own.has(comparableAddress(address))) groups.push(address);
    }
  }
  return uniqueAddresses(groups);
}

/**
 * The identities that are the user's own for a reply to a message of `login`:
 * the active login's (`identities`), and that login's when it is another one,
 * as the composer counts them.
 */
export function ownIdentitiesFor(login: string | null | undefined, identities: Identity[]): Identity[] {
  if (!login || login === useAuthStore.getState().activeAccountId) return identities;
  const others = cachedIdentitiesForAccount(login);
  return others?.length ? [...identities, ...others] : identities;
}

/**
 * `groupEmails` without the address of the shared mailbox the message is open
 * in (resolveSharedMailboxEmail): a reply written there is the mailbox's own,
 * so Reply all leaves its address out like any own address.
 */
export function withoutOpenMailbox(groupEmails: string[], mailboxEmail: string | null | undefined): string[] {
  if (!mailboxEmail) return groupEmails;
  const open = comparableAddress(mailboxEmail);
  return groupEmails.filter((address) => comparableAddress(address) !== open);
}
