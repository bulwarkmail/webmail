import type { StoreArea } from '../area';
import { CALENDAR_METHODS } from './methods';
import { CALENDAR_MIGRATIONS } from './schema';
import { applyCalendarScope, calendarSyncer, flushCalendar, forgetCalendar } from './sync';
import { listConflicts, listWaiting, queueWithoutTelling, resolveStandIns, sendWithoutTelling } from './writes';

export const calendarArea: StoreArea = {
  name: 'calendar',
  migrations: CALENDAR_MIGRATIONS,
  methods: CALENDAR_METHODS,
  syncers: [calendarSyncer],
  applyScope: applyCalendarScope,
  forgetAccount: forgetCalendar,
  usage: (ctx) => {
    const row = ctx.db.get<{ bytes: number | null; items: number }>('SELECT SUM(LENGTH(json)) AS bytes, COUNT(*) AS items FROM calendar_event');
    return [{ part: 'calendar', bytes: Number(row?.bytes ?? 0), items: Number(row?.items ?? 0) }];
  },
  calls: {
    'calendar.flush': (ctx) => flushCalendar(ctx),
    /** Edits the server hasn't got, for the question before a sign-out. */
    'calendar.pending': (ctx) => Number(ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM calendar_pending')?.n ?? 0),
    'calendar.conflicts': (ctx) => listConflicts(ctx.db),
    'calendar.waiting': (ctx) => listWaiting(ctx.db),
    'calendar.resolveStandIns': (ctx, params: { ids: string[] }) => resolveStandIns(ctx.db, params.ids),
    'calendar.goOnWithoutTelling': (ctx, params: { id: number }) => ctx.db.transaction(() => queueWithoutTelling(ctx, params.id)),
    'calendar.sendWithoutTelling': (ctx, params: { id: number; destroy?: boolean }) => ctx.db.transaction(() => sendWithoutTelling(ctx, params.id, params.destroy)),
    'calendar.dismissConflict': (ctx, params: { id: number }) => {
      ctx.db.run('DELETE FROM calendar_conflict WHERE id = ?', [params.id]);
    },
  },
};
