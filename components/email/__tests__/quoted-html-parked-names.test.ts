// @vitest-environment jsdom
// A quote's pictures are parked while it is shown and put back when it is stored: only what is parked is put back.
import { describe, expect, it } from 'vitest';
import { parkRemoteResources, restoreRemoteResources } from '@/lib/email-external-resources';
import { sanitizeComposerIslandHtml } from '@/lib/email-sanitization';

describe('putting parked pictures back', () => {
  it('restores the addresses it parked', () => {
    const html = '<img src="https://t.example/a.png" srcset="https://t.example/b.png 2x"><video poster="https://t.example/c.png"></video>'
      + '<table background="https://t.example/d.png"><tbody><tr><td style="background:url(https://t.example/e.png)">x</td></tr></tbody></table>';
    const { html: parked, parked: any } = parkRemoteResources(html);
    expect(any).toBe(true);
    const doc = (value: string) => new DOMParser().parseFromString(value, 'text/html');
    const attrs = (value: string) => Array.from(doc(value).querySelectorAll('*')).flatMap((el) => Array.from(el.attributes, (a) => `${el.tagName} ${a.name}=${a.value}`)).sort();
    expect(attrs(restoreRemoteResources(parked))).toEqual(attrs(html));
  });

  it('writes no other attribute a text names', () => {
    const html = '<img data-bulwark-remote-onerror="x()" src="cid:a"><a data-bulwark-remote-href="javascript:x()">y</a>';
    const restored = restoreRemoteResources(html);
    expect(restored).not.toMatch(/onerror|href|javascript/);
  });

  it('takes the app\'s own notes out of a quote or signature that comes in, and keeps the composer\'s', () => {
    const clean = sanitizeComposerIslandHtml('<p data-signature-block="1">x</p><img data-cid="a" data-bulwark-remote-src="https://t.example/a.png" data-bulwark-still="1" src="cid:a">');
    expect(clean).not.toContain('data-bulwark-');
    expect(clean).toContain('data-cid="a"');
    expect(clean).toContain('data-signature-block');
  });
});
