import { describe, it, expect, vi, beforeEach } from 'vitest';
import { JMAPClient } from '../jmap/client';
import type { CalendarTask } from '../jmap/types';
import { useSettingsStore } from '@/stores/settings-store';
import { jmapErrorType } from '../jmap/core/errors';
import wire from './fixtures/stalwart-task-due-wire.json';

function makeSession() {
  return {
    capabilities: { 'urn:ietf:params:jmap:core': {}, 'urn:ietf:params:jmap:calendars': {} },
    accounts: {
      'acct-1': { name: 'test', isPersonal: true, accountCapabilities: { 'urn:ietf:params:jmap:calendars': {} } },
    },
    primaryAccounts: { 'urn:ietf:params:jmap:mail': 'acct-1', 'urn:ietf:params:jmap:calendars': 'acct-1' },
    apiUrl: 'https://mail.example.com/jmap/api',
    downloadUrl: 'https://mail.example.com/jmap/download/{accountId}/{blobId}/{name}',
    uploadUrl: 'https://mail.example.com/jmap/upload/{accountId}/',
    eventSourceUrl: '',
  };
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

type Call = { method: string; args: Record<string, unknown> };

const isBareDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

/**
 * Whether Stalwart keeps a task due of this shape in the stored iCalendar,
 * read from recorded round trips: it echoes a bare date over JMAP but writes
 * no DUE, so CalDAV clients lose the date.
 */
function stalwartKeepsDue(due: string): boolean {
  const rows = wire.allDayTaskDue.filter((row) => row.write.patch && isBareDate(row.write.patch.due) === isBareDate(due));
  if (rows.length === 0) throw new Error(`no recorded round trip for a due like ${due}`);
  return rows.every((row) => row.icalDue !== null);
}

/** What the task modal sends on save: every field, here for an all-day task. */
const modalPayload = (due: string | null): Partial<CalendarTask> => ({
  '@type': 'Task',
  title: 'Pay rent',
  description: '',
  due,
  showWithoutTime: true,
  priority: 0,
  progress: 'needs-action',
  calendarIds: { 'cal-1': true },
});

describe('JMAPClient task operations (#958)', () => {
  let client: JMAPClient;
  let sentCalls: Call[];

  beforeEach(() => {
    sentCalls = [];
    client = new JMAPClient('https://mail.example.com', 'test', 'pass');
    // Simulate active session
    (client as unknown as { session: unknown; accountId: string; apiUrl: string }).session = makeSession();
    (client as unknown as { accountId: string }).accountId = 'acct-1';
    (client as unknown as { apiUrl: string }).apiUrl = 'https://mail.example.com/jmap/api';
    (client as unknown as { accounts: Record<string, unknown> }).accounts = makeSession().accounts;

    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse((init?.body as string) || '{}');
      const calls = (body.methodCalls || []) as [string, Record<string, unknown>, string][];
      const methodResponses: [string, Record<string, unknown>, string][] = [];

      for (const [method, args, tag] of calls) {
        sentCalls.push({ method, args });

        if (method === 'CalendarEvent/set') {
          const update = args.update as Record<string, unknown> | undefined;
          const create = args.create as Record<string, unknown> | undefined;
          const updated: Record<string, unknown> = {};
          const created: Record<string, unknown> = {};

          if (update) {
            for (const id of Object.keys(update)) {
              updated[id] = { id };
            }
          }
          if (create) {
            for (const id of Object.keys(create)) {
              created[id] = { id: 'created-id-123' };
            }
          }

          methodResponses.push(['CalendarEvent/set', { updated, created, notUpdated: {}, notCreated: {} }, tag]);
        } else if (method === 'CalendarEvent/get') {
          methodResponses.push([
            'CalendarEvent/get',
            {
              list: [
                {
                  id: 'created-id-123',
                  '@type': 'Task',
                  uid: 'uid-123',
                  title: 'Task Title',
                  progress: 'needs-action',
                  calendarIds: { 'cal-1': true },
                },
              ],
              notFound: [],
            },
            tag,
          ]);
        }
      }

      return jsonResponse({ methodResponses });
    }));
  });

  it('updateCalendarTask strips progressUpdated before sending CalendarEvent/set (#958)', async () => {
    const updates: Partial<CalendarTask> & { progressUpdated?: string | null } = {
      progress: 'completed',
      progressUpdated: '2026-09-06T12:00:00Z',
    };

    await client.updateCalendarTask('task-123', updates as Partial<CalendarTask>);

    const setCall = sentCalls.find((c) => c.method === 'CalendarEvent/set');
    expect(setCall).toBeDefined();

    const updatePayload = (setCall?.args.update as Record<string, Record<string, unknown>>)?.['task-123'];
    expect(updatePayload).toBeDefined();
    expect(updatePayload.progress).toBe('completed');
    expect(updatePayload).not.toHaveProperty('progressUpdated');
  });

  it('createCalendarTask strips progressUpdated before sending CalendarEvent/set', async () => {
    const task: Partial<CalendarTask> & { progressUpdated?: string | null } = {
      title: 'New Task',
      progress: 'needs-action',
      progressUpdated: '2026-09-06T12:00:00Z',
    };

    await client.createCalendarTask(task as Partial<CalendarTask>);

    const setCall = sentCalls.find((c) => c.method === 'CalendarEvent/set');
    expect(setCall).toBeDefined();

    const createPayload = (setCall?.args.create as Record<string, Record<string, unknown>>)?.['new-task'];
    expect(createPayload).toBeDefined();
    expect(createPayload['@type']).toBe('Task');
    expect(createPayload.title).toBe('New Task');
    expect(createPayload).not.toHaveProperty('progressUpdated');
  });

  it('getCalendarTasks fails instead of returning no tasks when the server refuses the query', async () => {
    vi.mocked(globalThis.fetch).mockImplementation(async () => jsonResponse({
      methodResponses: [['error', { type: 'serverFail', description: 'Store unavailable' }, '0']],
    }));

    await expect(client.getCalendarTasks()).rejects.toThrow(/Store unavailable/);
  });

  it('getCalendarTasks reads only the tasks in full, the events just far enough to tell them apart', async () => {
    const stored: Record<string, unknown>[] = [
      { id: 'e1', '@type': 'Event', title: 'Meeting' },
      { id: 't1', '@type': 'Task', title: 'Pay rent' },
      { id: 't2', due: '2026-01-05T00:00:00', title: 'From CalDAV, no type' },
    ];
    const gets: { ids: string[]; properties: string[] }[] = [];
    vi.mocked(globalThis.fetch).mockImplementation(async (_url, init) => {
      const [[method, args, tag]] = JSON.parse(init!.body as string).methodCalls;
      if (method === 'CalendarEvent/query') return jsonResponse({ methodResponses: [[method, { ids: stored.map((o) => o.id) }, tag]] });
      // An empty `ids` is the time zone check.
      if (args.ids.length) gets.push(args);
      const list = stored.filter((o) => args.ids.includes(o.id))
        .map((o) => Object.fromEntries(Object.entries(o).filter(([key]) => args.properties.includes(key))));
      return jsonResponse({ methodResponses: [[method, { list, notFound: [] }, tag]] });
    });

    const tasks = await client.getCalendarTasks();

    expect(tasks.map((t) => t.title)).toEqual(['Pay rent', 'From CalDAV, no type']);
    const full = gets.filter((get) => get.properties.includes('title'));
    expect(full.flatMap((get) => get.ids)).toEqual(['t1', 't2']);
  });

  it('createCalendarTask fails with the error type when the server refuses the whole call', async () => {
    vi.mocked(globalThis.fetch).mockImplementation(async () => jsonResponse({
      methodResponses: [['error', { type: 'invalidArguments', description: 'Invalid calendar id' }, '0']],
    }));

    const error = await client.createCalendarTask({ title: 'New Task' }).then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('Invalid calendar id');
    expect(jmapErrorType(error)).toBe('invalidArguments');
  });

  const sentTask = (kind: 'create' | 'update', key: string) => {
    const setCall = sentCalls.find((c) => c.method === 'CalendarEvent/set');
    return (setCall?.args[kind] as Record<string, Record<string, unknown>>)[key];
  };

  it.each([
    ['createCalendarTask', 'create', 'new-task', (c: JMAPClient) => c.createCalendarTask(modalPayload('2026-10-07'))],
    ['updateCalendarTask', 'update', 'task-1', (c: JMAPClient) => c.updateCalendarTask('task-1', modalPayload('2026-10-07'))],
  ] as const)('%s sends an all-day due as a LocalDateTime, which Stalwart keeps in the iCalendar', async (_name, kind, key, write) => {
    await write(client);

    const due = sentTask(kind, key).due as string;
    expect(due).toBe('2026-10-07T00:00:00');
    expect(stalwartKeepsDue(due)).toBe(true);
  });

  // Timed tasks need a zone for consistent CalDAV and ActiveSync
  // due times (#1974).
  it.each([
    ['afternoon', '2026-12-03T17:00:00'],
    ['midnight', '2026-12-03T00:00:00'],
  ])('creates a timed task with the user time zone (%s)', async (_season, due) => {
    const previous = useSettingsStore.getState().timeZone;
    useSettingsStore.setState({ timeZone: 'Europe/Berlin' });

    try {
      await client.createCalendarTask({
        ...modalPayload(due),
        showWithoutTime: false,
      });

      expect(sentTask('create', 'new-task')).toMatchObject({
        due,
        showWithoutTime: false,
        timeZone: 'Europe/Berlin',
      });
    } finally {
      useSettingsStore.setState({ timeZone: previous });
    }
  });

  it('preserves the explicit time zone of a timed task', async () => {
    const previous = useSettingsStore.getState().timeZone;
    useSettingsStore.setState({ timeZone: 'Europe/Berlin' });

    try {
      await client.createCalendarTask({
        ...modalPayload('2026-12-03T17:00:00'),
        showWithoutTime: false,
        timeZone: 'America/New_York',
      });

      expect(sentTask('create', 'new-task')).toMatchObject({
        due: '2026-12-03T17:00:00',
        timeZone: 'America/New_York',
      });
    } finally {
      useSettingsStore.setState({ timeZone: previous });
    }
  });

  it('does not assign a time zone to an all-day task', async () => {
    await client.createCalendarTask(modalPayload('2026-12-03'));
    expect(sentTask('create', 'new-task').timeZone ?? null).toBeNull();
  });

  it('does not assign a time zone to an undated task', async () => {
    await client.createCalendarTask(modalPayload(null));
    expect(sentTask('create', 'new-task').timeZone ?? null).toBeNull();
  });

  it('does not change the time zone when completing a task', async () => {
    await client.updateCalendarTask('task-1', { progress: 'completed' });
    expect(sentTask('update', 'task-1')).not.toHaveProperty('timeZone');
  });

  it('completes a bare start date as well and leaves a due with a time alone', async () => {
    await client.updateCalendarTask('task-1', { start: '2026-10-01', due: '2026-10-14T09:30:00' });
    expect(sentTask('update', 'task-1')).toMatchObject({ start: '2026-10-01T00:00:00', due: '2026-10-14T09:30:00' });
  });

  it('keeps a cleared due cleared', async () => {
    await client.updateCalendarTask('task-1', modalPayload(null));
    expect(sentTask('update', 'task-1').due).toBeNull();
  });

  // An RRULE needs a DTSTART (RFC 5545), and servers drop a task's
  // recurrenceRule without a `start`, silently. A new recurring task the form
  // sends with a due only starts at that due.
  const weekly = { recurrenceRules: [{ '@type': 'RecurrenceRule', frequency: 'weekly' } as never] };
  it('createCalendarTask anchors a new recurring task without start at its due, so the server keeps the rule', async () => {
    await client.createCalendarTask({ ...modalPayload('2026-11-10'), ...weekly });
    expect(sentTask('create', 'new-task')).toMatchObject({ start: '2026-11-10T00:00:00', due: '2026-11-10T00:00:00', recurrenceRule: { frequency: 'weekly' } });
  });

  it('updateCalendarTask does not invent a start when the patch has no start', async () => {
    await client.updateCalendarTask('task-1', { ...modalPayload('2026-11-10'), ...weekly });
    expect(sentTask('update', 'task-1')).not.toHaveProperty('start');
  });

  it('gives a task without recurrence no start', async () => {
    await client.createCalendarTask(modalPayload('2026-11-10'));
    expect(sentTask('create', 'new-task')).not.toHaveProperty('start');
  });

  it('keeps a start the recurring task already has', async () => {
    await client.updateCalendarTask('task-1', { ...modalPayload('2026-11-10T09:00:00'), start: '2026-11-03T09:00:00', ...weekly });
    expect(sentTask('update', 'task-1').start).toBe('2026-11-03T09:00:00');
  });
});

