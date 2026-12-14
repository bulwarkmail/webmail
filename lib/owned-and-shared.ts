/** A collection (calendar, address book) that may be shared from another account. */
export interface PossiblyShared {
  id: string;
  isShared?: boolean;
  accountId?: string;
  accountName?: string;
}

export interface OwnedAndShared<T> {
  owned: T[];
  /** The shared ones, one group per account that shares them, in the order first seen. */
  sharedGroups: { label: string; items: T[] }[];
}

/**
 * Splits one login's collections into its own and the shared ones, the
 * shared grouped by the account they come from, so each delegator gets a
 * section of its own.
 */
export function splitOwnedAndShared<T extends PossiblyShared>(list: readonly T[]): OwnedAndShared<T> {
  const owned: T[] = [];
  const sharedBuckets = new Map<string, { label: string; items: T[] }>();
  for (const item of list) {
    if (item.isShared) {
      const key = item.accountId || item.accountName || item.id;
      const bucket = sharedBuckets.get(key);
      if (bucket) {
        bucket.items.push(item);
      } else {
        sharedBuckets.set(key, { label: item.accountName || key, items: [item] });
      }
    } else {
      owned.push(item);
    }
  }
  return { owned, sharedGroups: Array.from(sharedBuckets.values()) };
}
