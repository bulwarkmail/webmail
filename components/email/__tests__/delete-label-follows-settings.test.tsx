import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useSelectionActionList } from '../message-actions';

// "Delete" or "Delete forever" is decided by where each message is and by
// two settings. The labels read them once while drawing, so they kept the
// old wording after the setting changed until something else redrew them.

const folder = (id: string, role: string | undefined) => ({ id, name: id, role, accountId: 'c', isShared: false }) as Mailbox;
const message = (id: string, where: string) => ({ id, threadId: id, mailboxIds: { [where]: true }, keywords: {} }) as unknown as Email;
const client = { getAccountId: () => 'c' };

beforeEach(() => {
  useAuthStore.setState({ client: client as never, activeAccountId: 'me', getClientForAccount: () => client as never } as never);
  useEmailStore.setState({ mailboxes: [folder('inbox', 'inbox'), folder('junk', 'junk'), folder('trash', 'trash')], accountMailboxes: {}, isUnifiedView: false, viewingAccountId: null } as never);
  useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false } as never);
});

const deleteLabel = (entries: ReturnType<typeof useSelectionActionList>) =>
  ([...entries.top, ...entries.more].find((entry) => 'key' in entry && entry.key === 'delete') as { label?: string } | undefined)?.label;

describe('the Delete label of a selection', () => {
  it('follows "Delete action" as soon as it changes', () => {
    const emails = [message('a', 'inbox'), message('b', 'inbox')];
    const { result } = renderHook(() => useSelectionActionList({ emails, currentMailboxRole: 'inbox', onDelete: () => {} }));
    expect(deleteLabel(result.current)).toBe('delete');
    act(() => useSettingsStore.setState({ deleteAction: 'permanent' } as never));
    expect(deleteLabel(result.current)).toBe('delete_forever');
  });

  it('follows "Permanently delete spam" as soon as it changes', () => {
    const emails = [message('a', 'junk'), message('b', 'junk')];
    const { result } = renderHook(() => useSelectionActionList({ emails, currentMailboxRole: 'junk', onDelete: () => {} }));
    expect(deleteLabel(result.current)).toBe('delete');
    act(() => useSettingsStore.setState({ permanentlyDeleteJunk: true } as never));
    expect(deleteLabel(result.current)).toBe('delete_forever');
  });

  // Delete destroys only the Trash message: the label says what happens to
  // all of them, so plain Delete.
  it('says Delete for a selection that is only partly in Trash', () => {
    const emails = [message('a', 'trash'), message('b', 'inbox')];
    const { result } = renderHook(() => useSelectionActionList({ emails, currentMailboxRole: 'trash', onDelete: () => {} }));
    expect(deleteLabel(result.current)).toBe('delete');
  });

  it('follows the folder list, once the Trash is known', () => {
    useEmailStore.setState({ mailboxes: [folder('inbox', 'inbox')] } as never);
    const emails = [message('a', 'trash'), message('b', 'trash')];
    const { result } = renderHook(() => useSelectionActionList({ emails, currentMailboxRole: undefined, onDelete: () => {} }));
    expect(deleteLabel(result.current)).toBe('delete');
    act(() => useEmailStore.setState({ mailboxes: [folder('inbox', 'inbox'), folder('trash', 'trash')] } as never));
    expect(deleteLabel(result.current)).toBe('delete_forever');
  });
});
