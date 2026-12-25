/**
 * The tag counts a failed getTagCounts did get: the server can refuse some
 * of the count queries of one request and answer the rest, and one of several
 * requests can fail.
 */

export type TagCounts = Record<string, { total: number; unread: number }>;

/** `error` carrying the counts the server gave before it refused the rest. */
export function withCountsGiven<E extends Error>(error: E, counts: TagCounts): E & { tagCounts: TagCounts } {
  return Object.assign(error, { tagCounts: counts });
}

/** The counts a failed getTagCounts did get; a refused count is left out, never read as 0. */
export function countsGivenBefore(error: unknown): TagCounts {
  return (error as { tagCounts?: TagCounts } | null)?.tagCounts ?? {};
}
