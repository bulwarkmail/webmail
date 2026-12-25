"use client";

import { AppMain, SkipLink } from "@/components/layout/app-landmarks";
import { Suspense } from "react";
import { ArrowLeft, Plus, Upload, Printer, Merge, UsersPlus, Lock, Mail, FolderInput, Download, Trash2 } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { ContextMenuItem } from "@/components/ui/context-menu";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ContactList } from "@/components/contacts/contact-list";

import { ContactsSidebar } from "@/components/contacts/contacts-sidebar";
import { ContactImportDialog } from "@/components/contacts/contact-import-dialog";
import { ContactMergeDialog } from "@/components/contacts/contact-merge-dialog";

import { filterContacts, groupContactsByLetter, sortContacts } from "@/lib/contacts/contact-list-order";
import { ownerKey } from "@/lib/contacts/merge";
import { AddressBookPickerDialog } from "@/components/contacts/address-book-picker-dialog";
import { captureVisibleAnchorRect } from "@/components/ui/anchored-popover";
import { DirectoryBrowser, directoryKey, filterDirectory } from "@/components/contacts/directory-browser";

import { PromptDialog } from "@/components/ui/prompt-dialog";

import { SelectionBar, type SelectionAction } from "@/components/ui/selection-pane";
import { PluginActions } from "@/components/plugins/plugin-actions";
import { AppTopBannerSlot } from "@/components/plugins/app-top-banner-slot";
import { AppSidePanelPhoneButton } from "@/components/plugins/app-side-panel";
import { getContactDisplayName, getContactPrimaryEmail } from "@/stores/contact-store";
import { useSettingsStore } from "@/stores/settings-store";
import { toast } from "@/stores/toast-store";
import { cn } from "@/lib/cn";
import { NavigationRail } from "@/components/layout/navigation-rail";
import { SidebarAppsModal } from "@/components/layout/sidebar-apps-modal";
import { InlineAppView } from "@/components/layout/inline-app-view";
import { ResizeHandle } from "@/components/layout/resize-handle";
import { EdgeDrawer } from "@/components/layout/edge-drawer";
import type { ContactCard, AddressBook, AddressBookRights } from "@/lib/jmap/types";
import { ShareCollectionDialog } from "@/components/settings/share-collection-dialog";
import { ContactsSkeleton, ContactsSkeletonBody } from "@/components/boot-skeleton/contacts-skeleton";
import { useSkeletonLabels } from "@/components/boot-skeleton/use-skeleton-labels";
import { MvTopBar } from "@/components/layout/mv-top-bar";
import { requestPrint } from "@/stores/print-store";
import { resolveContactsPrint } from "@/components/contacts/contact-print";
import { ContactGroupPrintSheet, ContactListPrint, ContactPrintSheet, DirectoryEntryPrintSheet, DirectoryListPrint } from "@/components/contacts/contact-print-views";
import { useContactsPage } from "./use-contacts-page";
import { ContactsRightPanel } from "./contacts-right-panel";
import type { ContactsAppProps } from "./use-contacts-shell";

