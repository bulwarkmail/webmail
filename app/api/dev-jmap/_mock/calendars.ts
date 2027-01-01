import { ACCOUNT_ID, matchesFilter, matchesText, nextState, type MethodArgs, type MethodHandler, type MethodResult } from './protocol';
import { localDateTime } from './fixture-dates';
import { applyPatchObject } from '@/lib/jmap/patch-object';

const mockCalendars = [
  { id: 'cal-1', name: 'Personal', color: '#4285f4', isVisible: true, isDefault: true },
  { id: 'cal-2', name: 'Work', color: '#0b8043', isVisible: true, isDefault: false },
  { id: 'cal-3', name: 'Team', color: '#8e24aa', isVisible: true, isDefault: false },
  { id: 'cal-4', name: 'Public holidays', color: '#f4511e', isVisible: true, isDefault: false },
  { id: 'cal-5', name: 'Birthdays', color: '#e67c73', isVisible: true, isDefault: false },
];

function makeEvent(
  id: string, calendarId: string, title: string,
  start: string, duration: string,
  opts: {
    location?: string, description?: string, showWithoutTime?: boolean,
    recurrence?: object[], participants?: Record<string, object>,
    virtualLocations?: Record<string, object>,
    alerts?: Record<string, object>, status?: string, color?: string,
  } = {},
) {
  return {
    id,
    calendarIds: { [calendarId]: true },
    title,
    start,
    duration,
    timeZone: 'Europe/Amsterdam',
    showWithoutTime: opts.showWithoutTime || false,
    status: opts.status || 'confirmed',
    ...(opts.location ? { locations: { loc1: { name: opts.location } } } : {}),
    ...(opts.virtualLocations ? { virtualLocations: opts.virtualLocations } : {}),
    ...(opts.description ? { description: opts.description } : {}),
    ...(opts.recurrence ? { recurrenceRules: opts.recurrence } : {}),
    ...(opts.participants ? { participants: opts.participants } : {}),
    ...(opts.alerts ? { alerts: opts.alerts } : {}),
    ...(opts.color ? { color: opts.color } : {}),
  };
}

function participant(name: string, email: string, kind: string = 'attendee') {
  return { name, sendTo: { imip: `mailto:${email}` }, kind, participationStatus: 'accepted', expectReply: false };
}

