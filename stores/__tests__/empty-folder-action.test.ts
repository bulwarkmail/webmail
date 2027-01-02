import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';
import { DEFAULT_MAILBOX_RIGHTS, type Mailbox } from '@/lib/jmap/types';
import { useEmailStore } from '@/stores/email-store';
import { emptyFolderMovesToTrash } from '@/stores/email/deletes';
import { useSettingsStore } from '@/stores/settings-store';
import { clients } from '@/stores/auth/connected-clients';
import { FolderTreeChanged } from '@/lib/folder-trash';
import { folderToEmpty } from '@/lib/__tests__/helpers/folder-to-empty';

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
    await useEmailStore.getState().emptyMailbox(client, 'news', folderToEmpty(useEmailStore.getState(), 'news'));
    expect(moveMailboxContents).toHaveBeenCalledWith('news', 'trash', undefined, true);
    expect(emptyMailbox).not.toHaveBeenCalled();
  });

  it('moves to Trash when emptyFolderAction is trash even if deleteAction is permanent', async () => {
    const { client, moveMailboxContents, emptyMailbox } = setup();
    useSettingsStore.setState({ deleteAction: 'permanent', emptyFolderAction: 'trash' });
    await useEmailStore.getState().emptyMailbox(client, 'news', folderToEmpty(useEmailStore.getState(), 'news'));
    expect(moveMailboxContents).toHaveBeenCalledWith('news', 'trash', undefined, false);
    expect(emptyMailbox).not.toHaveBeenCalled();
  });

  it('deletes permanently when emptyFolderAction is permanent even if deleteAction is trash', async () => {
    const { client, moveMailboxContents, emptyMailbox } = setup();
    useSettingsStore.setState({ deleteAction: 'trash', emptyFolderAction: 'permanent' });
    await useEmailStore.getState().emptyMailbox(client, 'news', folderToEmpty(useEmailStore.getState(), 'news'));
    expect(emptyMailbox).toHaveBeenCalledWith('news', undefined);
    expect(moveMailboxContents).not.toHaveBeenCalled();
  });

  it.each([
    ['move to Trash', 'trash', 'permanent', true],
    ['delete permanently', 'permanent', 'trash', false],
  ] as const)('does what the person said yes to, "%s", when the setting changes while the question is open', async (_what, before, after, toTrash) => {
    const { client, moveMailboxContents, emptyMailbox } = setup();
    useSettingsStore.setState({ deleteAction: 'trash', emptyFolderAction: before });
    const asked = folderToEmpty(useEmailStore.getState(), 'news');
    useSettingsStore.setState({ emptyFolderAction: after });
    await useEmailStore.getState().emptyMailbox(client, 'news', asked);
    expect(moveMailboxContents).toHaveBeenCalledTimes(toTrash ? 1 : 0);
    expect(emptyMailbox).toHaveBeenCalledTimes(toTrash ? 0 : 1);
  });

  it('empties nothing when the folder is gone', async () => {
    const { client, moveMailboxContents, emptyMailbox } = setup();
    const asked = folderToEmpty(useEmailStore.getState(), 'news');
    useEmailStore.setState({ mailboxes: [makeFolder('trash', 'trash')] });
    await expect(useEmailStore.getState().emptyMailbox(client, 'news', asked)).rejects.toThrow(FolderTreeChanged);
    expect(moveMailboxContents).not.toHaveBeenCalled();
    expect(emptyMailbox).not.toHaveBeenCalled();
  });

  it('empties a shared folder of a second login into the Trash of its own account', async () => {
    const { client, moveMailboxContents, emptyMailbox } = setup();
    clients.set('second', client as never);
    const team = (id: string, role?: string) => ({ ...makeFolder(`team:${id}`, role as never), originalId: id, isShared: true, accountId: 'team' });
    useEmailStore.setState({
      viewingAccountId: 'second',
      accountMailboxes: { second: [makeFolder('own-trash', 'trash')] },
      accountSharedMailboxes: { second: [team('news'), team('bin', 'trash')] },
    });
    await useEmailStore.getState().emptyMailbox(client, 'team:news', folderToEmpty(useEmailStore.getState(), 'team:news'));
    expect(moveMailboxContents).toHaveBeenCalledExactlyOnceWith('news', 'bin', 'team', false);
    expect(emptyMailbox).not.toHaveBeenCalled();
    expect(useEmailStore.getState().accountSharedMailboxes.second[0].totalEmails).toBe(0);
    clients.delete('second');
  });

  it('empties nothing when a shared folder of a second login is gone', async () => {
    const { client, moveMailboxContents, emptyMailbox } = setup();
    const shared = { ...makeFolder('team:news', undefined), originalId: 'news', isShared: true, accountId: 'team' };
    useEmailStore.setState({ viewingAccountId: 'second', accountMailboxes: { second: [] }, accountSharedMailboxes: { second: [shared] } });
    const asked = folderToEmpty(useEmailStore.getState(), 'team:news');
    expect(asked).toMatchObject({ login: 'second', folder: { accountId: 'team' } });
    useEmailStore.setState({ accountSharedMailboxes: { second: [] } });
    await expect(useEmailStore.getState().emptyMailbox(client, 'team:news', asked)).rejects.toThrow(FolderTreeChanged);
    expect(moveMailboxContents).not.toHaveBeenCalled();
    expect(emptyMailbox).not.toHaveBeenCalled();
  });
});
