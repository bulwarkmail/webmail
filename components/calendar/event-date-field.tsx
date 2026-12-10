"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { format, isValid, parseISO } from "date-fns";
import { Calendar } from "@/components/icons";
import { IconButton } from "@/components/ui/icon-button";
import { displayNow } from "@/lib/timezone";
import { cn, resolveDateLocale } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings-store";
import { MiniCalendar } from "./mini-calendar";

const DATE_PATTERN = "yyyy-MM-dd";
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const withoutDirectionMarks = (text: string) => text.replace(/[\u061c\u200e\u200f]/g, "");

interface EventDateFieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** The label for screen readers only, where the row's icon says what the field is. */
  hideLabel?: boolean;
  className?: string;
}

export function EventDateField({ id, label, value, onChange, hideLabel = false, className }: EventDateFieldProps) {
  const t = useTranslations("ux_p3_pim_pc");
  const locale = useLocale();
  const dateLocale = useSettingsStore((s) => s.dateLocale);
  const [draft, setDraft] = useState<string | null>(null);
  const [month, setMonth] = useState<Date | null>(null);
  const fieldRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const open = month !== null;
  const labelId = id + "-label";
  const selected = parseISO(value);

  const { formatter, pattern } = useMemo(() => {
    // Event dates are Gregorian wall-clock days, independent of the display zone.
    const formatter = new Intl.DateTimeFormat(resolveDateLocale(dateLocale, locale), {
      calendar: "gregory", numberingSystem: "latn", day: "2-digit", month: "2-digit", year: "numeric",
    });
    const parts = formatter.formatToParts(new Date(2026, 10, 15)).map((part) => {
      if (part.type === "year") return "(?<year>\\d{4})";
      if (part.type === "month" || part.type === "day") return "(?<" + part.type + ">\\d{1,2})";
      return withoutDirectionMarks(part.value).replace(/[.*+?^$()|[\]\\]/g, "\\$&");
    });
    return { formatter, pattern: new RegExp("^" + parts.join("") + "$") };
  }, [dateLocale, locale]);

  const parse = (text: string) => {
    const input = withoutDirectionMarks(text.trim());
    const parts = pattern.exec(input)?.groups;
    const iso = ISO_DATE.test(input) ? input : parts
      ? [parts.year, parts.month.padStart(2, "0"), parts.day.padStart(2, "0")].join("-")
      : "";
    const date = parseISO(iso);
    return isValid(date) && format(date, DATE_PATTERN) === iso ? iso : null;
  };

  useEffect(() => {
    if (!open) return;
    panelRef.current?.querySelector<HTMLButtonElement>('[data-mini-day][tabindex="0"]')?.focus();
    const document = fieldRef.current?.ownerDocument;
    const outside = (event: PointerEvent) => {
      if (!fieldRef.current?.contains(event.target as Node)) setMonth(null);
    };
    document?.addEventListener("pointerdown", outside);
    return () => document?.removeEventListener("pointerdown", outside);
  }, [open]);

  const closePicker = () => {
    triggerRef.current?.focus();
    setMonth(null);
  };
  const displayValue = isValid(selected) && dateLocale !== "iso" ? formatter.format(selected) : value;
  const invalid = draft !== null && draft.trim() !== "" && parse(draft) === null;

  return (
    <div
      ref={fieldRef}
      className={cn("relative", className)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setMonth(null);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.preventDefault();
          event.stopPropagation();
          closePicker();
        }
      }}
    >
      <label id={labelId} htmlFor={id} className={hideLabel ? "sr-only" : "mb-1 block text-sm font-medium"}>{label}</label>
      <div className="flex items-center rounded-md border border-input bg-background focus-within:ring-2 focus-within:ring-ring">
        <input
          id={id}
          type="text"
          autoComplete="off"
          spellCheck={false}
          dir="ltr"
          value={draft ?? displayValue}
          aria-invalid={invalid || undefined}
          className="min-w-0 w-full bg-transparent px-3 py-2 text-sm outline-none"
          onChange={(event) => {
            const input = event.target.value;
            setDraft(input);
            const iso = parse(input);
            if (iso !== null && iso !== value) onChange(iso);
          }}
          onBlur={() => setDraft(null)}
          onKeyDown={(event) => {
            if (event.key === "Enter") setDraft(null);
          }}
        />
        <IconButton
          ref={triggerRef}
          label={t("due_pick")}
          aria-describedby={labelId}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? id + "-picker" : undefined}
          onClick={() => setMonth(open ? null : isValid(selected) ? selected : displayNow())}
          className="me-0.5 shrink-0 text-muted-foreground"
        >
          <Calendar aria-hidden="true" />
        </IconButton>
      </div>
      {month && (
        <div
          ref={panelRef}
          id={id + "-picker"}
          role="dialog"
          aria-label={label}
          className="absolute start-0 top-full z-20 mt-1 w-[min(19rem,calc(100vw-3rem))] rounded-md border border-border bg-popover p-2 text-popover-foreground shadow-lg"
        >
          <MiniCalendar
            selectedDate={isValid(selected) ? selected : month}
            displayMonth={month}
            onSelectDate={(day) => {
              onChange(format(day, DATE_PATTERN));
              closePicker();
            }}
            onChangeMonth={setMonth}
            showPluginMarks={false}
          />
        </div>
      )}
    </div>
  );
}
