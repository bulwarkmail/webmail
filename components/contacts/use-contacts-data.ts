"use client";

import { useMemo } from "react";
import { contactToView } from "@/lib/plugin-projection";
import { useAppSidePanel } from "@/components/plugins/app-side-panel";
import { getContactDisplayName } from "@/stores/contact-store";
import { contactKeywordNames } from "@/lib/contacts/keywords";
import { collectOrganizationNames } from "@/lib/contacts/organization-names";
import { isTrustedSendersBook } from "@/components/contacts/contacts-sidebar";
import type { ContactCard } from "@/lib/jmap/types";
import type { ContactsShell } from "./use-contacts-shell";

/** The contacts and groups on screen, derived from the store and the pane state. */
export function useContactsData(shell: ContactsShell) {
  const { activeCategory, addressBooks, contacts, getGroupMembers, locale, selectedContactId, selectedContactIds, selectedGroupId, view } = shell;
  const groups = useMemo(() => contacts.filter(c => c.kind === 'group'), [contacts]);
  // Cards only in the Trusted Senders book are senders whose images load, not
  // people: like the book in the sidebar, they stay out of the lists and counts.
  const individuals = useMemo(() => {
    const trustedBookIds = new Set(addressBooks.filter(isTrustedSendersBook).map((b) => b.id));
    const onlyTrusted = (c: ContactCard) => {
      const bookIds = Object.keys(c.addressBookIds ?? {}).filter((id) => c.addressBookIds[id]);
      return bookIds.length > 0 && bookIds.every((id) => trustedBookIds.has(id));
    };
    return contacts.filter(c => c.kind !== 'group' && !(trustedBookIds.size > 0 && onlyTrusted(c)));
  }, [contacts, addressBooks]);
  const selectedContact = contacts.find((c) => c.id === selectedContactId) || null;
  const selectedGroup = selectedGroupId ? contacts.find(c => c.id === selectedGroupId) || null : null;
  // getGroupMembers reads the contacts from the store: `contacts` stands for them.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const selectedGroupMembers = useMemo(() => selectedGroupId ? getGroupMembers(selectedGroupId) : [], [selectedGroupId, getGroupMembers, contacts]);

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
