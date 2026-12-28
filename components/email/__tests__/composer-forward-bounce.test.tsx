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
 * A bounce carries its delivery status (message/delivery-status) and the
 * original message (message/rfc822) as parts without a name. The reader hides
 * the first and shows the second as "Email.eml"; a forward used to send both
 * as files called "attachment", which the recipient's list showed as two
 * nameless chips next to the one the reader listed.
 */
describe('forwarding a bounce', () => {
  afterEach(() => {
    useAuthStore.setState({ client: null });
    vi.clearAllMocks();
  });

  it('leaves the delivery status behind and names the original message like the reader does', async () => {
    useAuthStore.setState({
      client: {
        hasDelayedSend: () => false,
        supportsPrincipals: () => false,
        getMaxDelayedSend: () => 0,
      } as never,
    });
    const onSend = vi.fn();

    render(
      <EmailComposer
        mode="forward"
        onSend={onSend}
        replyTo={{
          from: [{ email: 'MAILER-DAEMON@example.com', name: 'Mail Delivery Subsystem' }],
          subject: 'Failed to deliver message',
          body: 'Your message could not be delivered.',
          quoteHeaderHtml: 'Forwarded message',
          attachments: [
            { blobId: 'blob-dsn', type: 'message/delivery-status', size: 300 },
            { blobId: 'blob-orig', type: 'message/rfc822', size: 1200 },
          ],
        }}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText('Email.eml')).toBeInTheDocument();
    expect(screen.queryByText('attachment')).not.toBeInTheDocument();

    fireEvent.paste(screen.getByPlaceholderText('to_placeholder'), {
      clipboardData: { getData: () => 'bob@example.com;' },
    });
    fireEvent.click(screen.getAllByTestId('composer-send')[0]);
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));

    const sent = onSend.mock.calls[0][0] as { attachments?: Array<{ blobId: string; name: string; type: string }> };
    expect(sent.attachments).toEqual([
      expect.objectContaining({ blobId: 'blob-orig', name: 'Email.eml', type: 'message/rfc822' }),
    ]);
  });
});