const calendarEvents = [
  // ===== Work calendar (cal-2) - recurring & meetings =====
  makeEvent('evt-001', 'cal-2', 'Daily Standup', localDateTime(0, 9, 0), 'PT15M', {
    recurrence: [{ frequency: 'weekly', byDay: [{ day: 'mo' }, { day: 'tu' }, { day: 'we' }, { day: 'th' }, { day: 'fr' }] }],
    virtualLocations: { vl1: { uri: 'https://meet.example/standup', name: 'Google Meet', description: 'Daily sync' } },
    participants: {
      p1: participant('Dev User', 'dev@localhost', 'owner'),
      p2: participant('Lars Johansson', 'lars.johansson@fjord-systems.example'),
      p3: participant('Sophie Müller', 'sophie@eurotech.example'),
      p4: participant('Élise Moreau', 'elise.moreau@fjord-systems.example'),
    },
    alerts: { a1: { trigger: { '@type': 'OffsetTrigger', offset: '-PT5M', relativeTo: 'start' }, action: 'display' } },
  }),
  makeEvent('evt-002', 'cal-2', 'Sprint Planning', localDateTime(1, 10, 30), 'PT1H30M', {
    location: 'Room A',
    participants: {
      p1: participant('Dev User', 'dev@localhost', 'owner'),
      p2: participant('Lars Johansson', 'lars.johansson@fjord-systems.example'),
      p3: participant('Sophie Müller', 'sophie@eurotech.example'),
      p4: participant('Élise Moreau', 'elise.moreau@fjord-systems.example'),
      p5: participant('Astrid van der Berg', 'astrid@berglabs.example'),
    },
    recurrence: [{ frequency: 'weekly', byDay: [{ day: 'mo' }], interval: 2 }],
    alerts: { a1: { trigger: { '@type': 'OffsetTrigger', offset: '-PT10M', relativeTo: 'start' }, action: 'display' } },
  }),
  makeEvent('evt-003', 'cal-2', '1:1 with Lars', localDateTime(0, 14, 0), 'PT30M', {
    virtualLocations: { vl1: { uri: 'https://meet.example/lars-dev', name: 'Zoom' } },
    participants: {
      p1: participant('Dev User', 'dev@localhost', 'owner'),
      p2: participant('Lars Johansson', 'lars.johansson@fjord-systems.example'),
    },
    description: 'Weekly catch-up.',
  }),
  makeEvent('evt-004', 'cal-2', 'Code Review Session', localDateTime(0, 16, 0), 'PT1H', {
    location: 'Room B',
    participants: {
      p1: participant('Dev User', 'dev@localhost', 'owner'),
      p2: participant('Élise Moreau', 'elise.moreau@fjord-systems.example'),
    },
    description: 'Walk through the vCard import PR, mainly the merge dialogue.',
  }),
  makeEvent('evt-005', 'cal-2', 'Architecture Review', localDateTime(2, 11, 0), 'PT1H30M', {
    location: 'Room A',
    participants: {
      p1: participant('Dev User', 'dev@localhost', 'owner'),
      p2: participant('Astrid van der Berg', 'astrid@berglabs.example'),
      p3: participant('Lars Johansson', 'lars.johansson@fjord-systems.example'),
      p4: participant('Henrik Nielsen', 'henrik@nielsen-konsult.example'),
    },
    description: 'Review microservices → JMAP migration architecture.',
  }),
  // Overlapping event - deliberate conflict with Architecture Review
  makeEvent('evt-006', 'cal-2', 'Customer Call - EuroTech', localDateTime(2, 11, 30), 'PT45M', {
    virtualLocations: { vl1: { uri: 'https://meet.example/eurotech', name: 'Teams' } },
    participants: {
      p1: participant('Dev User', 'dev@localhost', 'owner'),
      p2: participant('Sophie Müller', 'sophie@eurotech.example'),
      p3: participant('Pierre Dubois', 'pierre@dubois.example'),
    },
    description: 'Rate limit escalation on the EuroTech account, ticket #4521.',
  }),
  makeEvent('evt-007', 'cal-2', 'Deployment Window', localDateTime(3, 22, 0), 'PT2H', {
    description: 'Calendar integration v2.3 goes to production. The rollback plan is in the runbook, Henrik is on call.',
    participants: {
      p1: participant('Dev User', 'dev@localhost', 'owner'),
      p2: participant('Henrik Nielsen', 'henrik@nielsen-konsult.example'),
    },
    alerts: {
      a1: { trigger: { '@type': 'OffsetTrigger', offset: '-PT30M', relativeTo: 'start' }, action: 'display' },
      a2: { trigger: { '@type': 'OffsetTrigger', offset: '-PT1H', relativeTo: 'start' }, action: 'email' },
    },
  }),
  makeEvent('evt-008', 'cal-2', 'Q1 Budget Review', localDateTime(3, 14, 0), 'PT1H', {
    location: 'Room B',
    participants: {
      p1: participant('Liam Ó Donaill', 'liam.odonaill@finanz.example', 'owner'),
      p2: participant('Dev User', 'dev@localhost'),
      p3: participant('Nils Andersson', 'nils@digitaal.example'),
    },
  }),
  makeEvent('evt-009', 'cal-2', 'Retro & Demo', localDateTime(4, 15, 0), 'PT1H30M', {
    location: 'Room A',
    virtualLocations: { vl1: { uri: 'https://meet.example/retro', name: 'Google Meet' } },
    participants: {
      p1: participant('Dev User', 'dev@localhost', 'owner'),
      p2: participant('Lars Johansson', 'lars.johansson@fjord-systems.example'),
      p3: participant('Sophie Müller', 'sophie@eurotech.example'),
      p4: participant('Élise Moreau', 'elise.moreau@fjord-systems.example'),
      p5: participant('Astrid van der Berg', 'astrid@berglabs.example'),
      p6: participant('Pierre Dubois', 'pierre@dubois.example'),
    },
    recurrence: [{ frequency: 'weekly', byDay: [{ day: 'fr' }], interval: 2 }],
  }),
  makeEvent('evt-010', 'cal-2', 'Brand Guidelines Review', localDateTime(5, 10, 0), 'PT1H', {
    virtualLocations: { vl1: { uri: 'https://meet.example/brand', name: 'Figma + Zoom' } },
    participants: {
      p1: participant('Dev User', 'dev@localhost'),
      p2: participant('María García', 'maria@garcia-design.example', 'owner'),
      p3: participant('Sophie Müller', 'sophie@eurotech.example'),
    },
  }),
  makeEvent('evt-011', 'cal-2', 'API Deprecation Deadline', localDateTime(30, 0, 0), 'P1D', {
    showWithoutTime: true,
    description: 'Payment API v2023-10 stops answering today. Both keys have to be on v2025-01.',
    color: '#d50000',
  }),

  // ===== Team calendar (cal-3) - social & team =====
  makeEvent('evt-012', 'cal-3', 'Team evening', localDateTime(5, 18, 0), 'PT3H', {
    location: 'Restaurante Fado, Zeedijk 62, Amsterdam',
    description: 'Set menu, paid by the company. Vegetarian option has to be flagged by Wednesday.',
    participants: {
      p1: participant('Katrin Bauer', 'katrin.bauer@charite.example', 'owner'),
      p2: participant('Dev User', 'dev@localhost'),
      p3: participant('Pierre Dubois', 'pierre@dubois.example'),
      p4: participant('Chiara Rossi', 'chiara@rossi.example'),
      p5: participant('Sophie Müller', 'sophie@eurotech.example'),
    },
  }),
  makeEvent('evt-013', 'cal-3', 'Team Retro: What went well?', localDateTime(-2, 16, 0), 'PT1H', {
    virtualLocations: { vl1: { uri: 'https://meet.example/retro-board', name: 'Miro + Meet' } },
    participants: {
      p1: participant('Dev User', 'dev@localhost', 'owner'),
      p2: participant('Lars Johansson', 'lars.johansson@fjord-systems.example'),
      p3: participant('Élise Moreau', 'elise.moreau@fjord-systems.example'),
      p4: participant('Sophie Müller', 'sophie@eurotech.example'),
    },
  }),
  makeEvent('evt-014', 'cal-3', 'Lunch & learn: how JMAP batches requests', localDateTime(4, 12, 0), 'PT1H', {
    location: 'Canteen, second floor',
    description: 'Dev User walks through batching and back-references, with the numbers from the prototype. Pizza at 12:00, talk at 12:15.',
    participants: {
      p1: participant('Dev User', 'dev@localhost', 'owner'),
      p2: participant('Astrid van der Berg', 'astrid@berglabs.example'),
      p3: participant('Isabelle Martin', 'isabelle.martin@sorbonne.example'),
    },
  }),
  makeEvent('evt-015', 'cal-3', 'Quarterly all-hands', localDateTime(60, 15, 0), 'PT1H30M', {
    location: 'Room A, and streamed',
    description: 'Numbers, roadmap, questions. Send questions in advance if you want an answer that has been thought about.',
    participants: {
      p1: participant('Sophie Müller', 'sophie@eurotech.example', 'owner'),
      p2: participant('Dev User', 'dev@localhost'),
      p3: participant('Pierre Dubois', 'pierre@dubois.example'),
      p4: participant('Chiara Rossi', 'chiara@rossi.example'),
      p5: participant('Katrin Bauer', 'katrin.bauer@charite.example'),
      p6: participant('Nils Andersson', 'nils@digitaal.example'),
    },
  }),
  makeEvent('evt-016', 'cal-3', 'Pasta course', localDateTime(12, 18, 30), 'PT2H30M', {
    location: 'La Cucina, Jordaan, Amsterdam',
    description: 'Three hours, you eat what you make. Chiara is teaching, which she volunteered for and may come to regret.',
    participants: {
      p1: participant('Chiara Rossi', 'chiara@rossi.example', 'owner'),
      p2: participant('Dev User', 'dev@localhost'),
      p3: participant('Pierre Dubois', 'pierre@dubois.example'),
      p4: participant('Katrin Bauer', 'katrin.bauer@charite.example'),
    },
  }),

  // ===== Personal calendar (cal-1) =====
  makeEvent('evt-017', 'cal-1', 'Fika with Nils', localDateTime(2, 15, 30), 'PT1H', {
    location: 'Koffiehuis Prinsengracht, Amsterdam',
    description: 'Catch-up over coffee.',
  }),
  makeEvent('evt-018', 'cal-1', 'Lake Como Weekend', localDateTime(14, 10, 0), 'P2D', {
    location: 'Villa sul Lago, Bellagio, Lake Como',
    description: 'Reservation LS-4419-BG.\nCheck-in from 15:00, check-out by 11:00.\nThe key box code is in the voucher.',
    showWithoutTime: true,
  }),
  makeEvent('evt-019', 'cal-1', 'Tandarts (Dentist)', localDateTime(7, 9, 30), 'PT45M', {
    location: 'Tandartspraktijk Centrum, Reguliersgracht 12, Amsterdam',
    description: 'Six-month check-up.',
    alerts: { a1: { trigger: { '@type': 'OffsetTrigger', offset: '-PT1H', relativeTo: 'start' }, action: 'display' } },
  }),
  makeEvent('evt-020', 'cal-1', 'Albert Cuyp Markt', localDateTime(6, 10, 0), 'PT2H', {
    location: 'Albert Cuypstraat, Amsterdam',
    description: 'Market run. Bread, cheese, olives, and whatever looks good.',
    showWithoutTime: false,
  }),
  makeEvent('evt-021', 'cal-1', 'Cycling to Vondelpark', localDateTime(6, 14, 0), 'PT1H30M', {
    location: 'Vondelpark, Amsterdam',
    description: 'Meet at the main entrance.',
  }),
  makeEvent('evt-022', 'cal-1', 'Yoga Class', localDateTime(0, 7, 0), 'PT1H', {
    location: 'De Nieuwe Yogaschool, Laurierstraat, Amsterdam',
    recurrence: [{ frequency: 'weekly', byDay: [{ day: 'mo' }, { day: 'we' }, { day: 'fr' }] }],
  }),
  makeEvent('evt-023', 'cal-1', 'Dutch Language Lesson', localDateTime(1, 19, 0), 'PT1H30M', {
    location: 'Taleninstituut, Plantage Middenlaan, Amsterdam',
    recurrence: [{ frequency: 'weekly', byDay: [{ day: 'tu' }] }],
    description: 'Semester 3: past tense and separable verbs.',
  }),
  makeEvent('evt-024', 'cal-1', 'Call with Mum', localDateTime(0, 18, 30), 'PT30M', {
    recurrence: [{ frequency: 'weekly', byDay: [{ day: 'su' }] }],
    description: 'Weekly call home.',
  }),
  // Overlapping personal events
  makeEvent('evt-025', 'cal-1', 'Haircut', localDateTime(6, 14, 30), 'PT45M', {
    location: 'Kapper de Luxe, Utrechtsestraat, Amsterdam',
    description: 'Overlaps with the bike ride. One of them has to move.',
  }),

  // ===== Holiday calendar (cal-4) - all-day events =====
  makeEvent('evt-026', 'cal-4', 'Koningsdag', localDateTime(42, 0, 0), 'P1D', {
    showWithoutTime: true,
    description: 'Public holiday in the Netherlands. Shops shut, the city centre is closed to cars.',
    color: '#ff6d00',
  }),
  makeEvent('evt-027', 'cal-4', 'Tag der Arbeit', localDateTime(48, 0, 0), 'P1D', {
    showWithoutTime: true,
    description: 'Public holiday in most of Europe. Stockholm and Berlin are closed.',
  }),
  makeEvent('evt-028', 'cal-4', 'Hemelvaartsdag', localDateTime(55, 0, 0), 'P1D', {
    showWithoutTime: true,
    description: 'Public holiday in the Netherlands. Most people take the Friday as well.',
  }),
  makeEvent('evt-029', 'cal-4', 'Bevrijdingsdag', localDateTime(52, 0, 0), 'P1D', {
    showWithoutTime: true,
    description: 'Liberation Day. A holiday for us, not for every employer in the country.',
  }),

  // ===== Birthday calendar (cal-5) =====
  makeEvent('evt-030', 'cal-5', '🎂 Sophie Müller', localDateTime(8, 0, 0), 'P1D', {
    showWithoutTime: true,
    recurrence: [{ frequency: 'yearly' }],
    description: 'She has said twice that she wants nothing. Bring cake anyway.',
  }),
  makeEvent('evt-031', 'cal-5', '🎂 Chiara Rossi', localDateTime(21, 0, 0), 'P1D', {
    showWithoutTime: true,
    recurrence: [{ frequency: 'yearly' }],
    description: 'Tiramisu, not cake.',
  }),
  makeEvent('evt-032', 'cal-5', '🎂 Pierre Dubois', localDateTime(45, 0, 0), 'P1D', {
    showWithoutTime: true,
    recurrence: [{ frequency: 'yearly' }],
    description: 'Wine, and he will notice which one.',
  }),
  makeEvent('evt-033', 'cal-5', '🎂 Lars Johansson', localDateTime(-3, 0, 0), 'P1D', {
    showWithoutTime: true,
    recurrence: [{ frequency: 'yearly' }],
    description: 'Was last week. It was not remembered.',
  }),

  // ===== JMAP Conf & travel (work calendar) =====
  makeEvent('evt-034', 'cal-2', 'JMAP Conf Amsterdam', localDateTime(28, 9, 0), 'P2D', {
    location: 'RAI Amsterdam Convention Centre',
    showWithoutTime: true,
    description: 'Your talk is day one, 14:00, main hall. Slides as PDF to the organisers by the Friday before.',
    participants: {
      p1: participant('Dev User', 'dev@localhost'),
      p2: participant('Sophie Müller', 'sophie@eurotech.example'),
      p3: participant('Isabelle Martin', 'isabelle.martin@sorbonne.example'),
    },
  }),
  makeEvent('evt-035', 'cal-2', 'FOSDEM Talk Prep', localDateTime(10, 13, 0), 'PT2H', {
    virtualLocations: { vl1: { uri: 'https://meet.example/fosdem-prep', name: 'Meet' } },
    description: 'Run through the FOSDEM proposal end to end and cut it down to 30 minutes.',
  }),

  // ===== Tasks (Personal cal-1 & Work cal-2) =====
  {
    id: 'task-001',
    uid: 'mock-task-001',
    '@type': 'Task',
    calendarIds: { 'cal-1': true },
    title: 'Send tax receipts to accountant',
    description: '',
    due: localDateTime(1, 0, 0),
    start: null,
    duration: null,
    timeZone: 'Europe/Amsterdam',
    showWithoutTime: true,
    progress: 'needs-action',
    priority: 1,
    privacy: 'public',
    keywords: null,
    categories: null,
    color: null,
    created: '2026-12-20T09:00:00Z',
    updated: '2026-12-20T09:00:00Z',
    recurrenceRules: null,
    alerts: null,
    relatedTo: null,
    iCalendar: { name: 'vtodo', properties: [['x-apple-sort-order', {}, 'unknown', '65536']] },
  },
  {
    id: 'task-002',
    uid: 'mock-task-002',
    '@type': 'Task',
    calendarIds: { 'cal-1': true },
    title: 'Renew passport before spring trip',
    description: '',
    due: localDateTime(4, 0, 0),
    start: null,
    duration: null,
    timeZone: 'Europe/Amsterdam',
    showWithoutTime: true,
    progress: 'needs-action',
    priority: 5,
    privacy: 'public',
    keywords: null,
    categories: null,
    color: null,
    created: '2026-12-21T09:00:00Z',
    updated: '2026-12-21T09:00:00Z',
    recurrenceRules: null,
    alerts: null,
    relatedTo: null,
    iCalendar: { name: 'vtodo', properties: [['x-apple-sort-order', {}, 'unknown', '131072']] },
  },
  {
    id: 'task-002-sub',
    uid: 'mock-task-002-sub',
    '@type': 'Task',
    calendarIds: { 'cal-1': true },
    title: 'Book biometric photo appointment',
    description: '',
    due: null,
    start: null,
    duration: null,
    timeZone: 'Europe/Amsterdam',
    showWithoutTime: true,
    progress: 'needs-action',
    priority: 0,
    privacy: 'public',
    keywords: null,
    categories: null,
    color: null,
    created: '2026-12-21T10:00:00Z',
    updated: '2026-12-21T10:00:00Z',
    recurrenceRules: null,
    alerts: null,
    relatedTo: { 'mock-task-002': { '@type': 'Relation', relation: { parent: true } } },
  },
  {
    id: 'task-003',
    uid: 'mock-task-003',
    '@type': 'Task',
    calendarIds: { 'cal-1': true },
    title: 'Order new bike lights',
    description: '',
    due: null,
    start: null,
    duration: null,
    timeZone: 'Europe/Amsterdam',
    showWithoutTime: true,
    progress: 'needs-action',
    priority: 0,
    privacy: 'public',
    keywords: null,
    categories: null,
    color: null,
    created: '2026-12-22T09:00:00Z',
    updated: '2026-12-22T09:00:00Z',
    recurrenceRules: null,
    alerts: null,
    relatedTo: null,
    iCalendar: { name: 'vtodo', properties: [['x-apple-sort-order', {}, 'unknown', '196608']] },
  },
  {
    id: 'task-004',
    uid: 'mock-task-004',
    '@type': 'Task',
    calendarIds: { 'cal-2': true },
    title: 'Review JMAP CalDAV sync notes',
    description: '',
    due: localDateTime(2, 0, 0),
    start: null,
    duration: null,
    timeZone: 'Europe/Amsterdam',
    showWithoutTime: true,
    progress: 'needs-action',
    priority: 2,
    privacy: 'public',
    keywords: null,
    categories: null,
    color: null,
    created: '2026-12-23T09:00:00Z',
    updated: '2026-12-23T09:00:00Z',
    recurrenceRules: null,
    alerts: null,
    relatedTo: null,
  },
  {
    id: 'task-005',
    uid: 'mock-task-005',
    '@type': 'Task',
    calendarIds: { 'cal-2': true },
    title: 'Prepare sprint demo slides',
    description: '',
    due: localDateTime(5, 0, 0),
    start: null,
    duration: null,
    timeZone: 'Europe/Amsterdam',
    showWithoutTime: true,
    progress: 'needs-action',
    priority: 0,
    privacy: 'public',
    keywords: null,
    categories: null,
    color: null,
    created: '2026-12-24T09:00:00Z',
    updated: '2026-12-24T09:00:00Z',
    recurrenceRules: null,
    alerts: null,
    relatedTo: null,
  },
] as Array<Record<string, unknown> & { id: string; calendarIds: Record<string, boolean> }>;

