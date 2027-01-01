/**
 * Calendar sync for one JMAP account: calendars, the last participant
 * identities, then every event and task.
 *
 * Masters only. CalendarEvent/changes lists nothing else on either Stalwart, an
 * instance edit shows up as `updated: [master]`, and 1.0's expanded queries
 * can't give changes and refuse long ranges. Occurrences are made when read.
 */

import { isStandInId } from '@/lib/jmap/stand-in-ids';
import { isTaskLikeObject } from '@/lib/calendar-component-detection';
import { SYNTHETIC_ID_PROBE } from '@/lib/recurrence-instances';
import type { ScopeChange, StoreContext, StoreScope, SyncContext, Syncer } from '../area';
import { runChangesLoop } from '../engine/changes';
import { metaGet, metaSet, putObject } from '../engine/core-schema';
import { requestLimits } from '../engine/limits';
import { JmapMethodError, responseFor, TransportError } from '../engine/transport';
import { accountsToForget } from '../engine/unlisted';
import type { StorageAdapter } from '../storage';
import { sendPending, type FlushTally } from './flush';
import {
  CALENDAR_PROPERTIES,
  CALENDARS_CAPABILITY,
  calendarUsing,
  currentGen,
  EVENT_PROPERTIES,
  eventRow,
  hydrateTaskSortOrders,
  instantsOf,
  isSeries,
  writeEvent,
  type CalendarObject,
} from './records';
import { applyServerDestroy, applyServerEvent, pendingChain, recordConflict, type PendingRow } from './writes';

/** Events one get may ask for: the server refuses more. */
function pageSize(ctx: SyncContext): number {
  return requestLimits(ctx.session).maxObjectsInGet;
}

/** How far back single events are kept. A series stays whatever its start, a task whatever its date. */
const PAST_WINDOW_MS = 2 * 366 * 86_400_000;

function syntheticIdsKey(jmap: string): string {
  return `calendar.syntheticIds.${jmap}`;
}

function taskOrderBackfillKey(jmap: string): string {
  return `calendar.task_sort_order_v1.${jmap}`;
}

/**
 * What this account's server said to the synthetic-id probe at the last sync.
 * Null before it ever answered. A client that probed online holds its verdict
 * for life and never asks again; only one started offline asks the store.
 */
export function syntheticIdVerdict(ctx: StoreContext, jmap: string): boolean | null {
  const value = metaGet(ctx.db, syntheticIdsKey(jmap));
  return value === null ? null : value === '1';
}

// A shared account probed on suspicion that grants no calendar access (the
// client treats these the same way).
function isAccessDenial(error: unknown): boolean {
  return error instanceof JmapMethodError
    && (error.type === 'forbidden' || error.type === 'accountNotFound' || error.type === 'accountNotSupportedByMethod');
}

/** False when the account grants no calendar access. */
async function syncCalendars(ctx: SyncContext, jmap: string): Promise<boolean> {
  const response = await ctx.transport.request([
    ['Calendar/get', { accountId: jmap, ids: null, properties: CALENDAR_PROPERTIES }, 'c'],
    ['CalendarEvent/set', { accountId: jmap, update: { [SYNTHETIC_ID_PROBE]: {} } }, 'p'],
    ['ParticipantIdentity/get', { accountId: jmap }, 'i'],
  ], calendarUsing(ctx.session));
  let result: { list: Array<{ id: string }>; state: unknown };
  try {
    result = responseFor(response, 'c')[1];
  } catch (error) {
    if (isAccessDenial(error)) return false;
    throw error;
  }
  const probe = response.methodResponses.find(([, , id]) => id === 'p');
  const identities = response.methodResponses.find(([, , id]) => id === 'i');
  const before = ctx.syncState(jmap, 'Calendar').state;
  ctx.db.transaction(() => {
    ctx.db.run("DELETE FROM object WHERE jmap = ? AND type = 'Calendar'", [jmap]);
    for (const calendar of result.list) putObject(ctx.db, jmap, 'Calendar', calendar.id, calendar);
    ctx.setSyncState(jmap, 'Calendar', { state: String(result.state) });
    if (probe?.[0] === 'CalendarEvent/set') {
      const failure = probe[1]?.notUpdated?.[SYNTHETIC_ID_PROBE] as { type?: string } | undefined;
      metaSet(ctx.db, syntheticIdsKey(jmap), failure?.type === 'notFound' ? '1' : '0');
    }
    // Only ever read as "the last value".
    if (identities?.[0] === 'ParticipantIdentity/get') {
      ctx.db.run("DELETE FROM object WHERE jmap = ? AND type = 'ParticipantIdentity'", [jmap]);
      for (const identity of identities[1].list as Array<{ id: string }>) putObject(ctx.db, jmap, 'ParticipantIdentity', identity.id, identity);
    }
  });
  if (before !== String(result.state)) ctx.emit({ type: 'changed', account: ctx.account, collections: ['Calendar'] });
  return true;
}

