"use client";

import { useMemo, useState, type RefObject } from "react";
import { useTranslations } from "next-intl";
import { Dialog } from "@/components/ui/dialog";
import { AnchoredPopover, useIsPhoneViewport, type PopoverAnchorRect } from "@/components/ui/anchored-popover";
import { Button } from "@/components/ui/button";
import { Check, X } from "@/components/icons";
import { cn } from "@/lib/cn";
import { CalendarSelect } from "@/components/calendar/calendar-select";
import { groupCalendarsByAccount, preferredTarget } from "@/lib/calendar-targets";
import { useCollectionNames } from "@/hooks/use-collection-names";
import { useAccountStore } from "@/stores/account-store";
import { useCalendarStore } from "@/stores/calendar-store";
import type { Calendar } from "@/lib/jmap/types";

/**
 * "Copy to calendar…" for an event the user can't change, such as one from a
 * subscription (#1513): which of their own calendars gets the copy. The
 * calendar a new event would go to is preselected.
 */
export function CopyToCalendarDialog({
  isOpen,
  calendars,
  onClose,
  onCopy,
  anchorRect,
  anchorRef,
}: {
  isOpen: boolean;
  /** The calendars the user can add events to. */
  calendars: Calendar[];
  onClose: () => void;
  onCopy: (calendar: Calendar) => void;
  anchorRect?: PopoverAnchorRect | null;
  anchorRef?: RefObject<HTMLElement | null>;
}) {
  const t = useTranslations("ux_p2_pim_cal");
  const tCal = useTranslations("calendar");
  const tCommon = useTranslations("common");
  const isMobile = useIsPhoneViewport();
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const accounts = useAccountStore((s) => s.accounts);
  const groups = useMemo(() => groupCalendarsByAccount(calendars, accounts, activeAccountId), [calendars, accounts, activeAccountId]);
  const shownName = useCollectionNames();
  const lastEventCalendarIds = useCalendarStore((s) => s.lastEventCalendarIds);
  const [calendarId, setCalendarId] = useState(
    () => preferredTarget(calendars, activeAccountId, lastEventCalendarIds)?.id ?? calendars[0]?.id ?? "",
  );
  const target = calendars.find((c) => c.id === calendarId);
  const copy = () => {
    if (!target) return;
    onCopy(target);
  };

  if (isOpen && anchorRect && !isMobile) {
    return (
      <AnchoredPopover
        anchorRect={anchorRect}
        anchorRef={anchorRef}
        onClose={onClose}
        label={t("copy_to_calendar_title")}
        width={276}
        align="start"
        testId="copy-to-calendar-dialog"
      >
        <div className="flex items-center justify-between gap-2 px-3 pt-2.5 pb-2 border-b border-border">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-foreground">{t("copy_to_calendar_title")}</div>
            <div className="text-2xs text-muted-foreground truncate">{t("copy_to_calendar_hint")}</div>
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
        <div className="max-h-64 overflow-y-auto p-1.5 space-y-0.5">
          {groups.map((group) => (
            <div key={group.key} role={group.label === null ? undefined : "group"} aria-label={group.label ?? undefined} className="space-y-0.5">
              {group.label !== null && (
                <div className="truncate px-2.5 pb-1 pt-2 text-2xs font-semibold text-muted-foreground" title={group.label} aria-hidden="true">{group.label}</div>
              )}
              {group.calendars.map((cal) => {
                const isPreferred = cal.id === calendarId;
                return (
                  <button
                    key={cal.id}
                    type="button"
                    onClick={() => onCopy(cal)}
                    className={cn(
                      "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-start text-xs transition-colors hover:bg-muted",
                      isPreferred && "bg-primary/10 text-foreground font-medium",
                    )}
                  >
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full border border-border/40"
                      style={{ backgroundColor: cal.color || "var(--color-primary)" }}
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1 truncate">{shownName.calendar(cal)}</span>
                    {isPreferred && <Check className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </AnchoredPopover>
    );
  }

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      size="sm"
      title={t("copy_to_calendar_title")}
      description={t("copy_to_calendar_hint")}
      testId="copy-to-calendar-dialog"
      onSubmit={(e) => { e.preventDefault(); copy(); }}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose}>{tCal("form.cancel")}</Button>
          <Button type="submit" disabled={!target}>{t("copy_button")}</Button>
        </>
      }
    >
      <label htmlFor="copy-to-calendar-select" className="text-sm font-medium mb-1 block">{tCal("form.calendar_select")}</label>
      <CalendarSelect
        id="copy-to-calendar-select"
        calendars={calendars}
        value={calendarId}
        onChange={setCalendarId}
        className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-hidden"
      />
    </Dialog>
  );
}
