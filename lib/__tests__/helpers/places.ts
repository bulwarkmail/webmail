// Where messages are, for tests that aren't about it: the server has each one
// where the page lists it, and else in the folders it is asked about.
import type { EmailPlace } from '@/lib/jmap/types';
import { useEmailStore } from '@/stores/email-store';

type Call = [method: string, args: Record<string, unknown>, tag: string];

function placeOf(id: string, folderIds: string[], accountId?: string): EmailPlace {
  const { emails, threadEmailsCache, mailboxes, accountMailboxes } = useEmailStore.getState();
  const bare = (folder: string) => (accountId && folder.startsWith(`${accountId}:`) ? folder.slice(accountId.length + 1) : folder);
  const asked = [...new Set(folderIds.map(bare))];
  const foldersOf = (email: { mailboxIds?: Record<string, boolean> }) => Object.keys(email.mailboxIds ?? {}).map(bare);
  const held = [...emails, ...[...threadEmailsCache.values()].flat()]
    .filter((email) => email.id === id && foldersOf(email).length > 0 && foldersOf(email).every((folder) => asked.includes(folder)));
  const shown = held.find((email) => email.sourceAccountId === accountId) ?? held[0];
  const lists = [...mailboxes, ...Object.values(accountMailboxes).flat()];
  const roleOf = (folder: string) => {
    const named = lists.filter((mailbox) => bare(mailbox.originalId ?? mailbox.id) === folder);
    const own = named.find((mailbox) => (accountId ? mailbox.accountId === accountId : !mailbox.isShared)) ?? named[0];
    return own ? own.role ?? null : 'trash';
  };
  return Object.fromEntries((shown ? foldersOf(shown) : asked).map((folder) => [folder, roleOf(folder)]));
}

/** getEmailPlaces of a stand-in client. */
export async function placesAsShown(ids: string[], folderIds: string[], accountId?: string): Promise<EmailPlace[]> {
  return ids.map((id) => placeOf(id, folderIds, accountId));
}

/** A server's answer to the request getEmailPlaces sends; undefined to any other. */
export function answerPlaces(calls: Call[]): { methodResponses: Call[] } | undefined {
  if (calls[0][0] !== 'Email/get') return undefined;
  const accountId = calls[0][1].accountId as string;
  const folderIds = calls.filter(([method]) => method === 'Mailbox/get').flatMap(([, args]) => args.ids as string[]);
  const places = calls.filter(([method]) => method === 'Email/get').flatMap(([, args]) => args.ids as string[]).map((id) => [id, placeOf(id, folderIds, accountId)] as const);
  const roles = new Map(places.flatMap(([, place]) => Object.entries(place)));
  return { methodResponses: calls.map(([method, args, tag]) => [method, {
    accountId, notFound: [],
    list: method === 'Email/get'
      ? places.filter(([id]) => (args.ids as string[]).includes(id)).map(([id, place]) => ({ id, mailboxIds: Object.fromEntries(Object.keys(place).map((folder) => [folder, true])) }))
      : (args.ids as string[]).map((id) => ({ id, role: roles.get(id) ?? null })),
  }, tag]) };
}
