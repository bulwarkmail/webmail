"use client";

import { useTranslations } from "next-intl";
import { AlertCircle, CursorText, Loader2, Pencil, X } from "@/components/icons";
import { TOUCH_HIT_AREA } from "@/components/ui/button";
import { attachmentIcon } from "@/components/email/attachment-chips";
import type { ComposerAttachment } from "@/components/email/composer-attachments";
import type { useComposerEdits } from "@/hooks/use-composer-edits";
import { attachmentsForDisplay } from "@/lib/compose/attachment-order";
import { cn } from "@/lib/cn";
import { formatFileSize } from "@/lib/file-size";

type ComposerEdits = ReturnType<typeof useComposerEdits<ComposerAttachment>>;

/**
 * The composer's attached files as chips under the body: name, size, upload
 * state, and the buttons to preview, rename, edit in another program and
 * remove each one. Nothing without files.
 */
export function ComposerAttachmentList({
  attachments,
  canPreview,
  canRename,
  edits,
  onPreview,
  onRename,
  onRemove,
  onContextMenu,
}: {
  attachments: ComposerAttachment[];
  canPreview: (att: ComposerAttachment) => boolean;
  canRename: (att: ComposerAttachment) => boolean;
  /** The desktop app's Edit (hooks/use-composer-edits.ts). */
  edits: Pick<ComposerEdits, 'hasUpdate' | 'update' | 'canEditChip' | 'startEdit'>;
  onPreview: (att: ComposerAttachment) => void;
  onRename: (index: number, trigger?: HTMLElement | null) => void;
  onRemove: (index: number) => void;
  onContextMenu: (event: React.MouseEvent, index: number) => void;
}) {
  const t = useTranslations('email_composer');
  const tUx = useTranslations('compose_ux');
  const tEdit = useTranslations('desktopEdit');
  const tRename = useTranslations('attachment_rename');
  if (attachments.length === 0) return null;
  return (
      <div className="px-4 py-2 border-t shrink-0">
        {attachments.length > 1 && (
          <p className="mb-1.5 text-xs text-muted-foreground tabular-nums" data-testid="composer-attachments-summary">
            {tUx('attachments_summary', {
              count: attachments.length,
              size: formatFileSize(attachments.reduce((sum, att) => sum + (att.size || 0), 0)),
            })}
          </p>
        )}
        <div
          // Every file shows, wrapping. Past four rows (two in a short
          // window) the list scrolls by itself: it sits outside the
          // body's scroller and can't shrink, and a few dozen files pushed
          // Send off the bottom. The height is whole rows of 2rem chips
          // with 0.5rem gaps, so no chip is cut in half (compose-p2-11);
          // the line above says how many there are. Failed files first.
          className="flex flex-wrap gap-2 max-h-[4.5rem] [@media(min-height:700px)]:max-h-[9.5rem] overflow-y-auto overscroll-contain [scrollbar-gutter:stable]"
          data-testid="composer-attachments"
        >
          {attachmentsForDisplay(attachments).map(({ att, index }) => {
            const previewable = canPreview(att);
            const label = (
              <>
                <span className="max-w-[150px] md:max-w-[200px] truncate">{att.name}</span>
                <span className="text-xs text-muted-foreground whitespace-nowrap">
                  ({formatFileSize(att.size)})
                </span>
                {/* State in words, not only a tint or a bar. */}
                {att.error ? (
                  <span className="text-xs font-medium whitespace-nowrap">{t('attachment_upload_failed')}</span>
                ) : att.uploading ? (
                  <span className="text-xs text-muted-foreground whitespace-nowrap tabular-nums" aria-hidden>
                    {typeof att.progress === 'number' ? `${att.progress}%` : t('attachment_uploading')}
                  </span>
                ) : null}
              </>
            );
            return (
            <div
              key={index}
              onContextMenu={(e) => onContextMenu(e, index)}
              className={cn(
                "relative flex items-center gap-2 px-3 py-1.5 rounded-md text-sm overflow-hidden",
                att.error ? "bg-red-500/10 text-red-600 dark:text-red-400" : "bg-muted text-foreground"
              )}
            >
              {att.uploading && (
                <div
                  className="absolute inset-0 pointer-events-none"
                  role="progressbar"
                  aria-label={att.name}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={typeof att.progress === 'number' ? att.progress : undefined}
                  aria-valuetext={typeof att.progress === 'number'
                    ? t('attachment_progress', { percent: att.progress })
                    : t('attachment_uploading')}
                >
                  <div className="h-full bg-primary/10 animate-pulse" />
                  {typeof att.progress === 'number' ? (
                    // Real byte progress from the transport; see
                    // ComposerAttachment.progress for who reports it.
                    <div
                      className="absolute bottom-0 start-0 h-0.5 bg-primary/60 transition-[width] duration-300 ease-out"
                      style={{ width: `${att.progress}%` }}
                    />
                  ) : (
                    <div className="absolute bottom-0 start-0 h-0.5 bg-primary/40 animate-[indeterminate_1.5s_ease-in-out_infinite]" style={{ width: '40%' }} />
                  )}
                </div>
              )}
              <div className="relative flex items-center gap-2">
                {att.uploading ? (
                  <Loader2 className="w-3 h-3 animate-spin flex-shrink-0" />
                ) : att.error ? (
                  <AlertCircle className="w-3 h-3 flex-shrink-0" />
                ) : (() => {
                  // The file's type, as the reader shows it.
                  const { icon: TypeIcon, className: typeIconClass } = attachmentIcon(att.type, att.name);
                  return <TypeIcon className={cn("w-3.5 h-3.5 flex-shrink-0", typeIconClass)} aria-hidden />;
                })()}
                {previewable ? (
                  <button
                    type="button"
                    onClick={() => onPreview(att)}
                    title={att.name}
                    className="flex items-center gap-2 min-w-0 hover:underline"
                  >
                    {label}
                  </button>
                ) : (
                  <div className="flex items-center gap-2 min-w-0">{label}</div>
                )}
                {edits.hasUpdate(att) && !att.uploading && (
                  <button
                    type="button"
                    onClick={() => void edits.update(att)}
                    className="-my-0.5 whitespace-nowrap text-xs font-medium text-primary hover:underline"
                    data-testid="composer-edit-update"
                  >
                    {tEdit('update')}
                  </button>
                )}
                {canRename(att) && (
                  <button
                    type="button"
                    onClick={(e) => onRename(index, e.currentTarget)}
                    className={cn("-my-0.5 hover:text-foreground text-muted-foreground min-w-6 min-h-6 flex items-center justify-center", TOUCH_HIT_AREA)}
                    title={tRename('rename')}
                    aria-label={tRename('rename_named', { name: att.name })}
                    data-testid="composer-rename"
                  >
                    <CursorText className="w-3 h-3" />
                  </button>
                )}
                {!att.uploading && !att.error && edits.canEditChip(att) && (
                  <button
                    type="button"
                    onClick={() => void edits.startEdit(att)}
                    className={cn("-my-0.5 hover:text-foreground text-muted-foreground min-w-6 min-h-6 flex items-center justify-center", TOUCH_HIT_AREA)}
                    title={tEdit('edit')}
                    aria-label={tEdit('edit_named', { name: att.name })}
                    data-testid="composer-edit"
                  >
                    <Pencil className="w-3 h-3" />
                  </button>
                )}
                <button
                  onClick={() => onRemove(index)}
                  className={cn("ms-0.5 -my-0.5 hover:text-destructive min-w-6 min-h-6 flex items-center justify-center", TOUCH_HIT_AREA)}
                  title={att.uploading ? t('upload_cancel') : t('recipient_remove')}
                  aria-label={att.uploading ? t('upload_cancel') : `${t('recipient_remove')} ${att.name}`}
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            </div>
            );
          })}
        </div>
      </div>
  );
}
