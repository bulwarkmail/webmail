"use client";

import { useMemo } from "react";
import { contactToView } from "@/lib/plugin-projection";
import { useAppSidePanel } from "@/components/plugins/app-side-panel";
import { getContactDisplayName } from "@/stores/contact-store";
import { contactKeywordNames } from "@/lib/contacts/keywords";
import { collectOrganizationNames } from "@/lib/contacts/organization-names";
import type { ContactsShell } from "./use-contacts-shell";

/** The contacts and groups on screen, derived from the store and the pane state. */
export function useContactsData(shell: ContactsShell) {
  const { activeCategory, contacts, getGroupMembers, locale, selectedContactId, selectedContactIds, selectedGroupId, view } = shell;
  const groups = useMemo(() => contacts.filter(c => c.kind === 'group'), [contacts]);
  const individuals = useMemo(() => contacts.filter(c => c.kind !== 'group'), [contacts]);
  const selectedContact = contacts.find((c) => c.id === selectedContactId) || null;
  const selectedGroup = selectedGroupId ? contacts.find(c => c.id === selectedGroupId) || null : null;
  const selectedGroupMembers = useMemo(() => selectedGroupId ? getGroupMembers(selectedGroupId) : [], [selectedGroupId, getGroupMembers]);

  // The plugin side panel (app-side-panel), with the contact the user opened
  // and how many are ticked. On desktop it sits under a row of its own with
  // the open contact's name and the panel's button.
  const openContact = (view === "detail" || view === "edit") && activeCategory !== "directory" && selectedContact?.kind !== "group" ? selectedContact : null;
  const selectedCount = selectedContactIds.size;
  const sidePanelContext = useMemo(() => ({
    ...(openContact ? { contact: contactToView(openContact) } : {}),
    selectedCount,
  }), [openContact, selectedCount]);
  const sidePanel = useAppSidePanel({ view: "contacts", context: sidePanelContext });
  const sidePanelTitle = openContact
    ? getContactDisplayName(openContact)
    : view === "group-detail" && selectedGroup ? getContactDisplayName(selectedGroup) : "";

  // Collect all unique keywords across contacts
  const allKeywords = useMemo(() => {
    const kws = new Set<string>();
    for (const contact of individuals) {
      for (const kw of contactKeywordNames(contact.keywords)) kws.add(kw);
    }
    return Array.from(kws).sort((a, b) => a.localeCompare(b));
  }, [individuals]);
  const allOrganizations = useMemo(() => collectOrganizationNames(individuals, locale), [individuals, locale]);

  // Contacts to display based on active category
  const displayedContacts = useMemo(() => {
    if (activeCategory === "all" || activeCategory === "directory") return individuals;
    if (activeCategory === "uncategorized") {
      return individuals.filter(c => contactKeywordNames(c.keywords).length === 0);
    }
    if ("addressBookId" in activeCategory) {
      const bookId = activeCategory.addressBookId;
      return individuals.filter(c => {
        if (!c.addressBookIds) return false;
        return c.addressBookIds[bookId] === true;
      });
    }
    if ("keyword" in activeCategory) {
      return individuals.filter(c => c.keywords?.[activeCategory.keyword]);
    }
    // Show members of the selected group
    return getGroupMembers(activeCategory.groupId);
  }, [activeCategory, individuals, getGroupMembers]);
  return { groups, individuals, selectedContact, selectedGroup, selectedGroupMembers, openContact, selectedCount, sidePanelContext, sidePanel, sidePanelTitle, allKeywords, allOrganizations, displayedContacts };
}

export type ContactsData = ReturnType<typeof useContactsData>;
