// A conversation message forwarded as an attachment (an empty outer body
// around a message/rfc822 part) shows that message, as the single reader
// does, with its parts as attachments that open under the same gates: the
// attachment setting, the "No downloads" device policy, and remote content
// that no sender's trust covers.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

const policy = vi.hoisted(() => ({ noDownloads: false, saved: [] as string[] }));
vi.mock('@/lib/download-guard', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/download-guard')>();
  return {
    ...real,
    downloadAllowed: () => !policy.noDownloads,
    saveBlobAs: (_blob: Blob, name: string) => { policy.saved.push(name); return true; },
  };
});
vi.mock('@/hooks/use-device-policy', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/hooks/use-device-policy')>();
  const { NO_DEVICE_LIMITS } = await import('@/lib/device-policy');
  return { ...real, useDevicePolicy: () => ({ ...NO_DEVICE_LIMITS, noDownloads: policy.noDownloads }) };
});
vi.mock('@/hooks/use-wopi-status', () => ({ useWopiStatus: () => ({ enabled: false }), canWopiOpen: () => false }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', NoopResizeObserver);

const { ConversationEmailBody } = await import('../thread-conversation-view');
const { useConversationExternalContent } = await import('../use-conversation-external-content');
const { prepareConversationPrint } = await import('../print-conversation');
const { getQuoteBodies } = await import('@/lib/email-composer-utils');
const { useAuthStore } = await import('@/stores/auth-store');
const { useSettingsStore } = await import('@/stores/settings-store');

const EML = [
  'From: Inner Sender <inner@sender.example>',
  'To: me@example.org',
  'Subject: The original',
  'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary="b1"',
  '',
  '--b1',
  'Content-Type: text/html; charset=utf-8',
  '',
  '<p>Words of the attached message</p><img src="https://tracker.example/pixel.png" alt="">',
  '--b1',
  'Content-Type: application/zip; name="data.zip"',
  'Content-Disposition: attachment; filename="data.zip"',
  'Content-Transfer-Encoding: base64',
  '',
  'UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==',
  '--b1--',
  '',
].join('\r\n');

const client = new Proxy({
  getAccountId: () => 'me',
  fetchBlobArrayBuffer: async () => new TextEncoder().encode(EML).buffer,
} as Record<string, unknown>, {
  get: (target, prop) => (prop in target ? target[prop as string] : prop === 'then' ? undefined : vi.fn().mockResolvedValue(null)),
}) as unknown as IJMAPClient;

const forwarded = {
  id: 'e1', threadId: 't1', mailboxIds: { a: true }, keywords: { $seen: true },
  from: [{ name: 'Forwarder', email: 'fwd@t.example' }], to: [{ email: 'me@example.org' }],
  subject: 'Fwd', receivedAt: '2026-09-26T10:00:00Z', size: 1, preview: '', hasAttachment: true,
  htmlBody: [{ partId: '1', type: 'text/html' }], textBody: [],
  attachments: [{ partId: '2', blobId: 'b-eml', type: 'message/rfc822', name: 'original.eml', size: 600 }],
  bodyValues: { '1': { value: '<p>&nbsp;</p>' } },
};

beforeEach(() => {
  policy.noDownloads = false;
  policy.saved = [];
  useAuthStore.setState({ client } as never);
  useSettingsStore.setState({ mailAttachmentAction: 'download', externalContentPolicy: 'ask', mailViewMode: 'html' } as never);
});

const frameDoc = (container: HTMLElement) => container.querySelector('iframe')?.getAttribute('srcdoc') ?? '';

describe('a conversation message forwarded as an attachment', () => {
  it('shows the attached message and lists its parts', async () => {
    const { container } = render(<ConversationEmailBody email={forwarded as never} allowExternal={false} onAllowExternal={() => {}} />);
    await waitFor(() => expect(frameDoc(container)).toContain('Words of the attached message'));
    expect(await screen.findByText('data.zip')).toBeInTheDocument();
    // The attached message itself stays an attachment.
    expect(screen.getByText('original.eml')).toBeInTheDocument();
  });

  it('saves a part from its bytes when asked to', async () => {
    render(<ConversationEmailBody email={forwarded as never} allowExternal={false} onAllowExternal={() => {}} />);
    fireEvent.click((await screen.findByText('data.zip')).closest('button')!);
    await waitFor(() => expect(policy.saved).toHaveLength(1));
  });

  it('saves nothing under "No downloads"', async () => {
    policy.noDownloads = true;
    render(<ConversationEmailBody email={forwarded as never} allowExternal={false} onAllowExternal={() => {}} />);
    const chip = (await screen.findByText('data.zip')).closest('button')!;
    expect(chip).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(chip);
    await new Promise((r) => setTimeout(r, 20));
    expect(policy.saved).toEqual([]);
  });

  it("keeps the attached message's remote content blocked for a trusted sender", async () => {
    const { container } = render(<ConversationEmailBody email={forwarded as never} allowExternal onAllowExternal={() => {}} />);
    await waitFor(() => expect(frameDoc(container)).toContain('Words of the attached message'));
    expect(frameDoc(container)).not.toContain(' src="https://tracker.example/pixel.png"');
    expect(frameDoc(container)).toContain("img-src data: blob:;");
  });

  it('loads it once the user allows this message', async () => {
    const { container } = render(<ConversationEmailBody email={forwarded as never} allowExternal allowDecodedExternal onAllowExternal={() => {}} />);
    await waitFor(() => expect(frameDoc(container)).toContain('Words of the attached message'));
    expect(frameDoc(container)).toContain(' src="https://tracker.example/pixel.png"');
  });

  it('offers to load it, and not to trust the sender, while it is blocked', async () => {
    render(<ConversationEmailBody email={forwarded as never} allowExternal onAllowExternal={() => {}} onTrustSender={() => {}} />);
    expect(await screen.findByTestId('external-content-notice')).toBeInTheDocument();
    expect(screen.getByText('email_viewer.load_external_content')).toBeInTheDocument();
    expect(screen.queryByText('email_viewer.trust_sender')).not.toBeInTheDocument();
  });
});

describe('the blocked-content bar', () => {
  // On a phone and in long languages the two actions were squeezed into the
  // row beside the text, their labels broken into columns two or three lines
  // tall in a fixed-height button. They go under the text instead.
  it('lets its actions go under the text and under each other', async () => {
    render(<ConversationEmailBody email={forwarded as never} allowExternal onAllowExternal={() => {}} />);
    const bar = await screen.findByTestId('external-content-notice');
    expect(bar.className.split(/\s+/)).toContain('flex-wrap');
    const load = screen.getByText('email_viewer.load_external_content').closest('button')!;
    expect(load.parentElement!.className.split(/\s+/)).toContain('flex-wrap');
    expect(load.className.split(/\s+/)).not.toContain('h-9');
  });
});

describe('remote content set to Block', () => {
  beforeEach(() => {
    useSettingsStore.setState({ externalContentPolicy: 'block' } as never);
  });

  it('offers no Load, as the reader offers none', async () => {
    render(<ConversationEmailBody email={forwarded as never} allowExternal onAllowExternal={() => {}} onTrustSender={() => {}} />);
    expect(await screen.findByTestId('external-content-notice')).toBeInTheDocument();
    expect(screen.queryByText('email_viewer.load_external_content')).not.toBeInTheDocument();
  });

  it('offers no Load for the message\'s own while its sender can be trusted instead', async () => {
    const own = { ...forwarded, attachments: [], bodyValues: { '1': { value: '<p>Hi</p><img src="https://tracker.example/pixel.png">' } } };
    render(<ConversationEmailBody email={own as never} allowExternal={false} onAllowExternal={() => {}} onTrustSender={() => {}} />);
    expect(await screen.findByTestId('external-content-notice')).toBeInTheDocument();
    expect(screen.getByText('email_viewer.trust_sender')).toBeInTheDocument();
    expect(screen.queryByText('email_viewer.load_external_content')).not.toBeInTheDocument();
  });

  it('keeps an attached message blocked after a load or a trust for the message', () => {
    const { result } = renderHook(() => useConversationExternalContent());
    act(() => result.current.allow('e1'));
    expect(result.current.isAllowedUntrusted(forwarded as never)).toBe(false);
  });
});

describe('a message only partly covered by its signature', () => {
  const p = (partId: string, type: string) => ({ partId, blobId: `b-${partId}`, size: 10, type });
  const [plea, ok] = [p('1', 'text/plain'), p('2', 'text/plain')];
  const partly = (id: string) => ({
    ...forwarded, id, attachments: [], textBody: [plea, ok], htmlBody: [plea, ok],
    bodyStructure: { type: 'multipart/mixed', subParts: [plea, { type: 'multipart/signed', subParts: [ok, p('3', 'application/pgp-signature')] }] },
    bodyValues: { 1: { value: 'please bring the contract' }, 2: { value: 'OK. Anna' } },
  });

  it('shows the signed text, says so, and shows and quotes all of it on request until it is opened again', () => {
    const message = partly('p1');
    const { container, unmount } = render(<ConversationEmailBody email={message as never} allowExternal onAllowExternal={() => {}} />);
    expect(container).toHaveTextContent('OK. Anna');
    expect(container).not.toHaveTextContent('please bring the contract');
    expect(getQuoteBodies(message as never).body).toBe('OK. Anna');
    const notice = screen.getByTestId('partly-signed-notice');
    expect(notice).toHaveTextContent('partly_signed');

    fireEvent.click(within(notice).getByRole('button'));
    expect(container.textContent).toMatch(/please bring the contract\s*OK\. Anna/);
    expect(getQuoteBodies(message as never).body).toBe('please bring the contract\nOK. Anna');
    // Still said, with nothing left to show.
    expect(within(screen.getByTestId('partly-signed-notice')).queryByRole('button')).toBeNull();

    unmount();
    render(<ConversationEmailBody email={message as never} allowExternal onAllowExternal={() => {}} />);
    expect(document.body).not.toHaveTextContent('please bring the contract');
  });

  it('says nothing where the signature covers all of it', () => {
    const whole = { ...partly('p2'), bodyStructure: { type: 'multipart/signed', subParts: [{ type: 'multipart/mixed', subParts: [plea, ok] }, p('3', 'application/pgp-signature')] } };
    render(<ConversationEmailBody email={whole as never} allowExternal onAllowExternal={() => {}} />);
    expect(screen.queryByTestId('partly-signed-notice')).toBeNull();
  });
});

describe('printing the whole conversation', () => {
  it('prints the attached message shown in place of an empty body, its remote content as the print rule says', async () => {
    const { container } = render(<ConversationEmailBody email={forwarded as never} allowExternal onAllowExternal={() => {}} />);
    await waitFor(() => expect(frameDoc(container)).toContain('Words of the attached message'));
    const open = { ...forwarded, id: 'e0', bodyValues: { '1': { value: '<p>Open one</p>' } }, attachments: [] };
    const fields = await prepareConversationPrint({
      messages: [open, forwarded] as never,
      openMessage: open as never,
      openFields: { subject: 's', sender: '', to: '', cc: '', date: '', attachments: '', bodyHtml: '<p>Open one</p>', plain: false },
      source: { client, accountId: 'me' } as never,
      externalBlocked: true,
      remoteProxyBase: null,
      plainView: false,
      hideInlineImages: true,
      timeFormat: '24h',
      noSubject: 'no subject',
      unknownSender: 'unknown', partlySigned: '',
      linksOffText: { title: 'off', note: 'off' },
      cutShortText: (size) => `cut at ${size}`,
    });
    expect(fields[1].bodyHtml).toContain('Words of the attached message');
    expect(fields[1].bodyHtml).not.toContain(' src="https://tracker.example/pixel.png"');
    expect(fields[1].attachments).toContain('data.zip');
  });

  it('prints what is there of a message too long to load in full, and says so', async () => {
    const lists = { htmlBody: [{ partId: 'h', type: 'text/html' }, { partId: 'f', type: 'text/plain' }], textBody: [{ partId: 'h', type: 'text/html' }, { partId: 'f', type: 'text/plain' }] };
    const open = { ...forwarded, ...lists, id: 'e0', attachments: [], bodyValues: { h: { value: '<p>Open one</p>' }, f: { value: 'log', isTruncated: true } } };
    const other = { ...open, id: 'e9', bodyValues: { h: { value: '<p>Other one</p>' }, f: { value: 'line 1', isTruncated: true } } };
    const print = (thread: object[], members: object[] = [open, other]) => prepareConversationPrint({
      messages: members as never, openMessage: open as never,
      openFields: { subject: 's', sender: '', to: '', cc: '', date: '', attachments: '', bodyHtml: '<p>Open one</p>', plain: false },
      source: { client: { ...client, getThreadEmails: async () => thread }, accountId: 'me' } as never,
      externalBlocked: true, remoteProxyBase: null, plainView: false, hideInlineImages: true, timeFormat: '24h',
      noSubject: '', unknownSender: '', partlySigned: '', linksOffText: { title: 'off', note: 'off' }, cutShortText: (size) => `cut at ${size}`,
    });
    const [first, second] = await print([open, other]);
    expect(first.bodyHtml).toMatch(/Open one[\s\S]*cut at/);
    expect(second.bodyHtml).toMatch(/Other one[\s\S]*line 1[\s\S]*cut at/);
    // Text that is missing altogether is still no message to print.
    await expect(print([], [open, { ...other, bodyValues: undefined }])).rejects.toThrow();
  });
});
