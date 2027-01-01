import { render, screen, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Calendar, CalendarTask } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import {
  disambiguateCalendarLabel,
  eventTargets,
  groupTaskCalendars,
  takesEvents,
  taskTargets,
} from '@/lib/calendar-targets';
import { parseCalendarCollectionComponents, davComponentsFor } from '@/lib/webdav/calendar-collection';
import { JMAPClient } from '@/lib/jmap/client';
import * as webdav from '@/lib/webdav/calendar-collection';
import { TaskModal } from '../task-modal';
import { CalendarSidebarPanel } from '../calendar-sidebar-panel';
import { TaskListView, defaultTaskList, taskListsOf, useTaskMenu } from '../task-list-view';
import { CalendarTaskChip } from '../task-chip';
import { filterTasksByCalendars } from '@/lib/calendar-tasks';
import { useCalendarErrorMessage } from '@/hooks/use-calendar-error-message';
import { jmapSetError } from '@/lib/jmap/core/errors';
import { useAccountStore } from '@/stores/account-store';
import { useCalendarStore } from '@/stores/calendar-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useTaskStore } from '@/stores/task-store';
import { clearDuplicateCalendars, getDuplicateCalendar } from '@/stores/calendar/slices/calendar-list';
import { setClientLookup } from '@/stores/client-registry';

const writeAll = {
  mayReadFreeBusy: true, mayReadItems: true, mayWriteAll: true, mayWriteOwn: true,
  mayUpdatePrivate: true, mayRSVP: true, mayShare: false, mayDelete: false,
};
const writeOwn = {
  mayReadFreeBusy: true, mayReadItems: true, mayWriteAll: false, mayWriteOwn: true,
  mayUpdatePrivate: false, mayRSVP: true, mayShare: false, mayDelete: false,
};
const readOnly = {
  mayReadFreeBusy: true, mayReadItems: true, mayWriteAll: false, mayWriteOwn: false,
  mayUpdatePrivate: false, mayRSVP: false, mayShare: false, mayDelete: false,
};

function makeCal(overrides: Partial<Calendar> & { id: string; name: string }): Calendar {
  return {
    color: '#3b82f6',
    sortOrder: 0,
    isSubscribed: true,
    isVisible: true,
    isDefault: false,
    includeInAvailability: 'all',
    defaultAlertsWithTime: null,
    defaultAlertsWithoutTime: null,
    timeZone: null,
    shareWith: null,
    myRights: writeAll,
    isShared: false,
    ...overrides,
  } as Calendar;
}

function makeTask(id: string, calendarId: string, extra: Partial<CalendarTask> = {}): CalendarTask {
  return {
    id,
    uid: `uid-${id}`,
    '@type': 'Task',
    calendarIds: { [calendarId]: true },
    title: `Task ${id}`,
    description: '',
    due: null,
    start: null,
    duration: null,
    timeZone: null,
    showWithoutTime: true,
    progress: 'needs-action',
    priority: 0,
    privacy: 'public',
    keywords: null,
    categories: null,
    color: null,
    created: null,
    updated: '2026-11-01T00:00:00Z',
    recurrenceRules: null,
    alerts: null,
    relatedTo: null,
    ...extra,
  } as CalendarTask;
}

function groupsOf(select: HTMLElement): Array<{ label: string; options: string[] }> {
  return Array.from(select.querySelectorAll('optgroup')).map((g) => ({
    label: g.getAttribute('label') ?? '',
    options: Array.from(g.querySelectorAll('option')).map((o) => o.textContent ?? ''),
  }));
}

