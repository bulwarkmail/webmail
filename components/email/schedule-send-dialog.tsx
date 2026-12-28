"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { DateTimeField } from "@/components/ui/date-time-field";
import { AnchoredPopover, useIsPhoneViewport, type PopoverAnchorRect } from "@/components/ui/anchored-popover";
import { Clock } from "@/components/icons";
import { useSettingsStore } from "@/stores/settings-store";
import { schedulePresets } from "@/lib/schedule-presets";
import { cn } from "@/lib/cn";
import { formatDateTime } from "@/lib/date-format";

/** `date` as a datetime-local input value, in local time. */
export function formatLocalDateTimeInput(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function defaultScheduleValue(): string {
  const tomorrowAtEight = new Date();
  tomorrowAtEight.setDate(tomorrowAtEight.getDate() + 1);
  tomorrowAtEight.setHours(8, 0, 0, 0);
  return formatLocalDateTimeInput(tomorrowAtEight);
}

export interface ScheduleSendDialogProps {
  isOpen: boolean;
  onClose: () => void;
  /** The chosen time as an ISO string, once it is in the future and allowed. */
  onSchedule: (delayedUntil: string) => void;
  /** Whether the server can hold a message for later at all. */
  supported: boolean;
  /** The server's limit in seconds (maxDelayedSend); 0 when it sets none. */
  maxDelayedSend?: number;
  /** Asks the server for its limit when a picked time is beyond maxDelayedSend. */
  findMaxDelayedSend?: () => Promise<number>;
  /** "Schedule send" in the composer, "Reschedule" for a scheduled message. */
  title?: string;
  /** The primary button. Defaults to the title. */
  confirmLabel?: string;
  /** Start from this time instead of tomorrow 8:00, e.g. the current schedule. */
  initialDate?: Date;
  /** The presets and the button wait, e.g. while the composer sends. */
  disabled?: boolean;
  /** When set (desktop), renders as a compact anchored popover instead of a centered modal. */
  anchorRect?: PopoverAnchorRect | null;
  anchorRef?: RefObject<HTMLElement | null>;
}

/**
 * Pick when a message goes out: the usual times in one click, or any other
 * in the field. The composer's Schedule send and the Scheduled folder's
 * Reschedule share it.
 */
export function ScheduleSendDialog({
  isOpen,
  onClose,
  onSchedule,
  supported,
  maxDelayedSend = 0,
  findMaxDelayedSend,
  title,
  confirmLabel,
  initialDate,
  disabled: disabledByCaller = false,
  anchorRect,
  anchorRef,
}: ScheduleSendDialogProps) {
  const t = useTranslations("email_composer");
  const tCommon = useTranslations("common");
  const isMobile = useIsPhoneViewport();
  const timeFormat = useSettingsStore((state) => state.timeFormat);
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [asking, setAsking] = useState(false);
  // Counts up when the pick changes or the dialog closes, so a late answer about the old one is dropped.
  const attempt = useRef(0);
  const disabled = disabledByCaller || asking;
  const fieldRef = useRef<HTMLInputElement>(null);
  const initialTime = initialDate?.getTime();

  useEffect(() => {
    const attempts = attempt;
    setAsking(false);
    return () => { attempts.current += 1; };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    setValue(initialTime && initialTime > Date.now()
      ? formatLocalDateTimeInput(new Date(initialTime))
      : defaultScheduleValue());
    setError("");
  }, [isOpen, initialTime]);

  const validate = (candidate: string, limit = maxDelayedSend): string | null => {
    if (!supported) return t("schedule_send_unsupported");
    if (!candidate) return t("schedule_send_required");
    const time = new Date(candidate).getTime();
    if (!Number.isFinite(time)) return t("schedule_send_invalid");
    if (time <= Date.now()) return t("schedule_send_future");
    if (limit > 0 && time > Date.now() + limit * 1000) return t("schedule_send_too_late");
    return null;
  };

  const changeValue = (next: string) => {
    attempt.current += 1;
    setAsking(false);
    setValue(next);
    setError("");
  };

  const scheduleAt = async (candidate: string) => {
    let problem = validate(candidate);
    if (problem && findMaxDelayedSend && !validate(candidate, 0)) {
      const mine = ++attempt.current;
      setAsking(true);
      const limit = await findMaxDelayedSend().catch(() => maxDelayedSend);
      if (mine !== attempt.current) return;
      setAsking(false);
      problem = validate(candidate, limit);
    }
    if (problem) {
      setError(problem);
      return;
    }
    onSchedule(new Date(candidate).toISOString());
  };

  const heading = title ?? t("schedule_send");

  if (isOpen && anchorRect && !isMobile) {
    return (
      <AnchoredPopover
        anchorRect={anchorRect}
        anchorRef={anchorRef}
        onClose={onClose}
        label={heading}
        testId="schedule-send-popover"
        width={344}
        align="end"
      >
        <div className="px-3 pt-2.5 pb-1 text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
          {heading}
        </div>
        <div className="flex flex-col p-1">
          {schedulePresets().map((preset) => (
            <button
              key={preset.key}
              type="button"
              onClick={() => void scheduleAt(formatLocalDateTimeInput(preset.date))}
              disabled={disabled}
              className="flex items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-start text-sm hover:bg-muted focus-visible:outline-hidden disabled:opacity-50"
            >
              <span className="flex items-center gap-2 min-w-0">
                <Clock className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="truncate">{t(`schedule_preset.${preset.key}`)}</span>
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {formatDateTime(preset.date, timeFormat, { weekday: "short", month: "short", day: "numeric" })}
              </span>
            </button>
          ))}
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void scheduleAt(value);
          }}
          className="border-t border-border p-2.5 space-y-2"
        >
          <DateTimeField
            ref={fieldRef}
            aria-label={heading}
            aria-invalid={!!error}
            value={value}
            defaultTime="08:00"
            onChange={changeValue}
            dateClassName={cn(error && "border-destructive")}
            timeClassName={cn(error && "border-destructive")}
          />
          <Button type="submit" size="sm" disabled={disabled} className="h-8 w-full px-3 text-xs">
            {confirmLabel ?? heading}
          </Button>
          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        </form>
      </AnchoredPopover>
    );
  }

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={heading}
      description={t("schedule_send_description")}
      initialFocus={fieldRef}
      onSubmit={(e) => {
        e.preventDefault();
        void scheduleAt(value);
      }}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose}>{tCommon("cancel")}</Button>
          <Button type="submit" disabled={disabled}>{confirmLabel ?? heading}</Button>
        </>
      }
    >
      {/* One click for the usual times; the field below takes any other. */}
      <div className="mb-4 flex flex-col">
        {schedulePresets().map((preset) => (
          <button
            key={preset.key}
            type="button"
            onClick={() => void scheduleAt(formatLocalDateTimeInput(preset.date))}
            disabled={disabled}
            className="flex items-center justify-between gap-3 rounded-md px-3 py-2 max-md:min-h-11 text-start text-sm hover:bg-muted focus-visible:outline-hidden disabled:opacity-50"
          >
            <span>{t(`schedule_preset.${preset.key}`)}</span>
            <span className="text-muted-foreground">
              {formatDateTime(preset.date, timeFormat, { weekday: "short", month: "short", day: "numeric" })}
            </span>
          </button>
        ))}
      </div>
      <DateTimeField
        ref={fieldRef}
        aria-label={heading}
        aria-invalid={!!error}
        value={value}
        defaultTime="08:00"
        onChange={changeValue}
        dateClassName={cn(error && "border-destructive")}
        timeClassName={cn(error && "border-destructive")}
      />
      {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
    </Dialog>
  );
}
