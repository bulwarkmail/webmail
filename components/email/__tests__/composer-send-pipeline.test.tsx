import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { EmailComposer } from '../email-composer';
import { registerOutgoingFinalizer, registerPreSendCheck, resetSendPipeline } from '@/lib/outgoing/send-pipeline';
import { composerHandle } from '@/lib/plugin-sandbox/composer-registry';

// ─── Heavy component mocks (mirrors composer-reopened-draft-signature.test.tsx) ─

vi.mock('@/components/email/rich-text-editor', () => ({
  RichTextEditor: () => React.createElement('div', { 'data-testid': 'rich-text-editor' }),
}));

vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/identity/sub-address-helper', () => ({ SubAddressHelper: () => null }));
vi.mock('@/components/templates/template-picker', () => ({ TemplatePicker: () => null }));
vi.mock('@/components/templates/template-form', () => ({ TemplateForm: () => null }));
vi.mock('@/components/files/file-preview-modal', () => ({ FilePreviewModal: () => null }));
vi.mock('@/hooks/use-focus-trap', () => ({
  useFocusTrap: () => ({ current: null }),
}));
vi.mock('@/hooks/use-pro-multi-account-identities', async () => (await import('./helpers/composer-mocks')).oneLogin());

// ─── Store mocks ──────────────────────────────────────────────────────────────

vi.mock('@/stores/auth-store', async () => (await import('./helpers/composer-mocks')).authStore());

vi.mock('@/stores/identity-store', async () => (await import('./helpers/composer-mocks')).identityStore({
  identities: [
    { id: 'id-me', email: 'me@example.com', name: 'Me' },
    { id: 'id-sales', email: 'sales@example.com', name: 'Sales' },
  ],
}));

vi.mock('@/stores/account-store', async () => (await import('./helpers/composer-mocks')).accountStore());
vi.mock('@/stores/email-store', async () => (await import('./helpers/composer-mocks')).emailStore());

vi.mock('@/stores/settings-store', async () => (await import('./helpers/composer-mocks')).settingsStore({
  // The default position: replies/forwards get the signature appended at
  // send time rather than embedded above the quote.
  signaturePosition: 'below_quote',
  signatureSeparatorEnabled: true,
}));

vi.mock('@/stores/contact-store', async () => (await import('./helpers/composer-mocks')).contactStore());
vi.mock('@/stores/template-store', async () => (await import('./helpers/composer-mocks')).templateStore());

// ─── Misc dependency mocks ────────────────────────────────────────────────────

vi.mock('@/stores/toast-store', () => ({
  toast: { info: () => {}, error: () => {}, success: () => {} },
}));

vi.mock('@/lib/plugin-hooks', async () => (await import('./helpers/composer-mocks')).pluginHooks());
vi.mock('@/lib/email-sanitization', async () => (await import('./helpers/composer-mocks')).noSanitizing());
vi.mock('@/lib/html-escape', async (original) => (await import('./helpers/composer-mocks')).noEscaping(await original()));

vi.mock('@/lib/email-threading', () => ({
  computeReplyThreadingHeaders: () => ({ inReplyTo: [], references: [] }),
}));
vi.mock('@/lib/sub-addressing', () => ({ generateSubAddress: () => '' }));
vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));
vi.mock('@/components/email/quoted-html', async () => (await import('./helpers/composer-mocks')).noQuotedHtml());
vi.mock('@/lib/template-utils', () => ({ substitutePlaceholders: (s: string) => s }));

// ─── Tests ────────────────────────────────────────────────────────────────────

// Features add to every send through lib/outgoing/send-pipeline.ts: a check
// can stop it, a finaliser changes what goes out. Both run in the composer's
// send, after its own checks.

const DRAFT = {
  to: 'bob@example.com',
  cc: 'carol@example.com',
  bcc: '',
  subject: 'Hello',
  body: '<p>Hi</p>',
  showCc: true,
  showBcc: false,
  selectedIdentityId: 'id-me',
  subAddressTag: '',
  mode: 'compose' as const,
  draftId: null,
};

function clickSend() {
  fireEvent.click(screen.getAllByTestId('composer-send')[0]);
}

describe('composer send pipeline', () => {
  beforeEach(() => resetSendPipeline());
  afterEach(() => {
    resetSendPipeline();
    vi.clearAllMocks();
  });

  it('sends what the finalisers return, with the recipients in the context', async () => {
    const seen: unknown[] = [];
    registerOutgoingFinalizer('footer', 10, (bodies, context) => {
      seen.push(context);
      return { html: `${bodies.html}<p>Footer</p>`, text: `${bodies.text}\n\nFooter` };
    });
    const onSend = vi.fn();
    render(<EmailComposer initialData={DRAFT} onSend={onSend} />);
    clickSend();
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    const sent = onSend.mock.calls[0][0] as { htmlBody?: string; body: string };
    expect(sent.htmlBody).toMatch(/<p>Footer<\/p>$/);
    expect(sent.body).toMatch(/\n\nFooter$/);
    expect(seen).toEqual([expect.objectContaining({
      surface: 'composer', to: ['bob@example.com'], cc: ['carol@example.com'], fromEmail: 'me@example.com', mode: 'compose', plainText: false,
    })]);
  });

  it('names the composer plugins know it by, for onAfterEmailSend', async () => {
    let open = false;
    const onSend = vi.fn((data: { composerId?: string }) => { open = !!composerHandle(data.composerId); });
    render(<EmailComposer initialData={DRAFT} onSend={onSend} />);
    clickSend();
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0][0]).toEqual(expect.objectContaining({ composerId: expect.any(String) }));
    expect(open).toBe(true);
  });

  it('sends nothing when a check says no, and sends after it says yes', async () => {
    let allow = false;
    const check = vi.fn(() => allow);
    registerPreSendCheck('ask', 10, check);
    const onSend = vi.fn();
    render(<EmailComposer initialData={DRAFT} onSend={onSend} />);
    clickSend();
    await waitFor(() => expect(check).toHaveBeenCalledTimes(1));
    expect(onSend).not.toHaveBeenCalled();

    allow = true;
    clickSend();
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
  });
});
