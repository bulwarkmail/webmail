import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEffect } from 'react';
import { act, render, renderHook, waitFor } from '@testing-library/react';

vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Acme Mail' }) }));

import { useDocumentTitle } from '@/hooks/use-document-title';
import { useAccountStore, type AccountEntry } from '@/stores/account-store';
import { PaneIdContext, ProTabFocusContext } from '@/hooks/use-pane-context';
import { setTitleBadge } from '@/lib/title-badge';

const account = (id: string, email: string) => ({ id, email }) as AccountEntry;

/**
 * What Next does on a client-side navigation: it renders the root layout's
 * metadata <title> again, after the new surface has mounted.
 */
function rerenderMetadataTitle(title = 'Acme Mail'): void {
  document.head.querySelectorAll('title').forEach((el) => el.remove());
  const el = document.createElement('title');
  el.textContent = title;
  document.head.appendChild(el);
}

/** A surface in a Pro shell tab, which stays mounted while hidden. */
function TitleProbe({ context }: { context: string }) {
  useDocumentTitle(context);
  return null;
}
function ProTab({ context, focused }: { context: string; focused: boolean }) {
  return (
    <PaneIdContext.Provider value="main">
      <ProTabFocusContext.Provider value={focused}>
        <TitleProbe context={context} />
      </ProTabFocusContext.Provider>
    </PaneIdContext.Provider>
  );
}

