"use client";

import { useContactStore } from "@/stores/contact-store";
import { toast } from "@/stores/toast-store";
import { isDraggedItem } from "@/lib/drag-origin";
import { useCollectionDefaults, writableCollection } from '@/stores/collection-defaults';
import { Fragment, useMemo, useState, useCallback, useRef, type DragEvent } from "react";
import { useTranslations } from "next-intl";
import { Users, UsersGroup, Building2, User, Plus, Book, UserPlus, Upload, Tag, Pencil, Trash2, Download, Settings, Mail, Star, UsersPlus, Share, CursorText, Merge } from "@/components/icons";
import { splitOwnedAndShared, type OwnedAndShared } from "@/lib/owned-and-shared";
import { usePersistedState } from "@/hooks/use-persisted-state";
import { accountDisplayLabel } from "@/lib/account-utils";
import { useRouter } from "@/i18n/navigation";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator, ContextMenuSubMenu } from "@/components/ui/context-menu";
import { useContextMenu } from "@/hooks/use-context-menu";
import { useMenuTarget } from "@/hooks/use-menu-target";
import { IconButton } from "@/components/ui/icon-button";
import { InlineNameField } from "@/components/ui/inline-name-field";
import type { ContactCard, AddressBook } from "@/lib/jmap/types";
import { getContactDisplayName, TRUSTED_SENDERS_BOOK_NAME } from "@/stores/contact-store";
import { useContactExportBusy } from "@/components/contacts/contact-export";
import { useAccountStore } from "@/stores/account-store";
import { useCollectionNames } from "@/hooks/use-collection-names";
import { contactKeywordNames, countContactKeywords } from "@/lib/contacts/keywords";
import { membersOfGroup } from "@/lib/contacts/merge";
import { SidebarHead } from "@/components/layout/sidebar/sidebar-head";
import { sidebarIconStart } from "@/components/layout/sidebar/sidebar-look";
import { SidebarHeading, SidebarItem, type SidebarItemMenu } from "@/components/layout/sidebar/sidebar-parts";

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
  onFindDuplicates?: () => void;
  onEditGroup?: (groupId: string) => void;
  onDeleteGroup?: (groupId: string) => void;
  onExportGroup?: (groupId: string) => void;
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
  /** Closes the drawer the sidebar is in, below the full desktop. */
  onClose?: () => void;
}

const COLLAPSED_KEY = "contacts-sidebar-collapsed";

/**
 * The app's own "Trusted Senders" book: the senders whose images load, kept
 * and managed in Settings, not a list of people. The sidebar leaves it out.
 */
