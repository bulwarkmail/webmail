import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { PHISHING_KEYWORD } from '@/lib/phishing-report';

vi.mock('@/lib/offline/availability', async (original) => ({
  ...(await original<typeof import('@/lib/offline/availability')>()),
  scopeDecided: () => true,
}));
vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
}));
vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ activeTour: null, startTour: vi.fn(), endTour: vi.fn(), registerStep: vi.fn() }),
}));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));
vi.mock('@/hooks/use-wopi-status', () => ({ useWopiStatus: () => ({ enabled: false }), canWopiOpen: () => false }));
vi.mock('@/hooks/use-own-domain-address', () => ({ useOwnDomainAddress: () => () => false }));

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', NoopResizeObserver);

const { ThreadConversationView } = await import('../thread-conversation-view');
const { useAuthStore } = await import('@/stores/auth-store');
const { usePolicyStore } = await import('@/stores/policy-store');
const { EmailViewer } = await import('../email-viewer');

describe('Save to Files', () => {
  // #1852: an attachment in the conversation view (the phone's thread view,
  // Mountain View's expanded messages) can be saved to Files, as in the reader.

  function makeEmail(): Email {
    return {
      id: 'e1', blobId: 'b1', threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true },
      from: [{ name: 'Alice', email: 'alice@example.com' }], to: [{ name: 'Bob', email: 'bob@example.com' }],
      subject: 'Hello', receivedAt: '2026-01-01T00:00:00Z', preview: 'Hello', hasAttachment: true, size: 100,
      textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [{ partId: '1', type: 'text/plain' }],
      attachments: [{ partId: '2', blobId: 'blob-1', name: 'invoice.pdf', type: 'application/pdf', size: 10, disposition: 'attachment' }],
      bodyValues: { 1: { value: 'Hello' } },
    } as unknown as Email;
  }

  /** Answers anything the view asks of a client with nothing, Files aside. */
  function makeClient(files: boolean) {
    const listAllFileNodes = vi.fn(async () => []);
    const client = new Proxy({}, {
      get: (_target, name) => {
        if (name === 'then') return undefined;
        if (name === 'supportsFiles') return () => files;
        if (name === 'listAllFileNodes') return listAllFileNodes;
        return () => undefined;
      },
    });
    return { client, listAllFileNodes };
  }

  function conversation() {
    render(
      <ThreadConversationView
        thread={{ threadId: 't1', emails: [makeEmail()], latestEmail: makeEmail() } as never}
        emails={[makeEmail()] as never}
        onBack={() => {}}
      />,
    );
  }

  const saveButton = () => screen.queryByRole('button', { name: 'email_viewer.save_to_files.title' });

  afterEach(() => {
    cleanup();
    useAuthStore.setState({ activeAccountId: null, client: null } as never);
    usePolicyStore.setState({ demoFeatureOverrides: {} } as never);
  });

  describe('Save to Files in the conversation view', () => {
    beforeEach(() => {
      usePolicyStore.setState({ demoFeatureOverrides: {} } as never);
    });

    it('opens the folder picker for the attachment', async () => {
      const { client, listAllFileNodes } = makeClient(true);
      useAuthStore.setState({ activeAccountId: 'acct', client } as never);
      conversation();
      await waitFor(() => expect(saveButton()).not.toBeNull());
      fireEvent.click(saveButton()!);
      await waitFor(() => expect(listAllFileNodes).toHaveBeenCalled());
      expect(await screen.findByRole('dialog')).toBeInTheDocument();
    });

    it('has none when the server has no Files', async () => {
      useAuthStore.setState({ activeAccountId: 'acct', client: makeClient(false).client } as never);
      conversation();
      await screen.findByText(/invoice\.pdf/);
      expect(saveButton()).toBeNull();
    });

    it('has none when the admin turned Files off', async () => {
      usePolicyStore.setState({ demoFeatureOverrides: { filesEnabled: false } } as never);
      useAuthStore.setState({ activeAccountId: 'acct', client: makeClient(true).client } as never);
      conversation();
      await screen.findByText(/invoice\.pdf/);
      expect(saveButton()).toBeNull();
    });
  });
});

