"use client";

import { useCallback, useMemo, useEffect } from "react";
import type { ContactCategory } from "@/components/contacts/contacts-sidebar";
import type { AddressBook, ContactCard } from "@/lib/jmap/types";
import { toast } from "@/stores/toast-store";
import { useDeleteCategory } from "@/hooks/use-delete-category";
import { useAuthStore } from "@/stores/auth-store";
import { useContactStore } from "@/stores/contact-store";
import { planMerge } from "@/lib/contacts/merge";
import type { ContactsShell } from "./use-contacts-shell";
import type { ContactsLinks } from "./use-contacts-links";

/** Categories, address books, moving contacts between them, and import. */
export function useContactsCategories(shell: ContactsShell, links: ContactsLinks) {
  const { activeCategory, addressBooks, clearSelection, client, contacts, createAddressBook, importContacts, moveContactToAddressBook, movingContactIds, setActiveCategory, setDirectorySelection, setMovingContactIds, setNarrowSidebarOpen, setOpenDirectoryKey, setSearchQuery, setSelectedGroupId, setView, showDirectory, shownName, supportsSync, t, tImport, updateContact, updateLocalContact } = shell;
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
  const isContactReadOnly = useCallback((contact: ContactCard) => Object.entries(contact.addressBookIds ?? {})
    .some(([id, inBook]) => inBook && addressBooks.find((b) => b.id === id)?.myRights?.mayWrite === false), [addressBooks]);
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
      const activeId = useAuthStore.getState().activeAccountId;
      if (activeId) {
        const { fetchAllAccountsAddressBooks } = useContactStore.getState();
        await fetchAllAccountsAddressBooks(accountClients);
        return;
      }
    }
    await useContactStore.getState().fetchAddressBooks(client);
  }, [client, multiAccountEnabled, accountClients]);

  const handleCreateAddressBook = useCallback(async (name: string) => {
    if (!client) return;
    try {
      await createAddressBook(client, name);
      await refreshAddressBooks();
      toast.success(t("address_books.created"));
    } catch (error) {
      console.error('Failed to create address book:', error);
      toast.error(t("address_books.create_failed"));
    }
  }, [client, createAddressBook, refreshAddressBooks, t]);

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
  const handleImported = useCallback((count: number, addressBookId?: string) => {
    if (count <= 0) return;
    toast.success(t("import.success", { count }), {
      action: {
        label: tImport("import_show"),
        onClick: () => {
          setSearchQuery("");
          handleSelectCategory(addressBookId ? { addressBookId } : "all");
        },
      },
    });
  }, [t, tImport, handleSelectCategory, setSearchQuery]);
  // "Import into" starts at the address book on screen.
  return { handleSelectCategory, handleDropContacts, writableBooks, canMoveContacts, isContactReadOnly, handleMoveContacts, movingFromBookId, deleteCategory, handleDeleteKeyword, handleDropContactsToCategory, refreshAddressBooks, handleCreateAddressBook, handleImportContacts, handleUpdateFromImport, handleImported };
}

export type ContactsCategories = ReturnType<typeof useContactsCategories>;
