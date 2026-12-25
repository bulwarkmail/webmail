"use client";

import { useLayoutEffect } from "react";
import { create } from "zustand";
import type { EventFormDraft } from "@/components/calendar/use-event-changes";
import type { TaskFormDraft } from "@/components/calendar/task-modal";
import { goInApp } from "@/lib/plugin-sandbox/page-navigation";
import { appPath } from "@/lib/deep-links";
import { debug } from "@/lib/debug";
import { useAuthStore } from "@/stores/auth-store";
import type { CalendarEvent, CalendarTask } from "@/lib/jmap/types";

type Surface = "calendar" | "tasks";

/** An event editor closed with unsaved input: what it was opened on, and what it held. */
interface DiscardedEvent {
  kind: "event";
  event: CalendarEvent | null;
  copyOf: CalendarEvent | null;
  date?: Date;
  endDate?: Date;
  allDay: boolean;
  title?: string;
  calendarId?: string;
  startInEdit: boolean;
  form: EventFormDraft;
}

interface DiscardedTask {
  kind: "task";
  task: CalendarTask | null;
  parent: CalendarTask | null;
  dueDate?: Date;
  form: TaskFormDraft;
}

/** What a toast's button goes on with in the calendar, also from another page. */
export type CalendarReturn = {
  surface: Surface;
  /** The login the ids in it belong to. */
  login: string | null;
  action: DiscardedEvent | DiscardedTask | { kind: "delete"; event: CalendarEvent };
};

/** Waits here until the calendar is on screen as that login. In memory only: it may hold picked files. */
export const useCalendarReturnStore = create<{ waiting: CalendarReturn | null }>(() => ({ waiting: null }));

const onScreen: Surface[] = [];

/** Says that this calendar (or Tasks) is the one on screen. */
export function useCalendarOnScreen(surface: Surface, inFront: boolean): void {
  useLayoutEffect(() => {
    if (!inFront) return;
    onScreen.push(surface);
    return () => { onScreen.splice(onScreen.indexOf(surface), 1); };
  }, [surface, inFront]);
}

/** Hands `next` to the calendar, going there, and to its login, when another one is on screen. */
export function returnToCalendar(next: CalendarReturn): void {
  useCalendarReturnStore.setState({ waiting: next });
  const auth = useAuthStore.getState();
  if (next.login && auth.activeAccountId !== next.login) {
    auth.switchAccount(next.login).catch((error: unknown) => {
      useCalendarReturnStore.setState({ waiting: null });
      debug.error("Failed to switch back to the event's account:", error);
    });
  }
  if (onScreen.includes(next.surface)) return;
  const path = next.surface === "tasks" ? "/tasks" : "/calendar";
  goInApp(path, appPath(path));
}
