import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/hooks/use-mail-unread-sync', () => ({ useMailUnreadSync: vi.fn() }));
vi.mock('@/hooks/use-pro-multi-account-mailboxes', () => ({ useProMultiAccountMailboxes: vi.fn() }));

const { MailUnreadHost } = await import('../mail-unread-host');
const { useAuthStore } = await import('@/stores/auth-store');
const { useMailUnreadSync } = await import('@/hooks/use-mail-unread-sync');
const { useProMultiAccountMailboxes } = await import('@/hooks/use-pro-multi-account-mailboxes');

describe('MailUnreadHost', () => {
  afterEach(() => useAuthStore.setState({ isAuthenticated: false }));

  it('keeps the active login and the other logins\' unread folders current, drawing nothing', () => {
    useAuthStore.setState({ isAuthenticated: true });
    const { container } = render(<MailUnreadHost />);
    expect(container).toBeEmptyDOMElement();
    expect(useMailUnreadSync).toHaveBeenCalledTimes(1);
    expect(useProMultiAccountMailboxes).toHaveBeenCalledWith(true);
  });
});
