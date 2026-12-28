"use client";

import { forwardRef, useEffect, useLayoutEffect, useMemo, useRef, useState, type InputHTMLAttributes } from "react";
import { useLocale, useTranslations } from "next-intl";
import { format, isValid, parseISO } from "date-fns";
import { Calendar } from "@/components/icons";
import { MiniCalendar } from "@/components/calendar/mini-calendar";
import { useOutsidePress } from "@/hooks/use-dismiss";
import { IconButton } from "@/components/ui/icon-button";
import { displayNow } from "@/lib/timezone";
import { cn } from "@/lib/cn";
import { resolveDateLocale } from "@/lib/date-format";
import { useSettingsStore } from "@/stores/settings-store";

const DATE_PATTERN = "yyyy-MM-dd";
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const withoutDirectionMarks = (text: string) => text.replace(/[\u061c\u200e\u200f]/g, "");

function opensAbove(field: HTMLElement, panel: HTMLElement): boolean {
  const view = field.ownerDocument.defaultView ?? window;
  const { top, bottom } = field.getBoundingClientRect();
  const needed = panel.offsetHeight + 8;
  let ceiling = 0;
  let floor = view.innerHeight;
  for (let box = field.parentElement; box; box = box.parentElement) {
    if (view.getComputedStyle(box).overflowY === "visible") continue;
    const edges = box.getBoundingClientRect();
    ceiling = Math.max(ceiling, edges.top);
    floor = Math.min(floor, edges.bottom);
  }
  return bottom + needed > floor && top - needed >= ceiling;
}

export function useDateText() {
  const locale = useLocale();
  const dateLocale = useSettingsStore((s) => s.dateLocale);
  return useMemo(() => {
    const formatter = new Intl.DateTimeFormat(resolveDateLocale(dateLocale, locale), {
      calendar: "gregory", numberingSystem: "latn", day: "2-digit", month: "2-digit", year: "numeric",
    });
    const parts = formatter.formatToParts(new Date(2026, 10, 15)).map((part) => {
      if (part.type === "year") return "(?<year>\\d{4})";
      if (part.type === "month" || part.type === "day") return "(?<" + part.type + ">\\d{1,2})";
      return withoutDirectionMarks(part.value).replace(/[.*+?^$()|[\]\\]/g, "\\$&");
    });
    const pattern = new RegExp("^" + parts.join("") + "$");
    const show = (iso: string) => {
      const date = parseISO(iso);
      return ISO_DATE.test(iso) && isValid(date) && dateLocale !== "iso"
        ? withoutDirectionMarks(formatter.format(date))
        : iso;
    };
    const read = (text: string) => {
      const input = withoutDirectionMarks(text.trim());
      const found = pattern.exec(input)?.groups;
      const iso = ISO_DATE.test(input) ? input : found
        ? [found.year, found.month.padStart(2, "0"), found.day.padStart(2, "0")].join("-")
        : "";
      const date = parseISO(iso);
      return isValid(date) && format(date, DATE_PATTERN) === iso ? iso : null;
    };
    return { show, read, example: show(new Date().getFullYear() + "-12-31") };
  }, [dateLocale, locale]);
}

export function invalidDateField(root: ParentNode | null | undefined): HTMLInputElement | null {
  const fields = root ? Array.from(root.querySelectorAll<HTMLInputElement>("input[data-date-field]")) : [];
  return fields.find((field) => field.validity.customError) ?? null;
}

export interface DateFieldProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "defaultValue" | "onChange" | "type" | "min" | "max"> {
  /** "yyyy-MM-dd", or "" for no date. Leave out to let the field keep its own. */
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  /** Whether emptying the text hands on "". Otherwise it goes back to the last date. */
  clearable?: boolean;
  /** Told when the typed text stops or starts being a date. */
  onInvalidChange?: (invalid: boolean) => void;
  /** Classes for the box around the text and the picker button. */
  className?: string;
  inputClassName?: string;
  /** The picker's name for screen readers; the input's own label when left out. */
  pickerLabel?: string;
  /** The element that names the field, read out with the picker button. */
  labelId?: string;
  /** Holds the form back while something next to the field is missing, such as the date to a time. */
  incomplete?: boolean;
}

