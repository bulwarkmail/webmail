/**
 * Stores read browser storage once, when they load. What a lock sealed is back
 * only after the unlock: a store that has any of it signs up here to read
 * again. One that loads after the unlock finds it in place.
 */
const readers = new Set<() => unknown>();

export function onSealedStorageBack(readAgain: () => unknown): void {
  readers.add(readAgain);
}

export async function readSealedStorageAgain(): Promise<void> {
  await Promise.allSettled([...readers].map(async (readAgain) => readAgain()));
}
