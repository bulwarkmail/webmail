/**
 * What css-chrome.spec.ts loads into its page, bundled by esbuild: the
 * sanitizer's entry points that write a mail's CSS, the frame's CSP and its
 * device-policy style.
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

declare global {
  interface Window {
    css: typeof api;
  }
}

const api = {
  attachmentFrameDocument,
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
