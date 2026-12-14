"use client";

import { LazyKeyboardShortcutsModal } from "@/components/lazy-keyboard-shortcuts-modal";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { MoveToDialogHost, MoveToDialog } from "@/components/email/move-to-dialog";
import { moveFoldersFor } from "@/stores/email/routing";
import { emailKeyFor } from "@/lib/thread-utils";
import { PromptDialog } from "@/components/ui/prompt-dialog";
import { ShareNotificationToaster } from "@/components/layout/share-notification-toaster";
import { TeamAssignDialogHost } from "@/components/team-mailboxes/team-actions";
import { TeamMentionHost } from "@/components/team-mailboxes/team-mention-host";
import { CalendarEventNotificationToaster } from "@/components/layout/calendar-event-notification-toaster";
import { type IJMAPClient } from "@/lib/jmap/client-interface";
import { type AccountEntry } from "@/stores/account-store";
import { type Email, type Mailbox } from "@/lib/jmap/types";
import { type DraftRequest } from "@/components/mail/use-compose-entries";
import { type useTranslations } from "next-intl";
import { lazyComponent } from "@/lib/lazy-component";

// What only opens on request (an attachment preview, the dialogs) stays out of
// the first script; the preview is warmed with the viewer.
const FilePreviewModal = lazyComponent(() => import("@/components/files/file-preview-modal").then((m) => m.FilePreviewModal));
const WopiEditor = lazyComponent(() => import("@/components/files/wopi-editor").then((m) => m.WopiEditor));
const SidebarAppsModal = lazyComponent(() => import("@/components/layout/sidebar-apps-modal").then((m) => m.SidebarAppsModal));
const ProtocolAccountPicker = lazyComponent(() => import("@/components/protocol/protocol-account-picker").then((m) => m.ProtocolAccountPicker));
const ScheduleSendDialog = lazyComponent(() => import("@/components/email/schedule-send-dialog").then((m) => m.ScheduleSendDialog));
const MailboxShareDialog = lazyComponent(() => import("@/components/layout/mailbox-share-dialog").then((m) => m.MailboxShareDialog));

export interface MailDialogsProps {
  activeAccountId: string | null;
  client: IJMAPClient | null;
  closeAppsModal: () => void;
  confirmDialogProps: { isOpen: boolean; onClose: () => void; onConfirm: () => void; title: string; message: string; confirmText: string | undefined; cancelText: string | undefined; variant: "default" | "destructive"; };
  getMailtoProtocolAccounts: () => AccountEntry[];
  getPreviewAttachmentContent: () => Promise<{ blob: Blob; contentType: string; }>;
  handleMoveToMailbox: (emailId: string, mailboxId: string, emailKey?: string | undefined) => Promise<void>;
  handlePreviewAttachmentDownload: () => Promise<void>;
  isProtocolAccountSwitching: boolean;
  moveDialogEmail: Email | null;
  officeAttachment: { blobId: string; name: string; type?: string | undefined; size?: number | undefined; accountId: string; slot: number | null; } | null;
  openMailtoForAccount: (pending: DraftRequest, accountId: string) => Promise<void>;
  pendingMailtoAccountChoice: DraftRequest | null;
  previewAttachment: { blobId: string; name: string; type?: string | undefined; accountId?: string | undefined; client: IJMAPClient; linksOff?: boolean | undefined; policyAccount?: string | null | undefined; } | null;
  promptDialogProps: { isOpen: boolean; onClose: () => void; onSubmit: (value: string | null) => void; title: string; message: string | undefined; placeholder: string | undefined; defaultValue: string; confirmText: string | undefined; cancelText: string | undefined; };
  rescheduleListEmail: (email: Email, delayedUntil: string) => Promise<void>;
  rescheduleTarget: Email | null;
  selectedMailbox: string;
  setMoveDialogEmail: React.Dispatch<React.SetStateAction<Email | null>>;
  setOfficeAttachment: React.Dispatch<React.SetStateAction<{ blobId: string; name: string; type?: string | undefined; size?: number | undefined; accountId: string; slot: number | null; } | null>>;
  setPendingMailtoAccountChoice: React.Dispatch<React.SetStateAction<DraftRequest | null>>;
  setPreviewAttachment: React.Dispatch<React.SetStateAction<{ blobId: string; name: string; type?: string | undefined; accountId?: string | undefined; client: IJMAPClient; linksOff?: boolean | undefined; policyAccount?: string | null | undefined; } | null>>;
  setRescheduleTarget: React.Dispatch<React.SetStateAction<Email | null>>;
  setSharingMailboxId: React.Dispatch<React.SetStateAction<string | null>>;
  setShowShortcutsModal: React.Dispatch<React.SetStateAction<boolean>>;
  sharingMailbox: Mailbox | null;
  showAppsModal: boolean;
  showShortcutsModal: boolean;
  t: ReturnType<typeof useTranslations>;
}

