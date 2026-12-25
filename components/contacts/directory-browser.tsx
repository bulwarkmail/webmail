"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslations, useLocale } from "next-intl";
import { Search, RefreshCw, Loader2, Lock, AlertCircle, ChevronLeft, ChevronRight, Menu, UsersGroup, MapPin, Box, Printer, Building } from "@/components/icons";
import { SelectBox } from "@/components/ui/select-box";
import { SearchableSelect, type SearchableOption } from "@/components/ui/searchable-select";
import { ToolbarButton, ToolbarSearch } from "@/components/ui/toolbar";
import { Avatar } from "@/components/ui/avatar";
import { cn } from "@/lib/cn";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import {
  buildDepartmentTree,
  departmentPathOf,
  inDepartment,
  matchesDirectorySearch,
  type DirectoryProfile,
} from "@/lib/contacts/employee-directory";
import { useAddressMenu } from "@/components/email/address-context-menu";
import { useDirectoryProfiles } from "@/hooks/use-directory-profiles";
import { useContactStore, type DirectoryEntry } from "@/stores/contact-store";
import { DirectoryListPrint } from "./contact-print-views";
import { comparableAddress } from '@/lib/rfc5322-mailbox';

export const DIRECTORY_PAGE_SIZE = 50;

/** Case-insensitive key of a directory entry, used for selection. */
export function directoryKey(entry: DirectoryEntry): string {
  return entry.email.toLowerCase();
}

/**
 * The entries a search leaves, by name. With profiles, a search also finds
 * people by title, department and expertise (lib/contacts/employee-directory).
 */
export function filterDirectory(
  entries: DirectoryEntry[],
  query: string,
  locale?: string,
  profiles?: ReadonlyMap<string, DirectoryProfile>,
): DirectoryEntry[] {
  const matched = query.trim()
    ? entries.filter((e) => matchesDirectorySearch(e, profiles?.get(comparableAddress(e.email)), query))
    : entries;
  const collator = new Intl.Collator(locale, { sensitivity: "base" });
  return [...matched].sort((a, b) => collator.compare(a.name, b.name) || collator.compare(a.email, b.email));
}

/** People, groups or both (#1600). Resources and locations only show under All. */
export type DirectoryTypeFilter = "all" | "people" | "groups";

export function filterDirectoryByType(entries: DirectoryEntry[], filter: DirectoryTypeFilter): DirectoryEntry[] {
  if (filter === "people") return entries.filter((e) => !e.type || e.type === "individual");
  if (filter === "groups") return entries.filter((e) => e.type === "group");
  return entries;
}

function TypeIcon({ type }: { type: DirectoryEntry["type"] }) {
  if (type === "group") return <UsersGroup className="w-3.5 h-3.5" />;
  if (type === "location") return <MapPin className="w-3.5 h-3.5" />;
  if (type === "resource") return <Box className="w-3.5 h-3.5" />;
  return null;
}

interface DirectoryBrowserProps {
  client: IJMAPClient | null;
  /** Keys (lowercased addresses) of the checked entries. */
  selected: Set<string>;
  onSelectedChange: (next: Set<string>) => void;
  /** Contacts view: clicking a row opens it. Without this, clicking toggles it. */
  onOpen?: (entry: DirectoryEntry) => void;
  activeKey?: string | null;
  onMenuClick?: () => void;
  autoFocusSearch?: boolean;
  /** Print the entries the search leaves (all pages). */
  onPrint?: () => void;
  /** Set while the list is being printed. */
  printing?: boolean;
  className?: string;
  /**
   * Browse these instead of the server's directory (the recipient picker's
   * Contacts tab): nothing is fetched and there is nothing to refresh.
   */
  entries?: DirectoryEntry[];
  /** With `entries`: the list's name and what an empty list or search says. */
  labels?: { list: string; emptyTitle: string; emptyHint?: string; noMatch: string };
  /**
   * The department shown (a departmentKey, "" for all), when the caller keeps
   * it: the open entry's department links set it. Kept here otherwise.
   */
  department?: string;
  onDepartmentChange?: (department: string) => void;
}

/**
 * The company directory (RFC 9670 principals the server lists for this
 * account), read-only: search, pages, multi-select. Used by the Contacts
 * "Directory" entry and the composer's recipient picker.
 */
