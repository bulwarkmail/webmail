"use client";

import { useEffect, useRef } from "react";
import { useAuthStore } from "@/stores/auth-store";
import { useContactStore } from "@/stores/contact-store";
import { useContactsOnScreen, useContactsReturnStore } from "./contacts-return";
import type { ContactsShell } from "./use-contacts-shell";
import type { ContactsEditorGuard } from "./use-contacts-editor-guard";
import type { ContactsLinks } from "./use-contacts-links";

/** Opens a discarded form again after Undo, and closes the forms of a login that is left. */
export function useContactsReturn(shell: ContactsShell, editorGuard: ContactsEditorGuard, links: ContactsLinks) {
  const { closeInlineApp, client, contactsEnabled, contactsLoaded, isAuthenticated, isEmbedded, setActiveCategory, setCreatePrefill, setDefaultBookIdForCreate, setNewGroupMemberIds, setSelectedContact, setSelectedGroupId, setView, supportsSync, viewRef } = shell;
  const { discard, restoreDraft } = editorGuard;
  const { isFocusedProTab, proInterfaceActive } = links;
  const activeAccountId = useAuthStore((s) => s.activeAccountId);

  // The same ids name other contacts in another login. The Pro shell lists every
  // login's contacts together, so a form there stays.
  const formsLoginRef = useRef(activeAccountId);
  useEffect(() => {
    const before = formsLoginRef.current;
    formsLoginRef.current = activeAccountId;
    if (isEmbedded || !before || before === activeAccountId) return;
    if (["create", "edit", "group-create", "group-edit"].includes(viewRef.current)) {
      discard();
      setView("list");
    }
  }, [activeAccountId, isEmbedded, discard, setView, viewRef]);

  useContactsOnScreen(isEmbedded ? isFocusedProTab : !proInterfaceActive);
  const waiting = useContactsReturnStore((s) => s.waiting);
  const ready = isAuthenticated && contactsEnabled && !!client && (contactsLoaded || !supportsSync) && (isEmbedded || !proInterfaceActive);
  useEffect(() => {
    if (!waiting || !ready) return;
    if (waiting.login && waiting.login !== activeAccountId) return;
    useContactsReturnStore.setState({ waiting: null });
    const { draft } = waiting;
    const { contacts } = useContactStore.getState();
    const exists = (id: string | null) => !!id && contacts.some((c) => c.id === id);
    closeInlineApp();
    restoreDraft(draft);
    // One deleted meanwhile comes back as a new one, with what was typed.
    if (draft.kind === "contact") {
      const editing = exists(draft.contactId);
      setActiveCategory((category) => (category === "directory" ? "all" : category));
      setSelectedContact(editing ? draft.contactId : null);
      setCreatePrefill(draft.prefill);
      setDefaultBookIdForCreate(draft.bookId);
      setView(editing ? "edit" : "create");
    } else {
      const editing = exists(draft.groupId);
      setActiveCategory((category) => (editing && draft.groupId ? { groupId: draft.groupId } : category === "directory" ? "all" : category));
      setSelectedGroupId(editing ? draft.groupId : null);
      setNewGroupMemberIds(draft.memberIds);
      setView(editing ? "group-edit" : "group-create");
    }
  }, [waiting, ready, activeAccountId, closeInlineApp, restoreDraft, setActiveCategory, setCreatePrefill, setDefaultBookIdForCreate, setNewGroupMemberIds, setSelectedContact, setSelectedGroupId, setView]);
}
