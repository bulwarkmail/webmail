import { act, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

const sharedBy = vi.hoisted(() => ({ first: true, second: false }) as Record<string, boolean>);
vi.mock('@/lib/free-busy-share', () => ({
  freeBusyShareGroups: () => ['staff@example.org'],
  freeBusyShareState: async (client: { account: string }) => sharedBy[client.account],
  ensureFreeBusyShare: async () => 'shared',
}));

import { FreeBusyShareButton } from '../free-busy-share-button';
import { useAuthStore } from '@/stores/auth-store';

it('asks again for the account switched to, instead of keeping the answer of the last one', async () => {
  useAuthStore.setState({ client: { account: 'first' } } as never);
  render(<FreeBusyShareButton />);
  expect(await screen.findByRole('status')).toHaveTextContent('already');
  await act(async () => { useAuthStore.setState({ client: { account: 'second' } } as never); });
  expect(screen.getByTestId('free-busy-share-button')).toBeEnabled();
  expect(screen.queryByRole('status')).toBeNull();
});
