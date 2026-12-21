import type { IJMAPClient } from '@/lib/jmap/client-interface';

/**
 * Private Inbox metadata key listing calendar ids that mirror iCal feed
 * subscriptions created in any Bulwark client. Android device sync reads this
 * list so calendars created in webmail are exposed read-only on the device.
 */
export const FEED_MIRRORS_METADATA_KEY = 'calendar.feed-mirrors';

export function parseFeedMirrorIds(raw: unknown): string[] {
  const list = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' && Array.isArray((raw as { ids?: unknown }).ids)
      ? (raw as { ids: unknown[] }).ids
      : []);
  const seen = new Set<string>();
  for (const item of list) {
    if (typeof item === 'string' && item.trim()) seen.add(item.trim());
  }
  return [...seen].sort();
}

export function mergeFeedMirrorIds(
  remote: readonly string[],
  owned: readonly string[],
  removed: readonly string[] = [],
): string[] {
  const dropped = new Set(removed.map((id) => id.trim()).filter(Boolean));
  const merged = new Set<string>();
  for (const id of remote) {
    const trimmed = id.trim();
    if (trimmed && !dropped.has(trimmed)) merged.add(trimmed);
  }
  for (const id of owned) {
    const trimmed = id.trim();
    if (trimmed && !dropped.has(trimmed)) merged.add(trimmed);
  }
  return [...merged].sort();
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

/** Best-effort write of the account's feed mirror calendar ids to private Inbox metadata. */
export async function publishFeedMirrorIds(
  client: IJMAPClient,
  accountId: string | null | undefined,
  owned: readonly string[],
  removed: readonly string[] = [],
): Promise<void> {
  if (!accountId) return;
  if (
    !client.getBulwarkMetadata
    || !client.updateBulwarkMetadata
    || !client.advertisesPrivateBulwarkMetadata?.(accountId)
  ) {
    return;
  }
  try {
    const entries = await client.getBulwarkMetadata(accountId, { private: true });
    if (entries === null) return;
    const remote = parseFeedMirrorIds(entries[FEED_MIRRORS_METADATA_KEY]);
    const next = mergeFeedMirrorIds(remote, owned, removed);
    if (sameIds(remote, next)) return;
    await client.updateBulwarkMetadata(
      accountId,
      [{ key: FEED_MIRRORS_METADATA_KEY, value: next.length > 0 ? { ids: next } : null }],
      { private: true },
    );
  } catch {
    // Non-fatal: device sync still treats locally known subscriptions and user toggles as read-only.
  }
}
