import { framePolicyStyle } from './device-frame';
import { emailIframeCsp } from './email-sanitization';

/** The device-policy switches an attachment preview's frame follows. */
export interface AttachmentFramePolicy {
  noPrint: boolean;
  noDownloads: boolean;
}

/**
 * The document of a locked attachment-preview frame (sandbox="", srcdoc):
 * a message attached as .eml and an HTML attachment. The body is sanitised
 * like a mail body; the CSP is the network backstop, strict while remote
 * content is held back, and `head` adds the preview's own styles.
 *
 * The device policy's rules come first, in the frame's policy layer as in
 * the reader frame (framePolicyStyle). The frame runs no script, so the
 * reader's drag and context-menu blocker can't run inside it, and the
 * page's handlers don't see events in it: this CSS is all that holds there.
 */
export function attachmentFrameDocument(body: string, blockRemote: boolean, policy: AttachmentFramePolicy, head = ''): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${emailIframeCsp(blockRemote)}"><meta name="referrer" content="no-referrer">${framePolicyStyle(policy.noPrint, policy.noDownloads)}${head}</head><body>${body}</body></html>`;
}
