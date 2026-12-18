'use client';

import { useState, useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { useContextMenu } from '@/hooks/use-context-menu';
import { ContextMenu, ContextMenuItem } from '@/components/ui/context-menu';
import { Eye, CursorText, Pencil, X } from '@/components/icons';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { useComposerEdits } from '@/hooks/use-composer-edits';
import type { ComposerAttachment } from './composer-attachments';
import { RenameAttachmentDialog } from "@/components/email/rename-attachment-dialog";
import { captureVisibleAnchorRect, pointAnchorRect, type PopoverAnchorRect } from "@/components/ui/anchored-popover";
import { FilePreviewModal } from "@/components/files/file-preview-modal";
import { saveBlobAs } from "@/lib/download-guard";
import { ComposerAttachmentList } from "@/components/email/composer-attachment-list";
import { unnamedAttachmentName } from "@/lib/attachment-name";
import { isFilePreviewable } from "@/lib/file-preview";

// A chip opens a preview once it has content (local File or an uploaded
// blob) and the type is previewable; never mid-upload.
const canPreviewChip = (att: ComposerAttachment) => !att.uploading && !att.error
  && (!!att.file || !!att.blobId)
  && isFilePreviewable(att.name, att.type);
// Renamed once it's there: not while it uploads, nor after it failed.
export const canRenameChip = (att: ComposerAttachment) => !att.uploading && !att.error;

export function useComposerAttachmentActions(
  attachments: ComposerAttachment[],
  composerClient: IJMAPClient | null | undefined,
  composerEdits: ReturnType<typeof useComposerEdits<ComposerAttachment>>,
  removeAttachment: (index: number) => void,
  renameAttachment: (index: number, name: string) => void,
) {
  const t = useTranslations('email_composer');
  const tEdit = useTranslations('desktopEdit');
  const tFiles = useTranslations('files');
  const tRename = useTranslations('attachment_rename');
  const [previewAttachment, setPreviewAttachment] = useState<ComposerAttachment | null>(null);
  // The chip being renamed, and the right-click menu on a chip; both by index.
  const [renameIndex, setRenameIndex] = useState<number | null>(null);
  const [renameAnchor, setRenameAnchor] = useState<PopoverAnchorRect | null>(null);
  const attachmentMenu = useContextMenu<number>();

  const openRename = useCallback((index: number, trigger?: HTMLElement | null) => {
    setRenameAnchor(captureVisibleAnchorRect(trigger));
    setRenameIndex(index);
  }, []);

  // Inline preview for composer attachments, reusing the message viewer's
  // FilePreviewModal (so previewability and the open-in-new-tab safety gate are
  // handled there). Prefer the local File - no network - and fall back to the
  // uploaded blob (forwarded attachments, which carry only a blobId).
  const getPreviewAttachmentContent = useCallback(async () => {
    if (!previewAttachment) throw new Error('No attachment selected');
    if (previewAttachment.file) {
      return {
        blob: previewAttachment.file,
        contentType: previewAttachment.type || previewAttachment.file.type || 'application/octet-stream',
      };
    }
    if (composerClient && previewAttachment.blobId) {
      const blob = await composerClient.fetchBlob(previewAttachment.blobId, previewAttachment.name, previewAttachment.type);
      return { blob, contentType: previewAttachment.type || blob.type || 'application/octet-stream' };
    }
    throw new Error('No attachment content available');
  }, [previewAttachment, composerClient]);

  const handlePreviewAttachmentDownload = useCallback(async () => {
    if (!previewAttachment) return;
    if (previewAttachment.file) {
      // Asks the active account's device policy, as the preview's Download button does.
      saveBlobAs(previewAttachment.file, previewAttachment.name, { kind: 'attachment', subject: null });
      return;
    }
    if (composerClient && previewAttachment.blobId) {
      await composerClient.downloadBlob(previewAttachment.blobId, previewAttachment.name, previewAttachment.type);
    }
  }, [previewAttachment, composerClient]);

  const list = (
    <ComposerAttachmentList
      attachments={attachments}
      canPreview={canPreviewChip}
      canRename={canRenameChip}
      edits={composerEdits}
      onPreview={setPreviewAttachment}
      onRename={openRename}
      onRemove={removeAttachment}
      onContextMenu={attachmentMenu.openContextMenu}
    />
  );
  const dialogs = (
    <>
      {attachmentMenu.contextMenu.data !== null && attachments[attachmentMenu.contextMenu.data] && (() => {
        const index = attachmentMenu.contextMenu.data;
        const att = attachments[index];
        const pick = (action: () => void) => () => { attachmentMenu.closeContextMenu(); action(); };
        return (
          <ContextMenu ref={attachmentMenu.menuRef} isOpen={attachmentMenu.contextMenu.isOpen} position={attachmentMenu.contextMenu.position} onClose={attachmentMenu.closeContextMenu}>
            {canPreviewChip(att) && <ContextMenuItem icon={Eye} label={tFiles('preview')} onClick={pick(() => setPreviewAttachment(att))} />}
            {canRenameChip(att) && <ContextMenuItem icon={CursorText} label={tRename('rename_menu')} onClick={pick(() => { setRenameAnchor(pointAnchorRect(attachmentMenu.contextMenu.position.x, attachmentMenu.contextMenu.position.y)); setRenameIndex(index); })} />}
            {canRenameChip(att) && composerEdits.canEditChip(att) && (
              <ContextMenuItem icon={Pencil} label={tEdit('edit')} onClick={pick(() => void composerEdits.startEdit(att))} />
            )}
            <ContextMenuItem icon={X} label={att.uploading ? t('upload_cancel') : t('recipient_remove')} onClick={pick(() => removeAttachment(index))} />
          </ContextMenu>
        );
      })()}
      <RenameAttachmentDialog
        isOpen={renameIndex !== null && !!attachments[renameIndex]}
        name={(renameIndex !== null && (attachments[renameIndex]?.name || unnamedAttachmentName(attachments[renameIndex]?.type))) || ''}
        onClose={() => { setRenameIndex(null); setRenameAnchor(null); }}
        onRename={(name) => { if (renameIndex !== null) renameAttachment(renameIndex, name); }}
        anchorRect={renameAnchor}
      />
      {previewAttachment && (
        <FilePreviewModal
          name={previewAttachment.name}
          onClose={() => setPreviewAttachment(null)}
          onDownload={handlePreviewAttachmentDownload}
          getFileContent={getPreviewAttachmentContent}
        />
      )}
    </>
  );
  return { list, dialogs };
}
