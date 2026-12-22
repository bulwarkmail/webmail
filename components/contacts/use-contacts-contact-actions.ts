"use client";

import { useCallback, useMemo } from "react";
import type { ContactCard } from "@/lib/jmap/types";
import { toast } from "@/stores/toast-store";
import { getContactDisplayName, useContactStore } from "@/stores/contact-store";
import { findDuplicateGroups, groupsOfContact, ownerKey, type MergePlan } from "@/lib/contacts/merge";
import { getContactPhotoClient } from "@/hooks/use-contact-photo";
import { inlineContactMedia, type ContactSaveOptions } from "@/lib/contact-media";
import { generateUUID } from "@/lib/uuid";
import type { ContactsShell } from "./use-contacts-shell";
import type { ContactsEditorGuard } from "./use-contacts-editor-guard";
import type { ContactsData } from "./use-contacts-data";
import type { ContactsCategories } from "./use-contacts-categories";

/** Opening, creating, editing, deleting and merging contacts. */
export function useContactsContactActions(shell: ContactsShell, editorGuard: ContactsEditorGuard, data: ContactsData, categories: ContactsCategories) {
  const { activeCategory, addLocalContact, addMembersToGroup, clearSelection, client, confirmDialog, contacts, createContact, createPrefill, deleteContact, deleteLocalContact, mergeContacts, returnToEmail, selectedContactId, selectedContactIds, setCreatePrefill, setDefaultBookIdForCreate, setMergeCards, setNewGroupMemberIds, setReturnToEmail, setSelectedContact, setView, supportsSync, t, tMerge, toggleContactSelection, undoMergeContacts, updateContact, updateLocalContact, view } = shell;
  const { routerBack, setEditorDirty } = editorGuard;
  const { groups, individuals, selectedContact, selectedGroup } = data;
  const { isContactReadOnly } = categories;
  const openBookId = typeof activeCategory === "object" && "addressBookId" in activeCategory ? activeCategory.addressBookId : undefined;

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
    if (typeof activeCategory === "object" && "addressBookId" in activeCategory) {
      setDefaultBookIdForCreate(activeCategory.addressBookId);
    } else {
      setDefaultBookIdForCreate(undefined);
    }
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

  // R3: the confirm names what goes ("Delete Alice Smith?", "Delete 3
  // contacts?") and says what is lost with it.
  const confirmDeleteContacts = useCallback((ids: string[]) => {
    const only = ids.length === 1 ? contacts.find((c) => c.id === ids[0]) : undefined;
    const name = only ? getContactDisplayName(only).trim() : "";
    return confirmDialog({
      title: name ? t("delete_named_title", { name }) : t("bulk.delete_confirm", { count: ids.length }),
      message: t("delete_details_message"),
      confirmText: t("form.delete"),
      variant: "destructive",
    });
  }, [contacts, confirmDialog, t]);
  const confirmDeleteGroup = useCallback((groupId: string) => {
    const group = contacts.find((c) => c.id === groupId);
    const name = group ? getContactDisplayName(group).trim() : "";
    return confirmDialog({
      title: name ? t("delete_named_title", { name }) : t("groups.delete_confirm_title"),
      message: t("groups.delete_message"),
      confirmText: t("form.delete"),
      variant: "destructive",
    });
  }, [contacts, confirmDialog, t]);

  const deleteContactById = useCallback(async (contactId: string) => {
    if (!(await confirmDeleteContacts([contactId]))) return;

    try {
      const deleted = supportsSync && client
        ? await deleteContact(client, contactId)
        : await deleteLocalContact(contactId);
      // A plugin stopped it and has told the user why.
      if (!deleted) return;
      toast.success(t("toast.deleted"));
      if (selectedContactId === contactId) setView("list");
    } catch (error) {
      console.error('Failed to delete contact:', error);
      toast.error(t("toast.error_delete"));
    }
  }, [confirmDeleteContacts, t, supportsSync, client, deleteContact, deleteLocalContact, selectedContactId, setView]);

  const handleDelete = async () => {
    if (!selectedContact) return;
    await deleteContactById(selectedContact.id);
  };

  const handleEditContact = useCallback((id: string) => {
    setSelectedContact(id);
    setView("edit");
  }, [setSelectedContact, setView]);

  const handleDeleteContact = useCallback((contact: ContactCard) => {
    void deleteContactById(contact.id);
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

  // Likely duplicates among the cards that can be changed, for "Possible duplicates (n)".
  const duplicateGroups = useMemo(
    () => findDuplicateGroups(individuals.filter((c) => !isContactReadOnly(c))),
    [individuals, isContactReadOnly],
  );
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
  }, [supportsSync, client, mergeContacts, undoMergeContacts, setSelectedContact, tMerge, view, setView]);

  const handleSaveNew = useCallback(async (data: Partial<ContactCard>, options?: ContactSaveOptions) => {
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
    setEditorDirty(false);
    setDefaultBookIdForCreate(undefined);
    setCreatePrefill(undefined);
    if (returnToEmail) {
      setReturnToEmail(false);
      routerBack();
      return;
    }
    showNewestContact();
  }, [supportsSync, client, createContact, addLocalContact, t, createPrefill, groups, isContactReadOnly, addMembersToGroup, returnToEmail, routerBack, setEditorDirty, showNewestContact, setCreatePrefill, setDefaultBookIdForCreate, setReturnToEmail]);

  const handleSaveEdit = useCallback(async (data: Partial<ContactCard>, options?: ContactSaveOptions) => {
    if (!selectedContact) return;

    const updated = supportsSync && client
      ? await updateContact(client, selectedContact.id, data, options)
      : await updateLocalContact(selectedContact.id, data);
    if (!updated) return;
    toast.success(t("toast.updated"));
    setView("detail");
  }, [supportsSync, client, selectedContact, updateContact, updateLocalContact, t, setView]);

  const handleCancel = () => {
    setEditorDirty(false);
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
  return { openBookId, handleSelectContact, handleRemoveRelated, handleCreateNew, handleCopyToNew, handleEdit, confirmDeleteContacts, confirmDeleteGroup, deleteContactById, handleDelete, handleEditContact, handleDeleteContact, handleAddContactToGroup, showNewestContact, duplicateGroups, mergeable, handleMergeCards, handleBulkMerge, runMerge, handleSaveNew, handleSaveEdit, handleCancel };
}

export type ContactsContactActions = ReturnType<typeof useContactsContactActions>;
