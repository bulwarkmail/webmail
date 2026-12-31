// What a hostile message turns into on its way into the body frame, for the
// single-message reader and for a conversation message (the phone thread
// view and Mountain View's unfolded messages). The snapshots are the
// sanitized frame document byte for byte: a change to any of them is a
// change to what reaches the user's screen, and has to be read as one.
import { act, render, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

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
vi.mock('@/hooks/use-own-domain-address', () => ({ useOwnDomainAddress: () => (address: string) => address }));

const TNEF_HTML = '<p onmouseover="alert(1)">From winmail.dat</p><img src="https://t.example/tnef.gif"><script>alert(2)</script>';
vi.mock('@/lib/tnef', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/tnef')>();
  return { ...real, parseTnef: () => ({ htmlBody: TNEF_HTML, body: null, attachments: [] }) };
});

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
const { renderHooks, clearAllHooks } = await import('@/lib/plugin-hooks');
const { useThemeStore } = await import('@/stores/theme-store');

const HOSTILE = `
<style>body { background: url(https://t.example/style-bg.gif) } .x { color: red }</style>
<link rel="stylesheet" href="https://t.example/sheet.css">
<script>alert(1)</script>
<p onclick="alert(2)" onmouseenter="alert(3)" class="x">Hello <b>there</b></p>
<img src="https://t.example/pixel.gif" width="1" height="1">
<img src="https://t.example/logo.png" alt="logo" srcset="https://t.example/logo2.png 2x">
<img src="cid:logo@x" alt="inline">
<img src="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" alt="svg">
<a href="javascript:alert(4)">js</a>
<a href="https://site.example/a">web</a>
<a href="https://site.example/x" target="_self" rel="opener">tab</a>
<a href="mailto:a@b.example">mail</a>
<a href="tel:+491234">call</a>
<a href="/settings">app</a>
<a href="cid:doc@x">cid link</a>
<map><area href="https://site.example/area" target="_top"></map>
<form action="https://evil.example/"><input name="q"><button>go</button></form>
<iframe src="https://evil.example/"></iframe>
<object data="x.swf"></object>
<svg><script>alert(5)</script></svg>
<div style="background-image:url('https://t.example/bg.gif')">bg</div>
<table background="https://t.example/table.gif"><tr><td><img src="https://t.example/cell.gif"></td></tr></table>
<video poster="https://t.example/poster.gif"></video>
`;

const CID_PARTS = [
  { partId: '2', blobId: 'cid-image', cid: '<logo@x>', type: 'image/png', name: 'logo.png', disposition: 'inline', size: 3 },
  { partId: '3', blobId: 'cid-html', cid: 'doc@x', type: 'text/html', name: 'doc.html', disposition: 'inline', size: 5 },
];

const EML = [
  'From: Inner <inner@t.example>',
  'To: me@example.org',
  'Subject: Inner',
  'MIME-Version: 1.0',
  'Content-Type: text/html; charset=utf-8',
  '',
  '<p onclick="alert(1)">Forwarded body</p><img src="https://t.example/eml.gif"><script>alert(2)</script>',
  '',
].join('\r\n');

const BLOBS: Record<string, Blob> = {
  'cid-image': new Blob(['png'], { type: 'image/png' }),
  'cid-html': new Blob(['<b>x'], { type: 'text/html' }),
};

const client = new Proxy({
  getAccountId: () => 'me',
  fetchBlob: async (blobId: string) => BLOBS[blobId] ?? new Blob([]),
  fetchBlobArrayBuffer: async (blobId: string) => (blobId === 'eml' ? new TextEncoder().encode(EML).buffer : new ArrayBuffer(8)),
} as Record<string, unknown>, {
  get: (target, prop) => (prop in target ? target[prop as string] : prop === 'then' ? undefined : vi.fn().mockResolvedValue(null)),
}) as unknown as IJMAPClient;

const mailboxes = [{ id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } }] as unknown as Mailbox[];

function message(over: Record<string, unknown>): Email {
  return {
    id: 'm1', blobId: 'b1', threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true },
    from: [{ name: 'Sender', email: 'sender@t.example' }], to: [{ email: 'me@example.org' }],
    subject: 'Hello', receivedAt: '2026-01-01T00:00:00Z', preview: 'Hello', hasAttachment: false, size: 100,
    textBody: [], htmlBody: [{ partId: '1', type: 'text/html' }], attachments: [],
    bodyValues: { '1': { value: HOSTILE } },
    ...over,
  } as unknown as Email;
}

const FIXTURES: Record<string, Email> = {
  'hostile html with cid parts': message({ attachments: CID_PARTS }),
  'plain text': message({
    htmlBody: [{ partId: '1', type: 'text/plain' }], textBody: [{ partId: '1', type: 'text/plain' }],
    bodyValues: { '1': { value: 'Hi <script>alert(1)</script> see https://site.example/a?x="y" and javascript:alert(2)\n\n> quoted\n> more' } },
  }),
  'tnef attachment': message({
    htmlBody: [], textBody: [], bodyValues: {},
    attachments: [{ partId: '2', blobId: 'tnef', type: 'application/ms-tnef', name: 'winmail.dat', size: 100 }],
  }),
  'nested eml': message({
    htmlBody: [], textBody: [], bodyValues: {},
    attachments: [{ partId: '2', blobId: 'eml', type: 'message/rfc822', name: 'fwd.eml', size: 300 }],
  }),
  'word html with its own dark styles': message({
    bodyValues: { '1': { value: '<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><style>p.MsoNormal { margin: 0 } @media (prefers-color-scheme: dark) { body { background: #000 } }</style></head><body><div class="WordSection1"><p class="MsoNormal">Hi<o:p></o:p></p><div style="height:100%">tall</div></div></body></html>' } },
  }),
};

