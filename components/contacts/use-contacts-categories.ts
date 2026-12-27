"use client";

import { useCallback, useMemo, useEffect } from "react";
import { flushSync } from "react-dom";
import { useTranslations } from "next-intl";
import type { ContactCategory } from "@/components/contacts/contacts-sidebar";
import type { AddressBook, ContactCard } from "@/lib/jmap/types";
import { toast } from "@/stores/toast-store";
import { useDeleteCategory } from "@/hooks/use-delete-category";
import { useContactStore, type ContactImportResult } from "@/stores/contact-store";
import { planMerge } from "@/lib/contacts/merge";
import { isWritable } from "@/lib/contact-related";
import type { ContactsShell } from "./use-contacts-shell";
import type { ContactsLinks } from "./use-contacts-links";
import type { ContactsEditorGuard } from "./use-contacts-editor-guard";

/** Where deleting an address book asks (useAskInPlace): its row. */
export const bookRowPlace = (id: string) => `book-row:${id}`;

/** Categories, address books, moving contacts between them, and import. */
export function useContactsCategories(shell: ContactsShell, { discard }: ContactsEditorGuard, links: ContactsLinks) {
  const { activeCategory, addressBooks, clearSelection, client, closeInlineApp, contacts, createAddressBook, importContacts, isMobile, isNarrow, moveContactToAddressBook, movingContactIds, removeAddressBook, renameAddressBook, renameKeyword, setActiveCategory, setCreatingAddressBook, setDirectorySelection, setMovingContactIds, setNarrowSidebarOpen, setOpenDirectoryKey, setSearchQuery, setSelectedGroupId, setView, showDirectory, shownName, supportsSync, t, tImport, updateContact, updateLocalContact, view, ask } = shell;
  const { accountClients, multiAccountEnabled } = links;
  const handleSelectCategory = useCallback((category: ContactCategory) => {
    setActiveCategory(category);
    clearSelection();
    setDirectorySelection(new Set());
    if (typeof category === "object" && "groupId" in category) {
      setSelectedGroupId(category.groupId);
      setView("group-detail");
    } else if (category === "directory") {
      setSelectedGroupId(null);
      setOpenDirectoryKey(null);
      setView("list");
    } else {
      setSelectedGroupId(null);
    }
    setNarrowSidebarOpen(false);
  }, [clearSelection, setActiveCategory, setDirectorySelection, setNarrowSidebarOpen, setOpenDirectoryKey, setSelectedGroupId, setView]);

  const handleDropContacts = useCallback(async (contactIds: string[], addressBook: AddressBook) => {
    if (!client) return;
    try {
      await moveContactToAddressBook(client, contactIds, addressBook);
      const msg = contactIds.length === 1
        ? t("address_books.moved", { name: shownName.addressBook(addressBook) })
        : t("address_books.moved_plural", { count: contactIds.length, name: shownName.addressBook(addressBook) });
      toast.success(msg);
    } catch (error) {
      console.error('Failed to move contacts:', error);
      toast.error(t("address_books.move_failed"));
    }
  }, [client, moveContactToAddressBook, t, shownName]);

  // Address books contacts can be moved to; "Move to…" needs a second one.
  const writableBooks = useMemo(() => addressBooks.filter((b) => b.myRights?.mayWrite !== false), [addressBooks]);
  const canMoveContacts = !!client && supportsSync && writableBooks.length > 1;
  // A contact in an address book shared read-only can't be changed: its menus leave out Edit, Move and Delete.
  const isContactReadOnly = useCallback((contact: ContactCard) => !isWritable(contact, addressBooks), [addressBooks]);
  const handleMoveContacts = useCallback((ids: string[]) => {
    if (ids.length > 0) setMovingContactIds(ids);
  }, [setMovingContactIds]);
  // The book the contacts are in, when they share one, so the picker can leave it out.
  const movingFromBookId = useMemo(() => {
    if (!movingContactIds) return null;
    const books = new Set(movingContactIds.flatMap((id) => {
      const c = contacts.find((x) => x.id === id);
      return c?.addressBookIds ? Object.keys(c.addressBookIds).filter((k) => c.addressBookIds[k]) : [];
    }));
    return books.size === 1 ? [...books][0] : null;
  }, [movingContactIds, contacts]);

  // The directory went away while open (turned off, or the server refused
  // to list it): back to all contacts.
  useEffect(() => {
    if (!showDirectory && activeCategory === "directory") {
      setActiveCategory("all");
      setDirectorySelection(new Set());
      setOpenDirectoryKey(null);
      setView("list");
    }
  }, [showDirectory, activeCategory, setActiveCategory, setDirectorySelection, setOpenDirectoryKey, setView]);

  // Deleting a category only takes a label off contacts: no question, an Undo (R3).
  const deleteCategory = useDeleteCategory();
  const handleDeleteKeyword = useCallback(async (keyword: string) => {
    if (!(await deleteCategory(keyword))) return;
    if (typeof activeCategory === "object" && "keyword" in activeCategory && activeCategory.keyword === keyword) {
      setActiveCategory("all");
    }
  }, [deleteCategory, activeCategory, setActiveCategory]);

  const handleDropContactsToCategory = useCallback(async (contactIds: string[], keyword: string) => {
    if (!client && supportsSync) return;
    try {
      // Contacts in the category afterwards; a plugin may stop some updates.
      let added = 0;
      for (const contactId of contactIds) {
        const contact = contacts.find(c => c.id === contactId);
        if (!contact) continue;
        const existingKeywords = contact.keywords || {};
        if (existingKeywords[keyword]) { added++; continue; } // already has this keyword
        const updatedKeywords = { ...existingKeywords, [keyword]: true };
        const updated = supportsSync && client
          ? await updateContact(client, contactId, { keywords: updatedKeywords })
          : await updateLocalContact(contactId, { keywords: updatedKeywords });
        if (updated !== false) added++;
      }
      if (added === 0) return;
      const msg = added === 1
        ? t("category_added", { name: keyword })
        : t("category_added_plural", { count: added, name: keyword });
      toast.success(msg);
    } catch (error) {
      console.error('Failed to add contacts to category:', error);
      toast.error(t("toast.error_update"));
    }
  }, [client, supportsSync, contacts, updateContact, updateLocalContact, t]);

  // Refresh address books (and contacts) after a structural change, staying
  // multi-account aware so a freshly created book lands in the sidebar.
  const refreshAddressBooks = useCallback(async () => {
    if (!client) return;
    if (multiAccountEnabled && accountClients.length > 0) {
      await useContactStore.getState().fetchAllAccountsAddressBooks(accountClients);
      return;
    }
    await useContactStore.getState().fetchAddressBooks(client);
  }, [client, multiAccountEnabled, accountClients]);

  /** Shows the sidebar with a name field for the new book, from wherever it was asked for. */
  const startCreateAddressBook = () => {
    closeInlineApp();
    // One after the other: a new view closes the drawer, and the drawer takes the focus
    // as it opens, which the field must have in the end.
    if (isMobile && view !== "list") flushSync(() => { discard(); setView("list"); });
    if (isNarrow) flushSync(() => setNarrowSidebarOpen(true));
    setCreatingAddressBook(true);
  };

  // These resolve with why it couldn't be saved, for under the name field.
  const handleCreateAddressBook = useCallback(async (name: string): Promise<string | null> => {
    if (!client) return null;
    try {
      await createAddressBook(client, name);
    } catch (error) {
      console.error('Failed to create address book:', error);
      return t("address_books.create_failed");
    }
    toast.success(t("address_books.created"));
    await refreshAddressBooks().catch((error: unknown) => console.error('Failed to refresh address books:', error));
    return null;
  }, [client, createAddressBook, refreshAddressBooks, t]);
  const handleRenameAddressBook = useCallback(async (book: AddressBook, name: string): Promise<string | null> => {
    if (!client || name === book.name) return null;
    try {
      await renameAddressBook(client, book, name);
    } catch (error) {
      console.error("Failed to rename address book:", error);
      return t("address_books.rename_failed");
    }
    toast.success(t("address_books.renamed"));
    return null;
  }, [client, renameAddressBook, t]);
  const handleRenameKeyword = useCallback(async (keyword: string, name: string): Promise<string | null> => {
    try {
      const { renamed, notRenamed } = await renameKeyword(supportsSync && client ? client : null, keyword, name);
      if (notRenamed.length > 0) {
        if (renamed.length === 0) return t("category_rename_failed");
        // Some contacts keep the old name: both categories stay listed.
        toast.error(t("category_rename_failed"));
        return null;
      }
    } catch (error) {
      console.error("Failed to rename category:", error);
      return t("category_rename_failed");
    }
    toast.success(t("category_renamed"));
    setActiveCategory((category) => (typeof category === "object" && "keyword" in category && category.keyword === keyword ? { keyword: name } : category));
    return null;
  }, [client, supportsSync, renameKeyword, setActiveCategory, t]);

  const tConfirm = useTranslations("confirm_dialog");
  /** Asks in the book's row. `count`: the contacts that go with it, once they are loaded. */
  const handleDeleteAddressBook = async (book: AddressBook, count: number | undefined) => {
    if (!client) return;
    const name = shownName.addressBook(book);
    const question = count === undefined ? t("address_books.confirm_delete", { name })
      : count === 0 ? t("delete_named_title", { name })
        : t("address_books.confirm_delete_count", { name, count });
    const ok = await ask.confirm({
      at: bookRowPlace(book.id),
      title: t("address_books.delete_title"),
      message: `${question} ${tConfirm("cannot_undo")}`,
      messageOnly: true,
      variant: "destructive",
      confirmText: t("form.delete"),
    });
    if (!ok) return;
    try {
      await removeAddressBook(client, book);
      toast.success(t("address_books.deleted"));
      setActiveCategory((category) => (typeof category === "object" && "addressBookId" in category && category.addressBookId === book.id ? "all" : category));
    } catch {
      toast.error(t("address_books.delete_failed"));
    }
  };

  const handleImportContacts = useCallback(async (importedContacts: ContactCard[], addressBookId?: string) => {
    return importContacts(
      supportsSync && client ? client : null,
      importedContacts,
      addressBookId,
    );
  }, [supportsSync, client, importContacts]);
  // "Update the existing contacts" in the import (pim-p3-15): what the file has is merged
  // into the card it matched, as Merge does, so nothing on that card is lost.
  const handleUpdateFromImport = useCallback(async (pairs: Array<{ existingId: string; card: ContactCard }>) => {
    let updated = 0;
    for (const { existingId, card } of pairs) {
      const existing = useContactStore.getState().contacts.find((c) => c.id === existingId);
      if (!existing || isContactReadOnly(existing)) continue;
      const { patch } = planMerge([existing, { ...card, updated: undefined } as ContactCard]);
      if (Object.keys(patch).length === 0) { updated++; continue; }
      const ok = supportsSync && client
        ? await updateContact(client, existingId, patch)
        : await updateLocalContact(existingId, patch);
      if (ok) updated++;
    }
    return updated;
  }, [isContactReadOnly, supportsSync, client, updateContact, updateLocalContact]);

  // Done importing: a toast instead of a dialog page, and Show opens where they went.
  const handleImported = useCallback(({ imported, failed }: ContactImportResult, addressBookId?: string) => {
    if (imported <= 0 && failed <= 0) return;
    const action = imported > 0 ? {
      label: tImport("import_show"),
      onClick: () => {
        setSearchQuery("");
        handleSelectCategory(addressBookId ? { addressBookId } : "all");
      },
    } : undefined;
    if (failed === 0) {
      toast.success(t("import.success", { count: imported }), action ? { action } : undefined);
      return;
    }
    const options = { ...(action ? { action } : {}), message: t("import.retry_failed") };
    const title = t("import.partial", { imported, failed });
    if (imported > 0) toast.warning(title, options);
    else toast.error(title, options);
  }, [t, tImport, handleSelectCategory, setSearchQuery]);
  // "Import into" starts at the address book on screen.
  return { handleSelectCategory, handleDropContacts, writableBooks, canMoveContacts, isContactReadOnly, handleMoveContacts, movingFromBookId, deleteCategory, handleDeleteKeyword, handleDropContactsToCategory, refreshAddressBooks, startCreateAddressBook, handleCreateAddressBook, handleRenameAddressBook, handleDeleteAddressBook, handleRenameKeyword, handleImportContacts, handleUpdateFromImport, handleImported };
}

export type ContactsCategories = ReturnType<typeof useContactsCategories>;