export function DirectoryBrowser({
  client,
  selected,
  onSelectedChange,
  onOpen,
  activeKey,
  onMenuClick,
  autoFocusSearch,
  onPrint,
  printing = false,
  className,
  entries: ownEntries,
  labels,
  department,
  onDepartmentChange,
}: DirectoryBrowserProps) {
  const t = useTranslations("contacts.directory");
  const tContacts = useTranslations("contacts");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const directoryEntries = useContactStore((s) => s.directoryPrincipals);
  const directoryStatus = useContactStore((s) => s.directoryStatus);
  const incomplete = useContactStore((s) => s.directoryIncomplete);
  const entries = ownEntries ?? directoryEntries;
  const status = ownEntries ? "ready" : directoryStatus;
  const fetchDirectory = useContactStore((s) => s.fetchDirectory);
  // Profiles belong to the server's directory, not to a list handed in.
  const profiles = useDirectoryProfiles(ownEntries ? null : directoryEntries);
  const [query, setQuery] = useState("");
  const [ownDepartment, setOwnDepartment] = useState("");
  const departmentValue = department ?? ownDepartment;
  // A page belongs to the department it was turned in: another one starts at the top.
  const [pageState, setPageState] = useState({ page: 0, department: departmentValue });
  const page = pageState.department === departmentValue ? pageState.page : 0;
  const setPage = (next: number) => setPageState({ page: next, department: departmentValue });
  const { person, menu: addressMenu } = useAddressMenu();
  const [typeFilter, setTypeFilter] = useState<DirectoryTypeFilter>("all");
  const searchRef = useRef<HTMLInputElement>(null);

  // The directory loads at sign-in; fetch here only if that never ran, or once on opening if colleagues may be missing.
  const opened = useRef(false);
  useEffect(() => {
    if (ownEntries || !client) return;
    if (status === "idle" || (incomplete && !opened.current)) void fetchDirectory(client);
    opened.current = true;
  }, [ownEntries, client, status, incomplete, fetchDirectory]);

  useEffect(() => {
    if (autoFocusSearch) searchRef.current?.focus();
  }, [autoFocusSearch]);

  // The type switch only appears when the directory holds both kinds.
  const offersTypes = useMemo(
    () => entries.some((e) => e.type === "group") && entries.some((e) => !e.type || e.type === "individual"),
    [entries],
  );
  const activeType = offersTypes ? typeFilter : "all";

  // Departments to browse, from the profiles' organization units.
  const departments = useMemo(() => buildDepartmentTree(profiles.values(), locale), [profiles, locale]);
  const currentDepartment = departments.find((d) => d.key === departmentValue);
  const activeDepartment = currentDepartment ? departmentPathOf(currentDepartment.key) : null;
  const setDepartment = (next: string) => {
    if (onDepartmentChange) onDepartmentChange(next);
    else setOwnDepartment(next);
  };
  const departmentOptions = useMemo<SearchableOption[]>(() => [
    { value: "", label: t("filter_all") },
    ...departments.map((d) => ({
      value: d.key,
      label: d.name,
      // The units above it: two teams of one name stay apart.
      hint: d.path.length > 1 ? d.path.slice(0, -1).join(" / ") : undefined,
    })),
  ], [departments, t]);

  const filtered = useMemo(() => {
    const byType = filterDirectoryByType(entries, activeType);
    const inScope = activeDepartment
      ? byType.filter((e) => inDepartment(profiles.get(comparableAddress(e.email)), activeDepartment))
      : byType;
    return filterDirectory(inScope, query, locale, profiles);
  }, [entries, activeType, activeDepartment, profiles, query, locale]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / DIRECTORY_PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const pageEntries = filtered.slice(currentPage * DIRECTORY_PAGE_SIZE, (currentPage + 1) * DIRECTORY_PAGE_SIZE);

  const loading = status === "loading" || (status === "idle" && !!client);
  const refresh = () => { if (client) void fetchDirectory(client); };

  const toggle = (entry: DirectoryEntry) => {
    const next = new Set(selected);
    const key = directoryKey(entry);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    onSelectedChange(next);
  };

  const pageAllSelected = pageEntries.length > 0 && pageEntries.every((e) => selected.has(directoryKey(e)));
  const togglePage = () => {
    const next = new Set(selected);
    for (const e of pageEntries) {
      if (pageAllSelected) next.delete(directoryKey(e));
      else next.add(directoryKey(e));
    }
    onSelectedChange(next);
  };

  let placeholder: React.ReactNode = null;
  if (entries.length === 0 && ownEntries) {
    placeholder = <StatePanel icon={<Building className="w-12 h-12" stroke={1.5} />} title={labels?.emptyTitle ?? t("empty_title")} hint={labels?.emptyHint} />;
  } else if (entries.length === 0) {
    if (loading) {
      placeholder = (
        <StatePanel icon={<Loader2 className="w-12 h-12 animate-spin" />} title={t("loading")} />
      );
    } else if (status === "unavailable" || !client) {
      placeholder = <StatePanel icon={<Building className="w-12 h-12" stroke={1.5} />} title={t("unavailable_title")} hint={t("unavailable_hint")} />;
    } else if (status === "forbidden") {
      placeholder = <StatePanel icon={<Lock className="w-12 h-12" stroke={1.5} />} title={t("forbidden_title")} hint={t("forbidden_hint")} onRetry={refresh} retryLabel={t("retry")} />;
    } else if (status === "error") {
      placeholder = <StatePanel icon={<AlertCircle className="w-12 h-12" stroke={1.5} />} title={t("error_title")} hint={t("error_hint")} onRetry={refresh} retryLabel={t("retry")} />;
    } else {
      placeholder = <StatePanel icon={<Building className="w-12 h-12" stroke={1.5} />} title={t("empty_title")} hint={t("empty_hint")} />;
    }
  } else if (filtered.length === 0) {
    placeholder = <StatePanel icon={<Search className="w-12 h-12" stroke={1.5} />} title={labels?.noMatch ?? t("no_match")} />;
  }

  return (
    <div className={cn("flex flex-col h-full min-h-0", className)}>
      <div className="border-b border-border bg-background">
        <div data-app-bar="" className="px-3 h-14 flex items-center gap-1">
          {onMenuClick && (
            <ToolbarButton label={tContacts("open_categories")} onClick={onMenuClick}>
              <Menu />
            </ToolbarButton>
          )}
          <span className="flex w-6 shrink-0 justify-center">
            <SelectBox
              checked={pageAllSelected}
              mixed={!pageAllSelected && pageEntries.some((e) => selected.has(directoryKey(e)))}
              visible
              onToggle={togglePage}
              label={pageAllSelected ? t("deselect_page") : t("select_page")}
            />
          </span>
          <ToolbarSearch
            ref={searchRef}
            className="flex-1"
            placeholder={profiles.size > 0 ? tContacts("search_placeholder") : t("search_placeholder")}
            aria-label={profiles.size > 0 ? tContacts("search_placeholder") : t("search_placeholder")}
            autoComplete="off"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setPage(0); }}
            onClear={() => { setQuery(""); setPage(0); }}
            clearLabel={tContacts("clear_search")}
          />
          {!ownEntries && (
            <ToolbarButton
              label={t("refresh")}
              onClick={refresh}
              disabled={!client || status === "loading" || status === "unavailable"}
            >
              <RefreshCw className={cn(status === "loading" && "animate-spin [animation-direction:reverse]")} />
            </ToolbarButton>
          )}
          {onPrint && (
            <ToolbarButton label={tCommon("print")} onClick={onPrint}>
              <Printer />
            </ToolbarButton>
          )}
        </div>
        {(offersTypes || departments.length > 0) && (
          <div className="mx-3 mb-2 flex items-center gap-2">
          {offersTypes && (
            <div role="radiogroup" aria-label={t("filter_label")} className="inline-flex shrink-0 gap-0.5 rounded-md border border-input p-0.5">
              {([
                ["all", t("filter_all")],
                ["people", t("filter_people")],
                ["groups", t("filter_groups")],
              ] as const).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={activeType === value}
                  onClick={() => { setTypeFilter(value); setPage(0); }}
                  className={cn(
                    "flex items-center gap-1.5 px-2.5 py-1 text-xs rounded transition-colors",
                    activeType === value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {value === "groups" && <UsersGroup className="w-3.5 h-3.5" />}
                  {label}
                </button>
              ))}
            </div>
          )}
          {departments.length > 0 && (
            <SearchableSelect
              className="flex-1 min-w-0"
              buttonClassName="h-8 py-0 text-xs bg-background border-input"
              value={currentDepartment ? currentDepartment.key : ""}
              options={departmentOptions}
              onSelect={setDepartment}
              ariaLabel={[tContacts("form.department"), currentDepartment?.name ?? t("filter_all")].join(" / ")}
              searchLabel={tCommon("search")}
              noMatchLabel={tContacts("empty_search")}
            />
          )}
          </div>
        )}
        {entries.length > 0 && status === "error" && (
          <p role="alert" className="px-3 pb-2 -mt-1 text-xs text-destructive">{t("refresh_failed")}</p>
        )}
        {/* A refused listing (Stalwart 1.0 with directory queries off) still
            holds the principals the user knows; nothing failed to refresh. */}
        {entries.length > 0 && status === "forbidden" && (
          <p role="status" className="px-3 pb-2 -mt-1 text-xs text-muted-foreground">{t("forbidden_hint")}</p>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto" role="list" aria-label={labels?.list ?? t("title")}>
        {placeholder ?? pageEntries.map((entry) => {
          const key = directoryKey(entry);
          const checked = selected.has(key);
          // A person's job title says more in a list than the address the name came from.
          const jobTitle = profiles.get(comparableAddress(entry.email))?.titles[0];
          const secondLine = jobTitle ?? (entry.name !== entry.email ? entry.email : null);
          return (
            <div
              key={key}
              role="listitem"
              data-menu-row=""
              {...person({ name: entry.name, email: entry.email })}
              onClick={() => (onOpen ? onOpen(entry) : toggle(entry))}
              className={cn(
                "w-full flex items-center gap-3 px-4 py-2 border-b border-border cursor-pointer select-none transition-colors",
                activeKey === key ? "bg-selection" : "hover:bg-muted",
                checked && activeKey !== key && "bg-selection/60",
              )}
            >
              <SelectBox
                checked={checked}
                visible
                onToggle={() => toggle(entry)}
                label={t("select_entry", { name: entry.name })}
              />
              <Avatar name={entry.name} email={entry.email} size="sm" className="flex-shrink-0" />
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5 text-sm font-medium">
                  <span className="truncate">{entry.name}</span>
                  {entry.type && entry.type !== "individual" && (
                    <span className="text-muted-foreground flex-shrink-0" title={t(`type.${entry.type}`)}>
                      <TypeIcon type={entry.type} />
                    </span>
                  )}
                </div>
                {secondLine && <div className="text-xs text-muted-foreground truncate">{secondLine}</div>}
              </div>
            </div>
          );
        })}
        {addressMenu}
      </div>

      {filtered.length > 0 && (
        <div className="flex items-center justify-between gap-2 px-3 py-2 border-t border-border text-xs text-muted-foreground">
          <span className="tabular-nums">
            {t("range", {
              from: currentPage * DIRECTORY_PAGE_SIZE + 1,
              to: currentPage * DIRECTORY_PAGE_SIZE + pageEntries.length,
              total: filtered.length,
            })}
          </span>
          {pageCount > 1 && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setPage(currentPage - 1)}
                disabled={currentPage === 0}
                className="p-1.5 rounded-md hover:bg-muted hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent"
                aria-label={t("previous_page")}
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="tabular-nums">{t("page", { page: currentPage + 1, count: pageCount })}</span>
              <button
                type="button"
                onClick={() => setPage(currentPage + 1)}
                disabled={currentPage >= pageCount - 1}
                className="p-1.5 rounded-md hover:bg-muted hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent"
                aria-label={t("next_page")}
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      )}
      {printing && <DirectoryListPrint entries={filtered} searchQuery={query} />}
    </div>
  );
}

function StatePanel({ icon, title, hint, onRetry, retryLabel }: {
  icon: React.ReactNode;
  title: string;
  hint?: string;
  onRetry?: () => void;
  retryLabel?: string;
}) {
  return (
    <div className="flex flex-col items-center justify-center text-center gap-2 px-6 py-12 text-muted-foreground">
      {icon}
      <p className="text-sm font-medium text-foreground">{title}</p>
      {hint && <p className="text-xs max-w-xs">{hint}</p>}
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="mt-1 text-xs font-medium text-primary hover:underline"
        >
          {retryLabel}
        </button>
      )}
    </div>
  );
}
