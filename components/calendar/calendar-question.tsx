"use client";

import { useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { useTranslations } from "next-intl";
import { ANSWER_GUARD_MS, InlineQuestion, useSecondClickGuard } from "@/components/ui/ask-in-place";
import { isContextMenuOpen } from "@/components/ui/context-menu";
import type { RecurrenceEditScope } from "@/components/calendar/recurrence-scope-dialog";
import { useOwnsKeyboard } from "@/hooks/use-pane-context";
import { getParticipantList, userOrganizes } from "@/lib/calendar-participants";
import { getEventEndDate } from "@/lib/calendar-utils";
import { isRecurringEvent } from "@/components/calendar/series-scope";
import type { CalendarEvent } from "@/lib/jmap/types";
import { cn } from "@/lib/cn";
import { calendarAddressKey } from "@/lib/calendar-address";

/** Something else that answers its own keys: a dialog, a menu, a toast. */
const OTHER_LAYER = '[role="dialog"], [role="alertdialog"], [role="menu"], .toast-item';
const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled)';

/**
 * What a question in an event's card, an editor's button row or a task's row needs of the
 * page around it: Escape answers no wherever the focus is, before the card or the editor
 * closes for it, and the focus goes back into the card, editor or list when the question
 * is gone. The question stands right after the row it hides.
 */
function useQuestionInHost(rootRef: RefObject<HTMLElement | null>, onNo: () => void) {
  const latest = useRef(onNo);
  useLayoutEffect(() => {
    latest.current = onNo;
  });

  const openerRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && !root.contains(focused)) openerRef.current = focused;
    const opener = openerRef.current;
    const host = root.closest<HTMLElement>('[role="dialog"]');
    const before = root.previousElementSibling;
    const hiddenRow = before?.classList.contains("hidden") ? before : null;
    return () => {
      requestAnimationFrame(() => {
        const active = document.activeElement;
        if (active && active !== document.body) return;
        const reachable = opener?.isConnected && opener !== document.body && (!host || host.contains(opener)) ? opener : null;
        const row = hiddenRow?.isConnected ? hiddenRow.querySelector<HTMLElement>(FOCUSABLE) : null;
        const inHost = host?.isConnected ? host.querySelector<HTMLElement>(FOCUSABLE) : null;
        (reachable ?? row ?? inHost)?.focus({ preventScroll: true });
      });
    };
  }, [rootRef]);

  const ownsKeyboard = useOwnsKeyboard();
  useEffect(() => {
    if (!ownsKeyboard) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || isContextMenuOpen()) return;
      const root = rootRef.current;
      if (!root) return;
      const layer = document.activeElement?.closest(OTHER_LAYER);
      if (layer && !layer.contains(root)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      latest.current();
    };
    // Captured on the window: the card and the editors listen there too.
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [ownsKeyboard, rootRef]);
}

interface Choice {
  scope: RecurrenceEditScope;
  label: string;
  /** Kept apart from the ones above it by a line. */
  apart?: boolean;
}

/** A question with more than one yes: one click on a line answers it. Starts on Cancel. */
function ChoiceQuestion({ title, children, choices, destructive = false, onAnswer, className, testId }: {
  title?: string;
  children: ReactNode;
  choices: Choice[];
  destructive?: boolean;
  onAnswer: (scope: RecurrenceEditScope | null) => void;
  className?: string;
  testId?: string;
}) {
  const t = useTranslations("calendar.recurrence_scope");
  const rootRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const labelId = useId();
  const shownAt = useRef(0);
  useQuestionInHost(rootRef, () => onAnswer(null));
  useSecondClickGuard(rootRef);
  useEffect(() => {
    shownAt.current = performance.now();
    rootRef.current?.scrollIntoView?.({ block: "nearest" });
    cancelRef.current?.focus({ preventScroll: true });
  }, []);

  const answer = (scope: RecurrenceEditScope | null) => (e: MouseEvent) => {
    e.stopPropagation();
    // The second half of a double click on what asked.
    if (e.detail > 0 && performance.now() - shownAt.current < ANSWER_GUARD_MS) return;
    onAnswer(scope);
  };
  // Enter held down on the button that asked must not go on to answer.
  const ignoreRepeat = (e: KeyboardEvent) => {
    if (e.repeat && (e.key === "Enter" || e.key === " ")) e.preventDefault();
  };
  // Its text lines up with the question, its hover reaches past it.
  const line = "-mx-2 flex min-h-9 w-[calc(100%+1rem)] items-center rounded-md px-2 text-start text-sm max-md:min-h-11";
  return (
    <div
      ref={rootRef}
      role="group"
      aria-labelledby={labelId}
      data-testid={testId}
      onKeyDown={ignoreRepeat}
      onClick={(e) => e.stopPropagation()}
      className={cn("w-full bg-muted/30 px-4 py-3 text-sm text-foreground", className)}
    >
      <div id={labelId} className="pb-1 wrap-anywhere">
        {title && <span className="block font-medium">{title}</span>}
        {children}
      </div>
      {choices.map((choice) => (
        <div key={choice.scope} className={cn(choice.apart && "mt-1 border-t border-border pt-1")}>
          <button
            type="button"
            aria-describedby={labelId}
            onClick={answer(choice.scope)}
            className={cn(line, destructive ? "text-red-600 hover:bg-destructive/10 dark:text-red-400" : "hover:bg-muted")}
          >
            {choice.label}
          </button>
        </div>
      ))}
      <button ref={cancelRef} type="button" data-question-start="" aria-describedby={labelId} onClick={answer(null)} className={cn(line, "hover:bg-muted")}>
        {t("cancel")}
      </button>
    </div>
  );
}

