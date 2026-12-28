"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations, useLocale } from "next-intl";
import { Search, Users, X, UserPlus, Plus, Filter, Mail, Phone, Image as ImageIcon, RotateCcw, Menu, Upload, Printer, ArrowUpDown, CheckSquare } from "@/components/icons";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { IconButton } from "@/components/ui/icon-button";
import { ToolbarButton, ToolbarSearch, ToolbarSearchAction } from "@/components/ui/toolbar";
import { ContactListItem } from "./contact-list-item";
import { ContactContextMenu } from "./contact-context-menu";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import { useMenuTarget } from "@/hooks/use-menu-target";
import { ContactListPrint } from "./contact-print-views";
import { SelectBox } from "@/components/ui/select-box";
import { useIsMobile, useMediaQuery } from "@/hooks/use-media-query";
import { isContextMenuKey, useContextMenu } from "@/hooks/use-context-menu";
import { PhoneHeaderActions } from "@/components/layout/phone-header-actions";
import { cn } from "@/lib/cn";
import { EMPTY_FILTERS, filterContacts, groupContactsByLetter, sortContacts, type ListFilters, type TriState } from "@/lib/contacts/contact-list-order";
import type { ContactCard } from "@/lib/jmap/types";
import { useSettingsStore } from "@/stores/settings-store";
import { usePolicyStore } from "@/stores/policy-store";
import { isAppShortcutBlocked, shortcutKey } from "@/lib/keyboard";
import { useOwnsKeyboard } from "@/hooks/use-pane-context";
import { isSingleKeyShortcutOff } from "@/lib/single-key-shortcuts";
import { useDesktopCommands } from "@/lib/desktop/commands";
import { ContactRowsSkeleton } from "@/components/boot-skeleton/contacts-skeleton";

function cycleTri(v: TriState): TriState {
  return v === null ? true : v === true ? false : null;
}

function countActiveFilters(f: ListFilters): number {
  let n = 0;
  if (f.organization.trim()) n++;
  if (f.jobTitle.trim()) n++;
  if (f.location.trim()) n++;
  if (f.emailDomain.trim()) n++;
  if (f.birthdayMonth !== null) n++;
  if (f.hasEmail !== null) n++;
  if (f.hasPhone !== null) n++;
  if (f.hasPhoto !== null) n++;
  return n;
}

function ToggleChip({ icon, label, value, onClick, disabled }: { icon: React.ReactNode; label: string; value: TriState; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs transition-colors border disabled:pointer-events-none disabled:opacity-50",
        value === true && "bg-primary/10 border-primary/30 text-primary",
        value === false && "bg-muted border-border text-muted-foreground line-through",
        value === null && "bg-background border-border text-muted-foreground hover:text-foreground hover:border-muted-foreground",
      )}
    >
      {icon}
      {label}
    </button>
  );
}

interface ContactListProps {
  contacts: ContactCard[];
  /** A contact in an address book shared read-only: its menu has no Edit, Move or Delete. */
  isContactReadOnly?: (contact: ContactCard) => boolean;
  selectedContactId: string | null;
  searchQuery: string;
  onSearchChange: (query: string) => void;
  onSelectContact: (id: string) => void;
  onCreateNew: () => void;
  className?: string;
  selectedContactIds: Set<string>;
  onToggleSelection: (id: string) => void;
  onSelectRangeContacts: (id: string, sortedIds: string[]) => void;
  onSelectAll: (ids: string[]) => void;
  onClearSelection: () => void;
  onBulkDelete: () => void;
  onBulkAddToGroup: () => void;
  onBulkExport: () => void;
  onEditContact: (id: string) => void;
  onDeleteContact: (contact: ContactCard) => void;
  /** Draws a contact's row, or what is asked in its place. */
  placeQuestion?: (contactId: string, row: React.ReactNode) => React.ReactNode;
  onAddContactToGroup: (id: string) => void;
  /** Opens the app's composer to the contact. */
  onComposeContact?: (contact: ContactCard) => void;
  /** "Merge with…" for one contact. */
  onMergeContact?: (contact: ContactCard) => void;
  /** "Copy to new contact" for one contact. */
  onCopyContactToNew?: (contact: ContactCard) => void;
  /** Two or more ticked: merge them. */
  onBulkMerge?: () => void;
  /** One new message to everyone ticked. */
  onBulkCompose?: () => void;
  /** A line over the list, e.g. "Possible duplicates (2)". */
  banner?: React.ReactNode;
  /** Move contacts to another address book; undefined where there is none. */
  onMoveContacts?: (ids: string[]) => void;
  /** Show a burger button at the start that opens the (overlay) categories sidebar. */
  onMenuClick?: () => void;
  /** The list shows one address book, category or group, not the whole account. */
  emptyView?: boolean;
  onImport?: () => void;
  /** Contacts' own entries in the phone header's ⋮. */
  /** Also the menu of the empty space below the contacts, after New contact. */
  phoneMenuItems?: (close: () => void) => React.ReactNode;
  /** The first fetch is still running: show placeholders, not "No contacts yet". */
  isLoading?: boolean;
  /** Print the list as it is on screen (filtered, sorted, grouped). */
  onPrint?: () => void;
  /** Set while the list is being printed: the name of what it shows. */
  printTitle?: string | null;
}

