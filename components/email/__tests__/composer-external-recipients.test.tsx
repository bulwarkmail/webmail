import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { EmailComposer } from '../email-composer';
import { resetSendPipeline } from '@/lib/outgoing/send-pipeline';
import { ExternalRecipientConfirmHost } from '../external-recipient-confirm';
import { useExternalRecipientConfirmStore } from '@/stores/external-recipient-confirm-store';
import { usePolicyStore } from '@/stores/policy-store';
import { DEFAULT_ORGANISATION_POLICY } from '@/lib/admin/organisation-policy';
import { DEFAULT_POLICY } from '@/lib/admin/types';
import { useAuthStore } from '@/stores/auth-store';
import { useIdentityStore } from '@/stores/identity-store';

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

vi.mock('@/stores/contact-store', async () => (await import('./helpers/composer-mocks')).contactStore({ addressBooks: [], trustedSendersBookId: null }));
vi.mock('@/stores/template-store', async () => (await import('./helpers/composer-mocks')).templateStore());

// ─── Misc dependency mocks ────────────────────────────────────────────────────

const showError = vi.hoisted(() => vi.fn());
vi.mock('@/stores/toast-store', () => ({
  toast: { info: () => {}, error: showError, success: () => {} },
}));

const chipTransform = vi.hoisted(() => vi.fn(async (chips: unknown) => chips));
vi.mock('@/lib/plugin-hooks', async () => (await import('./helpers/composer-mocks')).pluginHooks({ emailHooks: { onRecipientChipsChange: { transform: chipTransform } } }));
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

// The external-recipient confirm in the real composer: the check is
// registered by the dialog host, asks only about the recipients outside the
// organisation, and the composer sends or not by the user's answer.

