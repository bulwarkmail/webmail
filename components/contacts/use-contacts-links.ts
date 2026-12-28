"use client";

import { usePaneWidth } from "@/hooks/use-pane-width";
import { useAuthGate } from "@/hooks/use-auth-gate";
import { useProMultiAccountContacts } from "@/hooks/use-pro-multi-account-contacts";
import { useEffect, useRef } from "react";
import { type ContactDeepLink, parseContactsPath, appPath, buildContactsPath } from "@/lib/deep-links";
import { consumePendingDeepLinkEntry, subscribePendingDeepLink } from "@/lib/deep-link-handoff";
import { useProInterfaceActive } from "@/components/pro/pro-interface-redirect";
import { useHandoffFiles } from "@/hooks/use-handoff-files";
import { useIsFocusedProTab } from "@/hooks/use-pane-context";
import { useDeepLinkUrl } from "@/hooks/use-deep-link-url";
import { useRefreshGesture } from "@/hooks/use-refresh-gesture";
import { useContactStore } from "@/stores/contact-store";
import type { ContactsShell } from "./use-contacts-shell";
import type { ContactsEditorGuard } from "./use-contacts-editor-guard";

/** Pane widths, loading, deep links in and out, a .vcf opened from the system, and refresh. */
export function useContactsLinks(shell: ContactsShell, { discard }: ContactsEditorGuard) {
  const { client, contactsLoaded, fetchContacts, hasFetched, intentAppliedRef, isAuthenticated, isEmbedded, linkSegments, searchParams, selectedContactId, setCreatePrefill, setReturnToEmail, setSelectedContact, setView, supportsSync, view } = shell;
  const sidebarPane = usePaneWidth("contacts-sidebar-width", { initial: 256, min: 180, max: 400 });

  // Panel resize state - contact list
  const listPane = usePaneWidth("contacts-list-width", { initial: 384, min: 220, max: 500 });

  useAuthGate();

  // Pro shell only: aggregate contacts and address books from every
  // connected account so the sidebar lists them all. The hook is a no-op
  // outside the embedded shell.
  const { enabled: multiAccountEnabled, accountClients } = useProMultiAccountContacts();

  useEffect(() => {
    if (isEmbedded) return;
    if (client && supportsSync && !hasFetched.current) {
      hasFetched.current = true;
      // Those of the sign-in will do when it was just now, or is still loading them.
      void fetchContacts(client, { unlessJustLoaded: true });
    }
  }, [client, supportsSync, fetchContacts, isEmbedded, hasFetched]);

  // Apply the deep link once (#733): `/contacts/<id>[/edit]` and `/contacts/new`,
  // plus the older one-shot query form the mobile recipient popover emits
  // (`?contactId=`, `?addEmail=`). `from=email` flips the mobile back button to
  // `router.back()`. After this the URL is an output of the view, not an input.
  // The applier is held in a ref so the live-delivery subscription below (Pro
  // shell) always calls the copy closing over the current setters.
  const applyContactsDeepLink = (link: ContactDeepLink) => {
    discard();
    if (link.fromEmail) setReturnToEmail(true);
    if (link.kind === 'contact') {
      setSelectedContact(link.id);
      setView(link.edit ? 'edit' : 'detail');
    } else {
      setCreatePrefill({ email: link.email, name: link.name });
      setSelectedContact(null);
      setView('create');
    }
  };
  const applyContactsDeepLinkRef = useRef(applyContactsDeepLink);
  applyContactsDeepLinkRef.current = applyContactsDeepLink;

  useEffect(() => {
    if (intentAppliedRef.current) return;
    const entry = linkSegments ? { segments: linkSegments } : consumePendingDeepLinkEntry('contacts');
    const segments = entry?.segments ?? [];
    const link = parseContactsPath(
      segments,
      new URLSearchParams(entry?.search ?? searchParams.toString()),
    );
    intentAppliedRef.current = true;
    if (!link) return;
    applyContactsDeepLinkRef.current(link);
  }, [searchParams, linkSegments, setSelectedContact, intentAppliedRef]);

  // Pro shell only: this surface stays mounted for the whole session, so links
  // arriving after mount are delivered live instead of being parked forever.
  // Embedded-only: during a cold-load redirect the standard instance renders
  // briefly and must not steal the link parked for the Pro one.
  useEffect(() => {
    if (!isEmbedded) return;
    return subscribePendingDeepLink('contacts', (segments, search) => {
      const link = parseContactsPath(segments, new URLSearchParams(search ?? window.location.search));
      if (link) applyContactsDeepLinkRef.current(link);
    });
  }, [isEmbedded]);

  // The permalink for the contact on screen. In the Pro shell only the
  // focused tab writes the address bar; the standard instance that renders
  // while Pro takes over a route stays silent.
  const proInterfaceActive = useProInterfaceActive();
  // A .vcf opened from the OS (lib/launch-handoff.ts). It waits for the
  // contacts, or everything would look new to the duplicate check. The
  // standard page that renders while the Pro shell takes over leaves it for
  // the Pro one.
  const launchedFile = useHandoffFiles(
    "contacts",
    isAuthenticated && !!client && (contactsLoaded || !supportsSync) && (isEmbedded || !proInterfaceActive),
  );
  const isFocusedProTab = useIsFocusedProTab();
  const contactsLinkPath = appPath(buildContactsPath({
    contactId: view === 'detail' || view === 'edit' ? selectedContactId : null,
    editing: view === 'edit',
  }));
  useDeepLinkUrl(
    isEmbedded
      ? (isFocusedProTab ? contactsLinkPath : null)
      : proInterfaceActive ? null : contactsLinkPath,
  );

  // Intercept browser refresh gestures (F5, Ctrl/Cmd+R, pull-to-refresh)
  // and refresh contacts via JMAP instead of reloading the page.
  const { indicator: refreshIndicator } = useRefreshGesture({
    enabled: isAuthenticated && !!client && supportsSync,
    onRefresh: async () => {
      if (!client) return;
      if (multiAccountEnabled && accountClients.length > 0) {
        const { fetchAllAccountsContacts, fetchAllAccountsAddressBooks } = useContactStore.getState();
        await Promise.all([
          fetchAllAccountsAddressBooks(accountClients),
          fetchAllAccountsContacts(accountClients, { changed: true }),
        ]);
        return;
      }
      await fetchContacts(client, { changed: true });
    },
  });
  return { sidebarPane, listPane, multiAccountEnabled, accountClients, applyContactsDeepLink, applyContactsDeepLinkRef, proInterfaceActive, launchedFile, isFocusedProTab, contactsLinkPath, refreshIndicator };
}

export type ContactsLinks = ReturnType<typeof useContactsLinks>;
