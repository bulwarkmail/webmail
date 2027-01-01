"use client";

import { useId, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Check, Mail, MailOpen, Paperclip, RotateCcw, Star, Tag } from "@/components/icons";
import { Input } from "@/components/ui/input";
import { DateField } from "@/components/ui/date-field";
import { Button } from "@/components/ui/button";
import {
  MAX_OLDER_THAN_BY_UNIT,
  OLDER_THAN_PRESETS,
  OLDER_THAN_UNITS,
  activeFilterCount,
  type OlderThanUnit,
  type SearchFilters,
} from "@/lib/jmap/search-utils";
import { cn } from "@/lib/cn";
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

export { daysAgo };

/** How a change runs the search: straight away, or after typing pauses. */
export type FilterChangeMode = "now" | "debounced";

interface SearchFilterPanelProps {
  filters: SearchFilters;
  onChange: (patch: Partial<SearchFilters>, mode: FilterChangeMode) => void;
  /** The search bar's text, shown and edited as "Has the words". */
  query: string;
  onQueryChange: (query: string, mode: FilterChangeMode) => void;
  onClearAll: () => void;
  /** Runs any pending search and closes the panel (Search, or Enter in a field). */
  onDone: () => void;
  /** The folder picker, shared with Mountain View's form. */
  folderSelect?: ReactNode;
  /** Buttons at the start of the Search row (Save search). */
  footerStart?: ReactNode;
}

const SIZE_PRESETS_MB = [1, 5, 10, 25] as const;

export const SELECT_CLASS =
  "w-full h-8 text-sm rounded-md border border-input bg-background px-2 text-foreground focus:outline-hidden";

function sizePresetOf(filters: SearchFilters): string {
  if (!filters.minSizeKb && !filters.maxSizeKb) return "any";
  if (!filters.maxSizeKb) {
    const mb = SIZE_PRESETS_MB.find((m) => String(m * 1024) === filters.minSizeKb);
    if (mb) return `mb${mb}`;
  }
  return "custom";
}

/**
 * The default layout's filter panel, under the list header's search field.
 * Every criterion is in view at once, labelled on the left; the yes/no ones
 * are on/off chips, the date and size offer the usual ranges with a custom
 * one behind them. Changes run the search as they are made, so the list
 * behind already shows the result when Search closes the panel.
 */
