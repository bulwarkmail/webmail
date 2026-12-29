import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { AskPlace, MailAskProvider, readerPlace, rowPlace, selectionPlace, useMailAskOwner, type MailAsk } from '../mail-ask';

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

describe('a question in a list row', () => {
  it.each([
    ['goes unanswered when a folder of another account is opened', 'team:inbox', false],
    ['stays when another folder of its account is opened', 'trash', undefined],
  ] as const)('%s', async (_what, opened, expected) => {
    render(<Page />);
    let answer: boolean | undefined;
    await act(async () => { void ask.confirm({ at: rowPlace(message), title: 'Delete for good?', message: '' }).then((yes) => { answer = yes; }); });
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

// Nothing on the page shows the place: the dialog asks, and no row takes it along.
describe('a question in the dialog', () => {
  it.each([
    ['about the ticked rows goes', selectionPlace(new Set(['a'])), false, () => useEmailStore.getState().selectMailbox('team:inbox'), false],
    ['about the open message goes', readerPlace(message), false, () => useEmailStore.getState().selectMailbox('team:inbox'), false],
    ['of a tab with a message of its own stays', readerPlace(message), true, () => useEmailStore.getState().selectMailbox('team:inbox'), undefined],
    ['about the ticked rows goes for a search, too', selectionPlace(new Set(['a'])), false, () => useEmailStore.setState({ searchQuery: 'x', searchMailboxId: 'team:inbox' }), false],
  ] as const)('%s when a folder of another account is shown', async (_what, at, ownMessage, show, expected) => {
    render(<Page ownMessage={ownMessage} />);
    let answer: boolean | undefined;
    await act(async () => { void ask.confirm({ at, title: 'Delete for good?', message: '' }).then((yes) => { answer = yes; }); });
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    await act(async () => { show(); });
    expect(screen.queryByRole('alertdialog') === null).toBe(expected === false);
    expect(answer).toBe(expected);
  });
});
