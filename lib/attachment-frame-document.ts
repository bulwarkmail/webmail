import { emailIframeCsp } from './email-sanitization';

/**
 * The document of a locked attachment-preview frame (sandbox="", srcdoc):
 * a message attached as .eml and an HTML attachment. The body is sanitised
 * like a mail body; the CSP is the network backstop, strict while remote
 * content is held back, and `head` adds the preview's own styles.
 */
export function attachmentFrameDocument(body: string, blockRemote: boolean, head = ''): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${emailIframeCsp(blockRemote)}"><meta name="referrer" content="no-referrer">${head}</head><body>${body}</body></html>`;
}
