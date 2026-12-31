// The outer parts of an encrypted message are its packaging: once a plugin opened
// it, the attachments are the ones inside, also when there are none (#2640).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { Email } from '@/lib/jmap/types';

const t = Object.assign((k: string) => k, { raw: (k: string) => k, rich: (k: string) => k });
vi.mock('next-intl', () => ({ useTranslations: () => t, useLocale: () => 'en' }));
vi.mock('@/hooks/use-wopi-status', () => ({ useWopiStatus: () => ({ enabled: false }), canWopiOpen: () => false }));
vi.mock('@/hooks/use-own-domain-address', () => ({ useOwnDomainAddress: () => (address: string) => address }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
}));
vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ activeTour: null, startTour: vi.fn(), endTour: vi.fn(), registerStep: vi.fn() }),
}));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const { renderHooks, clearAllHooks } = await import('@/lib/plugin-hooks');
const { usePluginRenderedBody } = await import('@/hooks/use-plugin-rendered-body');
const { useEffectiveAttachments } = await import('@/hooks/use-effective-attachments');
const { ThreadConversationView } = await import('@/components/email/thread-conversation-view');
const { EmailViewer } = await import('@/components/email/email-viewer');
const { useSettingsStore } = await import('@/stores/settings-store');

const part = (blobId: string, type: string, name?: string) => ({ partId: blobId, blobId, type, name, size: 12 });
const message = (rootType: string | null, attachments: object[], over: object = {}) => ({
  id: 'e1', blobId: 'raw', threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: false },
  from: [{ name: 'Alice', email: 'alice@example.com' }], to: [{ email: 'me@example.org' }],
  subject: 'Secret', receivedAt: '2026-10-02T10:00:00Z', size: 1, preview: '', hasAttachment: true,
  textBody: [], htmlBody: [], bodyValues: {}, attachments,
  ...(rootType ? { bodyStructure: { type: rootType, subParts: attachments } } : {}),
  ...over,
}) as unknown as Email;

const PGP_PARTS = [part('marker', 'application/pgp-encrypted'), part('cipher', 'application/octet-stream', 'encrypted.asc')];
const pgp = () => message('multipart/encrypted', PGP_PARTS);
const P7M = part('p7m', 'application/pkcs7-mime', 'smime.p7m');
const smime = () => message(null, [P7M], { bodyStructure: P7M });
const PDF = part('pdf', 'application/pdf', 'report.pdf');
const text = (value: string) => ({ textBody: [part('t', 'text/plain')], htmlBody: [part('t', 'text/plain')], bodyValues: { t: { value } } });
const ordinary = () => message('multipart/mixed', [PDF]);

const OPENED = { handledBy: 'pgp', html: '', text: 'Decrypted', attachments: [] as object[], verification: { decryptionSuccess: true } as object | undefined };
const VCF = { name: 'contacts.vcf', type: 'text/vcard', size: 3, dataUrl: 'data:text/vcard;base64,YWJj' };
const LOGO = { name: 'logo.png', type: 'image/png', size: 3, cid: 'logo@x', dataUrl: 'data:image/png;base64,YWJj' };
const SIGNED = { ...OPENED, verification: { isSigned: true, isEncrypted: false, signatureValid: true } };
const answers = (answer: object | undefined) => {
  const handler = vi.fn(async (body: object) => (answer ? { ...body, ...answer } : body));
  renderHooks.onRenderEmailBody.register('crypto', handler as never);
  return handler;
};

const NONE: never[] = [];
/** The names the reader lists once the plugin has answered. */
async function readerLists(email: Email, answer: object | undefined, plainView = false) {
  const handler = answers(answer);
  const { result } = renderHook(() => {
    const plugin = usePluginRenderedBody(email);
    return useEffectiveAttachments({
      email, decrypted: plugin.attachments, decryptedHtml: plugin.html, opened: plugin.opened,
      tnefHtml: null, tnefText: null, tnefAttachments: NONE, embeddedAttachments: NONE,
      plainView, blobClient: null, blobAccountId: undefined,
    }).listedAttachments.map((att) => att.name ?? att.type);
  });
  const before = result.current;
  await waitFor(() => expect(handler).toHaveBeenCalled());
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  return { before, after: result.current };
}

const PGP_LISTED = ['application/pgp-encrypted', 'encrypted.asc'];

const settings = useSettingsStore.getState();
beforeEach(() => useSettingsStore.setState({ hideInlineImageAttachments: true, mailViewMode: 'html' }));
afterEach(() => { clearAllHooks(); useSettingsStore.setState(settings); });