describe('JMAPClient tasks in shared calendars (#1204)', () => {
  let client: JMAPClient;
  let sentCalls: Call[];

  // Tasks per account as the server stores them (bare ids).
  const serverTasks: Record<string, Record<string, unknown>[]> = {
    'acct-1': [{ id: 'own-1', '@type': 'Task', uid: 'uid-own', title: 'Mine', progress: 'needs-action', calendarIds: { 'cal-1': true }, created: '2026-10-01T00:00:00Z', isDraft: false, isOrigin: true, locations: { l1: { '@type': 'Location', name: 'Desk' } } },
      // Saved by a client that sent a bare date: Stalwart echoes it as such.
      { id: 'own-2', '@type': 'Task', uid: 'uid-due', title: 'Dated', progress: 'needs-action', calendarIds: { 'cal-1': true }, due: wire.allDayTaskDue[0].jmapAfter.due, showWithoutTime: true }],
    'acct-2': [{ id: 'shared-1', '@type': 'Task', uid: 'uid-shared', title: 'Theirs', progress: 'needs-action', calendarIds: { 'cal-s': true } }],
  };

  beforeEach(() => {
    sentCalls = [];
    const session = makeSession();
    session.accounts = {
      ...session.accounts,
      'acct-2': { name: 'owner', isPersonal: false, accountCapabilities: { 'urn:ietf:params:jmap:calendars': {} } },
    } as typeof session.accounts;
    client = new JMAPClient('https://mail.example.com', 'test', 'pass');
    (client as unknown as { session: unknown }).session = session;
    (client as unknown as { accountId: string }).accountId = 'acct-1';
    (client as unknown as { apiUrl: string }).apiUrl = session.apiUrl;
    (client as unknown as { accounts: Record<string, unknown> }).accounts = session.accounts;

    let lastCreated: Record<string, unknown> | null = null;
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse((init?.body as string) || '{}');
      const calls = (body.methodCalls || []) as [string, Record<string, unknown>, string][];
      const methodResponses: [string, Record<string, unknown>, string][] = [];
      for (const [method, args, tag] of calls) {
        sentCalls.push({ method, args });
        const list = serverTasks[args.accountId as string] ?? [];
        if (method === 'CalendarEvent/query') {
          const filter = args.filter as { uid?: string } | undefined;
          const matched = filter?.uid ? list.filter((t) => t.uid === filter.uid) : list;
          methodResponses.push([method, { ids: matched.map((t) => t.id) }, tag]);
        } else if (method === 'CalendarEvent/get') {
          const ids = args.ids as string[];
          const found = list.filter((t) => ids.includes(t.id as string));
          // A freshly created task is fetched back by its new id.
          const fresh = ids.includes('new-id')
            ? [{ ...(lastCreated ?? { '@type': 'Task', uid: 'uid-own', title: 'Mine', progress: 'needs-action', calendarIds: { 'cal-s': true } }), id: 'new-id' }]
            : [];
          methodResponses.push([method, { list: [...found, ...fresh], notFound: [] }, tag]);
        } else if (method === 'CalendarEvent/set') {
          const createMap = args.create as Record<string, Record<string, unknown>> | undefined;
          if (createMap?.['new-task']) lastCreated = createMap['new-task'];
          const created = createMap ? { 'new-task': { id: 'new-id' } } : {};
          const updated = Object.fromEntries(Object.keys((args.update as object) ?? {}).map((id) => [id, null]));
          methodResponses.push([method, { created, updated, destroyed: args.destroy ?? [] }, tag]);
        }
      }
      return jsonResponse({ methodResponses });
    }));
  });

  it('lists tasks from shared accounts with namespaced ids and calendarIds', async () => {
    const tasks = await client.getCalendarTasks();
    const shared = tasks.find((t) => t.title === 'Theirs');
    expect(shared?.id).toBe('acct-2:shared-1');
    expect(shared?.calendarIds).toEqual({ 'acct-2:cal-s': true });
    expect(tasks.find((t) => t.title === 'Mine')?.id).toBe('own-1');
  });

  it('moves a task into a shared calendar by creating it there and destroying the original', async () => {
    const newId = await client.updateCalendarTask('own-1', { title: 'Mine', calendarIds: { 'acct-2:cal-s': true } });

    const sets = sentCalls.filter((c) => c.method === 'CalendarEvent/set');
    expect(sets).toHaveLength(2);
    const [create, destroy] = sets;
    expect(create.args.accountId).toBe('acct-2');
    const payload = (create.args.create as Record<string, Record<string, unknown>>)['new-task'];
    expect(payload.calendarIds).toEqual({ 'cal-s': true });
    expect(payload.uid).toBe('uid-own');
    expect(payload.locations).toEqual({ l1: { '@type': 'Location', name: 'Desk' } });
    for (const key of ['id', 'created', 'isDraft', 'isOrigin']) expect(payload).not.toHaveProperty(key);
    expect(destroy.args).toMatchObject({ accountId: 'acct-1', destroy: ['own-1'] });
    expect(newId).toBe('acct-2:new-id');
  });

  it.each([
    undefined,
    null,
    'Europe/Zurich',
  ])('preserves task time zone semantics when moving accounts (%s)', async (timeZone) => {
    const previous = useSettingsStore.getState().timeZone;
    useSettingsStore.setState({ timeZone: 'Europe/Berlin' });

    try {
      await client.updateCalendarTask('own-1', {
        calendarIds: { 'acct-2:cal-s': true },
        due: '2026-12-03T17:00:00',
        showWithoutTime: false,
        timeZone,
      });

      const create = sentCalls.find(
        (c) => c.method === 'CalendarEvent/set' && c.args.create,
      );
      const payload = (create?.args.create as Record<string, Record<string, unknown>>)['new-task'];

      expect(payload.due).toBe('2026-12-03T17:00:00');
      expect(payload.timeZone ?? null).toBe(timeZone ?? null);
    } finally {
      useSettingsStore.setState({ timeZone: previous });
    }
  });

  it('moving a task with a bare due date to another account stores the due as a LocalDateTime', async () => {
    await client.updateCalendarTask('own-2', { calendarIds: { 'acct-2:cal-s': true } });

    const create = sentCalls.find((c) => c.method === 'CalendarEvent/set' && c.args.create);
    const due = (create?.args.create as Record<string, Record<string, unknown>>)['new-task'].due as string;
    expect(due).toBe('2026-10-14T00:00:00');
    expect(stalwartKeepsDue(due)).toBe(true);
  });

  it('updates a shared task in place in its own account with real ids', async () => {
    const id = await client.updateCalendarTask('acct-2:shared-1', { progress: 'completed', calendarIds: { 'acct-2:cal-s': true } });

    const sets = sentCalls.filter((c) => c.method === 'CalendarEvent/set');
    expect(sets).toHaveLength(1);
    expect(sets[0].args.accountId).toBe('acct-2');
    expect(sets[0].args.update).toEqual({ 'shared-1': { progress: 'completed', calendarIds: { 'cal-s': true } } });
    expect(id).toBe('acct-2:shared-1');
  });

  it('creates a task in a shared calendar in the owning account', async () => {
    const created = await client.createCalendarTask({ title: 'New', calendarIds: { 'acct-2:cal-s': true } });
    const set = sentCalls.find((c) => c.method === 'CalendarEvent/set');
    expect(set?.args.accountId).toBe('acct-2');
    expect((set?.args.create as Record<string, Record<string, unknown>>)['new-task'].calendarIds).toEqual({ 'cal-s': true });
    expect(created.id).toBe('acct-2:new-id');
  });

  it('fetches a single own task with recurrenceOverrides', async () => {
    const task = await client.getCalendarTask('own-1');
    const gets = sentCalls.filter((c) => c.method === 'CalendarEvent/get');
    expect(gets).toHaveLength(1);
    const get = gets[0];
    expect(get?.args.accountId).toBe('acct-1');
    expect(get?.args.ids).toEqual(['own-1']);
    expect(get?.args.properties).toContain('recurrenceOverrides');
    expect(task?.id).toBe('own-1');
    expect(task?.title).toBe('Mine');
  });

  it('fetches a single shared task from its owning account with namespaced ids', async () => {
    const task = await client.getCalendarTask('acct-2:shared-1');
    const get = sentCalls.find((c) => c.method === 'CalendarEvent/get');
    expect(get?.args.accountId).toBe('acct-2');
    expect(get?.args.ids).toEqual(['shared-1']);
    expect(task?.id).toBe('acct-2:shared-1');
    expect(task?.calendarIds).toEqual({ 'acct-2:cal-s': true });
    expect(task?.isShared).toBe(true);
  });

  it('returns null when getCalendarTask finds no matching task', async () => {
    const task = await client.getCalendarTask('does-not-exist');
    expect(task).toBeNull();
  });
});
