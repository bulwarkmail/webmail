"use client";

import { useCollectionDefaults, writableCollection } from '@/stores/collection-defaults';
import { Fragment, useMemo, useState, useCallback, useRef, type DragEvent } from "react";
import { useTranslations } from "next-intl";
import { Users, UsersGroup, Building2, User, Plus, Book, ChevronRight, ChevronDown, UserPlus, Upload, Tag, Pencil, Trash2, Settings, Mail, Star, MoreVertical, UsersPlus, Share, CursorText } from "@/components/icons";
import { splitOwnedAndShared, type OwnedAndShared } from "@/lib/owned-and-shared";
import { usePersistedState } from "@/hooks/use-persisted-state";
import { accountDisplayLabel } from "@/lib/account-utils";
import { useRouter } from "@/i18n/navigation";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator, ContextMenuSubMenu } from "@/components/ui/context-menu";
import { isContextMenuKey, useContextMenu } from "@/hooks/use-context-menu";
import { useLongPress } from "@/hooks/use-long-press";
import { useMenuTarget } from "@/hooks/use-menu-target";
import { IconButton } from "@/components/ui/icon-button";
import { InlineNameField } from "@/components/ui/inline-name-field";
import { cn } from "@/lib/cn";
import type { ContactCard, AddressBook } from "@/lib/jmap/types";
import { getContactDisplayName, TRUSTED_SENDERS_BOOK_NAME } from "@/stores/contact-store";
import { useAccountStore } from "@/stores/account-store";
import { useCollectionNames } from "@/hooks/use-collection-names";
import { contactKeywordNames, countContactKeywords } from "@/lib/contacts/keywords";
import { membersOfGroup } from "@/lib/contacts/merge";
import { AccountScopeLabel } from "@/components/layout/account-scope-label";

export type ContactCategory = "all" | "directory" | { groupId: string } | { addressBookId: string } | { keyword: string } | "uncategorized";

interface ContactsSidebarProps {
  groups: ContactCard[];
  individuals: ContactCard[];
  addressBooks: AddressBook[];
  activeCategory: ContactCategory;
  onSelectCategory: (category: ContactCategory) => void;
  onCreateGroup: () => void;
  onCreateContact: () => void;
  onCreateAddressBook?: () => void;
  /** Set while a new address book is being named in the list. */
  newAddressBook?: { onSave: (name: string) => Promise<string | null>; onClose: () => void } | null;
  onImport?: () => void;
  onEditGroup?: (groupId: string) => void;
  onDeleteGroup?: (groupId: string) => void;
  onComposeGroup?: (groupId: string, field: "to" | "cc" | "bcc") => void;
  onDropContacts?: (contactIds: string[], addressBook: AddressBook) => void;
  onDropContactsToCategory?: (contactIds: string[], keyword: string) => void;
  /** Resolves with why the name couldn't be saved, for under its field. */
  onRenameAddressBook?: (addressBook: AddressBook, name: string) => Promise<string | null>;
  onShareAddressBook?: (addressBook: AddressBook) => void;
  onSetDefaultAddressBook?: (addressBook: AddressBook) => void;
  onCreateContactInBook?: (addressBook: AddressBook) => void;
  /** `count`: the contacts in it, once they are loaded. */
  onDeleteAddressBook?: (addressBook: AddressBook, count: number) => void;
  /** Draws the row of a group or address book, or what is asked in its place. */
  placeQuestion?: (row: { groupId: string } | { addressBookId: string }, children: React.ReactNode) => React.ReactNode;
  /** As onRenameAddressBook. */
  onRenameKeyword?: (keyword: string, name: string) => Promise<string | null>;
  /** Take the category off every contact. */
  onDeleteKeyword?: (keyword: string) => void;
  /** Entries in the company directory; the Directory entry shows only when set. */
  directoryCount?: number;
  /**
   * Pro shell: render one collapsible section per connected local account
   * (active first), each with "My Address Books" / "Shared from X"
   * subsections. Mirrors the calendar sidebar's Pro layout.
   */
  multiAccountMode?: boolean;
}

const COLLAPSED_KEY = "contacts-sidebar-collapsed";

/**
 * The app's own "Trusted Senders" book: the senders whose images load, kept
 * and managed in Settings, not a list of people. The sidebar leaves it out.
 */
export function isTrustedSendersBook(book: AddressBook): boolean {
  return !book.isShared && book.name === TRUSTED_SENDERS_BOOK_NAME;
}

/** A sidebar section's fold chevron and title, inside the button that folds it. */
function SectionTitle({ collapsed, children }: { collapsed: boolean; children: React.ReactNode }) {
  return (
    <>
      {collapsed ? (
        <ChevronRight className="w-3 h-3 text-muted-foreground" />
      ) : (
        <ChevronDown className="w-3 h-3 text-muted-foreground" />
      )}
      <span className="text-xs font-medium text-muted-foreground">{children}</span>
    </>
  );
}