/** How far back single events are kept: as far as the scope says, never past the two years. */
function pastWindowMs(scope: StoreScope): number {
  return scope.days === null ? PAST_WINDOW_MS : Math.min(PAST_WINDOW_MS, scope.days * 86_400_000);
}

function inWindow(ctx: SyncContext, event: CalendarObject): boolean {
  if (isSeries(event) || isTaskLikeObject(event)) return true;
  const { end } = instantsOf(event, 'UTC');
  return end === null || end >= ctx.now() - pastWindowMs(ctx.scope);
}

interface ListCursor { position: number; gen: number; captured: string }

async function startFullList(ctx: SyncContext, jmap: string): Promise<ListCursor> {
  const response = await ctx.transport.request([['CalendarEvent/get', { accountId: jmap, ids: [], properties: ['id'] }, 's']], calendarUsing(ctx.session));
  const captured = String(responseFor(response, 's')[1].state);
  const cursor: ListCursor = { position: 0, gen: currentGen(ctx.db, jmap) + 1, captured };
  ctx.db.transaction(() => ctx.setSyncState(jmap, 'CalendarEvent', { state: null, phase: 'list', cursor: { ...cursor } }));
  return cursor;
}

function storeEvent(ctx: SyncContext, jmap: string, event: CalendarObject, gen: number): void {
  // An old event changing doesn't pull it back into the window.
  if (!inWindow(ctx, event) && !eventRow(ctx.db, jmap, event.id) && pendingChain(ctx.db, jmap, event.id).length === 0
    && !ctx.db.get('SELECT 1 AS x FROM calendar_pending WHERE jmap = ? AND uid = ?', [jmap, typeof event.uid === 'string' ? event.uid : ''])) return;
  applyServerEvent(ctx, jmap, event, gen);
}

/** Pages through every object: the query has no filter for tasks, and old series must stay. False when stopped. */
async function runFullList(ctx: SyncContext, jmap: string, start: ListCursor): Promise<boolean> {
  const cursor = { ...start };
  const page = pageSize(ctx);
  for (;;) {
    if (ctx.stopped()) return false;
    const response = await ctx.transport.request([
      ['CalendarEvent/query', { accountId: jmap, position: cursor.position, limit: page, calculateTotal: true }, 'q'],
      ['CalendarEvent/get', {
        accountId: jmap,
        '#ids': { resultOf: 'q', name: 'CalendarEvent/query', path: '/ids' },
        properties: EVENT_PROPERTIES,
      }, 'g'],
    ], calendarUsing(ctx.session));
    const query = responseFor(response, 'q')[1];
    const ids = query.ids as string[];
    const list = responseFor(response, 'g')[1].list as CalendarObject[];
    if (!(await hydrateTaskSortOrders(ctx, jmap, list))) return false;
    cursor.position += ids.length;
    // A server may give fewer than asked for: a short page ends it only when the total is reached.
    const done = ids.length === 0 || (ids.length < page && !(typeof query.total === 'number' && cursor.position < query.total));
    ctx.db.transaction(() => {
      for (const event of list) storeEvent(ctx, jmap, event, cursor.gen);
      if (!done) ctx.setSyncState(jmap, 'CalendarEvent', { cursor: { ...cursor } });
    });
    if (done && !(await finishFullList(ctx, jmap, cursor))) return false;
    ctx.emit({ type: 'progress', account: ctx.account, area: 'calendar', phase: 'list', done: cursor.position, total: null });
    if (done) {
      ctx.emit({ type: 'changed', account: ctx.account, collections: ['CalendarEvent'] });
      return true;
    }
  }
}

