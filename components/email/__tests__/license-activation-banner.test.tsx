import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetStalwartSignInsForTests } from '@/lib/admin/stalwart-sign-in';
import { parseAuthenticationResults } from '@/lib/email-headers';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Email, Mailbox } from '@/lib/jmap/types';
import type { InstalledLicenseView } from '@/lib/license/types';
import { PHISHING_KEYWORD } from '@/lib/phishing-report';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';

const frame = vi.hoisted(() => ({ embedded: false }));
vi.mock('@/lib/iframe-bridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/iframe-bridge')>()),
  isEmbedded: () => frame.embedded,
}));
vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
  useIsMobile: () => false,
}));
vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ activeTour: null, startTour: vi.fn(), endTour: vi.fn(), registerStep: vi.fn() }),
}));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));
vi.mock('@/hooks/use-wopi-status', () => ({ useWopiStatus: () => ({ enabled: false }), canWopiOpen: () => false }));

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', NoopResizeObserver);

const { LicenseActivationBanner } = await import('../license-activation-banner');
const { EmailViewer } = await import('../email-viewer');
const { ConversationEmailBody } = await import('../thread-conversation-view');

const PAYLOAD = {
  v: 1 as const,
  id: 'lic_RglcHAf78zLSs1iA',
  customer: 'Junge Presse Niedersachsen e.V.',
  plan: 'standard',
  seats: 200,
  hosts: ['mail.deinejpn.de'],
  entitlements: ['advisories', 'lts', 'support'],
  issuedAt: '2026-12-19T16:41:00.000Z',
  validFrom: '2026-12-19T00:00:00.000Z',
  validUntil: '2028-01-02T00:00:00.000Z',
};

const LICENSE_TEXT = `# Bulwark licence\nBWL1.2026-1.${Buffer.from(JSON.stringify(PAYLOAD), 'utf8').toString('base64url')}.sig123\n`;

function installedView(over: Partial<InstalledLicenseView> = {}): InstalledLicenseView {
  return {
    ...PAYLOAD,
    validity: 'active',
    daysLeft: 300,
    testKey: false,
    hostCovered: true,
    cancelled: false,
    renews: false,
    ...over,
  };
}

function makeBlobClient(content = LICENSE_TEXT) {
  const fetchBlob = vi.fn().mockResolvedValue(new Blob([content], { type: 'text/plain' }));
  const client = new Proxy({ getAccountId: () => 'me', fetchBlob } as Record<string, unknown>, {
    get: (target, prop) => (prop in target ? target[prop as string] : prop === 'then' ? undefined : vi.fn().mockResolvedValue(null)),
  }) as unknown as IJMAPClient;
  return { client, fetchBlob };
}

function licenseEmail(over: Partial<Email> = {}): Email {
  return {
    id: 'e-lic',
    blobId: 'b-e-lic',
    threadId: 't-lic',
    mailboxIds: { inbox: true },
    keywords: { $seen: true },
    from: [{ name: 'Bulwark', email: 'noreply@bulwarkmail.org' }],
    to: [{ email: 'technik@deinejpn.de' }],
    subject: 'Ihre Bulwark-Lizenz',
    receivedAt: '2026-12-19T16:41:00Z',
    preview: 'Vielen Dank',
    hasAttachment: true,
    size: 1024,
    textBody: [{ partId: '1', type: 'text/plain' }],
    htmlBody: [],
    bodyValues: { '1': { value: 'Vielen Dank', isTruncated: false } },
    attachments: [
      { partId: '2', blobId: 'blob-lic', name: 'bulwark-lic_RglcHAf78z.lic', type: 'application/octet-stream', size: LICENSE_TEXT.length, disposition: 'attachment' },
    ],
    authenticationResults: parseAuthenticationResults([
      'mx.deinejpn.de; spf=pass smtp.mailfrom=bulwarkmail.org; dkim=pass header.d=bulwarkmail.org; dmarc=pass header.from=bulwarkmail.org',
    ]),
    authenticationResultsOnReceipt: true,
    ...over,
  } as unknown as Email;
}

const mailboxes = [{ id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } }] as unknown as Mailbox[];

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const follows = (a: Element, b: Element) => !!(b.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING);

const originalFetch = globalThis.fetch;

