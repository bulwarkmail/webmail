/**
 * What css-chrome.spec.ts loads into its page, bundled by esbuild: the
 * sanitizer's entry points that write a mail's CSS, and the frame's CSP.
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

declare global {
  interface Window {
    css: typeof api;
  }
}

const api = {
  emailIframeCsp,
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
