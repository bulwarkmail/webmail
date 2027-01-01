"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import {
  MAX_OLDER_THAN_BY_UNIT,
  OLDER_THAN_PRESETS,
  OLDER_THAN_UNITS,
  type OlderThanUnit,
  type SearchFilters,
} from "@/lib/jmap/search-utils";
import { cn } from "@/lib/cn";
import { DateField } from "@/components/ui/date-field";
import {
  DATE_PRESETS,
  datePresetOf,
  daysAgo,
  olderThanLabelKey,
  olderThanUnitKey,
  parseOlderThanInput,
  sameOlderThan,
  type DateFilterMode,
} from "./search-date-filter";

interface MvSearchFormProps {
  filters: SearchFilters;
  onChange: (patch: Partial<SearchFilters>) => void;
  /** The search bar's text, shown and edited as "Has the words". */
  query: string;
  onQueryChange: (query: string) => void;
  /** Runs the search and closes the panel. */
  onSearch: () => void;
  onClear: () => void;
  /** The folder picker, shared with the default layout's panel. */
  folderSelect?: ReactNode;
}

const DATE_FIELD = "min-w-0 rounded-none border-0 border-b border-border bg-transparent focus-within:ring-0 focus-within:border-b-2 focus-within:border-primary";
const FIELD = "w-full h-8 bg-transparent border-0 border-b border-border px-0 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-b-2 focus:border-primary";

/**
 * Mountain View's advanced search: Gmail's form under the search field, one
 * labelled row per criterion with underlined fields, the yes/no criteria as
 * checkboxes, and a Search button that runs it.
 */