beforeEach(() => {
  resetStalwartSignInsForTests();
  vi.stubGlobal('ResizeObserver', NoopResizeObserver);
  useAccountStore.setState({ accounts: [], activeAccountId: null } as never);
  useAuthStore.setState({ isDemoMode: false, activeAccountId: null } as never);
  useSettingsStore.setState({ markAsReadDelay: -1, externalContentPolicy: 'ask', hideInlineImageAttachments: true, mailViewMode: 'html' });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('LicenseActivationBanner', () => {
  it('stays hidden for non-admins without calling /api/admin/license or fetchBlob', async () => {
    const fetchMock = vi.fn(async (_input: unknown) => jsonResponse({
      enabled: true,
      authenticated: false,
      stalwartAdmin: false,
      stalwartAutoLogin: false,
    }));
    vi.stubGlobal('fetch', fetchMock);
    const { client, fetchBlob } = makeBlobClient();

    const { container } = render(
      <LicenseActivationBanner
        attachment={{ name: 'bulwark.lic', size: LICENSE_TEXT.length, blobId: 'blob-lic' }}
        blobClient={client}
        blobAccountId="acc-1"
      />,
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(container.firstChild).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/admin/license'))).toBe(false);
    expect(fetchBlob).not.toHaveBeenCalled();
  });

  it('stays hidden for an authenticated delegated admin', async () => {
    const fetchMock = vi.fn(async (_input: unknown) => jsonResponse({
      enabled: true,
      authenticated: true,
      permissions: ['users.read'],
    }));
    vi.stubGlobal('fetch', fetchMock);
    const { client, fetchBlob } = makeBlobClient();

    const { container } = render(
      <LicenseActivationBanner
        attachment={{ name: 'bulwark.lic', size: LICENSE_TEXT.length, blobId: 'blob-lic' }}
        blobClient={client}
        blobAccountId="acc-1"
      />,
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(container.firstChild).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/admin/license'))).toBe(false);
    expect(fetchBlob).not.toHaveBeenCalled();
  });

  it('stays hidden when auto-login returns a delegated session', async () => {
    const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/admin/auth') && init?.method === 'POST') {
        return jsonResponse({ ok: true, permissions: ['users.read'] });
      }
      if (url.includes('/api/admin/auth')) {
        return jsonResponse({ enabled: true, authenticated: false, stalwartAdmin: true, stalwartAutoLogin: true });
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal('fetch', fetchMock);
    const { client, fetchBlob } = makeBlobClient();

    const { container } = render(
      <LicenseActivationBanner
        attachment={{ name: 'bulwark.lic', size: LICENSE_TEXT.length, blobId: 'blob-lic' }}
        blobClient={client}
        blobAccountId="acc-1"
      />,
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(container.firstChild).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/admin/license'))).toBe(false);
    expect(fetchBlob).not.toHaveBeenCalled();
  });

  it('shows sign-in prompt and admin link for a password-mode Stalwart admin', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      enabled: true,
      authenticated: false,
      stalwartAdmin: true,
      stalwartAutoLogin: false,
    })));
    const { client, fetchBlob } = makeBlobClient();

    render(
      <LicenseActivationBanner
        attachment={{ name: 'bulwark.lic', size: LICENSE_TEXT.length, blobId: 'blob-lic' }}
        blobClient={client}
        blobAccountId="acc-1"
      />,
    );

    const banner = await screen.findByTestId('license-activation-banner');
    expect(banner.textContent).toContain('sign_in_prompt');
    const link = screen.getByRole('link', { name: 'sign_in_admin' }) as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/admin/license');
    expect(screen.queryByTestId('license-activate-button')).toBeNull();
    expect(fetchBlob).not.toHaveBeenCalled();
  });

  it('auto-signs in, reads the shared mailbox blob, installs on click, and focuses confirmation status', async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      if (url.includes('/api/admin/auth') && method === 'GET') {
        return jsonResponse({ enabled: true, authenticated: false, stalwartAdmin: true, stalwartAutoLogin: true });
      }
      if (url.includes('/api/admin/auth') && method === 'POST') {
        return jsonResponse({ ok: true });
      }
      if (url.includes('/api/admin/license') && method === 'GET') {
        return jsonResponse({ license: null });
      }
      if (url.includes('/api/admin/license') && method === 'POST') {
        return jsonResponse({ ok: true, synced: true });
      }
      return jsonResponse({}, 404);
    }));
    const { client, fetchBlob } = makeBlobClient();

    render(
      <LicenseActivationBanner
        attachment={{ name: 'bulwark.lic', type: 'application/octet-stream', size: LICENSE_TEXT.length, blobId: 'blob-shared' }}
        blobClient={client}
        blobAccountId="shared-box-1"
      />,
    );

    const activate = await screen.findByTestId('license-activate-button');
    expect(activate.textContent).toContain('activate');
    expect(screen.getByTestId('license-activation-banner').textContent).toContain('details');
    expect(fetchBlob).toHaveBeenCalledWith(
      'blob-shared',
      'bulwark.lic',
      'application/octet-stream',
      'shared-box-1',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    await act(async () => { fireEvent.click(activate); });

    const status = await screen.findByRole('status');
    expect(status.textContent).toContain('activated');
    expect(document.activeElement).toBe(status);
    expect(screen.getByRole('link', { name: 'open_admin' }).getAttribute('href')).toBe('/admin/license');
    expect(calls.find((c) => c.url.includes('/api/admin/license') && c.method === 'POST')?.body).toEqual({
      action: 'install',
      license: LICENSE_TEXT,
      via: 'mail',
    });
  });

  it('shows already_active with no activate button when the same licence is installed', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      if (String(input).includes('/api/admin/auth')) return jsonResponse({ enabled: true, authenticated: true });
      return jsonResponse({ license: installedView() });
    }));
    const { client } = makeBlobClient();

    render(
      <LicenseActivationBanner
        attachment={{ name: 'bulwark.lic', size: LICENSE_TEXT.length, blobId: 'blob-lic' }}
        blobClient={client}
        blobAccountId="acc-1"
      />,
    );

    const banner = await screen.findByTestId('license-activation-banner');
    expect(banner.textContent).toContain('already_active');
    expect(screen.queryByTestId('license-activate-button')).toBeNull();
    expect(screen.getByRole('link', { name: 'open_admin' }).getAttribute('href')).toBe('/admin/license');
  });

  it('shows newer_active with no activate button when a newer issue is installed', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      if (String(input).includes('/api/admin/auth')) return jsonResponse({ enabled: true, authenticated: true });
      return jsonResponse({ license: installedView({ issuedAt: '2027-02-01T00:00:00.000Z' }) });
    }));
    const { client } = makeBlobClient();

    render(
      <LicenseActivationBanner
        attachment={{ name: 'bulwark.lic', size: LICENSE_TEXT.length, blobId: 'blob-lic' }}
        blobClient={client}
        blobAccountId="acc-1"
      />,
    );

    const banner = await screen.findByTestId('license-activation-banner');
    expect(banner.textContent).toContain('newer_active');
    expect(screen.queryByTestId('license-activate-button')).toBeNull();
    expect(screen.getByRole('link', { name: 'open_admin' }).getAttribute('href')).toBe('/admin/license');
  });

  it('shows replaces_current and replace label when a different licence is installed', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      if (String(input).includes('/api/admin/auth')) return jsonResponse({ enabled: true, authenticated: true });
      return jsonResponse({ license: installedView({ id: 'lic_DifferentId123' }) });
    }));
    const { client } = makeBlobClient();

    render(
      <LicenseActivationBanner
        attachment={{ name: 'bulwark.lic', size: LICENSE_TEXT.length, blobId: 'blob-lic' }}
        blobClient={client}
        blobAccountId="acc-1"
      />,
    );

    const banner = await screen.findByTestId('license-activation-banner');
    expect(banner.textContent).toContain('replaces_current');
    expect(screen.getByTestId('license-activate-button').textContent).toContain('replace');
  });

  it('shows server error with Retry button and succeeds on retry', async () => {
    let attempts = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/admin/auth')) return jsonResponse({ enabled: true, authenticated: true });
      if (url.includes('/api/admin/license') && init?.method === 'POST') {
        attempts++;
        if (attempts === 1) return jsonResponse({ error: 'Signature verification failed.' }, 400);
        return jsonResponse({ ok: true, synced: true });
      }
      return jsonResponse({ license: null });
    }));
    const { client } = makeBlobClient();

    render(
      <LicenseActivationBanner
        attachment={{ name: 'bulwark.lic', size: LICENSE_TEXT.length, blobId: 'blob-lic' }}
        blobClient={client}
        blobAccountId="acc-1"
      />,
    );

    const activate = await screen.findByTestId('license-activate-button');
    fireEvent.click(activate);
    const banner = await screen.findByTestId('license-activation-banner');
    expect(banner.textContent).toContain('Signature verification failed.');
    expect(screen.getByRole('button', { name: 'retry' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'retry' }));
    expect((await screen.findByRole('status')).textContent).toContain('activated');
  });

  it('re-runs signInAsStalwartAdmin once on 401 POST for auto-login sessions', async () => {
    let authPosts = 0;
    let installPosts = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/api/admin/auth') && method === 'GET') {
        return jsonResponse({ enabled: true, authenticated: true, stalwartAdmin: true, stalwartAutoLogin: true });
      }
      if (url.includes('/api/admin/auth') && method === 'POST') {
        authPosts++;
        return jsonResponse({ ok: true });
      }
      if (url.includes('/api/admin/license') && method === 'POST') {
        installPosts++;
        if (installPosts === 1) return jsonResponse({ error: 'Session expired' }, 401);
        return jsonResponse({ ok: true, synced: true });
      }
      return jsonResponse({ license: null });
    }));
    const { client } = makeBlobClient();

    render(
      <LicenseActivationBanner
        attachment={{ name: 'bulwark.lic', size: LICENSE_TEXT.length, blobId: 'blob-lic' }}
        blobClient={client}
        blobAccountId="acc-1"
      />,
    );

    const activate = await screen.findByTestId('license-activate-button');
    fireEvent.click(activate);
    expect((await screen.findByRole('status')).textContent).toContain('activated');
    expect(authPosts).toBe(1);
    expect(installPosts).toBe(2);
  });

  it('falls back to needs-login on 401 POST without auto-login', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/api/admin/auth')) {
        return jsonResponse({ enabled: true, authenticated: true, stalwartAdmin: true, stalwartAutoLogin: false });
      }
      if (url.includes('/api/admin/license') && method === 'POST') {
        return jsonResponse({ error: 'Session expired' }, 401);
      }
      return jsonResponse({ license: null });
    }));
    const { client } = makeBlobClient();

    render(
      <LicenseActivationBanner
        attachment={{ name: 'bulwark.lic', size: LICENSE_TEXT.length, blobId: 'blob-lic' }}
        blobClient={client}
        blobAccountId="acc-1"
      />,
    );

    const activate = await screen.findByTestId('license-activate-button');
    fireEvent.click(activate);
    expect((await screen.findByTestId('license-activation-banner')).textContent).toContain('sign_in_prompt');
    expect(screen.getByRole('link', { name: 'sign_in_admin' }).getAttribute('href')).toBe('/admin/license');
  });

  it('draws what the message showed last while the checks run again', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      if (String(input).includes('/api/admin/auth')) return jsonResponse({ enabled: true, authenticated: true });
      return jsonResponse({ license: null });
    }));
    const { client } = makeBlobClient();
    const props = {
      attachment: { name: 'bulwark.lic', size: LICENSE_TEXT.length, blobId: 'blob-lic' },
      blobClient: client,
      blobAccountId: 'acc-1',
      rememberAs: { scope: 'login-remember', emailKey: 'e-remember' },
    };
    const first = render(<LicenseActivationBanner {...props} />);
    expect(first.container.firstChild).toBeNull();
    expect(await screen.findByTestId('license-activate-button')).toBeTruthy();
    first.unmount();

    // The next open: the checks don't answer yet, the banner is there at once.
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
    render(<LicenseActivationBanner {...props} />);
    expect(screen.getByTestId('license-activation-banner').textContent).toContain('prompt');
    expect(screen.getByTestId('license-activation-banner').textContent).toContain('details');
    expect(screen.getByTestId('license-activate-button')).toBeDisabled();
  });
});

