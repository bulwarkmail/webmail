// A message frame's links only go live once the app has wired its link gate,
// and where the browser skips the gate's listener (WebKit, no allow-scripts)
// the links go through the open-link page or get no href at all.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HELD_HREF_ATTR, frameListenersRun, holdFrameLinks, releaseFrameLinks, splitFrameWebAddress } from '@/lib/email-frame-links';
import { gateMessageLink, resetLinkGateHolder } from '@/lib/link-gate-holder';
import { clearAllHooks, uiHooks } from '@/lib/plugin-hooks';

const BODY = [
  '<a id="web" href="https://site.example/a" target="_blank" rel="noopener noreferrer">web</a>',
  '<a id="app" href="/settings/accounts">app</a>',
  '<a id="data" href="data:text/html,x">data</a>',
  '<a id="cid" href="blob:http://localhost:3000/9f1c">part</a>',
  '<a id="mail" href="mailto:a@b.example">mail</a>',
  '<a id="tel" href="tel:+4930123">tel</a>',
  '<a id="frag" href="#top">top</a>',
  '<map><area id="area" href="https://map.example/" alt="map"></map>',
  '<a id="none">no href</a>',
].join('');

function frameDoc(html: string): Document {
  const doc = document.implementation.createHTMLDocument('frame');
  doc.body.innerHTML = html;
  return doc;
}

/** WebKit with a frame that may not run scripts: listeners register but never run. */
function asWebKit(doc: Document): Document {
  vi.spyOn(doc, 'addEventListener').mockImplementation(() => {});
  return doc;
}

afterEach(() => {
  vi.restoreAllMocks();
  resetLinkGateHolder();
});

describe('splitFrameWebAddress', () => {
  const longHost = 'accounts.example.com.' + 'a'.repeat(60) + '.attacker.test';
  it.each([
    [`https://${longHost}/login`, `https://${longHost}`, '/login'],
    ['https://accounts.example:pass@real.test/a@b', 'https://…@real.test', '/a@b'],
    ['https://xn--bcher-kva.example/catalog', 'https://xn--bcher-kva.example', '/catalog'],
    ['http://[2001:db8::1]:8080/a?b#c', 'http://[2001:db8::1]:8080', '/a?b#c'],
    ['https://x.co/a', 'https://x.co', '/a'],
  ])('keeps the authority separate for %s', (url, authority, rest) => {
    const parts = splitFrameWebAddress(url);
    expect(parts.authority).toBe(authority);
    expect(parts.path + parts.tail).toBe(rest);
  });

  it('reserves the end of a long path without borrowing from the host', () => {
    const path = '/' + 'x'.repeat(150) + '?last=123#anchor';
    const parts = splitFrameWebAddress('https://x.co' + path);
    expect(parts.authority).toBe('https://x.co');
    expect(parts.path + parts.tail).toBe(path);
    expect(parts.tail).toBe('?last=123#anchor');
  });
});

describe('holdFrameLinks', () => {
  it('leaves no link with an href in the frame HTML', () => {
    const held = frameDoc(holdFrameLinks(BODY));
    expect(held.querySelectorAll('a[href], area[href]')).toHaveLength(0);
    expect(held.getElementById('web')!.getAttribute(HELD_HREF_ATTR)).toBe('https://site.example/a');
    expect(held.getElementById('area')!.getAttribute(HELD_HREF_ATTR)).toBe('https://map.example/');
    expect(held.getElementById('none')!.hasAttribute(HELD_HREF_ATTR)).toBe(false);
  });

  it('returns HTML without links as it is', () => {
    expect(holdFrameLinks('<p>hi</p>')).toBe('<p>hi</p>');
  });
});

describe('frameListenersRun', () => {
  it('is true where the browser calls the listeners and false where it skips them', () => {
    expect(frameListenersRun(frameDoc(''))).toBe(true);
    expect(frameListenersRun(asWebKit(frameDoc('')))).toBe(false);
  });
});

describe('releaseFrameLinks', () => {
  // A middle click, "Open link in new tab" and a drag to the tab bar open
  // whatever href a link carries, past the click listener: a link the gate
  // would refuse must not get its address back (review O1).
  it('gives back only the hrefs the gate lets open where the click listener runs', () => {
    const doc = frameDoc(holdFrameLinks(BODY));
    expect(releaseFrameLinks(doc, gateMessageLink('e1'))).toBe('listener');
    const href = (id: string) => doc.getElementById(id)!.getAttribute('href');
    expect(href('web')).toBe('https://site.example/a');
    expect(href('area')).toBe('https://map.example/');
    expect(href('tel')).toBe('tel:+4930123');
    expect(href('mail')).toBe('mailto:a@b.example');
    expect(href('frag')).toBe('#top');
    for (const id of ['web', 'area', 'tel', 'mail', 'frag']) expect(doc.getElementById(id)!.hasAttribute(HELD_HREF_ATTR)).toBe(false);
    // The part, the app path and data: keep their address private, for the click listener.
    for (const id of ['app', 'data', 'cid']) expect(href(id)).toBeNull();
    expect(doc.getElementById('cid')!.getAttribute(HELD_HREF_ATTR)).toBe('blob:http://localhost:3000/9f1c');
    expect(doc.getElementById('app')!.getAttribute(HELD_HREF_ATTR)).toBe('/settings/accounts');
    // The keyboard still reaches the part.
    expect(doc.getElementById('cid')!.getAttribute('tabindex')).toBe('0');
    expect(doc.getElementById('cid')!.getAttribute('role')).toBe('link');
  });

  it('sends web links through the open-link page while a link check listens', () => {
    uiHooks.onBeforeExternalLink.register('check', () => true);
    try {
      const doc = frameDoc(holdFrameLinks(BODY));
      releaseFrameLinks(doc, gateMessageLink('e1'));
      const web = doc.getElementById('web')!;
      expect(web.getAttribute('href')).toMatch(/\/open-link#[0-9a-f]{32}$/);
      expect(web.getAttribute(HELD_HREF_ATTR)).toBe('https://site.example/a');
    } finally {
      clearAllHooks();
    }
  });

  it('routes web links through the open-link page and drops the rest where the listener is skipped', () => {
    const doc = asWebKit(frameDoc(holdFrameLinks(BODY)));
    expect(releaseFrameLinks(doc, gateMessageLink('e1'))).toBe('routed');
    const href = (id: string) => doc.getElementById(id)!.getAttribute('href');

    for (const id of ['web', 'area', 'tel']) {
      expect(href(id)).toMatch(/^http:\/\/localhost(?::\d+)?\/open-link#[0-9a-f]{32}$/);
    }
    expect(doc.getElementById('web')!.getAttribute('target')).toBe('_blank');
    expect(doc.getElementById('web')!.getAttribute('rel')).toBe('noopener noreferrer');
    // Each link has its own token.
    expect(href('web')).not.toBe(href('area'));
    // Nothing that would land inside the app, nor a cid: part's blob.
    for (const id of ['app', 'data', 'cid']) expect(href(id)).toBeNull();
    expect(href('mail')).toBe('mailto:a@b.example');
    expect(href('frag')).toBe('#top');
    expect(doc.querySelectorAll(`[${HELD_HREF_ATTR}]`)).toHaveLength(0);
  });

  it('leaves a link without an href when the route fails', () => {
    const doc = asWebKit(frameDoc(holdFrameLinks(BODY)));
    releaseFrameLinks(doc, () => { throw new Error('no'); });
    expect(doc.querySelectorAll('a[href], area[href]')).toHaveLength(0);
  });
});