export function ContactList({
  contacts,
  isContactReadOnly,
  selectedContactId,
  searchQuery,
  onSearchChange,
  onSelectContact,
  onCreateNew,
  className,
  selectedContactIds,
  onToggleSelection,
  onSelectRangeContacts,
  onSelectAll,
  onClearSelection,
  onBulkDelete,
  onBulkAddToGroup,
  onBulkExport,
  onEditContact,
  onDeleteContact,
  placeQuestion = (_contactId, row) => row,
  onAddContactToGroup,
  onComposeContact,
  onMergeContact,
  onCopyContactToNew,
  onBulkMerge,
  onBulkCompose,
  banner,
  onMoveContacts,
  onMenuClick,
  phoneMenuItems,
  emptyView = false,
  onImport,
  isLoading = false,
  onPrint,
  printTitle,
}: ContactListProps) {
  const t = useTranslations("contacts");
  const tx = useTranslations("ux_pim_contact");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const isMobile = useIsMobile();
  const density = useSettingsStore((state) => state.density);
  const groupByLetter = useSettingsStore((state) => state.groupContactsByLetter);
  const sortByLastName = useSettingsStore((state) => state.sortContactsByLastName);
  // The same setting as on /settings/contacts, so the admin's lock or hide holds here too.
  const sortLocked = usePolicyStore((state) => state.isSettingLocked("sortContactsByLastName"));
  const sortHidden = usePolicyStore((state) => state.isSettingHidden("sortContactsByLastName"));
  const updateSetting = useSettingsStore((state) => state.updateSetting);
  const { contextMenu, openContextMenu, openContextMenuFrom, closeContextMenu, menuRef } = useContextMenu<ContactCard>();
  const spaceMenu = useContextMenu<null>();
  const space = useMenuTarget(spaceMenu);
  // Opened by a long-press: the menu also offers Select, as touch has no Ctrl+click.
  const [menuByTouch, setMenuByTouch] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filters, setFilters] = useState<ListFilters>(EMPTY_FILTERS);
  const activeFilters = countActiveFilters(filters);
  // Touch layout (a phone): the rows' boxes come with a selection, started by a long press.
  const touch = useMediaQuery("(pointer: coarse)") && isMobile;

  const monthNames = useMemo(() => {
    const fmt = new Intl.DateTimeFormat(locale, { month: "long" });
    return Array.from({ length: 12 }, (_, i) => fmt.format(new Date(2000, i, 1)));
  }, [locale]);

  const filtered = useMemo(() => filterContacts(contacts, searchQuery, filters), [contacts, searchQuery, filters]);

  const sorted = useMemo(() => sortContacts(filtered, sortByLastName), [filtered, sortByLastName]);

  const sortedIds = useMemo(() => sorted.map(c => c.id), [sorted]);

  const groupedSections = useMemo(() => groupContactsByLetter(sorted, sortByLastName, locale), [sorted, locale, sortByLastName]);

  const hasSelection = selectedContactIds.size > 0;
  const allSelected = sorted.length > 0 && sorted.every(c => selectedContactIds.has(c.id));

  // ---- Keyboard (R8): the list keys Mail and Files share --------------------
  // One row takes Tab (roving focus): the open contact, else the first.
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const cursorId = focusedId && sortedIds.includes(focusedId)
    ? focusedId
    : selectedContactId && sortedIds.includes(selectedContactId) ? selectedContactId : sortedIds[0] ?? null;
  const focusRow = useCallback((id: string) => {
    setFocusedId(id);
    const row = listRef.current?.querySelector<HTMLElement>(`[data-contact-id="${CSS.escape(id)}"]`);
    row?.focus();
    row?.scrollIntoView?.({ block: "nearest" });
  }, []);

  const handleListKeyDown = (e: React.KeyboardEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest("input, textarea, select, [contenteditable=true], [data-inline-question]")) return;
    const mod = e.ctrlKey || e.metaKey;
    const index = cursorId ? sortedIds.indexOf(cursorId) : -1;
    const contact = cursorId ? sorted.find((c) => c.id === cursorId) : undefined;
    const moveTo = (next: number, extend: boolean) => {
      if (sortedIds.length === 0) return;
      const id = sortedIds[Math.max(0, Math.min(sortedIds.length - 1, next))];
      focusRow(id);
      if (extend) onSelectRangeContacts(id, sortedIds);
      else if (!hasSelection) onSelectContact(id);
    };
    if (isContextMenuKey(e) && contact) {
      e.preventDefault();
      const row = listRef.current?.querySelector<HTMLElement>(`[data-contact-id="${CSS.escape(contact.id)}"]`);
      if (row) openContextMenuFrom(row, contact);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      moveTo(index + (e.key === "ArrowDown" ? 1 : -1), e.shiftKey);
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      moveTo(e.key === "Home" ? 0 : sortedIds.length - 1, e.shiftKey);
    } else if (e.key === "Enter" && contact) {
      e.preventDefault();
      onSelectContact(contact.id);
    } else if (e.key === " " && contact) {
      e.preventDefault();
      onToggleSelection(contact.id);
    } else if (mod && shortcutKey(e) === "a") {
      e.preventDefault();
      onSelectAll(sortedIds);
    } else if ((e.key === "Delete" || e.key === "Backspace") && !e.altKey) {
      // Backspace deletes too (⌘⌫ on a Mac), as in Mail and Files.
      // Nothing to delete in a read-only address book: the menu has no Delete there either.
      const chosen = hasSelection ? contacts.filter((c) => selectedContactIds.has(c.id)) : contact ? [contact] : [];
      if (isContactReadOnly && chosen.length > 0 && chosen.every(isContactReadOnly)) return;
      if (hasSelection) {
        e.preventDefault();
        onBulkDelete();
      } else if (contact) {
        e.preventDefault();
        onDeleteContact(contact);
      }
    } else if (e.key === "Escape") {
      if (hasSelection) {
        e.preventDefault();
        onClearSelection();
      } else if (searchQuery) {
        e.preventDefault();
        onSearchChange("");
      }
    }
  };

  // "/" goes to the search from anywhere in Contacts, as in Mail.
  const ownsKeyboard = useOwnsKeyboard();
  useEffect(() => {
    if (!ownsKeyboard) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      if (isAppShortcutBlocked(e) || isSingleKeyShortcutOff(e)) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ownsKeyboard]);
  // Edit > Search contacts in the desktop app's menus.
  useDesktopCommands({ "edit.search": () => searchRef.current?.focus() }, { "edit.search": true });

  return (
    <div className={cn("flex flex-col h-full", className)}>
      {/* Toolbar: select / search / filter */}
      <div className="border-b border-border bg-background">
        <div data-app-bar="" className="px-3 h-14 flex items-center">
          <div className="flex items-center gap-1 w-full">
            {onMenuClick && (
              <ToolbarButton label={t("open_categories")} onClick={onMenuClick}>
                <Menu />
              </ToolbarButton>
            )}
            {onMenuClick && !isMobile && (
              <ToolbarButton label={t("create_new")} onClick={onCreateNew}>
                <Plus />
              </ToolbarButton>
            )}
            {/* Select all: the list's one box over the rows' boxes. */}
            <span className="flex w-6 shrink-0 justify-center">
              <SelectBox
                checked={allSelected}
                mixed={hasSelection && !allSelected}
                visible
                onToggle={() => (allSelected ? onClearSelection() : onSelectAll(sortedIds))}
                label={allSelected ? t("bulk.clear") : t("bulk.select_all")}
              />
            </span>
            <ToolbarSearch
              ref={searchRef}
              className="flex-1"
              placeholder={t("search_placeholder")}
              aria-label={t("search_placeholder")}
              autoComplete="off"
              shortcut="/"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              onClear={() => onSearchChange("")}
              clearLabel={t("clear_search")}
              trailing={
                <ToolbarSearchAction
                  aria-label={t("filters.toggle")}
                  title={t("filters.toggle")}
                  onClick={() => setFiltersOpen((v) => !v)}
                  aria-expanded={filtersOpen}
                  active={filtersOpen || activeFilters > 0}
                >
                  <Filter className="w-4 h-4" />
                  {!filtersOpen && activeFilters > 0 && (
                    <span className="absolute -top-1 -end-1 flex items-center justify-center w-4 h-4 text-3xs font-bold rounded-full bg-primary text-primary-foreground">
                      {activeFilters}
                    </span>
                  )}
                </ToolbarSearchAction>
              }
            />
            {onPrint && (
              <ToolbarButton label={tCommon("print")} onClick={onPrint} className="hidden md:inline-flex">
                <Printer />
              </ToolbarButton>
            )}
            <PhoneHeaderActions below="md" menuItems={phoneMenuItems} />
          </div>
        </div>

      </div>

      {filtersOpen && (
        <div className="border-b border-border bg-muted/30 animate-in slide-in-from-top-2 fade-in duration-200">
          <div className="px-4 py-3 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-foreground">{t("filters.title")}</span>
              <div className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => setFilters(EMPTY_FILTERS)}
                >
                  <RotateCcw className="w-3 h-3 me-1" />
                  {t("filters.clear")}
                </Button>
                <IconButton label={t("filters.close")} onClick={() => setFiltersOpen(false)}>
                  <X />
                </IconButton>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-xs text-muted-foreground mb-1 block">{t("filters.organization")}</label>
                <Input
                  aria-label={t("filters.organization")}
                  value={filters.organization}
                  onChange={(e) => setFilters((f) => ({ ...f, organization: e.target.value }))}
                  placeholder={t("filters.organization_placeholder")}
                  className="h-8 text-sm"
                />
              </div>
              <div>
                <label className="text-xs text-muted-foreground mb-1 block">{t("filters.job_title")}</label>
                <Input
                  aria-label={t("filters.job_title")}
                  value={filters.jobTitle}
                  onChange={(e) => setFilters((f) => ({ ...f, jobTitle: e.target.value }))}
                  placeholder={t("filters.job_title_placeholder")}
                  className="h-8 text-sm"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-xs text-muted-foreground mb-1 block">{t("filters.location")}</label>
                <Input
                  aria-label={t("filters.location")}
                  value={filters.location}
                  onChange={(e) => setFilters((f) => ({ ...f, location: e.target.value }))}
                  placeholder={t("filters.location_placeholder")}
                  className="h-8 text-sm"
                />
              </div>
              <div>
                <label className="text-xs text-muted-foreground mb-1 block">{t("filters.email_domain")}</label>
                <Input
                  aria-label={t("filters.email_domain")}
                  value={filters.emailDomain}
                  onChange={(e) => setFilters((f) => ({ ...f, emailDomain: e.target.value }))}
                  placeholder={t("filters.email_domain_placeholder")}
                  className="h-8 text-sm"
                />
              </div>
            </div>

            <div>
              <label className="text-xs text-muted-foreground mb-1 block">{t("filters.birthday_month")}</label>
              <select
                value={filters.birthdayMonth ?? ""}
                onChange={(e) => setFilters((f) => ({ ...f, birthdayMonth: e.target.value === "" ? null : Number(e.target.value) }))}
                className="h-8 w-full text-sm rounded-md border border-input bg-background px-2"
                aria-label={t("filters.birthday_month")}
              >
                <option value="">{t("filters.any_month")}</option>
                {monthNames.map((name, i) => (
                  <option key={i} value={i + 1}>{name}</option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <ToggleChip
                icon={<Mail className="w-3.5 h-3.5" />}
                label={t("filters.has_email")}
                value={filters.hasEmail}
                onClick={() => setFilters((f) => ({ ...f, hasEmail: cycleTri(f.hasEmail) }))}
              />
              <ToggleChip
                icon={<Phone className="w-3.5 h-3.5" />}
                label={t("filters.has_phone")}
                value={filters.hasPhone}
                onClick={() => setFilters((f) => ({ ...f, hasPhone: cycleTri(f.hasPhone) }))}
              />
              <ToggleChip
                icon={<ImageIcon className="w-3.5 h-3.5" />}
                label={t("filters.has_photo")}
                value={filters.hasPhoto}
                onClick={() => setFilters((f) => ({ ...f, hasPhoto: cycleTri(f.hasPhoto) }))}
              />
            </div>

            {/* Sort order (persisted setting, also on /settings/contacts) */}
            {!sortHidden && (
            <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-border/50">
              <span className="text-xs text-muted-foreground inline-flex items-center gap-1">
                <ArrowUpDown className="w-3.5 h-3.5" />
                {t("filters.sort_by")}
              </span>
              <ToggleChip
                icon={null}
                label={t("filters.sort_first_name")}
                value={sortByLastName ? null : true}
                onClick={() => updateSetting("sortContactsByLastName", false)}
                disabled={sortLocked}
              />
              <ToggleChip
                icon={null}
                label={t("filters.sort_last_name")}
                value={sortByLastName ? true : null}
                onClick={() => updateSetting("sortContactsByLastName", true)}
                disabled={sortLocked}
              />
            </div>
            )}
          </div>
        </div>
      )}

      {/* Contact list. The banner scrolls with it: it comes with the loaded
          contacts, and above the scroll area it pushed the whole list down.
          The loading rows stand in for the list, not inside it, so the list
          that replaces them is new and nothing on screen moves. */}
      <div ref={listRef} className="flex-1 overflow-y-auto max-md:pb-20" {...space.area(null)}>
      {sorted.length === 0 && isLoading && !searchQuery && activeFilters === 0 ? (
        // The rows the page skeleton drew, at the same density.
        <ContactRowsSkeleton density={density} letters={groupByLetter} />
      ) : (<>
      {!hasSelection && banner}
      <div
        role="listbox"
        aria-label={t("title")}
        aria-multiselectable
        onKeyDown={handleListKeyDown}
      >
        {sorted.length === 0 ? (
          searchQuery || activeFilters > 0 ? (
            <EmptyState
              compact
              icon={activeFilters > 0 && !searchQuery ? Filter : Search}
              title={searchQuery ? t("empty_search") : t("empty_filtered")}
              description={searchQuery ? t("empty_search_hint") : t("empty_filtered_hint")}
              actions={
                <>
                  {searchQuery && (
                    <Button variant="outline" size="sm" onClick={() => onSearchChange("")}>
                      {t("clear_search")}
                    </Button>
                  )}
                  {activeFilters > 0 && (
                    <Button variant="outline" size="sm" onClick={() => setFilters(EMPTY_FILTERS)}>
                      <RotateCcw className="w-3.5 h-3.5 me-1" />
                      {t("filters.clear")}
                    </Button>
                  )}
                </>
              }
            />
          ) : (
            // The whole account is empty, or only the address book, category
            // or group on screen: each says so, and both offer New and Import.
            <EmptyState
              compact
              icon={Users}
              title={emptyView ? t("empty_view_title") : t("empty_state_title")}
              description={emptyView ? t("empty_view_hint") : t("empty_state_subtitle")}
              actions={
                <>
                  <Button size="sm" onClick={onCreateNew}>
                    <UserPlus className="w-4 h-4 me-1.5" />
                    {t("create_new")}
                  </Button>
                  {onImport && (
                    <Button variant="outline" size="sm" onClick={onImport}>
                      <Upload className="w-4 h-4 me-1.5" />
                      {tx("import_menu")}
                    </Button>
                  )}
                </>
              }
            />
          )
        ) : (
          (() => {
            const renderItem = (contact: ContactCard) => (
              <Fragment key={contact.id}>{placeQuestion(contact.id, (
              <ContactListItem
                contact={contact}
                isSelected={contact.id === selectedContactId}
                isChecked={selectedContactIds.has(contact.id)}
                hasSelection={hasSelection}
                isFocused={contact.id === cursorId}
                isMenuTarget={contextMenu.isOpen && contextMenu.data?.id === contact.id}
                onFocus={() => setFocusedId(contact.id)}
                density={density}
                selectedContactIds={selectedContactIds}
                onClick={(e) => {
                  // The open contact counts as selected, as a clicked file does
                  // in Files: Ctrl/⌘+click and Shift+click build on it.
                  const startFromOpen = !hasSelection && !!selectedContactId
                    && selectedContactId !== contact.id && sortedIds.includes(selectedContactId);
                  if (e.ctrlKey || e.metaKey) {
                    e.preventDefault();
                    if (startFromOpen) onToggleSelection(selectedContactId);
                    onToggleSelection(contact.id);
                  } else if (e.shiftKey) {
                    e.preventDefault();
                    if (startFromOpen) onToggleSelection(selectedContactId);
                    onSelectRangeContacts(contact.id, sortedIds);
                  } else {
                    if (hasSelection) onClearSelection();
                    onSelectContact(contact.id);
                  }
                }}
                onCheckboxToggle={() => onToggleSelection(contact.id)}
                touch={touch}
                onContextMenu={(e, c) => { setMenuByTouch(false); openContextMenu(e, c); }}
                onLongPress={(row) => { setMenuByTouch(true); openContextMenuFrom(row, contact); }}
              />
              ))}</Fragment>
            );
            return groupByLetter ? (
              <div>
                {groupedSections.map(({ letter, items }) => (
                  <section key={letter} role="group" aria-label={letter}>
                    <div aria-hidden data-contact-letter="" className="sticky top-0 z-10 px-4 py-0.5 bg-background/90 backdrop-blur-sm text-2xs font-medium text-muted-foreground">
                      {letter}
                    </div>
                    {items.map(renderItem)}
                  </section>
                ))}
              </div>
            ) : (
              <div>{sorted.map(renderItem)}</div>
            );
          })()
        )}
      </div>
      </>)}
      </div>

      {printTitle != null && (
        <ContactListPrint
          title={printTitle}
          contacts={sorted}
          sections={groupByLetter ? groupedSections : null}
          searchQuery={searchQuery}
        />
      )}

      <ContextMenu ref={spaceMenu.menuRef} isOpen={spaceMenu.contextMenu.isOpen} position={spaceMenu.contextMenu.position} onClose={spaceMenu.closeContextMenu}>
        <ContextMenuItem icon={UserPlus} label={t("create_new")} onClick={() => { spaceMenu.closeContextMenu(); onCreateNew(); }} />
        {phoneMenuItems?.(spaceMenu.closeContextMenu)}
        {sorted.length > 0 && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem icon={CheckSquare} label={t("bulk.select_all")} shortcut="Mod + A" onClick={() => { spaceMenu.closeContextMenu(); onSelectAll(sortedIds); }} />
          </>
        )}
      </ContextMenu>

      {contextMenu.data && (
        <ContactContextMenu
          contact={contextMenu.data}
          position={contextMenu.position}
          isOpen={contextMenu.isOpen}
          onClose={closeContextMenu}
          menuRef={menuRef}
          isMultiSelect={selectedContactIds.has(contextMenu.data.id)}
          selectedCount={selectedContactIds.size}
          onOpen={() => onSelectContact(contextMenu.data!.id)}
          onSelect={menuByTouch ? () => onToggleSelection(contextMenu.data!.id) : undefined}
          onEdit={() => onEditContact(contextMenu.data!.id)}
          onDelete={() => onDeleteContact(contextMenu.data!)}
          onAddToGroup={() => onAddContactToGroup(contextMenu.data!.id)}
          onCompose={onComposeContact ? () => onComposeContact(contextMenu.data!) : undefined}
          onMergeWith={onMergeContact ? () => onMergeContact(contextMenu.data!) : undefined}
          onCopyToNew={onCopyContactToNew ? () => onCopyContactToNew(contextMenu.data!) : undefined}
          onMoveTo={onMoveContacts ? () => onMoveContacts([contextMenu.data!.id]) : undefined}
          onBatchMoveTo={onMoveContacts ? () => onMoveContacts([...selectedContactIds]) : undefined}
          onBatchExport={onBulkExport}
          onBatchAddToGroup={onBulkAddToGroup}
          onBatchDelete={onBulkDelete}
          onBatchMerge={onBulkMerge}
          onBatchCompose={onBulkCompose}
          readOnly={isContactReadOnly?.(contextMenu.data) ?? false}
        />
      )}
    </div>
  );
}