export function MvSearchForm({ filters, onChange, query, onQueryChange, onSearch, onClear, folderSelect }: MvSearchFormProps) {
  const t = useTranslations("advanced_search");
  const [dateMode, setDateMode] = useState<DateFilterMode>(null);
  const [olderAmount, setOlderAmount] = useState(() => (filters.olderThan ? String(filters.olderThan.value) : ""));
  const [olderUnit, setOlderUnit] = useState<OlderThanUnit>(() => filters.olderThan?.unit ?? "months");
  const [prevPropOlder, setPrevPropOlder] = useState(filters.olderThan);

  if (!sameOlderThan(filters.olderThan, prevPropOlder)) {
    setPrevPropOlder(filters.olderThan);
    if (filters.olderThan) {
      setOlderAmount(String(filters.olderThan.value));
      setOlderUnit(filters.olderThan.unit);
      if (dateMode !== "older_custom") setDateMode(null);
    } else if (dateMode !== "custom" && !(dateMode === "older_custom" && !parseOlderThanInput(olderAmount, olderUnit))) {
      setOlderAmount("");
      setDateMode(null);
    }
  }

  const datePreset = dateMode ?? datePresetOf(filters);
  const parsedAmount = parseOlderThanInput(olderAmount, olderUnit)?.value ?? 2;

  const row = (label: string, field: ReactNode) => (
    <label className="grid grid-cols-[8rem_1fr] items-end gap-4 py-1">
      <span className="pb-1.5 text-sm text-muted-foreground">{label}</span>
      {field}
    </label>
  );

  const check = (label: string, value: boolean | null, key: "hasAttachment" | "isStarred" | "isUnread" | "untagged") => (
    <label className="inline-flex items-center gap-3 text-sm text-foreground cursor-pointer">
      <input
        type="checkbox"
        checked={value === true}
        // `untagged` is a plain yes/no; the others are unset when unchecked.
        onChange={(e) => onChange({ [key]: e.target.checked ? true : key === "untagged" ? false : null })}
        className="h-4 w-4 rounded-sm accent-[var(--color-primary)]"
      />
      {label}
    </label>
  );

  return (
    <form
      data-mv-search-form=""
      className="px-3 pb-1 pt-1"
      onSubmit={(e) => {
        e.preventDefault();
        onSearch();
      }}
    >
      {row(t("from"), <input className={FIELD} value={filters.from} onChange={(e) => onChange({ from: e.target.value })} />)}
      {row(t("to"), <input className={FIELD} value={filters.to} onChange={(e) => onChange({ to: e.target.value })} />)}
      {row(t("subject"), <input className={FIELD} value={filters.subject} onChange={(e) => onChange({ subject: e.target.value })} />)}
      {row(t("has_words"), <input className={FIELD} value={query} onChange={(e) => onQueryChange(e.target.value)} />)}
      {row(t("message_body"), <input className={FIELD} value={filters.body} onChange={(e) => onChange({ body: e.target.value })} />)}
      {row(t("size"), (
        <span className="grid grid-cols-2 gap-4">
          <input
            type="number"
            min={1}
            inputMode="numeric"
            className={FIELD}
            placeholder={t("size_min")}
            aria-label={t("size_min")}
            value={filters.minSizeKb}
            onChange={(e) => onChange({ minSizeKb: e.target.value })}
          />
          <input
            type="number"
            min={1}
            inputMode="numeric"
            className={FIELD}
            placeholder={t("size_max")}
            aria-label={t("size_max")}
            value={filters.maxSizeKb}
            onChange={(e) => onChange({ maxSizeKb: e.target.value })}
          />
        </span>
      ))}
      {row(t("date_within"), (
        <select
          className={FIELD}
          value={datePreset}
          onChange={(e) => {
            const key = e.target.value;
            if (key === "custom") {
              setDateMode("custom");
              if (filters.olderThan) {
                setOlderAmount("");
                onChange({ olderThan: null });
              }
              return;
            }
            if (key === "older_custom") {
              setDateMode("older_custom");
              if (filters.olderThan) {
                setOlderAmount(String(filters.olderThan.value));
                setOlderUnit(filters.olderThan.unit);
              } else {
                setOlderAmount("");
              }
              if (filters.dateAfter || filters.dateBefore) {
                onChange({ dateAfter: "", dateBefore: "" });
              }
              return;
            }
            setDateMode(null);
            const olderPreset = OLDER_THAN_PRESETS.find((p) => p.key === key);
            if (olderPreset) {
              const next = { value: olderPreset.value, unit: olderPreset.unit };
              setOlderAmount(String(next.value));
              setOlderUnit(next.unit);
              onChange({ dateAfter: "", dateBefore: "", olderThan: next });
              return;
            }
            const preset = DATE_PRESETS.find((p) => p.key === key);
            if (filters.olderThan) {
              setOlderAmount("");
            }
            onChange({
              dateAfter: preset ? daysAgo(preset.days) : "",
              dateBefore: "",
              ...(filters.olderThan ? { olderThan: null } : {}),
            });
          }}
        >
          <option value="any">{t("any_time")}</option>
          {DATE_PRESETS.map((p) => (
            <option key={p.key} value={p.key}>{t(p.key)}</option>
          ))}
          {OLDER_THAN_PRESETS.map((p) => (
            <option key={p.key} value={p.key}>{t(olderThanLabelKey(p.unit), { count: p.value })}</option>
          ))}
          <option value="older_custom">{t("older_than_other")}</option>
          <option value="custom">{t("custom_range")}</option>
        </select>
      ))}
      {datePreset === "older_custom" && (
        <div className="grid grid-cols-[8rem_1fr] gap-4 py-1">
          <span className="col-start-2 grid grid-cols-[minmax(0,5rem)_minmax(0,1fr)] gap-4">
            <input
              type="number"
              min={1}
              max={MAX_OLDER_THAN_BY_UNIT[olderUnit]}
              inputMode="numeric"
              className={FIELD}
              placeholder="3"
              aria-label={t("older_than_amount")}
              value={olderAmount}
              onChange={(e) => {
                const raw = e.target.value;
                setOlderAmount(raw);
                const next = parseOlderThanInput(raw, olderUnit);
                if (!sameOlderThan(next, filters.olderThan)) {
                  onChange(next ? { dateAfter: "", dateBefore: "", olderThan: next } : { olderThan: null });
                }
              }}
            />
            <select
              aria-label={t("older_than_unit")}
              className={FIELD}
              value={olderUnit}
              onChange={(e) => {
                const nextUnit = e.target.value as OlderThanUnit;
                setOlderUnit(nextUnit);
                const trimmed = olderAmount.trim();
                let nextRaw = olderAmount;
                if (/^\d+$/.test(trimmed) && Number(trimmed) > MAX_OLDER_THAN_BY_UNIT[nextUnit]) {
                  nextRaw = String(MAX_OLDER_THAN_BY_UNIT[nextUnit]);
                  setOlderAmount(nextRaw);
                }
                const next = parseOlderThanInput(nextRaw, nextUnit);
                if (next) {
                  onChange({ dateAfter: "", dateBefore: "", olderThan: next });
                }
              }}
            >
              {OLDER_THAN_UNITS.map((u) => (
                <option key={u} value={u}>{t(olderThanUnitKey(u), { count: parsedAmount })}</option>
              ))}
            </select>
          </span>
        </div>
      )}
      {datePreset === "custom" && (
        <div className="grid grid-cols-[8rem_1fr] gap-4 py-1">
          <span className="col-start-2 grid grid-cols-2 gap-4">
            <DateField aria-label={t("date_after")} className={DATE_FIELD} inputClassName="h-8 px-0" value={filters.dateAfter} onChange={(dateAfter) => onChange(filters.olderThan ? { dateAfter, olderThan: null } : { dateAfter })} />
            <DateField aria-label={t("date_before")} className={DATE_FIELD} inputClassName="h-8 px-0" value={filters.dateBefore} onChange={(dateBefore) => onChange(filters.olderThan ? { dateBefore, olderThan: null } : { dateBefore })} />
          </span>
        </div>
      )}
      {folderSelect && row(t("search_in"), folderSelect)}

      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 py-3">
        {check(t("has_attachment_check"), filters.hasAttachment, "hasAttachment")}
        {check(t("starred"), filters.isStarred, "isStarred")}
        {check(t("unread"), filters.isUnread, "isUnread")}
        {check(t("no_tags"), filters.untagged, "untagged")}
      </div>

      <div className="flex items-center justify-end gap-2 pb-2">
        <button
          type="button"
          onClick={() => {
            setDateMode(null);
            setOlderAmount("");
            onClear();
          }}
          className="h-9 rounded-full px-4 text-sm font-medium text-muted-foreground hover:bg-muted transition-colors"
        >
          {t("clear")}
        </button>
        <button
          type="submit"
          className={cn("h-9 rounded-full px-6 text-sm font-medium bg-primary text-primary-foreground hover:shadow-md transition-shadow")}
        >
          {t("search")}
        </button>
      </div>
    </form>
  );
}
