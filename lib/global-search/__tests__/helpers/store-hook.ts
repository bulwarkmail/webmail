/** A store hook over plain state, for the stores a search provider reads. */
export function storeHook(state: object) {
  const hook = (selector?: (s: object) => unknown) => (typeof selector === 'function' ? selector(state) : state);
  hook.getState = () => state;
  hook.setState = (patch: object) => Object.assign(state, patch);
  hook.subscribe = () => () => {};
  return hook;
}
