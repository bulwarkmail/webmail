// Where messages are, for tests that aren't about it: the server has each one where the page
// lists it, and else in the folders it is asked about, and every folder is a Trash.
import type { EmailPlace } from '@/lib/jmap/types';
import { useEmailStore } from '@/stores/email-store';

type Call = [method: string, args: Record<string, unknown>, tag: string];

function placeOf(id: string, folderIds: string[], accountId?: string): EmailPlace {
  const { emails, selectedEmail, threadEmailsCache } = useEmailStore.getState();
  const bare = (folder: string) => (accountId && folder.startsWith(`${accountId}:`) ? folder.slice(accountId.length + 1) : folder);
  const asked = [...new Set(folderIds.map(bare))];
  const held = [...emails, ...(selectedEmail ? [selectedEmail] : []), ...[...threadEmailsCache.values()].flat()]
    .filter((email) => email.id === id)
    .map((email) => ({ account: email.sourceAccountId, folders: Object.keys(email.mailboxIds ?? {}).map(bare) }))
    .filter(({ folders }) => folders.length > 0 && folders.every((folder) => asked.includes(folder)));
  const shown = held.find(({ account }) => account === accountId) ?? held[0];
  return Object.fromEntries((shown?.folders ?? asked).map((folder) => [folder, 'trash']));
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
  return { methodResponses: calls.map(([method, args, tag]) => [method, {
    accountId, notFound: [],
    list: (args.ids as string[]).map((id) => (method === 'Mailbox/get' ? { id, role: 'trash' }
      : { id, mailboxIds: Object.fromEntries(Object.keys(placeOf(id, folderIds, accountId)).map((folder) => [folder, true])) })),
  }, tag]) };
}
