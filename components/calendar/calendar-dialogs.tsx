"use client";

import { useState } from "react";
import { EventDetailPopover } from "@/components/calendar/event-detail-popover";
import { captureVisibleAnchorRect, pointAnchorRect, type PopoverAnchorRect } from "@/components/ui/anchored-popover";
import { EventContextMenu } from "@/components/calendar/event-context-menu";
import { CopyToCalendarDialog } from "@/components/calendar/copy-to-calendar-dialog";
import { EmptySpaceContextMenu } from "@/components/calendar/empty-space-context-menu";
import { isForwardableMeeting } from "@/lib/calendar-forward";
import { ICalImportModal } from "@/components/calendar/ical-import-modal";
import { ICalSubscriptionModal } from "@/components/calendar/ical-subscription-modal";
import { ProtocolAccountPicker } from "@/components/protocol/protocol-account-picker";
import { RecurrenceScopeDialog } from "@/components/calendar/recurrence-scope-dialog";
import { SidebarAppsModal } from "@/components/layout/sidebar-apps-modal";
import { displayNow } from "@/lib/timezone";
import { accountAddress } from "@/lib/calendar-targets";
import { QuickCreatePopover } from "@/components/calendar/quick-create-popover";
import type { CalendarRights } from "@/lib/jmap/types";
import { ShareCollectionDialog } from "@/components/settings/share-collection-dialog";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { CreateCalendarModal } from "@/components/calendar/create-calendar-modal";
import { userOrganizes } from "@/lib/calendar-participants";
import type { AnswerTarget } from "@/lib/calendar-delegate";
import { endAfterEventLength } from "@/lib/calendar-event-length";
import { requestPrint } from "@/stores/print-store";
import type { RsvpStatus } from "@/components/calendar/use-calendar-details";
import type { CalendarPage } from "@/components/calendar/use-calendar-page";

/** The grid menu's answers: the user's own, and the owner's in a shared calendar (#1760). */
function gridAnswerMenuProps(targets: AnswerTarget[] | null, respond: (target: AnswerTarget, status: RsvpStatus) => void) {
  const self = targets?.find((target) => target.kind === "self");
  const owner = targets?.find((target) => target.kind === "owner");
  return {
    onRespond: self ? (status: RsvpStatus) => respond(self, status) : undefined,
    responseStatus: self?.status,
    ownerAnswer: owner
      ? { name: owner.ownerName ?? "", status: owner.status, onRespond: (status: RsvpStatus) => respond(owner, status) }
      : undefined,
  };
}