export function SearchFilterPanel({ filters, onChange, query, onQueryChange, onClearAll, onDone, folderSelect, footerStart }: SearchFilterPanelProps) {
  const t = useTranslations("advanced_search");
  const id = useId();
  // "Custom" / "Older than..." with nothing typed yet has no value to tell it from "Any".
  const [dateMode, setDateMode] = useState<DateFilterMode>(null);
  const [olderAmount, setOlderAmount] = useState(() => (filters.olderThan ? String(filters.olderThan.value) : ""));
  const [olderUnit, setOlderUnit] = useState<OlderThanUnit>(() => filters.olderThan?.unit ?? "months");
  const [prevPropOlder, setPrevPropOlder] = useState(filters.olderThan);
  const [customSize, setCustomSize] = useState(false);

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
  const sizePreset = customSize ? "custom" : sizePresetOf(filters);
  const count = activeFilterCount(filters);
  const parsedAmount = parseOlderThanInput(olderAmount, olderUnit)?.value ?? 2;

  const row = (key: string, label: string, field: ReactNode) => (
    <>
      <label htmlFor={`${id}-${key}`} className="text-xs text-muted-foreground max-w-[7rem] leading-tight">
        {label}
      </label>
      <div className="min-w-0">{field}</div>
    </>
  );

  const text = (key: "from" | "to" | "subject" | "body", placeholder?: string) => (
    <Input
      id={`${id}-${key}`}
      value={filters[key]}
      placeholder={placeholder}
      onChange={(e) => onChange({ [key]: e.target.value }, "debounced")}
      className="h-8 text-sm"
    />
  );

  return (
    <form
      data-search-filter-panel=""
      onSubmit={(e) => {
        e.preventDefault();
        onDone();
      }}
      className="space-y-3"
    >
      <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("toggle_filters")}>
        <Chip
          icon={<Mail className="w-3.5 h-3.5" />}
          label={t("unread")}
          on={filters.isUnread === true}
          onClick={() => onChange({ isUnread: filters.isUnread === true ? null : true }, "now")}
        />
        <Chip
          icon={<MailOpen className="w-3.5 h-3.5" />}
          label={t("read")}
          on={filters.isUnread === false}
          onClick={() => onChange({ isUnread: filters.isUnread === false ? null : false }, "now")}
        />
        <Chip
          icon={<Star className="w-3.5 h-3.5" />}
          // "Not starred" only comes from elsewhere; shown so it can be undone.
          label={filters.isStarred === false ? t("not_starred") : t("starred")}
          on={filters.isStarred !== null}
          onClick={() => onChange({ isStarred: filters.isStarred === null ? true : null }, "now")}
        />
        <Chip
          icon={<Paperclip className="w-3.5 h-3.5" />}
          label={filters.hasAttachment === false ? t("no_attachment") : t("has_attachment")}
          on={filters.hasAttachment !== null}
          onClick={() => onChange({ hasAttachment: filters.hasAttachment === null ? true : null }, "now")}
        />
        <Chip
          icon={<Tag className="w-3.5 h-3.5" />}
          label={t("no_tags")}
          on={filters.untagged}
          onClick={() => onChange({ untagged: !filters.untagged }, "now")}
        />
      </div>

      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2">
        {row("from", t("from"), text("from", t("name_or_address")))}
        {row("to", t("to"), text("to", t("name_or_address")))}
        {row("subject", t("subject"), text("subject"))}
        {row("query", t("has_words"), (
          <Input
            id={`${id}-query`}
            value={query}
            onChange={(e) => onQueryChange(e.target.value, "debounced")}
            className="h-8 text-sm"
          />
        ))}
        {row("body", t("message_body"), text("body"))}

        {row("date", t("date_within"), (
          <select
            id={`${id}-date`}
            value={datePreset}
            onChange={(e) => {
              const key = e.target.value;
              if (key === "custom") {
                setDateMode("custom");
                if (filters.olderThan) {
                  setOlderAmount("");
                  onChange({ olderThan: null }, "now");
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
                  onChange({ dateAfter: "", dateBefore: "" }, "now");
                }
                return;
              }
              setDateMode(null);
              const olderPreset = OLDER_THAN_PRESETS.find((p) => p.key === key);
              if (olderPreset) {
                const next = { value: olderPreset.value, unit: olderPreset.unit };
                setOlderAmount(String(next.value));
                setOlderUnit(next.unit);
                onChange({ dateAfter: "", dateBefore: "", olderThan: next }, "now");
                return;
              }
              const preset = DATE_PRESETS.find((p) => p.key === key);
              const patch: Partial<SearchFilters> = {
                dateAfter: preset ? daysAgo(preset.days) : "",
                dateBefore: "",
                ...(filters.olderThan ? { olderThan: null } : {}),
              };
              if (filters.olderThan) {
                setOlderAmount("");
              }
              onChange(patch, "now");
            }}
            className={SELECT_CLASS}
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
          <div className="col-start-2 grid grid-cols-[minmax(0,5rem)_minmax(0,1fr)] gap-2">
            <Input
              type="number"
              min={1}
              max={MAX_OLDER_THAN_BY_UNIT[olderUnit]}
              inputMode="numeric"
              aria-label={t("older_than_amount")}
              placeholder="3"
              value={olderAmount}
              onChange={(e) => {
                const raw = e.target.value;
                setOlderAmount(raw);
                const next = parseOlderThanInput(raw, olderUnit);
                if (!sameOlderThan(next, filters.olderThan)) {
                  onChange(
                    next ? { dateAfter: "", dateBefore: "", olderThan: next } : { olderThan: null },
                    "debounced",
                  );
                }
              }}
              className="h-8 text-sm"
              data-testid="advanced-search-older-than-value"
            />
            <select
              aria-label={t("older_than_unit")}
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
                  onChange({ dateAfter: "", dateBefore: "", olderThan: next }, "now");
                }
              }}
              className={SELECT_CLASS}
              data-testid="advanced-search-older-than-unit"
            >
              {OLDER_THAN_UNITS.map((u) => (
                <option key={u} value={u}>{t(olderThanUnitKey(u), { count: parsedAmount })}</option>
              ))}
            </select>
          </div>
        )}
        {datePreset === "custom" && (
          <div className="col-start-2 grid grid-cols-2 gap-2">
            <DateField
              aria-label={t("date_after")}
              title={t("date_after")}
              value={filters.dateAfter}
              onChange={(dateAfter) => onChange(filters.olderThan ? { dateAfter, olderThan: null } : { dateAfter }, "now")}
              className="h-8 min-w-0"
              inputClassName="px-2 py-1"
            />
            <DateField
              aria-label={t("date_before")}
              title={t("date_before")}
              value={filters.dateBefore}
              onChange={(dateBefore) => onChange(filters.olderThan ? { dateBefore, olderThan: null } : { dateBefore }, "now")}
              className="h-8 min-w-0"
              inputClassName="px-2 py-1"
            />
          </div>
        )}

        {row("size", t("size"), (
          <select
            id={`${id}-size`}
            value={sizePreset}
            onChange={(e) => {
              const key = e.target.value;
              setCustomSize(key === "custom");
              if (key === "custom") return;
              const mb = SIZE_PRESETS_MB.find((m) => `mb${m}` === key);
              onChange({ minSizeKb: mb ? String(mb * 1024) : "", maxSizeKb: "" }, "now");
            }}
            className={SELECT_CLASS}
          >
            <option value="any">{t("any_size")}</option>
            {SIZE_PRESETS_MB.map((mb) => (
              <option key={mb} value={`mb${mb}`}>{t("larger_than_mb", { size: mb })}</option>
            ))}
            <option value="custom">{t("custom_size")}</option>
          </select>
        ))}
        {sizePreset === "custom" && (
          <div className="col-start-2 grid grid-cols-2 gap-2">
            <Input
              type="number"
              min={1}
              inputMode="numeric"
              aria-label={t("size_min")}
              placeholder={t("size_min")}
              title={t("size_min")}
              value={filters.minSizeKb}
              onChange={(e) => onChange({ minSizeKb: e.target.value }, "debounced")}
              className="h-8 text-sm"
              data-testid="advanced-search-min-size"
            />
            <Input
              type="number"
              min={1}
              inputMode="numeric"
              aria-label={t("size_max")}
              placeholder={t("size_max")}
              title={t("size_max")}
              value={filters.maxSizeKb}
              onChange={(e) => onChange({ maxSizeKb: e.target.value }, "debounced")}
              className="h-8 text-sm"
              data-testid="advanced-search-max-size"
            />
          </div>
        )}

        {folderSelect && row("folder", t("search_in"), folderSelect)}
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2">
        {footerStart && <div className="me-auto flex flex-wrap items-center gap-2">{footerStart}</div>}
        {(count > 0 || query.trim() !== "") && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setDateMode(null);
              setOlderAmount("");
              setCustomSize(false);
              onClearAll();
            }}
            className="h-8 px-2.5 text-xs text-muted-foreground"
          >
            <RotateCcw className="w-3.5 h-3.5 me-1" />
            {t("clear_all")}
          </Button>
        )}
        <Button type="submit" size="sm" className="h-8 px-4 text-xs">
          {t("search")}
        </Button>
      </div>
    </form>
  );
}

function Chip({ icon, label, on, onClick }: { icon: ReactNode; label: string; on: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        "inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full text-xs border transition-colors",
        on
          ? "bg-primary/10 border-primary/40 text-primary"
          : "bg-background border-border text-muted-foreground hover:text-foreground hover:border-muted-foreground",
      )}
    >
      {on ? <Check className="w-3.5 h-3.5" /> : icon}
      {label}
    </button>
  );
}
