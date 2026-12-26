"use client";

import { useMemo, useState } from "react";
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
import { AnswerScopeQuestion, DeleteQuestion, cancellationsSent } from "@/components/calendar/calendar-question";
import { MoveQuestion } from "@/components/calendar/move-question";
import { calendarItemRect } from "@/components/calendar/calendar-anchor";
import { isRecurringEvent } from "@/components/calendar/series-scope";
import { isRecurringTask } from "@/lib/calendar-task-scope";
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

/**
 * What an editor, the event's card or a task's row asks in place of its buttons right now,
 * or null: the delete question, or for the event view which occurrences an answer is for.
 */
export function questionAt(page: CalendarPage, item: "event" | "task", at: "card" | "editor" | "row", className?: string) {
  const { t } = page.shell;
  const { userEmailsFor } = page.identity;
  const { deleteAsk: ask, pendingScopeAction, setPendingScopeAction } = page.editors;
  const { answerDelete, handleScopeSelect } = page.mutations;
  if (item === "event" && at === "editor" && pendingScopeAction?.type === "rsvp" && pendingScopeAction.inEditor) {
    return (
      <AnswerScopeQuestion
        onAnswer={(scope) => { if (scope) void handleScopeSelect(scope); else setPendingScopeAction(null); }}
        className={className}
      />
    );
  }
  if (!ask || ask.item !== item || ask.at !== at) return null;
  return (
    <DeleteQuestion
      item={item}
      repeats={ask.item === "event" ? isRecurringEvent(ask.event) : isRecurringTask(ask.task)}
      othersTold={ask.item === "event" ? cancellationsSent(ask.event, userEmailsFor(ask.event), ask.sendScheduling) : 0}
      title={at === "row" && ask.item === "task" ? ask.task.title || t("tasks.no_title") : undefined}
      onAnswer={(scope) => { void answerDelete(scope); }}
      className={className}
    />
  );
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
  const { handleDeleteFromDetail, handleSaveNoteFromDetail,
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
            // It goes to the mail page: an open editor closes first.
            whenEditorsDiscarded(() => {
              closeDetail();
              void forwardInvitation(event);
            });
          } : undefined}
        />
      )}

      {copyToCalendarEvent && (
        <CopyToCalendarDialog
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
          question={questionAt(page, "event", "card", "shrink-0 border-t border-border px-4 py-3")}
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
    deleteAsk, moveQuestion } = page.editors;
  const { eventContextMenu } = page.details;
  const { answerDelete, handleScopeSelect } = page.mutations;
  const { displayCalendars, allCalendars } = page.visible;
  // Which occurrences a drag, an answer or a new due date is for: asked beside
  // the event or task, which stays put while it is.
  const scopeAsk = pendingScopeAction?.type === "rsvp" && pendingScopeAction.inEditor ? null : pendingScopeAction;
  const { data: menuEvent, position: menuPosition } = eventContextMenu;
  const scopeAnchor = useMemo(() => {
    if (!scopeAsk) return null;
    const id = scopeAsk.type === "edit_task" ? scopeAsk.task.id : scopeAsk.event.id;
    return calendarItemRect(id)
      ?? (menuEvent?.id === id ? pointAnchorRect(menuPosition.x, menuPosition.y) : null)
      ?? captureVisibleAnchorRect(document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null);
    // Where it was when it asked: the popover doesn't follow.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeAsk]);
  // No card, editor or row on screen to ask in.
  const deleteInDialog = deleteAsk?.at === "dialog" ? deleteAsk : null;
  const deleteTitle = deleteInDialog ? deleteInDialog.event.title || t("events.no_title") : "";
  const deleteTold = deleteInDialog
    ? cancellationsSent(deleteInDialog.event, userEmailsFor(deleteInDialog.event), deleteInDialog.sendScheduling) : 0;
  const deletesSeries = !!deleteInDialog && isRecurringEvent(deleteInDialog.event);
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
        isOpen={!!scopeAsk}
        actionType={scopeAsk?.type === "rsvp" ? "rsvp" : "edit"}
        itemType={scopeAsk?.type === "edit_task" ? "task" : "event"}
        note={scopeAsk?.type === "edit" ? scopeAsk.note : undefined}
        onSelect={handleScopeSelect}
        onClose={() => setPendingScopeAction(null)}
        anchorRect={scopeAnchor}
      />
      <RecurrenceScopeDialog
        isOpen={deletesSeries}
        actionType="delete"
        note={deleteTold > 0 ? t("delete_dialog.others_cancellation", { count: deleteTold }) : undefined}
        eventTitle={deleteTitle}
        onSelect={(scope) => { void answerDelete(scope); }}
        onClose={() => { void answerDelete(null); }}
      />
      <ConfirmDialog
        isOpen={!!deleteInDialog && !deletesSeries}
        onClose={() => { void answerDelete(null); }}
        onConfirm={() => { void answerDelete("this"); }}
        title={t("delete_dialog.event_title")}
        message={deleteTold > 0
          ? t("delete_dialog.event_message_attendees", { title: deleteTitle })
          : t("delete_dialog.event_message", { title: deleteTitle })}
        confirmText={t("delete_dialog.confirm")}
        variant="destructive"
      />
      <MoveQuestion request={moveQuestion.request} onAnswer={moveQuestion.answer} onClose={moveQuestion.close} />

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