export function CalendarMenus({ page }: { page: CalendarPage }) {
  const { printOff, isMobile } = page.shell;
  const { isSubscriptionCalendar, timeFormat, enableCalendarTasks, defaultEventLength } = page.data;
  const { userEmailsFor } = page.identity;
  const { detailEvent, detailAnchorRect, detailPinned, quickDraft, setQuickDraft } = page.editors;
  const { goToToday } = page.navigation;
  const { whenEditorsDiscarded, openCreateModal, openEditModal, openCreateTaskModal } = page.openEditors;
  const { hoverTimerRef, closeDetail, eventContextMenu, closeEventContextMenu, eventContextMenuRef,
    answersOnlyMenu, handleMoreFromDetail, emptyContextMenu, closeEmptyContextMenu,
    emptyContextMenuRef, handleHoverLeave } = page.details;
  const { handleEditFromDetail } = page.dismissal;
  const { writableCalendars, closeQuickCreate, handleQuickCreateMoreOptions, handleQuickCreateSave } = page.create;
  const { handleDeleteFromDetail, handleDuplicateFromDetail, handleSaveNoteFromDetail,
    handleDuplicateContextMenu, forwardInvitation, handleExportICS, handleCopyTitle,
    handleCopyMeetingLink, handleDeleteContextMenu, copyTargetsOf, handleCopyToAccount,
    copyToCalendarEvent, setCopyToCalendarEvent, handleCopyToCalendar, handleRsvpFromDetail } = page.actions;
  const { allCalendars, canEditEvent, canCopyToCalendar } = page.visible;
  const { gridAnswerFor, handleRespondFromGrid } = page.answers;
  const [copyAnchor, setCopyAnchor] = useState<PopoverAnchorRect | null>(null);
  return (
    <>
      {eventContextMenu.data && (
        <EventContextMenu
          event={eventContextMenu.data}
          position={eventContextMenu.position}
          isOpen={eventContextMenu.isOpen}
          onClose={closeEventContextMenu}
          menuRef={eventContextMenuRef}
          // Edit opens the form, as the card's pencil and `e` do.
          onEdit={() => {
            closeDetail();
            openEditModal(eventContextMenu.data!, true);
          }}
          onDuplicate={() => handleDuplicateContextMenu(eventContextMenu.data!)}
          onExportICS={() => void handleExportICS(eventContextMenu.data!)}
          onCopyTitle={() => handleCopyTitle(eventContextMenu.data!)}
          onCopyMeetingLink={() => handleCopyMeetingLink(eventContextMenu.data!)}
          onDelete={() => handleDeleteContextMenu(eventContextMenu.data!)}
          onPrint={printOff ? undefined : () => { void requestPrint({ kind: "calendar-event", event: eventContextMenu.data! }); }}
          editable={canEditEvent(eventContextMenu.data)}
          {...gridAnswerMenuProps(gridAnswerFor(eventContextMenu.data), handleRespondFromGrid)}
          answersOnly={answersOnlyMenu}
          overDialog={true}
          copyTo={answersOnlyMenu ? [] : copyTargetsOf(eventContextMenu.data).map((target) => ({
            address: accountAddress(target.account),
            onCopy: () => { void handleCopyToAccount(eventContextMenu.data!, target); },
          }))}
          onCopyToCalendar={!answersOnlyMenu && canCopyToCalendar(eventContextMenu.data) ? () => {
            const event = eventContextMenu.data!;
            setCopyAnchor(pointAnchorRect(eventContextMenu.position.x, eventContextMenu.position.y));
            setCopyToCalendarEvent(event);
          } : undefined}
          onForward={!answersOnlyMenu && isForwardableMeeting(eventContextMenu.data) ? () => {
            const event = eventContextMenu.data!;
            // It goes to the mail page: an editor's unsaved changes are asked about first.
            whenEditorsDiscarded(() => {
              closeDetail();
              void forwardInvitation(event);
            });
          } : undefined}
        />
      )}

      {copyToCalendarEvent && (
        <CopyToCalendarDialog
          isOpen
          calendars={writableCalendars}
          onClose={() => { setCopyToCalendarEvent(null); setCopyAnchor(null); }}
          onCopy={(calendar) => { void handleCopyToCalendar(copyToCalendarEvent, calendar); }}
          anchorRect={copyAnchor}
        />
      )}

      {emptyContextMenu.data && (() => {
        const { date, hour } = emptyContextMenu.data;
        return (
          <EmptySpaceContextMenu
            position={emptyContextMenu.position}
            isOpen={emptyContextMenu.isOpen}
            onClose={closeEmptyContextMenu}
            menuRef={emptyContextMenuRef}
            onNewEvent={() => {
              const d = new Date(date);
              if (typeof hour === "number") {
                d.setHours(hour, 0, 0, 0);
                // Explicit end so the modal keeps the clicked hour instead of
                // applying its next-hour fallback for date-only defaults (#435).
                openCreateModal(d, endAfterEventLength(d, defaultEventLength));
              } else {
                const now = displayNow();
                d.setHours(now.getHours() + 1, 0, 0, 0);
                openCreateModal(d);
              }
            }}
            onNewAllDayEvent={() => {
              const d = new Date(date);
              d.setHours(0, 0, 0, 0);
              openCreateModal(d, undefined, true);
            }}
            onNewTask={enableCalendarTasks ? () => {
              const d = new Date(date);
              d.setHours(0, 0, 0, 0);
              openCreateTaskModal(d);
            } : undefined}
            onGoToToday={goToToday}
          />
        );
      })()}

      {quickDraft && !isMobile && (
        <QuickCreatePopover
          draft={quickDraft}
          calendars={writableCalendars}
          timeFormat={timeFormat}
          onChange={setQuickDraft}
          onSave={handleQuickCreateSave}
          onMoreOptions={handleQuickCreateMoreOptions}
          onClose={closeQuickCreate}
        />
      )}

      {detailEvent && detailAnchorRect && (
        <EventDetailPopover
          event={detailEvent}
          calendar={allCalendars.find(c => detailEvent.calendarIds[c.id])}
          anchorRect={detailAnchorRect}
          onEdit={handleEditFromDetail}
          onDelete={handleDeleteFromDetail}
          onDuplicate={handleDuplicateFromDetail}
          onMore={handleMoreFromDetail}
          onPrint={printOff ? undefined : () => { void requestPrint({ kind: "calendar-event", event: detailEvent }); }}
          onClose={closeDetail}
          onSaveNote={handleSaveNoteFromDetail}
          onRsvp={handleRsvpFromDetail}
          onMouseEnter={() => { if (hoverTimerRef.current) { clearTimeout(hoverTimerRef.current); hoverTimerRef.current = null; } }}
          onMouseLeave={handleHoverLeave}
          currentUserEmails={userEmailsFor(detailEvent)}
          isSubscriptionCalendar={isSubscriptionCalendar}
          timeFormat={timeFormat}
          isMobile={isMobile}
          pinned={detailPinned}
        />
      )}
    </>
  );
}

