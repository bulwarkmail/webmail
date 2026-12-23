// @vitest-environment jsdom
// A printout shows the remote pictures the message shows, also when they load through this server.
import { describe, expect, it } from 'vitest';
import { sanitizeEmailBodyForIframe } from '@/lib/email-sanitization';
import { messagePrintHtml } from '../message-print-fields';

const BASE = `${window.location.origin}/api/remote-content/`;
const BODY = '<img src="https://cdn.example/a.png"><table background="https://cdn.example/b.png"><tr><td style="background:url(https://cdn.example/c.png)">x</td></tr></table>';
const sources = (html: string) => {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return [doc.querySelector('img')!.getAttribute('src'), doc.querySelector('table')!.getAttribute('background'), doc.querySelector('td')!.getAttribute('style')];
};

describe('the pictures of a printout', () => {
  it('stay when they load through this server', () => {
    const shown = sanitizeEmailBodyForIframe(BODY, false, BASE).html;
    for (const source of sources(messagePrintHtml(shown, BASE))) expect(source).toContain(BASE);
  });

  it('never come from any other address of the webmail', () => {
    const { origin } = window.location;
    const html = `<img src="${BASE}../auth/x"><table background="/api/x"><tr><td style="background:url(${origin}/api/remote-contentx/y)">x</td></tr></table>`;
    expect(sources(messagePrintHtml(html, BASE)).join(' ')).not.toMatch(/\/api\//);
  });

  it('stay blocked while the message\'s are', () => {
    expect(messagePrintHtml(sanitizeEmailBodyForIframe(BODY, true).html, BASE)).not.toContain('cdn.example');
  });
});
