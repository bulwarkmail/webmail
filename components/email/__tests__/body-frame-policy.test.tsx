// The body frame's sandbox and CSP, directive by directive, in both views
// and every remote-content mode. The byte-for-byte snapshots pin these too,
// but one `-u` accepts whatever they hold: these assertions say what may
// never loosen.
import { act, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

const PROXY = `${window.location.origin}/api/remote-content/`;
const proxy = vi.hoisted(() => ({ base: null as string | null }));
vi.mock('@/hooks/use-remote-content-proxy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/use-remote-content-proxy')>()),
  useRemoteContentProxyBase: () => proxy.base,
}));
vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
  useIsDesktop: () => true,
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

const { EmailViewer } = await import('../email-viewer');
const { ConversationEmailBody } = await import('../thread-conversation-view');
const { useAuthStore } = await import('@/stores/auth-store');
const { useSettingsStore } = await import('@/stores/settings-store');

const client = new Proxy({ getAccountId: () => 'me' } as Record<string, unknown>, {
  get: (target, prop) => (prop in target ? target[prop as string] : prop === 'then' ? undefined : vi.fn().mockResolvedValue(null)),
}) as unknown as IJMAPClient;
const mailboxes = [{ id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } }] as unknown as Mailbox[];
const email = {
  id: 'm1', blobId: 'b1', threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true },
  from: [{ name: 'Sender', email: 'sender@t.example' }], to: [{ email: 'me@example.org' }],
  subject: 'Hello', receivedAt: '2026-01-01T00:00:00Z', preview: 'Hello', hasAttachment: false, size: 100,
  textBody: [], htmlBody: [{ partId: '1', type: 'text/html' }], attachments: [],
  bodyValues: { '1': { value: '<p>hi</p><img src="https://images.example/a.png">' } },
} as unknown as Email;

type Mode = 'blocked' | 'allowed' | 'proxied';

async function frameOf(view: 'reader' | 'conversation', mode: Mode) {
  proxy.base = mode === 'proxied' ? PROXY : null;
  useSettingsStore.setState({ externalContentPolicy: mode === 'blocked' ? 'ask' : 'allow' });
  const { container } = view === 'reader'
    ? render(<EmailViewer email={email} isLoading={false} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" />)
    : render(<ConversationEmailBody email={email} allowExternal={mode !== 'blocked'} onAllowExternal={() => {}} />);
  await waitFor(() => expect(container.querySelector('iframe')).not.toBeNull());
  await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  const iframe = container.querySelector('iframe')!;
  const srcdoc = iframe.getAttribute('srcdoc') ?? '';
  const head = /<head>([\s\S]*?)<\/head>/.exec(srcdoc)![1];
  const metas = [...head.matchAll(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/g)];
  const csp = new Map(metas[0][1].split(';').map((d) => d.trim().split(/\s+/)).map(([name, ...values]) => [name, values]));
  return { iframe, srcdoc, head, cspCount: metas.length, csp };
}

const policy = useSettingsStore.getState().externalContentPolicy;
beforeEach(() => {
  useAuthStore.setState({ client } as never);
  useSettingsStore.setState({ markAsReadDelay: -1 });
});
afterEach(() => {
  proxy.base = null;
  useSettingsStore.setState({ externalContentPolicy: policy });
});

describe.each(['reader', 'conversation'] as const)('%s body frame', (view) => {
  describe.each(['blocked', 'allowed', 'proxied'] as const)('remote content %s', (mode) => {
    it('is sandboxed without scripts, forms, navigation of the app or dialogs', async () => {
      const { iframe } = await frameOf(view, mode);
      expect((iframe.getAttribute('sandbox') ?? '').split(/\s+/).sort()).toEqual(
        ['allow-popups', 'allow-popups-to-escape-sandbox', 'allow-same-origin']);
      for (const attr of ['allow', 'csp', 'credentialless', 'referrerpolicy']) expect(iframe.hasAttribute(attr)).toBe(false);
    });

    it('has one CSP that runs no script, no frame, no form and no base', async () => {
      const { cspCount, csp, head, srcdoc } = await frameOf(view, mode);
      expect(cspCount).toBe(1);
      expect(csp.get('default-src')).toEqual(["'none'"]);
      expect(csp.get('base-uri')).toEqual(["'none'"]);
      expect(csp.get('form-action')).toEqual(["'none'"]);
      expect(csp.get('frame-src')).toEqual(["'none'"]);
      expect(csp.get('style-src')).toEqual(["'unsafe-inline'"]);
      for (const name of ['script-src', 'script-src-elem', 'script-src-attr', 'connect-src', 'object-src', 'worker-src', 'child-src']) expect(csp.has(name)).toBe(false);
      const values = [...csp.values()].flat();
      for (const loose of ["'self'", '*', "'unsafe-eval'", "'unsafe-hashes'", "'strict-dynamic'"]) expect(values).not.toContain(loose);
      expect(head).toContain('<meta name="referrer" content="no-referrer">');
      expect(head).toContain('<meta http-equiv="x-dns-prefetch-control" content="off">');
      expect(srcdoc).not.toMatch(/<base[\s>]/i);
    });

    it('loads pictures, fonts and media only from where the mode allows', async () => {
      const { csp } = await frameOf(view, mode);
      const fontSrc = csp.get('font-src')!;
      // The app's own bundled fonts may come from their folder (a path, never the origin).
      for (const src of fontSrc.filter((s) => /^https?:\/\/.+\//.test(s))) expect(src.endsWith('/')).toBe(true);
      if (mode === 'blocked') {
        expect(csp.get('img-src')).toEqual(['data:', 'blob:']);
        expect(csp.get('media-src')).toEqual(['data:', 'blob:']);
        expect(fontSrc).not.toContain('https:');
        expect(fontSrc).not.toContain('http:');
      } else if (mode === 'proxied') {
        expect(csp.get('img-src')).toEqual(['data:', 'blob:', PROXY]);
        expect(csp.get('media-src')).toEqual(['data:', 'blob:']);
        expect(fontSrc).not.toContain('https:');
      } else {
        expect(csp.get('img-src')).toEqual(['data:', 'blob:', 'http:', 'https:']);
        expect(csp.get('media-src')).toEqual(['data:', 'blob:', 'http:', 'https:']);
      }
    });

    it('sends the picture where the mode says', async () => {
      const { srcdoc } = await frameOf(view, mode);
      const img = /<img[^>]*>/.exec(/<body[^>]*>([\s\S]*)<\/body>/.exec(srcdoc)![1])![0];
      if (mode === 'blocked') expect(img).not.toMatch(/\ssrc="https:/);
      else if (mode === 'proxied') expect(img).toContain(`src="${PROXY}`);
      else expect(img).toContain('src="https://images.example/a.png"');
    });
  });
});
