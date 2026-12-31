// The text, the pictures and the attachment list on screen belong to the message
// that is open, and a body a plugin decrypted has its pictures from inside.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, waitFor as waitForUpTo } from '@testing-library/react';
import type { Email } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

const t = Object.assign((k: string) => k, { raw: (k: string) => k, rich: (k: string) => k });
vi.mock('next-intl', () => ({ useTranslations: () => t, useLocale: () => 'en' }));
vi.mock('@/hooks/use-wopi-status', () => ({ useWopiStatus: () => ({ enabled: false }), canWopiOpen: () => false }));
vi.mock('@/hooks/use-own-domain-address', () => ({ useOwnDomainAddress: () => (address: string) => address }));
vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
}));
vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ activeTour: null, startTour: vi.fn(), endTour: vi.fn(), registerStep: vi.fn() }),
}));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const { renderHooks, clearAllHooks } = await import('@/lib/plugin-hooks');
const { EmailViewer } = await import('@/components/email/email-viewer');
const { ConversationEmailBody } = await import('@/components/email/thread-conversation-view');
const { useAuthStore } = await import('@/stores/auth-store');
const { useSettingsStore } = await import('@/stores/settings-store');

const part = (blobId: string, type: string, over: object = {}) => ({ partId: blobId, blobId, type, size: 12, ...over });
const MARKER = part('marker', 'application/pgp-encrypted');
const CIPHER = part('cipher', 'application/octet-stream', { name: 'encrypted.asc' });
const P7M = part('p7m', 'application/pkcs7-mime', { name: 'smime.p7m' });
const PICTURE = part('picture', 'image/png', { name: 'logo.png', cid: 'logo@x', disposition: 'inline' });
const HTML = part('h', 'text/html');
const OWN_BODY = { textBody: [HTML], htmlBody: [HTML], bodyValues: { h: { value: '<p>Own text of the message</p><img src="cid:logo@x">' } } };

const message = (id: string, bodyStructure: object, attachments: object[], over: object = {}) => ({
  id, blobId: `raw-${id}`, threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true },
  from: [{ name: 'Alice', email: 'alice@example.com' }], to: [{ email: 'me@example.org' }],
  subject: `Subject ${id}`, receivedAt: '2026-10-02T10:00:00Z', size: 1, preview: '', hasAttachment: true,
  textBody: [], htmlBody: [], bodyValues: {}, attachments, bodyStructure, ...over,
}) as unknown as Email;
const pgp = (id = 'e1') => message(id, { type: 'multipart/encrypted', subParts: [MARKER, CIPHER] }, [MARKER, CIPHER]);

const DECRYPTED = {
  handledBy: 'crypto', html: '<p>Text from inside</p><img src="cid:logo@x">', text: '', attachments: [] as object[],
  verification: { isEncrypted: true, decryptionSuccess: true } as object | undefined,
};
type Answer = object | undefined;
const answers = (answer: (id: string) => Answer | Promise<Answer>) => {
  const handler = vi.fn(async (body: object, ctx: { id: string }) => {
    const own = await answer(ctx.id);
    return own ? { ...body, ...own } : body;
  });
  renderHooks.onRenderEmailBody.register('crypto', handler as never);
  return handler;
};

const fetchBlob = vi.fn(async (_blobId: string) => new Blob(['png'], { type: 'image/png' }));
const client = new Proxy({ getAccountId: () => 'me', fetchBlob } as Record<string, unknown>, {
  get: (target, prop) => (prop in target ? target[prop as string] : prop === 'then' ? undefined : vi.fn().mockResolvedValue(null)),
}) as unknown as IJMAPClient;

const views = [
  ['the reader', (email: Email | null) => <EmailViewer email={email} mailboxes={[]} selectedMailbox="inbox" />],
  // The same body for one message after another; its card mounts one per message.
  ['the conversation', (email: Email | null) => (email
    ? <ConversationEmailBody email={email} allowExternal onAllowExternal={() => {}} blobSource={{ client, accountId: 'me' } as never} /> : null)],
] as const;

/** The body on screen, HTML in its frame or plain text in the page. */
const shown = (container: HTMLElement) =>
  [...container.querySelectorAll('iframe')].map((frame) => frame.getAttribute('srcdoc') ?? '').join('') + (container.textContent ?? '');
/** The plugin's text can take longer than waitFor's second on a busy machine. */
const waitFor = (check: () => void) => waitForUpTo(check, { timeout: 10_000 });
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });

const settings = useSettingsStore.getState();
const auth = useAuthStore.getState();
beforeEach(() => {
  fetchBlob.mockClear();
  URL.createObjectURL = vi.fn(() => 'blob:picture');
  URL.revokeObjectURL = vi.fn();
  useAuthStore.setState({ client } as never);
  useSettingsStore.setState({ externalContentPolicy: 'allow', attachmentImagePreviewsEnabled: false, mailViewMode: 'html', markAsReadDelay: -1 } as never);
});
afterEach(() => { clearAllHooks(); useSettingsStore.setState(settings); useAuthStore.setState(auth); });

