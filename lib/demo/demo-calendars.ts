import type { Calendar, CalendarEvent, CalendarEventFilter, CalendarTask } from '@/lib/jmap/types';
import { generateDemoId } from './demo-utils';
import { GONOGO_INVITE_BLOB } from './fixtures/emails';
import { GONOGO_EVENT_ID } from './fixtures/calendars';
import { DemoDomain } from './demo-domain';
import { applyPatchObject } from '@/lib/jmap/patch-object';
import { taskSortOrderPatch } from '@/lib/task-order';

export class DemoCalendars extends DemoDomain {
  // ── Calendars ─────────────────────────────────────────────────

  getCalendarsAccountId(): string { return this.data.accountId; }

  async getCalendars(): Promise<Calendar[]> { return [...this.data.calendars]; }
  async getAllCalendars(): Promise<Calendar[]> { return [...this.data.calendars]; }
  async getAllCalendarsWithFailures(): Promise<{ calendars: Calendar[]; failedAccountIds: string[] }> {
    return { calendars: [...this.data.calendars], failedAccountIds: [] };
  }

  async createCalendar(calendar: Partial<Calendar>): Promise<Calendar> {
    const full: Calendar = {
      id: generateDemoId('calendar'),
      name: calendar.name ?? 'New Calendar',
      description: calendar.description ?? null,
      color: calendar.color ?? '#6366f1',
      sortOrder: calendar.sortOrder ?? 99,
      isSubscribed: true, isVisible: true, isDefault: false,
      includeInAvailability: 'all',
      defaultAlertsWithTime: null, defaultAlertsWithoutTime: null,
      timeZone: null, shareWith: null,
      myRights: { mayReadFreeBusy: true, mayReadItems: true, mayWriteAll: true, mayWriteOwn: true, mayUpdatePrivate: true, mayRSVP: true, mayShare: true, mayDelete: true },
      ...calendar,
    } as Calendar;
    this.data.calendars.push(full);
    return full;
  }

  async updateCalendar(calendarId: string, updates: Partial<Calendar>): Promise<void> {
    const cal = this.data.calendars.find(c => c.id === calendarId);
    if (cal) Object.assign(cal, updates);
  }

  async setDefaultCalendar(calendarId: string): Promise<void> {
    for (const cal of this.data.calendars) {
      cal.isDefault = cal.id === calendarId;
    }
  }

  async deleteCalendar(calendarId: string): Promise<void> {
    this.data.calendars = this.data.calendars.filter(c => c.id !== calendarId);
    this.data.calendarEvents = this.data.calendarEvents.filter(e => !e.calendarIds[calendarId]);
  }

  async getCalendarEvents(calendarIds?: string[]): Promise<CalendarEvent[]> {
    let events = [...this.data.calendarEvents];
    if (calendarIds?.length) {
      events = events.filter(e => calendarIds.some(cid => e.calendarIds[cid]));
    }
    return events;
  }

  async getCalendarEventKeywords(): Promise<string[]> {
    const names = new Set<string>();
    for (const event of this.data.calendarEvents) {
      for (const [name, on] of Object.entries(event.keywords ?? {})) if (on && name.trim()) names.add(name);
    }
    return [...names];
  }

  async getCalendarEvent(id: string): Promise<CalendarEvent | null> {
    return this.data.calendarEvents.find(e => e.id === id) ?? null;
  }

  async createCalendarEvent(event: Partial<CalendarEvent>): Promise<CalendarEvent> {
    const full: CalendarEvent = {
      id: generateDemoId('event'),
      calendarIds: event.calendarIds ?? { [(this.data.calendars.find(c => c.isDefault) ?? this.data.calendars[0])?.id ?? 'demo-calendar-work']: true },
      '@type': 'Event',
      uid: generateDemoId('uid'),
      title: event.title ?? 'New Event',
      description: event.description ?? '',
      descriptionContentType: 'text/plain',
      isDraft: false, isOrigin: true,
      created: new Date().toISOString(),
      updated: new Date().toISOString(),
      sequence: 0,
      start: event.start ?? new Date().toISOString(),
      duration: event.duration ?? 'PT1H',
      timeZone: event.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
      utcStart: event.utcStart ?? null,
      utcEnd: event.utcEnd ?? null,
      showWithoutTime: event.showWithoutTime ?? false,
      status: 'confirmed', freeBusyStatus: 'busy', privacy: 'public',
      color: null, keywords: null, categories: null, locale: null,
      replyTo: null, organizerCalendarAddress: null, participants: null,
      mayInviteSelf: false, mayInviteOthers: false, hideAttendees: false,
      recurrenceId: null, recurrenceIdTimeZone: null, recurrenceRules: null,
      recurrenceOverrides: null, excludedRecurrenceRules: null,
      useDefaultAlerts: true, alerts: null, locations: null,
      virtualLocations: null, links: null, relatedTo: null,
      ...event,
    } as CalendarEvent;
    this.data.calendarEvents.push(full);
    return full;
  }

