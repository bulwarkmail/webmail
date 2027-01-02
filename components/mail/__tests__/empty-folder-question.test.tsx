import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';
import { DEFAULT_MAILBOX_RIGHTS, type Mailbox } from '@/lib/jmap/types';
import { useEmailStore } from '@/stores/email-store';
import { useFolderActions } from '../use-folder-actions';

vi.mock('next-intl', async (importOriginal) => {
  const { createTranslator } = await importOriginal<typeof import('next-intl')>();
  const messages = (await import('@/locales/en/common.json')).default;
  return { useLocale: () => 'en', useTranslations: (namespace?: string) => createTranslator({ locale: 'en', messages, namespace: namespace as never }) };
});

afterEach(() => useEmailStore.setState(useEmailStore.getInitialState(), true));

it('names the folder in its title', async () => {
  const work: Mailbox = {
    id: 'work', name: 'Work', sortOrder: 1, totalEmails: 2, unreadEmails: 0, totalThreads: 2, unreadThreads: 0,
    myRights: DEFAULT_MAILBOX_RIGHTS, isSubscribed: true,
  };
  useEmailStore.setState({ mailboxes: [work], selectedMailbox: 'work' });
  const confirm = vi.fn().mockResolvedValue(false);
  const { result } = renderHook(() => useFolderActions({
    client: makeClientDouble(), mailboxes: [work], selectedMailbox: 'work', ask: { confirm } as never,
    openFolder: vi.fn(), showListOnPhone: vi.fn(), buildPopulatedUnifiedAccounts: vi.fn(),
  }));
  await act(async () => { await result.current.handleEmptyFolder('work', true); });
  expect(confirm.mock.calls.map(([{ title }]) => title)).toEqual(['Empty Work?']);
});
