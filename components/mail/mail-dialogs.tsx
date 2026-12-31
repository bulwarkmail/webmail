"use client";

import { LazyKeyboardShortcutsModal } from "@/components/lazy-keyboard-shortcuts-modal";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { MoveToDialogHost, MoveToDialog } from "@/components/email/move-to-dialog";
import { moveFoldersFor } from "@/stores/email/routing";
import { actionKeyFor } from "@/lib/mail-origin";
import { FolderNameFallback, type FolderNaming } from "@/components/layout/sidebar/folder-naming";
import { type IJMAPClient } from "@/lib/jmap/client-interface";
import { type AccountEntry } from "@/stores/account-store";
import { type Email, type Mailbox } from "@/lib/jmap/types";
import { type DraftRequest } from "@/components/mail/use-compose-entries";
import { type useTranslations } from "next-intl";
import { lazyComponent } from "@/lib/lazy-component";
import type { PreviewLayer } from "@/components/files/preview-shell";
import type { StoreGet } from "@/stores/email/types";

// What only opens on request (an attachment preview, the dialogs) stays out of
// the first script; the preview is warmed with the viewer.
const FilePreviewModal = lazyComponent(() => import("@/components/files/file-preview-modal").then((m) => m.FilePreviewModal));
const SidebarAppsModal = lazyComponent(() => import("@/components/layout/sidebar-apps-modal").then((m) => m.SidebarAppsModal));
const ProtocolAccountPicker = lazyComponent(() => import("@/components/protocol/protocol-account-picker").then((m) => m.ProtocolAccountPicker));
const ScheduleSendDialog = lazyComponent(() => import("@/components/email/schedule-send-dialog").then((m) => m.ScheduleSendDialog));
const MailboxShareDialog = lazyComponent(() => import("@/components/layout/mailbox-share-dialog").then((m) => m.MailboxShareDialog));

export interface MailDialogsProps {
  activeAccountId: string | null;
  /** The question of the page while the place it belongs to isn't on screen (useMailAskOwner). */
  askFallback: React.ReactNode;
  client: IJMAPClient | null;
  closeAppsModal: () => void;
  confirmDialogProps: { isOpen: boolean; onClose: () => void; onConfirm: () => void; title: string; message: string; confirmText: string | undefined; cancelText: string | undefined; variant: "default" | "destructive"; };
  folderNaming: FolderNaming | null;
  getMailtoProtocolAccounts: () => AccountEntry[];
  getPreviewAttachmentContent: () => Promise<{ blob: Blob; contentType: string; }>;
  handleMoveToMailbox: (emailId: string, mailboxId: string, emailKey?: string | undefined, picked?: Email) => Promise<void>;
  handlePreviewAttachmentDownload: () => Promise<void>;
  isProtocolAccountSwitching: boolean;
  moveDialogEmail: Email | null;
  openMailtoForAccount: (pending: DraftRequest, accountId: string) => Promise<void>;
  pendingMailtoAccountChoice: DraftRequest | null;
  previewAttachment: { blobId: string; name: string; type?: string | undefined; accountId?: string | undefined; client: IJMAPClient; linksOff?: boolean | undefined; policyAccount?: string | null | undefined; } | null;
  previewInArea: boolean;
  rescheduleListEmail: (email: Email, delayedUntil: string) => Promise<void>;
  rescheduleTarget: Email | null;
  selectedMailbox: string;
  setMoveDialogEmail: React.Dispatch<React.SetStateAction<Email | null>>;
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

export function renderAttachmentPreview({ previewAttachment, setPreviewAttachment, handlePreviewAttachmentDownload, getPreviewAttachmentContent }: Pick<MailDialogsProps, "previewAttachment" | "setPreviewAttachment" | "handlePreviewAttachmentDownload" | "getPreviewAttachmentContent">, layer?: PreviewLayer) {
  if (!previewAttachment) return null;
  return (
    <FilePreviewModal
      name={previewAttachment.name}
      onClose={() => setPreviewAttachment(null)}
      onDownload={handlePreviewAttachmentDownload}
      getFileContent={getPreviewAttachmentContent}
      linksOff={previewAttachment.linksOff}
      policyAccount={previewAttachment.policyAccount ?? null}
      layer={layer}
    />
  );
}

/**
 * The mail page's dialogs and notifiers: shortcuts, previews, the move and
 * schedule pickers, sharing, and the toasters.
 */
export function renderMailDialogs(get: StoreGet, {
  activeAccountId, askFallback, client, closeAppsModal, confirmDialogProps, folderNaming, getMailtoProtocolAccounts,
  getPreviewAttachmentContent, handleMoveToMailbox, handlePreviewAttachmentDownload,
  isProtocolAccountSwitching, moveDialogEmail, openMailtoForAccount,
  pendingMailtoAccountChoice, previewAttachment, previewInArea, rescheduleListEmail, rescheduleTarget,
  selectedMailbox, setMoveDialogEmail, setPendingMailtoAccountChoice,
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

      {!previewInArea && renderAttachmentPreview({ previewAttachment, setPreviewAttachment, handlePreviewAttachmentDownload, getPreviewAttachmentContent })}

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
      {askFallback}
      <MoveToDialogHost selectedMailbox={selectedMailbox} />
      {moveDialogEmail && <MoveToDialog
        emails={[moveDialogEmail]}
        mailboxes={moveFoldersFor(get, [moveDialogEmail]).mailboxes}
        heading={moveFoldersFor(get, [moveDialogEmail]).owner}
        selectedMailbox={selectedMailbox}
        onClose={() => setMoveDialogEmail(null)}
        onMove={(mailboxId) => {
          if (moveDialogEmail) void handleMoveToMailbox(moveDialogEmail.id, mailboxId, actionKeyFor(moveDialogEmail), moveDialogEmail);
        }}
      />}
      {rescheduleTarget && (
        <ScheduleSendDialog
          isOpen
          onClose={() => setRescheduleTarget(null)}
          title={t('email_viewer.reschedule_send')}
          supported={!!client?.hasDelayedSend(rescheduleTarget.scheduledAccountId)}
          maxDelayedSend={client?.getMaxDelayedSend(rescheduleTarget.scheduledAccountId) ?? 0}
          findMaxDelayedSend={client ? () => client.findMaxDelayedSend(rescheduleTarget.scheduledAccountId) : undefined}
          initialDate={rescheduleTarget.scheduledSendAt ? new Date(rescheduleTarget.scheduledSendAt) : undefined}
          onSchedule={(delayedUntil) => {
            const email = rescheduleTarget;
            setRescheduleTarget(null);
            void rescheduleListEmail(email, delayedUntil);
          }}
        />
      )}
      {folderNaming && <FolderNameFallback naming={folderNaming} />}
      {client && sharingMailbox && (
        <MailboxShareDialog
          client={client}
          mailbox={sharingMailbox}
          onClose={() => setSharingMailboxId(null)}
        />
      )}
    </>
  );
}
