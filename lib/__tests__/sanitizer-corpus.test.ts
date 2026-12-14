/**
 * Runs a corpus of mail-shaped and hostile HTML through every sanitizer and
 * pins the output byte for byte. The corpus is the HTML from the sanitizer
 * tests plus script, event-handler, URL-scheme, CSS, SVG/MathML, <base>,
 * <meta refresh>, form, srcset, nested-table and mXSS shapes. Any change in
 * what a sanitizer lets through shows up as a snapshot diff.
 */
import { describe, it, expect } from 'vitest';
import corpus from './fixtures/sanitizer-corpus.json';
import {
  emailIframeCsp,
  sanitizeComposerIslandHtml,
  sanitizeEmailBodyForIframe,
  sanitizeEmailHtml,
  sanitizeEmailHtmlForIframe,
  sanitizeI18nHtml,
  sanitizePlainTextRenderedHtml,
  sanitizePluginBodyHtml,
  sanitizeSignatureHtml,
  sanitizeSignatureHtmlForDisplay,
} from '../email-sanitization';
import {
  collapseBlockedImageContainers,
  parkRemoteResources,
  restoreRemoteResources,
  stripExternalCssUrls,
  stripExternalStyleSheetCss,
  withoutAppOriginResources,
} from '../email-external-resources';

const PROXY = 'https://mail.example/api/remote-content/';

function runAll(input: string): Record<string, unknown> {
  const parked = parkRemoteResources(input, PROXY);
  return {
    sanitizeEmailHtml: sanitizeEmailHtml(input),
    sanitizeEmailHtmlForIframe: sanitizeEmailHtmlForIframe(input),
    sanitizeComposerIslandHtml: sanitizeComposerIslandHtml(input),
    bodyBlocked: sanitizeEmailBodyForIframe(input, true),
    bodyAllowed: sanitizeEmailBodyForIframe(input, false),
    bodyProxied: sanitizeEmailBodyForIframe(input, false, PROXY),
    sanitizeSignatureHtml: sanitizeSignatureHtml(input),
    sanitizeSignatureHtmlForDisplay: sanitizeSignatureHtmlForDisplay(input),
    sanitizePluginBodyHtml: sanitizePluginBodyHtml(input),
    sanitizeI18nHtml: sanitizeI18nHtml(input),
    sanitizePlainTextRenderedHtml: sanitizePlainTextRenderedHtml(input),
    parkRemoteResources: parked,
    restoreRemoteResources: restoreRemoteResources(parked.html),
    withoutAppOriginResources: withoutAppOriginResources(input, 'http://localhost:3000'),
    collapseBlockedImageContainers: collapseBlockedImageContainers(input),
    stripExternalCssUrls: stripExternalCssUrls(input),
    stripExternalStyleSheetCss: stripExternalStyleSheetCss(input),
  };
}

describe('sanitizer corpus', () => {
  it('has a corpus to run', () => {
    expect(corpus.length).toBeGreaterThan(400);
  });

  it.each((corpus as string[]).map((input, i) => [i, input] as const))('input %i', (_i, input) => {
    expect(runAll(input)).toMatchSnapshot();
  });

  it('keeps the frame CSP variants', () => {
    expect({
      blocked: emailIframeCsp(true),
      blockedFonts: emailIframeCsp(true, ['https://mail.example/fonts/', 'https://bad.example']),
      allowed: emailIframeCsp(false),
      proxied: emailIframeCsp(false, [], PROXY),
      proxiedBadBase: emailIframeCsp(false, [], 'https://mail.example'),
    }).toMatchSnapshot();
  });
});
