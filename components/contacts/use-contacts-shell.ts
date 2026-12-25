"use client";

import { useLiteLinkSegments } from "@/hooks/use-lite-link-segments";
import { useCollectionNames } from "@/hooks/use-collection-names";
import { useTranslations, useLocale } from "next-intl";
import { useSkeletonLabels } from "@/components/boot-skeleton/use-skeleton-labels";
import { useStrictestDevices } from "@/hooks/use-device-policy";
import { useContactExportBusy } from "@/components/contacts/contact-export";
import { useDocumentTitle } from "@/hooks/use-document-title";
import { useDesktopWindowName } from "@/lib/desktop/window-name";
import { usePolicyStore } from "@/stores/policy-store";
import { useAuthStore } from "@/stores/auth-store";
import { useSidebarApps } from "@/hooks/use-sidebar-apps";
import { useEmailStore } from "@/stores/email-store";
import { useContactStore } from "@/stores/contact-store";
import { useState, useEffect, useRef, useCallback } from "react";
import type { ContactCategory } from "@/components/contacts/contacts-sidebar";
import type { ContactCreatePrefill } from "@/components/contacts/contact-form";
import type { ContactCard, AddressBook } from "@/lib/jmap/types";
import { isAppShortcutBlocked } from "@/lib/keyboard";
import { directoryKey } from "@/components/contacts/directory-browser";
import { useDirectoryProfiles } from "@/hooks/use-directory-profiles";
import { useSettingsStore } from "@/stores/settings-store";
import { useConfirmDialog } from "@/hooks/use-confirm-dialog";
import { useIsMobile, useIsFullDesktop } from "@/hooks/use-media-query";
import { usePrintListener, usePrinting } from "@/components/print/print-root";
import { usePrintStore } from "@/stores/print-store";
import { useIsEmbedded } from "@/hooks/use-is-embedded";
import { useOwnsKeyboard } from "@/hooks/use-pane-context";
import { useMountainViewShell } from "@/hooks/use-mountain-view-shell";
import { useRouter } from "@/i18n/navigation";
import { useSearchParams } from "next/navigation";

type View =
  | "list"
  | "detail"
  | "create"
  | "edit"
  | "group-detail"
  | "group-create"
  | "group-edit"
  | "bulk-add-to-group"
  | "directory-detail"
  | "duplicates";

export interface ContactsAppProps {
  /** Path segments after `/contacts` (`['<contactId>', 'edit']`). */
  linkSegments?: string[];
}