beforeEach(() => {
  useAccountStore.setState({
    accounts: [
      { id: 'login-carol', email: 'carol@example.org', username: 'carol@example.org', displayName: 'Carol', label: 'Carol' },
    ] as never,
    activeAccountId: 'login-carol',
  });
  useCalendarStore.setState({ calendars: [], selectedCalendarIds: [], hiddenTaskListIds: [], viewMode: 'tasks' } as never);
  useSettingsStore.setState({ enableCalendarTasks: true, showTasksOnCalendar: true } as never);
  useTaskStore.setState({ tasks: [], accountClients: null } as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  clearDuplicateCalendars();
  setClientLookup(() => undefined);
  useAccountStore.setState({ accounts: [], activeAccountId: null });
  useTaskStore.setState({ tasks: [], accountClients: null } as never);
});

describe('taskTargets with shared accounts', () => {
  it('offers own lists first, then per writable shared account its task lists, default calendar, or first writable', () => {
    const ownDefault = makeCal({ id: 'b', name: 'Stalwart Calendar (carol@example.org)', isDefault: true, accountId: 'e', accountName: 'carol@example.org' });
    const teamDefault = makeCal({ id: 'f:b', originalId: 'b', name: 'Stalwart Calendar (team@example.org)', isDefault: true, isShared: true, accountId: 'f', accountName: 'team@example.org' });
    const teamSecond = makeCal({ id: 'f:c', originalId: 'c', name: 'Releases', isShared: true, accountId: 'f', accountName: 'team@example.org' });
    const aliceDefault = makeCal({ id: 'a:b', originalId: 'b', name: 'Calendar', isDefault: true, isShared: true, accountId: 'a', accountName: 'alice@example.org' });
    const aliceTodo = makeCal({ id: 'a:t', originalId: 't', name: 'Alice Todos', isTasksOnly: true, refusesEvents: true, isShared: true, accountId: 'a', accountName: 'alice@example.org' });
    const bobFirst = makeCal({ id: 'bob:p', originalId: 'p', name: 'Project', isShared: true, accountId: 'bob', accountName: 'bob@example.org', myRights: writeOwn });
    const bobSecond = makeCal({ id: 'bob:q', originalId: 'q', name: 'Later', isShared: true, accountId: 'bob', accountName: 'bob@example.org', myRights: writeAll });

    // Even when shared calendars appear earlier in the array, own lists come first.
    const result = taskTargets([teamSecond, teamDefault, aliceDefault, aliceTodo, bobFirst, bobSecond, ownDefault]);
    expect(result.map((c) => c.id)).toEqual(['b', 'f:b', 'a:t', 'bob:p']);
  });

  it('excludes read-only shares, subscriptions, company calendars and calendars that refuse tasks', () => {
    const ownEventsOnly = makeCal({ id: 'ev-own', name: 'Own EventsOnly', isDefault: true, refusesTasks: true });
    const own = makeCal({ id: 'b', name: 'Calendar' });
    const sharedReadOnly = makeCal({ id: 'ro:b', name: 'ReadOnly', isShared: true, accountId: 'ro', accountName: 'ro@example.org', myRights: readOnly });
    const sharedEventsOnly = makeCal({ id: 'ev:b', name: 'EventsOnly', isShared: true, accountId: 'ev', accountName: 'ev@example.org', refusesTasks: true });
    const sharedFeed = makeCal({ id: 'feed:b', name: 'Feed', isShared: true, accountId: 'feed', accountName: 'feed@example.org' });
    const company = makeCal({ id: 'co:b', name: 'Holidays', isCompany: true });

    const result = taskTargets([ownEventsOnly, own, sharedReadOnly, sharedEventsOnly, sharedFeed, company], (id) => id === 'feed:b');
    expect(result.map((c) => c.id)).toEqual(['b']);
  });

  it('keeps the user own fallback even when a shared calendar already holds tasks', () => {
    const own = makeCal({ id: 'b', name: 'Calendar', isDefault: true, accountId: 'e', accountName: 'carol@example.org' });
    const team = makeCal({ id: 'f:b', originalId: 'b', name: 'Stalwart Calendar (team@example.org)', isDefault: true, isShared: true, accountId: 'f', accountName: 'team@example.org' });

    const result = taskTargets([own, team], undefined, { holdingTasks: ['f:b'] });
    expect(result.map((c) => c.id)).toEqual(['b', 'f:b']);
  });
});

describe('TaskModal List field and preset', () => {
  it('groups own and shared lists under their account addresses, disambiguates duplicate Calendar names, and presets own list', () => {
    const own = makeCal({ id: 'b', name: 'Calendar', isDefault: true, accountId: 'e', accountName: 'carol@example.org' });
    const team = makeCal({ id: 'f:b', originalId: 'b', name: 'Calendar', isDefault: true, isShared: true, accountId: 'f', accountName: 'team@example.org' });

    render(<TaskModal calendars={[team, own]} onSave={vi.fn()} onClose={vi.fn()} />);
    const select = screen.getByLabelText('task_list_label') as HTMLSelectElement;
    expect(groupsOf(select)).toEqual([
      { label: 'carol@example.org', options: ['Calendar (carol@example.org)'] },
      { label: 'team@example.org', options: ['Calendar (team@example.org)'] },
    ]);
    expect(select.value).toBe('b');
  });

  it('never presets a shared calendar when own calendars cannot take tasks or arrive late, never saves empty id, and resets if a chosen list vanishes', () => {
    const ownEventsOnly = makeCal({ id: 'b', name: 'Calendar', isDefault: true, refusesTasks: true, accountId: 'e', accountName: 'carol@example.org' });
    const ownWritable = makeCal({ id: 'b2', name: 'Personal', isDefault: true, accountId: 'e', accountName: 'carol@example.org' });
    const team = makeCal({ id: 'f:b', originalId: 'b', name: 'Team', isDefault: true, isShared: true, accountId: 'f', accountName: 'team@example.org' });
    const onSave = vi.fn();

    // Case 1: own calendar refuses tasks, only team is writable -> stands on placeholder, Save asks for a list and does not save.
    const { rerender } = render(<TaskModal calendars={[ownEventsOnly, team]} onSave={onSave} onClose={vi.fn()} />);
    const select = screen.getByLabelText('task_list_label') as HTMLSelectElement;
    expect(select.value).toBe('');
    expect(select.options[0]?.textContent).toBe('task_list_placeholder');
    fireEvent.change(screen.getByPlaceholderText('tasks.title_placeholder'), { target: { value: 'Private' } });
    fireEvent.click(screen.getByRole('button', { name: 'tasks.save' }));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toBeTruthy();

    // Case 2: own writable calendar arrives while user hasn't picked -> adopts own default automatically.
    rerender(<TaskModal calendars={[ownWritable, team]} onSave={onSave} onClose={vi.fn()} />);
    expect((screen.getByLabelText('task_list_label') as HTMLSelectElement).value).toBe('b2');

    // Case 3: user chooses team, then team vanishes while own list remains -> keeps List field visible on placeholder with notice and never saves into own list silently.
    fireEvent.change(screen.getByLabelText('task_list_label'), { target: { value: 'f:b' } });
    expect((screen.getByLabelText('task_list_label') as HTMLSelectElement).value).toBe('f:b');
    rerender(<TaskModal calendars={[ownWritable]} onSave={onSave} onClose={vi.fn()} />);
    const afterVanish = screen.getByLabelText('task_list_label') as HTMLSelectElement;
    expect(afterVanish.value).toBe('');
    expect(screen.getByRole('alert')).toHaveTextContent('task_list_unavailable');
    fireEvent.click(screen.getByRole('button', { name: 'tasks.save' }));
    expect(onSave).not.toHaveBeenCalled();

    // Choosing ownWritable explicitly clears the notice and allows saving.
    fireEvent.change(afterVanish, { target: { value: 'b2' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'tasks.save' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ calendarIds: { b2: true } }));
  });

  it('keeps the List field on placeholder with a notice when a chosen target list loses write rights while editing, and keeps late-loaded untouched forms clean', () => {
    const own = makeCal({ id: 'b', name: 'Calendar', isDefault: true, accountId: 'e', accountName: 'carol@example.org' });
    const team = makeCal({ id: 'f:b', originalId: 'b', name: 'Team', isDefault: true, isShared: true, accountId: 'f', accountName: 'team@example.org' });
    const existing = makeTask('t1', 'b', { title: 'Move me' });
    const onSave = vi.fn();

    const { rerender, unmount } = render(<TaskModal task={existing} calendars={[own, team]} onSave={onSave} onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('task_list_label'), { target: { value: 'f:b' } });
    // Team becomes read-only while the edit form is open: never silently switch back to own `b`.
    rerender(<TaskModal task={existing} calendars={[own, { ...team, myRights: readOnly }]} onSave={onSave} onClose={vi.fn()} />);
    const select = screen.getByLabelText('task_list_label') as HTMLSelectElement;
    expect(select.value).toBe('');
    expect(screen.getByRole('alert')).toHaveTextContent('task_list_unavailable');
    fireEvent.click(screen.getByRole('button', { name: 'tasks.save' }));
    expect(onSave).not.toHaveBeenCalled();
    unmount();

    // Late calendar load on an untouched form must not mark it dirty.
    const onDraftChange = vi.fn();
    const late = render(<TaskModal calendars={[]} onSave={vi.fn()} onClose={vi.fn()} onDraftChange={onDraftChange} />);
    late.rerender(<TaskModal calendars={[own]} onSave={vi.fn()} onClose={vi.fn()} onDraftChange={onDraftChange} />);
    expect(onDraftChange).toHaveBeenLastCalledWith(null);
  });

  it('switches scope to all and disables single-occurrence scope when moving a recurring task to a shared list', () => {
    const own = makeCal({ id: 'b', name: 'Stalwart Calendar (carol@example.org)', isDefault: true, accountId: 'e', accountName: 'carol@example.org' });
    const team = makeCal({ id: 'f:b', originalId: 'b', name: 'Stalwart Calendar (team@example.org)', isDefault: true, isShared: true, accountId: 'f', accountName: 'team@example.org' });
    const recurring = makeTask('t1', 'b', {
      due: '2026-11-10',
      recurrenceRules: [{ '@type': 'RecurrenceRule', frequency: 'weekly' } as never],
    });

    render(<TaskModal task={recurring} calendars={[own, team]} onSave={vi.fn()} onClose={vi.fn()} />);
    const select = screen.getByLabelText('task_list_label') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'f:b' } });

    const scopeGroup = screen.getByTestId('series-scope');
    const radios = Array.from(scopeGroup.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    expect(radios.find((r) => r.value === 'this')?.disabled).toBe(true);
    expect(radios.find((r) => r.value === 'all')?.checked).toBe(true);
  });
});