export function CalendarDialogs({ page }: { page: CalendarPage }) {
  const { shownName, t, showAppsModal, closeAppsModal, client, launchedFile } = page.shell;
  const { shareCalendar, icalSubscriptions } = page.data;
  const { userEmailsFor } = page.identity;
  const { showImportModal, setShowImportModal, showSubscriptionModal, setShowSubscriptionModal,
    pendingSubscription, setPendingSubscription, editingSubscription,
    setEditingSubscription, sharingCalendarId, setSharingCalendarId, showCreateCalendar,
    setShowCreateCalendar, confirmDialogProps, pendingScopeAction, setPendingScopeAction,
    detailAnchorRect, showEventModal, showTaskModal } = page.editors;
  const { eventContextMenu } = page.details;
  const { handleScopeSelect } = page.mutations;
  const { displayCalendars, allCalendars } = page.visible;
  const scopeAnchor = !showEventModal && !showTaskModal && pendingScopeAction
    ? (detailAnchorRect ?? pointAnchorRect(eventContextMenu.position.x, eventContextMenu.position.y) ?? captureVisibleAnchorRect(typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? document.activeElement : null))
    : null;
  return (
    <>
      {showImportModal && client && (
        <ICalImportModal
          calendars={displayCalendars}
          client={client}
          initialUrl={pendingSubscription?.url}
          onClose={() => {
            setShowImportModal(false);
            setPendingSubscription(null);
          }}
        />
      )}

      {launchedFile.file && client && (
        <ICalImportModal
          key={`${launchedFile.file.name}:${launchedFile.file.lastModified}`}
          calendars={displayCalendars}
          client={client}
          initialFile={launchedFile.file}
          onClose={launchedFile.done}
        />
      )}

      {showSubscriptionModal && client && (
        <ICalSubscriptionModal
          client={client}
          initialUrl={pendingSubscription?.url}
          initialName={pendingSubscription?.name}
          onClose={() => {
            setShowSubscriptionModal(false);
            setPendingSubscription(null);
          }}
        />
      )}

      {editingSubscription && client && (() => {
        const sub = icalSubscriptions.find(s => s.id === editingSubscription);
        if (!sub) return null;
        return (
          <ICalSubscriptionModal
            client={client}
            editSubscription={sub}
            onClose={() => setEditingSubscription(null)}
          />
        );
      })()}

      <SidebarAppsModal isOpen={showAppsModal} onClose={closeAppsModal} />
      <WebcalAccountPicker page={page} />
      <RecurrenceScopeDialog
        isOpen={!!pendingScopeAction}
        actionType={
          pendingScopeAction?.type === "delete" || pendingScopeAction?.type === "delete_task"
            ? "delete"
            : pendingScopeAction?.type === "rsvp"
            ? "rsvp"
            : "edit"
        }
        itemType={
          pendingScopeAction?.type === "edit_task" || pendingScopeAction?.type === "delete_task"
            ? "task"
            : "event"
        }
        note={pendingScopeAction?.type === "delete" && pendingScopeAction.sendScheduling
          && userOrganizes(pendingScopeAction.event, userEmailsFor(pendingScopeAction.event))
          ? t("participants.cancel_notification")
          : pendingScopeAction?.type === "edit" ? pendingScopeAction.note : undefined}
        eventTitle={
          pendingScopeAction?.type === "edit_task" || pendingScopeAction?.type === "delete_task"
            ? pendingScopeAction.task.title || t("tasks.no_title")
            : pendingScopeAction?.event.title || t("events.no_title")
        }
        onSelect={handleScopeSelect}
        onClose={() => setPendingScopeAction(null)}
        anchorRect={scopeAnchor}
      />

      <ConfirmDialog {...confirmDialogProps} />

      {showCreateCalendar && client && (
        <CreateCalendarModal
          client={client}
          onClose={() => setShowCreateCalendar(false)}
        />
      )}

      {sharingCalendarId && client && (() => {
        const cal = allCalendars.find((c) => c.id === sharingCalendarId);
        if (!cal) return null;
        return (
          <ShareCollectionDialog
            client={client}
            kind="calendar"
            collectionName={shownName.calendar(cal)}
            shareWith={cal.shareWith}
            ownAccountId={cal.isShared && cal.accountId ? cal.accountId : client.getAccountId()}
            onShare={async (principalId, rights) => {
              await shareCalendar(client, cal.id, principalId, rights as CalendarRights | null);
            }}
            onClose={() => setSharingCalendarId(null)}
          />
        );
      })()}
    </>
  );
}

export function WebcalAccountPicker({ page }: { page: CalendarPage }) {
  const { activeAccountId } = page.shell;
  const { pendingWebcalAccountChoice, setPendingWebcalAccountChoice, isProtocolAccountSwitching } = page.editors;
  const { getWebcalProtocolAccounts, openWebcalForAccount } = page.webcal;
  return pendingWebcalAccountChoice ? (
    <ProtocolAccountPicker
      kind="webcal"
      operation={pendingWebcalAccountChoice}
      accounts={getWebcalProtocolAccounts()}
      activeAccountId={activeAccountId}
      isSwitching={isProtocolAccountSwitching}
      onSelect={(accountId) => void openWebcalForAccount(pendingWebcalAccountChoice, accountId)}
      onCancel={() => setPendingWebcalAccountChoice(null)}
    />
  ) : null;
}