function ContactsAppContent(props: ContactsAppProps = {}) {
  const page = useContactsPage(props);
  const { activeCategory, addressBooks, clearSelection, client, closeAppsModal, closeInlineApp, closeNarrowSidebar, confirmDialog, confirmDialogProps, contacts, contactsEnabled, contactsLoaded, createPrefill, creatingAddressBook, defaultBookIdForCreate, department, directoryPrincipals, directorySelection, exportBusy, fetchContactFromServer, getGroupAddressMembers, getGroupMembers, handleInlineApp, handleManageApps, inlineApp, isAuthenticated, isEmbedded, isMobile, isNarrow, isPushConnected, locale, logout, mergeCards, mergePickFor, movingContactIds, mvShell, narrowSidebarOpen, newGroupMemberIds, openDirectoryKey, printOff, printTarget, printing, profiles, quota, removeAddressBook, renameAddressBook, renameKeyword, renamingAddressBook, renamingKeyword, returnToEmail, searchQuery, selectAllContacts, selectRangeContacts, selectedContactId, selectedContactIds, selectedPrincipal, setActiveCategory, setCreatePrefill, setCreatingAddressBook, setDefaultAddressBook, setDefaultBookIdForCreate, setDepartment, setDirectorySelection, setMergeCards, setMergePickFor, setMovingContactIds, setNarrowSidebarOpen, setOpenDirectoryKey, setRenamingAddressBook, setRenamingKeyword, setReturnToEmail, setSearchQuery, setSelectedContact, setSharingAddressBookId, setShowImportDialog, setView, shareAddressBook, sharingAddressBookId, showAppsModal, showDirectory, showImportDialog, shownName, skeleton, supportsSync, t, tCommon, tMenu, tMerge, tShell, tSidebar, tUxContact, toggleContactSelection, view } = page.shell;
  const { fromDrawer, guard, routerBack, setEditorDirty } = page.editorGuard;
  const { accountClients, launchedFile, listPane, multiAccountEnabled, refreshIndicator, sidebarPane } = page.links;
  const { allKeywords, allOrganizations, displayedContacts, groups, individuals, selectedContact, selectedGroup, selectedGroupMembers, sidePanel, sidePanelTitle } = page.data;
  const { canMoveContacts, handleCreateAddressBook, handleDeleteKeyword, handleDropContacts, handleDropContactsToCategory, handleImportContacts, handleImported, handleMoveContacts, handleSelectCategory, handleUpdateFromImport, isContactReadOnly, movingFromBookId, writableBooks } = page.categories;
  const { duplicateGroups, handleAddContactToGroup, handleBulkMerge, handleCancel, handleCopyToNew, handleCreateNew, handleDelete, handleDeleteContact, handleEdit, handleEditContact, handleMergeCards, handleRemoveRelated, handleSaveEdit, handleSaveNew, handleSelectContact, mergeable, openBookId, runMerge } = page.contactActions;
  const { handleAddDirectoryEntryToContacts, handleBulkAddToGroup, handleBulkAddToGroupConfirm, handleBulkCompose, handleBulkDelete, handleBulkExport, handleComposeContact, handleComposeDirectory, handleComposeGroupFromSidebar, handleCreateGroup, handleCreateGroupFromSelection, handleDeleteGroup, handleDeleteGroupFromSidebar, handleEditGroup, handleEditGroupFromSidebar, handleRemoveGroupMember, handleSaveGroup } = page.groupActions;
  if (!isAuthenticated) {
    return isEmbedded
      ? <ContactsSkeletonBody embedded />
      : <ContactsSkeleton label={skeleton.label} labels={skeleton.labels} />;
  }

  // The ticked contacts and what can be done with all of them: one list for the
  // side pane and, on a phone, the bar at the foot of the list.
  const chosenContacts = selectedContactIds.size > 0 ? contacts.filter((c) => selectedContactIds.has(c.id)) : [];
  const chosenAllReadOnly = chosenContacts.length > 0 && chosenContacts.every(isContactReadOnly);
  const contactSelectionPrimary: SelectionAction = {
    key: "send",
    label: t("context_menu.send_email"),
    icon: Mail,
    onClick: handleBulkCompose,
    disabled: !chosenContacts.some((c) => !!getContactPrimaryEmail(c).trim()),
    testId: "contact-selection-send",
  };
  const contactSelectionActions: SelectionAction[] = [
    { key: "group", label: tMenu("contacts_bulk_add_to_group"), icon: UsersPlus, onClick: guard(handleBulkAddToGroup), testId: "contact-selection-group" },
    ...(canMoveContacts && !chosenAllReadOnly ? [{ key: "move", label: t("address_books.move_title"), icon: FolderInput, onClick: () => handleMoveContacts(chosenContacts.map((c) => c.id)), testId: "contact-selection-move" }] : []),
    ...(mergeable(chosenContacts) ? [{ key: "merge", label: tMerge("merge_selected"), icon: Merge, onClick: handleBulkMerge, testId: "contact-selection-merge" }] : []),
    { key: "export", label: t("context_menu.export_vcard"), icon: Download, onClick: () => { void handleBulkExport(); }, busy: exportBusy, testId: "contact-selection-export" },
    ...(!chosenAllReadOnly ? [{ key: "delete", label: t("context_menu.delete"), icon: Trash2, onClick: () => { void handleBulkDelete(); }, destructive: true, shortcut: "Del", keyshortcuts: "Delete", testId: "contact-selection-delete" }] : []),
  ];
  const contactPluginContext = { contactIds: chosenContacts.map((c) => c.id) };
  // Ticked entries of the directory: read-only, so writing to them is all there is.
  const chosenDirectory = directorySelection.size > 0 ? directoryPrincipals.filter((e) => directorySelection.has(directoryKey(e))) : [];
  const directorySelectionPrimary: SelectionAction = {
    key: "send",
    label: t("directory.write_email"),
    icon: Mail,
    onClick: () => handleComposeDirectory(chosenDirectory),
    testId: "directory-selection-send",
  };
  const clearDirectorySelection = () => setDirectorySelection(new Set());

  if (!contactsEnabled) {
    return (
      <div className="flex h-dvh items-center justify-center bg-background p-6">
        <div className="max-w-lg text-center space-y-3">
          <Lock className="w-10 h-10 text-amber-600 dark:text-amber-400 mx-auto" />
          <p className="text-sm font-medium">{t("disabled_title")}</p>
          <p className="text-xs text-muted-foreground">{t("disabled_description")}</p>
        </div>
      </div>
    );
  }

  const showListPanel = !isMobile || view === "list";
  const showRightPanel = !isMobile || view !== "list";

  // The print copy (Ctrl+P or Print): the contact, group or directory entry
  // that is open, else the list as it is on screen.
  const printContent = printing ? resolveContactsPrint(printTarget, {
    directory: activeCategory === "directory",
    detailShown: showRightPanel,
    view,
    selectedContact,
    selectedGroup,
    openDirectoryEntry: directoryPrincipals.find((e) => directoryKey(e) === openDirectoryKey) ?? null,
  }) : null;
  const listTitle = activeCategory === "all" ? t("tabs.all")
    : activeCategory === "uncategorized" ? t("no_category")
      : activeCategory === "directory" ? t("directory.title")
        : "addressBookId" in activeCategory ? (() => { const book = addressBooks.find((b) => b.id === activeCategory.addressBookId); return book ? shownName.addressBook(book) : t("title"); })()
          : "keyword" in activeCategory ? activeCategory.keyword
            : getContactDisplayName(groups.find((g) => g.id === activeCategory.groupId) ?? ({} as ContactCard)) || t("title");
  // The list prints itself, with its filters and letter groups; a phone
  // showing something else prints what the list would hold.
  const printCopy = (() => {
    switch (printContent?.kind) {
      case "contact": return <ContactPrintSheet contact={printContent.contact} photoUri={printContent.photoUri} />;
      case "group": return <ContactGroupPrintSheet group={printContent.group} members={getGroupMembers(printContent.group.id)} />;
      case "directory-entry": return <DirectoryEntryPrintSheet entry={printContent.entry} />;
      case "directory-list":
        return showListPanel ? null : <DirectoryListPrint entries={filterDirectory(directoryPrincipals, "", locale)} />;
      case "list": {
        if (showListPanel) return null;
        const { sortContactsByLastName, groupContactsByLetter: byLetter } = useSettingsStore.getState();
        const listed = sortContacts(filterContacts(displayedContacts, searchQuery), sortContactsByLastName);
        return (
          <ContactListPrint
            title={listTitle}
            contacts={listed}
            sections={byLetter ? groupContactsByLetter(listed, sortContactsByLastName, locale) : null}
            searchQuery={searchQuery}
          />
        );
      }
      default: return null;
    }
  })();

  // The categories: beside the list on the full desktop, a drawer below it.
  const contactsSidebar = (
    <ContactsSidebar
      groups={groups}
      individuals={individuals}
      addressBooks={addressBooks}
      activeCategory={activeCategory}
      onSelectCategory={guard(handleSelectCategory)}
      onCreateGroup={fromDrawer(guard(handleCreateGroup))}
      onCreateContact={fromDrawer(guard(handleCreateNew))}
      onCreateAddressBook={client ? fromDrawer(() => setCreatingAddressBook(true)) : undefined}
      onImport={fromDrawer(() => setShowImportDialog(true))}
      onEditGroup={fromDrawer(guard(handleEditGroupFromSidebar))}
      onDeleteGroup={fromDrawer(handleDeleteGroupFromSidebar)}
      onComposeGroup={fromDrawer(handleComposeGroupFromSidebar)}
      onDropContacts={handleDropContacts}
      onDropContactsToCategory={handleDropContactsToCategory}
      onRenameAddressBook={client ? fromDrawer((book: AddressBook) => setRenamingAddressBook(book)) : undefined}
      onShareAddressBook={client ? fromDrawer((book: AddressBook) => setSharingAddressBookId(book.id)) : undefined}
      onSetDefaultAddressBook={client ? fromDrawer(async (book: AddressBook) => {
        try {
          await setDefaultAddressBook(client, book);
          toast.success(t("address_books.default_updated"));
        } catch {
          toast.error(t("address_books.set_default_failed"));
        }
      }) : undefined}
      onCreateContactInBook={fromDrawer(guard((book: AddressBook) => {
        setDefaultBookIdForCreate(book.id);
        setSelectedContact(null);
        setView("create");
      }))}
      onDeleteAddressBook={client ? fromDrawer(async (book: AddressBook) => {
        const ok = await confirmDialog({
          title: t("address_books.delete_title"),
          message: t("address_books.confirm_delete", { name: shownName.addressBook(book) }),
          variant: "destructive",
          confirmText: t("address_books.delete"),
        });
        if (!ok) return;
        try {
          await removeAddressBook(client, book);
          toast.success(t("address_books.deleted"));
        } catch {
          toast.error(t("address_books.delete_failed"));
        }
      }) : undefined}
      onRenameKeyword={fromDrawer((kw: string) => setRenamingKeyword(kw))}
      onDeleteKeyword={fromDrawer((kw: string) => void handleDeleteKeyword(kw))}
      directoryCount={showDirectory ? directoryPrincipals.length : undefined}
      multiAccountMode={multiAccountEnabled && accountClients.length > 1}
    />
  );

  const mobileBackToList = () => {
    if (returnToEmail) {
      setReturnToEmail(false);
      setCreatePrefill(undefined);
      routerBack();
      return;
    }
    setView("list");
    clearSelection();
  };

  return (
    <div className={cn("flex flex-col overflow-hidden pt-[var(--app-top-inset)]", mvShell ? "bg-[var(--mv-canvas)]" : "bg-background", isEmbedded ? "h-full" : "h-dvh")}>
      {!isEmbedded && <SkipLink>{tShell("skip_to_content")}</SkipLink>}
      <AppTopBannerSlot />
      {refreshIndicator}
      {mvShell && (
        <MvTopBar
          showMenuButton={false}
          onManageApps={handleManageApps}
          onInlineApp={handleInlineApp}
          onCloseInlineApp={closeInlineApp}
          activeAppId={inlineApp?.id ?? null}
        />
      )}
      <div data-mv-card={mvShell ? "" : undefined} className={cn("flex flex-1 min-h-0 overflow-hidden", isMobile && "flex-col", mvShell && "mb-4 mx-4")}>
      {/* Navigation Rail - desktop only (hidden when embedded in Pro shell) */}
      {!isMobile && !isEmbedded && !mvShell && (
        <div className="w-14 bg-secondary flex flex-col flex-shrink-0" style={{ borderRight: '1px solid rgba(128, 128, 128, 0.3)' }}>
          <NavigationRail
            collapsed
            quota={quota}
            isPushConnected={isPushConnected}
            onLogout={logout}
            onManageApps={handleManageApps}
            onInlineApp={handleInlineApp}
            onCloseInlineApp={closeInlineApp}
            activeAppId={inlineApp?.id ?? null}
          />
        </div>
      )}

      <div className="flex flex-col flex-1 min-w-0 min-h-0">
        {inlineApp && (
          <InlineAppView app={inlineApp} onClose={closeInlineApp} />
        )}
        {/* Holds the drawer in a Pro pane and clips it there when closed. */}
        <div className={cn("relative flex flex-1 min-h-0 overflow-hidden", inlineApp && "hidden")}>
          {/* Panel 1: the categories. Below the full desktop a drawer from the
              window's edge, over the app rail, as Mail's folders. */}
          {showListPanel && isNarrow && (
            <EdgeDrawer
              open={narrowSidebarOpen}
              onClose={closeNarrowSidebar}
              contained={isEmbedded || mvShell}
              data-testid="contacts-sidebar-drawer"
              data-pane="sidebar"
              className="border-e border-border bg-background"
            >
              {contactsSidebar}
            </EdgeDrawer>
          )}
          {showListPanel && !isNarrow && !isMobile && (
            <>
              <div
                data-pane="sidebar"
                className={cn(
                  "border-e border-border flex flex-col flex-shrink-0 bg-background",
                  !sidebarPane.isResizing && "transition-[width] duration-300",
                )}
                style={{ width: `${sidebarPane.width}px` }}
              >
                {contactsSidebar}
              </div>
              <ResizeHandle
                pane="sidebar"
                {...sidebarPane.handleProps}
              />
            </>
          )}

          {/* The list and the contact: the main content, after the sidebar. */}
          <AppMain
            embedded={isEmbedded}
            heading={tShell("heading", { place: listTitle, app: tSidebar("contacts") })}
            className="relative flex flex-1 min-w-0 min-h-0"
          >
          {showListPanel && (
            <>
              {/* Panel 2: Contact list */}
              <div
                data-tour="contacts-list"
                className={cn(
                  "relative border-e border-border bg-background flex flex-col flex-shrink-0",
                  isMobile ? "w-full" : "",
                  !listPane.isResizing && !isMobile && "transition-[width] duration-300"
                )}
                // The contact beside it keeps 18rem in a narrow window or pane.
                style={!isMobile ? { width: `${listPane.width}px`, maxWidth: "calc(100% - 18rem)" } : undefined}
              >
                {activeCategory === "directory" ? (
                  <>
                    <DirectoryBrowser
                      department={department}
                      onDepartmentChange={setDepartment}
                      client={client}
                      selected={directorySelection}
                      onSelectedChange={setDirectorySelection}
                      onOpen={(entry) => { setOpenDirectoryKey(directoryKey(entry)); setView("directory-detail"); }}
                      activeKey={openDirectoryKey}
                      onPrint={printOff ? undefined : () => { void requestPrint({ kind: "directory-list" }); }}
                      printing={printContent?.kind === "directory-list"}
                      onMenuClick={isNarrow ? () => setNarrowSidebarOpen(true) : undefined}
                      className="flex-1"
                    />
                    {isMobile && chosenDirectory.length > 0 && (
                      <SelectionBar
                        testId="directory-selection-bar"
                        count={t("directory.selected_count", { count: chosenDirectory.length })}
                        primary={directorySelectionPrimary}
                        actions={[]}
                        onClear={clearDirectorySelection}
                      />
                    )}
                  </>
                ) : (
                <ContactList
                  contacts={displayedContacts}
                  isContactReadOnly={isContactReadOnly}
                  // A group's page opens no member: none is marked in the list (#pim-18).
                  selectedContactId={view === "group-detail" || view === "group-edit" ? null : selectedContactId}
                  searchQuery={searchQuery}
                  onSearchChange={setSearchQuery}
                  onSelectContact={guard(handleSelectContact)}
                  onCreateNew={guard(handleCreateNew)}
                  className="flex-1 min-h-0"
                  selectedContactIds={selectedContactIds}
                  onToggleSelection={toggleContactSelection}
                  onSelectRangeContacts={selectRangeContacts}
                  onSelectAll={selectAllContacts}
                  onClearSelection={clearSelection}
                  onBulkDelete={handleBulkDelete}
                  onBulkAddToGroup={guard(handleBulkAddToGroup)}
                  onBulkExport={handleBulkExport}
                  onEditContact={guard(handleEditContact)}
                  onDeleteContact={handleDeleteContact}
                  onAddContactToGroup={guard(handleAddContactToGroup)}
                  onComposeContact={handleComposeContact}
                  onMergeContact={(contact) => setMergePickFor(contact)}
                  onCopyContactToNew={guard(handleCopyToNew)}
                  onBulkMerge={handleBulkMerge}
                  onBulkCompose={handleBulkCompose}
                  banner={duplicateGroups.length > 0 && view !== "duplicates" ? (
                    <button
                      type="button"
                      onClick={guard(() => setView("duplicates"))}
                      className="w-full flex items-center gap-2 px-4 py-1.5 border-b border-border text-start text-xs font-medium text-primary hover:bg-muted transition-colors"
                    >
                      <Merge className="w-3.5 h-3.5" />
                      {tMerge("possible_duplicates", { count: duplicateGroups.length })}
                    </button>
                  ) : undefined}
                  onMoveContacts={canMoveContacts ? handleMoveContacts : undefined}
                  onMenuClick={isNarrow ? () => setNarrowSidebarOpen(true) : undefined}
                  emptyView={activeCategory !== "all"}
                  onImport={() => setShowImportDialog(true)}
                  phoneMenuItems={(close) => (
                    // On the phone these are otherwise only in the drawer's "+".
                    <>
                      <ContextMenuItem icon={UsersPlus} label={t("groups.create")} onClick={() => { close(); guard(handleCreateGroup)(); }} />
                      <ContextMenuItem icon={Upload} label={tUxContact("import_menu")} onClick={() => { close(); setShowImportDialog(true); }} />
                      <ContextMenuItem icon={Merge} label={tMerge("find_duplicates")} onClick={() => { close(); guard(() => setView("duplicates"))(); }} />
                      {!printOff && <ContextMenuItem icon={Printer} label={tCommon("print")} onClick={() => { close(); void requestPrint({ kind: "contact-list" }); }} />}
                    </>
                  )}
                  // Until the session is back, nobody knows yet whether the server
                  // keeps contacts: show the rows loading, not an empty book.
                  isLoading={!contactsLoaded && (supportsSync || !client)}
                  onPrint={printOff ? undefined : () => { void requestPrint({ kind: "contact-list" }); }}
                  printTitle={printContent?.kind === "list" ? listTitle : null}
                />
                )}
                {/* A phone has no side pane: the selection's actions are at the foot of the list. */}
                {isMobile && activeCategory !== "directory" && chosenContacts.length > 0 && (
                  <SelectionBar
                    testId="contact-selection-bar"
                    count={t("bulk.selected", { count: chosenContacts.length })}
                    primary={contactSelectionPrimary}
                    actions={contactSelectionActions}
                    extraMenu={(close) => <PluginActions surface="contact-list-actions" variant="menu" context={contactPluginContext} onRan={close} />}
                    onClear={clearSelection}
                  />
                )}
                {/* The phone's create button, as in Mail and Files (R7). */}
                {isMobile && activeCategory !== "directory" && selectedContactIds.size === 0 && (
                  <Button
                    size="icon-lg"
                    className="absolute bottom-4 end-4 z-20 rounded-full shadow-lg"
                    aria-label={t("create_new")}
                    title={t("create_new")}
                    onClick={guard(handleCreateNew)}
                  >
                    <Plus className="w-5 h-5" />
                  </Button>
                )}
              </div>

              {!isMobile && (
                <ResizeHandle
                  pane="contactList"
                  {...listPane.handleProps}
                />
              )}
            </>
          )}

          {/* Panel 3: Detail / Form. With a plugin side panel, a row with the
              contact's name and the panel's button sits over it, like the
              reader's toolbar. The same element either way, so a form keeps
              what was typed when the panel starts or stops docking. */}
          {showRightPanel && (
            <div className="flex-1 min-w-0 flex flex-col" data-contacts-side-panel-column="">
              {sidePanel.docks && (
                <div className="flex items-center gap-2 h-14 box-content border-b border-border px-2 sm:px-4 lg:px-6 shrink-0" data-contacts-panel-row="" data-app-bar="">
                  <div className="flex-1 min-w-0 truncate text-sm font-semibold" title={sidePanelTitle || undefined}>{sidePanelTitle}</div>
                  {sidePanel.toggle}
                </div>
              )}
              {isMobile && (
                <div className="flex items-center gap-2 px-3 py-2 border-b border-border">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={guard(mobileBackToList)}
                    className="touch-manipulation"
                  >
                    <ArrowLeft className="w-4 h-4 me-2" />
                    {returnToEmail ? t("back_to_email") : t("back_to_contacts")}
                  </Button>
                  {/* The list's header with its button is hidden while a contact is open. */}
                  <AppSidePanelPhoneButton className="ms-auto" />
                </div>
              )}
              <div ref={sidePanel.rowRef} className="relative flex flex-1 min-h-0">
                <div className="flex-1 min-w-0 min-h-0">
                  <ContactsRightPanel
                    activeCategory={activeCategory}
                    addressBooks={addressBooks}
                    allKeywords={allKeywords}
                    allOrganizations={allOrganizations}
                    canMoveContacts={canMoveContacts}
                    chosenContacts={chosenContacts}
                    chosenDirectory={chosenDirectory}
                    clearDirectorySelection={clearDirectorySelection}
                    clearSelection={clearSelection}
                    client={client}
                    contactPluginContext={contactPluginContext}
                    contactSelectionActions={contactSelectionActions}
                    contactSelectionPrimary={contactSelectionPrimary}
                    createPrefill={createPrefill}
                    defaultBookIdForCreate={defaultBookIdForCreate}
                    directorySelectionPrimary={directorySelectionPrimary}
                    duplicateGroups={duplicateGroups}
                    fetchContactFromServer={fetchContactFromServer}
                    getGroupAddressMembers={getGroupAddressMembers}
                    groups={groups}
                    guard={guard}
                    handleAddContactToGroup={handleAddContactToGroup}
                    handleAddDirectoryEntryToContacts={handleAddDirectoryEntryToContacts}
                    handleBulkAddToGroupConfirm={handleBulkAddToGroupConfirm}
                    handleCancel={handleCancel}
                    handleComposeContact={handleComposeContact}
                    handleComposeDirectory={handleComposeDirectory}
                    handleComposeGroupFromSidebar={handleComposeGroupFromSidebar}
                    handleCreateGroupFromSelection={handleCreateGroupFromSelection}
                    handleDelete={handleDelete}
                    handleDeleteGroup={handleDeleteGroup}
                    handleEdit={handleEdit}
                    handleEditGroup={handleEditGroup}
                    handleMergeCards={handleMergeCards}
                    handleCopyToNew={handleCopyToNew}
                    handleMoveContacts={handleMoveContacts}
                    handleRemoveGroupMember={handleRemoveGroupMember}
                    handleRemoveRelated={handleRemoveRelated}
                    handleSaveEdit={handleSaveEdit}
                    handleSaveGroup={handleSaveGroup}
                    handleSaveNew={handleSaveNew}
                    handleSelectCategory={handleSelectCategory}
                    handleSelectContact={handleSelectContact}
                    individuals={individuals}
                    isContactReadOnly={isContactReadOnly}
                    isMobile={isMobile}
                    newGroupMemberIds={newGroupMemberIds}
                    printOff={printOff}
                    profiles={profiles}
                    selectedContact={selectedContact}
                    selectedContactIds={selectedContactIds}
                    selectedGroup={selectedGroup}
                    selectedGroupMembers={selectedGroupMembers}
                    selectedPrincipal={selectedPrincipal}
                    setDepartment={setDepartment}
                    setDirectorySelection={setDirectorySelection}
                    setEditorDirty={setEditorDirty}
                    setMergePickFor={setMergePickFor}
                    setOpenDirectoryKey={setOpenDirectoryKey}
                    setSelectedContact={setSelectedContact}
                    setView={setView}
                    supportsSync={supportsSync}
                    t={t}
                    view={view}
                  />
                </div>
                {sidePanel.panel}
              </div>
            </div>
          )}
          </AppMain>
        </div>

        {isMobile && !isEmbedded && (
          <NavigationRail
            orientation="horizontal"
            onManageApps={handleManageApps}
            onInlineApp={handleInlineApp}
            onCloseInlineApp={closeInlineApp}
            activeAppId={inlineApp?.id ?? null}
          />
        )}
      </div>

      <SidebarAppsModal isOpen={showAppsModal} onClose={closeAppsModal} />
      <ConfirmDialog {...confirmDialogProps} />
      <PromptDialog
        isOpen={renamingKeyword !== null}
        onClose={() => setRenamingKeyword(null)}
        title={t("rename_category")}
        placeholder={t("category_name_label")}
        defaultValue={renamingKeyword ?? ""}
        confirmText={t("form.save")}
        cancelText={t("form.cancel")}
        onSubmit={(newName) => {
          const keyword = renamingKeyword;
          if (keyword === null || newName === keyword) return;
          void (async () => {
            try {
              const { notRenamed } = await renameKeyword(supportsSync && client ? client : null, keyword, newName);
              // Some contacts keep the old name: both categories stay listed.
              if (notRenamed.length > 0) {
                toast.error(t("category_rename_failed"));
                return;
              }
              toast.success(t("category_renamed"));
              if (typeof activeCategory === "object" && "keyword" in activeCategory && activeCategory.keyword === keyword) {
                setActiveCategory({ keyword: newName });
              }
            } catch (err) {
              console.error("Failed to rename category:", err);
              toast.error(t("category_rename_failed"));
            }
          })();
        }}
      />
      <PromptDialog
        isOpen={creatingAddressBook}
        onClose={() => setCreatingAddressBook(false)}
        title={t("address_books.create")}
        placeholder={t("address_books.name_label")}
        confirmText={t("address_books.create_confirm")}
        cancelText={t("form.cancel")}
        onSubmit={(name) => void handleCreateAddressBook(name)}
      />
      <PromptDialog
        isOpen={renamingAddressBook !== null}
        onClose={() => setRenamingAddressBook(null)}
        title={t("address_books.rename")}
        placeholder={t("address_books.name_label")}
        defaultValue={renamingAddressBook ? shownName.addressBook(renamingAddressBook) : ""}
        confirmText={t("form.save")}
        cancelText={t("form.cancel")}
        onSubmit={(newName) => {
          const book = renamingAddressBook;
          // The shown name kept as it was is no rename, also for the server's default name.
          if (!client || !book || newName === book.name || newName === shownName.addressBook(book)) return;
          void (async () => {
            try {
              await renameAddressBook(client, book, newName);
              toast.success(t("address_books.renamed"));
            } catch (err) {
              console.error("Failed to rename address book:", err);
              toast.error(t("address_books.rename_failed"));
            }
          })();
        }}
      />
      <AddressBookPickerDialog
        isOpen={movingContactIds !== null}
        onClose={() => setMovingContactIds(null)}
        addressBooks={writableBooks}
        currentId={movingFromBookId}
        count={movingContactIds?.length ?? 0}
        onPick={(book) => {
          if (movingContactIds) void handleDropContacts(movingContactIds, book);
        }}
        anchorRect={movingContactIds !== null && typeof document !== "undefined" && document.activeElement instanceof HTMLElement
          ? captureVisibleAnchorRect(document.activeElement)
          : null}
      />
      {launchedFile.file && (
        <ContactImportDialog
          key={`${launchedFile.file.name}:${launchedFile.file.lastModified}`}
          existingContacts={contacts}
          onImport={handleImportContacts}
          initialFile={launchedFile.file}
          onClose={launchedFile.done}
          addressBooks={supportsSync ? writableBooks : []}
          defaultAddressBookId={openBookId}
          onImported={handleImported}
          onUpdateExisting={handleUpdateFromImport}
        />
      )}
      {showImportDialog && (
        <ContactImportDialog
          existingContacts={contacts}
          onImport={handleImportContacts}
          onClose={() => setShowImportDialog(false)}
          addressBooks={supportsSync ? writableBooks : []}
          defaultAddressBookId={openBookId}
          onImported={handleImported}
          onUpdateExisting={handleUpdateFromImport}
        />
      )}
      {(mergeCards || mergePickFor) && (
        <ContactMergeDialog
          cards={mergeCards ?? undefined}
          pickFor={mergePickFor ?? undefined}
          candidates={mergePickFor ? individuals.filter((c) => c.id !== mergePickFor.id && !isContactReadOnly(c) && ownerKey(c) === ownerKey(mergePickFor)) : undefined}
          suggested={mergePickFor ? (duplicateGroups.find((g) => g.some((c) => c.id === mergePickFor.id)) ?? []).filter((c) => c.id !== mergePickFor.id) : undefined}
          groups={groups}
          onMerge={runMerge}
          onClose={() => { setMergeCards(null); setMergePickFor(null); }}
        />
      )}
      {sharingAddressBookId && client && (() => {
        const book = addressBooks.find((b) => b.id === sharingAddressBookId);
        if (!book) return null;
        return (
          <ShareCollectionDialog
            client={client}
            kind="addressBook"
            collectionName={shownName.addressBook(book)}
            shareWith={book.shareWith}
            ownAccountId={client.getAccountId()}
            onShare={async (principalId, rights) => {
              await shareAddressBook(client, book, principalId, rights as AddressBookRights | null);
            }}
            onClose={() => setSharingAddressBookId(null)}
          />
        );
      })()}
      </div>
      {printCopy}
    </div>
  );
}

// useSearchParams() above needs a Suspense boundary for the surface to
// prerender (static Lite build); at runtime it never suspends.
export function ContactsApp(props: ContactsAppProps = {}) {
  return (
    // The static Lite export writes this fallback into the page's HTML.
    <Suspense fallback={<ContactsFallback />}>
      <ContactsAppContent {...props} />
    </Suspense>
  );
}

function ContactsFallback() {
  const { label, labels } = useSkeletonLabels();
  return <ContactsSkeleton label={label} labels={labels} />;
}
