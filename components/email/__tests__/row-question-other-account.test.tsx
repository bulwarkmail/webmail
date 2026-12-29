import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { AskPlace, FOLDERS_PLACE, MailAskProvider, readerPlace, rowPlace, selectionPlace, useMailAskOwner, type MailAsk } from '../mail-ask';

// A question in a list row ("Delete for good?") is about that row's message.
// Message ids repeat between a login's accounts, so in a shared mailbox the
// row of the same id is another message, and a yes there would delete it.

vi.mock('@/i18n/catalog-ready', () => ({ isFullCatalogReady: () => true, waitForFullCatalog: async () => {} }));

const folder = (id: string, over: Partial<Mailbox> = {}) => ({ id, name: id, ...over }) as unknown as Mailbox;
const message = { id: 'a' } as Email;

let ask!: MailAsk;
/** The page's question and the row that message has in the folder shown. */
function Page({ ownMessage }: { ownMessage?: boolean }) {
  const owner = useMailAskOwner({ ownMessage });
  ask = owner.ask;
  return <MailAskProvider value={owner.ask}><AskPlace at={rowPlace(message)}>row</AskPlace>{owner.fallback}</MailAskProvider>;
}

const authAtStart = useAuthStore.getState();
const mailAtStart = useEmailStore.getState();
beforeEach(() => {
  useAuthStore.setState({ activeAccountId: 'carol' });
  useEmailStore.setState({
    mailboxes: [folder('inbox'), folder('trash'), folder('team:inbox', { isShared: true, accountId: 'team', originalId: 'inbox' })],
    selectedMailbox: 'inbox',
  });
});
afterEach(() => { useAuthStore.setState(authAtStart, true); useEmailStore.setState(mailAtStart, true); });

describe('a question about a message', () => {
  // Only the row is on the page: the others are asked in the dialog.
  it.each([
    ['in a row goes with its folder', rowPlace(message), 'team:inbox', false, false],
    ['in a row goes with its folder, also within the account', rowPlace(message), 'trash', false, false],
    ['about the ticked rows goes with their folder', selectionPlace(new Set(['a'])), 'team:inbox', false, false],
    ['about the open message goes with its folder', readerPlace(message), 'team:inbox', false, false],
    ['of a tab with a message of its own stays', readerPlace(message), 'team:inbox', true, undefined],
    ['about the folders stays', FOLDERS_PLACE, 'trash', false, undefined],
  ] as const)('%s', async (_what, at, opened, ownMessage, expected) => {
    render(<Page ownMessage={ownMessage} />);
    let answer: boolean | undefined;
    await act(async () => { void ask.confirm({ at, title: 'Delete for good?', message: '' }).then((yes) => { answer = yes; }); });
    expect(screen.getByText('Delete for good?')).toBeInTheDocument();
    await act(async () => { useEmailStore.getState().selectMailbox(opened); });
    expect(screen.queryByText('Delete for good?') === null).toBe(expected === false);
    expect(answer).toBe(expected);
  });

  it('is over as soon as the folder has changed', async () => {
    render(<Page />);
    let answer: boolean | undefined;
    await act(async () => { void ask.confirm({ at: rowPlace(message), title: 'Delete for good?', message: '' }).then((yes) => { answer = yes; }); });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'confirm' }));
      useEmailStore.getState().selectMailbox('team:inbox');
    });
    expect(answer).toBe(false);
  });
});