export const DateField = forwardRef<HTMLInputElement, DateFieldProps>(function DateField(
  {
    value: controlled, defaultValue = "", onChange, clearable = true, onInvalidChange,
    className, inputClassName, pickerLabel, labelId, incomplete = false, name, id, placeholder, disabled,
    onBlur, onKeyDown, ...props
  },
  ref,
) {
  const t = useTranslations("ux_p3_pim_pc");
  const tField = useTranslations("date_field");
  const { show, read, example } = useDateText();
  const [own, setOwn] = useState(defaultValue);
  const value = controlled ?? own;
  const [draft, setDraft] = useState<string | null>(null);
  const [month, setMonth] = useState<Date | null>(null);
  const [above, setAbove] = useState(false);
  const fieldRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const open = month !== null;
  const selected = parseISO(value);
  const hasDate = ISO_DATE.test(value) && isValid(selected);
  const empty = draft !== null && draft.trim() === "";
  const invalid = draft !== null && !empty ? read(draft) === null : empty && !clearable && hasDate;
  const pickerId = (id ?? name ?? "date") + "-picker";

  const committed = useRef(value);
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    if (value !== committed.current) setDraft(null);
  }

  const commit = (next: string) => {
    committed.current = next;
    if (next === value) return;
    if (controlled === undefined) setOwn(next);
    onChange?.(next);
  };

  const blocked = invalid || incomplete;
  const invalidMessage = tField("invalid", { example });
  useEffect(() => {
    inputRef.current?.setCustomValidity(blocked ? invalidMessage : "");
  }, [blocked, invalidMessage]);

  const lastInvalid = useRef(false);
  useEffect(() => {
    if (lastInvalid.current === invalid) return;
    lastInvalid.current = invalid;
    onInvalidChange?.(invalid);
  }, [invalid, onInvalidChange]);

  useLayoutEffect(() => {
    if (open && fieldRef.current && panelRef.current) setAbove(opensAbove(fieldRef.current, panelRef.current));
  }, [open]);
  useEffect(() => {
    if (open) panelRef.current?.querySelector<HTMLButtonElement>('[data-mini-day][tabindex="0"]')?.focus();
  }, [open]);
  useOutsidePress(open, [fieldRef], () => setMonth(null), { event: "pointerdown" });

  const closePicker = () => {
    triggerRef.current?.focus();
    setMonth(null);
  };

  return (
    <div
      ref={fieldRef}
      className={cn(
        "relative flex items-center rounded-md border border-input bg-background focus-within:ring-2 focus-within:ring-ring",
        disabled && "opacity-50",
        className,
      )}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setMonth(null);
      }}
      onKeyDownCapture={(event) => {
        if (event.key === "Escape" && open) {
          event.preventDefault();
          event.stopPropagation();
          closePicker();
        }
      }}
    >
      <input
        {...props}
        ref={(node) => {
          inputRef.current = node;
          if (typeof ref === "function") ref(node);
          else if (ref) ref.current = node;
        }}
        id={id}
        type="text"
        data-date-field=""
        autoComplete="off"
        spellCheck={false}
        dir="ltr"
        disabled={disabled}
        placeholder={placeholder ?? example}
        value={draft ?? show(value)}
        aria-invalid={invalid || props["aria-invalid"] || undefined}
        className={cn("min-w-0 w-full bg-transparent ps-2.5 pe-1 py-2 text-sm outline-none placeholder:text-muted-foreground", inputClassName)}
        onChange={(event) => {
          const input = event.target.value;
          setDraft(input);
          if (input.trim() === "") {
            if (clearable) commit("");
            return;
          }
          const iso = read(input);
          if (iso !== null) commit(iso);
        }}
        onBlur={(event) => {
          if (!(invalid && clearable)) setDraft(null);
          onBlur?.(event);
        }}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (event.key === "Enter" && !(invalid && clearable)) setDraft(null);
        }}
      />
      {name !== undefined && <input type="hidden" name={name} value={value} disabled={disabled} />}
      <IconButton
        ref={triggerRef}
        label={t("due_pick")}
        disabled={disabled}
        aria-describedby={labelId ?? id}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? pickerId : undefined}
        onClick={() => setMonth(open ? null : hasDate ? selected : displayNow())}
        className="me-0.5 shrink-0 text-muted-foreground"
      >
        <Calendar aria-hidden="true" />
      </IconButton>
      {month && (
        <div
          ref={panelRef}
          id={pickerId}
          role="dialog"
          aria-label={pickerLabel ?? props["aria-label"] ?? t("due_pick")}
          className={cn(
            "absolute start-0 z-50 w-[min(19rem,calc(100vw-3rem))] rounded-md border border-border bg-popover p-2 text-popover-foreground shadow-lg",
            above ? "bottom-full mb-1" : "top-full mt-1",
          )}
        >
          <MiniCalendar
            selectedDate={hasDate ? selected : month}
            displayMonth={month}
            onSelectDate={(day) => {
              setDraft(null);
              commit(format(day, DATE_PATTERN));
              closePicker();
            }}
            onChangeMonth={setMonth}
            showPluginMarks={false}
          />
        </div>
      )}
    </div>
  );
});
