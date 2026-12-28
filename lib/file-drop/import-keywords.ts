import { IMPORTED_KEYWORD } from '@/lib/email-headers';

/**
 * The keywords of a message imported into a folder: read, and in Drafts also
 * a draft, so it opens in the composer to be edited and sent (#1535). Always
 * IMPORTED_KEYWORD too, as the import dialog sets it: the reader builds no
 * trust on what such a message's own headers say about its sender.
 */
export function importKeywords(role: string | null | undefined): Record<string, boolean> {
  return { $seen: true, ...(role === 'drafts' ? { $draft: true } : {}), [IMPORTED_KEYWORD]: true };
}