/** The page's translations, stores, layout and the state of its panes and dialogs. */
export function useContactsShell({ linkSegments: routeSegments }: ContactsAppProps) {
  // Static Lite build: the route params are empty, read the link from the URL.
  const linkSegments = useLiteLinkSegments('contacts', routeSegments);
  const shownName = useCollectionNames();
  const t = useTranslations("contacts");
  const tImport = useTranslations("ux_p2_pim_cm");
  const skeleton = useSkeletonLabels();
  // Organisation > Devices > No printing: no Print buttons (Ctrl+P prints a note).
  const printOff = useStrictestDevices().noPrint;
  const tSidebar = useTranslations("sidebar");
  const tUxContact = useTranslations("ux_pim_contact");
  const tCommon = useTranslations("common");
  const tShell = useTranslations("shell");
  const tMerge = useTranslations("ux_pim_cimport");
  const tPc = useTranslations("ux_p3_pim_pc");
  const tMenu = useTranslations("menuAudit");
  const tRouting = useTranslations("account_routing");
  const exportBusy = useContactExportBusy();
  useDocumentTitle(tSidebar("contacts"));
  useDesktopWindowName(tSidebar("contacts"), { withAccount: true });
  const contactsEnabled = usePolicyStore((s) => s.isFeatureEnabled('contactsEnabled'));
  const { client, isAuthenticated, logout } = useAuthStore();
  const { showAppsModal, inlineApp, handleManageApps, handleInlineApp, closeInlineApp, closeAppsModal } = useSidebarApps();
  const { quota, isPushConnected } = useEmailStore();
  const {
    contacts,
    addressBooks,
    selectedContactId,
    searchQuery,
    supportsSync,
    contactsLoaded,
    selectedContactIds,
    setSelectedContact,
    setSearchQuery,
    fetchContacts,
    createContact,
    updateContact,
    fetchContactFromServer,
    deleteContact,
    addLocalContact,
    updateLocalContact,
    deleteLocalContact,
    getGroupMembers,
    getGroupAddressMembers,
    createGroup,
    updateGroup,
    addMembersToGroup,
    removeMembersFromGroup,
    deleteGroup,
    toggleContactSelection,
    selectRangeContacts,
    selectAllContacts,
    clearSelection,
    bulkDeleteContacts,
    bulkAddToGroup,
    moveContactToAddressBook,
    createAddressBook,
    renameAddressBook,
    removeAddressBook,
    shareAddressBook,
    setDefaultAddressBook,
    renameKeyword,
    importContacts,
    mergeContacts,
    undoMergeContacts,
  } = useContactStore();

  const [view, setView] = useState<View>("list");
  const [activeCategory, setActiveCategory] = useState<ContactCategory>("all");
  const [showImportDialog, setShowImportDialog] = useState(false);
  // "Merge…" (two or more cards) and "Merge with…" (one card, the other picked in the dialog).
  const [mergeCards, setMergeCards] = useState<ContactCard[] | null>(null);
  const [mergePickFor, setMergePickFor] = useState<ContactCard | null>(null);
  const [renamingAddressBook, setRenamingAddressBook] = useState<AddressBook | null>(null);
  const [creatingAddressBook, setCreatingAddressBook] = useState(false);
  const [sharingAddressBookId, setSharingAddressBookId] = useState<string | null>(null);
  const [defaultBookIdForCreate, setDefaultBookIdForCreate] = useState<string | undefined>(undefined);
  const [createPrefill, setCreatePrefill] = useState<ContactCreatePrefill | undefined>(undefined);
  const [returnToEmail, setReturnToEmail] = useState(false);
  const [renamingKeyword, setRenamingKeyword] = useState<string | null>(null);
  // "Move to…": the contacts waiting for an address book to be picked.
  const [movingContactIds, setMovingContactIds] = useState<string[] | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  // Who a new group starts with: the selection when it came from "Add to group".
  const [newGroupMemberIds, setNewGroupMemberIds] = useState<string[]>([]);
  const [directorySelection, setDirectorySelection] = useState<Set<string>>(() => new Set());
  // Escape clears the directory's ticks, as it does the contacts' (the pane says so).
  const hasDirectorySelection = directorySelection.size > 0;
  const ownsKeyboard = useOwnsKeyboard();
  useEffect(() => {
    if (!hasDirectorySelection || !ownsKeyboard) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || isAppShortcutBlocked(e)) return;
      e.preventDefault();
      setDirectorySelection(new Set());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hasDirectorySelection, ownsKeyboard]);
  const [openDirectoryKey, setOpenDirectoryKey] = useState<string | null>(null);
  const directoryPrincipals = useContactStore((s) => s.directoryPrincipals);
  const [department, setDepartment] = useState("");
  const selectedPrincipal = directoryPrincipals.find(e => directoryKey(e) === openDirectoryKey);
  const profiles = useDirectoryProfiles(selectedPrincipal ? directoryPrincipals : null);
  const directoryStatus = useContactStore((s) => s.directoryStatus);
  const showContactsDirectory = useSettingsStore((s) => s.showContactsDirectory);
  // Hidden when the user turned it off, and when the server refuses to list
  // its directory (Stalwart 1.0 for normal users): there's nothing to browse.
  const showDirectory = !!client?.supportsPrincipals() && showContactsDirectory && directoryStatus !== "forbidden";
  const hasFetched = useRef(false);
  const { dialogProps: confirmDialogProps, confirm: confirmDialog } = useConfirmDialog();
  const isMobile = useIsMobile();
  // Below the full desktop the sidebar opens over the page.
  const isFullDesktop = useIsFullDesktop();
  const locale = useLocale();
  usePrintListener();
  const printing = usePrinting();
  const printTarget = usePrintStore((s) => s.target);
  const isEmbedded = useIsEmbedded();
  // Mountain View's desktop chrome: its top bar in place of the left rail.
  const mvShell = useMountainViewShell(isEmbedded);
  const router = useRouter();
  const searchParams = useSearchParams();
  // One-shot intent flag: only consume the URL params on the first render that
  // has them. After applying, we strip the query so a later refresh or
  // re-mount doesn't re-trigger the navigation.
  const intentAppliedRef = useRef(false);
  // Narrow pane (Pro split or small window): the categories sidebar collapses
  // into a burger-toggled overlay.
  const isNarrow = !isFullDesktop;
  const [narrowSidebarOpen, setNarrowSidebarOpen] = useState(false);
  const closeNarrowSidebar = useCallback(() => setNarrowSidebarOpen(false), []);
  useEffect(() => { if (!isNarrow) setNarrowSidebarOpen(false); }, [isNarrow]);
  // A new view (a form, a group, a contact) replaces whatever the drawer was for.
  useEffect(() => { setNarrowSidebarOpen(false); }, [view]);
  // R5: an editor with unsaved changes asks before anything replaces it.
  return { linkSegments, shownName, t, tImport, skeleton, printOff, tSidebar, tUxContact, tCommon, tShell, tMerge, tPc, tMenu, tRouting, exportBusy, contactsEnabled, client, isAuthenticated, logout, showAppsModal, inlineApp, handleManageApps, handleInlineApp, closeInlineApp, closeAppsModal, quota, isPushConnected, contacts, addressBooks, selectedContactId, searchQuery, supportsSync, contactsLoaded, selectedContactIds, setSelectedContact, setSearchQuery, fetchContacts, createContact, updateContact, fetchContactFromServer, deleteContact, addLocalContact, updateLocalContact, deleteLocalContact, getGroupMembers, getGroupAddressMembers, createGroup, updateGroup, addMembersToGroup, removeMembersFromGroup, deleteGroup, toggleContactSelection, selectRangeContacts, selectAllContacts, clearSelection, bulkDeleteContacts, bulkAddToGroup, moveContactToAddressBook, createAddressBook, renameAddressBook, removeAddressBook, shareAddressBook, setDefaultAddressBook, renameKeyword, importContacts, mergeContacts, undoMergeContacts, view, setView, activeCategory, setActiveCategory, showImportDialog, setShowImportDialog, mergeCards, setMergeCards, mergePickFor, setMergePickFor, renamingAddressBook, setRenamingAddressBook, creatingAddressBook, setCreatingAddressBook, sharingAddressBookId, setSharingAddressBookId, defaultBookIdForCreate, setDefaultBookIdForCreate, createPrefill, setCreatePrefill, returnToEmail, setReturnToEmail, renamingKeyword, setRenamingKeyword, movingContactIds, setMovingContactIds, selectedGroupId, setSelectedGroupId, newGroupMemberIds, setNewGroupMemberIds, directorySelection, setDirectorySelection, hasDirectorySelection, openDirectoryKey, setOpenDirectoryKey, directoryPrincipals, department, setDepartment, selectedPrincipal, profiles, directoryStatus, showContactsDirectory, showDirectory, hasFetched, confirmDialogProps, confirmDialog, isMobile, isFullDesktop, locale, printing, printTarget, isEmbedded, mvShell, router, searchParams, intentAppliedRef, isNarrow, narrowSidebarOpen, setNarrowSidebarOpen, closeNarrowSidebar };
}

export type ContactsShell = ReturnType<typeof useContactsShell>;