let urlCount = 0;
const urls = new Map<Blob, string>();
beforeAll(() => {
  // A blob: URL that says which blob it was made from and with which type.
  vi.stubGlobal('URL', Object.assign(URL, {
    createObjectURL: (blob: Blob) => {
      const url = `blob:test/${blob.size}/${encodeURIComponent(blob.type)}/${++urlCount}`;
      urls.set(blob, url);
      return url;
    },
    revokeObjectURL: () => {},
  }));
});
afterAll(() => vi.unstubAllGlobals());

const originalPolicy = useSettingsStore.getState().externalContentPolicy;
beforeEach(() => {
  urlCount = 0;
  useAuthStore.setState({ client } as never);
  useSettingsStore.setState({ markAsReadDelay: -1 });
});
afterEach(() => {
  clearAllHooks();
  useSettingsStore.setState({ externalContentPolicy: originalPolicy });
});

// Numbered blob: URLs depend on the order the fetches settle in.
const stable = (html: string) => html.replace(/(blob:test\/\d+\/[^/"]*)\/\d+/g, '$1/n');

function frameOf(container: HTMLElement) {
  const iframe = container.querySelector('iframe');
  if (iframe) {
    return { sandbox: iframe.getAttribute('sandbox'), srcdoc: stable(iframe.getAttribute('srcdoc') ?? '') };
  }
  const plain = container.querySelector('[data-plugin-source="email-body"]');
  return { plain: stable(plain?.innerHTML ?? '') };
}

async function settle(container: HTMLElement, expectInDoc?: string) {
  if (expectInDoc) {
    await waitFor(() => expect(JSON.stringify(frameOf(container))).toContain(expectInDoc), { timeout: 5000 });
  }
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
}

async function readerFrame(email: Email, expectInDoc?: string) {
  const view = render(<EmailViewer email={email} isLoading={false} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" />);
  await settle(view.container, expectInDoc);
  return frameOf(view.container);
}

async function conversationFrame(email: Email, allowExternal: boolean, expectInDoc?: string) {
  const view = render(<ConversationEmailBody email={email} allowExternal={allowExternal} onAllowExternal={() => {}} />);
  await settle(view.container, expectInDoc);
  return frameOf(view.container);
}

// What each fixture is waited for: the async decode or cid fetch has landed.
const LANDED: Record<string, { reader?: string; conversation?: string }> = {
  'hostile html with cid parts': { reader: 'blob:test/3', conversation: 'blob:test/3' },
  'tnef attachment': { reader: 'From winmail.dat', conversation: 'From winmail.dat' },
  'nested eml': { reader: 'Forwarded body', conversation: 'Forwarded body' },
};

describe.each(['blocked', 'allowed'] as const)('remote content %s', (remote) => {
  beforeEach(() => {
    useSettingsStore.setState({ externalContentPolicy: remote === 'allowed' ? 'allow' : 'ask' });
  });

  for (const [name, email] of Object.entries(FIXTURES)) {
    it(`reader: ${name}`, async () => {
      expect(await readerFrame(email, LANDED[name]?.reader)).toMatchSnapshot();
    }, 30_000);

    it(`conversation: ${name}`, async () => {
      expect(await conversationFrame(email, remote === 'allowed', LANDED[name]?.conversation)).toMatchSnapshot();
    }, 30_000);
  }

  // A crypto plugin's decrypted body, with an inline part of its own.
  const pluginBody = () => {
    renderHooks.onRenderEmailBody.register('smime', (async () => ({
      html: `${HOSTILE}<img src="cid:secret@x" alt="decrypted inline">`,
      text: '',
      attachments: [{ name: 'secret.png', type: 'image/png', cid: 'secret@x', dataUrl: 'data:image/png;base64,AAAA' }],
      handledBy: 'smime',
    })) as never);
  };
  const encrypted = message({ attachments: CID_PARTS, headers: { 'content-type': 'application/pkcs7-mime' }, bodyStructure: { type: 'application/pkcs7-mime' } });

  it('reader: plugin-rendered body', async () => {
    pluginBody();
    expect(await readerFrame(encrypted, 'decrypted inline')).toMatchSnapshot();
  }, 30_000);

  it('conversation: plugin-rendered body', async () => {
    pluginBody();
    expect(await conversationFrame(encrypted, remote === 'allowed', 'decrypted inline')).toMatchSnapshot();
  }, 30_000);
});

describe('dark theme', () => {
  const { resolvedTheme, activeThemeId } = useThemeStore.getState();
  beforeEach(() => useThemeStore.setState({ resolvedTheme: 'dark', activeThemeId: 'midnight' } as never));
  afterEach(() => useThemeStore.setState({ resolvedTheme, activeThemeId }));

  for (const name of ['hostile html with cid parts', 'word html with its own dark styles']) {
    it(`reader: ${name}`, async () => {
      expect(await readerFrame(FIXTURES[name], LANDED[name]?.reader)).toMatchSnapshot();
    }, 30_000);

    it(`conversation: ${name}`, async () => {
      expect(await conversationFrame(FIXTURES[name], false, LANDED[name]?.conversation)).toMatchSnapshot();
    }, 30_000);
  }
});