describe('EmailViewer and ConversationEmailBody integration', () => {
  it('renders the banner after attachments with notice and list-avoid marks in EmailViewer', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      if (String(input).includes('/api/admin/auth')) return jsonResponse({ enabled: true, authenticated: true });
      return jsonResponse({ license: null });
    }));
    const { client } = makeBlobClient();
    useAuthStore.setState({ client } as never);

    const { container } = render(
      <EmailViewer email={licenseEmail()} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" />,
    );

    const banner = await screen.findByTestId('license-activation-banner');
    const strip = container.querySelector('[data-testid="reader-attachments"]')!;
    expect(follows(banner, strip)).toBe(true);
    expect(banner.hasAttribute('data-reader-notice')).toBe(true);
    expect(banner.closest('[data-plugin-list-avoid]')).not.toBeNull();
    expect(banner.firstElementChild?.tagName.toLowerCase()).toBe('svg');
    expect(banner.querySelector('.shadow-sm, .rounded-full')).toBeNull();
    for (let el: HTMLElement | null = screen.getByText('prompt'); el && el !== banner; el = el.parentElement) {
      expect(el.className).not.toMatch(/\btext-(success|warning|destructive|info|primary)\b/);
    }
  });

  it('stays hidden for spoofed DMARC-fail, phishing, and ordinary emails in EmailViewer', async () => {
    const fetchMock = vi.fn(async (_input: unknown) => jsonResponse({ enabled: true, authenticated: true }));
    vi.stubGlobal('fetch', fetchMock);
    const { client } = makeBlobClient();
    useAuthStore.setState({ client } as never);

    const spoofed = licenseEmail({
      id: 'e-spoof',
      authenticationResults: parseAuthenticationResults([
        'mx.deinejpn.de; spf=fail smtp.mailfrom=evil.example; dkim=fail header.d=evil.example; dmarc=fail header.from=bulwarkmail.org',
      ]),
    });
    const phishing = licenseEmail({ id: 'e-phish', keywords: { $seen: true, [PHISHING_KEYWORD]: true } });
    const ordinary = licenseEmail({ id: 'e-ord', from: [{ email: 'alice@example.org' }] });

    for (const email of [spoofed, phishing, ordinary]) {
      const { unmount } = render(
        <EmailViewer email={email} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" />,
      );
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      expect(screen.queryByTestId('license-activation-banner')).toBeNull();
      unmount();
    }
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/admin/'))).toBe(false);
  });

  it('renders the banner for an admin in ConversationEmailBody', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      if (String(input).includes('/api/admin/auth')) return jsonResponse({ enabled: true, authenticated: true });
      return jsonResponse({ license: null });
    }));
    const { client } = makeBlobClient();
    useAuthStore.setState({ client } as never);

    render(<ConversationEmailBody email={licenseEmail()} allowExternal={false} onAllowExternal={() => {}} />);

    const banner = await screen.findByTestId('license-activation-banner');
    expect(banner.textContent).toContain('prompt');
    expect(banner.closest('[data-plugin-list-avoid]')).not.toBeNull();
    expect(screen.getByTestId('license-activate-button')).toBeTruthy();
  });
});

