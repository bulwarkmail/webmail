// A plugin opening one of the user's calendar events (api.ui.openEvent): what
// a click on the event in the calendar does. An agenda in the sidebar or a
// reader banner can open the event it names instead of only a view of the
// calendar. A calendar on screen opens it in place through the handler it
// sets while it is in front; elsewhere the tab moves to the event's link
// (/calendar/event/<id>), which the calendar opens when it comes up. Only the
// calendar's own event page: a plugin can never send the tab anywhere else.
// And only right after the user clicked or typed in the plugin.

import type { InstalledPlugin } from '../plugin-types';
import { buildCalendarPath } from '../deep-links';
import { readId, readObject, withinRate } from './host-api-input';
import { pluginHasPermission } from './permissions';
import { canNavigateInApp, navigateInApp } from './page-navigation';
import { actedRecentlyOrSoon } from './user-actions';

const METHOD = 'ui.openEvent';

/** At most this many a minute, so a plugin cannot keep pulling the tab away. */
export const EVENT_OPENS_PER_MINUTE = 10;

export type OpenEventHandler = (event: { id: string; accountId?: string }) => void;

// The calendars in front, the latest mounted last; it takes the request.
const handlers: OpenEventHandler[] = [];

export function onOpenEvent(handler: OpenEventHandler): () => void {
  handlers.push(handler);
  return () => {
    const at = handlers.lastIndexOf(handler);
    if (at >= 0) handlers.splice(at, 1);
  };
}

/**
 * Checks the request and opens the event: true when the calendar took it
 * (on screen, or the tab moved to the event's link), false when nothing
 * could (the app's router is not up yet), or an error the plugin sees. An
 * event the calendar can't find shows the calendar's own "not found" note.
 */
export async function requestOpenEvent(plugin: InstalledPlugin, input: unknown): Promise<boolean> {
  if (!pluginHasPermission(plugin, 'calendar:read')) {
    throw new Error(`Plugin "${plugin.id}" lacks permission "calendar:read"`);
  }
  const data = typeof input === 'string' ? { id: input } : readObject(input, METHOD, 'event', ['id', 'accountId']);
  const id = readId(data.id, METHOD, 'id');
  const accountId = data.accountId === undefined || data.accountId === null ? undefined : readId(data.accountId, METHOD, 'accountId');
  const handler = handlers.at(-1);
  if (!handler && !canNavigateInApp()) return false;
  if (!withinRate('open-event', plugin.id, EVENT_OPENS_PER_MINUTE)) {
    throw new Error(`${METHOD}: at most ${EVENT_OPENS_PER_MINUTE} a minute`);
  }
  // It takes the user away from what they are doing (a draft, a message):
  // only as the answer to their click or key in this plugin.
  if (!(await actedRecentlyOrSoon(plugin.id))) {
    throw new Error(`${METHOD}: only right after the user clicks or types in the plugin (its frame, action, notice, row or shortcut)`);
  }
  if (handler) {
    handler(accountId ? { id, accountId } : { id });
    return true;
  }
  return navigateInApp(buildCalendarPath({ view: 'month', date: null, eventId: id, accountId: accountId ?? null }));
}

/** Test helper. */
export function resetOpenEvent(): void {
  handlers.length = 0;
}
