import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { EmailComposer, type ComposerDraftData } from '../email-composer';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useIdentityStore } from '@/stores/identity-store';

// A draft belongs to the account the composer was opened in. The composer
// used to take its client and identities live from the stores, so after an
// account switch with the composer open its saves went to the other
// account - and replacing the previous save deleted that account's message
// with the same id.

// ─── Heavy component mocks (mirrors composer-close-guard.test.tsx) ──────────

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
vi.mock('@/stores/identity-store', async () => (await import('./helpers/composer-mocks')).identityStore());
vi.mock('@/stores/account-store', async () => (await import('./helpers/composer-mocks')).accountStore());
vi.mock('@/stores/email-store', async () => (await import('./helpers/composer-mocks')).emailStore());
vi.mock('@/stores/settings-store', async () => (await import('./helpers/composer-mocks')).settingsStore());
vi.mock('@/stores/contact-store', async () => (await import('./helpers/composer-mocks')).contactStore({ getAutocomplete: () => [] }));
vi.mock('@/stores/template-store', async () => (await import('./helpers/composer-mocks')).templateStore());

// ─── Misc dependency mocks ────────────────────────────────────────────────────

vi.mock('@/stores/toast-store', () => ({
  toast: { info: () => {}, error: () => {}, success: () => {} },
}));

vi.mock('@/lib/plugin-hooks', async () => (await import('./helpers/composer-mocks')).pluginHooks({
  emailHooks: { onBeforeAttachmentUpload: { size: 0, intercept: () => new Promise(() => {}) } },
}));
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
  to: 'bob@example.com',
  cc: '',
  bcc: '',
  subject: 'Half-written',
  body: '<p>Still typing</p>',
  showCc: false,
  showBcc: false,
  selectedIdentityId: 'id-me',
  subAddressTag: '',
  mode: 'compose' as const,
  draftId: 'draft-7',
};

function client(draftId: string) {
  return {
    createDraft: vi.fn().mockResolvedValue(draftId),
    getEmail: vi.fn().mockResolvedValue({ id: draftId, attachments: [] }),
    hasDelayedSend: () => false,
    getMaxDelayedSend: () => 0,
  };
}