/**
 * The mail page's dialogs and notifiers: shortcuts, previews, the move and
 * schedule pickers, sharing, and the toasters.
 */
export function renderMailDialogs({
  activeAccountId, client, closeAppsModal, confirmDialogProps, getMailtoProtocolAccounts,
  getPreviewAttachmentContent, handleMoveToMailbox, handlePreviewAttachmentDownload,
  isProtocolAccountSwitching, moveDialogEmail, officeAttachment, openMailtoForAccount,
  pendingMailtoAccountChoice, previewAttachment, promptDialogProps, rescheduleListEmail, rescheduleTarget,
  selectedMailbox, setMoveDialogEmail, setOfficeAttachment, setPendingMailtoAccountChoice,
  setPreviewAttachment, setRescheduleTarget, setSharingMailboxId, setShowShortcutsModal, sharingMailbox,
  showAppsModal, showShortcutsModal, t,
}: MailDialogsProps) {
  return (
    <>
      {/* Keyboard Shortcuts Modal */}
      <LazyKeyboardShortcutsModal
        isOpen={showShortcutsModal}
        onClose={() => setShowShortcutsModal(false)}
      />

      {previewAttachment && (
        <FilePreviewModal
          name={previewAttachment.name}
          onClose={() => setPreviewAttachment(null)}
          onDownload={handlePreviewAttachmentDownload}
          getFileContent={getPreviewAttachmentContent}
          linksOff={previewAttachment.linksOff}
          policyAccount={previewAttachment.policyAccount ?? null}
        />
      )}

      {officeAttachment && (
        <WopiEditor
          target={{ kind: "attachment", blobId: officeAttachment.blobId, name: officeAttachment.name, type: officeAttachment.type, size: officeAttachment.size }}
          accountId={officeAttachment.accountId}
          slot={officeAttachment.slot}
          onClose={() => setOfficeAttachment(null)}
        />
      )}

      {showAppsModal && <SidebarAppsModal isOpen onClose={closeAppsModal} />}
      {pendingMailtoAccountChoice && (
        <ProtocolAccountPicker
          kind="mailto"
          operation={pendingMailtoAccountChoice}
          accounts={getMailtoProtocolAccounts()}
          activeAccountId={activeAccountId}
          isSwitching={isProtocolAccountSwitching}
          onSelect={(accountId) => void openMailtoForAccount(pendingMailtoAccountChoice, accountId)}
          onCancel={() => setPendingMailtoAccountChoice(null)}
        />
      )}
      <ConfirmDialog {...confirmDialogProps} />
      <MoveToDialogHost selectedMailbox={selectedMailbox} />
      {moveDialogEmail && <MoveToDialog
        emails={[moveDialogEmail]}
        mailboxes={moveFoldersFor([moveDialogEmail]).mailboxes}
        heading={moveFoldersFor([moveDialogEmail]).owner}
        selectedMailbox={selectedMailbox}
        onClose={() => setMoveDialogEmail(null)}
        onMove={(mailboxId) => {
          if (moveDialogEmail) void handleMoveToMailbox(moveDialogEmail.id, mailboxId, emailKeyFor(moveDialogEmail));
        }}
      />}
      {rescheduleTarget && (
        <ScheduleSendDialog
          isOpen
          onClose={() => setRescheduleTarget(null)}
          title={t('email_viewer.reschedule_send')}
          supported={!!client?.hasDelayedSend()}
          maxDelayedSend={client?.getMaxDelayedSend() ?? 0}
          initialDate={rescheduleTarget.scheduledSendAt ? new Date(rescheduleTarget.scheduledSendAt) : undefined}
          onSchedule={(delayedUntil) => {
            const email = rescheduleTarget;
            setRescheduleTarget(null);
            void rescheduleListEmail(email, delayedUntil);
          }}
        />
      )}
      <PromptDialog {...promptDialogProps} />
      {client && sharingMailbox && (
        <MailboxShareDialog
          client={client}
          mailbox={sharingMailbox}
          onClose={() => setSharingMailboxId(null)}
        />
      )}
      <ShareNotificationToaster client={client} />
      <TeamAssignDialogHost />
      <TeamMentionHost />
      <CalendarEventNotificationToaster client={client} />
    </>
  );
}
