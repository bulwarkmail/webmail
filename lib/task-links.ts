// The links a task carries (JSCalendar `links`), as the task editor shows
// them: a web address, a mail address, or a place in this Bulwark, such as
// the message a task was made from (a plugin writes `/mail/message/<id>`,
// stored as its full URL). Links to a stored blob (an attachment) have no
// address and are not listed here.

import type { CalendarTask } from './jmap/types';

export interface TaskLinkEntry {
  id: string;
  /** The address as stored. */
  href: string;
  /** What to show: the link's title, else its address. */
  label: string;
  /** For a message of this Bulwark: the path the router takes (`/mail/message/<id>` with its query), else null. */
  mailPath: string | null;
  /** Another site or a mail address: opens in a new tab. */
  external: boolean;
}

const MAX_SHOWN_LINKS = 10;
const MESSAGE_PATH = new RegExp('/mail/message/([^/]+)$');

/** The task's links that have an address a click can open, at most 10. */
export function taskLinkEntries(task: Pick<CalendarTask, 'links'> | null | undefined, origin: string): TaskLinkEntry[] {
  const out: TaskLinkEntry[] = [];
  for (const [id, link] of Object.entries(task?.links ?? {})) {
    if (out.length >= MAX_SHOWN_LINKS) break;
    const href = typeof link?.href === 'string' ? link.href : '';
    let url: URL;
    try {
      url = new URL(href);
    } catch {
      continue;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:' && url.protocol !== 'mailto:') continue;
    const inApp = url.protocol !== 'mailto:' && url.origin === origin;
    // Whatever is in front of it (a mount prefix, a locale): the router adds its own.
    const message = inApp ? MESSAGE_PATH.exec(url.pathname) : null;
    let address = url.pathname;
    try { address = decodeURIComponent(url.pathname); } catch { /* shown as it is */ }
    out.push({
      id,
      href,
      label: (link.title ?? '').trim() || (url.protocol === 'mailto:' ? address : href),
      mailPath: message ? `/mail/message/${message[1]}${url.search}` : null,
      external: !inApp,
    });
  }
  return out;
}
