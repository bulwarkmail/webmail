import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '@/stores/auth-store';
import { useAskForAccount } from '../use-ask-for-account';

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('@/i18n/catalog-ready', () => ({ isFullCatalogReady: () => true, waitForFullCatalog: async () => {} }));

const answers: boolean[] = [];

function Books({ placed }: { placed: boolean }) {
  const ask = useAskForAccount();
  const remove = <button onClick={() => { void ask.confirm({ at: 'b1', title: 'Delete book?', message: 'For good.' }).then((yes) => answers.push(yes)); }}>remove</button>;
  return <>{placed ? ask.place('b1', remove) : remove}{ask.fallback}</>;
}

beforeEach(() => { answers.length = 0; useAuthStore.setState({ activeAccountId: 'login-a' }); });
afterEach(() => { useAuthStore.setState({ activeAccountId: null }); });

describe('a question about something of the account on screen', () => {
  it.each([['in its row', true, 'group'], ['in the dialog that stands in', false, 'alertdialog']] as const)('goes with the account when it is asked %s', async (_where, placed, role) => {
    render(<Books placed={placed} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'remove' })); });
    expect(await screen.findByRole(role)).toBeInTheDocument();
    act(() => { useAuthStore.setState({ activeAccountId: 'login-b' }); });
    await waitFor(() => expect(answers).toEqual([false]));
    act(() => { useAuthStore.setState({ activeAccountId: 'login-a' }); });
    expect(screen.queryByRole(role)).toBeNull();
  });
});
