import type { Mailbox } from './jmap/types';

// Kept separate from saved views. Each login supplies only its own mailbox IDs.
export function automaticFolders(mailboxes: Mailbox[], hideUnsubscribed: boolean): CustomFolder[] {
  const groups = new Map<string, string[]>();
  for (const box of mailboxes) {
    if (box.role || box.isShared || !box.name || (hideUnsubscribed && box.isSubscribed === false)) continue;
    const ids = groups.get(box.name);
    if (ids) ids.push(box.id);
    else groups.set(box.name, [box.id]);
  }
  return Array.from(groups, ([name, mailboxIds]) => ({ name, mailboxIds }));
}

export interface CustomFolder {
  name: string;
  mailboxIds: string[];
}

export type CustomFolders = Record<string, CustomFolder[]>;

// In Unicode mode a valid surrogate pair is a single code point outside
// this range. Reject lone surrogates, including a truncated emoji.
export function validCustomFolderName(name: string): boolean {
  return name.trim().length > 0 && name.length <= 80 && !/[\r\n\uD800-\uDFFF]/u.test(name);
}

export function sanitizeCustomFolders(raw: unknown): CustomFolders {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).map(([account, entries]) => {
    const folders = new Map<string, CustomFolder>();
    if (Array.isArray(entries)) {
      for (const entry of entries) {
        if (typeof entry?.name !== 'string' || !Array.isArray(entry.mailboxIds)) continue;
        const name = entry.name.trim();
        if (!validCustomFolderName(name)) continue;
        const mailboxIds = Array.from(new Set<string>(entry.mailboxIds.filter((id: unknown) => typeof id === 'string' && id)));
        if (mailboxIds.length) folders.set(name, { name, mailboxIds });
      }
    }
    return [account, Array.from(folders.values())];
  }));
}
