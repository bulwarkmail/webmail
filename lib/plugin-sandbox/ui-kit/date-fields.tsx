'use client';

// The kit's DateField and TimeField (lazy.tsx loads this chunk on first
// use). Text fields as the event editor's (components/calendar/
// event-date-field.tsx, components/ui/time-field.tsx): typed in the user's
// date format and 12- or 24-hour clock, with a month grid under the date
// field. The grid opens in the page flow under the field, not as a popover,
// so the frame grows with it instead of cutting it off at its edge.

import * as React from 'react';
import { cn } from '@/lib/cn';
import { Calendar, ChevronLeft, ChevronRight } from '@/components/icons';
import { formatTimeOfDay, isFinishedTimeOfDay, parseTimeOfDay, stepTimeOfDay } from '@/lib/time-of-day';
import { kitExtraString } from './kit-strings-extra';
import { KIT_HIT_AREA, kitRegional } from './kit-shared';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const withoutDirectionMarks = (text: string) => text.replace(/[؜‎‏]/g, '');

const FIELD_CLASS = 'flex items-center rounded-md border border-input bg-background focus-within:ring-2 focus-within:ring-ring hover:border-muted-foreground transition-colors duration-150';
const INPUT_CLASS = 'min-w-0 w-full bg-transparent px-3 py-2 text-sm text-foreground outline-none placeholder:text-muted-foreground large-targets:min-h-11';

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function isoOf(year: number, month: number, day: number): string {
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** A real calendar day as yyyy-mm-dd, or null. */
function validIso(iso: string): string | null {
  if (!ISO_DATE.test(iso)) return null;
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? iso : null;
}

/** Today in the time zone the app shows times in. */
function todayIso(): string {
  const now = new Date();
  try {
    const parts = new Intl.DateTimeFormat('en', { calendar: 'gregory', numberingSystem: 'latn', timeZone: kitRegional().timeZone, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(now);
    const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    return isoOf(part('year'), part('month'), part('day'));
  } catch {
    return isoOf(now.getFullYear(), now.getMonth() + 1, now.getDate());
  }
}

function dateLocaleOf(): string {
  const r = kitRegional();
  try {
    return Intl.DateTimeFormat.supportedLocalesOf([r.dateLocale]).length ? r.dateLocale : r.locale;
  } catch {
    return r.locale;
  }
}

function useDateFormat() {
  const locale = dateLocaleOf();
  return React.useMemo(() => {
    // Calendar days, Gregorian, independent of the time zone.
    const formatter = new Intl.DateTimeFormat(locale, { calendar: 'gregory', numberingSystem: 'latn', day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
    const parts = formatter.formatToParts(new Date(Date.UTC(2026, 10, 15))).map((part) => {
      if (part.type === 'year') return '(?<year>\\d{4})';
      if (part.type === 'month' || part.type === 'day') return `(?<${part.type}>\\d{1,2})`;
      return withoutDirectionMarks(part.value).replace(/[.*+?^$()|[\]\\]/g, '\\$&');
    });
    const pattern = new RegExp(`^${parts.join('')}$`);
    const format = (iso: string) => {
      const ok = validIso(iso);
      if (!ok) return iso;
      const [y, m, d] = ok.split('-').map(Number);
      return formatter.format(new Date(Date.UTC(y, m - 1, d)));
    };
    const parse = (text: string): string | null => {
      const input = withoutDirectionMarks(text.trim());
      if (ISO_DATE.test(input)) return validIso(input);
      const g = pattern.exec(input)?.groups;
      return g ? validIso(isoOf(Number(g.year), Number(g.month), Number(g.day))) : null;
    };
    return { format, parse };
  }, [locale]);
}

export interface KitDateFieldProps {
  /** "yyyy-mm-dd", or "" for no date. */
  value: string;
  /** Called with "yyyy-mm-dd" once the text is a whole date and when a day is picked, and with "" when the field is left empty. */
  onChange: (value: string) => void;
  id?: string;
  placeholder?: string;
  disabled?: boolean;
  /** The field's name for screen readers when it isn't in a Field. */
  ariaLabel?: string;
  /** Earliest and latest day that can be picked, "yyyy-mm-dd". */
  min?: string;
  max?: string;
}

export function DateFieldImpl({ value, onChange, id, placeholder, disabled = false, ariaLabel, min, max, ...rest }: KitDateFieldProps & Record<string, unknown>) {
  const autoId = React.useId();
  const inputId = id ?? autoId;
  const gridId = `${inputId}-month`;
  const { format, parse } = useDateFormat();
  const [draft, setDraft] = React.useState<string | null>(null);
  const [month, setMonth] = React.useState<{ y: number; m: number } | null>(null);
  const buttonRef = React.useRef<HTMLButtonElement>(null);
  const invalid = draft !== null && draft.trim() !== '' && parse(draft) === null;
  const shown = draft ?? (value ? format(value) : '');
  const leaveText = () => {
    if (draft !== null && draft.trim() === '' && value) onChange('');
    setDraft(null);
  };
  const openGrid = () => {
    const base = validIso(value) ?? todayIso();
    const [y, m] = base.split('-').map(Number);
    setMonth(month ? null : { y, m });
  };
  return (
    <div className="bk">
      <div className={cn(FIELD_CLASS, invalid && 'border-destructive', disabled && 'opacity-50 cursor-not-allowed')}>
        <input
          {...(rest as React.InputHTMLAttributes<HTMLInputElement>)}
          id={inputId}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          dir="ltr"
          disabled={disabled}
          aria-label={ariaLabel}
          aria-invalid={invalid || undefined}
          placeholder={placeholder ?? format('2026-11-15')}
          value={shown}
          className={INPUT_CLASS}
          onChange={(e) => {
            setDraft(e.target.value);
            const iso = parse(e.target.value);
            if (iso !== null && iso !== value) onChange(iso);
          }}
          onBlur={leaveText}
          onKeyDown={(e) => { if (e.key === 'Enter') leaveText(); }}
        />
        <button
          ref={buttonRef}
          type="button"
          disabled={disabled}
          onClick={openGrid}
          aria-label={kitExtraString('pick_date')}
          title={kitExtraString('pick_date')}
          aria-expanded={month !== null}
          aria-controls={month ? gridId : undefined}
          className={cn('me-1 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-hidden', KIT_HIT_AREA)}
        >
          <Calendar className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>
      {month && (
        <MonthGrid
          id={gridId}
          year={month.y}
          month={month.m}
          selected={validIso(value)}
          min={min}
          max={max}
          onMonth={(y, m) => setMonth({ y, m })}
          onPick={(iso) => {
            onChange(iso);
            setDraft(null);
            setMonth(null);
            buttonRef.current?.focus();
          }}
          onClose={() => { setMonth(null); buttonRef.current?.focus(); }}
        />
      )}
    </div>
  );
}

/** One month as a grid of days, weeks starting on the user's first day of the week. */
function MonthGrid({ id, year, month, selected, min, max, onMonth, onPick, onClose }: {
  id: string; year: number; month: number; selected: string | null; min?: string; max?: string;
  onMonth: (y: number, m: number) => void; onPick: (iso: string) => void; onClose: () => void;
}) {
  const r = kitRegional();
  const locale = dateLocaleOf();
  const first = r.firstDayOfWeek;
  const today = todayIso();
  const daysIn = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const lead = (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() - first + 7) % 7;
  const cells: (string | null)[] = [...Array(lead).fill(null), ...Array.from({ length: daysIn }, (_, i) => isoOf(year, month, i + 1))];
  while (cells.length % 7) cells.push(null);
  const weeks: (string | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'narrow', timeZone: 'UTC' });
  const longDay = new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeZone: 'UTC' });
  const title = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(year, month - 1, 1)));
  // A Sunday, then the week's days from the first day of the week.
  const heads = Array.from({ length: 7 }, (_, i) => weekday.format(new Date(Date.UTC(2026, 10, 1 + ((first + i) % 7)))));
  const focusDay = selected && selected.startsWith(`${year}-${pad(month)}`) ? selected : today.startsWith(`${year}-${pad(month)}`) ? today : isoOf(year, month, 1);
  const gridRef = React.useRef<HTMLTableElement>(null);
  const pendingFocus = React.useRef<string | null>(focusDay);
  React.useEffect(() => {
    const key = pendingFocus.current;
    if (!key) return;
    pendingFocus.current = null;
    gridRef.current?.querySelector<HTMLButtonElement>(`[data-day="${key}"]`)?.focus();
  });
  const outside = (iso: string) => (min && iso < min) || (max && iso > max);
  const step = (dm: number) => {
    const d = new Date(Date.UTC(year, month - 1 + dm, 1));
    onMonth(d.getUTCFullYear(), d.getUTCMonth() + 1);
  };
  /** Focus a day, in its month; past `min` or `max` it is that day, since a day that can't be picked takes no focus. */
  const goTo = (iso: string) => {
    const next = validIso(min && iso < min ? min : max && iso > max ? max : iso);
    if (!next) return;
    const [y, m] = next.split('-').map(Number);
    if (y !== year || m !== month) {
      pendingFocus.current = next;
      onMonth(y, m);
    } else gridRef.current?.querySelector<HTMLButtonElement>(`[data-day="${next}"]`)?.focus();
  };
  const moveDays = (iso: string, days: number) => {
    const [y, m, d] = iso.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1, d + days));
    goTo(isoOf(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()));
  };
  /** The same day of another month, or that month's last day. */
  const moveMonths = (iso: string, months: number) => {
    const [y, m, d] = iso.split('-').map(Number);
    const last = new Date(Date.UTC(y, m + months, 0));
    goTo(isoOf(last.getUTCFullYear(), last.getUTCMonth() + 1, Math.min(d, last.getUTCDate())));
  };
  const navButton = 'inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-hidden';
  return (
    <div id={id} className="mt-1 w-full max-w-[19rem] select-none" onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } }}>
      <div className="flex items-center justify-between mb-1">
        <button type="button" onClick={() => step(-1)} aria-label={kitExtraString('prev_month')} title={kitExtraString('prev_month')} className={cn(navButton, KIT_HIT_AREA)}>
          <ChevronLeft className="w-4 h-4 rtl:-scale-x-100" aria-hidden="true" />
        </button>
        <span className="text-sm font-medium text-foreground" aria-live="polite">{title}</span>
        <button type="button" onClick={() => step(1)} aria-label={kitExtraString('next_month')} title={kitExtraString('next_month')} className={cn(navButton, KIT_HIT_AREA)}>
          <ChevronRight className="w-4 h-4 rtl:-scale-x-100" aria-hidden="true" />
        </button>
      </div>
      <table ref={gridRef} role="grid" aria-label={title} className="w-full border-collapse table-fixed">
        <thead>
          <tr>{heads.map((h, i) => <th key={i} scope="col" className="overflow-hidden text-center text-[0.625rem] font-medium text-muted-foreground py-1">{h}</th>)}</tr>
        </thead>
        <tbody>
          {weeks.map((week, w) => (
            <tr key={w}>
              {week.map((iso, c) => {
                if (!iso) return <td key={c} className="p-0" />;
                const isToday = iso === today;
                const isSel = iso === selected;
                const off = !!outside(iso);
                const [y, m, d] = iso.split('-').map(Number);
                return (
                  <td key={iso} role="gridcell" aria-selected={isSel} className="p-0 text-center">
                    <button
                      type="button"
                      data-day={iso}
                      disabled={off}
                      tabIndex={iso === focusDay ? 0 : -1}
                      aria-current={isToday ? 'date' : undefined}
                      aria-label={longDay.format(new Date(Date.UTC(y, m - 1, d)))}
                      onClick={() => onPick(iso)}
                      onKeyDown={(e) => {
                        const rtl = getComputedStyle(e.currentTarget).direction === 'rtl';
                        const delta = { ArrowLeft: rtl ? 1 : -1, ArrowRight: rtl ? -1 : 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
                        if (delta !== undefined) { e.preventDefault(); moveDays(iso, delta); }
                        else if (e.key === 'PageUp' || e.key === 'PageDown') { e.preventDefault(); moveMonths(iso, e.key === 'PageUp' ? -1 : 1); }
                      }}
                      className="group/day inline-flex items-center justify-center w-full max-w-7 h-7 large-targets:max-w-none large-targets:h-11 text-xs disabled:opacity-40"
                    >
                      <span className={cn(
                        'relative flex items-center justify-center w-full max-w-7 aspect-square rounded-full transition-colors',
                        isToday && 'bg-primary text-primary-foreground font-semibold',
                        isSel && !isToday && 'bg-primary/15 text-primary font-semibold',
                        !isToday && !isSel && 'group-hover/day:bg-muted',
                      )}>
                        {d}
                      </span>
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export interface KitTimeFieldProps {
  /** "HH:mm" (24-hour), or "" for no time. */
  value: string;
  /** Called with "HH:mm" once the text is a whole time, and on blur, Enter and the arrow keys. */
  onChange: (value: string) => void;
  /** Minutes the arrow keys move the time by (default 15). */
  step?: number;
  id?: string;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
}

/** components/ui/time-field.tsx, with the clock from the frame's regional settings. */
export function TimeFieldImpl({ value, onChange, step = 15, id, placeholder, disabled = false, ariaLabel, ...rest }: KitTimeFieldProps & Record<string, unknown>) {
  const timeFormat = kitRegional().hour12 ? '12h' : '24h';
  const [draft, setDraft] = React.useState<string | null>(null);
  const committed = React.useRef(value);
  React.useEffect(() => { committed.current = value; }, [value]);
  const commit = (next: string | null) => {
    if (next === null || next === committed.current) return;
    committed.current = next;
    onChange(next);
  };
  const text = draft ?? formatTimeOfDay(value, timeFormat);
  const invalid = draft !== null && draft.trim() !== '' && parseTimeOfDay(draft) === null;
  return (
    <div className={cn('bk', FIELD_CLASS, invalid && 'border-destructive', disabled && 'opacity-50 cursor-not-allowed')}>
      <input
        {...(rest as React.InputHTMLAttributes<HTMLInputElement>)}
        id={id}
        type="text"
        autoComplete="off"
        spellCheck={false}
        dir="ltr"
        disabled={disabled}
        aria-label={ariaLabel}
        placeholder={placeholder ?? formatTimeOfDay('09:00', timeFormat)}
        value={text}
        aria-invalid={invalid || undefined}
        className={INPUT_CLASS}
        onChange={(e) => {
          setDraft(e.target.value);
          if (isFinishedTimeOfDay(e.target.value)) commit(parseTimeOfDay(e.target.value));
        }}
        onBlur={() => {
          if (draft !== null) commit(parseTimeOfDay(draft));
          setDraft(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            if (draft !== null) commit(parseTimeOfDay(draft));
            setDraft(null);
          } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.altKey) {
            e.preventDefault();
            const from = (draft !== null ? parseTimeOfDay(draft) : null) ?? committed.current;
            setDraft(null);
            commit(stepTimeOfDay(from || '09:00', e.key === 'ArrowUp' ? step : -step));
          }
        }}
      />
    </div>
  );
}
