import { vi } from 'vitest';

const setItem = Storage.prototype.setItem;
const removeItem = Storage.prototype.removeItem;
const realLocation = window.location;

/** The writes to sessionStorage in order, until `vi.restoreAllMocks()`. */
export function recordSessionWrites({ values = false } = {}): string[] {
  const writes: string[] = [];
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
    if (this === sessionStorage) writes.push(values ? `set ${key}=${value}` : `set ${key}`);
    return setItem.call(this, key, value);
  });
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, key: string) {
    if (this === sessionStorage) writes.push(`remove ${key}`);
    return removeItem.call(this, key);
  });
  return writes;
}

/** Puts the page at `pathname`. The addresses it leaves for, until `restoreLocation()`. */
export function recordNavigation(pathname: string): string[] {
  const navigatedTo: string[] = [];
  const { origin, protocol, host, hostname } = realLocation;
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      origin, protocol, host, hostname, pathname, search: '', hash: '',
      get href() { return `${origin}${pathname}`; },
      set href(url: string) { navigatedTo.push(url); },
      assign: (url: string) => navigatedTo.push(url),
      replace: (url: string) => navigatedTo.push(url),
    },
  });
  return navigatedTo;
}

export function restoreLocation() {
  Object.defineProperty(window, 'location', { configurable: true, value: realLocation });
}