describe('calm Tasks sidebar with shared lists', () => {
  const client = { getAccountId: () => 'e' } as unknown as IJMAPClient;

  it('keeps empty shared calendars (even VTODO-only ones) out of the sidebar and shows them under their owner heading once they hold a task', () => {
    const own = makeCal({ id: 'b', name: 'Stalwart Calendar (carol@example.org)', isDefault: true, isTasksOnly: true, accountId: 'e', accountName: 'carol@example.org' });
    const teamEmpty = makeCal({ id: 'f:b', originalId: 'b', name: 'Stalwart Calendar (team@example.org)', isDefault: true, isShared: true, accountId: 'f', accountName: 'team@example.org' });
    const aliceTodoEmpty = makeCal({ id: 'a:t', originalId: 't', name: 'Alice Todos', isTasksOnly: true, refusesEvents: true, isShared: true, accountId: 'a', accountName: 'alice@example.org' });

    expect(taskListsOf([own, teamEmpty, aliceTodoEmpty], []).map((c) => c.id)).toEqual(['b']);

    const { rerender } = render(
      <CalendarSidebarPanel calendars={[own, teamEmpty, aliceTodoEmpty]} selectedCalendarIds={[]} onToggleVisibility={vi.fn()} client={client} />,
    );
    const section = screen.getByTestId('task-lists-section');
    expect(within(section).queryByText('team@example.org')).toBeNull();

    // First task created in team: appears in the sidebar at once under team@example.org.
    useTaskStore.setState({ tasks: [makeTask('f:t1', 'f:b', { isShared: true, accountId: 'f' })] } as never);
    rerender(
      <CalendarSidebarPanel calendars={[own, teamEmpty, aliceTodoEmpty]} selectedCalendarIds={[]} onToggleVisibility={vi.fn()} client={client} />,
    );
    expect(within(section).getByText('team@example.org')).toBeInTheDocument();
    expect(within(section).getAllByTestId('task-list-item')).toHaveLength(2);

    // A VTODO-only task list (even when non-empty and writable) must not offer "Set as default".
    useTaskStore.setState({ tasks: [makeTask('a:t1', 'a:t', { isShared: true, accountId: 'a' })] } as never);
    rerender(
      <CalendarSidebarPanel calendars={[own, teamEmpty, aliceTodoEmpty]} selectedCalendarIds={[]} onToggleVisibility={vi.fn()} client={client} />,
    );
    fireEvent.contextMenu(within(section).getByText('Alice Todos'));
    expect(screen.queryByText('set_as_default')).toBeNull();
  });
});

describe('event form trap: shared calendar whose first entry is a task', () => {
  it('keeps a shared default calendar usable for events while holding only tasks, but excludes a shared VTODO-only calendar', () => {
    const own = makeCal({ id: 'b', name: 'Calendar', isDefault: true });
    const teamDefaultOnlyTasks = makeCal({ id: 'f:b', originalId: 'b', name: 'Team', isDefault: true, isShared: true, isTasksOnly: true, accountId: 'f', accountName: 'team@example.org' });
    const aliceOnlyNonDefault = makeCal({ id: 'a:p', originalId: 'p', name: 'Project', isDefault: false, isShared: true, isTasksOnly: true, accountId: 'a', accountName: 'alice@example.org' });
    const bobVtodoOnly = makeCal({ id: 'bob:t', originalId: 't', name: 'Bob Todos', isShared: true, isTasksOnly: true, refusesEvents: true, accountId: 'bob', accountName: 'bob@example.org' });

    const all = [own, teamDefaultOnlyTasks, aliceOnlyNonDefault, bobVtodoOnly];
    expect(takesEvents(teamDefaultOnlyTasks, all)).toBe(true);
    expect(takesEvents(aliceOnlyNonDefault, all)).toBe(true);
    expect(takesEvents(bobVtodoOnly, all)).toBe(false);
    expect(eventTargets(all).map((c) => c.id)).toEqual(['b', 'f:b', 'a:p']);
  });
});

