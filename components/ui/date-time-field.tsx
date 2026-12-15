"use client";

import { forwardRef, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { DateField } from "@/components/ui/date-field";
import { TimeField } from "@/components/ui/time-field";
import { cn } from "@/lib/cn";

const DATE_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/;

function split(value: string) {
  const match = DATE_TIME.exec(value);
  return match ? { date: match[1], time: match[2] } : { date: "", time: "" };
}

export interface DateTimeFieldProps {
  /** "yyyy-MM-ddTHH:mm" on the wall clock, or "" for none. Leave out to let the field keep its own. */
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  /** Told when the field holds a date without a time, a time without a date, or text that is neither. */
  onIncompleteChange?: (incomplete: boolean) => void;
  /** The time a newly picked date gets when no time is there yet. */
  defaultTime?: string;
  id?: string;
  name?: string;
  required?: boolean;
  disabled?: boolean;
  "aria-label"?: string;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
  datePlaceholder?: string;
  className?: string;
  dateClassName?: string;
  timeClassName?: string;
}

export const DateTimeField = forwardRef<HTMLInputElement, DateTimeFieldProps>(function DateTimeField(
  {
    value: controlled, defaultValue = "", onChange, onIncompleteChange, defaultTime = "09:00",
    id, name, required, disabled, datePlaceholder, className, dateClassName, timeClassName, ...aria
  },
  ref,
) {
  const t = useTranslations("date_field");
  const [own, setOwn] = useState(defaultValue);
  const value = controlled ?? own;
  const [parts, setParts] = useState(() => split(value));
  const [typing, setTyping] = useState(false);
  const [shown, setShown] = useState(value);
  if (value !== shown) {
    setShown(value);
    const next = split(value);
    if (value === "" ? parts.date && parts.time : next.date !== parts.date || next.time !== parts.time) setParts(next);
  }

  const incomplete = typing || !parts.date !== !parts.time;
  const lastIncomplete = useRef(false);
  const tell = useRef(onIncompleteChange);
  useEffect(() => {
    tell.current = onIncompleteChange;
  });
  useEffect(() => {
    if (lastIncomplete.current === incomplete) return;
    lastIncomplete.current = incomplete;
    tell.current?.(incomplete);
  }, [incomplete]);
  useEffect(() => () => {
    if (lastIncomplete.current) tell.current?.(false);
  }, []);

  const update = (date: string, time: string) => {
    const cleared = !date && !!parts.date;
    const next = { date, time: cleared ? "" : date && !time && !parts.date ? defaultTime : time };
    setParts(next);
    const composed = next.date && next.time ? next.date + "T" + next.time : "";
    if (composed === value) return;
    setShown(composed);
    if (controlled === undefined) setOwn(composed);
    onChange?.(composed);
  };

  const label = aria["aria-label"];
  return (
    <div role="group" aria-label={label} className={cn("flex flex-wrap items-center gap-2", className)}>
      <DateField
        ref={ref}
        id={id}
        value={parts.date}
        onChange={(date) => update(date, parts.time)}
        onInvalidChange={setTyping}
        incomplete={!parts.date !== !parts.time}
        required={required}
        disabled={disabled}
        placeholder={datePlaceholder}
        aria-label={label ? t("date_of", { field: label }) : t("date")}
        aria-invalid={aria["aria-invalid"]}
        aria-describedby={aria["aria-describedby"]}
        pickerLabel={label}
        className={cn("min-w-[9.5rem] flex-1", dateClassName)}
      />
      <TimeField
        value={parts.time}
        onChange={(time) => update(parts.date, time)}
        clearable
        required={required}
        disabled={disabled}
        aria-label={label ? t("time_of", { field: label }) : t("time")}
        aria-invalid={aria["aria-invalid"]}
        className={cn(
          "w-[6.5rem] shrink-0 rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-50",
          timeClassName,
        )}
      />
      {name !== undefined && (
        <input type="hidden" name={name} value={parts.date && parts.time ? parts.date + "T" + parts.time : ""} disabled={disabled} />
      )}
    </div>
  );
});