/**
 * A delete during paging moves later objects across a page boundary, so what this
 * pass didn't see may still be there. Asks for it by id, and only what the server
 * says it doesn't have goes. False when stopped.
 */
async function finishFullList(ctx: SyncContext, jmap: string, cursor: ListCursor): Promise<boolean> {
  const unseen = ctx.db.all<{ id: string }>('SELECT id FROM calendar_event WHERE jmap = ? AND gen < ?', [jmap, cursor.gen])
    .map((row) => row.id)
    .filter((id) => !isStandInId(id));
  const found: CalendarObject[] = [];
  const gone: string[] = [];
  const size = pageSize(ctx);
  for (let i = 0; i < unseen.length; i += size) {
    if (ctx.stopped()) return false;
    const response = await ctx.transport.request([['CalendarEvent/get', {
      accountId: jmap,
      ids: unseen.slice(i, i + size),
      properties: EVENT_PROPERTIES,
    }, 'g']], calendarUsing(ctx.session));
    const [, result] = responseFor(response, 'g');
    found.push(...result.list as CalendarObject[]);
    gone.push(...result.notFound as string[]);
  }
  if (!(await hydrateTaskSortOrders(ctx, jmap, found))) return false;
  ctx.db.transaction(() => {
    for (const event of found) storeEvent(ctx, jmap, event, cursor.gen);
    for (const id of gone) applyServerDestroy(ctx, jmap, id);
    metaSet(ctx.db, taskOrderBackfillKey(jmap), '1');
    ctx.setSyncState(jmap, 'CalendarEvent', { state: cursor.captured, phase: null, cursor: null });
  });
  return true;
}

/**
 * One-time backfill for pre-existing local stores created before #2626: fetches
 * `X-APPLE-SORT-ORDER` for already-kept tasks and marks the account done in
 * `meta` so subsequent syncs skip it. False when stopped.
 */
async function backfillTaskSortOrders(ctx: SyncContext, jmap: string): Promise<boolean> {
  if (metaGet(ctx.db, taskOrderBackfillKey(jmap)) === '1') return true;
  const rows = ctx.db.all<{ id: string; json: string }>(
    'SELECT id, json FROM calendar_event WHERE jmap = ? AND is_task = 1',
    [jmap],
  ).filter((row) => !isStandInId(row.id));
  const toHydrate: CalendarObject[] = [];
  for (const row of rows) {
    const obj = JSON.parse(row.json) as CalendarObject;
    if (obj.iCalendar === undefined) toHydrate.push(obj);
  }
  if (toHydrate.length > 0 && !(await hydrateTaskSortOrders(ctx, jmap, toHydrate))) return false;
  let updated = 0;
  ctx.db.transaction(() => {
    for (const obj of toHydrate) {
      if (obj.iCalendar === undefined) continue;
      const current = eventRow(ctx.db, jmap, obj.id);
      if (!current) continue;
      const shown = JSON.parse(current.json) as CalendarObject;
      shown.iCalendar = obj.iCalendar;
      const server = current.server_json ? (JSON.parse(current.server_json) as CalendarObject) : null;
      if (server) server.iCalendar = obj.iCalendar;
      writeEvent(ctx.db, jmap, { shown, server, hidden: current.hidden === 1, gen: current.gen });
      updated += 1;
    }
    metaSet(ctx.db, taskOrderBackfillKey(jmap), '1');
  });
  if (updated > 0) ctx.emit({ type: 'changed', account: ctx.account, collections: ['CalendarEvent'] });
  return true;
}