describe.each(views)('pictures of the body in %s', (_name, view) => {
  const encrypted = { type: 'multipart/encrypted', subParts: [MARKER, CIPHER] };
  it.each([
    ['PGP message with another part', message('e1', { type: 'multipart/encrypted', subParts: [MARKER, CIPHER, PICTURE] }, [MARKER, CIPHER, PICTURE])],
    ['S/MIME message with another part', message('e1', { type: 'application/pkcs7-mime' }, [P7M, PICTURE])],
    ['message without a structure, by its content type', message('e1', undefined as never, [MARKER, CIPHER, PICTURE], { headers: { 'content-type': 'multipart/encrypted; protocol="application/pgp-encrypted"' } })],
  ])('are a placeholder where an encrypted %s has none inside, and nothing is fetched', async (_what, email) => {
    answers(() => DECRYPTED);
    const { container } = render(view(email));
    await waitFor(() => expect(shown(container)).toContain('Text from inside'));
    await settle();
    expect(shown(container)).not.toContain('blob:picture');
    expect(fetchBlob).not.toHaveBeenCalled();
  }, 30_000);

  it.each([
    ['inside a mailing list\'s multipart', { type: 'multipart/mixed', subParts: [encrypted, PICTURE, HTML] }, DECRYPTED],
    ['inside one, when the plugin reports nothing', { type: 'multipart/mixed', subParts: [encrypted, PICTURE, HTML] }, { ...DECRYPTED, verification: undefined }],
    ['rewrapped by a server', { type: 'multipart/mixed', subParts: [HTML, MARKER, CIPHER, PICTURE] }, { ...DECRYPTED, verification: undefined }],
  ])('are a placeholder for a decrypted message %s', async (_what, structure, answer) => {
    answers(() => answer);
    const { container } = render(view(message('e1', structure, [MARKER, CIPHER, PICTURE], OWN_BODY)));
    await waitFor(() => expect(shown(container)).toContain('Text from inside'));
    await settle();
    expect(shown(container)).not.toContain('blob:picture');
  }, 30_000);

  it.each([
    ['a plugin rewrote', message('e1', { type: 'multipart/related', subParts: [HTML, PICTURE] }, [PICTURE], OWN_BODY)],
    ['with an encrypted file attached a plugin rewrote', message('e1', { type: 'multipart/mixed', subParts: [HTML, PICTURE, P7M] }, [PICTURE, P7M], OWN_BODY)],
  ])('stay for an ordinary message %s', async (_what, email) => {
    answers(() => ({ handledBy: 'rewrite', html: '<p>Rewritten text</p><img src="cid:logo@x">', text: '', attachments: [] }));
    const { container } = render(view(email));
    await waitFor(() => expect(shown(container)).toContain('Rewritten text'));
    await waitFor(() => expect(shown(container)).toContain('blob:picture'));
  }, 30_000);

  it('stay in the message\'s own text while the encrypted part inside it is not decrypted', async () => {
    answers(() => ({ handledBy: 'crypto', html: '', text: '', attachments: [], verification: { isEncrypted: true, decryptionSuccess: false } }));
    const { container } = render(view(message('e1', { type: 'multipart/mixed', subParts: [encrypted, PICTURE, HTML] }, [MARKER, CIPHER, PICTURE], OWN_BODY)));
    await settle();
    await waitFor(() => expect(shown(container)).toContain('blob:picture'));
  }, 30_000);
});

describe.each(views)('the message open in %s', (_name, view) => {
  const VCF = { name: 'contacts.vcf', type: 'text/vcard', size: 3, dataUrl: 'data:text/vcard;base64,YWJj' };
  const open = { ...DECRYPTED, html: '<p>Text from inside</p>', attachments: [VCF] };
  const locked = { ...DECRYPTED, html: '', verification: { isEncrypted: true, decryptionSuccess: false } };

  it('waits for a new answer after it was closed', async () => {
    let answer: Promise<Answer> = Promise.resolve(open);
    answers(() => answer);
    const { container, rerender } = render(view(pgp()));
    await waitFor(() => expect(shown(container)).toContain('Text from inside'));
    rerender(view(null));
    expect(shown(container)).not.toContain('Text from inside');
    answer = new Promise(() => {});
    rerender(view(pgp()));
    await settle();
    expect(shown(container)).not.toContain('Text from inside');
    expect(shown(container)).not.toContain('contacts');
  }, 30_000);

  it('waits for a new answer on the way back from another one', async () => {
    let first: Answer | Promise<Answer> = open;
    answers((id) => (id === 'a' ? first : new Promise(() => {})));
    const { container, rerender } = render(view(pgp('a')));
    await waitFor(() => expect(shown(container)).toContain('Text from inside'));
    first = new Promise(() => {});
    rerender(view(pgp('b')));
    expect(shown(container)).not.toContain('Text from inside');
    rerender(view(pgp('a')));
    expect(shown(container)).not.toContain('Text from inside');
    await settle();
    expect(shown(container)).not.toContain('contacts');
  }, 30_000);

  it('keeps its text on a refresh until the new answer, which can take it away', async () => {
    let release = (_: Answer) => {};
    let answer: Promise<Answer> = Promise.resolve(open);
    const handler = answers(() => answer);
    const { container, rerender } = render(view(pgp()));
    await waitFor(() => expect(shown(container)).toContain('Text from inside'));
    rerender(view({ ...pgp(), keywords: {} }));
    expect(shown(container)).toContain('Text from inside');
    answer = new Promise((resolve) => { release = resolve; });
    act(() => { window.dispatchEvent(new Event('plugin:rerender-email')); });
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(2));
    expect(shown(container)).toContain('Text from inside');
    await act(async () => release(locked));
    await waitFor(() => expect(shown(container)).not.toContain('Text from inside'));
    expect(shown(container)).not.toContain('contacts');
  }, 30_000);

  it('shows as the server has it once the plugin is switched off', async () => {
    answers(() => open);
    const { container } = render(view(pgp()));
    await waitFor(() => expect(shown(container)).toContain('Text from inside'));
    act(() => clearAllHooks());
    await waitFor(() => expect(shown(container)).not.toContain('Text from inside'));
    expect(shown(container)).toContain('encrypted');
  }, 30_000);
});
