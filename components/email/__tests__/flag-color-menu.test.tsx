import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

vi.mock('@/components/plugins/plugin-slot', () => ({
  PluginSlot: () => null,
}));

import { EmailContextMenu } from '../email-context-menu';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';

// The star color picker under Unstar (#2083): RFC 9979's $mailflagbit keywords.

const mailboxes = [
  { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } },
] as unknown as Mailbox[];

function message(keywords: Record<string, boolean>): Email {
  return {
    id: 'e1', blobId: 'b1', threadId: 't1', mailboxIds: { inbox: true }, keywords,
    from: [{ name: 'Alice', email: 'alice@example.com' }], subject: 'Hello',
    receivedAt: '2026-01-01T00:00:00Z', hasAttachment: false, size: 100,
  } as unknown as Email;
}

function renderMenu(email: Email) {
  const onClose = vi.fn();
  render(
    <EmailContextMenu
      email={email}
      position={{ x: 10, y: 10 }}
      isOpen
      onClose={onClose}
      menuRef={{ current: null }}
      mailboxes={mailboxes}
      selectedMailbox="inbox"
      currentMailboxRole="inbox"
      onToggleStar={vi.fn()}
    />,
  );
  return { onClose };
}

describe('the star color picker', () => {
  // The menu's Rules entry asks the client for its accounts.
  const client = { getAccountId: () => 'primary', getSieveAccountId: () => 'primary' } as unknown as IJMAPClient;
  let patchEmailKeywords: ReturnType<typeof vi.fn<(...args: unknown[]) => Promise<boolean>>>;

  beforeEach(() => {
    patchEmailKeywords = vi.fn<(...args: unknown[]) => Promise<boolean>>().mockResolvedValue(true);
    useAuthStore.setState({ client });
    useEmailStore.setState({ patchEmailKeywords });
  });
  afterEach(() => {
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    useEmailStore.setState(useEmailStore.getInitialState(), true);
  });

  it('is offered for a starred message only', () => {
    renderMenu(message({ $seen: true }));
    expect(screen.queryByTestId('ctx-flag-color')).toBeNull();
  });

  it("marks the message's color and sets the star with exactly the picked color's bits", () => {
    const { onClose } = renderMenu(message({ $flagged: true, $mailflagbit0: true }));
    fireEvent.click(screen.getByTestId('ctx-flag-color'));
    expect(screen.getByTestId('ctx-flag-color-orange')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('ctx-flag-color-purple')).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(screen.getByTestId('ctx-flag-color-purple'));
    expect(patchEmailKeywords).toHaveBeenCalledWith(client, 'e1', {
      $flagged: true,
      $mailflagbit0: true,
      $mailflagbit1: false,
      $mailflagbit2: true,
    }, 'e1');
    expect(onClose).toHaveBeenCalled();
  });
});