async function syncDelta(ctx: SyncContext, jmap: string, since: string, target: string | null): Promise<'done' | 'resync' | 'stopped'> {
  let stoppedInApply = false;
  const outcome = await runChangesLoop({
    transport: ctx.transport,
    type: 'CalendarEvent',
    jmap,
    using: calendarUsing(ctx.session),
    since,
    target,
    stopped: ctx.stopped,
    apply: async (page) => {
      const ids = [...page.created, ...page.updated];
      const fetched: CalendarObject[] = [];
      const size = pageSize(ctx);
      for (let i = 0; i < ids.length; i += size) {
        if (ctx.stopped()) {
          stoppedInApply = true;
          return;
        }
        const response = await ctx.transport.request([['CalendarEvent/get', {
          accountId: jmap,
          ids: ids.slice(i, i + size),
          properties: EVENT_PROPERTIES,
        }, 'g']], calendarUsing(ctx.session));
        fetched.push(...responseFor(response, 'g')[1].list as CalendarObject[]);
      }
      if (!(await hydrateTaskSortOrders(ctx, jmap, fetched))) {
        stoppedInApply = true;
        return;
      }
      ctx.db.transaction(() => {
        const gen = currentGen(ctx.db, jmap);
        for (const event of fetched) storeEvent(ctx, jmap, event, gen);
        for (const id of page.destroyed) applyServerDestroy(ctx, jmap, id);
        ctx.setSyncState(jmap, 'CalendarEvent', { state: page.newState });
      });
      if (ids.length + page.destroyed.length > 0) ctx.emit({ type: 'changed', account: ctx.account, collections: ['CalendarEvent'] });
    },
  });
  if (stoppedInApply || outcome.outcome === 'stopped') return 'stopped';
  if (outcome.outcome === 'resync') return 'resync';
  return 'done';
}

/** False when stopped before catching up. */
async function syncEvents(ctx: SyncContext, jmap: string): Promise<boolean> {
  if (ctx.stopped()) return false;
  const sync = ctx.syncState(jmap, 'CalendarEvent');
  let cursor = sync.phase === 'list' ? sync.cursor as unknown as ListCursor : null;
  if (!cursor && !sync.state) cursor = await startFullList(ctx, jmap);
  if (!cursor && sync.state) {
    const outcome = await syncDelta(ctx, jmap, sync.state, sync.target);
    if (outcome === 'stopped') return false;
    if (outcome === 'resync') cursor = await startFullList(ctx, jmap);
  }
  if (cursor) {
    if (!(await runFullList(ctx, jmap, cursor))) return false;
    // What changed while paging.
    const after = ctx.syncState(jmap, 'CalendarEvent');
    if (after.state && (await syncDelta(ctx, jmap, after.state, after.target)) === 'stopped') return false;
  }
  return backfillTaskSortOrders(ctx, jmap);
}

/** Single events that aged out of the window. The window moves on without any change on the server. */
function pruneOld(ctx: SyncContext, jmap: string): number {
  return ctx.db.run(
    `DELETE FROM calendar_event WHERE jmap = ? AND is_series = 0 AND is_task = 0 AND end_ms IS NOT NULL AND end_ms < ?
       AND NOT EXISTS (SELECT 1 FROM calendar_pending p WHERE p.jmap = calendar_event.jmap AND p.record_id = calendar_event.id)`,
    [jmap, ctx.now() - pastWindowMs(ctx.scope)],
  ).changes;
}

/**
 * Tighter: old single events go now, without the server. Wider: they weren't
 * kept and no /changes will name them, so the next pass lists everything again.
 */
export function applyCalendarScope(ctx: SyncContext, { previous, next }: ScopeChange): void {
  const jmaps = ctx.db.all<{ jmap: string }>('SELECT DISTINCT jmap FROM calendar_event').map((row) => row.jmap);
  const removed = jmaps.reduce((sum, jmap) => sum + pruneOld(ctx, jmap), 0);
  if (removed > 0) ctx.emit({ type: 'changed', account: ctx.account, collections: ['CalendarEvent'] });
  if (!previous || pastWindowMs(next) <= pastWindowMs(previous)) return;
  ctx.db.transaction(() => {
    for (const { jmap } of ctx.db.all<{ jmap: string }>("SELECT jmap FROM sync_state WHERE type = 'CalendarEvent'")) {
      ctx.setSyncState(jmap, 'CalendarEvent', { state: null, phase: null, cursor: null });
    }
  });
}