  async batchCreateCalendarEvents(events: Partial<CalendarEvent>[]): Promise<{ created: CalendarEvent[]; failed: string[]; notCreated: Record<string, { type?: string; description?: string }> }> {
    const created: CalendarEvent[] = [];
    for (const event of events) {
      const full = await this.host.api.createCalendarEvent(event);
      created.push(full);
    }
    return { created, failed: [], notCreated: {} };
  }

  /**
   * Applies a CalendarEvent/set patch. Keys may be JSON pointers
   * (`participants/p2/participationStatus`), which is how the store sends
   * an RSVP; plain keys replace the property.
   */
  async updateCalendarEvent(eventId: string, updates: Partial<CalendarEvent>): Promise<void> {
    const event = this.data.calendarEvents.find(e => e.id === eventId);
    if (!event) throw new Error('Event not found');
    Object.assign(event, applyPatchObject(event, updates));
    event.updated = new Date().toISOString();
  }

  async deleteCalendarEvent(eventId: string): Promise<void> {
    this.data.calendarEvents = this.data.calendarEvents.filter(e => e.id !== eventId);
  }

  async batchDeleteCalendarEvents(eventIds: string[]): Promise<{ destroyed: string[]; notDestroyed: Record<string, { type?: string; description?: string }> }> {
    const idSet = new Set(eventIds);
    this.data.calendarEvents = this.data.calendarEvents.filter(e => !idSet.has(e.id));
    return { destroyed: eventIds, notDestroyed: {} };
  }