describe('CalDAV component sets for shared accounts', () => {
  it('classifies shared VEVENT-only as refusesTasks and shared VTODO-only as isTasksOnly + refusesEvents without clashing with own home', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<D:multistatus xmlns:D="DAV:" xmlns:A="urn:ietf:params:xml:ns:caldav">
  <D:response><D:href>/dav/cal/carol%40example.org/default/</D:href><D:propstat><D:prop>
    <D:displayname>Stalwart Calendar (carol@example.org)</D:displayname>
    <D:resourcetype><D:collection/><A:calendar/></D:resourcetype>
    <A:supported-calendar-component-set><A:comp name="VEVENT"/><A:comp name="VTODO"/></A:supported-calendar-component-set>
  </D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>
  <D:response><D:href>/dav/cal/alice%40example.org/ev-only/</D:href><D:propstat><D:prop>
    <D:displayname>Meetings Only</D:displayname>
    <D:resourcetype><D:collection/><A:calendar/></D:resourcetype>
    <A:supported-calendar-component-set><A:comp name="VEVENT"/></A:supported-calendar-component-set>
  </D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>
  <D:response><D:href>/dav/cal/alice%40example.org/todo-only/</D:href><D:propstat><D:prop>
    <D:displayname>Shared Todos</D:displayname>
    <D:resourcetype><D:collection/><A:calendar/></D:resourcetype>
    <A:supported-calendar-component-set><A:comp name="VTODO"/></A:supported-calendar-component-set>
  </D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>
</D:multistatus>`;

    const parsed = parseCalendarCollectionComponents(xml, 'https://mail.example.org/dav/cal/carol%40example.org/');
    expect(davComponentsFor({ id: 'g', name: 'Meetings Only' }, parsed, [{ name: 'Meetings Only' }], 'alice@example.org')).toEqual(['VEVENT']);
    expect(davComponentsFor({ id: 'h', name: 'Shared Todos' }, parsed, [{ name: 'Shared Todos' }], 'alice@example.org')).toEqual(['VTODO']);
    expect(davComponentsFor({ id: 'g', name: 'Meetings Only' }, parsed, [{ name: 'Meetings Only' }])).toBeUndefined();

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({
      capabilities: { 'urn:ietf:params:jmap:core': {}, 'urn:ietf:params:jmap:calendars': {} },
      accounts: {
        e: { name: 'carol@example.org', isPersonal: true, accountCapabilities: { 'urn:ietf:params:jmap:calendars': {} } },
        c: { name: 'alice@example.org', isPersonal: false, accountCapabilities: { 'urn:ietf:params:jmap:calendars': {} } },
      },
      primaryAccounts: { 'urn:ietf:params:jmap:mail': 'e', 'urn:ietf:params:jmap:calendars': 'e' },
      apiUrl: 'https://mail.example.org/jmap/',
      downloadUrl: '', uploadUrl: '', eventSourceUrl: '',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

    const client = new JMAPClient('https://mail.example.org', 'carol@example.org', 'pw');
    await client.connect();
    fetchSpy.mockReset();
    fetchSpy.mockImplementation(async (_url, init) => {
      const [[method, args, tag]] = JSON.parse(String(init?.body ?? '{}')).methodCalls;
      if (method === 'Calendar/get') {
        const list = args.accountId === 'e'
          ? [{ id: 'b', name: 'Stalwart Calendar (carol@example.org)', isDefault: true }]
          : [{ id: 'g', name: 'Meetings Only' }, { id: 'h', name: 'Shared Todos' }];
        return new Response(JSON.stringify({ methodResponses: [['Calendar/get', { list }, tag]] }), { status: 200 });
      }
      return new Response(JSON.stringify({ methodResponses: [[method, { ids: [], list: [] }, tag]] }), { status: 200 });
    });
    vi.spyOn(webdav, 'fetchCalendarCollectionComponents').mockResolvedValue(parsed);

    const cals = await client.getAllCalendars();
    const byId = Object.fromEntries(cals.map((c) => [c.id, c]));
    expect(byId['c:g']).toMatchObject({ refusesTasks: true, isTasksOnly: false });
    expect(byId['c:h']).toMatchObject({ isTasksOnly: true, refusesEvents: true });
    expect(byId['b']).toMatchObject({ isTasksOnly: false });
    expect(byId['b'].refusesTasks).toBeUndefined();
    client.disconnect();
  });

  it('prevents collection id "name:Work" from colliding with display name "Work" and ignores deeper or off-root hrefs', () => {
    const xml = `<?xml version="1.0"?>
<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:response>
    <D:href>/dav/cal/alice%40example.org/name:Work/</D:href>
    <D:propstat><D:prop>
      <D:displayname>Decoy</D:displayname>
      <D:resourcetype><D:collection/><C:calendar/></D:resourcetype>
      <C:supported-calendar-component-set><C:comp name="VTODO"/></C:supported-calendar-component-set>
    </D:prop></D:propstat>
  </D:response>
  <D:response>
    <D:href>/dav/cal/team%40example.org/default/</D:href>
    <D:propstat><D:prop>
      <D:displayname>Team</D:displayname>
      <D:resourcetype><D:collection/><C:calendar/></D:resourcetype>
      <C:supported-calendar-component-set><C:comp name="VEVENT"/><C:comp name="VTODO"/></C:supported-calendar-component-set>
    </D:prop></D:propstat>
  </D:response>
  <D:response>
    <D:href>/dav/cal/mallory%40example.org/team%40example.org/default/</D:href>
    <D:propstat><D:prop>
      <D:displayname>Team</D:displayname>
      <D:resourcetype><D:collection/><C:calendar/></D:resourcetype>
      <C:supported-calendar-component-set><C:comp name="VTODO"/></C:supported-calendar-component-set>
    </D:prop></D:propstat>
  </D:response>
  <D:response>
    <D:href>/other/cal/bob%40example.org/default/</D:href>
    <D:propstat><D:prop>
      <D:displayname>Bob</D:displayname>
      <D:resourcetype><D:collection/><C:calendar/></D:resourcetype>
      <C:supported-calendar-component-set><C:comp name="VTODO"/></C:supported-calendar-component-set>
    </D:prop></D:propstat>
  </D:response>
</D:multistatus>`;
    const parsed = webdav.parseCalendarCollectionComponents(xml, '/dav/cal/carol%40example.org/');
    expect(webdav.davComponentsFor({ id: 'f', name: 'Work' }, parsed, [{ name: 'Work' }], 'alice@example.org')).toBeUndefined();
    expect(webdav.davComponentsFor({ id: 'name:Work', name: 'Decoy' }, parsed, [{ name: 'Decoy' }], 'alice@example.org')).toEqual(['VTODO']);
    expect(webdav.davComponentsFor({ id: 'default', name: 'Team' }, parsed, [{ name: 'Team' }], 'team@example.org')).toEqual(['VEVENT', 'VTODO']);
    expect(webdav.davComponentsFor({ id: 'default', name: 'Bob' }, parsed, [{ name: 'Bob' }], 'bob@example.org')).toBeUndefined();
  });

  it('keeps a shared VEVENT+VTODO calendar as an events calendar even with only tasks, and keeps a shared VTODO-only calendar holding events visible', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({
      capabilities: { 'urn:ietf:params:jmap:core': {}, 'urn:ietf:params:jmap:calendars': {} },
      accounts: {
        e: { name: 'carol@example.org', isPersonal: true, accountCapabilities: { 'urn:ietf:params:jmap:calendars': {} } },
        f: { name: 'team@example.org', isPersonal: false, accountCapabilities: { 'urn:ietf:params:jmap:calendars': {} } },
        c: { name: 'alice@example.org', isPersonal: false, accountCapabilities: { 'urn:ietf:params:jmap:calendars': {} } },
      },
      primaryAccounts: { 'urn:ietf:params:jmap:mail': 'e', 'urn:ietf:params:jmap:calendars': 'e' },
      apiUrl: 'https://mail.example.org/jmap/api',
      downloadUrl: '',
      uploadUrl: '',
      eventSourceUrl: '',
    }), { status: 200 }));
    const client = new JMAPClient('https://mail.example.org', 'carol@example.org', 'pw');
    await client.connect();

    const davXml = `<?xml version="1.0"?>
<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:response>
    <D:href>/dav/cal/team%40example.org/default/</D:href>
    <D:propstat><D:prop>
      <D:displayname>Team Calendar</D:displayname>
      <D:resourcetype><D:collection/><C:calendar/></D:resourcetype>
      <C:supported-calendar-component-set><C:comp name="VEVENT"/><C:comp name="VTODO"/></C:supported-calendar-component-set>
    </D:prop></D:propstat>
  </D:response>
  <D:response>
    <D:href>/dav/cal/alice%40example.org/legacy-todo/</D:href>
    <D:propstat><D:prop>
      <D:displayname>Legacy Todo With Event</D:displayname>
      <D:resourcetype><D:collection/><C:calendar/></D:resourcetype>
      <C:supported-calendar-component-set><C:comp name="VTODO"/></C:supported-calendar-component-set>
    </D:prop></D:propstat>
  </D:response>
  <D:response>
    <D:href>/dav/cal/alice%40example.org/empty-todo/</D:href>
    <D:propstat><D:prop>
      <D:displayname>Empty Todo</D:displayname>
      <D:resourcetype><D:collection/><C:calendar/></D:resourcetype>
      <C:supported-calendar-component-set><C:comp name="VTODO"/></C:supported-calendar-component-set>
    </D:prop></D:propstat>
  </D:response>
</D:multistatus>`;
    vi.spyOn(webdav, 'fetchCalendarCollectionComponents').mockResolvedValue(
      webdav.parseCalendarCollectionComponents(davXml, '/dav/cal/carol%40example.org/'),
    );

    const queriedCalendars: string[] = [];
    fetchSpy.mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      const methodResponses = (body.methodCalls as [string, Record<string, unknown>, string][]).map(([method, args, tag]) => {
        if (method === 'Calendar/get') {
          const list = args.accountId === 'f'
            ? [{ id: 'b', name: 'Team Calendar', isDefault: true }]
            : args.accountId === 'c'
              ? [{ id: 'h1', name: 'Legacy Todo With Event' }, { id: 'h2', name: 'Empty Todo' }]
              : [{ id: 'b', name: 'Carol Calendar', isDefault: true }];
          return ['Calendar/get', { list }, tag];
        }
        if (method === 'CalendarEvent/query') {
          const calId = (args.filter as { inCalendar?: string } | undefined)?.inCalendar;
          queriedCalendars.push(`${args.accountId}:${calId}`);
          if (args.accountId === 'f' && calId === 'b') return ['CalendarEvent/query', { ids: ['t1'] }, tag];
          if (args.accountId === 'c' && calId === 'h1') return ['CalendarEvent/query', { ids: ['e1'] }, tag];
          return ['CalendarEvent/query', { ids: [] }, tag];
        }
        if (method === 'CalendarEvent/get') {
          const list = (args.ids as string[]).map((id) =>
            id === 'e1' ? { id: 'e1', '@type': 'Event', calendarIds: { h1: true } } : { id: 't1', '@type': 'Task', calendarIds: { b: true } },
          );
          return ['CalendarEvent/get', { list }, tag];
        }
        return [method, { ids: [], list: [] }, tag];
      });
      return new Response(JSON.stringify({ methodResponses }), { status: 200 });
    });

    const cals = await client.getAllCalendars();
    const byId = Object.fromEntries(cals.map((c) => [c.id, c]));
    // Shared VEVENT+VTODO was not even scanned and stays an events calendar.
    expect(queriedCalendars).not.toContain('f:b');
    expect(byId['f:b']).toMatchObject({ isTasksOnly: false });
    // Shared VTODO-only holding an event (Stalwart 1.3.2) stays visible as on main.
    expect(byId['c:h1']).toMatchObject({ isTasksOnly: false });
    // Empty shared VTODO-only is still recognized as tasks-only.
    expect(byId['c:h2']).toMatchObject({ isTasksOnly: true, refusesEvents: true });
    client.disconnect();
  });
});

describe('two logins with identical JMAP account ids never mix', () => {
  it('keeps targets, grouping, disambiguation, and task mutations isolated per login and shared account', async () => {
    const accounts = [
      { id: 'login-a', email: 'carol@alpha.example', username: 'carol@alpha.example' },
      { id: 'login-b', email: 'carol@beta.example', username: 'carol@beta.example' },
    ];
    useAccountStore.setState({ accounts: accounts as never, activeAccountId: 'login-a' });

    // Both servers hand out accountId "e" for own and "f" for their team group.
    const aOwn = makeCal({ id: 'login-a::b', originalId: 'b', name: 'Calendar', isDefault: true, localAccountId: 'login-a', accountId: 'e', accountName: 'carol@alpha.example' });
    const aTeam = makeCal({ id: 'login-a::f:b', originalId: 'b', name: 'Calendar', isDefault: true, isShared: true, localAccountId: 'login-a', accountId: 'f', accountName: 'team@alpha.example' });
    const bOwn = makeCal({ id: 'login-b::b', originalId: 'b', name: 'Calendar', isDefault: true, localAccountId: 'login-b', accountId: 'e', accountName: 'carol@beta.example' });
    const bTeam = makeCal({ id: 'login-b::f:b', originalId: 'b', name: 'Calendar', isDefault: true, isShared: true, localAccountId: 'login-b', accountId: 'f', accountName: 'team@beta.example' });

    const targets = taskTargets([aOwn, aTeam, bOwn, bTeam]);
    expect(targets.map((c) => c.id)).toEqual(['login-a::b', 'login-b::b', 'login-a::f:b', 'login-b::f:b']);

    const groups = groupTaskCalendars(targets, accounts, 'login-a');
    expect(groups.map((g) => g.label)).toEqual(['carol@alpha.example', 'carol@beta.example', 'team@alpha.example', 'team@beta.example']);
    expect(targets.map((c) => disambiguateCalendarLabel(c, targets, (x) => (x as Calendar).name, accounts, 'login-a'))).toEqual([
      'Calendar (carol@alpha.example)',
      'Calendar (carol@beta.example)',
      'Calendar (team@alpha.example)',
      'Calendar (team@beta.example)',
    ]);
    expect(defaultTaskList(targets, 'login-a')?.id).toBe('login-a::b');
    expect(defaultTaskList(targets, 'login-b')?.id).toBe('login-b::b');

    const makeClient = (tag: string) => ({
      getCalendarsAccountId: () => 'e',
      getServerUrl: () => `https://${tag}.example`,
      getUsername: () => `carol@${tag}.example`,
      createCalendarTask: vi.fn(async (t: Partial<CalendarTask>) => makeTask('f:created', 'f:b', { ...t, id: 'f:created', calendarIds: t.calendarIds ?? { 'f:b': true }, isShared: true, accountId: 'f' })),
      updateCalendarTask: vi.fn(async (id: string) => id),
      deleteCalendarTask: vi.fn(async () => undefined),
      batchSetTaskSortOrder: vi.fn(async () => undefined),
    });
    const clientA = makeClient('alpha');
    const clientB = makeClient('beta');
    setClientLookup((id) => (id === 'login-a' ? clientA : id === 'login-b' ? clientB : undefined) as unknown as IJMAPClient | undefined);

    const created = await useTaskStore.getState().createTask(clientA as unknown as IJMAPClient, {
      title: 'Beta team task',
      calendarIds: { 'login-b::f:b': true },
    });
    expect(created?.id).toBe('login-b::f:created');
    expect(clientB.createCalendarTask).toHaveBeenCalledTimes(1);
    expect(clientB.createCalendarTask).toHaveBeenCalledWith(expect.objectContaining({ calendarIds: { 'f:b': true } }));
    expect(clientA.createCalendarTask).not.toHaveBeenCalled();

    await useTaskStore.getState().updateTask(clientA as unknown as IJMAPClient, 'login-b::f:created', { title: 'Edited' });
    expect(clientB.updateCalendarTask).toHaveBeenCalledWith('f:created', { title: 'Edited' });
    expect(clientA.updateCalendarTask).not.toHaveBeenCalled();

    await useTaskStore.getState().toggleTaskComplete(clientA as unknown as IJMAPClient, useTaskStore.getState().tasks[0]);
    expect(clientB.updateCalendarTask).toHaveBeenCalledWith('f:created', { progress: 'completed' });
    expect(clientA.updateCalendarTask).not.toHaveBeenCalled();

    await useTaskStore.getState().reorderTasks(clientA as unknown as IJMAPClient, [
      { id: 'login-b::f:created', beforeOrder: null, afterOrder: 65536 },
    ]);
    expect(clientB.batchSetTaskSortOrder).toHaveBeenCalledWith([{ id: 'f:created', sortOrder: 65536 }]);
    expect(clientA.batchSetTaskSortOrder).not.toHaveBeenCalled();

    await useTaskStore.getState().deleteTask(clientA as unknown as IJMAPClient, 'login-b::f:created');
    expect(clientB.deleteCalendarTask).toHaveBeenCalledWith('f:created');
    expect(clientA.deleteCalendarTask).not.toHaveBeenCalled();
  });

  it('deduplicates shared calendar tasks when two logins on the same server see the same shared group calendar', async () => {
    const sharedCal = makeCal({ id: 'f:b', originalId: 'b', name: 'Stalwart Calendar (team@example.org)', isDefault: true, isShared: true, accountId: 'f', accountName: 'team@example.org' });
    const sharedTask = makeTask('f:t1', 'f:b', { isShared: true, accountId: 'f', title: 'Shared item' });
    const makeSameServerClient = (user: string, ownAcc: string) => ({
      getServerUrl: () => 'https://mail.example.org',
      getUsername: () => user,
      getAccountId: () => ownAcc,
      getCalendarsAccountId: () => ownAcc,
      getAllCalendarsWithFailures: vi.fn(async () => ({
        calendars: [makeCal({ id: 'b', originalId: 'b', name: 'Calendar', isDefault: true, accountId: ownAcc, accountName: user }), sharedCal],
        failedAccountIds: [],
      })),
      getCalendarTasks: vi.fn(async () => [sharedTask]),
    });
    const carolClient = makeSameServerClient('carol@example.org', 'e') as unknown as IJMAPClient;
    const bobClient = makeSameServerClient('bob@example.org', 'd') as unknown as IJMAPClient;
    const accounts = [
      { localAccountId: 'login-carol', client: carolClient },
      { localAccountId: 'login-bob', client: bobClient },
    ];

    useTaskStore.getState().setAccountClients(accounts);
    await useCalendarStore.getState().fetchAllAccountsCalendars(accounts, 'login-carol');
    await useTaskStore.getState().fetchTasks(carolClient);

    expect(useTaskStore.getState().tasks.map((t) => t.id)).toEqual(['login-carol::f:t1']);
  });

  it('keeps the stronger-rights copy when first login is read-only, deduplicates tasks before calendars load, and never drops a lone task on reconnect', async () => {
    const carolAliceRo = makeCal({ id: 'a:b', originalId: 'b', name: 'Alice', isShared: true, accountId: 'a', accountName: 'alice@example.org', myRights: readOnly });
    const bobAliceRw = makeCal({ id: 'a:b', originalId: 'b', name: 'Alice', isShared: true, accountId: 'a', accountName: 'alice@example.org', myRights: writeAll });
    const sharedTask = makeTask('a:t1', 'a:b', { originalId: 't1', accountId: 'a', isShared: true, title: 'Alice item' });

    const clientCarol = {
      getServerUrl: () => 'https://mail.example.org',
      getUsername: () => 'carol@example.org',
      getCalendarsAccountId: () => 'e',
      getAllCalendarsWithFailures: vi.fn(async () => ({ calendars: [carolAliceRo], failedAccountIds: [] })),
      getCalendarTasks: vi.fn(async () => [sharedTask]),
    } as unknown as IJMAPClient;
    const clientBob = {
      getServerUrl: () => 'https://mail.example.org',
      getUsername: () => 'bob@example.org',
      getCalendarsAccountId: () => 'd',
      getAllCalendarsWithFailures: vi.fn(async () => ({ calendars: [bobAliceRw], failedAccountIds: [] })),
      getCalendarTasks: vi.fn(async () => [sharedTask]),
    } as unknown as IJMAPClient;

    const accounts = [
      { localAccountId: 'login-carol', client: clientCarol },
      { localAccountId: 'login-bob', client: clientBob },
    ];
    useTaskStore.getState().setAccountClients(accounts);
    useCalendarStore.getState().setAccountClients(accounts, 'login-carol');

    // 1. Before calendars are ever loaded, tasks are already deduplicated by (server, accountId, calendarId, taskId, uid).
    await useTaskStore.getState().fetchTasks(clientCarol);
    expect(useTaskStore.getState().tasks.map((t) => t.id)).toEqual(['login-carol::a:t1']);

    // 2. When calendars later arrive and Bob wins the shared calendar, tasks automatically reload once and switch to Bob's writable copy.
    await useCalendarStore.getState().fetchAllAccountsCalendars(accounts, 'login-carol');
    expect(useCalendarStore.getState().calendars.map((c) => c.id)).toEqual(['login-bob::a:b']);
    await vi.waitFor(() => {
      expect(useTaskStore.getState().tasks.map((t) => t.id)).toEqual(['login-bob::a:t1']);
    });
    expect(getDuplicateCalendar('login-carol::a:b')).toMatchObject({ name: 'Alice', myRights: readOnly });

    // 3. If Bob's task fetch returns nothing (or fails) while Carol still saw a task, Carol's task is never dropped and its dropped calendar metadata stays available.
    (clientBob.getCalendarTasks as ReturnType<typeof vi.fn>).mockResolvedValueOnce([]);
    await useTaskStore.getState().fetchTasks(clientCarol);
    expect(useTaskStore.getState().tasks.map((t) => t.id)).toEqual(['login-carol::a:t1']);
    expect(getDuplicateCalendar('login-carol::a:b')).toMatchObject({ name: 'Alice', myRights: readOnly });
  });

  it('never collapses tasks without a server URL or with different uids on a shared proxy URL', async () => {
    const taskA = makeTask('a:t1', 'a:b', { originalId: 't1', uid: 'uid-alpha', accountId: 'a', isShared: true, title: 'Alpha' });
    const taskB = makeTask('a:t1', 'a:b', { originalId: 't1', uid: 'uid-beta', accountId: 'a', isShared: true, title: 'Beta' });

    // Case A: empty server URL must never collapse even matching uids.
    const emptyA = { getServerUrl: () => '', getCalendarsAccountId: () => 'e', getCalendarTasks: vi.fn(async () => [taskA]) } as unknown as IJMAPClient;
    const emptyB = { getServerUrl: () => '', getCalendarsAccountId: () => 'd', getCalendarTasks: vi.fn(async () => [taskA]) } as unknown as IJMAPClient;
    useTaskStore.getState().setAccountClients([
      { localAccountId: 'login-a', client: emptyA },
      { localAccountId: 'login-b', client: emptyB },
    ]);
    await useTaskStore.getState().fetchTasks(emptyA);
    expect(useTaskStore.getState().tasks).toHaveLength(2);

    // Case B: shared proxy URL with matching accountId/calendarId/id but different uids must stay separate.
    const proxyA = { getServerUrl: () => 'https://proxy.example.org/jmap', getCalendarsAccountId: () => 'e', getCalendarTasks: vi.fn(async () => [taskA]) } as unknown as IJMAPClient;
    const proxyB = { getServerUrl: () => 'https://proxy.example.org/jmap', getCalendarsAccountId: () => 'd', getCalendarTasks: vi.fn(async () => [taskB]) } as unknown as IJMAPClient;
    useTaskStore.getState().setAccountClients([
      { localAccountId: 'login-a', client: proxyA },
      { localAccountId: 'login-b', client: proxyB },
    ]);
    await useTaskStore.getState().fetchTasks(proxyA);
    expect(useTaskStore.getState().tasks.map((t) => t.title)).toEqual(['Alpha', 'Beta']);
  });
});