/**
 * The session no longer lists this account: nothing of it stays on the device,
 * and its waiting writes can't go anywhere.
 */
export function forgetCalendar(ctx: SyncContext, jmap: string): void {
  ctx.db.transaction(() => {
    for (;;) {
      const row = ctx.db.get<PendingRow>('SELECT * FROM calendar_pending WHERE jmap = ? ORDER BY seq LIMIT 1', [jmap]);
      if (!row) break;
      recordConflict(ctx, row, 'destroyedOnServer', { type: 'accountNotFound' });
    }
    ctx.db.run('DELETE FROM calendar_event WHERE jmap = ?', [jmap]);
    ctx.db.run('DELETE FROM calendar_id_map WHERE jmap = ?', [jmap]);
    metaSet(ctx.db, syntheticIdsKey(jmap), null);
    metaSet(ctx.db, taskOrderBackfillKey(jmap), null);
  });
  ctx.emit({ type: 'changed', account: ctx.account, collections: ['Calendar', 'CalendarEvent'] });
}

// A sync and a flush must not interleave. Our own write coming back through
// /changes while it's still pending would read as someone else's change.
const queues = new WeakMap<StorageAdapter, Promise<unknown>>();

function oneAtATime<T>(db: StorageAdapter, work: () => Promise<T>): Promise<T> {
  const next = (queues.get(db) ?? Promise.resolve()).catch(() => {}).then(work);
  queues.set(db, next);
  return next;
}

async function syncAndSend(ctx: SyncContext, jmap: string): Promise<FlushTally> {
  const none: FlushTally = { sent: 0, conflicts: 0 };
  if (!(await syncEvents(ctx, jmap)) || ctx.stopped()) return none;
  const tally = await sendPending(ctx, jmap);
  if (tally.sent > 0 && !ctx.stopped()) await syncEvents(ctx, jmap);
  return tally;
}

export const calendarSyncer: Syncer = {
  name: 'calendar',
  capability: CALENDARS_CAPABILITY,
  async run(ctx, jmap) {
    if (!(await syncCalendars(ctx, jmap)) || ctx.stopped()) return;
    await oneAtATime(ctx.db, () => syncAndSend(ctx, jmap));
    pruneOld(ctx, jmap);
  },
};

export interface FlushResult extends FlushTally {
  /** Writes still waiting: the network went away, or the server had a bad moment. */
  pending: number;
}

/**
 * `calendar.flush`: catches up with the server, so a write that collides with
 * a change there is found, then sends every pending write. Doesn't throw for a
 * lost connection: what wasn't sent stays pending.
 */
export function flushCalendar(ctx: SyncContext): Promise<FlushResult> {
  return oneAtATime(ctx.db, async () => {
    for (const jmap of await accountsToForget(ctx)) forgetCalendar(ctx, jmap);
    const accounts = ctx.db.all<{ jmap: string }>('SELECT DISTINCT jmap FROM calendar_pending').map((row) => row.jmap);
    const total: FlushTally = { sent: 0, conflicts: 0 };
    for (const jmap of accounts) {
      try {
        const tally = await syncAndSend(ctx, jmap);
        total.sent += tally.sent;
        total.conflicts += tally.conflicts;
      } catch (error) {
        // No network, no credentials: no point in trying the other accounts.
        if (error instanceof TransportError && (error.kind === 'network' || error.kind === 'auth')) break;
        // Anything else is about this account, whose writes stay pending.
        if (!(error instanceof TransportError) && !(error instanceof JmapMethodError)) throw error;
      }
    }
    const pending = Number(ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM calendar_pending')?.n ?? 0);
    return { ...total, pending };
  });
}
