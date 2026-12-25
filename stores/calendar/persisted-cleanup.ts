import { getBrowserTimeZone, resolveTimeZone, toZonedDisplayDate } from '@/lib/timezone-core';
import { useSettingsStore } from '@/stores/settings-store';
import type { CalendarViewMode } from '@/stores/calendar/types';

export const KEPT_CALENDAR_VIEW_KEY = 'calendar-kept-view';
const CALENDAR_STORAGE_KEY = 'calendar-storage';
const CALENDAR_VIEW_MODES: CalendarViewMode[] = ['month', 'week', 'day', 'agenda', 'team-week', 'team-month', 'tasks'];

export function isCalendarViewMode(value: unknown): value is CalendarViewMode {
  return typeof value === 'string' && CALENDAR_VIEW_MODES.includes(value as CalendarViewMode);
}

export function getSafeCalendarViewMode(mode: unknown): CalendarViewMode {
  return isCalendarViewMode(mode) ? mode : 'month';
}

function displayNowWall(): Date {
  const tz = resolveTimeZone(useSettingsStore.getState().timeZone);
  return tz === getBrowserTimeZone() ? new Date() : toZonedDisplayDate(new Date(), tz);
}

function formatDay(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export interface KeptCalendarView {
  account: string;
  day: string;
  selectedCalendarIds: string[];
  calendarSelectionChosen: boolean;
  knownCalendarIds: string[] | null;
  hiddenTaskListIds: string[];
  viewMode: CalendarViewMode;
  selectedDate: string;
}

export interface RestoredCalendarViewPatch {
  selectedCalendarIds: string[];
  calendarSelectionChosen: boolean;
  knownCalendarIds: string[] | null;
  hiddenTaskListIds: string[];
  viewMode: CalendarViewMode;
  selectedDate?: Date;
}

export interface CalendarCleanupHooks {
  readViewState: () => {
    selectedCalendarIds: string[];
    calendarSelectionChosen: boolean;
    knownCalendarIds: string[] | null;
    hiddenTaskListIds: string[];
    viewMode: CalendarViewMode;
    selectedDate: Date;
  };
  applyRestoredView: (view: RestoredCalendarViewPatch) => void;
  clearSubscriptions: () => void;
  forgetSubscriptions: (owner: string) => void;
}

let liveHooks: CalendarCleanupHooks | null = null;
let pendingRestoredView: RestoredCalendarViewPatch | null = null;

export function registerCalendarCleanupHooks(hooks: CalendarCleanupHooks): void {
  liveHooks = hooks;
}

export function consumePendingCalendarView(): RestoredCalendarViewPatch | null {
  const view = pendingRestoredView;
  pendingRestoredView = null;
  return view;
}

function readStoredCalendarState(): Record<string, unknown> | null {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(CALENDAR_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { state?: Record<string, unknown> };
    return parsed?.state && typeof parsed.state === 'object' ? parsed.state : null;
  } catch {
    return null;
  }
}

function writeStoredCalendarState(updater: (state: Record<string, unknown>) => boolean): void {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(CALENDAR_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as { state?: Record<string, unknown>; version?: number };
    if (!parsed?.state || typeof parsed.state !== 'object') return;
    if (updater(parsed.state)) {
      localStorage.setItem(CALENDAR_STORAGE_KEY, JSON.stringify(parsed));
    }
  } catch {
    /* storage unavailable */
  }
}

function stringIds(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((id) => typeof id === 'string') ? value : null;
}

/** What setCalendarViewAside saves: read before the stores are cleared. */
export function readCalendarView(account: string): KeptCalendarView {
  if (liveHooks) {
    const state = liveHooks.readViewState();
    return {
      account,
      day: formatDay(displayNowWall()),
      selectedCalendarIds: [...state.selectedCalendarIds],
      calendarSelectionChosen: state.calendarSelectionChosen,
      knownCalendarIds: state.knownCalendarIds ? [...state.knownCalendarIds] : null,
      hiddenTaskListIds: [...state.hiddenTaskListIds],
      viewMode: state.viewMode,
      selectedDate: state.selectedDate.toISOString(),
    };
  }
  const persisted = readStoredCalendarState();
  const base = pendingRestoredView;
  return {
    account,
    day: formatDay(displayNowWall()),
    selectedCalendarIds: base?.selectedCalendarIds ?? stringIds(persisted?.selectedCalendarIds) ?? [],
    calendarSelectionChosen: base?.calendarSelectionChosen ?? (persisted?.calendarSelectionChosen === true),
    knownCalendarIds: base?.knownCalendarIds ?? stringIds(persisted?.knownCalendarIds),
    hiddenTaskListIds: base?.hiddenTaskListIds ?? stringIds(persisted?.hiddenTaskListIds) ?? [],
    viewMode: base?.viewMode ?? getSafeCalendarViewMode(persisted?.viewMode),
    selectedDate: (base?.selectedDate ?? displayNowWall()).toISOString(),
  };
}

/** Keep `view` for its account's next sign-in. Runs after the sign-out's cleanup, which removes it otherwise. */
export function setCalendarViewAside(view: KeptCalendarView): void {
  try {
    localStorage.setItem(KEPT_CALENDAR_VIEW_KEY, JSON.stringify(view));
  } catch {
    /* storage unavailable */
  }
}

/** At a sign-in: give `account` back what its last sign-out kept, and forget it either way. */
export function restoreCalendarViewSetAside(account: string): void {
  let kept: Partial<KeptCalendarView> | null = null;
  try {
    const text = localStorage.getItem(KEPT_CALENDAR_VIEW_KEY);
    localStorage.removeItem(KEPT_CALENDAR_VIEW_KEY);
    kept = text ? JSON.parse(text) as Partial<KeptCalendarView> : null;
  } catch {
    return;
  }
  if (!kept || kept.account !== account) return;
  const date = typeof kept.selectedDate === 'string' ? new Date(kept.selectedDate) : null;
  const sameDay = kept.day === formatDay(displayNowWall()) && date && !Number.isNaN(date.getTime());
  const patch: RestoredCalendarViewPatch = {
    selectedCalendarIds: stringIds(kept.selectedCalendarIds) ?? [],
    calendarSelectionChosen: kept.calendarSelectionChosen === true,
    knownCalendarIds: stringIds(kept.knownCalendarIds),
    hiddenTaskListIds: stringIds(kept.hiddenTaskListIds) ?? [],
    viewMode: getSafeCalendarViewMode(kept.viewMode),
    ...(sameDay ? { selectedDate: date } : {}),
  };
  if (liveHooks) {
    liveHooks.applyRestoredView(patch);
  } else {
    pendingRestoredView = patch;
  }
}

export function clearCalendarSubscriptions(): void {
  if (liveHooks) {
    liveHooks.clearSubscriptions();
    return;
  }
  writeStoredCalendarState((state) => {
    if (!Array.isArray(state.icalSubscriptions) || state.icalSubscriptions.length === 0) return false;
    state.icalSubscriptions = [];
    return true;
  });
}

export function forgetCalendarSubscriptionsForOwner(owner: string): void {
  if (liveHooks) {
    liveHooks.forgetSubscriptions(owner);
    return;
  }
  writeStoredCalendarState((state) => {
    if (!Array.isArray(state.icalSubscriptions)) return false;
    const filtered = state.icalSubscriptions.filter((s) => (s as { owner?: string })?.owner !== owner);
    if (filtered.length === state.icalSubscriptions.length) return false;
    state.icalSubscriptions = filtered;
    return true;
  });
}