describe('the reader lists what is inside an encrypted message', () => {
  it('lists nothing for a decrypted PGP message without files, and its outer parts until then', async () => {
    expect(await readerLists(pgp(), OPENED)).toEqual({ before: PGP_LISTED, after: [] });
  });

  it('lists nothing for PGP parts a server moved into another multipart', async () => {
    expect((await readerLists(message('multipart/mixed', PGP_PARTS, text('\r\n')), OPENED)).after).toEqual([]);
  });

  it('lists nothing for a decrypted S/MIME message without files', async () => {
    expect((await readerLists(smime(), OPENED)).after).toEqual([]);
  });

  it('lists nothing for an S/MIME message that is only signed, also when it is empty', async () => {
    expect((await readerLists(smime(), { ...SIGNED, text: '' })).after).toEqual([]);
  });

  it('lists only the decrypted files when there are some', async () => {
    expect((await readerLists(pgp(), { ...OPENED, attachments: [VCF] })).after).toEqual(['contacts.vcf']);
  });

  it.each([
    ['the key is locked', { ...OPENED, text: '', verification: { decryptionSuccess: false } }],
    ['the plugin shows an error as the body', { ...OPENED, text: 'No key fits', verification: { decryptionSuccess: false } }],
    ['the plugin asks for the key as the body and reports nothing', { ...OPENED, text: 'Unlock your key', verification: undefined }],
    ['no plugin handles the message', undefined],
  ])('keeps the outer parts when %s', async (_why, answer) => {
    expect((await readerLists(pgp(), answer)).after).toEqual(PGP_LISTED);
  });

  it('keeps smime.p7m when only a translation answers', async () => {
    expect((await readerLists(smime(), { ...OPENED, handledBy: 'translate', verification: undefined })).after).toEqual(['smime.p7m']);
  });

  it.each([
    ['a file beside the two encrypted parts', message('multipart/encrypted', [...PGP_PARTS, PDF]), [...PGP_LISTED, 'report.pdf']],
    ['a file beside smime.p7m', message('application/pkcs7-mime', [P7M, PDF]), ['smime.p7m', 'report.pdf']],
    ['the two parts attached to a message with a text of its own', message('multipart/mixed', PGP_PARTS, text('See attached')), PGP_LISTED],
    ['smime.p7m while the structure is unknown', message(null, [P7M]), ['smime.p7m']],
  ])('keeps the whole list with %s', async (_what, email, listed) => {
    expect((await readerLists(email, OPENED)).after).toEqual(listed);
  });

  it('lists the decrypted inline pictures when the body shows as plain text', async () => {
    const answer = { ...OPENED, html: '<p>Hi</p><img src="cid:logo@x">', text: '', attachments: [LOGO] };
    expect((await readerLists(pgp(), answer)).after).toEqual([]);
    clearAllHooks();
    expect((await readerLists(pgp(), answer, true)).after).toEqual(['logo.png']);
  });

  it('keeps the files of an ordinary message whose text a plugin replaced', async () => {
    expect((await readerLists(ordinary(), { ...OPENED, handledBy: 'translate', verification: undefined })).after).toEqual(['report.pdf']);
  });

  it('keeps the other files of a message with one encrypted file', async () => {
    const mixed = message('multipart/mixed', [part('asc', 'application/octet-stream', 'note.asc'), part('pdf', 'application/pdf', 'report.pdf')]);
    expect((await readerLists(mixed, OPENED)).after).toEqual(['note.asc', 'report.pdf']);
  });

  it('keeps an outer file beside decrypted attachments when a third part sits next to the encrypted wrapper', async () => {
    const extra = message('multipart/encrypted', [...PGP_PARTS, PDF]);
    const listed = (await readerLists(extra, { ...OPENED, attachments: [VCF] })).after;
    expect(listed).toContain('report.pdf');
    expect(listed).toContain('contacts.vcf');
  });
});

describe('EmailViewer', () => {
  it('drops the attachment list once a message without files is decrypted', async () => {
    answers(OPENED);
    const { container } = render(<EmailViewer email={pgp()} mailboxes={[]} selectedMailbox="inbox" />);
    const listed = () => container.querySelectorAll('[data-testid="attachment"]').length;
    expect(listed()).toBeGreaterThan(0);
    await waitFor(() => expect(listed()).toBe(0));
    expect(screen.getByText('Decrypted')).toBeTruthy();
  }, 30_000);
});

describe('the conversation lists what is inside an encrypted message', () => {
  const show = (email: Email) => render(
    <ThreadConversationView thread={{ threadId: 't1', emails: [email], latestEmail: email } as never} emails={[email]} onBack={() => {}} />,
  );
  // A chip splits its name around the extension, so the row's text is read as a whole.
  const row = (container: HTMLElement) => container.querySelector('[data-conversation-attachments]')?.textContent ?? '';

  it('lists nothing once a message without files is decrypted', async () => {
    answers(OPENED);
    const { container } = show(pgp());
    await waitFor(() => expect(row(container)).toContain('encrypted'));
    await screen.findByText('Decrypted');
    expect(row(container)).toBe('');
  }, 30_000);

  it('lists the decrypted file instead of the outer parts', async () => {
    answers({ ...OPENED, attachments: [VCF] });
    const { container } = show(pgp());
    await screen.findByText('Decrypted');
    expect(row(container)).toContain('contacts');
    expect(row(container)).not.toContain('encrypted');
  }, 30_000);

  it('keeps a file beside the encrypted parts, also when there are decrypted ones', async () => {
    answers({ ...OPENED, attachments: [VCF] });
    const { container } = show(message('multipart/encrypted', [...PGP_PARTS, PDF]));
    await screen.findByText('Decrypted');
    expect(row(container)).toContain('report');
    expect(row(container)).toContain('contacts');
  }, 30_000);

  it('lists the decrypted inline pictures when mail shows as plain text', async () => {
    useSettingsStore.setState({ mailViewMode: 'plain' });
    answers({ ...OPENED, html: '<p>Hi there</p><img src="cid:logo@x">', text: '', attachments: [LOGO] });
    const { container } = show(pgp());
    await screen.findByText('Hi there');
    expect(row(container)).toContain('logo');
  }, 30_000);
});
