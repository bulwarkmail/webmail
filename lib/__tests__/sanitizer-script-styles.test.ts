import { describe, expect, it } from 'vitest';
import {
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

const SANITIZERS: Record<string, (html: string) => string> = {
  sanitizeEmailHtml,
  sanitizeEmailHtmlForIframe,
  sanitizeComposerIslandHtml,
  bodyBlocked: (html) => sanitizeEmailBodyForIframe(html, true).html,
  bodyAllowed: (html) => sanitizeEmailBodyForIframe(html, false).html,
  bodyProxied: (html) => sanitizeEmailBodyForIframe(html, false, 'https://mail.example/api/remote-content/').html,
  sanitizeSignatureHtml,
  sanitizeSignatureHtmlForDisplay,
  sanitizePluginBodyHtml,
  sanitizeI18nHtml,
  sanitizePlainTextRenderedHtml,
};

const HOSTILE = [
  '<div style="color:red;background:url(javascript:alert(1))">x</div>',
  '<div style="color:red;background:url( \'JavaScript:alert(1)\')">x</div>',
  '<div style="color:red;background:url(vbscript:msgbox(1))">x</div>',
  '<div style="color:red;width:expression(alert(1))">x</div>',
  String.raw`<div style="color:red;width:e\78pression(alert(1))">x</div>`,
  '<div style="color:red;width:expr/**/ession(alert(1))">x</div>',
  String.raw`<span style="color:red;background:url(java\73 cript:alert(1))">x</span>`,
];

describe('script in style attributes', () => {
  for (const [name, sanitize] of Object.entries(SANITIZERS)) {
    it(`${name} drops it and keeps the rest of the style`, () => {
      for (const input of HOSTILE) {
        const out = sanitize(input);
        expect(out, input).not.toMatch(/expression|javascript|vbscript|\\78|\\73/i);
        if (/style=/.test(out)) expect(out, input).toContain('color:red');
      }
    });
  }

  it('leaves ordinary styles exactly as written', () => {
    const html = '<p style="color: #333; font: 14px/1.4 Arial, sans-serif; background: url(cid:logo) no-repeat">x</p>';
    expect(sanitizeEmailHtml(html)).toBe(html);
  });
});
