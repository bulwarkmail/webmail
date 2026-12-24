import type { Email } from "@/lib/jmap/types";

/**
 * Index of the first unread message after `currentId` in the loaded list
 * (before it with `direction` -1), or -1 when there is none. With nothing
 * open (or the open message no longer in the list) the search starts at that
 * end of the list. It does not wrap around: unread mail above the current one
 * is left for the user to scroll back to. (#514) `skip` passes over messages.
 */
export function findNextUnreadIndex<T extends Pick<Email, "id" | "keywords">>(
  emails: readonly T[],
  currentId: string | null | undefined,
  direction: 1 | -1 = 1,
  skip?: (email: T) => boolean,
): number {
  const currentIndex = currentId ? emails.findIndex((e) => e.id === currentId) : -1;
  const start = currentIndex === -1 && direction === -1 ? emails.length : currentIndex;
  for (let i = start + direction; i >= 0 && i < emails.length; i += direction) {
    if (!emails[i].keywords?.$seen && !skip?.(emails[i])) return i;
  }
  return -1;
}
