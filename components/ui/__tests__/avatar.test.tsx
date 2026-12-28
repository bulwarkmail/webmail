import { render, waitFor, act, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Avatar } from '../avatar';
import { useAuthStore } from '@/stores/auth-store';
import { useContactStore } from '@/stores/contact-store';
import { useAccountStore } from '@/stores/account-store';
import { failedSenderIcons, useFaviconRefreshStore } from '@/stores/favicon-refresh-store';
import { clearContactPhotoCache } from '@/lib/contact-photo-cache';
import type { ContactCard } from '@/lib/jmap/types';
import { setNoThirdPartyTraffic, setCustomFaviconUpstream } from '@/lib/third-party-mode';
import { useSettingsStore } from '@/stores/settings-store';

describe('Avatar', () => {
  it('renders initials from full name', () => {
    const { container } = render(<Avatar name="Alice Smith" />);
    expect(container.textContent).toBe('AS');
  });

  it('renders two letters from single-word name', () => {
    const { container } = render(<Avatar name="Alice" />);
    expect(container.textContent).toBe('AL');
  });

  describe('Han-character names', () => {
    // Unspaced Han names carry surname + given name in one string, so the
    // Western rule would show the surname and half the given name; the
    // given name itself is what reads naturally.
    it('shows the given name of a three-character name', () => {
      const { container } = render(<Avatar name="王阳明" />);
      expect(container.textContent).toBe('阳明');
    });

    it('shows both characters of a two-character name', () => {
      const { container } = render(<Avatar name="陈阳" />);
      expect(container.textContent).toBe('陈阳');
    });

    it('skips a compound surname', () => {
      const { container } = render(<Avatar name="司马光" />);
      expect(container.textContent).toBe('光');
      const { container: compoundLong } = render(<Avatar name="欧阳阳明" />);
      expect(compoundLong.textContent).toBe('阳明');
    });

    it('joins spaced Han segments before taking the given name', () => {
      const { container } = render(<Avatar name="王 阳明" />);
      expect(container.textContent).toBe('阳明');
    });

    it('keeps the Western rule for mixed or non-Han names', () => {
      const { container } = render(<Avatar name="Zhang San" />);
      expect(container.textContent).toBe('ZS');
      // Not every character is Han, so this is not a Han name; the Western
      // first-letter-of-each-word rule applies (王 has no uppercase).
      const { container: mixed } = render(<Avatar name="Kevin 王" />);
      expect(mixed.textContent).toBe('K王');
    });

    it('falls back to the Western rule for 4+ characters without a compound surname', () => {
      // A 4-character Han string's surname/given-name split is not guessable
      // (Japanese kanji names are 1+3 or 2+2), so slicing at a fixed point
      // would produce a cross-boundary pair like 田太 - neither 山田 the
      // surname nor 太郎 the given name. The plain leading characters are
      // the safer display.
      const { container } = render(<Avatar name="山田太郎" />);
      expect(container.textContent).toBe('山田');
      const { container: longer } = render(<Avatar name="亚历山大大帝" />);
      expect(longer.textContent).toBe('亚历');
    });

    it('pins the known 3-character trade-off: a 2+1 Japanese name slices cross-boundary', () => {
      // Chinese 1+2 is the dominant 3-character shape (this rule's reason to
      // exist) and Japanese 1+2 (林太郎 → 太郎) cuts the same way, but
      // Japanese 2+1 (田中実) cannot be told apart from Chinese 1+2 without a
      // surname dictionary. The majority case wins; this test documents the
      // accepted output rather than blessing it.
      const { container } = render(<Avatar name="田中実" />);
      expect(container.textContent).toBe('中実');
    });
  });

  it('reads the part before the @ as a name when there is no name', () => {
    const { container } = render(<Avatar email="bob@example.com" />);
    expect(container.textContent).toBe('BO');
    const { container: dotted } = render(<Avatar email="max.mustermann@example.com" />);
    expect(dotted.textContent).toBe('MM');
  });

  it('renders "?" when no name or email', () => {
    const { container } = render(<Avatar />);
    expect(container.textContent).toBe('?');
  });

  describe('one look per person', () => {
    const look = (el: Element) => {
      const div = (el as HTMLElement).firstElementChild as HTMLElement;
      return { text: div.textContent, color: div.style.backgroundColor };
    };

    afterEach(() => {
      useAccountStore.setState({ accounts: [] });
    });

    it('shows the same letters and colour whether the address comes as the name or the email', () => {
      // The message header passes no name, the contact card passes the address as the name.
      const header = look(render(<Avatar email="xaver@litzlbauer.de" disableImages />).container);
      const card = look(render(<Avatar name="xaver@litzlbauer.de" email="xaver@litzlbauer.de" disableImages />).container);
      const nameOnly = look(render(<Avatar name="Xaver@Litzlbauer.de" disableImages />).container);
      expect(card).toEqual(header);
      expect(nameOnly).toEqual(header);
    });

    it('keeps the colour of an address whether or not the name is known', () => {
      const named = look(render(<Avatar name="Xaver Litzlbauer" email="xaver@litzlbauer.de" disableImages />).container);
      const bare = look(render(<Avatar email="Xaver@litzlbauer.de" disableImages />).container);
      expect(named.color).toBe(bare.color);
      // Another address does get another colour.
      const other = look(render(<Avatar email="bob@example.com" disableImages />).container);
      expect(other.color).not.toBe(bare.color);
    });

    it('gives a signed-in account its account colour everywhere', () => {
      useAccountStore.setState({ accounts: [{ email: 'me@example.com', username: 'me', avatarColor: '#0d9488' } as never] });
      const { container } = render(<Avatar name="Me" email="ME@example.com" disableImages />);
      expect((container.firstElementChild as HTMLElement).style.backgroundColor).toBe('rgb(13, 148, 136)');
    });
  });

  describe('contact photos', () => {
    const jpeg = () => new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' });
    const fetchBlob = vi.fn(async () => jpeg());
    // Stalwart 1.0 returns the photo as a blob (contact/get.rs, EmbeddedBlobIds).
    const ann: ContactCard = {
      id: 'c1',
      addressBookIds: {},
      accountId: 'a',
      emails: { e0: { address: 'ann@example.com' } },
      media: { photo: { kind: 'photo', blobId: 'dbcAnn', mediaType: 'image/jpeg' } },
    };
    const img = (container: HTMLElement) => container.querySelector('img');

    beforeEach(() => {
      clearContactPhotoCache();
      fetchBlob.mockReset();
      fetchBlob.mockImplementation(async () => jpeg());
      vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:photo');
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
      useAuthStore.setState({ client: { fetchBlob } as never });
    });

    afterEach(() => {
      useAuthStore.setState({ client: null });
      useContactStore.setState({ contacts: [] });
      clearContactPhotoCache();
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    it('downloads a Stalwart 1.0 blob photo from the card\'s account', async () => {
      const { container } = render(
        <Avatar name="Ann" contactPhoto={{ blobId: 'dbcAnn', mediaType: 'image/jpeg', accountId: 'shared-1' }} />,
      );

      await waitFor(() => expect(img(container)?.getAttribute('src')).toBe('blob:photo'));
      expect(fetchBlob).toHaveBeenCalledWith('dbcAnn', 'photo', 'image/jpeg', 'shared-1');
    });

    it('shows a Stalwart 0.16 data: photo without downloading anything', () => {
      const { container } = render(<Avatar name="Ann" contactPhoto={{ uri: 'data:image/jpeg;base64,/9j/' }} />);
      expect(img(container)?.getAttribute('src')).toBe('data:image/jpeg;base64,/9j/');
      expect(fetchBlob).not.toHaveBeenCalled();
    });

    it('looks a sender up among the contacts and downloads one copy for every avatar', async () => {
      useContactStore.setState({ contacts: [ann] });
      const { container } = render(
        <>
          <Avatar name="Ann" email="Ann@Example.com" />
          <Avatar name="Ann" email="ann@example.com" />
        </>,
      );

      await waitFor(() => expect(container.querySelectorAll('img[src="blob:photo"]')).toHaveLength(2));
      expect(fetchBlob).toHaveBeenCalledTimes(1);
    });

    it('borrows no other card\'s photo when the contact has none', () => {
      useContactStore.setState({ contacts: [ann] });
      const { container } = render(<Avatar name="Other Ann" email="ann@example.com" contactPhoto={null} />);
      expect(img(container)).toBeNull();
      expect(fetchBlob).not.toHaveBeenCalled();
    });

    it('waits until the avatar is on screen', async () => {
      let report: ((entries: Array<{ target: Element; isIntersecting: boolean }>) => void) | undefined;
      vi.stubGlobal('IntersectionObserver', class {
        constructor(callback: typeof report) { report = callback; }
        observe() {}
        unobserve() {}
        disconnect() {}
      });
      const { container } = render(<Avatar name="Ann" contactPhoto={{ blobId: 'dbcAnn', mediaType: 'image/jpeg' }} />);
      expect(fetchBlob).not.toHaveBeenCalled();

      act(() => report?.([{ target: container.firstChild as Element, isIntersecting: true }]));

      await waitFor(() => expect(img(container)?.getAttribute('src')).toBe('blob:photo'));
      expect(fetchBlob).toHaveBeenCalledTimes(1);
    });

    it('shows initials when the download fails, after trying once more', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      fetchBlob.mockRejectedValue(new Error('Failed to fetch blob: 404'));
      const { container } = render(<Avatar name="Ann Lee" contactPhoto={{ blobId: 'dbcGone' }} />);

      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(fetchBlob).toHaveBeenCalledTimes(1);
      // The cache asks again after a second, since the server refuses a
      // download over its concurrency limit outright; then it gives up.
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect(fetchBlob).toHaveBeenCalledTimes(2);
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });

      expect(fetchBlob).toHaveBeenCalledTimes(2);
      expect(img(container)).toBeNull();
      expect(container.textContent).toBe('AL');
    });

    it.each([
      [4, 2],
      [8, 4],
    ])('downloads photos %i / 2 = %i at a time for a server with that maxConcurrentRequests', async (limit, atOnce) => {
      const pending: Array<() => void> = [];
      fetchBlob.mockImplementation(() => new Promise<Blob>((resolve) => pending.push(() => resolve(jpeg()))));
      useAuthStore.setState({ client: { fetchBlob, getMaxConcurrentRequests: () => limit } as never });

      render(<>{[0, 1, 2, 3, 4, 5].map((i) => <Avatar key={i} name="Ann" contactPhoto={{ blobId: `dbc${i}` }} />)}</>);
      await act(async () => {});

      expect(fetchBlob).toHaveBeenCalledTimes(atOnce);
      clearContactPhotoCache();
      pending.forEach((resolve) => resolve());
    });

    it('falls back to initials when a downloaded photo does not render', async () => {
      const { container } = render(<Avatar name="Ann Lee" contactPhoto={{ blobId: 'dbcSvg', mediaType: 'image/svg+xml' }} />);
      await waitFor(() => expect(img(container)).not.toBeNull());

      fireEvent.error(img(container)!);

      expect(img(container)).toBeNull();
      expect(container.textContent).toBe('AL');
    });

    it('downloads through the client of the card\'s login in multi-account mode', async () => {
      const otherFetch = vi.fn(async () => jpeg());
      const original = useAuthStore.getState().getClientForAccount;
      useAuthStore.setState({
        getClientForAccount: (id: string) => (id === 'other@host' ? { fetchBlob: otherFetch } as never : undefined),
      });
      try {
        const { container } = render(
          <Avatar name="Ann" contactPhoto={{ blobId: 'dbcAnn', mediaType: 'image/jpeg', localAccountId: 'other@host' }} />,
        );
        await waitFor(() => expect(img(container)?.getAttribute('src')).toBe('blob:photo'));
        expect(otherFetch).toHaveBeenCalledTimes(1);
        expect(fetchBlob).not.toHaveBeenCalled();
      } finally {
        useAuthStore.setState({ getClientForAccount: original });
      }
    });

    it("asks no other server when the card's login has no client, and tries again once it has one", async () => {
      const original = useAuthStore.getState().getClientForAccount;
      const otherFetch = vi.fn(async () => jpeg());
      let connected = false;
      useAuthStore.setState({
        getClientForAccount: (id: string) => (connected && id === 'other@host' ? { fetchBlob: otherFetch } as never : undefined),
      });
      try {
        const { container } = render(
          <Avatar name="Ann Lee" contactPhoto={{ blobId: 'dbcAnn', mediaType: 'image/jpeg', localAccountId: 'other@host' }} />,
        );
        await act(async () => {});
        // The active client belongs to another login, maybe another server.
        expect(fetchBlob).not.toHaveBeenCalled();
        expect(container.textContent).toBe('AL');

        // Nothing was remembered as a failure: once connected, the photo comes.
        connected = true;
        act(() => useAuthStore.setState({ client: { fetchBlob } as never }));
        await waitFor(() => expect(img(container)?.getAttribute('src')).toBe('blob:photo'));
        expect(otherFetch).toHaveBeenCalledTimes(1);
        expect(fetchBlob).not.toHaveBeenCalled();
      } finally {
        useAuthStore.setState({ getClientForAccount: original });
      }
    });

    it('downloads nothing when images are disabled', () => {
      render(<Avatar name="Ann" contactPhoto={{ blobId: 'dbcAnn' }} disableImages />);
      expect(fetchBlob).not.toHaveBeenCalled();
    });
  });

  // #960: a refresh must reach past the browser's two-week cache of the old
  // icon and retry domains whose favicon failed before.
  it('requests the sender favicon again after a refresh', () => {
    useFaviconRefreshStore.setState({ refreshedAt: 0 });
    const { container } = render(<Avatar name="Jan" email="jan@example.cz" />);
    const img = () => container.querySelector('img');
    expect(img()?.getAttribute('src')).toBe('/api/favicon?domain=example.cz');

    fireEvent.error(img()!);
    expect(img()).toBeNull();

    act(() => useFaviconRefreshStore.getState().refresh());
    const stamp = useFaviconRefreshStore.getState().refreshedAt;
    expect(stamp).toBeGreaterThan(0);
    expect(img()?.getAttribute('src')).toBe(`/api/favicon?domain=example.cz&v=${stamp}`);
  });

  describe('sender icons wait for their load', () => {
    beforeEach(() => {
      useFaviconRefreshStore.setState({ refreshedAt: 0 });
      useFaviconRefreshStore.getState().refresh();
      useFaviconRefreshStore.setState({ refreshedAt: 0 });
    });

    it('shows the initials on their colour until the icon has loaded, never a white circle', () => {
      const { container } = render(<Avatar name="Jan Novak" email="jan@icons.cz" />);
      const circle = container.firstElementChild as HTMLElement;
      const img = container.querySelector('img')!;
      expect(img.getAttribute('src')).toBe('/api/favicon?domain=icons.cz');
      expect(circle.textContent).toBe('JN');
      expect(circle.style.backgroundColor).not.toBe('rgb(255, 255, 255)');
      expect(img.hasAttribute('data-loaded')).toBe(false);

      Object.defineProperty(img, 'naturalWidth', { value: 32 });
      fireEvent.load(img);

      // The icon covers the initials from then on, on its own white ground.
      expect(img.hasAttribute('data-loaded')).toBe(true);
      expect(img.className).toContain('bg-white');
    });

    it('asks nothing for a domain an earlier visit found without an icon', () => {
      localStorage.setItem('bulwark-failed-sender-icons-v1', JSON.stringify([['favicon', 'noicon.cz', true, Date.now()]]));
      failedSenderIcons.reload();
      const { container } = render(<Avatar name="Jan" email="jan@noicon.cz" />);
      expect(container.querySelector('img')).toBeNull();
      expect(container.textContent).toBe('JA');
    });

    it('keeps a "no icon" answer for later visits, but not a failed load', async () => {
      const first = render(<Avatar name="Jan" email="jan@empty.cz" />);
      const img = first.container.querySelector('img')!;
      Object.defineProperty(img, 'naturalWidth', { value: 1 });
      fireEvent.load(img);
      fireEvent.error(render(<Avatar name="Eva" email="eva@offline.cz" />).container.querySelector('img')!);
      await Promise.resolve();

      failedSenderIcons.reload();
      expect(failedSenderIcons.get('favicon', 'empty.cz')).toBe(true);
      expect(failedSenderIcons.get('favicon', 'offline.cz')).toBeUndefined();
    });
  });

  // #903: no sender icons, and so no /api/favicon request, while third-party traffic is off.
  it('shows initials instead of the sender favicon in the no-third-party mode', () => {
    useFaviconRefreshStore.setState({ refreshedAt: 0 });
    setNoThirdPartyTraffic(true);
    try {
      const { container } = render(<Avatar name="Jan" email="jan@example.cz" />);
      expect(container.querySelector('img')).toBeNull();
      expect(container.textContent).toBe('JA');
    } finally {
      setNoThirdPartyTraffic(false);
    }
  });

  it('shows sender favicons in the mode when the admin configured an upstream', () => {
    useFaviconRefreshStore.setState({ refreshedAt: 0 });
    setCustomFaviconUpstream(true);
    setNoThirdPartyTraffic(true);
    try {
      const { container } = render(<Avatar name="Jan" email="jan@example.cz" />);
      expect(container.querySelector('img')?.getAttribute('src')).toBe('/api/favicon?domain=example.cz');
    } finally {
      setCustomFaviconUpstream(false);
      setNoThirdPartyTraffic(false);
    }
  });

  // #1439: a forged From must not get the real sender's logo or photo.
  describe('sender warning', () => {
    it('shows a shield instead of the favicon and the initials', () => {
      useFaviconRefreshStore.setState({ refreshedAt: 0 });
      const { container } = render(<Avatar name="PayPal" email="billing@paypal.com" senderWarning="Sender check failed" />);
      expect(container.querySelector('img')).toBeNull();
      expect(container.textContent).toBe('');
      expect(container.querySelector('svg')).not.toBeNull();
      expect((container.firstChild as HTMLElement).getAttribute('title')).toBe('PayPal (Sender check failed)');
    });

    it('downloads no contact photo for the claimed sender', () => {
      const fetchBlob = vi.fn();
      useAuthStore.setState({ client: { fetchBlob } as never });
      const { container } = render(<Avatar name="Ann" email="ann@example.com" contactPhoto={{ blobId: 'dbcAnn' }} senderWarning="Unverified sender" />);
      expect(container.querySelector('img')).toBeNull();
      expect(fetchBlob).not.toHaveBeenCalled();
    });

    it('shows the shield, not the brand logo, when both are given', () => {
      const { container } = render(<Avatar name="PayPal" email="billing@paypal.com" senderWarning="Sender check failed" brandDomain="paypal.com" />);
      expect(container.querySelector('img')).toBeNull();
    });
  });

  describe('brand logo (BIMI)', () => {
    beforeEach(() => {
      useFaviconRefreshStore.setState({ refreshedAt: 0 });
      useFaviconRefreshStore.getState().refresh();
      useFaviconRefreshStore.setState({ refreshedAt: 0 });
    });

    it('shows the logo of a domain the message passed DMARC for, before the favicon', () => {
      const { container } = render(<Avatar name="Brand" email="news@brand.org" brandDomain="brand.org" />);
      expect(container.querySelector('img')?.getAttribute('src')).toBe('/api/bimi?domain=brand.org');
    });

    it('asks for no logo without a DMARC pass', () => {
      const { container } = render(<Avatar name="Brand" email="news@brand.org" />);
      expect(container.querySelector('img')?.getAttribute('src')).toBe('/api/favicon?domain=brand.org');
    });

    it('asks for no logo when the avatar shows someone from another domain', () => {
      const { container } = render(<Avatar name="Ann" email="ann@other.org" brandDomain="brand.org" />);
      expect(container.querySelector('img')?.getAttribute('src')).toBe('/api/favicon?domain=other.org');
    });

    it('falls through to the favicon when the domain has no logo', () => {
      const { container } = render(<Avatar name="Brand" email="news@brand.org" brandDomain="brand.org" />);
      const img = container.querySelector('img')!;
      // /api/bimi answers a 1x1 placeholder when there is no logo.
      Object.defineProperty(img, 'naturalWidth', { value: 1 });
      fireEvent.load(img);
      expect(container.querySelector('img')?.getAttribute('src')).toBe('/api/favicon?domain=brand.org');
      // Other avatars of the domain don't ask again.
      const { container: second } = render(<Avatar name="Brand" email="news@brand.org" brandDomain="brand.org" />);
      expect(second.querySelector('img')?.getAttribute('src')).toBe('/api/favicon?domain=brand.org');
    });

    describe('of a domain below an organisational one', () => {
      const src = (container: HTMLElement) => container.querySelector('img')?.getAttribute('src');
      const sender = (exact?: boolean) => <Avatar name="Brand" email="hi@news.brand.org" brandDomain="news.brand.org" brandExact={exact} />;
      const answer = (container: HTMLElement, width: number) => {
        const img = container.querySelector('img')!;
        Object.defineProperty(img, 'naturalWidth', { value: width, configurable: true });
        fireEvent.load(img);
      };

      it('asks for that domain itself only when it may, and keeps the logo on screen meanwhile', () => {
        const { container, rerender } = render(sender());
        expect(src(container)).toBe('/api/bimi?domain=news.brand.org');
        answer(container, 192);
        const img = container.querySelector('img');
        rerender(sender(true));
        expect(src(container)).toBe('/api/bimi?domain=news.brand.org&exact=1');
        expect(container.querySelector('img')).toBe(img);
        expect(img?.hasAttribute('data-loaded')).toBe(true);
      });

      it('gives the domain\'s own logo, once it came, to the avatars that may not ask for it', () => {
        const { container: row } = render(sender());
        answer(row, 1);
        expect(src(row)).toBe('/api/favicon?domain=brand.org');
        const { container: reader } = render(sender(true));
        answer(reader, 192);
        expect(src(row)).toBe('/api/bimi?domain=news.brand.org&known=1');
        // The server no longer has it: the next source, and no more questions.
        answer(row, 1);
        expect(src(row)).toBe('/api/favicon?domain=brand.org');
        expect(src(render(sender()).container)).toBe('/api/favicon?domain=brand.org');
      });

      it('keeps asking for the domain\'s own logo when the server only could not look now', () => {
        answer(render(sender(true)).container, 192);
        const { container: row } = render(sender());
        const img = row.querySelector('img')!;
        Object.defineProperty(img, 'naturalHeight', { value: 2 });
        answer(row, 1);
        expect(src(row)).toBe('/api/favicon?domain=brand.org');
        vi.useFakeTimers({ now: Date.now() + 61_000 });
        try {
          expect(src(render(sender()).container)).toBe('/api/bimi?domain=news.brand.org&known=1');
        } finally {
          vi.useRealTimers();
        }
      });

      it('takes "no logo" of the organisational domain for no answer about the domain itself, but not the other way round', () => {
        answer(render(sender()).container, 1);
        const { container } = render(sender(true));
        expect(src(container)).toBe('/api/bimi?domain=news.brand.org&exact=1');
        answer(container, 1);
        expect(src(container)).toBe('/api/favicon?domain=brand.org');
        expect(src(render(<Avatar name="Brand" email="hi@news.brand.org" brandDomain="news.brand.org" />).container)).toBe('/api/favicon?domain=brand.org');
      });

      it('asks the same for an organisational domain either way', () => {
        for (const domain of ['brand.org', 'brand.com.bd', 'brand.uk.com']) {
          const { container } = render(<Avatar name="Brand" email={`news@${domain}`} brandDomain={domain} brandExact />);
          expect(src(container)).toBe(`/api/bimi?domain=${domain}`);
        }
      });
    });

    it('asks again after a minute when the server could not look now, and keeps nothing of it', () => {
      vi.useFakeTimers();
      try {
        const src = (container: HTMLElement) => container.querySelector('img')?.getAttribute('src') ?? null;
        const { container, rerender } = render(<Avatar name="Brand" email="news@busy.org" brandDomain="busy.org" />);
        // First the logo, then the favicon: both answer with the 1x2 placeholder.
        for (const asked of ['/api/bimi?domain=busy.org', '/api/favicon?domain=busy.org']) {
          expect(src(container)).toBe(asked);
          const img = container.querySelector('img')!;
          Object.defineProperties(img, { naturalWidth: { value: 1 }, naturalHeight: { value: 2 } });
          fireEvent.load(img);
        }
        expect(src(container)).toBeNull();
        expect(failedSenderIcons.get('bimi', 'busy.org')).toBeUndefined();
        expect(failedSenderIcons.get('favicon', 'busy.org')).toBeUndefined();
        rerender(<Avatar name="Brand Ltd" email="news@busy.org" brandDomain="busy.org" />);
        expect(src(container)).toBeNull();
        vi.advanceTimersByTime(61_000);
        rerender(<Avatar name="Brand" email="news@busy.org" brandDomain="busy.org" />);
        expect(src(container)).toBe('/api/bimi?domain=busy.org');
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps a contact photo first', async () => {
      clearContactPhotoCache();
      const fetchBlob = vi.fn(async () => new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' }));
      vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:photo');
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
      useAuthStore.setState({ client: { fetchBlob } as never });
      try {
        const { container } = render(<Avatar name="Ann" email="ann@brand.org" contactPhoto={{ blobId: 'dbcAnnBrand' }} brandDomain="brand.org" />);
        await waitFor(() => expect(container.querySelector('img')?.getAttribute('src')).toBe('blob:photo'));
      } finally {
        useAuthStore.setState({ client: null });
        clearContactPhotoCache();
        vi.restoreAllMocks();
      }
    });

    it('asks for no logo while sender icons are off', () => {
      useSettingsStore.setState({ senderFavicons: false });
      try {
        const { container } = render(<Avatar name="Brand" email="news@brand.org" brandDomain="brand.org" />);
        expect(container.querySelector('img')).toBeNull();
      } finally {
        useSettingsStore.setState({ senderFavicons: true });
      }
    });
  });

  describe('preferSharedContact and title', () => {
    afterEach(() => {
      useContactStore.setState({ contacts: [] });
    });

    it('uses the shared contact photo when preferSharedContact is true', () => {
      useContactStore.setState({
        contacts: [
          {
            id: 'personal',
            isShared: false,
            addressBookIds: { p: true },
            emails: { e0: { address: 'info@example.org' } },
            media: { photo: { kind: 'photo', uri: 'data:image/png;base64,PERSONAL' } },
          },
          {
            id: 'shared',
            isShared: true,
            addressBookIds: { s: true },
            emails: { e0: { address: 'info@example.org' } },
            media: { photo: { kind: 'photo', uri: 'data:image/png;base64,SHARED' } },
          },
        ] as never,
      });

      const sharedView = render(<Avatar name="Info" email="info@example.org" preferSharedContact />);
      expect(sharedView.container.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,SHARED');

      const defaultView = render(<Avatar name="Info" email="info@example.org" />);
      expect(defaultView.container.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,PERSONAL');
    });

    it('draws the picture of the last visit until the contacts are in, and drops it when they have none', async () => {
      const { rememberSharedPicture } = await import('@/lib/shared-account-picture');
      useAuthStore.setState({ activeAccountId: 'login-1' });
      useContactStore.setState({ contacts: [], contactsLoaded: false, error: null });
      await rememberSharedPicture('login-1', 'Team@Example.org', 'data:image/png;base64,TEAM');
      try {
        const { container } = render(<Avatar name="Team" email="team@example.org" preferSharedContact disableFavicon />);
        expect(container.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,TEAM');

        act(() => useContactStore.setState({ contactsLoaded: true }));
        expect(container.querySelector('img')).toBeNull();
        expect(container.textContent).toBe('TE');
      } finally {
        useAuthStore.setState({ activeAccountId: null });
        useContactStore.setState({ contactsLoaded: false });
      }
    });

    it('omits the title attribute when title is null', () => {
      const { container } = render(<Avatar name="Support" email="support@example.org" disableImages title={null} />);
      expect(container.firstElementChild?.hasAttribute('title')).toBe(false);
    });
  });

  describe('own picture across logins and aliases', () => {
    afterEach(async () => {
      const { clearOwnAccountPhotos } = await import('@/lib/own-account-photos');
      const { useIdentityStore } = await import('@/stores/identity-store');
      clearOwnAccountPhotos();
      useContactStore.setState({ contacts: [], contactsLoaded: false, accountClients: null });
      useAccountStore.setState({ accounts: [] });
      useIdentityStore.setState({ identities: [] });
      useAuthStore.setState({ activeAccountId: null, primaryIdentity: null });
    });

    it('prefers a personal card photo over a shared card even when the shared card comes first', () => {
      useContactStore.setState({
        contacts: [
          {
            id: 'shared',
            isShared: true,
            addressBookIds: { s: true },
            emails: { e0: { address: 'nora@example.org' } },
            media: { photo: { kind: 'photo', uri: 'data:image/png;base64,SHARED' } },
          },
          {
            id: 'personal',
            isShared: false,
            addressBookIds: { p: true },
            emails: { e0: { address: 'nora@example.org' } },
            media: { photo: { kind: 'photo', uri: 'data:image/png;base64,PERSONAL' } },
          },
        ] as never,
      });
      const { container } = render(<Avatar name="Nora" email="nora@example.org" disableFavicon />);
      expect(container.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,PERSONAL');
    });

    it('keeps each login showing its own picture in multi-login views and across switches', () => {
      useAccountStore.setState({
        accounts: [
          { id: 'acc-a', email: 'nora@work.example', username: 'nora@work.example', avatarColor: '#111111' } as never,
          { id: 'acc-b', email: 'nora@home.example', username: 'nora@home.example', avatarColor: '#222222' } as never,
        ],
      });
      useAuthStore.setState({ activeAccountId: 'acc-b' });
      useContactStore.setState({
        contactsLoaded: true,
        error: null,
        contacts: [{
          id: 'c-b',
          addressBookIds: { b: true },
          emails: { e0: { address: 'nora@home.example' } },
          media: { photo: { kind: 'photo', uri: 'data:image/png;base64,HOME' } },
        }],
      });

      // Render B while B is active: remembers B's own picture.
      const first = render(<Avatar name="Nora" email="nora@home.example" accountId="acc-b" disableFavicon />);
      expect(first.container.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,HOME');
      first.unmount();

      // Switch to A whose contacts include a different photo for B's address:
      // A gets A's picture, and B keeps B's own picture rather than A's card for B.
      act(() => {
        useAuthStore.setState({ activeAccountId: 'acc-a' });
        useContactStore.setState({
          contactsLoaded: true,
          error: null,
          contacts: [
            {
              id: 'c-a',
              addressBookIds: { a: true },
              emails: { e0: { address: 'nora@work.example' } },
              media: { photo: { kind: 'photo', uri: 'data:image/png;base64,WORK' } },
            },
            {
              id: 'c-a-for-b',
              addressBookIds: { a: true },
              emails: { e0: { address: 'nora@home.example' } },
              media: { photo: { kind: 'photo', uri: 'data:image/png;base64,WRONG' } },
            },
          ],
        });
      });

      const aView = render(<Avatar name="Nora" email="nora@work.example" accountId="acc-a" disableFavicon />);
      const bView = render(<Avatar name="Nora" email="nora@home.example" accountId="acc-b" disableFavicon />);
      expect(aView.container.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,WORK');
      expect(bView.container.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,HOME');
    });

    it('shows the active login picture on sent mail from an alias identity', async () => {
      const { useIdentityStore } = await import('@/stores/identity-store');
      useAuthStore.setState({
        activeAccountId: 'acc-a',
        primaryIdentity: { id: 'i1', name: 'Nora', email: 'nora@work.example' } as never,
      });
      useIdentityStore.setState({
        identities: [
          { id: 'i1', name: 'Nora', email: 'nora@work.example', mayDelete: false } as never,
          { id: 'i2', name: 'Nora Ops', email: 'ops@work.example', mayDelete: true } as never,
        ],
      });
      useContactStore.setState({
        contactsLoaded: true,
        contacts: [{
          id: 'c-me',
          addressBookIds: { a: true },
          emails: { e0: { address: 'nora@work.example' } },
          media: { photo: { kind: 'photo', uri: 'data:image/png;base64,WORK' } },
        }],
      });

      const { container } = render(<Avatar name="Nora Ops" email="ops@work.example" disableFavicon />);
      expect(container.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,WORK');
    });
  });
});
