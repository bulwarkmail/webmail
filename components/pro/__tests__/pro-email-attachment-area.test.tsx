import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';

// An attachment opened from a message's own tab, over the whole window or in the tab.

type ViewerProps = { email: { id: string } | null; onDownloadAttachment: (blobId: string, name: string, type?: string) => Promise<unknown> };
const viewer = vi.hoisted(() => ({ props: null as unknown }));
vi.mock('@/components/email/email-viewer', () => ({
  EmailViewer: (props: ViewerProps) => { viewer.props = props; return <p>message {props.email?.id}</p>; },
}));
vi.mock('@/components/files/file-preview-modal', () => ({
  FilePreviewModal: ({ name, layer, onClose }: { name: string; layer: string; onClose: () => void }) => <button onClick={onClose}>{`${name} ${layer}`}</button>,
}));
vi.mock('@/hooks/use-wopi-status', () => ({ useWopiStatus: () => null, canWopiOpen: () => false }));
vi.mock('@/components/pro/pro-compose-tab-body', () => ({ ProComposeTabBody: () => null }));
vi.mock('@/components/mail/reply-dock', () => ({ ReplyDock: () => null }));

import type { Email } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import type { AttachmentPreviewIn } from '@/stores/settings-state';
import { ProEmailView } from '../pro-email-view';

const mail = (id: string): Email => ({
  id, threadId: `t-${id}`, subject: `Subject ${id}`, receivedAt: '2026-12-01T10:00:00Z', keywords: { $seen: true }, mailboxIds: { in: true },
  from: [{ email: 'sam@example.org' }], to: [], preview: '', hasAttachment: true, size: 1,
  bodyValues: { 1: { value: 'Hi' } }, textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [], attachments: [],
}) as unknown as Email;
const client = {
  getAccountId: () => 'own', getUsername: () => 'a@example.org', getServerUrl: () => 'https://mail.example',
  getEmail: vi.fn(async (id: string) => mail(id)), getThread: vi.fn(async (id: string) => ({ id, emailIds: [id] })),
  getSomeEmails: vi.fn(async (ids: string[]) => ids.map(mail)), getMailboxes: vi.fn(async () => []), getEmailFields: vi.fn(async () => []), supportsFiles: () => false,
};
const original = { auth: useAuthStore.getState(), email: useEmailStore.getState() };
const view = (id: string) => <ProEmailView emailId={id} client={client as never} clientAccountId="login-a" onClose={() => {}} />;
const covered = () => document.querySelector('[data-preview-area]') !== null;

async function openNotes(previewIn: AttachmentPreviewIn) {
  useSettingsStore.setState({ attachmentPreviewIn: previewIn });
  const { rerender } = render(view('a'));
  await screen.findByText('message a');
  await act(async () => { await (viewer.props as ViewerProps).onDownloadAttachment('b1', 'notes.txt', 'text/plain'); });
  return (id: string) => rerender(view(id));
}

beforeEach(() => {
  useAuthStore.setState({ activeAccountId: 'login-a', client: client as never, isAuthenticated: true, getClientForAccount: ((id: string) => (id === 'login-a' ? client : undefined)) as never });
  useEmailStore.setState({ mailboxes: [{ id: 'in', originalId: 'in', name: 'Inbox', role: 'inbox', accountId: 'own', isShared: false }] as never, selectedMailbox: 'in', selectedEmail: null } as never);
});
afterEach(() => {
  cleanup();
  useSettingsStore.getState().resetToDefaults();
  useAuthStore.setState(original.auth);
  useEmailStore.setState(original.email);
});

describe('an attachment opened in a message tab', () => {
  it('covers the whole window by default and leaves the message as it was', async () => {
    const show = await openNotes('window');
    await screen.findByRole('button', { name: 'notes.txt page' });
    expect(covered()).toBe(false);
    expect(screen.getByText('message a').closest('[inert]')).toBeNull();
    show('b');
    await screen.findByText('message b');
    expect(screen.getByRole('button', { name: 'notes.txt page' })).toBeInTheDocument();
  });

  it('fills the tab in the mail area, and makes way for the next message', async () => {
    const show = await openNotes('mail-area');
    await screen.findByRole('button', { name: 'notes.txt area' });
    expect(covered()).toBe(true);
    expect(screen.getByText('message a').closest('[inert]')).not.toBeNull();
    show('b');
    await waitFor(() => expect(covered()).toBe(false));
    expect((await screen.findByText('message b')).closest('[inert]')).toBeNull();
  });

  it('stays where it opened when the setting changes, and leaves nothing behind', async () => {
    await openNotes('mail-area');
    act(() => { useSettingsStore.setState({ attachmentPreviewIn: 'window' }); });
    fireEvent.click(await screen.findByRole('button', { name: 'notes.txt area' }));
    expect(covered()).toBe(false);
    expect(screen.getByText('message a').closest('[inert]')).toBeNull();
  });
});
