import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useListConfirmDialog } from '../use-list-confirm-dialog';

const QUESTION = { title: 'Delete?', message: '' };

const start = () => {
  useAuthStore.setState({ activeAccountId: 'login-a' });
  useEmailStore.setState({ selectedMailbox: 'inbox', selectedKeywordAccountId: null, viewingAccountId: null, emails: [] });
};
beforeEach(start);
afterEach(() => { useAuthStore.setState({ activeAccountId: null }); });

/** Asks, does `meanwhile`, and says yes, with the change drawn before it or not. */
async function answer(meanwhile: () => void, drawn: boolean): Promise<{ asking: boolean; yes: boolean | undefined }> {
  const { result } = renderHook(() => useListConfirmDialog());
  let yes: boolean | undefined;
  act(() => { void result.current.confirm(QUESTION).then((answered) => { yes = answered; }); });
  const { onConfirm } = result.current.dialogProps;
  await act(async () => {
    meanwhile();
    if (!drawn) onConfirm();
  });
  const asking = result.current.dialogProps.isOpen;
  await act(async () => { if (drawn && asking) result.current.dialogProps.onConfirm(); });
  return { asking, yes };
}

describe('a question about the mail list', () => {
  it('counts while its list is open, also when mail arrives', async () => {
    expect(await answer(() => useEmailStore.setState({ emails: [{ id: 'new' }] as never }), true)).toEqual({ asking: true, yes: true });
  });

  it.each([
    ['folder', () => useEmailStore.getState().selectMailbox('team:inbox')],
    ['login', () => useAuthStore.setState({ activeAccountId: 'login-b' })],
    ['browsed login', () => useEmailStore.setState({ viewingAccountId: 'login-b' })],
    ["account's tag", () => useEmailStore.setState({ selectedKeywordAccountId: 'login-b' })],
  ])('goes with another %s, and a yes in the same moment is none', async (_what, change) => {
    expect(await answer(change, true)).toEqual({ asking: false, yes: false });
    start();
    expect((await answer(change, false)).yes).toBe(false);
  });

  it('draws nothing again for another list while no question is open', () => {
    let draws = 0;
    renderHook(() => { draws++; return useListConfirmDialog(); });
    act(() => useEmailStore.getState().selectMailbox('team:inbox'));
    expect(draws).toBe(1);
  });
});
