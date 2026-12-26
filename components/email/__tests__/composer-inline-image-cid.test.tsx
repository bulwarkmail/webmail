import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { EmailComposer } from '../email-composer';
import { useAuthStore } from '@/stores/auth-store';

// ─── Heavy component mocks (mirrors composer-draft-attachments.test.tsx) ──────

vi.mock('@/components/email/rich-text-editor', () => ({
  RichTextEditor: () => React.createElement('div', { 'data-testid': 'rich-text-editor' }),
}));

vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/identity/sub-address-helper', () => ({ SubAddressHelper: () => null }));
vi.mock('@/components/templates/template-picker', () => ({ TemplatePicker: () => null }));
vi.mock('@/components/templates/template-form', () => ({ TemplateForm: () => null }));
vi.mock('@/components/files/file-preview-modal', () => ({ FilePreviewModal: () => null }));
vi.mock('@/hooks/use-focus-trap', () => ({ useFocusTrap: () => ({ current: null }) }));
vi.mock('@/hooks/use-pro-multi-account-identities', async () => (await import('./helpers/composer-mocks')).oneLogin());
vi.mock('@/stores/auth-store', async () => (await import('./helpers/composer-mocks')).authStore());
vi.mock('@/stores/identity-store', async () => (await import('./helpers/composer-mocks')).identityStore());
vi.mock('@/stores/account-store', async () => (await import('./helpers/composer-mocks')).accountStore());
vi.mock('@/stores/email-store', async () => (await import('./helpers/composer-mocks')).emailStore());
vi.mock('@/stores/settings-store', async () => (await import('./helpers/composer-mocks')).settingsStore({ externalContentPolicy: 'block', isSenderTrusted: () => false }));
vi.mock('@/stores/contact-store', async () => (await import('./helpers/composer-mocks')).contactStore());
vi.mock('@/stores/template-store', async () => (await import('./helpers/composer-mocks')).templateStore());

vi.mock('@/stores/toast-store', () => ({
  toast: { info: () => {}, error: () => {}, success: () => {} },
}));

vi.mock('@/lib/plugin-hooks', async () => (await import('./helpers/composer-mocks')).pluginHooks());
vi.mock('@/lib/email-sanitization', async () => (await import('./helpers/composer-mocks')).noSanitizing());

vi.mock('@/lib/email-threading', () => ({
  computeReplyThreadingHeaders: () => ({ inReplyTo: [], references: [] }),
}));
vi.mock('@/lib/signature-utils', async (original) => (await import('./helpers/composer-mocks')).noSignatureInText(await original()));
vi.mock('@/lib/sub-addressing', () => ({ generateSubAddress: () => '' }));
vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));
vi.mock('@/lib/template-utils', () => ({ substitutePlaceholders: (s: string) => s }));

// ─── Tests ────────────────────────────────────────────────────────────────────

/**
 * Senders may declare `Content-ID: <logo123@sender>` (angle brackets kept)
 * while the body always references it bracket-free as `src="cid:logo123@sender"`.
 * The viewers already normalize both sides before matching; the reply/forward
 * hydration path didn't, so any such image silently stayed a blank placeholder
 * in the composer and was dropped from the outgoing message on send.
 */
