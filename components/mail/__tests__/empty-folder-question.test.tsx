import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';
import { DEFAULT_MAILBOX_RIGHTS, type Mailbox } from '@/lib/jmap/types';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useFolderActions } from '../use-folder-actions';

vi.mock('next-intl', async (importOriginal) => {
  const { createTranslator } = await importOriginal<typeof import('next-intl')>();
  const messages = (await import('@/locales/en/common.json')).default;
  return { useLocale: () => 'en', useTranslations: (namespace?: string) => createTranslator({ locale: 'en', messages, namespace: namespace as never }) };
});

afterEach(() => {
  useEmailStore.setState(useEmailStore.getInitialState(), true);
  useSettingsStore.setState({ deleteAction: 'trash', emptyFolderAction: 'default' });
});

function workFolder(totalEmails = 2): Mailbox {
  return {
    id: 'work', name: 'Work', sortOrder: 1, totalEmails, unreadEmails: 0, totalThreads: totalEmails, unreadThreads: 0,
    myRights: DEFAULT_MAILBOX_RIGHTS, isSubscribed: true,
  };
}

async function askForWork(totalEmails = 2) {
  const work = workFolder(totalEmails);
  useEmailStore.setState({ mailboxes: [work], selectedMailbox: 'work' });
  const confirm = vi.fn().mockResolvedValue(false);
  const { result } = renderHook(() => useFolderActions({
    client: makeClientDouble(), mailboxes: [work], selectedMailbox: 'work', ask: { confirm } as never,
    openFolder: vi.fn(), showListOnPhone: vi.fn(), buildPopulatedUnifiedAccounts: vi.fn(),
  }));
  await act(async () => { await result.current.handleEmptyFolder('work', true); });
  return confirm.mock.calls[0]?.[0];
}

it('names the folder in its title', async () => {
  const asked = await askForWork(2);
  expect(asked.title).toBe('Empty Work?');
});

it('warns of permanent deletion with the message count when emptyFolderAction is permanent', async () => {
  useSettingsStore.setState({ deleteAction: 'trash', emptyFolderAction: 'permanent' });
  const asked = await askForWork(30);
  expect(asked).toMatchObject({
    title: 'Empty Work?',
    message: "Delete all 30 messages in Work forever? You can't undo this.",
    confirmText: 'Delete forever',
  });
});

it('asks to move to Trash when emptyFolderAction is trash even if deleteAction is permanent', async () => {
  useSettingsStore.setState({ deleteAction: 'permanent', emptyFolderAction: 'trash' });
  const asked = await askForWork(30);
  expect(asked).toMatchObject({
    title: 'Empty Work?',
    message: 'Move all 30 messages in Work to the Trash?',
    confirmText: 'Move to Trash',
  });
});