function handleCalendarGet(_args: MethodArgs, callId: string): MethodResult {
  return ['Calendar/get', { accountId: ACCOUNT_ID, state: nextState(), list: mockCalendars, notFound: [] }, callId];
}

function handleCalendarEventGet(args: MethodArgs, callId: string): MethodResult {
  const ids = args.ids as string[] | undefined;
  const list = ids ? calendarEvents.filter((e) => ids.includes(e.id)) : calendarEvents;
  return ['CalendarEvent/get', { accountId: ACCOUNT_ID, state: nextState(), list, notFound: [] }, callId];
}

function handleCalendarEventQuery(args: MethodArgs, callId: string): MethodResult {
  const filter = args.filter as Record<string, unknown> | undefined;
  // Global search sends several text parts, and then its bounds, as an AND.
  const matches = (e: (typeof calendarEvents)[number], condition: Record<string, unknown>): boolean => {
    const needle = [condition.text, condition.title].find((v): v is string => typeof v === 'string');
    if (needle) {
      const event = e as { title?: string; description?: string; locations?: Record<string, { name?: string }> | null };
      const locations = Object.values(event.locations ?? {}).map((l) => l?.name);
      if (!matchesText(needle, [event.title, event.description, ...locations])) return false;
    }
    if (condition.inCalendars) {
      const calIds = condition.inCalendars as string[];
      if (!calIds.some((cid) => (e.calendarIds as Record<string, boolean>)[cid])) return false;
    }
    return true;
  };
  const filtered = filter
    ? calendarEvents.filter((e) => matchesFilter(filter, (condition) => matches(e, condition)))
    : [...calendarEvents];
  const ids = filtered.map((e) => e.id);
  return ['CalendarEvent/query', { accountId: ACCOUNT_ID, queryState: nextState(), ids, total: ids.length, position: 0, canCalculateChanges: false }, callId];
}

function handleCalendarEventSet(args: MethodArgs, callId: string): MethodResult {
  const updated: Record<string, Record<string, unknown>> = {};
  const updateMap = args.update as Record<string, Record<string, unknown>> | undefined;
  if (updateMap) {
    for (const [id, patch] of Object.entries(updateMap)) {
      const idx = calendarEvents.findIndex((e) => e.id === id);
      if (idx >= 0) {
        calendarEvents[idx] = applyPatchObject(calendarEvents[idx], patch) as typeof calendarEvents[number];
        updated[id] = { updated: new Date().toISOString() };
      }
    }
  }
  return ['CalendarEvent/set', {
    accountId: ACCOUNT_ID,
    oldState: nextState(),
    newState: nextState(),
    created: null,
    updated: Object.keys(updated).length > 0 ? updated : null,
    destroyed: null,
  }, callId];
}

export const calendarMethods: Record<string, MethodHandler> = {
  'Calendar/get': handleCalendarGet,
  'CalendarEvent/get': handleCalendarEventGet,
  'CalendarEvent/query': handleCalendarEventQuery,
  'CalendarEvent/set': handleCalendarEventSet,
};