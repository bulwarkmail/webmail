import { createListeners } from './listeners';

let current: number | null = null;
const listeners = createListeners();

function valid(count: number): number {
  return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
}

export function getTitleBadge(): number | null {
  return current;
}

export function setTitleBadge(count: number | null): void {
  const next = count === null ? null : valid(count);
  if (next === current) return;
  const previous = current;
  current = next;
  if (next !== null && typeof document !== 'undefined') {
    const old = previous === null ? '' : `(${previous}) `;
    const rest = old && document.title.startsWith(old) ? document.title.slice(old.length) : document.title;
    document.title = withTitleBadge(rest, next);
  }
  listeners.notify();
}

export const subscribeTitleBadge = listeners.subscribe;

export function withTitleBadge(title: string, count: number | null = current): string {
  return count === null ? title : `(${valid(count)}) ${title}`;
}