describe('TaskContextMenu Move to list with shared accounts', () => {
  it('groups own and shared move targets and disambiguates duplicate names', () => {
    const own = makeCal({ id: 'b', name: 'Work', isDefault: true, accountId: 'e', accountName: 'carol@example.org' });
    const shared = makeCal({ id: 'f:b', originalId: 'b', name: 'Work', isShared: true, accountId: 'f', accountName: 'team@example.org' });
    const task = makeTask('t1', 'b', { title: 'Move me' });
    const onMoveTask = vi.fn();

    render(
      <TaskListView
        tasks={[task]}
        calendars={[own, shared]}
        moveLists={[own, shared]}
        filter="all"
        onSelectTask={vi.fn()}
        onToggleComplete={vi.fn()}
        onMoveTask={onMoveTask}
      />,
    );

    fireEvent.contextMenu(screen.getByText('Move me'));
    fireEvent.click(screen.getByTestId('task-menu-move'));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Work (team@example.org)' }));
    expect(onMoveTask).toHaveBeenCalledWith(task, 'f:b');
  });

  it('passes the master series task when moving a recurring occurrence chip from the grid', () => {
    const own = makeCal({ id: 'b', name: 'Work', isDefault: true, accountId: 'e', accountName: 'carol@example.org' });
    const shared = makeCal({ id: 'f:b', originalId: 'b', name: 'Team', isShared: true, accountId: 'f', accountName: 'team@example.org' });
    const series = makeTask('series-1', 'b', { title: 'Weekly review', recurrenceRules: [{ '@type': 'RecurrenceRule', frequency: 'weekly' }] as never });
    const occurrence = makeTask('series-1:2026-11-10', 'b', {
      title: 'Weekly review',
      seriesId: 'series-1',
      recurrenceId: '2026-11-10',
      recurrenceRules: series.recurrenceRules,
    });
    const onMoveTask = vi.fn();

    function GridChipHarness() {
      const { task: menuFor, menu } = useTaskMenu([series], {
        onSelectTask: vi.fn(),
        onToggleComplete: vi.fn(),
        moveLists: [own, shared],
        onMoveTask,
      });
      return (
        <>
          <div {...menuFor(occurrence)}>Grid chip</div>
          {menu}
        </>
      );
    }

    render(<GridChipHarness />);
    fireEvent.contextMenu(screen.getByText('Grid chip'));
    fireEvent.click(screen.getByTestId('task-menu-move'));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Team' }));
    expect(onMoveTask).toHaveBeenCalledWith(series, 'f:b');
  });
});

