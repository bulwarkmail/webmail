"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import type { ContactCard } from "@/lib/jmap/types";
import { toast } from "@/stores/toast-store";
import { completeContactOwners, getContactDisplayName, useContactStore } from "@/stores/contact-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useAccountStore } from "@/stores/account-store";
import { useAuthStore } from "@/stores/auth-store";
import { accountIdFor } from "@/lib/account-utils";
import { findDuplicateGroups, groupsOfContact, ownerKey, type MergePlan } from "@/lib/contacts/merge";
import {
  activeDismissedPairs,
  buildDismissedEntryIndex,
  entriesOfGroup,
  forgetMergedCards,
  groupHasDismissedPair,
  pruneStaleDismissedPairs,
  tryMarkPairsNotDuplicate,
  unmarkGroupNotDuplicate,
  unmarkPairsNotDuplicate,
  type DismissedDuplicatesByLogin,
  type DismissedEntryIndex,
} from "@/lib/contacts/not-duplicates";
import { getContactPhotoClient } from "@/hooks/use-contact-photo";
import { inlineContactMedia, type ContactSaveOptions } from "@/lib/contact-media";
import { generateUUID } from "@/lib/uuid";
import type { ContactsShell } from "./use-contacts-shell";
import type { ContactsEditorGuard } from "./use-contacts-editor-guard";
import type { ContactsData } from "./use-contacts-data";
import type { ContactsCategories } from "./use-contacts-categories";

// Where a delete asks (useAskInPlace): in the open contact or group, in its row, on the selection.
export const contactPlace = (id: string) => `contact:${id}`;
export const contactRowPlace = (id: string) => `contact-row:${id}`;
export const groupPlace = (id: string) => `group:${id}`;
export const groupRowPlace = (id: string) => `group-row:${id}`;
/** Named after what is ticked: a changed selection takes the question away. */
export const selectionPlace = (ids: Iterable<string>) => `selection:${[...ids].sort().join(" ")}`;

