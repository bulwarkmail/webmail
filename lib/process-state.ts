/**
 * State there is one of per process, made on first use. Next bundles each
 * entry with its own copy of a module, so a module variable would exist once
 * per bundle; what is kept on globalThis under `key` is the same for all.
 */
export function processState<T extends object>(key: string | symbol, create: () => T): T {
  const all = globalThis as unknown as Record<string | symbol, T | undefined>;
  return (all[key] ??= create());
}
