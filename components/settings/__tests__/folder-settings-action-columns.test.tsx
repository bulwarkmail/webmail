import { render, screen } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { FolderSettings } from '../folder-settings';
import { useEmailStore } from '@/stores/email-store';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';
import type { Mailbox } from '@/lib/jmap/types';

// A folder without Rename or Delete (Inbox) keeps those slots empty, so its
// counter select sits in the same column as the one of a folder that has them.

vi.mock('../settings-section', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../settings-section')>()),
  SettingsSection: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const rights = {
  mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true,
  maySetKeywords: true, mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true,
};

function makeMailbox(overrides: Partial<Mailbox>): Mailbox {
  return {
    id: 'mb', name: 'Folder', sortOrder: 0, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
    myRights: rights, isSubscribed: true, isShared: false, ...overrides,
  } as Mailbox;
}


describe('FolderSettings action columns', () => {
  beforeEach(() => {
    useAuthStore.setState({ client: null } as never);
    useSettingsStore.setState({ folderCountModes: {}, hideUnsubscribedFolders: false } as never);
    useEmailStore.setState({
      mailboxes: [
        makeMailbox({ id: 'inbox', name: 'Inbox', role: 'inbox', sortOrder: 1, myRights: { ...rights, mayRename: false, mayDelete: false } }),
        makeMailbox({ id: 'projects', name: 'Projects', sortOrder: 2 }),
      ],
      fetchMailboxes: vi.fn(),
    } as never);
  });

  it('gives every row the same number of slots after the counter', () => {
    render(<FolderSettings />);
    const selects = screen.getAllByRole('combobox', { name: /count_mode/ });
    expect(selects).toHaveLength(2);
    const counts = selects.map((s) => s.parentElement!.children.length);
    expect(counts[0]).toBe(counts[1]);
    // Inbox: subfolder button plus two empty slots; Projects: three buttons.
    expect(selects[0].parentElement!.querySelectorAll('[aria-hidden="true"]').length).toBeGreaterThanOrEqual(2);
  });
});