/** Opening, creating, editing, deleting and merging contacts. */
export function useContactsContactActions(shell: ContactsShell, editorGuard: ContactsEditorGuard, data: ContactsData, categories: ContactsCategories) {
  const { activeCategory, addLocalContact, addMembersToGroup, addressBooks, ask, clearSelection, client, contacts, contactsLoaded, createContact, createPrefill, deleteContact, deleteLocalContact, mergeContacts, returnToEmail, selectedContactIds, setCreatePrefill, setDefaultBookIdForCreate, setMergeCards, setNewGroupMemberIds, setReturnToEmail, setSelectedContact, setView, supportsSync, t, tMerge, toggleContactSelection, undoMergeContacts, updateContact, updateLocalContact, view, viewRef } = shell;
  const { discard, routerBack, saveStarted } = editorGuard;
  const tConfirm = useTranslations("confirm_dialog");
  const { confirm } = ask;
  const { groups, individuals, selectedContact, selectedGroup } = data;
  const { isContactReadOnly } = categories;
  const openBookId = typeof activeCategory === "object" && "addressBookId" in activeCategory ? activeCategory.addressBookId : undefined;
  const dismissedContactDuplicates = useSettingsStore((s) => s.dismissedContactDuplicates);
  const accounts = useAccountStore((s) => s.accounts);
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const authUsername = useAuthStore((s) => s.username);
  const authServerUrl = useAuthStore((s) => s.serverUrl);
  const accountClients = useContactStore((s) => s.accountClients);
  const activeLoginId = useMemo(
    () => activeAccountId || (authUsername && authServerUrl ? accountIdFor(accounts, authUsername, authServerUrl) : "") || "local",
    [activeAccountId, authUsername, authServerUrl, accounts],
  );
  const shownLogins = useMemo(
    () => (accountClients && accountClients.length > 0 ? accountClients.map((a) => a.localAccountId) : [activeLoginId]),
    [accountClients, activeLoginId],
  );

  const handleSelectContact = (id: string) => {
    setSelectedContact(id);
    clearSelection();
    setView("detail");
  };

  // Takes one entry out of the card's Related Contacts, leaving the others.
  const handleRemoveRelated = useCallback(async (contact: ContactCard, key: string) => {
    const rest = { ...(contact.relatedTo ?? {}) };
    delete rest[key];
    const relatedTo = Object.keys(rest).length > 0 ? rest : undefined;
    try {
      if (supportsSync && client) await updateContact(client, contact.id, { relatedTo });
      else await updateLocalContact(contact.id, { relatedTo });
    } catch (error) {
      console.error('Failed to remove the related contact:', error);
      toast.error(t("toast.error_update"));
    }
  }, [supportsSync, client, updateContact, updateLocalContact, t]);

  const handleCreateNew = () => {
    setSelectedContact(null);
    // An empty form, also when a copy was started before and left.
    setCreatePrefill(undefined);
    // When a specific address book is being viewed, create the new contact in
    // that book instead of falling back to the account's default book.
    setDefaultBookIdForCreate(openBookId);
    setView("create");
  };

  // The create form, filled in from `source`; nothing is saved until the user saves.
  const handleCopyToNew = useCallback((source: ContactCard) => {
    setSelectedContact(null);
    setDefaultBookIdForCreate(undefined);
    // A book shared read-only takes no new card: the form offers the default book instead.
    setCreatePrefill({ copyOf: isContactReadOnly(source) ? { ...source, addressBookIds: {} } : source });
    setView("create");
  }, [isContactReadOnly, setSelectedContact, setDefaultBookIdForCreate, setCreatePrefill, setView]);

  const handleEdit = () => {
    setView("edit");
  };

  // R3: the question names what goes ("Delete Alice Smith?", "Delete 3
  // contacts?") and takes the place of what it was asked on.
  const confirmDeleteContacts = useCallback((ids: string[], at: string) => {
    const only = ids.length === 1 ? contacts.find((c) => c.id === ids[0]) : undefined;
    const name = only ? getContactDisplayName(only).trim() : "";
    return confirm({
      at,
      title: name ? t("delete_named_title", { name }) : t("bulk.delete_confirm", { count: ids.length }),
      message: tConfirm("cannot_undo"),
      confirmText: t("form.delete"),
      variant: "destructive",
    });
  }, [contacts, confirm, t, tConfirm]);
  const confirmDeleteGroup = useCallback((groupId: string, at: string) => {
    const group = contacts.find((c) => c.id === groupId);
    const name = group ? getContactDisplayName(group).trim() : "";
    return confirm({
      at,
      title: name ? t("delete_named_title", { name }) : t("groups.delete_confirm_title"),
      message: `${t("groups.contacts_kept")} ${tConfirm("cannot_undo")}`,
      confirmText: t("form.delete"),
      variant: "destructive",
    });
  }, [contacts, confirm, t, tConfirm]);
  // The pane goes back to the list only when it shows what was deleted: the page stays
  // in use while the question is open, and another form may be filled in by now.
  const leaveDeletedContacts = useCallback((ids: string[]) => {
    const { selectedContactId: openId } = useContactStore.getState();
    const shown = viewRef.current;
    if (shown === "create" || shown === "group-create" || shown === "group-edit") return;
    if ((shown === "edit" || shown === "detail") && openId && !ids.includes(openId)) return;
    discard();
    setView("list");
  }, [viewRef, discard, setView]);

  const deleteContactById = useCallback(async (contactId: string, at: string) => {
    if (!(await confirmDeleteContacts([contactId], at))) return;

    try {
      const openId = useContactStore.getState().selectedContactId;
      const deleted = supportsSync && client
        ? await deleteContact(client, contactId)
        : await deleteLocalContact(contactId);
      // A plugin stopped it and has told the user why.
      if (!deleted) return;
      toast.success(t("toast.deleted"));
      if (openId === contactId) leaveDeletedContacts([contactId]);
    } catch (error) {
      console.error('Failed to delete contact:', error);
      toast.error(t("toast.error_delete"));
    }
  }, [confirmDeleteContacts, t, supportsSync, client, deleteContact, deleteLocalContact, leaveDeletedContacts]);

  const handleDelete = async () => {
    if (!selectedContact) return;
    await deleteContactById(selectedContact.id, contactPlace(selectedContact.id));
  };

  const handleEditContact = useCallback((id: string) => {
    setSelectedContact(id);
    setView("edit");
  }, [setSelectedContact, setView]);

  const handleDeleteContact = useCallback((contact: ContactCard) => {
    void deleteContactById(contact.id, contactRowPlace(contact.id));
  }, [deleteContactById]);

  const handleAddContactToGroup = useCallback((id: string) => {
    clearSelection();
    toggleContactSelection(id);
    if (groups.length === 0) {
      // No group to add to yet: a new one, with the contact already in it.
      setNewGroupMemberIds([id]);
      setView("group-create");
      return;
    }
    setView("bulk-add-to-group");
  }, [clearSelection, toggleContactSelection, groups.length, setNewGroupMemberIds, setView]);

  // After a save or a duplicate the new card is on screen, not "Select a contact".
  const showNewestContact = useCallback(() => {
    const newest = useContactStore.getState().contacts.at(-1);
    if (!newest) {
      setView("list");
      return;
    }
    setSelectedContact(newest.id);
    setView("detail");
  }, [setSelectedContact, setView]);

  const [showDismissed, setShowDismissed] = useState(false);

  // "Show ... you marked" is a view only while "Possible duplicates" stays open.
  useEffect(() => {
    if (view !== "duplicates") setShowDismissed(false);
  }, [view]);

  const dismissedLookup = useMemo(() => {
    const pairsByLogin: Record<string, ReadonlySet<string>> = {};
    let hasAny = false;
    for (const loginId of shownLogins) {
      const set = activeDismissedPairs(dismissedContactDuplicates[loginId]);
      if (set.size > 0) {
        pairsByLogin[loginId] = set;
        hasAny = true;
      }
    }
    return hasAny ? { pairsByLogin, activeLoginId } : undefined;
  }, [dismissedContactDuplicates, shownLogins, activeLoginId]);

  const dismissedIndexByLogin = useMemo(() => {
    if (!dismissedLookup) return null;
    const out: Record<string, DismissedEntryIndex> = {};
    for (const [loginId, set] of Object.entries(dismissedLookup.pairsByLogin)) {
      out[loginId] = buildDismissedEntryIndex(set);
    }
    return out;
  }, [dismissedLookup]);

  const isGroupDismissed = useCallback((group: ContactCard[]): boolean => {
    if (!dismissedIndexByLogin || group.length < 2) return false;
    const loginId = group[0]?.localAccountId || activeLoginId;
    const index = dismissedIndexByLogin[loginId];
    return index ? groupHasDismissedPair(group, index) : false;
  }, [dismissedIndexByLogin, activeLoginId]);

  // Drop dismissed entries whose cards no longer exist, only for owners answered in full by the server.
  useEffect(() => {
    if (!contactsLoaded || !supportsSync) return;
    const byLogin = useSettingsStore.getState().dismissedContactDuplicates;
    const targets = accountClients && accountClients.length > 0
      ? accountClients.map((a) => ({ loginId: a.localAccountId, client: a.client, prefixed: true }))
      : [{ loginId: activeLoginId, client, prefixed: false }];
    let nextByLogin: DismissedDuplicatesByLogin | null = null;
    for (const target of targets) {
      const current = byLogin[target.loginId];
      if (!current) continue;
      const completeness = completeContactOwners(target.client, target.prefixed ? target.loginId : undefined);
      const loginCards = target.prefixed
        ? contacts.filter((c) => c.localAccountId === target.loginId)
        : contacts.filter((c) => !c.localAccountId || c.localAccountId === target.loginId);
      const pruned = pruneStaleDismissedPairs(current, loginCards, completeness);
      if (pruned !== null) {
        nextByLogin ??= { ...byLogin };
        if (Object.keys(pruned).length > 0) nextByLogin[target.loginId] = pruned;
        else delete nextByLogin[target.loginId];
      }
    }
    if (nextByLogin) {
      useSettingsStore.getState().updateSetting("dismissedContactDuplicates", nextByLogin, { internal: true });
    }
  }, [contactsLoaded, supportsSync, contacts, addressBooks, dismissedContactDuplicates, accountClients, activeLoginId, client]);

  const writableIndividuals = useMemo(
    () => individuals.filter((c) => !isContactReadOnly(c)),
    [individuals, isContactReadOnly],
  );

  // Likely duplicates among the cards that can be changed, for "Possible duplicates (n)".
  const duplicateGroups = useMemo(
    () => findDuplicateGroups(writableIndividuals, dismissedLookup),
    [writableIndividuals, dismissedLookup],
  );

  // Raw duplicate groups before hiding dismissed pairs, computed only on the duplicates view when marks exist.
  const rawDuplicateGroups = useMemo(
    () => (view === "duplicates" && dismissedLookup ? findDuplicateGroups(writableIndividuals) : null),
    [view, dismissedLookup, writableIndividuals],
  );

  const dismissedCount = useMemo(() => {
    if (!rawDuplicateGroups || !dismissedIndexByLogin) return 0;
    let count = 0;
    for (const group of rawDuplicateGroups) {
      if (isGroupDismissed(group)) count++;
    }
    return count;
  }, [rawDuplicateGroups, dismissedIndexByLogin, isGroupDismissed]);

  useEffect(() => {
    if (dismissedCount === 0 && showDismissed) setShowDismissed(false);
  }, [dismissedCount, showDismissed]);

  const showingDismissed = showDismissed && dismissedCount > 0;
  const displayedDuplicateGroups = showingDismissed && rawDuplicateGroups ? rawDuplicateGroups : duplicateGroups;

  const handleNotDuplicate = useCallback((group: ContactCard[]): boolean => {
    const loginId = group[0]?.localAccountId || activeLoginId;
    const entryKeys = entriesOfGroup(group);
    if (entryKeys.length === 0) return false;
    const current = useSettingsStore.getState().dismissedContactDuplicates;
    const result = tryMarkPairsNotDuplicate(current[loginId], entryKeys);
    if (!result.ok) {
      toast.error(tMerge("not_duplicate_limit"));
      return false;
    }
    const next = { ...current, [loginId]: result.next };
    useSettingsStore.getState().updateSetting("dismissedContactDuplicates", next, { internal: true });
    toast.info(tMerge("not_duplicate_saved"), {
      action: {
        label: tMerge("undo"),
        onClick: () => {
          const latest = useSettingsStore.getState().dismissedContactDuplicates;
          const undone = unmarkPairsNotDuplicate(latest[loginId], entryKeys);
          const restored = { ...latest };
          if (Object.keys(undone).length > 0) restored[loginId] = undone;
          else delete restored[loginId];
          useSettingsStore.getState().updateSetting("dismissedContactDuplicates", restored, { internal: true });
        },
      },
    });
    return true;
  }, [activeLoginId, tMerge]);

  const handleRemoveNotDuplicate = useCallback((group: ContactCard[]) => {
    const loginId = group[0]?.localAccountId || activeLoginId;
    const current = useSettingsStore.getState().dismissedContactDuplicates;
    const currentForLogin = current[loginId];
    if (!currentForLogin) return;
    const updated = unmarkGroupNotDuplicate(currentForLogin, group);
    if (updated === currentForLogin) return;
    const next = { ...current };
    if (Object.keys(updated).length > 0) next[loginId] = updated;
    else delete next[loginId];
    useSettingsStore.getState().updateSetting("dismissedContactDuplicates", next, { internal: true });
  }, [activeLoginId]);

  const handleToggleShowDismissed = useCallback(() => {
    setShowDismissed((prev) => !prev);
  }, []);
  const mergeable = useCallback((cards: ContactCard[]) => cards.length > 1
    && cards.every((c) => c.kind !== "group" && !isContactReadOnly(c))
    && new Set(cards.map(ownerKey)).size === 1, [isContactReadOnly]);
  const handleMergeCards = useCallback((cards: ContactCard[]) => {
    if (!mergeable(cards)) {
      toast.error(tMerge("merge_not_possible"));
      return;
    }
    setMergeCards(cards);
  }, [mergeable, tMerge, setMergeCards]);
  const handleBulkMerge = () => handleMergeCards(contacts.filter((c) => selectedContactIds.has(c.id)));

  const runMerge = useCallback(async (plan: MergePlan): Promise<boolean> => {
    const sync = supportsSync && !!client;
    try {
      let { others, patch } = plan;
      if (sync) {
        // Photos still in blobs go with their cards: the merged card and Undo get the bytes.
        const source = (card: ContactCard) => ({
          client: getContactPhotoClient(card.localAccountId),
          accountId: card.accountId,
          localAccountId: card.localAccountId,
        });
        others = await Promise.all(others.map(async (card) => card.media
          ? { ...card, media: await inlineContactMedia(card.media, source(card), "drop") }
          : card));
        if (patch.media) {
          const own = plan.keep.media ?? {};
          const added = Object.fromEntries(Object.entries(patch.media).filter(([key]) => !(key in own)));
          patch = { ...patch, media: { ...own, ...(await inlineContactMedia(added, source(plan.keep), "drop")) } };
        }
      }
      const undo = await mergeContacts(sync ? client : null, { ...plan, others, patch });
      if (!undo) return false;
      // Merging cards that were marked "Not a duplicate" earlier forgets those pairs.
      const mergedLoginId = plan.keep.localAccountId || activeLoginId;
      const latest = useSettingsStore.getState().dismissedContactDuplicates;
      const currentForLogin = latest[mergedLoginId];
      if (currentForLogin) {
        const updated = forgetMergedCards(currentForLogin, plan.keep, plan.others);
        if (updated !== currentForLogin) {
          const next = { ...latest };
          if (Object.keys(updated).length > 0) next[mergedLoginId] = updated;
          else delete next[mergedLoginId];
          useSettingsStore.getState().updateSetting("dismissedContactDuplicates", next, { internal: true });
        }
      }
      // From "Possible duplicates" the list stays, for the next set.
      if (view !== "duplicates") {
        setSelectedContact(plan.keep.id);
        setView("detail");
      }
      // Not every card went: say so, and still offer Undo for what changed.
      (undo.incomplete ? toast.error : toast.success)(tMerge(undo.incomplete ? "merge_failed" : "merged"), {
        action: {
          label: tMerge("undo"),
          onClick: () => {
            void undoMergeContacts(sync ? client : null, undo).then((ok) => {
              if (ok) toast.info(tMerge("undone"));
              else toast.error(tMerge("undo_failed"));
            });
          },
        },
      });
      return true;
    } catch (error) {
      console.error("Failed to merge contacts:", error);
      toast.error(tMerge("merge_failed"));
      return false;
    }
  }, [supportsSync, client, mergeContacts, undoMergeContacts, setSelectedContact, tMerge, view, setView, activeLoginId]);

  const handleSaveNew = useCallback(async (data: Partial<ContactCard>, options?: ContactSaveOptions) => {
    const saved = saveStarted();
    const created = supportsSync && client
      ? await createContact(client, data, options)
      : await addLocalContact({
        id: `local-${generateUUID()}`,
        addressBookIds: {},
        ...data,
      });
    // A plugin stopped it: keep the form open with what was typed.
    if (!created) return;
    toast.success(t("toast.created"));
    // A copy joins the groups of its original, unless it was saved to another account.
    const copyOf = createPrefill?.copyOf;
    const copy = useContactStore.getState().contacts.at(-1);
    if (copyOf && copy && copy.accountId === copyOf.accountId && copy.localAccountId === copyOf.localAccountId) {
      try {
        for (const group of groupsOfContact(groups, copyOf)) {
          if (!isContactReadOnly(group)) await addMembersToGroup(supportsSync && client ? client : null, group.id, [copy.id]);
        }
      } catch (error) {
        console.error('Failed to add the copy to its groups:', error);
        toast.error(t("toast.error_update"));
      }
    }
    if (!saved()) return;
    setDefaultBookIdForCreate(undefined);
    setCreatePrefill(undefined);
    if (returnToEmail) {
      setReturnToEmail(false);
      routerBack();
      return;
    }
    showNewestContact();
  }, [supportsSync, client, createContact, addLocalContact, t, createPrefill, groups, isContactReadOnly, addMembersToGroup, returnToEmail, routerBack, saveStarted, showNewestContact, setCreatePrefill, setDefaultBookIdForCreate, setReturnToEmail]);

  const handleSaveEdit = useCallback(async (data: Partial<ContactCard>, options?: ContactSaveOptions) => {
    if (!selectedContact) return;

    const saved = saveStarted();
    const updated = supportsSync && client
      ? await updateContact(client, selectedContact.id, data, options)
      : await updateLocalContact(selectedContact.id, data);
    if (!updated) return;
    toast.success(t("toast.updated"));
    if (saved()) setView("detail");
  }, [supportsSync, client, selectedContact, updateContact, updateLocalContact, t, setView, saveStarted]);

  const handleCancel = () => {
    setDefaultBookIdForCreate(undefined);
    // Came from email → cancel returns to the email instead of the contact list.
    if (returnToEmail && view === "create") {
      setCreatePrefill(undefined);
      setReturnToEmail(false);
      routerBack();
      return;
    }
    if (view === "create") setCreatePrefill(undefined);
    if (view === "group-create" || view === "group-edit") {
      setView(selectedGroup ? "group-detail" : "list");
    } else if (view === "bulk-add-to-group") {
      setView("list");
    } else {
      setView(selectedContact ? "detail" : "list");
    }
  };
  return { openBookId, handleSelectContact, handleRemoveRelated, handleCreateNew, handleCopyToNew, handleEdit, confirmDeleteContacts, confirmDeleteGroup, leaveDeletedContacts, deleteContactById, handleDelete, handleEditContact, handleDeleteContact, handleAddContactToGroup, showNewestContact, duplicateGroups, displayedDuplicateGroups, dismissedCount, showingDismissed, isGroupDismissed, handleNotDuplicate, handleRemoveNotDuplicate, handleToggleShowDismissed, mergeable, handleMergeCards, handleBulkMerge, runMerge, handleSaveNew, handleSaveEdit, handleCancel };
}

export type ContactsContactActions = ReturnType<typeof useContactsContactActions>;
