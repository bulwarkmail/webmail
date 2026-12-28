import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { EmailComposer } from '../email-composer';

// ─── Heavy component mocks (mirrors reply-addressing.test.tsx) ────────────────

const toastError = vi.hoisted(() => vi.fn());

vi.mock('@/components/email/rich-text-editor', () => ({
  RichTextEditor: () => React.createElement('div', { 'data-testid': 'rich-text-editor' }),
}));

vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/ui/avatar', () => ({ Avatar: () => null }));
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
vi.mock('@/stores/identity-store', async () => (await import('./helpers/composer-mocks')).identityStore());
vi.mock('@/stores/account-store', async () => (await import('./helpers/composer-mocks')).accountStore());
vi.mock('@/stores/email-store', async () => (await import('./helpers/composer-mocks')).emailStore());
vi.mock('@/stores/settings-store', async () => (await import('./helpers/composer-mocks')).settingsStore());
vi.mock('@/stores/contact-store', async () => (await import('./helpers/composer-mocks')).contactStore());
vi.mock('@/stores/template-store', async () => (await import('./helpers/composer-mocks')).templateStore());

// ─── Misc dependency mocks ────────────────────────────────────────────────────

vi.mock('@/stores/toast-store', () => ({
  toast: { info: () => {}, error: toastError, success: () => {} },
}));

vi.mock('@/lib/plugin-hooks', async () => (await import('./helpers/composer-mocks')).pluginHooks());
vi.mock('@/lib/email-sanitization', async () => (await import('./helpers/composer-mocks')).noSanitizing());

vi.mock('@/lib/email-threading', () => ({
  computeReplyThreadingHeaders: () => ({ inReplyTo: [], references: [] }),
}));
vi.mock('@/lib/signature-utils', async (original) => (await import('./helpers/composer-mocks')).noTextSignature(await original()));
vi.mock('@/lib/sub-addressing', () => ({ generateSubAddress: () => '' }));
vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));
vi.mock('@/components/email/quoted-html', async () => (await import('./helpers/composer-mocks')).noQuotedHtml());
vi.mock('@/lib/template-utils', () => ({ substitutePlaceholders: (s: string) => s }));

// ─── Tests ────────────────────────────────────────────────────────────────────

const DRAFT = {
  to: '',
  cc: '',
  bcc: '',
  subject: 'Lunch',
  body: '<p>Hello there</p>',
  showCc: false,
  showBcc: false,
  selectedIdentityId: 'id-me',
  subAddressTag: '',
  mode: 'compose' as const,
  draftId: null,
};

const toInput = () => screen.getByPlaceholderText('to_placeholder') as HTMLInputElement;
const sendButton = () => screen.getAllByTestId('composer-send')[0] as HTMLButtonElement;

describe('composer recipient validation', () => {
  beforeEach(() => {
    toastError.mockClear();
  });

  it('adds a typed address when a comma follows it', () => {
    render(<EmailComposer initialData={DRAFT} />);
    const input = toInput();
    fireEvent.change(input, { target: { value: 'bob@example.com' } });
    fireEvent.keyDown(input, { key: ',' });

    expect(screen.getByText('bob@example.com')).toBeInTheDocument();
    expect(input.value).toBe('');
  });

  it('leaves a comma inside a display name alone', () => {
    render(<EmailComposer initialData={DRAFT} />);
    const input = toInput();
    fireEvent.change(input, { target: { value: '"Doe' } });
    const event = fireEvent.keyDown(input, { key: ',' });

    // Not prevented, so the browser types the comma.
    expect(event).toBe(true);
    expect(input.value).toBe('"Doe');
  });

  it('splits a typed list into one chip per entry on blur and marks the bad one', () => {
    render(<EmailComposer initialData={DRAFT} />);
    const input = toInput();
    fireEvent.change(input, { target: { value: 'bob@example.com,notanemail' } });
    fireEvent.blur(input);

    expect(screen.getByText('bob@example.com').closest('[data-invalid]')).toBeNull();
    expect(screen.getByText('notanemail').closest('[data-invalid]')).not.toBeNull();
  });

  it('does not send while a recipient is not an address and names it', async () => {
    const onSend = vi.fn();
    render(<EmailComposer initialData={{ ...DRAFT, to: 'bob@example.com, user' }} onSend={onSend} />);

    fireEvent.click(sendButton());
    await act(async () => {});

    expect(onSend).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith('validation.invalid_recipients');
  });

  it('does not send a group whose member is not an address and names the member', async () => {
    const onSend = vi.fn();
    render(<EmailComposer initialData={{ ...DRAFT, to: 'Team: bob@example.com, junk;' }} onSend={onSend} />);

    expect(screen.getByText('Team (2)').closest('[data-invalid]')).not.toBeNull();

    fireEvent.click(sendButton());
    await act(async () => {});

    expect(onSend).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith('validation.invalid_recipients');
  });

  it('sends when every recipient is an address', async () => {
    const onSend = vi.fn();
    render(<EmailComposer initialData={{ ...DRAFT, to: 'bob@example.com' }} onSend={onSend} />);

    fireEvent.click(sendButton());

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(toastError).not.toHaveBeenCalled();
  });
});