describe('reply/forward inline image cid normalization', () => {
  afterEach(() => {
    useAuthStore.setState({ client: null });
    vi.clearAllMocks();
  });

  const PNG_MAGIC = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).buffer;

  function mockClient() {
    const fetchBlobArrayBuffer = vi.fn().mockResolvedValue(PNG_MAGIC);
    useAuthStore.setState({
      client: {
        fetchBlobArrayBuffer,
        hasDelayedSend: () => false,
        supportsPrincipals: () => false,
        getMaxDelayedSend: () => 0,
      } as never,
    });
    return { fetchBlobArrayBuffer };
  }

  it('sends a reply with the image inlined by cid, not duplicated as a regular attachment', async () => {
    const { fetchBlobArrayBuffer } = mockClient();
    const onSend = vi.fn();

    render(
      <EmailComposer
        mode="reply"
        onSend={onSend}
        replyTo={{
          from: [{ email: 'sender@example.com', name: 'Sender' }],
          subject: 'Hello',
          htmlBody: '<p>Hi</p><img src="cid:logo123@sender">',
          quoteHeaderHtml: 'On X, Sender wrote:',
          attachments: [
            { blobId: 'blob-1', name: 'logo.png', type: 'image/png', size: 100, cid: '<logo123@sender>' },
          ],
        }}
        onClose={vi.fn()}
      />
    );

    // Hydration: the placeholder gets swapped for the fetched blob's data URL.
    await waitFor(() => expect(fetchBlobArrayBuffer).toHaveBeenCalledWith('blob-1', 'logo.png', 'image/png'));

    // Reply auto-fills "to" from replyTo.from, so Send is reachable immediately.
    fireEvent.click(screen.getAllByTestId('composer-send')[0]);
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));

    const sent = onSend.mock.calls[0][0] as { htmlBody?: string; attachments?: Array<{ cid?: string; blobId: string; disposition?: string }> };
    // The data URL must have been rewritten back to a cid: reference for sending.
    expect(sent.htmlBody).toContain('cid:logo123@sender');
    expect(sent.htmlBody).not.toContain('data:image');
    // Exactly one attachment for the one image - a bracket-mismatch used to
    // mean it was never matched at all; matching on both regular AND inline
    // paths would instead send the same blob twice (see forward test below).
    expect(sent.attachments).toEqual([
      expect.objectContaining({ blobId: 'blob-1', cid: 'logo123@sender', disposition: 'inline' }),
    ]);
  });

  it('does not duplicate a forwarded inline image (declared octet-stream, no disposition) as a regular attachment', async () => {
    const { fetchBlobArrayBuffer } = mockClient();
    const onSend = vi.fn();

    render(
      <EmailComposer
        mode="forward"
        onSend={onSend}
        replyTo={{
          from: [{ email: 'sender@example.com', name: 'Sender' }],
          subject: 'Hello',
          htmlBody: '<p>Hi</p><img src="cid:logo123@sender">',
          quoteHeaderHtml: 'Forwarded message',
          // Foxmail-style part (#543): no inline disposition, generic type -
          // only the cid: body reference marks it as embedded.
          attachments: [
            { blobId: 'blob-1', name: 'logo.png', type: 'application/octet-stream', size: 100, cid: '<logo123@sender>' },
          ],
        }}
        onClose={vi.fn()}
      />
    );

    await waitFor(() => expect(fetchBlobArrayBuffer).toHaveBeenCalledWith('blob-1', 'logo.png', 'application/octet-stream'));

    // The forward attachment-list filter must have recognized blob-1 as
    // embedded and kept it out of the regular attachment chips.
    expect(screen.queryByText('logo.png')).not.toBeInTheDocument();

    // Forward doesn't auto-fill "to" - add a recipient so Send is reachable.
    // A trailing delimiter is needed: a bare single-address paste is left as
    // uncommitted input text rather than immediately chipped.
    fireEvent.paste(screen.getByPlaceholderText('to_placeholder'), {
      clipboardData: { getData: () => 'bob@example.com;' },
    });

    fireEvent.click(screen.getAllByTestId('composer-send')[0]);
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));

    const sent = onSend.mock.calls[0][0] as { attachments?: Array<{ cid?: string; blobId: string }> };
    // Same blobId must appear exactly once, as the re-typed inline part -
    // never also as a plain attachment (that would send it twice).
    expect(sent.attachments).toEqual([
      expect.objectContaining({ blobId: 'blob-1', cid: 'logo123@sender' }),
    ]);
  });

  // A message in a shared mailbox belongs to another JMAP account of the same
  // login: its inline images are read from that owner and copied into the
  // account the forward goes out through, as its attachments are (#1794).
  it('reads a quoted inline image from the shared owner and copies it to the sending account', async () => {
    const fetchBlobArrayBuffer = vi.fn().mockResolvedValue(PNG_MAGIC);
    const uploadBlob = vi.fn().mockResolvedValue({ blobId: 'blob-copied' });
    useAuthStore.setState({
      activeAccountId: 'acct-me' as never,
      client: {
        fetchBlobArrayBuffer,
        uploadBlob,
        getAccountId: () => 'me-primary',
        resolveSendAccountId: async () => 'me-primary',
        hasDelayedSend: () => false,
        supportsPrincipals: () => false,
        getMaxDelayedSend: () => 0,
      } as never,
    });
    const onSend = vi.fn();

    try {
      render(
        <EmailComposer
          mode="forward"
          onSend={onSend}
          replyTo={{
            from: [{ email: 'sender@example.com', name: 'Sender' }],
            subject: 'Hello',
            htmlBody: '<p>Hi</p><img src="cid:logo123@sender">',
            quoteHeaderHtml: 'Forwarded message',
            sourceAccountId: 'shared-owner',
            attachments: [
              { blobId: 'blob-1', name: 'logo.png', type: 'image/png', size: 100, cid: '<logo123@sender>' },
            ],
          }}
          onClose={vi.fn()}
        />
      );

      await waitFor(() => expect(fetchBlobArrayBuffer).toHaveBeenCalledWith('blob-1', 'logo.png', 'image/png', 'shared-owner'));
      fireEvent.paste(screen.getByPlaceholderText('to_placeholder'), {
        clipboardData: { getData: () => 'bob@example.com;' },
      });
      fireEvent.click(screen.getAllByTestId('composer-send')[0]);
      await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));

      expect(uploadBlob).toHaveBeenCalledExactlyOnceWith(expect.any(File), 'me-primary');
      const sent = onSend.mock.calls[0][0] as { attachments?: Array<{ cid?: string; blobId: string }> };
      expect(sent.attachments).toEqual([
        expect.objectContaining({ blobId: 'blob-copied', cid: 'logo123@sender' }),
      ]);
    } finally {
      useAuthStore.setState({ activeAccountId: null });
    }
  });
});