const DRAFT = {
  to: 'bob@example.com, dave@org-two.test',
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

function setExternalMail(patch: Partial<typeof DEFAULT_ORGANISATION_POLICY.externalMail>) {
  usePolicyStore.setState({
    policy: {
      ...DEFAULT_POLICY,
      organisation: { ...DEFAULT_ORGANISATION_POLICY, externalMail: { ...DEFAULT_ORGANISATION_POLICY.externalMail, ...patch } },
    },
  });
}

function clickSend() {
  fireEvent.click(screen.getAllByTestId('composer-send')[0]);
}

function renderComposer(onSend: () => void) {
  return render(
    <>
      <EmailComposer initialData={DRAFT} onSend={onSend} />
      <ExternalRecipientConfirmHost />
    </>,
  );
}

describe('composer: confirm before sending outside the organisation', () => {
  beforeEach(() => {
    resetSendPipeline();
    useExternalRecipientConfirmStore.setState({ pending: null, queue: [] });
    setExternalMail({ recipientWarning: true });
    // The user's identities, as the auth store holds them after sign-in:
    // example.com is internal because of them.
    const identities = [
      { id: 'id-me', email: 'me@example.com', name: 'Me' },
      { id: 'id-sales', email: 'sales@example.com', name: 'Sales' },
    ];
    useAuthStore.setState({ identities } as never);
    useIdentityStore.setState({ identities } as never);
  });
  afterEach(() => {
    cleanup();
    resetSendPipeline();
    vi.clearAllMocks();
  });

  it('lists only the external recipient and sends nothing on Back', async () => {
    const onSend = vi.fn();
    const { container } = renderComposer(onSend);
    clickSend();
    const list = await waitFor(() => {
      const el = container.querySelector('[data-external-recipients]');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(list.textContent).toContain('dave@org-two.test');
    expect(list.textContent).not.toContain('bob@example.com');
    expect(list.textContent).not.toContain('carol@example.com');
    fireEvent.click(container.querySelector('[data-external-recipient-back]')!);
    await waitFor(() => expect(container.querySelector('[data-external-recipient-confirm]')).toBeNull());
    expect(onSend).not.toHaveBeenCalled();
  });

  it('sends after Send anyway', async () => {
    const onSend = vi.fn();
    const { container } = renderComposer(onSend);
    clickSend();
    await waitFor(() => expect(container.querySelector('[data-external-recipient-send]')).not.toBeNull());
    fireEvent.click(container.querySelector('[data-external-recipient-send]')!);
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
  });

  it('leaves the identity\'s automatic Bcc out of the question', async () => {
    useIdentityStore.setState({
      identities: [
        { id: 'id-me', email: 'me@example.com', name: 'Me', bcc: [{ name: '', email: 'archive@archive-service.example' }] },
        { id: 'id-sales', email: 'sales@example.com', name: 'Sales' },
      ],
    } as never);
    const { container } = renderComposer(vi.fn());
    clickSend();
    const list = await waitFor(() => {
      const el = container.querySelector('[data-external-recipients]');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(list.textContent).toContain('dave@org-two.test');
    expect(list.textContent).not.toContain('archive@archive-service.example');
  });

  it('identifies external domains before sending and refreshes when the policy changes', async () => {
    const onSend = vi.fn();
    const { findByTestId, queryByTestId } = renderComposer(onSend);
    const notice = await findByTestId('composer-mailtips');
    expect(notice).toHaveAttribute('role', 'status');
    expect(notice).toHaveTextContent('org-two.test');
    expect(notice).not.toHaveTextContent('example.com');
    setExternalMail({ recipientWarning: false });
    await waitFor(() => expect(queryByTestId('composer-mailtips')).toBeNull());
    expect(onSend).not.toHaveBeenCalled();
  });

  it('blocks a matching external send even when ordinary recipient warnings are disabled', async () => {
    usePolicyStore.setState({ policy: { ...DEFAULT_POLICY, organisation: {
      ...DEFAULT_ORGANISATION_POLICY,
      dataProtection: { rules: [{ id: 'outside', action: 'block', message: 'Remove the project name.',
        detector: 'phrase', phrase: 'hello', externalOnly: true, exceptDomains: [] }] },
    } } });
    const onSend = vi.fn();
    renderComposer(onSend);
    clickSend();
    await waitFor(() => expect(showError).toHaveBeenCalledWith('Remove the project name.'));
    expect(onSend).not.toHaveBeenCalled();
  });

  it('sends without asking while the warning is off', async () => {
    setExternalMail({ recipientWarning: false, senderLabel: true });
    const onSend = vi.fn();
    const { container } = renderComposer(onSend);
    clickSend();
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(container.querySelector('[data-external-recipient-confirm]')).toBeNull();
  });
});

describe('composer: a recipient at a misspelt provider domain', () => {
  beforeEach(() => {
    resetSendPipeline();
    setExternalMail({ recipientWarning: false });
  });
  afterEach(() => {
    cleanup();
    resetSendPipeline();
    vi.clearAllMocks();
  });

  const typo = { ...DRAFT, to: 'ann@gmial.com', cc: '' };

  it('offers the corrected address under the fields and puts it in with one click', async () => {
    const { container } = render(<EmailComposer initialData={typo} onSend={vi.fn()} />);
    const hint = await screen.findByRole('button', { name: 'email_composer.domain_typo_hint' });
    expect(container.textContent).toContain('ann@gmial.com');
    fireEvent.click(hint);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'email_composer.domain_typo_hint' })).toBeNull());
    expect(container.textContent).toContain('ann@gmail.com');
    expect(container.textContent).not.toContain('ann@gmial.com');
  });

  it("lets plugins look at the corrected address afresh, not keep what they said about the misspelt one", async () => {
    render(<EmailComposer initialData={typo} onSend={vi.fn()} />);
    const hint = await screen.findByRole('button', { name: 'email_composer.domain_typo_hint' });
    await waitFor(() => expect(chipTransform).toHaveBeenCalled());
    chipTransform.mockClear();
    fireEvent.click(hint);
    await waitFor(() => expect(chipTransform).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ email: 'ann@gmail.com' })])));
  });

  it('keeps the keyboard in the field the address is in', async () => {
    render(<EmailComposer initialData={{ ...typo, to: 'bob@example.com', cc: 'ann@gmial.com' }} onSend={vi.fn()} />);
    const hint = await screen.findByRole('button', { name: 'email_composer.domain_typo_hint' });
    hint.focus();
    fireEvent.click(hint);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'email_composer.domain_typo_hint' })).toBeNull());
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.tagName).toBe('INPUT');
    expect(screen.getByTestId('recipient-chips-cc').parentElement!.contains(document.activeElement)).toBe(true);
  });

  it('never holds up sending', async () => {
    const onSend = vi.fn();
    render(<EmailComposer initialData={typo} onSend={onSend} />);
    await screen.findByRole('button', { name: 'email_composer.domain_typo_hint' });
    clickSend();
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
  });
});
