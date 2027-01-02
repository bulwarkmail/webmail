import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';
import { DEFAULT_MAILBOX_RIGHTS, type Mailbox } from '@/lib/jmap/types';
import { useEmailStore } from '@/stores/email-store';
import { emptyFolderMovesToTrash } from '@/stores/email/deletes';
import { useSettingsStore } from '@/stores/settings-store';

const makeFolder = (id: string, role?: Mailbox['role']): Mailbox => ({
  id, name: id, role, sortOrder: 1, totalEmails: 3, unreadEmails: 2, totalThreads: 3, unreadThreads: 2,
  myRights: DEFAULT_MAILBOX_RIGHTS, isSubscribed: true,
});

const inbox = { role: 'inbox' };
const trash = { role: 'trash' };
const junk = { role: 'junk' };

afterEach(() => {
  useSettingsStore.setState({ deleteAction: 'trash', emptyFolderAction: 'default' });
  useEmailStore.setState(useEmailStore.getInitialState(), true);
});

describe('emptyFolderMovesToTrash', () => {
  it('follows the delete action when set to default', () => {
    useSettingsStore.setState({ deleteAction: 'trash', emptyFolderAction: 'default' });
    expect(emptyFolderMovesToTrash(inbox)).toBe(true);

    useSettingsStore.setState({ deleteAction: 'trash-and-read', emptyFolderAction: 'default' });
    expect(emptyFolderMovesToTrash(inbox)).toBe(true);

    useSettingsStore.setState({ deleteAction: 'permanent', emptyFolderAction: 'default' });
    expect(emptyFolderMovesToTrash(inbox)).toBe(false);
  });

  it('can move to Trash even when deleting a message is permanent', () => {
    useSettingsStore.setState({ deleteAction: 'permanent', emptyFolderAction: 'trash' });
    expect(emptyFolderMovesToTrash(inbox)).toBe(true);
  });

  it('can delete permanently even when deleting a message moves it to Trash', () => {
    useSettingsStore.setState({ deleteAction: 'trash', emptyFolderAction: 'permanent' });
    expect(emptyFolderMovesToTrash(inbox)).toBe(false);
  });

  it('always deletes Trash and Spam permanently', () => {
    for (const folder of [trash, junk]) {
      for (const emptyFolderAction of ['default', 'trash', 'permanent'] as const) {
        useSettingsStore.setState({ deleteAction: 'trash', emptyFolderAction });
        expect(emptyFolderMovesToTrash(folder)).toBe(false);
      }
    }
  });
});

describe('emptyMailbox with emptyFolderAction', () => {
  function setup() {
    const moveMailboxContents = vi.fn().mockResolvedValue(3);
    const emptyMailbox = vi.fn().mockResolvedValue(3);
    const client = makeClientDouble({ moveMailboxContents, emptyMailbox });
    useEmailStore.setState({
      mailboxes: [makeFolder('news', undefined), makeFolder('trash', 'trash')],
      selectedMailbox: 'news',
    });
    return { client, moveMailboxContents, emptyMailbox };
  }

  it('marks messages as read when moving to Trash with deleteAction trash-and-read', async () => {
    const { client, moveMailboxContents, emptyMailbox } = setup();
    useSettingsStore.setState({ deleteAction: 'trash-and-read', emptyFolderAction: 'trash' });
    await useEmailStore.getState().emptyMailbox(client, 'news');
    expect(moveMailboxContents).toHaveBeenCalledWith('news', 'trash', undefined, true);
    expect(emptyMailbox).not.toHaveBeenCalled();
  });

  it('moves to Trash when emptyFolderAction is trash even if deleteAction is permanent', async () => {
    const { client, moveMailboxContents, emptyMailbox } = setup();
    useSettingsStore.setState({ deleteAction: 'permanent', emptyFolderAction: 'trash' });
    await useEmailStore.getState().emptyMailbox(client, 'news');
    expect(moveMailboxContents).toHaveBeenCalledWith('news', 'trash', undefined, false);
    expect(emptyMailbox).not.toHaveBeenCalled();
  });

  it('deletes permanently when emptyFolderAction is permanent even if deleteAction is trash', async () => {
    const { client, moveMailboxContents, emptyMailbox } = setup();
    useSettingsStore.setState({ deleteAction: 'trash', emptyFolderAction: 'permanent' });
    await useEmailStore.getState().emptyMailbox(client, 'news');
    expect(emptyMailbox).toHaveBeenCalledWith('news', undefined);
    expect(moveMailboxContents).not.toHaveBeenCalled();
  });
});
