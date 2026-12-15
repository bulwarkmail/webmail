import { render, screen } from '@testing-library/react';
import { fireEvent } from '@testing-library/dom';
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { ContactsSidebar } from '../contacts-sidebar';
import type { AddressBook, ContactCard } from '@/lib/jmap/types';

// The headings that fold a part of the Contacts sidebar (Address books, Groups,
// Categories, a shared account's books) are buttons. Each says whether its
// part is open (aria-expanded), as the same headings do in Mail, Calendar and
// Files, so a screen reader hears the state and a theme can read it.

// next-intl + next/navigation are mocked globally in vitest.setup (t returns the key).
vi.mock('@/stores/account-store', () => {
  const state = { accounts: [], activeAccountId: null };
  const hook = (sel?: (s: typeof state) => unknown) =>
    typeof sel === 'function' ? sel(state) : state;
  hook.getState = () => state;
  return { useAccountStore: hook };
});

const group = {
  id: 'g1',
  kind: 'group',
  name: { full: 'Team' },
  members: { '1': true },
} as unknown as ContactCard;

// Categories shows only once a contact has one.
const tagged = {
  id: 'c1',
  kind: 'individual',
  name: { full: 'Alice' },
  keywords: { Friends: true },
} as unknown as ContactCard;

const books: AddressBook[] = [
  { id: 'ab-1', name: 'Personal', isDefault: true },
  { id: 'ab-2', name: 'Work' },
  { id: 'ab-3', name: 'Shared book', isShared: true, accountId: 'account-2', accountName: 'Team account' },
];

function renderSidebar() {
  render(
    <ContactsSidebar
      groups={[group]}
      individuals={[tagged]}
      addressBooks={books}
      activeCategory="all"
      onSelectCategory={vi.fn()}
      onCreateGroup={vi.fn()}
      onCreateContact={vi.fn()}
    />,
  );
}

const heading = (text: string) => screen.getByText(text).closest('button')!;

describe('ContactsSidebar: section headings say whether they are open', () => {
  // What is folded is remembered in this browser.
  beforeEach(() => localStorage.clear());

  it.each([
    ['address_books.title', 'Work'],
    ['tabs.groups', 'Team'],
    ['address_books.shared_prefix', 'Shared book'],
  ])('%s is expanded, and collapsed after a click, then expanded again', (label, row) => {
    renderSidebar();
    const toggle = heading(label);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(row)).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(heading(label)).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(row)).not.toBeInTheDocument();

    fireEvent.click(heading(label));
    expect(heading(label)).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(row)).toBeInTheDocument();
  });

  it('Categories says so too', () => {
    renderSidebar();
    const toggle = heading('detail.categories');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Friends')).toBeInTheDocument();
    fireEvent.click(toggle);
    expect(heading('detail.categories')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Friends')).not.toBeInTheDocument();
  });
});
