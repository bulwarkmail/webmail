import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { REFUSED_WITHOUT_REASON, TRASH_MISSING } from '@/stores/email/deletes';

// The server refused part of a delete: the toast is an error, says how
// many stayed, marks the server's words as its answer and cuts them to one
// short line, says something in the user's language when the server gave no
// reason, and keeps Undo for what moved. It was a success toast with the
// server's text unbounded under the app's own title.

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock('@/stores/toast-store', () => ({ toast }));
const { deleteMessages } = await import('../delete-messages');

const folder = (id: string, role: string): Mailbox => ({ id, name: id, role, accountId: 'c', myRights: { mayRemoveItems: true } } as Mailbox);
const message = (id: string): Email => ({ id, threadId: 't', mailboxIds: { inbox: true }, keywords: { $seen: true }, receivedAt: '2026-10-01T00:00:00Z', size: 1, hasAttachment: false } as Email);
const client = { getAccountId: () => 'c' } as never;
const t = (key: string, values?: Record<string, string | number>) => (values ? `${key} ${JSON.stringify(values)}` : key);

function refuse(reason: string) {
  useEmailStore.setState({
    batchDelete: vi.fn(async (_client, _keys, report) => {
      // "b" moved, "a" stayed.
      useEmailStore.setState({ emails: [message('a')], error: reason });
      report.failure = reason;
      return false;
    }),
  } as never);
}

async function deleteBoth() {
  await deleteMessages(useEmailStore.getState, useEmailStore.setState, {
    client, confirm: vi.fn().mockResolvedValue(true), t, tRemove: (key) => key, disableThreading: true,
    undo: { undo: 'undo', hint: 'hint', done: 'done', failed: 'failed' } as never,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ client, activeAccountId: 'me', getClientForAccount: () => client } as never);
  useSettingsStore.setState({ deleteAction: 'trash', confirmBulkDelete: false, confirmDelete: false, permanentlyDeleteJunk: false } as never);
  useEmailStore.setState({
    emails: [message('a'), message('b')], selectedEmailKeys: new Set(['a', 'b']), mailboxes: [folder('inbox', 'inbox'), folder('trash', 'trash')],
    selectedMailbox: 'inbox', isUnifiedView: false, viewingAccountId: null, threadEmailsCache: new Map(), error: null,
  } as never);
});
afterEach(() => { vi.restoreAllMocks(); });

describe('a delete the server refused in part', () => {
  it('is an error toast with the count, the server marked as the speaker, one short line, and Undo', async () => {
    const reason = `Not allowed\nhere. ${'x'.repeat(400)}`;
    refuse(reason);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await deleteBoth();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledTimes(1);
    const [title, options] = toast.error.mock.calls[0];
    expect(title).toBe('notifications.some_not_deleted {"count":1}');
    expect(options.message.startsWith('notifications.server_said')).toBe(true);
    const shown = JSON.parse(options.message.slice('notifications.server_said '.length)).reason as string;
    expect(shown.length).toBeLessThanOrEqual(150);
    expect(shown.endsWith('…')).toBe(true);
    expect(shown).not.toContain('\n');
    expect(shown.startsWith('Not allowed here.')).toBe(true);
    expect(options.action.label).toBe('undo');
    expect(warn).toHaveBeenCalledWith(expect.any(String), reason);
  });

  it('says so in the user\'s language when the server gave no reason', async () => {
    refuse(REFUSED_WITHOUT_REASON);
    await deleteBoth();
    expect(toast.error.mock.calls[0][1].message).toBe('notifications.delete_refused');
  });

  it('says an account had no Trash folder, in the user\'s language', async () => {
    refuse(TRASH_MISSING);
    await deleteBoth();
    expect(toast.error.mock.calls[0][1].message).toBe('notifications.delete_trash_missing');
  });
});
