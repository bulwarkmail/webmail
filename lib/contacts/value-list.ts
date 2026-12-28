/** Most values of one kind (addresses, numbers, notes, ...) an import reads into one card. */
export const MAX_VALUES_PER_KIND = 500;

/**
 * The key an imported value gets in its list ("e0", "e1", ...), or null when
 * the list is full. The lists are only ever added to, so the last key tells
 * without counting the others, however many values the file still holds.
 */
export function nextValueKey(list: object, prefix: string): string | null {
  if (Object.hasOwn(list, `${prefix}${MAX_VALUES_PER_KIND - 1}`)) return null;
  return `${prefix}${Object.keys(list).length}`;
}
