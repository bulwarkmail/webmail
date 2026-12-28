"use client";

import { useCallback, useLayoutEffect, useRef } from "react";
import { savePendingMailto } from "@/lib/protocol-handlers/session";
import { useContactStore, getContactDisplayName, type DirectoryEntry, getContactPrimaryEmail } from "@/stores/contact-store";
import { toast } from "@/stores/toast-store";
import { type Recipient, formatRecipientEntry, formatRecipient } from "@/lib/email-composer-utils";
import type { ContactCard } from "@/lib/jmap/types";
import { useAuthStore } from "@/stores/auth-store";
import { selectionRecipients } from "@/components/contacts/contact-selection-view";
import { exportContacts, exportGroup } from "@/components/contacts/contact-export";
import { useAppCommands } from "@/lib/app-commands";
import { useRegisterCommands } from "@/lib/command-registry";
import { UserPlus, Upload, Merge, UsersPlus, Book } from "@/components/icons";
import type { ContactCategory } from "@/components/contacts/contacts-sidebar";
import type { ContactsShell } from "./use-contacts-shell";
import type { ContactsEditorGuard } from "./use-contacts-editor-guard";
import type { ContactsLinks } from "./use-contacts-links";
import type { ContactsData } from "./use-contacts-data";
import type { ContactsCategories } from "./use-contacts-categories";
import { groupPlace, groupRowPlace, selectionPlace, type ContactsContactActions } from "./use-contacts-contact-actions";

