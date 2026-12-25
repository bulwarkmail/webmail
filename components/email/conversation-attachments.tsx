"use client";

import type { CSSProperties } from "react";
import type { useTranslations } from "next-intl";
import type { Email } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { EmailBlobContext } from "@/stores/email/types";
import type { DevicePolicy } from "@/lib/device-policy";
import type { EffectiveAttachment } from "@/hooks/use-effective-attachments";
import type { SaveableAttachment } from "./save-to-files-dialog";
import type { useEditAttachment } from "@/hooks/use-edit-attachment";
import { ROW_ITEM_ATTR, ROW_MORE_ATTR, type useFirstRowLimit } from "@/hooks/use-first-row-limit";
import { canWopiOpen, type useWopiStatus } from "@/hooks/use-wopi-status";
import { IconButton } from "@/components/ui/icon-button";
import { CloudUpload, Download, Eye, Pencil } from "@/components/icons";
import { shownFileName } from "@/lib/attachment-name";
import { AttachmentNameText } from "./attachment-name-text";
import { cn } from "@/lib/cn";
import { formatFileSize } from "@/lib/file-size";
import { isFilePreviewable } from "@/lib/file-preview";
import { attachmentIcon } from "./attachment-chips";
import { IBIS_OFFICE_URL } from "@/lib/ibis-attachment";
import { IbisAttachmentAction } from "./ibis-attachment-action";
import { AttachmentPluginFrames, AttachmentPluginMenu } from "./reader-plugin-surfaces";

/** An attachment chip of a conversation message: a part of it, or one decoded in the browser. */
export interface ConversationAttachment {
  blobId?: string;
  name?: string;
  type: string;
  size: number;
  decoded?: EffectiveAttachment;
}

/**
 * A conversation message's attachments, on one line and the rest behind
 * "Show N more". A click previews or downloads as the attachment setting
 * says; under "No downloads" only what can be previewed opens. A function
 * rather than a component: no render of its own on every one of the body's.
 */