describe('LicenseActivationBanner: what installs a licence', () => {
  const posts: Array<Record<string, unknown>> = [];

  beforeEach(() => {
    posts.length = 0;
    frame.embedded = false;
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/admin/auth')) return jsonResponse({ enabled: true, authenticated: true });
      if (init?.method !== 'POST') return jsonResponse({ license: null });
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      posts.push(body);
      const license = { id: PAYLOAD.id, customer: PAYLOAD.customer, plan: 'standard', hosts: PAYLOAD.hosts, validUntil: PAYLOAD.validUntil };
      return jsonResponse(body.confirm ? { ok: true } : { ok: true, confirm: { license, hostCovered: false, replaces: false, current: null } });
    }));
  });

  afterEach(() => { frame.embedded = false; });

  const banner = () => (
    <LicenseActivationBanner
      attachment={{ name: 'bulwark.lic', size: LICENSE_TEXT.length, blobId: 'blob-lic' }}
      blobClient={makeBlobClient().client}
      blobAccountId="me"
    />
  );

  it('shows whose the licence is and installs it after the yes', async () => {
    render(banner());
    fireEvent.click(await screen.findByTestId('license-activate-button'));

    const question = await screen.findByTestId('license-question');
    expect(question.textContent).toContain(PAYLOAD.customer);
    expect(question.textContent).toContain(PAYLOAD.id);
    expect(screen.queryByRole('status')).toBeNull();

    await act(async () => { fireEvent.click(screen.getByTestId('license-confirm-button')); });
    expect(await screen.findByRole('status')).toBeTruthy();
    expect(posts.map((p) => p.confirm)).toEqual([undefined, PAYLOAD.id]);
  });

  it('offers no button that installs while another site frames the webmail', async () => {
    frame.embedded = true;
    render(banner());
    expect(await screen.findByRole('link', { name: 'open_admin' })).toBeTruthy();
    expect(screen.queryByTestId('license-activate-button')).toBeNull();
  });
});