/** Groups, writing to contacts, actions on a selection, and the page's commands. */
export function useContactsGroupActions(shell: ContactsShell, editorGuard: ContactsEditorGuard, links: ContactsLinks, data: ContactsData, { startCreateAddressBook }: ContactsCategories, contactActions: ContactsContactActions) {
  const { addMembersToGroup, bulkAddToGroup, bulkDeleteContacts, clearSelection, client, contacts, contactsEnabled, createGroup, deleteGroup, removeMembersFromGroup, router, selectedContactIds, setActiveCategory, setCreatePrefill, setDefaultBookIdForCreate, setNewGroupMemberIds, setSelectedContact, setSelectedGroupId, setShowImportDialog, setView, supportsSync, t, tMerge, tPc, tRouting, tSidebar, updateGroup, view, viewRef } = shell;
  const { discard, guard, handleCancelRef, saveStarted } = editorGuard;
  const { multiAccountEnabled } = links;
  const { groups, selectedGroup, selectedGroupMembers } = data;
  const { confirmDeleteContacts, confirmDeleteGroup, handleCancel, handleCreateNew, leaveDeletedContacts } = contactActions;
  handleCancelRef.current = handleCancel;
  const jmapClient = supportsSync && client ? client : null;
  const selectedGroupIdRef = useRef(shell.selectedGroupId);
  useLayoutEffect(() => { selectedGroupIdRef.current = shell.selectedGroupId; });

  const handleCreateGroup = () => {
    setSelectedGroupId(null);
    setNewGroupMemberIds([]);
    setView("group-create");
  };

  // "Add to group": a new group starting with the selected contacts.
  const handleCreateGroupFromSelection = () => {
    setSelectedGroupId(null);
    setNewGroupMemberIds(Array.from(selectedContactIds));
    setView("group-create");
  };

  const handleEditGroup = () => {
    setView("group-edit");
  };

  const handleEditGroupFromSidebar = useCallback((groupId: string) => {
    setSelectedGroupId(groupId);
    setActiveCategory({ groupId });
    setView("group-edit");
  }, [setActiveCategory, setSelectedGroupId, setView]);

  // Open the in-app composer in the current session rather than routing through
  // a mailto: URL. `window.location='mailto:'` hands off to the OS handler
  // (which may open a different mail app), and the mailto protocol round-trip
  // reloads the app - dropping the in-memory per-account JMAP clients of a
  // multi-account session, which reads as a logout. Stashing the recipients and
  // doing a client-side router.push keeps the session and the active account
  // intact; the main route consumes the pending compose and opens the composer
  // (see consumePendingMailto in page.tsx).
  const openComposeInApp = useCallback((recipients: string[], field: "to" | "cc" | "bcc") => {
    savePendingMailto({
      to: field === "to" ? recipients : [],
      cc: field === "cc" ? recipients : [],
      bcc: field === "bcc" ? recipients : [],
      subject: "",
      body: "",
      inApp: true,
    });
    router.push("/");
  }, [router]);

  const handleComposeGroupFromSidebar = useCallback((groupId: string, field: "to" | "cc" | "bcc") => {
    // Hand the composer a single group chip (RFC 5322 group syntax survives
    // the string hand-off) instead of one entry per member - the chip expands
    // into the members when the message is sent. Dedupe by email,
    // case-insensitively; members without an email are skipped.
    const members = useContactStore.getState().getGroupRecipients(groupId);
    if (members.length === 0) {
      toast.error(t("groups.no_member_emails"));
      return;
    }
    const group = useContactStore.getState().contacts.find((c) => c.id === groupId);
    const chip: Recipient = {
      name: (group && getContactDisplayName(group)) || "Group",
      email: "",
      group: { members },
    };
    openComposeInApp([formatRecipientEntry(chip)], field);
  }, [t, openComposeInApp]);

  const handleComposeDirectory = useCallback((entries: DirectoryEntry[]) => {
    if (entries.length === 0) return;
    openComposeInApp(entries.map((e) => formatRecipient(e.name !== e.email ? e.name : "", e.email)), "to");
  }, [openComposeInApp]);

  const handleAddDirectoryEntryToContacts = useCallback((entry: DirectoryEntry) => {
    setCreatePrefill({ email: entry.email, name: entry.name !== entry.email ? entry.name : undefined });
    setSelectedContact(null);
    setDefaultBookIdForCreate(undefined);
    setActiveCategory("all");
    setView("create");
  }, [setSelectedContact, setActiveCategory, setCreatePrefill, setDefaultBookIdForCreate, setView]);

  const handleComposeContact = useCallback((contact: ContactCard) => {
    const email = getContactPrimaryEmail(contact).trim();
    if (!email) return;
    openComposeInApp([formatRecipient(getContactDisplayName(contact), email)], "to");
  }, [openComposeInApp]);

  const deleteGroupById = useCallback(async (groupId: string, at: string) => {
    if (!(await confirmDeleteGroup(groupId, at))) return;

    try {
      await deleteGroup(jmapClient, groupId);
      toast.success(t("groups.deleted"));
    } catch (error) {
      console.error('Failed to delete group:', error);
      toast.error(t("toast.error_delete"));
      return;
    }
    const inList = (category: ContactCategory) => typeof category === "object" && "groupId" in category && category.groupId === groupId;
    setActiveCategory((category) => (inList(category) ? "all" : category));
    if (selectedGroupIdRef.current !== groupId) return;
    if (viewRef.current === "group-edit" || viewRef.current === "group-detail") {
      discard();
      setView("list");
    }
    setSelectedGroupId(null);
  }, [confirmDeleteGroup, deleteGroup, jmapClient, t, discard, viewRef, setActiveCategory, setSelectedGroupId, setView]);
  const handleDeleteGroupFromSidebar = useCallback(
    (groupId: string) => deleteGroupById(groupId, groupRowPlace(groupId)),
    [deleteGroupById],
  );

  const handleDeleteGroup = async () => {
    if (selectedGroup) await deleteGroupById(selectedGroup.id, groupPlace(selectedGroup.id));
  };

  const handleExportGroup = useCallback(async (groupId: string) => {
    const { contacts: cards, getGroupMembers } = useContactStore.getState();
    const group = cards.find((c) => c.id === groupId);
    if (group && await exportGroup(group, getGroupMembers(groupId))) toast.success(t("groups.exported"));
  }, [t]);

  const handleSaveGroup = useCallback(async (name: string, memberIds: string[]) => {
    // A group holds listed cards of one login only; the form shows why it refuses.
    const sayWhy = (error: unknown): never => {
      if (error instanceof Error && error.name === 'MixedGroupAccountsError') throw new Error(tRouting("group_members_one_account"));
      if (error instanceof Error && error.name === 'GroupMemberGoneError') throw new Error(tRouting("group_member_gone"));
      throw error;
    };
    const saved = saveStarted();
    if (view === "group-edit" && selectedGroup) {
      await updateGroup(jmapClient, selectedGroup.id, name);
      // Use resolved member contact IDs for diff, not raw urn:uuid: keys
      const currentIds = selectedGroupMembers.map(m => m.id);
      const toAdd = memberIds.filter(id => !currentIds.includes(id));
      const toRemove = currentIds.filter(id => !memberIds.includes(id));
      if (toAdd.length > 0) await addMembersToGroup(jmapClient, selectedGroup.id, toAdd).catch(sayWhy);
      if (toRemove.length > 0) await removeMembersFromGroup(jmapClient, selectedGroup.id, toRemove);
      toast.success(t("groups.updated"));
      if (saved()) setView("group-detail");
    } else {
      // With several logins listed, a group without members goes to the
      // active one; one with members goes to theirs.
      const login = multiAccountEnabled ? useAuthStore.getState().activeAccountId ?? undefined : undefined;
      await createGroup(jmapClient, name, memberIds, login).catch(sayWhy);
      toast.success(t("groups.created"));
      if (!saved()) return;
      clearSelection();
      setView("list");
    }
  }, [saveStarted, view, selectedGroup, selectedGroupMembers, jmapClient, createGroup, updateGroup, addMembersToGroup, removeMembersFromGroup, clearSelection, t, tRouting, multiAccountEnabled, setView]);

  const handleRemoveGroupMember = async (memberId: string) => {
    if (!selectedGroup) return;
    try {
      await removeMembersFromGroup(
        jmapClient,
        selectedGroup.id,
        [memberId]
      );
      toast.success(t("groups.updated"));
    } catch (error) {
      console.error('Failed to remove group member:', error);
      toast.error(t("toast.error_update"));
    }
  };

  const handleBulkDelete = async () => {
    if (selectedContactIds.size === 0) return;

    const ids = Array.from(selectedContactIds);
    if (!(await confirmDeleteContacts(ids, selectionPlace(ids)))) return;

    try {
      const openId = useContactStore.getState().selectedContactId;
      if (!(await bulkDeleteContacts(jmapClient, ids))) return;
      toast.success(t("bulk.deleted", { count: ids.length }));
      if (!openId || ids.includes(openId)) leaveDeletedContacts(ids);
    } catch (error) {
      console.error('Failed to bulk delete contacts:', error);
      toast.error(t("toast.error_delete"));
    }
  };

  const handleBulkAddToGroup = () => {
    if (selectedContactIds.size === 0) return;
    if (groups.length === 0) {
      handleCreateGroupFromSelection();
      return;
    }
    setView("bulk-add-to-group");
  };

  /** One new message to everyone ticked, in To (pim-p3-7). */
  const handleBulkCompose = () => {
    const recipients = selectionRecipients(contacts.filter((c) => selectedContactIds.has(c.id)));
    if (recipients.length === 0) {
      toast.error(tPc("no_addresses"));
      return;
    }
    openComposeInApp(recipients, "to");
  };

  const handleBulkExport = async () => {
    const toExport = contacts.filter(c => selectedContactIds.has(c.id));
    if (toExport.length > 0 && await exportContacts(toExport)) {
      toast.success(t("export.success", { count: toExport.length }));
      clearSelection();
    }
  };

  // File > New contact in the desktop app's menus, from any app.
  useAppCommands({ "new-contact": () => guard(handleCreateNew)(), "import-contacts": () => setShowImportDialog(true) }, contactsEnabled);

  // The command palette's Contacts group (Ctrl/⌘+K).
  useRegisterCommands(tSidebar("contacts"), [
    { id: "new-contact", label: t("create_new"), icon: UserPlus, run: () => guard(handleCreateNew)() },
    { id: "import", label: t("import.title"), icon: Upload, run: () => setShowImportDialog(true) },
    { id: "find-duplicates", label: tMerge("find_duplicates"), icon: Merge, run: () => guard(() => setView("duplicates"))() },
    { id: "new-group", label: t("groups.create"), icon: UsersPlus, run: () => guard(handleCreateGroup)() },
    // Once the palette is gone: it gives the focus back as it closes, which would take it from the name field.
    { id: "new-address-book", label: t("address_books.create"), icon: Book, run: () => { setTimeout(startCreateAddressBook, 0); }, when: () => !!client },
  ], contactsEnabled);

  const handleBulkAddToGroupConfirm = async (groupId: string) => {
    try {
      await bulkAddToGroup(
        jmapClient,
        groupId,
        Array.from(selectedContactIds)
      );
      toast.success(t("bulk.added_to_group"));
      setView("list");
    } catch (error) {
      console.error('Failed to add contacts to group:', error);
      toast.error(t("toast.error_update"));
    }
  };

  // Until the session is restored: the page skeleton the server drew.
  return { handleCreateGroup, handleCreateGroupFromSelection, handleEditGroup, handleEditGroupFromSidebar, openComposeInApp, handleComposeGroupFromSidebar, handleComposeDirectory, handleAddDirectoryEntryToContacts, handleComposeContact, handleDeleteGroupFromSidebar, handleDeleteGroup, handleExportGroup, handleSaveGroup, handleRemoveGroupMember, handleBulkDelete, handleBulkAddToGroup, handleBulkCompose, handleBulkExport, handleBulkAddToGroupConfirm };
}

export type ContactsGroupActions = ReturnType<typeof useContactsGroupActions>;
