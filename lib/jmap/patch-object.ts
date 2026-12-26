/**
 * JMAP PatchObject paths (RFC 8620 §5.3): a key such as
 * "alerts/a1/acknowledged" changes that one member and leaves the rest of the
 * object as the server holds it, so a change made meanwhile elsewhere (another
 * device, another plugin call) is not overwritten.
 */
import { pointerToken, pointerTokenValue } from './patch-pointer';

/** The JSON Pointer path of nested members, each segment escaped (RFC 6901). */
export function patchPath(...segments: string[]): string {
  return segments.map(pointerToken).join('/');
}

/** A shallow copy that keeps every own key, `__proto__` included, as data. */
function copyOf(object: object | null | undefined): Record<string, unknown> {
  return Object.fromEntries(Object.entries(object ?? {}));
}

/** Sets `key` as an own data property, never the prototype. */
function put(object: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(object, key, { value, enumerable: true, configurable: true, writable: true });
}

/**
 * The object as the server holds it after `patch`: plain keys replace the
 * property, path keys change the member they name (null removes a map
 * member). Nothing is changed in place.
 */
export function applyPatchObject<T extends object>(target: T, patch: object): T {
  let result = copyOf(target);
  for (const [key, value] of Object.entries(patch)) {
    if (!key.includes('/')) {
      put(result, key, value);
      continue;
    }
    result = setIn(result, key.split('/').map(pointerTokenValue), value);
  }
  return result as T;
}

function setIn(object: Record<string, unknown>, [head, ...rest]: string[], value: unknown): Record<string, unknown> {
  const copy = copyOf(object);
  if (rest.length === 0) {
    if (value === null) delete copy[head];
    else put(copy, head, value);
    return copy;
  }
  const child = Object.hasOwn(copy, head) ? copy[head] : undefined;
  put(copy, head, setIn(child && typeof child === 'object' ? (child as Record<string, unknown>) : {}, rest, value));
  return copy;
}

/**
 * The top-level properties `patch` changes, each whole as it is after the
 * patch: a path key ("alerts/a1/acknowledged") becomes its property
 * ("alerts") with every member as the patch leaves it. For whoever reads a
 * patch as plain properties (plugin hooks), while the server gets the paths.
 */
export function patchedProperties<T extends object>(target: T, patch: object): Partial<T> {
  const after = applyPatchObject(target, patch) as Record<string, unknown>;
  const changed: Record<string, unknown> = {};
  for (const key of Object.keys(patch)) {
    const property = pointerTokenValue(key.split('/')[0]);
    put(changed, property, Object.hasOwn(after, property) ? after[property] : null);
  }
  return changed as Partial<T>;
}

/** The members a PatchObject key points at (RFC 6901 tokens, decoded). */
export function pointerPath(key: string): string[] {
  return key.split('/').map(pointerTokenValue);
}

/**
 * A copy of `target` with the member at `path` set to `value` - or removed,
 * when `value` is null - copying every object on the way. Removing beneath
 * a member that is not there changes nothing; setting creates it.
 */
export function patchedAt(target: object, path: string[], value: unknown): Record<string, unknown> {
  const copy = (Array.isArray(target) ? [...target] : { ...target }) as Record<string, unknown>;
  const [name, ...rest] = path;
  if (rest.length === 0) {
    if (value === null) delete copy[name];
    else copy[name] = value;
    return copy;
  }
  const child = copy[name];
  if (child !== null && typeof child === 'object') copy[name] = patchedAt(child, rest, value);
  else if (value !== null) copy[name] = patchedAt({}, rest, value);
  return copy;
}

/**
 * One patch that does what `earlier` and then `later` would do, without keys
 * that are prefixes of one another (RFC 8620 does not allow those in one
 * PatchObject): a key replaces whatever is patched beneath it, and one beneath
 * a value `earlier` sets goes into that value.
 */
export function mergePatchObjects(earlier: Record<string, unknown>, later: Record<string, unknown>): Record<string, unknown> {
  const merged = { ...earlier };
  for (const [key, value] of Object.entries(later)) {
    for (const existing of Object.keys(merged)) {
      if (existing.startsWith(`${key}/`)) delete merged[existing];
    }
    const holder = Object.keys(merged).find((existing) => key.startsWith(`${existing}/`));
    const held = holder === undefined ? undefined : merged[holder];
    if (holder !== undefined && held !== null && typeof held === 'object') {
      merged[holder] = patchedAt(held, pointerPath(key.slice(holder.length + 1)), value);
      continue;
    }
    if (holder !== undefined) delete merged[holder];
    merged[key] = value;
  }
  return merged;
}
