/**
 * What css-chrome.spec.ts loads into its page, bundled by esbuild: the
 * sanitizer's entry points that write a mail's CSS, the frame's CSP and its
 * device-policy style, and the reader's frame with its dark recolouring.
 */

import {
  emailIframeCsp,
  sanitizeComposerIslandHtml,
  sanitizeEmailBodyForIframe,
  sanitizeEmailHtml,
  sanitizePluginBodyHtml,
  sanitizeEmailHtmlForPreview,
  sanitizeSignatureHtmlForPreview,
} from '@/lib/email-sanitization';
import { parkRemoteResources, withoutAppOriginResources } from '@/lib/email-external-resources';
import { framePolicyStyle } from '@/lib/device-frame';
import { attachmentFrameDocument } from '@/lib/attachment-frame-document';
import { applyEmailDarkMode } from '@/lib/email-dark-mode';
import { buildEmailFrameDocument } from '@/lib/email-frame-document';

declare global {
  interface Window {
    css: typeof api;
  }
}

const api = {
  applyEmailDarkMode,
  attachmentFrameDocument,
  buildEmailFrameDocument,
  emailIframeCsp,
  framePolicyStyle,
  sanitizeComposerIslandHtml,
  sanitizeEmailBodyForIframe,
  sanitizePluginBodyHtml,
  sanitizeEmailHtml,
  sanitizeEmailHtmlForPreview,
  sanitizeSignatureHtmlForPreview,
  parkRemoteResources,
  withoutAppOriginResources,
};

window.css = api;
