"use client";

import { useLayoutEffect } from "react";
import { create } from "zustand";
import type { ContactCreatePrefill, ContactFormDraft } from "@/components/contacts/contact-form";
import type { ContactGroupFormDraft } from "@/components/contacts/contact-group-form";
import { goInApp } from "@/lib/plugin-sandbox/page-navigation";
import { appPath } from "@/lib/deep-links";
import { withLogin } from "@/lib/switch-to-login";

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

/**
 * Hands a discarded form back to Contacts, going there, and to its login, when another one
 * is on screen. `unreachable` when that login can't be reached: nothing was handed over then.
 */
export function returnToContacts(next: ContactsReturn, unreachable: () => void): void {
  withLogin(next.login, () => {
    useContactsReturnStore.setState({ waiting: next });
    if (onScreen === 0) goInApp("/contacts", appPath("/contacts"));
  }, unreachable);
}