/** How many people other than the user are told when `event` is deleted: none unless the user organizes it. */
export function cancellationsSent(event: CalendarEvent, userEmails: string[], sendScheduling: boolean | undefined): number {
  if (!sendScheduling || !userOrganizes(event, userEmails)) return 0;
  // Nobody is written to about a meeting that is over.
  if (!isRecurringEvent(event) && getEventEndDate(event).getTime() < Date.now()) return 0;
  const mine = new Set(userEmails.map(calendarAddressKey));
  return getParticipantList(event).filter((p) => !p.isOrganizer && !mine.has(calendarAddressKey(p.email))).length;
}

/**
 * Asks before an event or a task is deleted, in its card, its editor's button row or its
 * row in the list. One of a series says how much of the series goes. Answers with the
 * scope, "this" for one that doesn't repeat, or null for no.
 */
export function DeleteQuestion({ item, repeats, othersTold = 0, title, onAnswer, className }: {
  item: "event" | "task";
  repeats: boolean;
  /** The other participants, when they are written to (cancellationsSent). */
  othersTold?: number;
  /** Names it where the question takes the place of its title. */
  title?: string;
  onAnswer: (scope: RecurrenceEditScope | null) => void;
  className?: string;
}) {
  const t = useTranslations("calendar");
  const isTask = item === "task";
  const told = othersTold > 0 ? t("delete_dialog.others_cancellation") : null;
  if (!repeats) return <SingleDelete item={item} told={told} title={title} onAnswer={onAnswer} className={className} />;
  return (
    <ChoiceQuestion
      testId="delete-question"
      title={title}
      destructive
      onAnswer={onAnswer}
      className={className}
      choices={[
        { scope: "this", label: t(isTask ? "recurrence_scope.delete_this_task" : "recurrence_scope.delete_this_event") },
        { scope: "this_and_future", label: t(isTask ? "recurrence_scope.delete_following_tasks" : "recurrence_scope.delete_following_events") },
        { scope: "all", label: t(isTask ? "recurrence_scope.delete_all_tasks" : "recurrence_scope.delete_all_events"), apart: true },
      ]}
    >
      {t(isTask ? "recurrence_scope.task_repeats" : "recurrence_scope.event_repeats")}
      <span className="block text-muted-foreground">
        {told}{told && " "}{t("recurrence_scope.delete_no_undo")}
      </span>
    </ChoiceQuestion>
  );
}

function SingleDelete({ item, told, title, onAnswer, className }: {
  item: "event" | "task";
  told: string | null;
  title?: string;
  onAnswer: (scope: RecurrenceEditScope | null) => void;
  className?: string;
}) {
  const t = useTranslations("calendar");
  const tConfirm = useTranslations("confirm_dialog");
  const rootRef = useRef<HTMLDivElement>(null);
  useQuestionInHost(rootRef, () => onAnswer(null));
  return (
    <div ref={rootRef} data-testid="delete-question" className="shrink-0" onClick={(e) => e.stopPropagation()}>
      <InlineQuestion
        message={title ? t("delete_dialog.task_message", { title }) : told ?? tConfirm("cannot_undo")}
        confirmText={t(item === "task" ? "tasks.delete" : "events.delete")}
        variant="destructive"
        onAnswer={(yes) => onAnswer(yes ? "this" : null)}
        className={className}
      />
    </div>
  );
}

/** Which occurrences an answer to a recurring invitation is for. An attendee can't split the organizer's series. */
export function AnswerScopeQuestion({ onAnswer, className }: {
  onAnswer: (scope: RecurrenceEditScope | null) => void;
  className?: string;
}) {
  const t = useTranslations("calendar.recurrence_scope");
  return (
    <ChoiceQuestion
      testId="answer-scope-question"
      onAnswer={onAnswer}
      className={className}
      choices={[{ scope: "this", label: t("this_event") }, { scope: "all", label: t("all_events") }]}
    >
      {t("rsvp_description")}
    </ChoiceQuestion>
  );
}
