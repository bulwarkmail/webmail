import { isFilePreviewable, isMimeTypeSafeForInlinePreview } from "./file-preview";
import { openPreviewInNewWindow } from "./standalone-display";
import { saveBlobAs, type DownloadSubject } from "./download-guard";

/** The cid: part behind a blob: URL a message body points at (useCidBlobUrls). */
export interface CidPart {
  name: string;
  type?: string;
  blob: Blob;
}

export interface CidPartLinkOptions {
  /** Settings > Attachments: a click previews what can be previewed. */
  preview: boolean;
  /** The device policy turned downloads off: whatever can be previewed is, and nothing else opens. */
  downloadsOff: boolean;
  /** The message, for the download policy. */
  subject: DownloadSubject;
  /** Shows the part in the app when no window of its own can be opened (an installed app, #865). */
  showInApp?: (part: CidPart) => void;
}

/**
 * Open a blob: link the rendered body points at a cid: part. Blob URLs
 * inherit our origin, so it goes through the attachment chip's gate rather
 * than window.open() (GHSA-xvjh-v9c6-qcvc): inert previewable types open in
 * a tab, everything else (and any blob: URL we did not mint) is downloaded
 * under its part name, which the download policy may refuse.
 */
export function openCidPartLink(href: string, part: CidPart | undefined, options: CidPartLinkOptions): void {
  const previewable = !!part && isFilePreviewable(part.name, part.type) && isMimeTypeSafeForInlinePreview(part.type);
  if (part && previewable && (options.preview || options.downloadsOff)) {
    if (!openPreviewInNewWindow(href, options.subject, part.blob)) {
      if (options.showInApp) options.showInApp(part);
      else saveBlobAs(part.blob, part.name, { kind: 'attachment', subject: options.subject });
    }
    return;
  }
  saveBlobAs(href, part?.name || 'download', { kind: 'attachment', subject: options.subject });
}
