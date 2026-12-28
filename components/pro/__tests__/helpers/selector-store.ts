/**
 * A store hook over a plain object, for `vi.mock` of a store. Load it with
 * `await vi.hoisted(() => import('./helpers/selector-store'))`, so that the factories have it.
 */
export function selectorStore<T extends object>(state: T) {
  const hook = (sel?: (s: T) => unknown) => (typeof sel === 'function' ? sel(state) : state);
  hook.getState = () => state;
  hook.subscribe = () => () => {};
  return hook;
}
