// When the plugins may start on a page load: after the mail page has drawn
// its list (or, opened on a message, the message), and the main thread has
// been idle once. Their start (the plugin list from the server, the bundles,
// the signature checks, the frames) used to begin with the mail page's
// mount and shared the network, the server and the main thread with the
// list's own load: with all official plugins the list came 0.3-0.5 s later
// on a desktop and up to 3 s later on a phone than without plugins.
//
// The mail page says its content is coming (expectMailContent) before it
// asks for the plugins; the list and the reader say when they have drawn
// it (noteMailContentPainted). Pages without a mail list start the plugins
// at once. The wait ends after MAX_WAIT_MS whatever happens, so a list that
// never loads doesn't keep the plugins off.

import { locales } from '@/i18n/routing';

/** The longest the plugins wait for the mail page's content. */
export const MAX_WAIT_MS = 10_000;
/** Longest wait for an idle moment once the content is drawn. */
export const IDLE_TIMEOUT_MS = 500;

let expected = false;
let painted = false;
/** Drawn and idle since: nothing to wait for any more. */
let open = false;
const waiting: Array<() => void> = [];

/**
 * Whether `pathname` is the mail page (`/`, `/mail/…`, each also under a
 * locale and the base path).
 */
export function isMailPath(pathname: string): boolean {
  const base = process.env.NEXT_PUBLIC_BASE_PATH ?? '';
  const rest = base && pathname.startsWith(base) ? pathname.slice(base.length) : pathname;
  const parts = rest.split('/').filter(Boolean);
  if (parts.length > 0 && (locales as readonly string[]).includes(parts[0])) parts.shift();
  return parts.length === 0 || parts[0] === 'mail';
}

/** The mail page is on its way: the plugins wait for its list or message. */
export function expectMailContent(): void {
  if (!painted) expected = true;
}

/** The mail list (or the message the page opened on) has been drawn for the first time. */
export function noteMailContentPainted(): void {
  if (painted) return;
  painted = true;
  afterPaintAndIdle(() => {
    open = true;
    for (const resolve of waiting.splice(0)) resolve();
  });
}

function afterPaintAndIdle(fn: () => void): void {
  const idle = () => {
    const ric = (globalThis as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
    if (ric) ric(fn, { timeout: IDLE_TIMEOUT_MS });
    else setTimeout(fn, 0);
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(idle, 0));
  else setTimeout(idle, 0);
}

let gate: Promise<void> | null = null;

/**
 * What the plugins wait for before they start: nothing (null) on a page
 * without a mail list or once it has been drawn, else a promise that
 * resolves once the mail page's content has been drawn and the page was
 * idle (MAX_WAIT_MS at most).
 */
export function pluginStartWait(): Promise<void> | null {
  if (!expected || open || typeof window === 'undefined') return null;
  return whenPluginsMayStart();
}

/** Resolves when the plugins may start (pluginStartWait as a promise). */
export function whenPluginsMayStart(): Promise<void> {
  if (!expected || open || typeof window === 'undefined') return Promise.resolve();
  gate ??= new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, MAX_WAIT_MS);
    waiting.push(() => { clearTimeout(timer); resolve(); });
  });
  return gate;
}

/** For tests. */
export function resetStartGate(): void {
  expected = false;
  painted = false;
  open = false;
  gate = null;
  waiting.length = 0;
}
