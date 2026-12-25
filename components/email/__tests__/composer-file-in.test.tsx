import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { EmailComposer } from '../email-composer';

// ─── Heavy component mocks (mirrors reply-addressing.test.tsx) ────────────────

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

// "File in folder": the folder picked in a reply goes to the host with the send.


vi.mock('@/stores/settings-store', async () => (await import('./helpers/composer-mocks')).settingsStore());
vi.mock('@/stores/contact-store', async () => (await import('./helpers/composer-mocks')).contactStore());
vi.mock('@/stores/template-store', async () => (await import('./helpers/composer-mocks')).templateStore());

// ─── Misc dependency mocks ────────────────────────────────────────────────────

vi.mock('@/stores/toast-store', () => ({
  toast: { info: () => {}, error: () => {}, success: () => {} },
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

const READY = {
  to: 'bob@example.com',
  cc: '',
  bcc: '',
  subject: 'Re: Quarterly numbers',
  body: '<p>Here they are.</p>',
  showCc: false,
  showBcc: false,
  selectedIdentityId: 'id-me',
  subAddressTag: '',
  mode: 'reply' as const,
  draftId: 'draft-3',
};

const folder = (id: string, name: string, role?: string) => ({
  id, name, role, sortOrder: 0, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
  myRights: { mayAddItems: true }, isSubscribed: true,
}) as never;
const FOLDERS = [folder('inbox', 'Inbox', 'inbox'), folder('projects', 'Projects')];

const sendButton = () => screen.getAllByTestId('composer-send')[0] as HTMLButtonElement;

describe('File in folder', () => {
  it('sends the picked folder with the message', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    render(<EmailComposer initialData={READY} mode="reply" fileTargets={FOLDERS} onSend={onSend} />);

    fireEvent.click(screen.getByTestId('composer-file-in'));
    fireEvent.click(await screen.findByTestId('composer-file-in:projects'));
    expect(screen.getByTestId('composer-file-in').getAttribute('aria-label')).toBe('file_in_chosen');

    fireEvent.click(sendButton());
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0][0]).toMatchObject({ fileInMailboxId: 'projects' });
    expect(onSend.mock.calls[0][1]).toMatchObject({ fileInMailboxId: 'projects' });
  });

  it('files nothing until a folder is picked, or once it is taken back', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    render(<EmailComposer initialData={{ ...READY, fileInMailboxId: 'projects' }} mode="reply" fileTargets={FOLDERS} onSend={onSend} />);

    fireEvent.click(screen.getByTestId('composer-file-in'));
    fireEvent.click(await screen.findByTestId('composer-file-in-none'));

    fireEvent.click(sendButton());
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0][0].fileInMailboxId).toBeUndefined();
  });

  it('drops a folder the host no longer offers', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    render(<EmailComposer initialData={{ ...READY, fileInMailboxId: 'gone' }} mode="reply" fileTargets={FOLDERS} onSend={onSend} />);
    fireEvent.click(sendButton());
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0][0].fileInMailboxId).toBeUndefined();
  });

  it('is not offered without folders', () => {
    render(<EmailComposer initialData={READY} mode="reply" onSend={vi.fn()} />);
    expect(screen.queryByTestId('composer-file-in')).toBeNull();
  });
});