/** Drains MutationObserver callbacks. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

describe('useDocumentTitle', () => {
  beforeEach(() => {
    document.title = '';
    setTitleBadge(null);
    useAccountStore.setState({
      accounts: [account('a', 'jane@example.com'), account('b', 'joe@example.com')],
      activeAccountId: 'a',
    });
  });

  it('names the active account between the context and the app', () => {
    renderHook(() => useDocumentTitle('Calendar'));
    expect(document.title).toBe('Calendar - jane@example.com - Acme Mail');
  });

  it('leaves the account out of a page that is not about one', () => {
    renderHook(() => useDocumentTitle('Settings - Admin', { showAccount: false }));
    expect(document.title).toBe('Settings - Admin - Acme Mail');
  });

  it('follows an account switch', () => {
    renderHook(() => useDocumentTitle('Calendar'));
    act(() => useAccountStore.setState({ activeAccountId: 'b' }));
    expect(document.title).toBe('Calendar - joe@example.com - Acme Mail');
  });

  it('shows the account and the app when the surface adds no context', () => {
    renderHook(() => useDocumentTitle());
    expect(document.title).toBe('jane@example.com - Acme Mail');
  });

  it('shows the context and the app when no account is in view', () => {
    useAccountStore.setState({ accounts: [], activeAccountId: null });
    renderHook(() => useDocumentTitle('Settings'));
    expect(document.title).toBe('Settings - Acme Mail');
  });

  it('writes a title with runs of whitespace once instead of over and over', async () => {
    // The browser reads the title back with its whitespace collapsed, so it
    // never equals what was written. Count the writes, and stop a runaway
    // loop instead of hanging the test.
    const native = Object.getOwnPropertyDescriptor(Document.prototype, 'title')!;
    let writes = 0;
    Object.defineProperty(document, 'title', {
      configurable: true,
      get: () => native.get!.call(document),
      set: (value: string) => {
        writes += 1;
        if (writes > 20) throw new Error('the title is written over and over');
        native.set!.call(document, value);
      },
    });
    try {
      renderHook(() => useDocumentTitle('[Spam]  Offer\tinside '));
      expect(document.title).toBe('[Spam] Offer inside - jane@example.com - Acme Mail');
      expect(writes).toBe(1);
      // Next renders its metadata title again: the title is put back once.
      rerenderMetadataTitle();
      await settle();
      expect(document.title).toBe('[Spam] Offer inside - jane@example.com - Acme Mail');
      expect(writes).toBe(2);
    } finally {
      delete (document as { title?: string }).title;
    }
  });

  it('puts its title back when the metadata title is rendered again', async () => {
    renderHook(() => useDocumentTitle('Settings'));
    rerenderMetadataTitle();
    await waitFor(() => expect(document.title).toBe('Settings - jane@example.com - Acme Mail'));
  });

  it('leaves the title to the surface that set it last', async () => {
    renderHook(() => useDocumentTitle('Inbox'));
    renderHook(() => useDocumentTitle('Settings'));
    rerenderMetadataTitle();
    await waitFor(() => expect(document.title).toBe('Settings - jane@example.com - Acme Mail'));
    await settle();
    expect(document.title).toBe('Settings - jane@example.com - Acme Mail');
  });

  it('in the Pro shell, leaves the title to the focused tab', () => {
    const mail = render(<ProTab context="Inbox" focused />);
    const settings = render(<ProTab context="Settings" focused={false} />);
    expect(document.title).toBe('Inbox - jane@example.com - Acme Mail');

    mail.rerender(<ProTab context="Inbox" focused={false} />);
    settings.rerender(<ProTab context="Settings" focused />);
    expect(document.title).toBe('Settings - jane@example.com - Acme Mail');

    // New mail in the hidden Mail tab must not take the title back.
    mail.rerender(<ProTab context="Inbox (5)" focused={false} />);
    expect(document.title).toBe('Settings - jane@example.com - Acme Mail');
  });

  it('stops re-applying once unmounted', async () => {
    const { unmount } = renderHook(() => useDocumentTitle('Settings'));
    unmount();
    rerenderMetadataTitle('Sign in');
    await settle();
    expect(document.title).toBe('Sign in');
  });

  // Next's route announcer speaks the title on a navigation and keeps the
  // text. The mail app's title changes without one (a folder, the reader
  // closing), so the alert region held an old message's subject.
  describe("Next's route announcer", () => {
    // A test that fails before removing its region must not leave it to the next.
    afterEach(() => { document.querySelectorAll('next-route-announcer').forEach((host) => host.remove()); });

    function announcer(text: string, { styleFirst = false, role = 'alert' } = {}) {
      const host = document.createElement('next-route-announcer');
      const shadow = host.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = ':host { position: absolute }';
      if (styleFirst) shadow.appendChild(style);
      const region = document.createElement('div');
      region.setAttribute('role', role);
      region.appendChild(document.createTextNode(text));
      shadow.appendChild(region);
      document.body.appendChild(host);
      return { host, region, style };
    }

    it('is emptied when the title moves on from what it said', () => {
      const { host, region } = announcer('Re: Plans - jane@example.com - Acme Mail');
      const { rerender } = renderHook(({ context }) => useDocumentTitle(context), { initialProps: { context: 'Re: Plans' } });
      expect(region.textContent).toBe('Re: Plans - jane@example.com - Acme Mail');
      rerender({ context: 'Inbox' });
      expect(document.title).toBe('Inbox - jane@example.com - Acme Mail');
      expect(region.textContent).toBe('');
      // The text node stays for Next's next announcement.
      expect(region.childNodes).toHaveLength(1);
      host.remove();
    });

    it('finds the alert by its role, and leaves anything else in there alone', () => {
      const { host, region, style } = announcer('Re: Plans - jane@example.com - Acme Mail', { styleFirst: true });
      const { rerender } = renderHook(({ context }) => useDocumentTitle(context), { initialProps: { context: 'Re: Plans' } });
      rerender({ context: 'Inbox' });
      expect(style.textContent).toBe(':host { position: absolute }');
      expect(region.textContent).toBe('');
      host.remove();
    });

    it('does nothing without an alert in it', () => {
      const { host, region } = announcer('Re: Plans - jane@example.com - Acme Mail', { role: 'status' });
      const { rerender } = renderHook(({ context }) => useDocumentTitle(context), { initialProps: { context: 'Re: Plans' } });
      rerender({ context: 'Inbox' });
      expect(region.textContent).toBe('Re: Plans - jane@example.com - Acme Mail');
      host.remove();
    });

    // Right after a navigation the unread count or the account's name
    // arrives and changes the title of the same view: the announcement Next
    // just made for it stays.
    it('keeps a fresh announcement when the unread count arrives', () => {
      const { host, region } = announcer('Inbox - jane@example.com - Acme Mail');
      renderHook(() => useDocumentTitle('Inbox'));
      expect(document.title).toBe('Inbox - jane@example.com - Acme Mail');
      act(() => { setTitleBadge(3); });
      expect(document.title).toBe('(3) Inbox - jane@example.com - Acme Mail');
      expect(region.textContent).toBe('Inbox - jane@example.com - Acme Mail');
      host.remove();
    });

    // The browser collapses white space when it reads the title back, and
    // Next announces that; the title as built keeps the subject's two spaces.
    it('keeps a fresh announcement of a subject with a double space', () => {
      const { host, region } = announcer('Re: Budget - jane@example.com - Acme Mail');
      const { rerender } = renderHook(({ context }) => useDocumentTitle(context), { initialProps: { context: 'Re:  Budget' } });
      rerender({ context: 'Re:  Budget' });
      expect(region.textContent).toBe('Re: Budget - jane@example.com - Acme Mail');
      host.remove();
    });

    it('keeps a fresh announcement when the account name arrives', () => {
      useAccountStore.setState({ accounts: [] } as never);
      const { host, region } = announcer('Inbox - Acme Mail');
      const { rerender } = renderHook(() => useDocumentTitle('Inbox'));
      act(() => { useAccountStore.setState({ accounts: [account('a', 'jane@example.com')], activeAccountId: 'a' } as never); });
      rerender();
      expect(document.title).toBe('Inbox - jane@example.com - Acme Mail');
      expect(region.textContent).toBe('Inbox - Acme Mail');
      host.remove();
    });
  });

  describe('inside a wrapper that reads the count from the title', () => {
    it('leads with the unread count', () => {
      setTitleBadge(3);
      renderHook(() => useDocumentTitle('Calendar'));
      expect(document.title).toBe('(3) Calendar - jane@example.com - Acme Mail');
    });

    it('follows the count as mail comes in and is read', () => {
      renderHook(() => useDocumentTitle('Calendar'));
      expect(document.title).toBe('Calendar - jane@example.com - Acme Mail');
      act(() => setTitleBadge(4));
      expect(document.title).toBe('(4) Calendar - jane@example.com - Acme Mail');
      act(() => setTitleBadge(0));
      expect(document.title).toBe('(0) Calendar - jane@example.com - Acme Mail');
      act(() => setTitleBadge(null));
      expect(document.title).toBe('Calendar - jane@example.com - Acme Mail');
    });

    it('never writes the old count when the count and the page change together', async () => {
      setTitleBadge(3);
      const native = Object.getOwnPropertyDescriptor(Document.prototype, 'title')!;
      const writes: string[] = [];
      Object.defineProperty(document, 'title', {
        configurable: true,
        get: () => native.get!.call(document),
        set: (value: string) => {
          writes.push(value);
          native.set!.call(document, value);
        },
      });
      try {
        function Publisher({ count }: { count: number }) {
          useEffect(() => setTitleBadge(count), [count]);
          return null;
        }
        function Page({ context, count }: { context: string; count: number }) {
          return (
            <>
              <Publisher count={count} />
              <TitleProbe context={context} />
            </>
          );
        }
        const { rerender } = render(<Page context="Calendar" count={3} />);
        writes.length = 0;
        act(() => rerender(<Page context="Settings" count={4} />));
        await settle();
        expect(writes.filter((w) => w.startsWith('(3) '))).toEqual([]);
        expect(document.title).toBe('(4) Settings - jane@example.com - Acme Mail');
      } finally {
        delete (document as { title?: string }).title;
      }
    });

    it('keeps the count when the metadata title is rendered again', async () => {
      setTitleBadge(2);
      renderHook(() => useDocumentTitle('Settings'));
      rerenderMetadataTitle();
      await waitFor(() => expect(document.title).toBe('(2) Settings - jane@example.com - Acme Mail'));
    });
  });
});