export function ContactsSidebar({
  groups,
  individuals,
  addressBooks: allAddressBooks,
  activeCategory,
  onSelectCategory,
  onCreateGroup,
  onCreateContact,
  onCreateAddressBook,
  newAddressBook,
  onImport,
  onEditGroup,
  onDeleteGroup,
  onComposeGroup,
  onDropContacts,
  onDropContactsToCategory,
  onRenameAddressBook,
  onShareAddressBook,
  onSetDefaultAddressBook,
  onCreateContactInBook,
  onDeleteAddressBook,
  placeQuestion = (_row, children) => children,
  onRenameKeyword,
  onDeleteKeyword,
  directoryCount,
  multiAccountMode,
}: ContactsSidebarProps) {
  const shownName = useCollectionNames();
  const t = useTranslations("contacts");
  const tx = useTranslations("ux_pim_contact");
  const router = useRouter();
  const addressBooks = useMemo(() => allAddressBooks.filter(b => !isTrustedSendersBook(b)), [allAddressBooks]);
  const { contextMenu: groupContextMenu, openContextMenu: openGroupContextMenu, openContextMenuFrom: openGroupMenuFrom, closeContextMenu: closeGroupContextMenu, menuRef: groupMenuRef } = useContextMenu<ContactCard>();
  const { contextMenu: bookContextMenu, openContextMenu: openBookContextMenu, openContextMenuFrom: openBookMenuFrom, closeContextMenu: closeBookContextMenu, menuRef: bookMenuRef } = useContextMenu<AddressBook>();
  const hasBookMenu = !!(onRenameAddressBook || onShareAddressBook || onSetDefaultAddressBook || onCreateContactInBook || onDeleteAddressBook);
  const { contextMenu: keywordContextMenu, openContextMenu: openKeywordContextMenu, openContextMenuFrom: openKeywordMenuFrom, closeContextMenu: closeKeywordContextMenu, menuRef: keywordMenuRef } = useContextMenu<string>();
  const hasKeywordMenu = !!(onRenameKeyword || onDeleteKeyword);
  // Every row with a menu opens it by right-click, its ⋮, long-press and the menu key.
  const bookMenu = (book: AddressBook) => hasBookMenu ? {
    onContextMenu: (e: React.MouseEvent) => openBookContextMenu(e, book),
    onOpenMenu: (anchor: HTMLElement) => openBookMenuFrom(anchor, book, "end"),
    menuLabel: t("row_actions", { name: shownName.addressBook(book) }),
    menuOpen: bookContextMenu.isOpen && bookContextMenu.data?.id === book.id,
  } : {};

  // The address book or category being renamed, in its row.
  const [renaming, setRenaming] = useState<{ bookId: string } | { keyword: string } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const rowButton = (name: string, value: string) => listRef.current?.querySelector<HTMLElement>(`[${name}="${CSS.escape(value)}"] > button`);
  // The row a renamed category has afterwards, for the focus.
  const renamedTo = useRef<string | null>(null);

  const [collapsed, setCollapsed] = usePersistedState<Record<string, boolean>>(COLLAPSED_KEY, {});
  const newMenu = useContextMenu<null>();
  // All, Directory, the headings and the space below: what the header's + makes, and the address books' settings.
  const placeMenu = useContextMenu<null>();
  const place = useMenuTarget(placeMenu);
  const createItems = (close: () => void) => (
    <>
      <ContextMenuItem icon={UserPlus} label={t("create_new")} onClick={() => { close(); onCreateContact(); }} />
      <ContextMenuItem icon={UsersPlus} label={t("groups.create")} onClick={() => { close(); onCreateGroup(); }} />
      {onCreateAddressBook && (
        <ContextMenuItem icon={Book} label={tx("new_address_book_menu")} onClick={() => { close(); onCreateAddressBook(); }} />
      )}
      {onImport && (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem icon={Upload} label={tx("import_menu")} onClick={() => { close(); onImport(); }} />
        </>
      )}
    </>
  );

  const toggleSection = useCallback((key: string) => {
    setCollapsed(prev => ({ ...prev, [key]: !prev[key] }));
  }, [setCollapsed]);

  const sortedGroups = useMemo(() => {
    return [...groups].sort((a, b) =>
      getContactDisplayName(a).localeCompare(getContactDisplayName(b))
    );
  }, [groups]);

  const isAllActive = activeCategory === "all";

  // Group address books: personal vs shared accounts
  const personalBooks = useMemo(() =>
    addressBooks.filter(b => !b.isShared),
  [addressBooks]);

  const sharedBookGroups = useMemo(() => {
    const map = new Map<string, { accountId: string; accountName: string; books: AddressBook[] }>();
    for (const book of addressBooks) {
      if (!book.isShared || !book.accountId) continue;
      const existing = map.get(book.accountId);
      if (existing) {
        existing.books.push(book);
      } else {
        map.set(book.accountId, {
          accountId: book.accountId,
          accountName: book.accountName || book.accountId,
          books: [book],
        });
      }
    }
    return Array.from(map.values());
  }, [addressBooks]);

  // Pro / multi-account grouping: each local account is its own collapsible
  // section with owned / shared sub-buckets.
  const bookDefaults = useCollectionDefaults('book', addressBooks);
  const localAccounts = useAccountStore((s) => s.accounts);
  const activeLocalAccountId = useAccountStore((s) => s.activeAccountId);
  const localAccountGroups = useMemo(() => {
    if (!multiAccountMode) return [];
    const byAccount = new Map<string, AddressBook[]>();
    for (const book of addressBooks) {
      const key = book.localAccountId || '__other__';
      const list = byAccount.get(key) ?? [];
      list.push(book);
      byAccount.set(key, list);
    }
    const ordered: { key: string; label: string; split: OwnedAndShared<AddressBook> }[] = [];
    if (activeLocalAccountId && byAccount.has(activeLocalAccountId)) {
      const acct = localAccounts.find(a => a.id === activeLocalAccountId);
      ordered.push({
        key: activeLocalAccountId,
        label: (acct && accountDisplayLabel(acct)) || activeLocalAccountId,
        split: splitOwnedAndShared(byAccount.get(activeLocalAccountId)!),
      });
      byAccount.delete(activeLocalAccountId);
    }
    for (const acct of localAccounts) {
      if (!byAccount.has(acct.id)) continue;
      ordered.push({
        key: acct.id,
        label: accountDisplayLabel(acct),
        split: splitOwnedAndShared(byAccount.get(acct.id)!),
      });
      byAccount.delete(acct.id);
    }
    for (const [key, list] of byAccount.entries()) {
      const fallback = key === '__other__'
        ? t('address_books.title')
        : list[0]?.accountName || key;
      ordered.push({ key, label: fallback, split: splitOwnedAndShared(list) });
    }
    return ordered;
  }, [multiAccountMode, addressBooks, localAccounts, activeLocalAccountId, t]);

  // Count contacts per address book
  const contactCountByBook = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const contact of individuals) {
      if (!contact.addressBookIds) continue;
      for (const bookId of Object.keys(contact.addressBookIds)) {
        if (!contact.addressBookIds[bookId]) continue;
        counts[bookId] = (counts[bookId] || 0) + 1;
      }
    }
    return counts;
  }, [individuals]);

  // Auto-collect keywords from all contacts
  const allKeywords = useMemo(() => countContactKeywords(individuals), [individuals]);

  // Count of contacts without any keywords
  const uncategorizedCount = useMemo(() => {
    return individuals.filter(c => contactKeywordNames(c.keywords).length === 0).length;
  }, [individuals]);

  // Resolve actual group member counts against living contacts
  const memberCountByGroup = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const group of groups) counts[group.id] = membersOfGroup(group, individuals).length;
    return counts;
  }, [groups, individuals]);

  const renderBook = (book: AddressBook) => {
    if (renaming && "bookId" in renaming && renaming.bookId === book.id && onRenameAddressBook) {
      return (
        <InlineNameField
          key={book.id}
          label={t("address_books.rename")}
          placeholder={t("address_books.name_label")}
          defaultValue={shownName.addressBook(book)}
          onSave={(name) => onRenameAddressBook(book, name)}
          onClose={() => setRenaming(null)}
          returnFocusTo={() => rowButton("data-book-id", book.id)}
          icon={<Book className="w-4 h-4" />}
          indent={ROW_INDENT}
          testId="address-book-name-field"
        />
      );
    }
    return (
      <Fragment key={book.id}>
        {placeQuestion({ addressBookId: book.id }, (
          <AddressBookItem
            book={book}
            isActive={typeof activeCategory === "object" && "addressBookId" in activeCategory && activeCategory.addressBookId === book.id}
            contactCount={contactCountByBook[book.id] || 0}
            onSelect={() => onSelectCategory({ addressBookId: book.id })}
            onDropContacts={onDropContacts}
            {...bookMenu(book)}
          />
        ))}
      </Fragment>
    );
  };
  // Two categories with one name would become one for good.
  const categoryTaken = (name: string, own: string) => allKeywords.some(([other]) => other !== own && other.toLowerCase() === name.toLowerCase());
  const newBookField = newAddressBook && (
    <InlineNameField
      label={t("address_books.create")}
      placeholder={t("address_books.name_label")}
      onSave={newAddressBook.onSave}
      onClose={newAddressBook.onClose}
      icon={<Book className="w-4 h-4" />}
      indent={ROW_INDENT}
      testId="address-book-name-field"
    />
  );
  const booksFolded = collapsed.addressBooks && !newBookField;
  // It is made in the active login's own books.
  const newBookInAccount = localAccountGroups.some((group) => group.key === activeLocalAccountId);

  return (
    <div className={"flex flex-col h-full bg-secondary"}>
      {/* Header */}
      {/* Same h-14 box as the mail sidebar's account switcher, so the apps line up. */}
      <div data-app-bar="" className="px-3 h-14 box-content border-b border-border flex items-center justify-between flex-shrink-0">
        {/* Which account it shows, when there are several: the address, which switches. */}
        <div className="flex min-w-0 flex-col">
          <span data-app-title="" className="text-sm font-semibold truncate">{t("title")}</span>
          <AccountScopeLabel />
        </div>
        <div className="relative flex-shrink-0">
          <IconButton
            label={t("new")}
            aria-haspopup="menu"
            aria-expanded={newMenu.contextMenu.isOpen}
            onMouseDown={(e) => { if (newMenu.contextMenu.isOpen) e.stopPropagation(); }}
            onClick={(e) => {
              if (newMenu.contextMenu.isOpen) newMenu.closeContextMenu();
              else newMenu.openContextMenuFrom(e.currentTarget, null, "end");
            }}
          >
            <Plus />
          </IconButton>
          <ContextMenu ref={newMenu.menuRef} isOpen={newMenu.contextMenu.isOpen} position={newMenu.contextMenu.position} onClose={newMenu.closeContextMenu}>
            {createItems(newMenu.closeContextMenu)}
          </ContextMenu>
        </div>
      </div>

      {/* Navigation */}
      <div ref={listRef} className="flex-1 overflow-y-auto py-1" {...place.area(null)}>
        {/* All contacts */}
        <button
          onClick={() => onSelectCategory("all")}
          data-nav-row=""
          // Marked as the other categories are: the drawer opens on it.
          aria-current={isAllActive ? "true" : undefined}
          className={cn(
            "w-full flex items-center gap-2 px-3 text-sm transition-colors min-h-8 pointer-coarse:min-h-11",
            isAllActive
              ? "bg-accent text-accent-foreground font-medium"
              : "text-foreground hover:bg-muted"
          )}
          style={{ paddingBlock: 'var(--density-sidebar-py, 4px)' }}
        >
          <Users className="w-4 h-4 flex-shrink-0" />
          <span className="truncate">{t("tabs.all")}</span>
          <span className="ms-auto text-xs text-muted-foreground tabular-nums">
            {individuals.length}
          </span>
        </button>

        {/* Company directory (server principals), read-only */}
        {directoryCount !== undefined && (
          <button
            onClick={() => onSelectCategory("directory")}
            data-nav-row=""
            aria-current={activeCategory === "directory" ? "true" : undefined}
            className={cn(
              "w-full flex items-center gap-2 px-3 text-sm transition-colors min-h-8 pointer-coarse:min-h-11",
              activeCategory === "directory"
                ? "bg-accent text-accent-foreground font-medium"
                : "text-foreground hover:bg-muted"
            )}
            style={{ paddingBlock: 'var(--density-sidebar-py, 4px)' }}
            data-testid="contacts-directory-entry"
          >
            <Building2 className="w-4 h-4 flex-shrink-0" />
            <span className="truncate">{t("directory.title")}</span>
            {directoryCount > 0 && (
              <span className="ms-auto text-xs text-muted-foreground tabular-nums">
                {directoryCount}
              </span>
            )}
          </button>
        )}

        {/* Address Books: per-account groups in multi-account Pro mode, else the
            classic "My Address Books" section. */}
        {multiAccountMode && localAccountGroups.length > 0 ? (
          localAccountGroups.map((group) => {
            const sectionKey = `account-${group.key}`;
            const newBookHere = group.key === activeLocalAccountId ? newBookField : null;
            const expanded = !collapsed[sectionKey] || !!newBookHere;
            const { owned, sharedGroups } = group.split;
            return (
              <div key={group.key} className="mt-2">
                <div className="flex items-center px-3 py-1 group">
                  <button
                    onClick={() => toggleSection(sectionKey)}
                    aria-expanded={expanded}
                    className="flex items-center gap-1 flex-1 min-w-0 text-start"
                  >
                    {expanded ? (
                      <ChevronDown className="w-3 h-3 text-muted-foreground" />
                    ) : (
                      <ChevronRight className="w-3 h-3 text-muted-foreground" />
                    )}
                    <User className="w-3 h-3 text-muted-foreground" />
                    <span className="text-xs font-semibold text-foreground/90 truncate">
                      {group.label}
                    </span>
                  </button>
                </div>
                {expanded && (
                  <div className="ps-2">
                    {(owned.length > 0 || newBookHere) && (
                      <div className="mt-1">
                        <div className="px-3 py-0.5 text-2xs font-medium text-muted-foreground">
                          {t("address_books.title")}
                        </div>
                        {owned.map(renderBook)}
                        {newBookHere}
                      </div>
                    )}
                    {sharedGroups.map((sg) => (
                      <div key={`${group.key}-shared-${sg.label}`} className="mt-1">
                        <div className="px-3 py-0.5 text-2xs font-medium text-muted-foreground flex items-center gap-1">
                          <Share className="w-3 h-3" />
                          {sg.label}
                        </div>
                        {sg.items.map(renderBook)}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })
        ) : (
          (personalBooks.length > 0 || newBookField) && (
            <div className="mt-2">
              <div className="flex items-center px-3 py-1 group">
                <button
                  onClick={() => toggleSection("addressBooks")}
                  aria-expanded={!booksFolded}
                  className="flex items-center gap-1 flex-1 text-start"
                >
                  <SectionTitle collapsed={booksFolded}>{t("address_books.title")}</SectionTitle>
                </button>
                <IconButton
                  label={t("address_books.manage")}
                  onClick={(e) => {
                    e.stopPropagation();
                    router.push('/settings/contacts');
                  }}
                  // A mouse gets a 24px button so the header is as tall as Groups'.
                  className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 transition-opacity duration-150 pointer-fine:size-6 pointer-fine:-my-1"
                >
                  <Settings className="text-muted-foreground" />
                </IconButton>
              </div>
              {!booksFolded && personalBooks.map(renderBook)}
              {newBookField}
            </div>
          )
        )}
        {multiAccountMode && localAccountGroups.length > 0 && !newBookInAccount && newBookField}

        {/* Groups section */}
        {sortedGroups.length > 0 && (
          <div className="mt-2">
            <button
              onClick={() => toggleSection("groups")}
              aria-expanded={!collapsed.groups}
              className="flex items-center gap-1 px-3 py-1 w-full text-start group"
            >
              <SectionTitle collapsed={collapsed.groups}>{t("tabs.groups")}</SectionTitle>
            </button>

            {!collapsed.groups && sortedGroups.map((group) => {
              const isActive = typeof activeCategory === "object" && "groupId" in activeCategory && activeCategory.groupId === group.id;
              const memberCount = memberCountByGroup[group.id] || 0;

              const groupName = getContactDisplayName(group);
              return (
                <Fragment key={group.id}>
                {placeQuestion({ groupId: group.id }, (
                <SidebarRow
                  isActive={isActive}
                  icon={<UsersGroup className="w-4 h-4 flex-shrink-0" />}
                  label={groupName}
                  count={memberCount}
                  onSelect={() => onSelectCategory({ groupId: group.id })}
                  onContextMenu={(e) => openGroupContextMenu(e, group)}
                  onOpenMenu={(anchor) => openGroupMenuFrom(anchor, group, "end")}
                  menuLabel={t("row_actions", { name: groupName })}
                  menuOpen={groupContextMenu.isOpen && groupContextMenu.data?.id === group.id}
                />
                ))}
                </Fragment>
              );
            })}
          </div>
        )}

        {/* Categories section (from contact keywords), only once a contact has
            one: a lone "No category" row holding every contact says nothing. */}
        {allKeywords.length > 0 && (
        <div className="mt-2">
          <button
            onClick={() => toggleSection("categories")}
            aria-expanded={!collapsed.categories}
            className="flex items-center gap-1 px-3 py-1 w-full text-start group"
          >
            <SectionTitle collapsed={collapsed.categories}>{t("detail.categories")}</SectionTitle>
          </button>

          {!collapsed.categories && (
            <>
              {/* No Category item */}
              <button
                onClick={() => onSelectCategory("uncategorized")}
                data-nav-row=""
                className={cn(
                  "w-full flex items-center gap-2 ps-5 pe-3 text-sm transition-colors min-h-8 pointer-coarse:min-h-11",
                  activeCategory === "uncategorized"
                    ? "bg-accent text-accent-foreground font-medium"
                    : "text-foreground hover:bg-muted"
                )}
                style={{ paddingBlock: 'var(--density-sidebar-py, 4px)' }}
              >
                <Tag className="w-3.5 h-3.5 flex-shrink-0 opacity-50" />
                <span className="truncate italic">{t("no_category")}</span>
                <span className="ms-auto text-xs text-muted-foreground tabular-nums">
                  {uncategorizedCount}
                </span>
              </button>
              {allKeywords.map(([keyword, count]) => {
                const isActive = typeof activeCategory === "object" && "keyword" in activeCategory && activeCategory.keyword === keyword;
                if (renaming && "keyword" in renaming && renaming.keyword === keyword && onRenameKeyword) {
                  return (
                    <InlineNameField
                      key={keyword}
                      label={t("rename_category")}
                      placeholder={t("category_name_label")}
                      defaultValue={keyword}
                      validate={(name) => (categoryTaken(name, keyword) ? t("category_taken") : null)}
                      onSave={(name) => {
                        renamedTo.current = name;
                        return onRenameKeyword(keyword, name);
                      }}
                      onClose={() => setRenaming(null)}
                      returnFocusTo={() => rowButton("data-category", renamedTo.current ?? keyword) ?? rowButton("data-category", keyword)}
                      icon={<Tag className="w-3.5 h-3.5" />}
                      indent={ROW_INDENT}
                      testId="category-name-field"
                    />
                  );
                }
                return (
                  <CategoryItem
                    key={keyword}
                    keyword={keyword}
                    count={count}
                    isActive={isActive}
                    onSelect={() => onSelectCategory({ keyword })}
                    onDropContacts={onDropContactsToCategory}
                    onContextMenu={hasKeywordMenu ? (e) => openKeywordContextMenu(e, keyword) : undefined}
                    onOpenMenu={hasKeywordMenu ? (anchor) => openKeywordMenuFrom(anchor, keyword, "end") : undefined}
                    menuLabel={t("row_actions", { name: keyword })}
                    menuOpen={keywordContextMenu.isOpen && keywordContextMenu.data === keyword}
                  />
                );
              })}
            </>
          )}
        </div>
        )}

        {/* Shared accounts with address books - only when not already split
            into per-account groups above (multi-account Pro mode). */}
        {!multiAccountMode && sharedBookGroups.map((group) => (
          <div key={group.accountId} className="mt-2">
            <div className="flex items-center px-3 py-1 group">
              <button
                onClick={() => toggleSection(`shared-${group.accountId}`)}
                aria-expanded={!collapsed[`shared-${group.accountId}`]}
                className="flex items-center gap-1 flex-1 min-w-0 text-start"
              >
                {collapsed[`shared-${group.accountId}`] ? (
                  <ChevronRight className="w-3 h-3 text-muted-foreground" />
                ) : (
                  <ChevronDown className="w-3 h-3 text-muted-foreground" />
                )}
                <Share className="w-3 h-3 text-muted-foreground" />
                <span className="text-xs font-medium text-muted-foreground truncate">
                  {t("address_books.shared_prefix", { name: group.accountName })}
                </span>
              </button>
              <IconButton
                label={t("address_books.manage")}
                onClick={(e) => {
                  e.stopPropagation();
                  router.push('/settings/contacts');
                }}
                className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 transition-opacity duration-150"
              >
                <Settings className="text-muted-foreground" />
              </IconButton>
            </div>
            {!collapsed[`shared-${group.accountId}`] && group.books.map(renderBook)}
          </div>
        ))}
      </div>

      <ContextMenu ref={placeMenu.menuRef} isOpen={placeMenu.contextMenu.isOpen} position={placeMenu.contextMenu.position} onClose={placeMenu.closeContextMenu}>
        {createItems(placeMenu.closeContextMenu)}
        <ContextMenuItem icon={Settings} label={t("address_books.manage")} onClick={() => { placeMenu.closeContextMenu(); router.push('/settings/contacts'); }} />
      </ContextMenu>

      {/* Address book context menu */}
      {bookContextMenu.data && hasBookMenu && (() => {
        const book = bookContextMenu.data;
        const canCreate = onCreateContactInBook && book.myRights?.mayWrite !== false;
        const canRename = onRenameAddressBook && book.myRights?.mayWrite !== false;
        const canShare = onShareAddressBook && book.myRights?.mayShare && !book.isShared;
        const canSetDefault = onSetDefaultAddressBook && writableCollection(book) && !bookDefaults.isDefault(book);
        const canDelete = onDeleteAddressBook && !book.isDefault && !book.isShared && book.myRights?.mayDelete !== false;
        const showSeparator = (canCreate || canRename || canShare || canSetDefault) && canDelete;
        return (
          <ContextMenu
            ref={bookMenuRef}
            isOpen={bookContextMenu.isOpen}
            position={bookContextMenu.position}
            onClose={closeBookContextMenu}
          >
            {canCreate && (
              <ContextMenuItem
                icon={UserPlus}
                label={t("address_books.new_contact_in_book")}
                onClick={() => {
                  closeBookContextMenu();
                  onCreateContactInBook(book);
                }}
              />
            )}
            {canRename && (
              <ContextMenuItem
                icon={CursorText}
                label={t("address_books.rename")}
                onClick={() => {
                  closeBookContextMenu();
                  setRenaming({ bookId: book.id });
                }}
              />
            )}
            {canShare && (
              <ContextMenuItem
                icon={Share}
                label={t("address_books.share")}
                onClick={() => {
                  closeBookContextMenu();
                  onShareAddressBook(book);
                }}
              />
            )}
            {canSetDefault && (
              <ContextMenuItem
                icon={Star}
                label={t("address_books.set_default")}
                onClick={() => {
                  closeBookContextMenu();
                  onSetDefaultAddressBook(book);
                }}
              />
            )}
            {showSeparator && <ContextMenuSeparator />}
            {canDelete && (
              <ContextMenuItem
                icon={Trash2}
                label={t("address_books.delete")}
                onClick={() => {
                  closeBookContextMenu();
                  onDeleteAddressBook(book, contactCountByBook[book.id] || 0);
                }}
                destructive
              />
            )}
          </ContextMenu>
        );
      })()}

      {/* Keyword (category) context menu */}
      {keywordContextMenu.data && hasKeywordMenu && (
        <ContextMenu
          ref={keywordMenuRef}
          isOpen={keywordContextMenu.isOpen}
          position={keywordContextMenu.position}
          onClose={closeKeywordContextMenu}
        >
          {onRenameKeyword && (
            <ContextMenuItem
              icon={CursorText}
              label={t("rename_category")}
              onClick={() => {
                const kw = keywordContextMenu.data!;
                closeKeywordContextMenu();
                renamedTo.current = null;
                setRenaming({ keyword: kw });
              }}
            />
          )}
          {onRenameKeyword && onDeleteKeyword && <ContextMenuSeparator />}
          {onDeleteKeyword && (
            <ContextMenuItem
              icon={Trash2}
              label={t("delete_category")}
              destructive
              onClick={() => {
                const kw = keywordContextMenu.data!;
                closeKeywordContextMenu();
                onDeleteKeyword(kw);
              }}
            />
          )}
        </ContextMenu>
      )}

      {/* Group context menu */}
      {groupContextMenu.data && (
        <ContextMenu
          ref={groupMenuRef}
          isOpen={groupContextMenu.isOpen}
          position={groupContextMenu.position}
          onClose={closeGroupContextMenu}
        >
          <ContextMenuItem
            icon={Pencil}
            label={t("groups.edit")}
            onClick={() => {
              closeGroupContextMenu();
              onEditGroup?.(groupContextMenu.data!.id);
            }}
          />
          {onComposeGroup && (
            <ContextMenuSubMenu icon={Mail} label={t("groups.send_email")}>
              {(["to", "cc", "bcc"] as const).map((field) => (
                <ContextMenuItem
                  key={field}
                  icon={Mail}
                  label={t(`groups.send_email_${field}`)}
                  onClick={() => {
                    const groupId = groupContextMenu.data!.id;
                    closeGroupContextMenu();
                    onComposeGroup(groupId, field);
                  }}
                />
              ))}
            </ContextMenuSubMenu>
          )}
          <ContextMenuSeparator />
          <ContextMenuItem
            icon={Trash2}
            label={t("groups.delete")}
            onClick={() => {
              closeGroupContextMenu();
              onDeleteGroup?.(groupContextMenu.data!.id);
            }}
            destructive
          />
        </ContextMenu>
      )}
    </div>
  );
}

/** Where a row's icon starts. */
const ROW_INDENT = "1.25rem";
const ROW_STYLE = { paddingBlock: "var(--density-sidebar-py, 4px)" } as const;

interface RowMenuProps {
  /** Right-click: the menu at the pointer. */
  onContextMenu?: (e: React.MouseEvent) => void;
  /** The ⋮, long-press and the menu key: the menu under the element. */
  onOpenMenu?: (anchor: HTMLElement) => void;
  menuLabel?: string;
  /** Whether this row's menu is open, however it was opened: the ⋮ says so (aria-expanded). */
  menuOpen?: boolean;
}

/**
 * A sidebar row: the row itself selects, a ⋮ at its end (shown on hover and
 * focus, always on touch) opens its menu, as do right-click, long-press and
 * Shift+F10 or the Menu key (R6, R7).
 */
function SidebarRow({
  isActive, isDragOver, icon, label, count, extra, onSelect, onContextMenu, onOpenMenu, menuLabel, menuOpen = false, dropProps, rowProps,
}: RowMenuProps & {
  isActive: boolean;
  isDragOver?: boolean;
  icon: React.ReactNode;
  label: string;
  count: number;
  extra?: React.ReactNode;
  onSelect: () => void;
  dropProps?: React.HTMLAttributes<HTMLDivElement>;
  rowProps?: Record<string, string>;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  const longPress = useLongPress(() => {
    if (rowRef.current && onOpenMenu) onOpenMenu(rowRef.current);
  }, !!onOpenMenu);
  return (
    <div
      ref={rowRef}
      data-nav-row=""
      data-selected={isActive ? "true" : undefined}
      {...rowProps}
      {...dropProps}
      {...(onOpenMenu ? longPress.handlers : {})}
      onContextMenu={onContextMenu}
      className={cn(
        // 32px rows, 44px on touch (R1). With a mouse the ⋮ sits over the
        // count, so rows keep the height and count column of All and Directory.
        "group relative w-full flex items-center ps-5 pe-1 text-sm transition-colors select-none min-h-8 pointer-coarse:min-h-11",
        isActive ? "bg-accent text-accent-foreground font-medium" : "text-foreground hover:bg-muted",
        isDragOver && "bg-primary/20 ring-2 ring-primary/50",
      )}
      style={ROW_STYLE}
    >
      <button
        type="button"
        onClick={onSelect}
        onKeyDown={(e) => {
          if (onOpenMenu && isContextMenuKey(e)) {
            e.preventDefault();
            onOpenMenu(e.currentTarget);
          }
        }}
        aria-current={isActive ? "true" : undefined}
        className="flex flex-1 min-w-0 items-center gap-2 self-stretch text-start rounded-sm outline-none focus-inset"
      >
        {icon}
        <span className="truncate" title={label}>{label}</span>
        {extra}
        <span className={cn(
          "pe-2 text-xs text-muted-foreground tabular-nums",
          !extra && "ms-auto",
          onOpenMenu && menuLabel && "pointer-fine:group-hover:invisible pointer-fine:group-has-[:focus-visible]:invisible",
        )}>{count}</span>
      </button>
      {onOpenMenu && menuLabel && (
        <IconButton
          label={menuLabel}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(e) => onOpenMenu(e.currentTarget)}
          className="shrink-0 opacity-0 group-hover:opacity-100 group-has-[:focus-visible]:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 pointer-fine:absolute pointer-fine:end-1 pointer-fine:top-1/2 pointer-fine:-translate-y-1/2 pointer-fine:size-7"
        >
          <MoreVertical />
        </IconButton>
      )}
    </div>
  );
}

function CategoryItem({
  keyword,
  count,
  isActive,
  onSelect,
  onDropContacts,
  onContextMenu,
  onOpenMenu,
  menuLabel,
  menuOpen,
}: RowMenuProps & {
  keyword: string;
  count: number;
  isActive: boolean;
  onSelect: () => void;
  onDropContacts?: (contactIds: string[], keyword: string) => void;
}) {
  const [isDragOver, setIsDragOver] = useState(false);

  const handleDragOver = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes("application/x-contact-ids")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    setIsDragOver(true);
  }, []);

  const handleDragLeave = useCallback(() => {
    setIsDragOver(false);
  }, []);

  const handleDrop = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(false);
    const data = e.dataTransfer.getData("application/x-contact-ids");
    if (!data || !onDropContacts) return;
    try {
      const contactIds = JSON.parse(data) as string[];
      if (contactIds.length > 0) {
        onDropContacts(contactIds, keyword);
      }
    } catch {
      // ignore invalid data
    }
  }, [keyword, onDropContacts]);

  return (
    <SidebarRow
      isActive={isActive}
      isDragOver={isDragOver}
      icon={<Tag className="w-3.5 h-3.5 flex-shrink-0" />}
      label={keyword}
      count={count}
      onSelect={onSelect}
      onContextMenu={onContextMenu}
      onOpenMenu={onOpenMenu}
      menuLabel={menuLabel}
      menuOpen={menuOpen}
      dropProps={{ onDragOver: handleDragOver, onDragLeave: handleDragLeave, onDrop: handleDrop }}
      rowProps={{ "data-category": keyword }}
    />
  );
}

function AddressBookItem({
  book,
  isActive,
  contactCount,
  onSelect,
  onDropContacts,
  onContextMenu,
  onOpenMenu,
  menuLabel,
  menuOpen,
}: RowMenuProps & {
  book: AddressBook;
  isActive: boolean;
  contactCount: number;
  onSelect: () => void;
  onDropContacts?: (contactIds: string[], addressBook: AddressBook) => void;
}) {
  const shownName = useCollectionNames();
  const [isDragOver, setIsDragOver] = useState(false);

  const handleDragOver = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes("application/x-contact-ids")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setIsDragOver(true);
  }, []);

  const handleDragLeave = useCallback(() => {
    setIsDragOver(false);
  }, []);

  const handleDrop = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(false);
    const data = e.dataTransfer.getData("application/x-contact-ids");
    if (!data || !onDropContacts) return;
    try {
      const contactIds = JSON.parse(data) as string[];
      if (contactIds.length > 0) {
        onDropContacts(contactIds, book);
      }
    } catch {
      // ignore invalid data
    }
  }, [book, onDropContacts]);

  const sharedOut = !book.isShared && Object.keys(book.shareWith || {}).length > 0;
  return (
    <SidebarRow
      isActive={isActive}
      isDragOver={isDragOver}
      icon={<Book className="w-4 h-4 flex-shrink-0" />}
      label={shownName.addressBook(book)}
      count={contactCount}
      extra={sharedOut ? <Users className="w-3 h-3 text-muted-foreground flex-shrink-0 ms-auto" /> : undefined}
      onSelect={onSelect}
      onContextMenu={onContextMenu}
      onOpenMenu={onOpenMenu}
      menuLabel={menuLabel}
      menuOpen={menuOpen}
      dropProps={{ onDragOver: handleDragOver, onDragLeave: handleDragLeave, onDrop: handleDrop }}
      rowProps={{ "data-testid": "address-book-item", "data-book-id": book.id, "data-book-name": book.name, "data-account": book.accountName ?? "" }}
    />
  );
}
