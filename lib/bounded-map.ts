/**
 * Puts an entry at the end of `map` and keeps the map at `max` entries: the
 * ones written longest ago go first. A known key moves to the end.
 */
export function setBounded<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
  map.delete(key);
  map.set(key, value);
  for (const oldest of map.keys()) {
    if (map.size <= max) return;
    map.delete(oldest);
  }
}
