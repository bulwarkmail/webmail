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
