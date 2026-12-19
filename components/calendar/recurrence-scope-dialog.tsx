"use client";

import { useState, useId, type RefObject } from "react";
import { useTranslations } from "next-intl";
import { ModalShell } from "@/components/ui/modal-shell";
import { AnchoredPopover, useIsPhoneViewport, type PopoverAnchorRect } from "@/components/ui/anchored-popover";
import { Button } from "@/components/ui/button";
import { Repeat, Trash2, X } from "@/components/icons";
import { cn } from "@/lib/cn";

export type RecurrenceEditScope = "this" | "this_and_future" | "all";

interface RecurrenceScopeDialogProps {
  isOpen: boolean;
  actionType: "edit" | "delete" | "rsvp";
  itemType?: "event" | "task";
  onSelect: (scope: RecurrenceEditScope) => void;
  onClose: () => void;
  /** A line under the question, e.g. that the participants get a cancellation. */
  note?: string;
  /** The series' title: a delete says which of its occurrences go (R3). */
  eventTitle?: string;
  anchorRect?: PopoverAnchorRect | null;
  anchorRef?: RefObject<HTMLElement | null>;
}

const DELETE_MESSAGES: Record<RecurrenceEditScope, string> = {
  this: "delete_this_message",
  this_and_future: "delete_following_message",
  all: "delete_all_message",
};

export function RecurrenceScopeDialog({
  isOpen,
  actionType,
  itemType = "event",
  onSelect,
  onClose,
  note,
  eventTitle = "",
  anchorRect,
  anchorRef,
}: RecurrenceScopeDialogProps) {
  const t = useTranslations("calendar.recurrence_scope");
  const tCommon = useTranslations("common");
  const isMobile = useIsPhoneViewport();
  const id = useId();
  const [selected, setSelected] = useState<RecurrenceEditScope>("this");


  if (!isOpen) return null;

  const isDelete = actionType === "delete";
  const isRsvp = actionType === "rsvp";
  const isTask = itemType === "task";

  // An attendee cannot split the organizer's series, so an answer covers
  // one occurrence or all of them.
  const options: { value: RecurrenceEditScope; label: string }[] = [
    { value: "this", label: t(isTask ? "this_task" : "this_event") },
    ...(isRsvp ? [] : [{ value: "this_and_future" as const, label: t(isTask ? "this_and_future_tasks" : "this_and_future") }]),
    { value: "all", label: t(isTask ? "all_tasks" : "all_events") },
  ];
  // The choice outlives the dialog closing; fall back when it is not offered.
  const choice = options.some((option) => option.value === selected) ? selected : options[0].value;
  const title = isDelete
    ? t(isTask ? "delete_task_question" : "delete_question")
    : isRsvp ? t("rsvp_title") : t(isTask ? "edit_task_title" : "edit_title");

  if (anchorRect && !isMobile) {
    return (
      <AnchoredPopover
        anchorRect={anchorRect}
        anchorRef={anchorRef}
        onClose={onClose}
        label={title}
        width={284}
        align="center"
        testId="recurrence-scope-popover"
      >
        <div className="flex items-start justify-between gap-2 px-3 pt-2.5 pb-2 border-b border-border">
          <div className="flex items-start gap-2 min-w-0">
            <span
              className={cn(
                "mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md",
                isDelete ? "bg-destructive/10 text-destructive" : "bg-primary/10 text-primary",
              )}
              aria-hidden="true"
            >
              {isDelete ? <Trash2 className="h-3.5 w-3.5" /> : <Repeat className="h-3.5 w-3.5" />}
            </span>
            <div className="min-w-0">
              <div className="text-xs font-semibold text-foreground">{title}</div>
              {note && <div className="text-[0.6875rem] text-muted-foreground mt-0.5">{note}</div>}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={tCommon("close")}
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
        <div className="p-1.5 space-y-0.5">
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              onClick={() => onSelect(option.value)}
              className={cn(
                "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-start text-xs font-medium transition-colors",
                isDelete
                  ? "text-foreground hover:bg-destructive/10 hover:text-destructive"
                  : "text-foreground hover:bg-muted",
              )}
            >
              <span className="truncate">{option.label}</span>
            </button>
          ))}
        </div>
      </AnchoredPopover>
    );
  }

  return (
    <ModalShell
      title={title}
      onClose={onClose}
      labelledBy={`${id}-title`}
      describedBy={`${id}-desc`}
      backdropClassName="fixed inset-0 bg-black/50 backdrop-blur-[2px] flex items-center justify-center z-[60] p-4 animate-in fade-in duration-150"
      className="bg-background border border-border rounded-lg shadow-xl w-full max-w-sm animate-in zoom-in-95 duration-200"
    >
      <div className="p-6">
        <div className="flex items-start gap-3 mb-4">
          <div className={`flex-shrink-0 w-10 h-10 rounded-full flex items-center justify-center ${
            isDelete ? "bg-destructive/10" : "bg-primary/10"
          }`}>
            {isDelete ? (
              <Trash2 className="w-5 h-5 text-destructive" />
            ) : (
              <Repeat className="w-5 h-5 text-primary" />
            )}
          </div>
          <div>
            <h2 id={`${id}-title`} className="text-lg font-semibold">
              {title}
            </h2>
            {/* A delete says what goes with the chosen scope, and that it is for good. */}
            <p id={`${id}-desc`} className="text-sm text-muted-foreground mt-1" aria-live="polite">
              {isDelete
                ? t(DELETE_MESSAGES[choice], { title: eventTitle })
                : isRsvp ? t("rsvp_description") : t(isTask ? "task_description" : "description")}
            </p>
            {note && <p className="text-sm text-muted-foreground mt-1">{note}</p>}
          </div>
        </div>

        <div className="space-y-2" role="radiogroup" aria-labelledby={`${id}-title`}>
          {options.map((option) => (
            <label
              key={option.value}
              className={`flex items-center gap-3 px-3 py-2.5 rounded-md cursor-pointer transition-colors ${
                choice === option.value
                  ? "bg-primary/10 border border-primary/30"
                  : "hover:bg-muted border border-transparent"
              }`}
            >
              <input
                type="radio"
                name={`${id}-scope`}
                value={option.value}
                checked={choice === option.value}
                onChange={() => setSelected(option.value)}
                className="accent-primary"
              />
              <span className="text-sm">{option.label}</span>
            </label>
          ))}
        </div>
      </div>

      <div className="flex items-center justify-end gap-3 px-6 pb-6">
        <Button variant="outline" onClick={onClose}>
          {t("cancel")}
        </Button>
        <Button
          variant={isDelete ? "destructive" : "default"}
          onClick={() => onSelect(choice)}
        >
          {isDelete ? t("delete") : isRsvp ? t("respond") : t("save")}
        </Button>
      </div>
    </ModalShell>
  );
}
