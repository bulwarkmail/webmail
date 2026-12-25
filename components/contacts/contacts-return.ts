"use client";

import { useLayoutEffect } from "react";
import { create } from "zustand";
import type { ContactCreatePrefill, ContactFormDraft } from "@/components/contacts/contact-form";
import type { ContactGroupFormDraft } from "@/components/contacts/contact-group-form";
import { goInApp } from "@/lib/plugin-sandbox/page-navigation";
import { appPath } from "@/lib/deep-links";
import { debug } from "@/lib/debug";
import { useAuthStore } from "@/stores/auth-store";

/** A form with unsaved input: what it was opened on, and what it holds. */
export type ContactsDraft =
  | { kind: "contact"; contactId: string | null; prefill?: ContactCreatePrefill; bookId?: string; form: ContactFormDraft }
  | { kind: "group"; groupId: string | null; memberIds: string[]; form: ContactGroupFormDraft };

export interface ContactsReturn {
  /** The login the ids in it belong to; null where every login's contacts are listed. */
  login: string | null;
  draft: ContactsDraft;
}

/** Waits here until Contacts is on screen as that login. In memory only: it may hold a picked photo. */
export const useContactsReturnStore = create<{ waiting: ContactsReturn | null }>(() => ({ waiting: null }));

let onScreen = 0;

/** Says that this Contacts is the one on screen. */
export function useContactsOnScreen(inFront: boolean): void {
  useLayoutEffect(() => {
    if (!inFront) return;
    onScreen++;
    return () => { onScreen--; };
  }, [inFront]);
}

/** Hands a discarded form back to Contacts, going there, and to its login, when another one is on screen. */
export function returnToContacts(next: ContactsReturn): void {
  useContactsReturnStore.setState({ waiting: next });
  const auth = useAuthStore.getState();
  if (next.login && auth.activeAccountId !== next.login) {
    auth.switchAccount(next.login).catch((error: unknown) => {
      useContactsReturnStore.setState({ waiting: null });
      debug.error("Failed to switch back to the contact's account:", error);
    });
  }
  if (onScreen > 0) return;
  goInApp("/contacts", appPath("/contacts"));
}