describe('composer across an account switch', () => {
  it('moves an untouched message to the new sender and saves only through that login', async () => {
    const clientA = client('draft-a');
    const clientB = client('draft-b');
    const onLogin = vi.fn();
    const onSaveState = vi.fn();
    const requestCloseRef = { current: null } as React.MutableRefObject<((afterClose?: () => void) => void) | null>;
    const props = { onLogin, onSaveState, onClose: vi.fn(), requestCloseRef, replyTo: { subject: 'Open behind the composer' }, composeFromAccountEmail: 'me@example.com' };
    const original = useIdentityStore.getState().identities;
    useAuthStore.setState({ client: clientA as never, activeAccountId: 'acct-A' });
    const view = render(<EmailComposer {...props} />);
    try {
      expect(onLogin).toHaveBeenLastCalledWith('acct-A');
      useIdentityStore.setState({ identities: [{ id: 'id-me', email: 'other@example.com', name: 'Other' }] as never });
      useAuthStore.setState({ client: clientB as never, activeAccountId: 'acct-B' });
      view.rerender(<EmailComposer {...props} />);
      expect(onLogin).toHaveBeenLastCalledWith('acct-B');
      expect(screen.getByText(/other@example.com/)).toBeInTheDocument();
      expect(onSaveState).not.toHaveBeenCalled();
      fireEvent.change(screen.getByPlaceholderText('subject_placeholder'), { target: { value: 'For B' } });
      act(() => requestCloseRef.current!(vi.fn()));
      await waitFor(() => expect(clientB.createDraft).toHaveBeenCalled());
      expect(clientA.createDraft).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      useIdentityStore.setState({ identities: original });
      useAuthStore.setState({ client: null, activeAccountId: null });
    }
  });

  it('sends from the new login after the host hands back an untouched composer', async () => {
    const onSend = vi.fn();
    const onSaveState = vi.fn();
    const identities = useIdentityStore.getState().identities;
    useSettingsStore.setState({ plainTextMode: true });
    useAuthStore.setState({ client: client('a') as never, activeAccountId: 'acct-A' });
    render(<EmailComposer onSaveState={onSaveState} />).unmount();
    const props = { initialData: onSaveState.mock.calls[0][0], onSend };
    const view = render(<EmailComposer {...props} />);
    try {
      useIdentityStore.setState({ identities: [{ id: 'id-me', email: 'work@example.com', name: 'Work' }] as never });
      useAuthStore.setState({ client: client('b') as never, activeAccountId: 'acct-B' });
      view.rerender(<EmailComposer {...props} />);
      fireEvent.change(screen.getByPlaceholderText('to_placeholder'), { target: { value: 'friend@example.com' } });
      fireEvent.change(screen.getByTestId('composer-subject'), { target: { value: 'From work' } });
      fireEvent.change(screen.getByPlaceholderText('body_placeholder'), { target: { value: 'Hello' } });
      fireEvent.click(screen.getAllByTestId('composer-send')[0]);
      await waitFor(() => expect(onSend).toHaveBeenCalled());
      expect(onSend.mock.calls[0][0]).toMatchObject({
        localAccountId: 'acct-B', fromEmail: 'work@example.com', fromName: 'Work', identityId: 'id-me',
      });
    } finally {
      view.unmount();
      useSettingsStore.setState({ plainTextMode: false });
      useIdentityStore.setState({ identities });
      useAuthStore.setState({ client: null, activeAccountId: null });
    }
  });

  it.each(['cleared text', 'a sender choice', 'a file'] as const)('keeps the original login after %s', (edit) => {
    const onLogin = vi.fn();
    const props = { onLogin, onClose: vi.fn() };
    useAuthStore.setState({ client: client('a') as never, activeAccountId: 'acct-A' });
    const view = render(<EmailComposer {...props} />);
    try {
      const field = screen.getByTestId('composer-subject');
      if (edit === 'cleared text') {
        fireEvent.change(field, { target: { value: 'Started' } });
        fireEvent.change(field, { target: { value: '' } });
      } else if (edit === 'a sender choice') {
        fireEvent.change(screen.getByTestId('composer-from'), { target: { value: 'id-me' } });
      } else {
        const input = view.container.querySelector('input[type=file]')!;
        fireEvent.change(input, { target: { files: [new File(['test'], 'notes.txt')] } });
      }
      useAuthStore.setState({ client: client('b') as never, activeAccountId: 'acct-B' });
      view.rerender(<EmailComposer {...props} />);
      expect(onLogin).toHaveBeenLastCalledWith('acct-A');
      expect(field).toBeInTheDocument();
    } finally {
      view.unmount();
      useAuthStore.setState({ client: null, activeAccountId: null });
    }
  });

  it('keeps saving the draft to the account it was opened in', async () => {
    const clientA = client('draft-8');
    const clientB = client('draft-9');
    useAuthStore.setState({ client: clientA as never, activeAccountId: 'acct-A' as never });

    const requestCloseRef = { current: null } as React.MutableRefObject<((afterClose?: () => void) => void) | null>;
    const props = { initialData: DRAFT, requestCloseRef, onClose: vi.fn() };
    const view = render(<EmailComposer {...props} />);
    fireEvent.change(screen.getByDisplayValue('Half-written'), { target: { value: 'Half-written more' } });

    // The user switches to account B with the composer still open.
    useAuthStore.setState({ client: clientB as never, activeAccountId: 'acct-B' as never });
    view.rerender(<EmailComposer {...props} />);

    // Closing saves the draft; no question unless the save fails.
    act(() => requestCloseRef.current!(vi.fn()));

    await waitFor(() => expect(clientA.createDraft).toHaveBeenCalled());
    expect(clientB.createDraft).not.toHaveBeenCalled();
    useAuthStore.setState({ client: null, activeAccountId: null });
  });

  // The page it was on was drawn again, or it moved to another window, while the
  // other account was active: it then took that one's client and wrote there.
  it('goes on saving there when it is drawn again under another account', async () => {
    const clientA = client('draft-8');
    const clientB = client('draft-9');
    const known = (id: string) => ({ id, email: `${id}@example.com` });
    useAccountStore.setState({ getAccountById: known as never });
    useAuthStore.setState({ client: clientA as never, activeAccountId: 'acct-A' as never, getClientForAccount: ((id: string) => (id === 'acct-A' ? clientA : clientB)) as never });
    const handed: ComposerDraftData[] = [];
    const first = render(<EmailComposer initialData={{ ...DRAFT, draftId: null }} onClose={vi.fn()} onSaveState={(state) => handed.push(state)} />);
    fireEvent.change(screen.getByDisplayValue('Half-written'), { target: { value: 'Half-written more' } });

    useAuthStore.setState({ client: clientB as never, activeAccountId: 'acct-B' as never });
    first.unmount();

    const onLogin = vi.fn();
    const requestCloseRef = { current: null } as React.MutableRefObject<((afterClose?: () => void) => void) | null>;
    render(<EmailComposer initialData={handed[0]} requestCloseRef={requestCloseRef} onClose={vi.fn()} onLogin={onLogin} />);
    expect(onLogin).toHaveBeenLastCalledWith('acct-A');
    act(() => requestCloseRef.current!(vi.fn()));

    await waitFor(() => expect(clientA.createDraft).toHaveBeenCalled());
    expect(clientB.createDraft).not.toHaveBeenCalled();
    useAuthStore.setState({ client: null, activeAccountId: null, getClientForAccount: (() => undefined) as never });
    useAccountStore.setState({ getAccountById: (() => undefined) as never });
  });
});
