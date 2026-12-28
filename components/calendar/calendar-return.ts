"use client";

import { useLayoutEffect } from "react";
import { create } from "zustand";
import type { EventFormDraft } from "@/components/calendar/use-event-changes";
import type { TaskFormDraft } from "@/components/calendar/task-modal";
import { goInApp } from "@/lib/plugin-sandbox/page-navigation";
import { appPath } from "@/lib/deep-links";
import { withLogin } from "@/lib/switch-to-login";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { CalendarEvent, CalendarTask } from "@/lib/jmap/types";
import { resolveAccountClient, splitLoginId } from "@/lib/cross-account-ids";
import { useCalendarStore } from "@/stores/calendar-store";
import { resolveMutationTarget } from "@/stores/calendar/occurrences";
import { useTaskStore } from "@/stores/task-store";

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

/**
 * Whether the event or task a discarded form was opened on has been deleted since. For an
 * occurrence, whether its series has. No when that can't be found out, such as offline,
 * and never while it is still listed here: taken for deleted, it would be saved twice.
 */
export async function isOpenedOnGone(client: IJMAPClient, action: DiscardedEvent | DiscardedTask): Promise<boolean> {
  try {
    if (action.kind === "event") {
      const opened = action.event;
      if (!opened || useCalendarStore.getState().events.some((e) => e.id === opened.id)) return false;
      const target = resolveMutationTarget([opened], opened.id, "series");
      const event = await resolveAccountClient(client, target.localAccountId).getCalendarEvent(target.realId, target.targetAccountId);
      return event === null;
    }
    const id = action.task && (action.task.seriesId ?? action.task.id);
    if (!id || useTaskStore.getState().tasks.some((task) => task.id === id)) return false;
    const target = splitLoginId(id);
    return (await resolveAccountClient(client, target.localAccountId).getCalendarTask?.(target.raw)) === null;
  } catch {
    return false;
  }
}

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

/**
 * Hands `next` to the calendar, going there, and to its login, when another one is on
 * screen. `unreachable` when that login can't be reached: nothing was handed over then.
 */
export function returnToCalendar(next: CalendarReturn, unreachable: () => void): void {
  withLogin(next.login, () => {
    useCalendarReturnStore.setState({ waiting: next });
    if (onScreen.includes(next.surface)) return;
    const path = next.surface === "tasks" ? "/tasks" : "/calendar";
    goInApp(path, appPath(path));
  }, unreachable);
}