export function isTrustedSendersBook(book: AddressBook): boolean {
  return !book.isShared && book.name === TRUSTED_SENDERS_BOOK_NAME;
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
  onFindDuplicates,
  onEditGroup,
  onDeleteGroup,
  onExportGroup,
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
  onClose,
}: ContactsSidebarProps) {
  const shownName = useCollectionNames();
  const t = useTranslations("contacts");
  const tx = useTranslations("ux_pim_contact");
  const tMerge = useTranslations("ux_pim_cimport");
  const router = useRouter();
  const exporting = useContactExportBusy();
  const addressBooks = useMemo(() => allAddressBooks.filter(b => !isTrustedSendersBook(b)), [allAddressBooks]);
  const bookDefaults = useCollectionDefaults('book', addressBooks);
  const { contextMenu: groupContextMenu, openContextMenu: openGroupContextMenu, openContextMenuFrom: openGroupMenuFrom, closeContextMenu: closeGroupContextMenu, menuRef: groupMenuRef } = useContextMenu<ContactCard>();
  const { contextMenu: bookContextMenu, openContextMenu: openBookContextMenu, openContextMenuFrom: openBookMenuFrom, closeContextMenu: closeBookContextMenu, menuRef: bookMenuRef } = useContextMenu<AddressBook>();
  const bookActions = (book: AddressBook) => {
    const canCreate = !!(onCreateContactInBook && book.myRights?.mayWrite !== false);
    const canRename = !!(onRenameAddressBook && book.myRights?.mayWrite !== false);
    const canShare = !!(onShareAddressBook && book.myRights?.mayShare && !book.isShared);
    const canSetDefault = !!(onSetDefaultAddressBook && writableCollection(book) && !bookDefaults.isDefault(book));
    const canDelete = !!(onDeleteAddressBook && !book.isDefault && !book.isShared && book.myRights?.mayDelete !== false);
    return { canCreate, canRename, canShare, canSetDefault, canDelete, any: canCreate || canRename || canShare || canSetDefault || canDelete };
  };
  const { contextMenu: keywordContextMenu, openContextMenu: openKeywordContextMenu, openContextMenuFrom: openKeywordMenuFrom, closeContextMenu: closeKeywordContextMenu, menuRef: keywordMenuRef } = useContextMenu<string>();
  const hasKeywordMenu = !!(onRenameKeyword || onDeleteKeyword);
  // Every row with a menu opens it by right-click, its ⋮, long-press and the menu key.
  const bookMenu = (book: AddressBook): SidebarItemMenu | undefined => bookActions(book).any ? {
    label: t("row_actions", { name: shownName.addressBook(book) }),
    isOpen: bookContextMenu.isOpen && bookContextMenu.data?.id === book.id,
    onOpen: (anchor) => openBookMenuFrom(anchor, book, "end"),
    onContextMenu: (e) => openBookContextMenu(e, book),
  } : undefined;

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
      {(onImport || onFindDuplicates) && <ContextMenuSeparator />}
      {onImport && (
        <ContextMenuItem icon={Upload} label={tx("import_menu")} onClick={() => { close(); onImport(); }} />
      )}
      {onFindDuplicates && (
        <ContextMenuItem icon={Merge} label={tMerge("find_duplicates")} onClick={() => { close(); onFindDuplicates(); }} />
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
          indent={sidebarIconStart()}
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
            menu={bookMenu(book)}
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
      indent={sidebarIconStart()}
      testId="address-book-name-field"
    />
  );
  const openBookSettings = () => router.push('/settings/contacts');
  const booksFolded = collapsed.addressBooks && !newBookField;
  // It is made in the active login's own books.
  const newBookInAccount = localAccountGroups.some((group) => group.key === activeLocalAccountId);

  return (
    <div data-side-pane="" className="flex flex-col h-full bg-secondary">
      <SidebarHead
        title={t("title")}
        onClose={onClose}
        accountScope={{}}
        action={(
          <IconButton
            label={t("new")}
            aria-haspopup="menu"
            aria-expanded={newMenu.contextMenu.isOpen}
            onClick={(e) => {
              if (newMenu.contextMenu.isOpen) newMenu.closeContextMenu();
              else newMenu.openContextMenuFrom(e.currentTarget, null, "end");
            }}
          >
            <Plus />
          </IconButton>
        )}
      />
      <ContextMenu ref={newMenu.menuRef} isOpen={newMenu.contextMenu.isOpen} position={newMenu.contextMenu.position} onClose={newMenu.closeContextMenu}>
        {createItems(newMenu.closeContextMenu)}
      </ContextMenu>

      {/* Navigation */}
      <div ref={listRef} className="flex-1 overflow-y-auto py-1" {...place.area(null)}>
        <SidebarItem
          icon={<Users />}
          label={t("tabs.all")}
          count={individuals.length}
          isSelected={activeCategory === "all"}
          current="true"
          onSelect={() => onSelectCategory("all")}
          reserveMenuSpace
        />

        {/* Company directory (server principals), read-only */}
        {directoryCount !== undefined && (
          <SidebarItem
            icon={<Building2 />}
            label={t("directory.title")}
            count={directoryCount || undefined}
            isSelected={activeCategory === "directory"}
            current="true"
            onSelect={() => onSelectCategory("directory")}
            reserveMenuSpace
            buttonProps={{ "data-testid": "contacts-directory-entry" }}
          />
        )}

        {/* Address Books: per-account groups in multi-account Pro mode, else the
            classic "My Address Books" section. */}
        {multiAccountMode && localAccountGroups.length > 0 ? (
          localAccountGroups.map((group) => {
            const sectionKey = `account-${group.key}`;
            const isActiveLogin = group.key === activeLocalAccountId;
            const newBookHere = isActiveLogin ? newBookField : null;
            const expanded = !collapsed[sectionKey] || !!newBookHere;
            const { owned, sharedGroups } = group.split;
            return (
              <div key={group.key}>
                <SidebarHeading
                  label={group.label}
                  icon={<User className="w-3.5 h-3.5 text-muted-foreground" />}
                  expanded={expanded}
                  onToggle={() => toggleSection(sectionKey)}
                  onAdd={isActiveLogin ? onCreateAddressBook : undefined}
                  addTitle={t("address_books.create")}
                  onSettings={isActiveLogin ? openBookSettings : undefined}
                  settingsTitle={t("address_books.manage")}
                />
                {expanded && (
                  <>
                    {(owned.length > 0 || newBookHere) && (
                      <>
                        <SidebarHeading sub label={t("address_books.title")} />
                        {owned.map(renderBook)}
                        {newBookHere}
                      </>
                    )}
                    {sharedGroups.map((sg) => (
                      <Fragment key={`${group.key}-shared-${sg.label}`}>
                        <SidebarHeading sub label={sg.label} />
                        {sg.items.map(renderBook)}
                      </Fragment>
                    ))}
                  </>
                )}
              </div>
            );
          })
        ) : (
          (personalBooks.length > 0 || newBookField) && (
            <div>
              <SidebarHeading
                label={t("address_books.title")}
                expanded={!booksFolded}
                onToggle={() => toggleSection("addressBooks")}
                onAdd={onCreateAddressBook}
                addTitle={t("address_books.create")}
                onSettings={openBookSettings}
                settingsTitle={t("address_books.manage")}
              />
              {!booksFolded && personalBooks.map(renderBook)}
              {newBookField}
            </div>
          )
        )}
        {multiAccountMode && localAccountGroups.length > 0 && !newBookInAccount && newBookField}

        {/* Groups section */}
        {sortedGroups.length > 0 && (
          <div>
            <SidebarHeading
              label={t("tabs.groups")}
              expanded={!collapsed.groups}
              onToggle={() => toggleSection("groups")}
              onAdd={onCreateGroup}
              addTitle={t("groups.create")}
            />
            {!collapsed.groups && sortedGroups.map((group) => {
              const groupName = getContactDisplayName(group);
              return (
                <Fragment key={group.id}>
                {placeQuestion({ groupId: group.id }, (
                  <SidebarItem
                    icon={<UsersGroup />}
                    label={groupName}
                    count={memberCountByGroup[group.id] || 0}
                    isSelected={typeof activeCategory === "object" && "groupId" in activeCategory && activeCategory.groupId === group.id}
                    current="true"
                    onSelect={() => onSelectCategory({ groupId: group.id })}
                    menu={{
                      label: t("row_actions", { name: groupName }),
                      isOpen: groupContextMenu.isOpen && groupContextMenu.data?.id === group.id,
                      onOpen: (anchor) => openGroupMenuFrom(anchor, group, "end"),
                      onContextMenu: (e) => openGroupContextMenu(e, group),
                    }}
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
        <div>
          <SidebarHeading label={t("detail.categories")} expanded={!collapsed.categories} onToggle={() => toggleSection("categories")} />
          {!collapsed.categories && (
            <>
              <SidebarItem
                icon={<Tag className="opacity-50" />}
                label={t("no_category")}
                count={uncategorizedCount}
                isSelected={activeCategory === "uncategorized"}
                current="true"
                onSelect={() => onSelectCategory("uncategorized")}
                reserveMenuSpace
              />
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
                      icon={<Tag className="w-4 h-4" />}
                      indent={sidebarIconStart()}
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
                    menu={hasKeywordMenu ? {
                      label: t("row_actions", { name: keyword }),
                      isOpen: keywordContextMenu.isOpen && keywordContextMenu.data === keyword,
                      onOpen: (anchor) => openKeywordMenuFrom(anchor, keyword, "end"),
                      onContextMenu: (e) => openKeywordContextMenu(e, keyword),
                    } : undefined}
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
          <div key={group.accountId}>
            <SidebarHeading
              label={t("address_books.shared_prefix", { name: group.accountName })}
              expanded={!collapsed[`shared-${group.accountId}`]}
              onToggle={() => toggleSection(`shared-${group.accountId}`)}
              onSettings={openBookSettings}
              settingsTitle={t("address_books.manage")}
            />
            {!collapsed[`shared-${group.accountId}`] && group.books.map(renderBook)}
          </div>
        ))}
      </div>

      <ContextMenu ref={placeMenu.menuRef} isOpen={placeMenu.contextMenu.isOpen} position={placeMenu.contextMenu.position} onClose={placeMenu.closeContextMenu}>
        {createItems(placeMenu.closeContextMenu)}
        <ContextMenuItem icon={Settings} label={t("address_books.manage")} onClick={() => { placeMenu.closeContextMenu(); router.push('/settings/contacts'); }} />
      </ContextMenu>

      {/* Address book context menu */}
      {bookContextMenu.data && (() => {
        const book = bookContextMenu.data;
        const { canCreate, canRename, canShare, canSetDefault, canDelete, any } = bookActions(book);
        if (!any) return null;
        const showSeparator = (canCreate || canRename || canShare || canSetDefault) && canDelete;
        return (
          <ContextMenu
            ref={bookMenuRef}
            isOpen={bookContextMenu.isOpen}
            position={bookContextMenu.position}
            onClose={closeBookContextMenu}
          >
            {canCreate && onCreateContactInBook && (
              <ContextMenuItem
                icon={UserPlus}
                label={t("address_books.new_contact_in_book")}
                onClick={() => {
                  closeBookContextMenu();
                  onCreateContactInBook(book);
                }}
              />
            )}
            {canRename && onRenameAddressBook && (
              <ContextMenuItem
                icon={CursorText}
                label={t("address_books.rename")}
                onClick={() => {
                  closeBookContextMenu();
                  setRenaming({ bookId: book.id });
                }}
              />
            )}
            {canShare && onShareAddressBook && (
              <ContextMenuItem
                icon={Share}
                label={t("address_books.share")}
                onClick={() => {
                  closeBookContextMenu();
                  onShareAddressBook(book);
                }}
              />
            )}
            {canSetDefault && onSetDefaultAddressBook && (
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
            {canDelete && onDeleteAddressBook && (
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
          {onExportGroup && (
            <ContextMenuItem
              icon={Download}
              label={t("context_menu.export_vcard")}
              disabled={exporting}
              onClick={() => {
                closeGroupContextMenu();
                onExportGroup(groupContextMenu.data!.id);
              }}
            />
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

function CategoryItem({
  keyword,
  count,
  isActive,
  onSelect,
  onDropContacts,
  menu,
}: {
  menu?: SidebarItemMenu;
  keyword: string;
  count: number;
  isActive: boolean;
  onSelect: () => void;
  onDropContacts?: (contactIds: string[], keyword: string) => void;
}) {
  const t = useTranslations("contacts");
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
    const contactIds = droppedContacts(e.dataTransfer);
    if (contactIds === null) toast.error(t("address_books.move_failed"));
    else if (contactIds.length > 0) onDropContacts?.(contactIds, keyword);
  }, [keyword, onDropContacts, t]);

  return (
    <SidebarItem
      isSelected={isActive}
      current="true"
      isDropTarget={isDragOver}
      icon={<Tag />}
      label={keyword}
      count={count}
      onSelect={onSelect}
      menu={menu}
      rowProps={{ onDragOver: handleDragOver, onDragLeave: handleDragLeave, onDrop: handleDrop, "data-category": keyword }}
    />
  );
}

/** The contacts dropped here; null when they aren't this window's, whose ids name other contacts here. */
function droppedContacts(transfer: DataTransfer): string[] | null {
  let ids: unknown;
  try {
    ids = JSON.parse(transfer.getData("application/x-contact-ids") || "[]");
  } catch {
    return null;
  }
  if (!Array.isArray(ids)) return null;
  const contacts = new Map(useContactStore.getState().contacts.map((contact) => [contact.id, contact]));
  const here = ids.filter((id): id is string => contacts.has(id));
  return here.length > 0 && here.every((id) => isDraggedItem(transfer, contacts.get(id))) ? here : null;
}

function AddressBookItem({
  book,
  isActive,
  contactCount,
  onSelect,
  onDropContacts,
  menu,
}: {
  menu?: SidebarItemMenu;
  book: AddressBook;
  isActive: boolean;
  contactCount: number;
  onSelect: () => void;
  onDropContacts?: (contactIds: string[], addressBook: AddressBook) => void;
}) {
  const shownName = useCollectionNames();
  const t = useTranslations("contacts");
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
    const contactIds = droppedContacts(e.dataTransfer);
    if (contactIds === null) toast.error(t("address_books.move_failed"));
    else if (contactIds.length > 0) onDropContacts?.(contactIds, book);
  }, [book, onDropContacts, t]);

  const sharedOut = !book.isShared && Object.keys(book.shareWith || {}).length > 0;
  return (
    <SidebarItem
      isSelected={isActive}
      current="true"
      isDropTarget={isDragOver}
      icon={<Book />}
      label={shownName.addressBook(book)}
      count={contactCount}
      marks={sharedOut ? <Share className="w-3 h-3 text-muted-foreground flex-shrink-0" /> : undefined}
      onSelect={onSelect}
      menu={menu}
      rowProps={{
        onDragOver: handleDragOver, onDragLeave: handleDragLeave, onDrop: handleDrop,
        "data-testid": "address-book-item", "data-book-id": book.id, "data-book-name": book.name, "data-account": book.accountName ?? "",
      }}
    />
  );
}
