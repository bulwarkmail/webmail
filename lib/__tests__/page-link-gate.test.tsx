// The open-link page asks the reader's tab what a routed message link opens
// and opens only that: the reader runs onBeforeExternalLink and the href
// check, and a token no tab holds opens nothing.
//
// Links the page draws itself (a plain-text body, LinkifiedText in calendar
// descriptions and team notes, the vacation preview) meet the plugins' link
// check on every way of opening them, as links in an HTML body do: while a
// check listens their href is the open-link page, so the browser's own menu,
// a middle click and a drag go through it, and a click opens the link's own
// address after the check.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { LINK_GATE_CHANNEL, isLinkGateRequest, linkGateToken, requestLinkGate, type LinkGateOutcome } from '@/lib/link-gate';
import { gatePageLinks, gatedLinkHref, resetLinkGateHolder } from '@/lib/link-gate-holder';
import { clearAllHooks, uiHooks } from '@/lib/plugin-hooks';
import { LinkifiedText } from '@/components/ui/linkified-text';

function ask(href: string): Promise<LinkGateOutcome> {
  return new Promise((resolve) => {
    requestLinkGate(linkGateToken(new URL(href).hash), (o) => { if (o.kind !== 'checking') resolve(o); }, 2000);
  });
}

afterEach(() => {
  clearAllHooks();
  resetLinkGateHolder();
  vi.restoreAllMocks();
});

function linkIn(html: string): { root: HTMLDivElement; link: HTMLAnchorElement } {
  const root = document.createElement('div');
  root.innerHTML = html;
  return { root, link: root.querySelector('a')! };
}

describe('gatePageLinks', () => {
  it('leaves links alone while no check listens', () => {
    const { root, link } = linkIn('<a href="https://site.example/a">site</a>');
    gatePageLinks(root);
    expect(link.getAttribute('href')).toBe('https://site.example/a');
  });

  it('points a web link at the open-link page, which asks the check about its own address', async () => {
    const seen: unknown[] = [];
    uiHooks.onBeforeExternalLink.register('p1', (ctx) => { seen.push(ctx); return { href: 'https://proxy.example/?u=a' }; });
    const { root, link } = linkIn('<a href="https://site.example/a">site</a> <a href="mailto:x@example.com">mail</a>');
    gatePageLinks(root, { emailId: 'e1' });
    expect(link.getAttribute('href')).toMatch(/\/open-link#[0-9a-f]{32}$/);
    expect(link.getAttribute('data-link-href')).toBe('https://site.example/a');
    expect(root.querySelector('a[href^="mailto:"]')).not.toBeNull();
    expect(await ask(link.href)).toEqual({ kind: 'open', href: 'https://proxy.example/?u=a' });
    expect(seen).toEqual([expect.objectContaining({ href: 'https://site.example/a', emailId: 'e1', text: 'site' })]);
  });

  it('gives the links their address back when the check goes', () => {
    const handle = uiHooks.onBeforeExternalLink.register('p1', () => true);
    const { root, link } = linkIn('<a href="https://site.example/a">site</a>');
    gatePageLinks(root);
    handle.dispose();
    gatePageLinks(root);
    expect(link.getAttribute('href')).toBe('https://site.example/a');
    expect(link.hasAttribute('data-link-href')).toBe(false);
  });
});

describe('LinkifiedText (calendar descriptions, team notes)', () => {
  it('gates its links, and a click checks the link\'s own address', async () => {
    const check = vi.fn(() => false);
    uiHooks.onBeforeExternalLink.register('p1', check);
    render(<LinkifiedText text="Join at https://meet.example/room" />);
    const link = screen.getByRole('link');
    await waitFor(() => expect(link.getAttribute('href')).toMatch(/\/open-link#/));
    await act(async () => { fireEvent.click(link); });
    expect(check).toHaveBeenCalledWith(expect.objectContaining({ href: 'https://meet.example/room' }));
  });

  it('gates links already on screen when a check starts', async () => {
    render(<LinkifiedText text="See https://site.example/b" />);
    const link = screen.getByRole('link');
    expect(link.getAttribute('href')).toBe('https://site.example/b');
    act(() => { uiHooks.onBeforeExternalLink.register('p1', () => true); });
    await waitFor(() => expect(link.getAttribute('href')).toMatch(/\/open-link#/));
  });
});

function askAll(href: string | null, timeoutMs = 2000): Promise<LinkGateOutcome[]> {
  const token = href ? linkGateToken(new URL(href).hash) : 'not-a-held-token-123';
  return new Promise((resolve) => {
    const seen: LinkGateOutcome[] = [];
    requestLinkGate(token, (outcome) => {
      seen.push(outcome);
      if (outcome.kind !== 'checking') resolve(seen);
    }, timeoutMs);
  });
}

describe('open-link page', () => {
  it('opens the address the reader lets through', async () => {
    const href = gatedLinkHref({ href: 'https://site.example/a', emailId: 'e1' });
    expect(await askAll(href)).toEqual([{ kind: 'checking' }, { kind: 'open', href: 'https://site.example/a' }]);
  });

  it('asks onBeforeExternalLink and opens its rewrite', async () => {
    const seen: unknown[] = [];
    uiHooks.onBeforeExternalLink.register('p1', (ctx) => { seen.push(ctx); return { href: 'https://proxy.example/?u=a' }; });
    const href = gatedLinkHref({ href: 'https://site.example/a', emailId: 'e1', text: 'web' });
    expect((await askAll(href)).at(-1)).toEqual({ kind: 'open', href: 'https://proxy.example/?u=a' });
    expect(seen).toEqual([expect.objectContaining({ href: 'https://site.example/a', emailId: 'e1', text: 'web' })]);
  });

  it('opens nothing when a plugin stops the link', async () => {
    uiHooks.onBeforeExternalLink.register('p1', () => false);
    const href = gatedLinkHref({ href: 'https://site.example/a' });
    expect((await askAll(href)).at(-1)).toEqual({ kind: 'not-opened' });
  });

  it('opens nothing for a token no tab holds', async () => {
    expect(await askAll(null, 100)).toEqual([{ kind: 'not-opened' }]);
  });

  it('opens nothing the href check refuses, whatever a tab answers', async () => {
    const token = '0123456789abcdef0123456789abcdef';
    const tab = new BroadcastChannel(LINK_GATE_CHANNEL);
    tab.onmessage = (event: MessageEvent) => {
      if (!isLinkGateRequest(event.data) || event.data.token !== token) return;
      tab.postMessage({ type: 'open-link-ack', id: event.data.id });
      tab.postMessage({ type: 'open-link-result', id: event.data.id, href: '/settings/accounts' });
    };
    try {
      const outcome = await new Promise((resolve) => {
        requestLinkGate(token, (o) => { if (o.kind !== 'checking') resolve(o); }, 2000);
      });
      expect(outcome).toEqual({ kind: 'not-opened' });
    } finally {
      tab.close();
    }
  });

  it('only takes a token from the fragment', () => {
    expect(linkGateToken('#0123456789abcdef0123456789abcdef')).toBe('0123456789abcdef0123456789abcdef');
    expect(linkGateToken('#<img src=x>')).toBe('');
    expect(linkGateToken('')).toBe('');
  });
});