export function renderConversationAttachments({
   accountId, attachmentRow, attachmentsExpanded, blobClient, bodyStyle, canEditAttachment, canSaveToFiles, devices,
   editAccount, editAttachment, email, hiddenAttachments, mailAttachmentAction, onDownloadAttachment, openDecodedPart,
   phishingMarked, setAttachmentsExpanded, setSaveToFilesTarget, shownAttachments, source, t, visibleAttachments,
   wopiStatus,
}: {
  t: ReturnType<typeof useTranslations>;
  email: Email;
  visibleAttachments: ConversationAttachment[];
  shownAttachments: ConversationAttachment[];
  hiddenAttachments: ConversationAttachment[];
  attachmentRow: ReturnType<typeof useFirstRowLimit<HTMLDivElement>>;
  attachmentsExpanded: boolean;
  setAttachmentsExpanded: (expanded: boolean) => void;
  bodyStyle?: CSSProperties;
  wopiStatus: ReturnType<typeof useWopiStatus>;
  mailAttachmentAction: string;
  devices: DevicePolicy;
  onDownloadAttachment?: (blobId: string, name: string, type: string | undefined, source: EmailBlobContext) => void;
  openDecodedPart: (attachment: EffectiveAttachment) => Promise<void>;
  source: EmailBlobContext;
  blobClient: IJMAPClient | null;
  accountId: string | undefined;
  phishingMarked: boolean;
  canEditAttachment: ReturnType<typeof useEditAttachment>['canEdit'];
  editAttachment: ReturnType<typeof useEditAttachment>['edit'];
  editAccount: string;
  canSaveToFiles: boolean;
  setSaveToFilesTarget: (attachment: SaveableAttachment) => void;
}) {
  if (visibleAttachments.length === 0) return null;
  return (
    <div
      data-conversation-attachments=""
      style={bodyStyle ? { paddingTop: '0.25rem', paddingBottom: '0.25rem' } : { paddingInline: 'var(--density-card-p)', paddingTop: 'var(--density-card-p)' }}
    >
      <div ref={attachmentRow.ref} className="flex flex-wrap items-center gap-2">
        {shownAttachments.map((attachment, idx) => {
          const { icon: Icon, className: iconClass } = attachmentIcon(attachment.type, attachment.name);
          const isPreviewable = isFilePreviewable(attachment.name, attachment.type)
            || (!!attachment.blobId && canWopiOpen(wopiStatus, attachment.name));
          // Without downloads, whatever can be previewed is, and nothing else opens.
          const opensPreview = isPreviewable && (mailAttachmentAction === 'preview' || devices.noDownloads);
          const locked = devices.noDownloads && !opensPreview;
          return (
            <span key={idx} {...{ [ROW_ITEM_ATTR]: "" }} className="inline-flex min-w-0 max-w-full items-center">
            <button
              onClick={(e) => {
                e.stopPropagation();
                if (locked) return;
                if (attachment.decoded) void openDecodedPart(attachment.decoded);
                else if (attachment.blobId) onDownloadAttachment?.(attachment.blobId, attachment.name || 'attachment', attachment.type, source);
              }}
              aria-disabled={locked || undefined}
              title={locked ? t('device_policy.downloads_off') : opensPreview ? t('files.preview') : t('email_viewer.download')}
              className="flex items-center gap-2 px-3 py-2 rounded-lg bg-muted hover:bg-muted/80 transition-colors text-sm"
            >
              <Icon className={cn("w-4 h-4", iconClass)} />
              {/* The action, for screen readers: the visible name alone
                  doesn't say whether the button previews or downloads. */}
              <span className="sr-only">{opensPreview ? t('files.preview') : t('email_viewer.download')}</span>{' '}
              <AttachmentNameText name={attachment.name || 'Attachment'} className="max-w-[150px]" />
              <span className="text-muted-foreground text-xs">
                {formatFileSize(attachment.size)}
              </span>
              {opensPreview ? (
                <Eye className="w-4 h-4 text-muted-foreground" />
              ) : locked ? null : (
                <Download className="w-4 h-4 text-muted-foreground" />
              )}
            </button>
            {IBIS_OFFICE_URL && !attachment.decoded && (
              <IbisAttachmentAction attachment={attachment} source={source} phishingMarked={phishingMarked} />
            )}
            {blobClient && attachment.blobId && !phishingMarked && canEditAttachment(attachment.name) && (
              <button
                type="button"
                title={t('desktopEdit.edit')}
                aria-label={t('desktopEdit.edit_named', { name: shownFileName(attachment.name ?? '') })}
                className="-ms-1.5 self-center rounded-lg p-2 text-muted-foreground hover:text-foreground"
                onClick={(e) => {
                  e.stopPropagation();
                  const { blobId } = attachment;
                  if (!blobId) return;
                  void editAttachment({
                    key: `mail:${editAccount}:${email.id}:${blobId}`,
                    name: attachment.name ?? 'attachment',
                    type: attachment.type,
                    account: editAccount,
                    source: { kind: 'mail', emailId: email.id, ownerAccountId: accountId },
                    load: () => blobClient.fetchBlobArrayBuffer(blobId, undefined, undefined, accountId),
                  });
                }}
              >
                <Pencil className="h-4 w-4" />
              </button>
            )}
            {canSaveToFiles && attachment.blobId && (
              <IconButton
                label={t('email_viewer.save_to_files.title')}
                className="-ms-1.5 self-center text-muted-foreground hover:text-foreground"
                onClick={(e) => { e.stopPropagation(); setSaveToFilesTarget(attachment); }}
              >
                <CloudUpload className="h-4 w-4" />
              </IconButton>
            )}
            <AttachmentPluginMenu emailId={email.id} email={email} attachment={attachment} className="-ms-1.5 self-center p-2 rounded-lg" />
            {/* Plugins' buttons on each attachment (attachment-actions), as in the single reader. */}
            <AttachmentPluginFrames emailId={email.id} attachment={attachment} className="self-center" />
            </span>
          );
        })}
        {hiddenAttachments.length > 0 && (
          <button
            type="button"
            {...{ [ROW_MORE_ATTR]: "" }}
            onClick={(e) => { e.stopPropagation(); setAttachmentsExpanded(true); }}
            className="px-3 py-2 rounded-lg text-sm text-primary hover:bg-muted transition-colors"
          >
            {t('email_viewer.attachments_show_more', { count: hiddenAttachments.length })}
          </button>
        )}
        {attachmentsExpanded && (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); setAttachmentsExpanded(false); }}
            className="px-3 py-2 rounded-lg text-sm text-primary hover:bg-muted transition-colors"
          >
            {t('email_viewer.attachments_show_fewer')}
          </button>
        )}
      </div>
    </div>
  );
}