describe('Read-only and mayWriteOwn shared task lists', () => {
  it('opens a read-only shared task without edit controls, Save, Delete, or Add subtask', () => {
    const roCal = makeCal({ id: 'a:ro', originalId: 'ro', name: 'Alice ReadOnly', isShared: true, accountId: 'a', accountName: 'alice@example.org', myRights: readOnly });
    const roTask = makeTask('a:t1', 'a:ro', { title: 'Quarterly plan', description: 'Read carefully', due: '2026-12-01', priority: 1 });
    const onSave = vi.fn();
    const onDelete = vi.fn();

    const { container } = render(
      <TaskModal
        task={roTask}
        calendars={[roCal]}
        onSave={onSave}
        onDelete={onDelete}
        onAddSubtask={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByRole('heading', { name: 'Quarterly plan' })).toBeInTheDocument();
    expect(screen.getByText('Alice ReadOnly')).toBeInTheDocument();
    expect(screen.getByText('Read carefully')).toBeInTheDocument();
    expect(container.querySelectorAll('input, textarea, select')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /save/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /delete/i })).not.toBeInTheDocument();
    expect(screen.queryByTestId('task-add-subtask')).not.toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter', ctrlKey: true });
    expect(onSave).not.toHaveBeenCalled();
  });

  it('disables toggle, Delete key, and write context-menu items for read-only tasks in TaskListView', () => {
    const ownCal = makeCal({ id: 'b', name: 'Calendar', isDefault: true, accountId: 'e', accountName: 'carol@example.org' });
    const roCal = makeCal({ id: 'a:ro', originalId: 'ro', name: 'Alice ReadOnly', isShared: true, accountId: 'a', accountName: 'alice@example.org', myRights: readOnly });
    const roTask = makeTask('a:t1', 'a:ro', { title: 'Look only' });
    const onToggleComplete = vi.fn();
    const onDeleteTask = vi.fn();

    render(
      <TaskListView
        tasks={[roTask]}
        calendars={[ownCal, roCal]}
        moveLists={[ownCal]}
        filter="all"
        onSelectTask={vi.fn()}
        onToggleComplete={onToggleComplete}
        onDeleteTask={onDeleteTask}
        onSetDue={vi.fn()}
        onMoveTask={vi.fn()}
        onAddSubtask={vi.fn()}
      />,
    );

    expect(screen.queryByRole('button', { name: /mark complete/i })).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByText('Look only'), { key: 'Delete' });
    expect(onDeleteTask).not.toHaveBeenCalled();

    fireEvent.contextMenu(screen.getByText('Look only'));
    expect(screen.getByRole('menuitem', { name: /open/i })).toBeInTheDocument();
    expect(screen.queryByTestId('task-menu-toggle')).not.toBeInTheDocument();
    expect(screen.queryByTestId('task-menu-due')).not.toBeInTheDocument();
    expect(screen.queryByTestId('task-menu-move')).not.toBeInTheDocument();
    expect(screen.queryByTestId('task-menu-add-subtask')).not.toBeInTheDocument();
    expect(screen.queryByTestId('task-menu-delete')).not.toBeInTheDocument();
  });

  it('explains a server forbidden refusal in a mayWriteOwn-only list', () => {
    let message = '';
    let fallbackMessage = '';
    function ErrorHarness() {
      const describeError = useCalendarErrorMessage();
      message = describeError(jmapSetError('Forbidden', { type: 'forbidden' }), 'Failed to update task', { ownOnlyList: true });
      fallbackMessage = describeError(jmapSetError('Forbidden', { type: 'forbidden' }), 'Failed to update task');
      return null;
    }

    render(<ErrorHarness />);
    expect(message).toBe('task_own_only');
    expect(fallbackMessage).toBe('Failed to update task');
  });

  it('renders a task seen only through a lower-rights duplicate calendar read-only with its list name', async () => {
    const carolAliceRo = makeCal({ id: 'a:b', originalId: 'b', name: 'Alice', isShared: true, accountId: 'a', accountName: 'alice@example.org', myRights: readOnly });
    const bobAliceRw = makeCal({ id: 'a:b', originalId: 'b', name: 'Alice', isShared: true, accountId: 'a', accountName: 'alice@example.org', myRights: writeAll });
    const sharedTask = makeTask('a:t1', 'a:b', { originalId: 't1', accountId: 'a', isShared: true, title: 'Only Carol saw this' });

    const clientCarol = {
      getServerUrl: () => 'https://mail.example.org',
      getUsername: () => 'carol@example.org',
      getCalendarsAccountId: () => 'e',
      getAllCalendarsWithFailures: vi.fn(async () => ({ calendars: [carolAliceRo], failedAccountIds: [] })),
      getCalendarTasks: vi.fn(async () => [sharedTask]),
    } as unknown as IJMAPClient;
    const clientBob = {
      getServerUrl: () => 'https://mail.example.org',
      getUsername: () => 'bob@example.org',
      getCalendarsAccountId: () => 'd',
      getAllCalendarsWithFailures: vi.fn(async () => ({ calendars: [bobAliceRw], failedAccountIds: [] })),
      getCalendarTasks: vi.fn(async () => []),
    } as unknown as IJMAPClient;

    const accounts = [
      { localAccountId: 'login-carol', client: clientCarol },
      { localAccountId: 'login-bob', client: clientBob },
    ];
    useTaskStore.getState().setAccountClients(accounts);
    useCalendarStore.getState().setAccountClients(accounts, 'login-carol');
    await useCalendarStore.getState().fetchAllAccountsCalendars(accounts, 'login-carol');
    await useTaskStore.getState().fetchTasks(clientCarol);

    const calendars = useCalendarStore.getState().calendars;
    const tasks = useTaskStore.getState().tasks;
    expect(calendars.map((c) => c.id)).toEqual(['login-bob::a:b']);
    expect(tasks.map((t) => t.id)).toEqual(['login-carol::a:t1']);

    const { unmount } = render(
      <TaskListView tasks={tasks} calendars={calendars} filter="all" onSelectTask={vi.fn()} onToggleComplete={vi.fn()} />,
    );
    expect(screen.getByText('Alice')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /mark complete/i })).not.toBeInTheDocument();
    unmount();

    const { container } = render(
      <TaskModal task={tasks[0]} calendars={calendars} onSave={vi.fn()} onDelete={vi.fn()} onClose={vi.fn()} />,
    );
    expect(screen.getByText('Alice')).toBeInTheDocument();
    expect(container.querySelectorAll('input, textarea, select')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /save/i })).not.toBeInTheDocument();
  });

  it('disables completion toggle on CalendarTaskChip for a subscribed iCal feed', () => {
    const feed = makeCal({ id: 'feed-cal', name: 'Holidays feed', isTasksOnly: true, myRights: writeAll });
    const feedTask = makeTask('t-feed', 'feed-cal', { title: 'Holiday reminder', due: '2026-12-25' });
    useCalendarStore.setState({
      icalSubscriptions: [{ id: 'sub-1', calendarId: 'feed-cal', name: 'Holidays feed', url: 'https://example.org/holidays.ics', color: '#3b82f6' }],
    } as never);

    render(<CalendarTaskChip task={feedTask} calendar={feed} onToggleComplete={vi.fn()} onSelect={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /mark complete/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Holiday reminder' })).toBeInTheDocument();
    useCalendarStore.setState({ icalSubscriptions: [] } as never);
  });

  it('hides tasks of a CalDAV-down shared events calendar when unticked on the Calendar grid', () => {
    const own = makeCal({ id: 'b', name: 'Calendar', isDefault: true, accountId: 'e', accountName: 'carol@example.org' });
    const teamCalDavDown = makeCal({ id: 'f:b', originalId: 'b', name: 'Team', isDefault: true, isShared: true, isTasksOnly: true, accountId: 'f', accountName: 'team@example.org' });
    const teamTask = makeTask('f:t1', 'f:b', { due: '2026-12-10', title: 'Team due' });

    expect(filterTasksByCalendars([teamTask], ['b', 'f:b'], [own, teamCalDavDown], [])).toHaveLength(1);
    expect(filterTasksByCalendars([teamTask], ['b'], [own, teamCalDavDown], [])).toHaveLength(0);
  });
});
