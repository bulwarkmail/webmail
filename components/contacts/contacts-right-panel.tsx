"use client";

import { ContactSelectionView, contactAsPerson } from "@/components/contacts/contact-selection-view";
import { directoryKey } from "@/components/contacts/directory-browser";
import { DirectoryEntryDetail } from "@/components/contacts/directory-entry-detail";
import { profileKey } from "@/lib/contacts/employee-directory";
import { requestPrint } from "@/stores/print-store";
import { PluginActions } from "@/components/plugins/plugin-actions";
import { ContactForm } from "@/components/contacts/contact-form";
import { ContactGroupDetail } from "@/components/contacts/contact-group-detail";
import { ContactGroupForm } from "@/components/contacts/contact-group-form";
import { ContactDuplicatesView } from "@/components/contacts/contact-duplicates-view";
import { UsersPlus, UsersGroup } from "@/components/icons";
import { getContactDisplayName, type DirectoryEntry } from "@/stores/contact-store";
import { Button } from "@/components/ui/button";
import { ContactDetail } from "@/components/contacts/contact-detail";
import { printContact } from "@/components/contacts/contact-print";
import type { ContactCard } from "@/lib/jmap/types";
import type { SelectionAction } from "@/components/ui/selection-pane";
import type { ContactsCategories } from "./use-contacts-categories";
import type { ContactsContactActions } from "./use-contacts-contact-actions";
import type { ContactsData } from "./use-contacts-data";
import type { ContactsEditorGuard } from "./use-contacts-editor-guard";
import type { ContactsGroupActions } from "./use-contacts-group-actions";
import type { ContactsShell } from "./use-contacts-shell";

type ContactsRightPanelProps =
  Pick<ContactsCategories, "canMoveContacts" | "handleMoveContacts" | "handleSelectCategory" | "isContactReadOnly"> &
  Pick<ContactsContactActions, "duplicateGroups" | "handleAddContactToGroup" | "handleCancel" | "handleCopyToNew" | "handleDelete" | "handleEdit" | "handleMergeCards" | "handleRemoveRelated" | "handleSaveEdit" | "handleSaveNew" | "handleSelectContact"> &
  Pick<ContactsData, "allKeywords" | "allOrganizations" | "groups" | "individuals" | "selectedContact" | "selectedGroup" | "selectedGroupMembers"> &
  Pick<ContactsEditorGuard, "guard" | "setEditorDirty"> &
  Pick<ContactsGroupActions, "handleAddDirectoryEntryToContacts" | "handleBulkAddToGroupConfirm" | "handleComposeContact" | "handleComposeDirectory" | "handleComposeGroupFromSidebar" | "handleCreateGroupFromSelection" | "handleDeleteGroup" | "handleEditGroup" | "handleRemoveGroupMember" | "handleSaveGroup"> &
  Pick<ContactsShell, "activeCategory" | "addressBooks" | "clearSelection" | "client" | "createPrefill" | "defaultBookIdForCreate" | "fetchContactFromServer" | "getGroupAddressMembers" | "isMobile" | "newGroupMemberIds" | "printOff" | "profiles" | "selectedContactIds" | "selectedPrincipal" | "setDepartment" | "setDirectorySelection" | "setMergePickFor" | "setOpenDirectoryKey" | "setSelectedContact" | "setView" | "supportsSync" | "t" | "view"> & {
  chosenContacts: ContactCard[];
  chosenDirectory: DirectoryEntry[];
  clearDirectorySelection: () => void;
  contactPluginContext: { contactIds: string[] };
  contactSelectionActions: SelectionAction[];
  contactSelectionPrimary: SelectionAction;
  directorySelectionPrimary: SelectionAction;
};