  async queryCalendarEvents(filter: CalendarEventFilter): Promise<CalendarEvent[]> {
    return this.data.calendarEvents.filter(e => this.#eventMatchesFilter(e, filter));
  }

  #eventMatchesFilter(e: CalendarEvent, filter: CalendarEventFilter): boolean {
    if (filter.operator) {
      const conditions = filter.conditions ?? [];
      switch (filter.operator) {
        case 'AND': return conditions.every(c => this.#eventMatchesFilter(e, c));
        case 'OR': return conditions.some(c => this.#eventMatchesFilter(e, c));
        case 'NOT': return !conditions.some(c => this.#eventMatchesFilter(e, c));
      }
    }
    if (filter.uid && e.uid !== filter.uid) return false;
    if (filter.after && e.start < filter.after) return false;
    if (filter.before && e.start > filter.before) return false;
    // Global search sends a quoted phrase or a `word*` prefix as a text
    // condition of its own.
    const q = (filter.text ?? filter.title)?.replace(/^"([\s\S]*)"$/, '$1').replace(/\*$/, '').toLowerCase();
    if (q) {
      const locations = Object.values(e.locations ?? {}).map(l => l?.name ?? '').join(' ');
      if (!(e.title + ' ' + e.description + ' ' + locations).toLowerCase().includes(q)) return false;
    }
    return true;
  }

  async queryAllCalendarEvents(filter: CalendarEventFilter): Promise<CalendarEvent[]> {
    return this.host.api.queryCalendarEvents(filter);
  }

  /** Only the go/no-go invitation carries a parsable .ics in the demo. */
  async parseCalendarEvents(_accountId: string, blobId: string): Promise<Partial<CalendarEvent>[]> {
    if (blobId !== GONOGO_INVITE_BLOB) return [];
    const event = this.data.calendarEvents.find(e => e.id === GONOGO_EVENT_ID);
    return event ? [JSON.parse(JSON.stringify(event))] : [];
  }

  async takeOverInvitation(): Promise<null> {
    return null;
  }

  async takeOverGuestAnswer(): Promise<null> {
    return null;
  }

  // ── Calendar Tasks ────────────────────────────────────────────

  async getCalendarTasks(calendarIds?: string[]): Promise<CalendarTask[]> {
    let tasks = this.data.calendarTasks || [];
    if (calendarIds) {
      tasks = tasks.filter(t => Object.keys(t.calendarIds).some(id => calendarIds.includes(id)));
    }
    return [...tasks];
  }

  async getCalendarTask(taskId: string): Promise<CalendarTask | null> {
    const task = (this.data.calendarTasks || []).find(t => t.id === taskId);
    return task ? { ...task } : null;
  }

  async createCalendarTask(task: Partial<CalendarTask>): Promise<CalendarTask> {
    const full: CalendarTask = {
      id: generateDemoId('task'),
      uid: generateDemoId('task-uid'),
      '@type': 'Task',
      calendarIds: task.calendarIds || { [this.data.calendars[0]?.id || 'cal-1']: true },
      title: task.title || '',
      description: task.description || '',
      due: task.due || null,
      start: task.start || null,
      duration: task.duration || null,
      timeZone: task.timeZone || null,
      showWithoutTime: task.showWithoutTime ?? true,
      progress: task.progress || 'needs-action',
      progressUpdated: null,
      priority: task.priority || 0,
      privacy: task.privacy || 'public',
      keywords: task.keywords || null,
      categories: task.categories || null,
      color: task.color || null,
      created: new Date().toISOString(),
      updated: new Date().toISOString(),
      recurrenceRules: task.recurrenceRules || null,
      alerts: task.alerts || null,
      relatedTo: task.relatedTo || null,
    };
    this.data.calendarTasks.push(full);
    return full;
  }

  async updateCalendarTask(taskId: string, updates: Partial<CalendarTask>): Promise<string> {
    const idx = this.data.calendarTasks.findIndex(t => t.id === taskId);
    if (idx >= 0) {
      this.data.calendarTasks[idx] = {
        ...applyPatchObject(this.data.calendarTasks[idx], updates),
        updated: new Date().toISOString(),
      };
    }
    return taskId;
  }

  async batchSetTaskSortOrder(entries: Array<{ id: string; sortOrder: number | null }>): Promise<void> {
    for (const entry of entries) {
      const task = this.data.calendarTasks.find((t) => t.id === entry.id);
      if (!task) continue;
      const patch = taskSortOrderPatch(task, entry.sortOrder);
      if (Object.keys(patch).length > 0) {
        await this.updateCalendarTask(entry.id, patch);
      }
    }
  }

  async deleteCalendarTask(taskId: string): Promise<void> {
    this.data.calendarTasks = this.data.calendarTasks.filter(t => t.id !== taskId);
  }

  async getCalendarObjectFull(id: string): Promise<{ object: Record<string, unknown>; state: string } | null> {
    const found = this.data.calendarEvents.find(e => e.id === id)
      ?? this.data.calendarTasks.find(t => t.id === id);
    return found ? { object: structuredClone(found) as unknown as Record<string, unknown>, state: 'demo' } : null;
  }

  async findCalendarObjectIdsByUid(uid: string, _targetAccountId?: string, options?: { inCalendar?: string }): Promise<string[]> {
    const ids: string[] = [];
    const cal = options?.inCalendar;
    for (const e of this.data.calendarEvents) {
      if (e.uid === uid && (!cal || e.calendarIds?.[cal])) ids.push(e.id);
    }
    for (const t of this.data.calendarTasks) {
      if (t.uid === uid && (!cal || t.calendarIds?.[cal])) ids.push(t.id);
    }
    return ids;
  }

  async createCalendarObjectRaw(payload: Record<string, unknown>): Promise<{ id: string }> {
    if (payload['@type'] === 'Task') {
      const created = await this.createCalendarTask(payload as unknown as Partial<CalendarTask>);
      return { id: created.id };
    }
    const created = await this.createCalendarEvent(payload as unknown as Partial<CalendarEvent>);
    return { id: created.id };
  }

  async destroyCalendarObjectRaw(id: string, _targetAccountId?: string, _options?: { ifInState?: string }): Promise<void> {
    this.data.calendarEvents = this.data.calendarEvents.filter(e => e.id !== id);
    this.data.calendarTasks = this.data.calendarTasks.filter(t => t.id !== id);
  }
}
