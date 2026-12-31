import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const dropSetAside = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/lib/offline/offline-mode', () => ({ dropSetAside, setAsideState: (entry: { count: number }) => (entry.count > 0 ? 'kept' : 'own'), waitingSetAside: () => ({ messages: 2, changes: 1 }) }));

import { useOfflineStore } from '@/lib/offline/state';
import { SetAsideNote } from '../set-aside-note';

afterEach(() => { useOfflineStore.setState({ setAside: {} }); });

it('has a row for each thing of the account, and deletes that one only after a yes', async () => {
  useOfflineStore.setState({ setAside: { 'aside:1': { account: 'alice', at: 1, count: 2 }, 'aside:2': { account: 'alice', at: 1, count: 0, own: true } } });
  render(<><SetAsideNote account="bob" /><SetAsideNote account="alice" /></>);
  expect(screen.getAllByTestId('offline-set-aside').map((row) => row.querySelector('p')!.textContent)).toEqual(['text', 'own']);
  const remove = () => fireEvent.click(screen.getAllByTestId('offline-set-aside-delete')[0]);
  remove();
  await waitFor(() => expect(screen.getByText(/delete_note/)).toBeInTheDocument());
  fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
  await waitFor(() => expect(screen.queryByText(/delete_note/)).not.toBeInTheDocument());
  expect(dropSetAside).not.toHaveBeenCalled();
  remove();
  await waitFor(() => expect(screen.getByText(/delete_note/)).toBeInTheDocument());
  fireEvent.click(screen.getAllByRole('button', { name: 'delete' }).find((button) => !button.dataset.testid)!);
  await waitFor(() => expect(dropSetAside).toHaveBeenCalledWith('aside:1'));
});