/** The pane beside the list: the open contact, group or directory entry, a form, the selection, or the duplicates. */
export function ContactsRightPanel({
  activeCategory,
  addressBooks,
  allKeywords,
  allOrganizations,
  canMoveContacts,
  chosenContacts,
  chosenDirectory,
  clearDirectorySelection,
  clearSelection,
  client,
  contactPluginContext,
  contactSelectionActions,
  contactSelectionPrimary,
  createPrefill,
  defaultBookIdForCreate,
  directorySelectionPrimary,
  duplicateGroups,
  fetchContactFromServer,
  getGroupAddressMembers,
  groups,
  guard,
  handleAddContactToGroup,
  handleAddDirectoryEntryToContacts,
  handleBulkAddToGroupConfirm,
  handleCancel,
  handleComposeContact,
  handleComposeDirectory,
  handleComposeGroupFromSidebar,
  handleCreateGroupFromSelection,
  handleDelete,
  handleDeleteGroup,
  handleEdit,
  handleEditGroup,
  handleMergeCards,
  handleCopyToNew,
  handleMoveContacts,
  handleRemoveGroupMember,
  handleRemoveRelated,
  handleSaveEdit,
  handleSaveGroup,
  handleSaveNew,
  handleSelectCategory,
  handleSelectContact,
  individuals,
  isContactReadOnly,
  isMobile,
  newGroupMemberIds,
  printOff,
  profiles,
  selectedContact,
  selectedContactIds,
  selectedGroup,
  selectedGroupMembers,
  selectedPrincipal,
  setDepartment,
  setDirectorySelection,
  setEditorDirty,
  setMergePickFor,
  setOpenDirectoryKey,
  setSelectedContact,
  setView,
  supportsSync,
  t,
  view,
}: ContactsRightPanelProps) {
  // The directory is read-only: its panel shows the ticked entries, else the open one.
  if (activeCategory === "directory") {
    if (chosenDirectory.length > 0 && !isMobile) {
      return (
        <ContactSelectionView
          people={chosenDirectory.map((e) => ({ key: directoryKey(e), name: e.name, email: e.email }))}
          primary={directorySelectionPrimary}
          actions={[]}
          onClear={clearDirectorySelection}
        />
      );
    }
    return (
      <DirectoryEntryDetail
        entry={selectedPrincipal ?? null}
        profile={selectedPrincipal && (!selectedPrincipal.type || selectedPrincipal.type === "individual")
          ? profiles.get(profileKey(selectedPrincipal.email)) : undefined}
        onBrowseDepartment={key => {
          setDepartment(key);
          setDirectorySelection(new Set());
          setOpenDirectoryKey(null);
          setView("list");
        }}
        onPrint={printOff ? undefined : (entry) => { void requestPrint({ kind: "directory-entry", entry }); }}
        onCompose={(entry) => handleComposeDirectory([entry])}
        onAddToContacts={guard(handleAddDirectoryEntryToContacts)}
      />
    );
  }
  // Ticked contacts: what can be done with them, not the one that was open (pim-p3-7).
  if (chosenContacts.length > 0 && !isMobile && (view === "detail" || view === "list")) {
    return (
      <ContactSelectionView
        people={chosenContacts.map(contactAsPerson)}
        primary={contactSelectionPrimary}
        actions={contactSelectionActions}
        extra={<PluginActions surface="contact-list-actions" variant="rows" context={contactPluginContext} />}
        onClear={clearSelection}
      />
    );
  }
  switch (view) {
    case "create":
      // A new copy while the form is open starts it again from that card.
      return <ContactForm key={createPrefill?.copyOf?.id} addressBooks={addressBooks} allKeywords={allKeywords} allOrganizations={allOrganizations} defaultAddressBookId={defaultBookIdForCreate} prefill={createPrefill} onSave={handleSaveNew} onCancel={guard(handleCancel)} onDirtyChange={setEditorDirty} />;

    case "edit":
      if (!selectedContact) return null;
      return (
        <ContactForm
          contact={selectedContact}
          addressBooks={addressBooks}
          allKeywords={allKeywords}
          allOrganizations={allOrganizations}
          onSave={handleSaveEdit}
          onCancel={guard(handleCancel)}
          onDirtyChange={setEditorDirty}
          loadCurrentMedia={supportsSync && client ? () => fetchContactFromServer(client, selectedContact.id) : undefined}
        />
      );

    case "group-detail":
      if (!selectedGroup) return null;
      return (
        <ContactGroupDetail
          group={selectedGroup}
          members={selectedGroupMembers}
          addressMembers={getGroupAddressMembers(selectedGroup.id)}
          onEdit={handleEditGroup}
          onDelete={handleDeleteGroup}
          onRemoveMember={handleRemoveGroupMember}
          onComposeGroup={(field) => handleComposeGroupFromSidebar(selectedGroup.id, field)}
          onPrint={printOff ? undefined : () => { void requestPrint({ kind: "contact-group", group: selectedGroup }); }}
          isMobile={isMobile}
          onSelectMember={guard((id: string) => {
            setSelectedContact(id);
            setView("detail");
          })}
        />
      );

    case "group-create":
      return (
        <ContactGroupForm
          individuals={individuals}
          currentMemberIds={newGroupMemberIds}
          onSave={handleSaveGroup}
          onCancel={guard(handleCancel)}
          onDirtyChange={setEditorDirty}
        />
      );

    case "group-edit":
      if (!selectedGroup) return null;
      return (
        <ContactGroupForm
          group={selectedGroup}
          individuals={individuals}
          currentMemberIds={selectedGroupMembers.map(m => m.id)}
          onSave={handleSaveGroup}
          onCancel={guard(handleCancel)}
          onDirtyChange={setEditorDirty}
        />
      );

    case "duplicates":
      return (
        <ContactDuplicatesView
          groups={duplicateGroups}
          addressBooks={addressBooks}
          onMerge={handleMergeCards}
          onOpen={(id) => { setSelectedContact(id); setView("detail"); }}
        />
      );

    case "bulk-add-to-group":
      return (
        <div className="flex flex-col h-full">
          <div className="px-6 py-4 border-b border-border">
            <h2 className="text-lg font-semibold">{t("bulk.choose_group")}</h2>
            <p className="text-sm text-muted-foreground mt-1">
              {t("bulk.adding_contacts", { count: selectedContactIds.size })}
            </p>
          </div>
          <div className="flex-1 overflow-y-auto divide-y divide-border">
            <button
              type="button"
              onClick={handleCreateGroupFromSelection}
              className="w-full flex items-center gap-3 px-6 py-3 text-start hover:bg-muted transition-colors"
            >
              <div className="w-9 h-9 rounded-full bg-primary/10 flex items-center justify-center flex-shrink-0">
                <UsersPlus className="w-4 h-4 text-primary" />
              </div>
              <div className="flex-1 min-w-0 text-sm font-medium">{t("bulk.new_group")}</div>
            </button>
            {groups.map((group) => {
              const gName = getContactDisplayName(group);
              const memberCount = group.members
                ? Object.values(group.members).filter(Boolean).length
                : 0;
              return (
                <button
                  key={group.id}
                  onClick={() => handleBulkAddToGroupConfirm(group.id)}
                  className="w-full flex items-center gap-3 px-6 py-3 text-start hover:bg-muted transition-colors"
                >
                  <div className="w-9 h-9 rounded-full bg-primary/10 flex items-center justify-center flex-shrink-0">
                    <UsersGroup className="w-4 h-4 text-primary" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium truncate">{gName}</div>
                    <div className="text-xs text-muted-foreground">
                      {t("groups.member_count", { count: memberCount })}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
          <div className="px-6 py-4 border-t border-border">
            <Button variant="outline" onClick={handleCancel} className="w-full">
              {t("form.cancel")}
            </Button>
          </div>
        </div>
      );

    default:
      return (
        <ContactDetail
          contact={selectedContact}
          onEdit={handleEdit}
          onDelete={handleDelete}
          onCompose={
            selectedContact
              ? () => handleComposeContact(selectedContact)
              : undefined
          }
          onAddToGroup={
            selectedContact
              ? () => handleAddContactToGroup(selectedContact.id)
              : undefined
          }
          onMergeWith={
            selectedContact
              ? () => setMergePickFor(selectedContact)
              : undefined
          }
          onCopyToNew={selectedContact ? guard(() => handleCopyToNew(selectedContact)) : undefined}
          onMoveTo={selectedContact && canMoveContacts ? () => handleMoveContacts([selectedContact.id]) : undefined}
          onPrint={selectedContact && !printOff ? () => { void printContact(selectedContact); } : undefined}
          onOpenContact={handleSelectContact}
          onOpenGroup={(groupId) => handleSelectCategory({ groupId })}
          onRemoveRelated={selectedContact ? (key) => { void handleRemoveRelated(selectedContact, key); } : undefined}
          isMobile={isMobile}
          readOnly={selectedContact ? isContactReadOnly(selectedContact) : false}
        />
      );
  }
}
