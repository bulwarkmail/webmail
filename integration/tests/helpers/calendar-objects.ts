/** Reading and clearing the calendars of a test account, for the 25-ux-pim and 26-ux-p2-pim specs. */
import type { JmapClient } from './jmap';

const USING = ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:calendars'];

/** The id of the calendar new events go to. */
export async function defaultCalendar(c: JmapClient): Promise<string> {
  const r = await c.request([['Calendar/get', { accountId: c.accountId, properties: ['id', 'name', 'isDefault'] }, '0']], USING);
  const list = r.methodResponses[0][1].list as Array<{ id: string; isDefault?: boolean }>;
  return (list.find((cal) => cal.isDefault) ?? list[0]).id;
}

/**
 * Calendar objects whose title starts with `prefix`, as the server keeps them
 * (base events, not expanded), with their id, title and `properties`.
 * Stalwart 1.0 refuses recurrenceOverrides next to some other properties.
 */
export async function calendarObjects<T>(c: JmapClient, prefix: string, properties: string[] = []): Promise<Array<T & { id: string; title?: string }>> {
  const r = await c.request([
    ['CalendarEvent/query', { accountId: c.accountId, limit: 1000 }, 'q'],
    ['CalendarEvent/get', {
      accountId: c.accountId,
      '#ids': { resultOf: 'q', name: 'CalendarEvent/query', path: '/ids' },
      properties: ['id', 'title', ...properties],
    }, 'g'],
  ], USING);
  return (r.methodResponses[1][1].list as Array<T & { id: string; title?: string }>).filter((o) => typeof o.title === 'string' && o.title.startsWith(prefix));
}

export async function destroyCalendarObjects(c: JmapClient, prefix: string): Promise<void> {
  const ids = (await calendarObjects(c, prefix)).map((o) => o.id);
  if (ids.length) await c.request([['CalendarEvent/set', { accountId: c.accountId, destroy: ids }, '0']], USING);
}