describe('a re-opened draft with a picture in the text', () => {
  afterEach(() => {
    useAuthStore.setState({ client: null });
    vi.clearAllMocks();
  });

  it('sends the picture as an inline part, not as a data: address other clients drop', async () => {
    const uploadBlob = vi.fn(async () => ({ blobId: 'again-1' }));
    useAuthStore.setState({ client: { uploadBlob, hasDelayedSend: () => false, getMaxDelayedSend: () => 0 } as never });
    const onSend = vi.fn();
    const picture = '<img src="data:image/png;base64,iVBORw0KGgo=" data-cid="photo@webmail" alt="a bike">';
    render(<EmailComposer onSend={onSend} initialData={{
      to: 'bob@example.com', cc: '', bcc: '', subject: 'Photo', body: `<p>Look</p>${picture}${picture}`, showCc: false, showBcc: false,
      selectedIdentityId: 'id-me', subAddressTag: '', mode: 'compose', draftId: null,
    }} />);
    fireEvent.click(screen.getAllByTestId('composer-send')[0]);
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    const sent = onSend.mock.calls[0][0] as { htmlBody: string; attachments: { blobId: string; cid: string; disposition: string }[] };
    expect(sent.htmlBody.match(/src="cid:photo@webmail"/g)).toHaveLength(2);
    expect(sent.htmlBody).not.toContain('data:image');
    expect(sent.attachments).toEqual([expect.objectContaining({ blobId: 'again-1', cid: 'photo@webmail', disposition: 'inline', type: 'image/png' })]);
    expect(uploadBlob).toHaveBeenCalledTimes(1);
  });
});