describe('Edit on an attachment', () => {
  // Where a message's attachment gets Edit, on the real components with the real check. Only
  // the organisation's answer is stood in for: whether it has spoken, which needs a server.

  const mailboxes = [{ id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } }] as unknown as Mailbox[];

  const part = (over: Record<string, unknown> = {}) => ({ partId: '2', blobId: 'blob-1', name: 'report.docx', type: 'application/octet-stream', size: 10, disposition: 'attachment', ...over });

  function makeEmail(attachment: Record<string, unknown>, keywords: Record<string, boolean> = { $seen: true }): Email {
    return {
      id: 'e1', blobId: 'b1', threadId: 't1', mailboxIds: { inbox: true }, keywords,
      from: [{ name: 'Alice', email: 'alice@example.com' }], to: [{ name: 'Bob', email: 'bob@example.com' }],
      subject: 'Hello', receivedAt: '2026-01-01T00:00:00Z', preview: 'Hello', hasAttachment: true, size: 100,
      textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [{ partId: '1', type: 'text/plain' }],
      attachments: [attachment], bodyValues: { 1: { value: 'Hello' } },
    } as unknown as Email;
  }

  /** Answers anything the views ask of a client with nothing. */
  const fakeClient = new Proxy({}, { get: (_target, name) => (name === 'then' ? undefined : () => undefined) });

  beforeEach(() => {
    window.bulwarkDesktop = {
      version: 1,
      platform: 'win32',
      menu: { setState: () => {} },
      // The shell's list, for the ones used here.
      edit: { canEdit: (name: string) => /\.(docx|txt)$/.test(name), list: async () => [], onChange: () => () => {} },
    } as never;
    useAuthStore.setState({ activeAccountId: 'acct', client: fakeClient } as never);
  });

  afterEach(() => {
    cleanup();
    window.bulwarkDesktop = undefined;
    useAuthStore.setState({ activeAccountId: null, client: null } as never);
  });

  async function viewerMenu(email: Email): Promise<(string | undefined)[]> {
    render(<EmailViewer email={email} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" onArchive={vi.fn()} onDelete={vi.fn()} />);
    const tile = await screen.findByTestId('attachment');
    fireEvent.contextMenu(tile.parentElement ?? tile, { clientX: 5, clientY: 5 });
    const menu = await screen.findByRole('menu');
    return within(menu).getAllByRole('menuitem').map((item) => item.querySelector('[data-menu-label]')?.textContent ?? undefined);
  }

  describe('the reader', () => {
    it('offers Edit on a part with a blob', async () => {
      expect(await viewerMenu(makeEmail(part()))).toContain('edit');
    });

    it('has none on a message marked as phishing', async () => {
      expect(await viewerMenu(makeEmail(part(), { $seen: true, [PHISHING_KEYWORD]: true }))).not.toContain('edit');
    });

    it('has none on a part with no blob, which is how a decrypted part reaches it', async () => {
      expect(await viewerMenu(makeEmail(part({ blobId: '', tnefData: new Uint8Array([1]) })))).not.toContain('edit');
    });

    it('has none for a file the shell keeps out', async () => {
      expect(await viewerMenu(makeEmail(part({ name: 'run.bat' })))).not.toContain('edit');
    });
  });

  function conversation(email: Email) {
    render(
      <ThreadConversationView
        thread={{ threadId: 't1', emails: [email], latestEmail: email } as never}
        emails={[email] as never}
        onBack={() => {}}
      />,
    );
  }

  describe('the conversation view', () => {
    const edit = () => screen.queryByRole('button', { name: 'desktopEdit.edit_named' });

    it('offers Edit on a part with a blob', async () => {
      conversation(makeEmail(part()));
      await waitFor(() => expect(edit()).not.toBeNull());
    });

    it('has none on a message marked as phishing', async () => {
      conversation(makeEmail(part(), { $seen: true, [PHISHING_KEYWORD]: true }));
      await screen.findByText(/report\.docx/);
      expect(edit()).toBeNull();
    });

    it('has none on a part with no blob', async () => {
      conversation(makeEmail(part({ blobId: '' })));
      await screen.findByText(/report\.docx/);
      expect(edit()).toBeNull();
    });

    it('has none for a file the shell keeps out', async () => {
      conversation(makeEmail(part({ name: 'run.bat' })));
      await screen.findByText(/run\.bat/);
      expect(edit()).toBeNull();
    });

    it('has none in a browser', async () => {
      window.bulwarkDesktop = undefined;
      conversation(makeEmail(part()));
      await screen.findByText(/report\.docx/);
      expect(edit()).toBeNull();
    });
  });
});
