import { act, render, screen, within } from '@testing-library/react';
import { fireEvent } from '@testing-library/dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ContactsSidebar } from '../contacts-sidebar';
import { draggedData, foreignDrag } from '@/lib/__tests__/helpers/drag-transfer';
import { useContactStore } from '@/stores/contact-store';
import type { AddressBook, ContactCard } from '@/lib/jmap/types';

// next-intl + next/navigation are mocked globally in vitest.setup (t returns the key).
vi.mock('@/stores/account-store', () => {
  const state = { accounts: [], activeAccountId: null };
  const hook = (sel?: (s: typeof state) => unknown) =>
    typeof sel === 'function' ? sel(state) : state;
  hook.getState = () => state;
  return { useAccountStore: hook, onAccountRemoved: () => () => {} };
});

const group = {
  id: 'g1',
  kind: 'group',
  name: { full: 'Team' },
  members: { '1': true },
} as unknown as ContactCard;

function renderSidebar(onComposeGroup = vi.fn()) {
  render(
    <ContactsSidebar
      groups={[group]}
      individuals={[]}
      addressBooks={[]}
      activeCategory="all"
      onSelectCategory={vi.fn()}
      onCreateGroup={vi.fn()}
      onCreateContact={vi.fn()}
      onEditGroup={vi.fn()}
      onDeleteGroup={vi.fn()}
      onComposeGroup={onComposeGroup}
    />,
  );
  return onComposeGroup;
}

// First in the file: React warns about an unknown DOM prop only once per run.
describe('ContactsSidebar — row props', () => {
  it('keeps the long-press state off the row element', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      renderSidebar();
      const unknownProp = errors.mock.calls.some((args) => args.some((a) => String(a).includes('isPressed')));
      expect(unknownProp).toBe(false);
    } finally {
      errors.mockRestore();
    }
  });
});

describe('ContactsSidebar — compose to group', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows a "Send email to group" submenu in the group context menu', () => {
    renderSidebar();
    fireEvent.contextMenu(screen.getByText('Team'));
    expect(screen.getByText('groups.send_email')).toBeInTheDocument();
    // and the existing Edit/Delete entries still render, Delete named as in the group's own ⋮
    expect(screen.getByText('groups.edit')).toBeInTheDocument();
    expect(screen.getByText('groups.delete')).toBeInTheDocument();
  });

  it('calls onComposeGroup(groupId, field) when a To/Cc/Bcc item is clicked', () => {
    const onComposeGroup = renderSidebar();
    fireEvent.contextMenu(screen.getByText('Team'));

    // Open the submenu (hover) then click "Cc".
    const trigger = screen.getByText('groups.send_email').closest('.relative')!;
    fireEvent.mouseOver(trigger);
    fireEvent.mouseEnter(trigger);

    fireEvent.click(screen.getByText('groups.send_email_cc'));
    expect(onComposeGroup).toHaveBeenCalledWith('g1', 'cc');
  });
});

const books: AddressBook[] = [
  { id: 'ab-1', name: 'Personal', isDefault: true },
  { id: 'ab-2', name: 'Work' },
  { id: 'ab-3', name: 'Team', isShared: true, accountId: 'account-2', accountName: 'Team account' },
];

function renderBooksSidebar(onSetDefaultAddressBook = vi.fn()) {
  render(
    <ContactsSidebar
      groups={[]}
      individuals={[]}
      addressBooks={books}
      activeCategory="all"
      onSelectCategory={vi.fn()}
      onCreateGroup={vi.fn()}
      onCreateContact={vi.fn()}
      onSetDefaultAddressBook={onSetDefaultAddressBook}
    />,
  );
  return onSetDefaultAddressBook;
}

describe('ContactsSidebar - set default address book', () => {
  beforeEach(() => vi.clearAllMocks());

  it('offers "Set as default" for an owned, non-default book', () => {
    const onSetDefaultAddressBook = renderBooksSidebar();
    fireEvent.contextMenu(screen.getByText('Work'));

    fireEvent.click(screen.getByText('address_books.set_default'));
    expect(onSetDefaultAddressBook).toHaveBeenCalledWith(expect.objectContaining({ id: 'ab-2' }));
  });

  it('hides it for the book that is already the default', () => {
    renderBooksSidebar();
    fireEvent.contextMenu(screen.getByText('Personal'));

    expect(screen.queryByText('address_books.set_default')).not.toBeInTheDocument();
  });

  it('offers a writable shared book', () => {
    const writable = { ...books[2], myRights: { mayWrite: true } } as AddressBook;
    const choose = vi.fn();
    render(<ContactsSidebar groups={[]} individuals={[]} addressBooks={[writable]} activeCategory="all"
      onSelectCategory={vi.fn()} onCreateGroup={vi.fn()} onCreateContact={vi.fn()} onSetDefaultAddressBook={choose} />);
    fireEvent.contextMenu(screen.getByText('Team'));
    fireEvent.click(screen.getByText('address_books.set_default'));
    expect(choose).toHaveBeenCalledWith(writable);
  });

  it('hides it without write permission on a shared book', () => {
    renderBooksSidebar();
    fireEvent.contextMenu(screen.getByText('Team'));

    expect(screen.queryByText('address_books.set_default')).not.toBeInTheDocument();
  });
});

describe('ContactsSidebar — row menus without a right-click', () => {
  const carol = {
    id: 'c1',
    addressBookIds: {},
    name: { full: 'Carol' },
    keywords: { Friends: true },
  } as unknown as ContactCard;

  function renderRows(onDeleteKeyword = vi.fn(), onRenameKeyword = vi.fn()) {
    render(
      <ContactsSidebar
        groups={[group]}
        individuals={[carol]}
        addressBooks={[]}
        activeCategory="all"
        onSelectCategory={vi.fn()}
        onCreateGroup={vi.fn()}
        onCreateContact={vi.fn()}
        onEditGroup={vi.fn()}
        onDeleteGroup={vi.fn()}
        onRenameKeyword={onRenameKeyword}
        onDeleteKeyword={onDeleteKeyword}
      />,
    );
    return { onDeleteKeyword, onRenameKeyword };
  }

  it('opens a category menu from its ⋮, with Delete category', () => {
    const { onDeleteKeyword } = renderRows();
    const row = screen.getByText('Friends').closest('div')!;
    fireEvent.click(within(row).getByRole('button', { name: 'row_actions' }));
    expect(screen.getByText('rename_category')).toBeInTheDocument();
    fireEvent.click(screen.getByText('delete_category'));
    expect(onDeleteKeyword).toHaveBeenCalledWith('Friends');
  });

  it('opens a group menu on long-press', () => {
    vi.useFakeTimers();
    try {
      renderRows();
      const row = screen.getByText('Team').closest('div')!;
      const touchStart = new Event('touchstart', { bubbles: true });
      Object.defineProperty(touchStart, 'touches', { value: [{ clientX: 5, clientY: 5 }] });
      act(() => { row.dispatchEvent(touchStart); });
      act(() => { vi.advanceTimersByTime(600); });
      expect(screen.getByText('groups.edit')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

// The ⋮ of an address book, group or category row says whether its menu is
// open, as the head's "+" and the menu buttons in Files' header do.
describe('ContactsSidebar - row menu buttons say when their menu is open', () => {
  const carol = {
    id: 'c1',
    addressBookIds: {},
    name: { full: 'Carol' },
    keywords: { Friends: true },
  } as unknown as ContactCard;

  function renderAll() {
    render(
      <ContactsSidebar
        groups={[group]}
        individuals={[carol]}
        addressBooks={books.slice(0, 2)}
        activeCategory="all"
        onSelectCategory={vi.fn()}
        onCreateGroup={vi.fn()}
        onCreateContact={vi.fn()}
        onEditGroup={vi.fn()}
        onDeleteGroup={vi.fn()}
        onRenameKeyword={vi.fn()}
        onDeleteKeyword={vi.fn()}
        onRenameAddressBook={vi.fn()}
        onSetDefaultAddressBook={vi.fn()}
      />,
    );
  }
  const dots = (name: string) => within(screen.getByText(name).closest('div')!).getByRole('button', { name: 'row_actions' });

  for (const name of ['Work', 'Team', 'Friends']) {
    it(`${name}: false at rest, true while its menu is open, false again once it closes`, () => {
      renderAll();
      expect(dots(name)).toHaveAttribute('aria-haspopup', 'menu');
      expect(dots(name)).toHaveAttribute('aria-expanded', 'false');
      fireEvent.click(dots(name));
      expect(screen.getByRole('menu')).toBeInTheDocument();
      expect(dots(name)).toHaveAttribute('aria-expanded', 'true');
      // Only that row's.
      for (const other of ['Personal', 'Work', 'Team', 'Friends'].filter((n) => n !== name)) {
        expect(dots(other)).toHaveAttribute('aria-expanded', 'false');
      }
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.queryByRole('menu')).toBeNull();
      expect(dots(name)).toHaveAttribute('aria-expanded', 'false');
    });
  }

  it('says so when the menu was opened by a right-click too', () => {
    renderAll();
    fireEvent.contextMenu(screen.getByText('Work'));
    expect(dots('Work')).toHaveAttribute('aria-expanded', 'true');
  });
});

// iOS writes an empty CATEGORIES: line, which the server keeps as "": true.
describe('ContactsSidebar — blank categories', () => {
  it('lists no blank category and counts such a card as uncategorized', () => {
    const blankOnly = { id: 'b1', addressBookIds: {}, name: { full: 'Ann' }, keywords: { '': true } } as unknown as ContactCard;
    const withFriends = { id: 'b2', addressBookIds: {}, name: { full: 'Ben' }, keywords: { ' ': true, Friends: true } } as unknown as ContactCard;
    render(
      <ContactsSidebar
        groups={[]}
        individuals={[blankOnly, withFriends]}
        addressBooks={[]}
        activeCategory="all"
        onSelectCategory={vi.fn()}
        onCreateGroup={vi.fn()}
        onCreateContact={vi.fn()}
        onEditGroup={vi.fn()}
        onDeleteGroup={vi.fn()}
      />,
    );
    const noCategory = screen.getByText('no_category').closest('button')!;
    expect(noCategory).toHaveTextContent('1');
    // The section holds its header, "No category" and one row per category.
    const section = noCategory.closest('[data-nav-row]')!.parentElement!;
    expect(section.children).toHaveLength(3);
    expect(within(section).getByText('Friends')).toBeInTheDocument();
  });
});

describe('ContactsSidebar — categories section', () => {
  it('leaves the section out while no contact has a category', () => {
    const plain = { id: 'p1', addressBookIds: {}, name: { full: 'Ann' } } as unknown as ContactCard;
    render(
      <ContactsSidebar
        groups={[]}
        individuals={[plain]}
        addressBooks={[]}
        activeCategory="all"
        onSelectCategory={vi.fn()}
        onCreateGroup={vi.fn()}
        onCreateContact={vi.fn()}
        onEditGroup={vi.fn()}
        onDeleteGroup={vi.fn()}
      />,
    );
    expect(screen.queryByText('detail.categories')).not.toBeInTheDocument();
    expect(screen.queryByText('no_category')).not.toBeInTheDocument();
  });
});

// The headings that fold a part of the Contacts sidebar (Address books, Groups,
// Categories, a shared account's books) are buttons. Each says whether its
// part is open (aria-expanded), as the same headings do in Mail, Calendar and
// Files, so a screen reader hears the state and a theme can read it.

// Categories shows only once a contact has one.
const tagged = {
  id: 'c1',
  kind: 'individual',
  name: { full: 'Alice' },
  keywords: { Friends: true },
} as unknown as ContactCard;

const sectionBooks: AddressBook[] = [
  { id: 'ab-1', name: 'Personal', isDefault: true },
  { id: 'ab-2', name: 'Work' },
  { id: 'ab-3', name: 'Shared book', isShared: true, accountId: 'account-2', accountName: 'Team account' },
];

function renderSectionSidebar() {
  render(
    <ContactsSidebar
      groups={[group]}
      individuals={[tagged]}
      addressBooks={sectionBooks}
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
    renderSectionSidebar();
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
    renderSectionSidebar();
    const toggle = heading('detail.categories');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Friends')).toBeInTheDocument();
    fireEvent.click(toggle);
    expect(heading('detail.categories')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Friends')).not.toBeInTheDocument();
  });
});

describe('ContactsSidebar — the menu of All, the headings and the empty space', () => {
  it('makes what the + makes, instead of the browser\'s menu', () => {
    const onCreateContact = vi.fn();
    render(
      <ContactsSidebar
        groups={[group]} individuals={[]} addressBooks={[]} activeCategory="all" onSelectCategory={vi.fn()} onCreateGroup={vi.fn()}
        onCreateContact={onCreateContact} onCreateAddressBook={vi.fn()} onImport={vi.fn()} directoryCount={2}
      />,
    );
    const labels = () => screen.getAllByRole('menuitem').map((item) => item.textContent);
    const all = ['create_new', 'groups.create', 'new_address_book_menu', 'import_menu', 'address_books.manage'];
    for (const place of [screen.getByText('tabs.all'), screen.getByText('directory.title'), screen.getByText('tabs.groups')]) {
      expect(fireEvent.contextMenu(place, { clientX: 5, clientY: 5 })).toBe(false);
      expect(labels()).toEqual(all);
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    }
    fireEvent.contextMenu(screen.getByText('tabs.all'), { clientX: 5, clientY: 5 });
    fireEvent.click(screen.getByText('create_new'));
    expect(onCreateContact).toHaveBeenCalledTimes(1);
  });
});

describe('ContactsSidebar — contacts dropped on an address book', () => {
  const book = { id: 'second', name: 'Second', myRights: { mayWrite: true } } as unknown as AddressBook;

  it.each([
    ['takes one of its own account', (data: Record<string, string>) => draggedData(data, ''), [['b'], book]],
    ['takes none of another account, whose contact has the same id', (data: Record<string, string>) => draggedData(data, 'alice@mail.example.org'), null],
    ['takes none from another page', foreignDrag, null],
  ])('%s', (_what, dragged, moved) => {
    useContactStore.setState({ contacts: [{ id: 'b', name: { full: 'Bob customer' } } as unknown as ContactCard] });
    const onDropContacts = vi.fn();
    render(
      <ContactsSidebar
        groups={[]} individuals={[]} addressBooks={[book]} activeCategory="all" onDropContacts={onDropContacts}
        onSelectCategory={vi.fn()} onCreateGroup={vi.fn()} onCreateContact={vi.fn()} onEditGroup={vi.fn()} onDeleteGroup={vi.fn()} onComposeGroup={vi.fn()}
      />,
    );
    fireEvent.drop(screen.getByText('Second'), { dataTransfer: dragged({ 'application/x-contact-ids': '["b"]' }) });
    expect(onDropContacts.mock.calls).toEqual(moved ? [moved] : []);
  });
});

describe('ContactsSidebar — read-only shared address book (#2537)', () => {
  it('shows no menu button and opens no empty menu when no action is allowed on the book', () => {
    const readOnlyShared = {
      id: 'bob:shared',
      name: 'Shared Directory',
      isShared: true,
      accountId: 'bob',
      accountName: 'bob@example.org',
      myRights: { mayRead: true, mayWrite: false, mayShare: false, mayDelete: false },
    } as unknown as AddressBook;
    render(
      <ContactsSidebar
        groups={[]}
        individuals={[]}
        addressBooks={[readOnlyShared]}
        activeCategory="all"
        onSelectCategory={vi.fn()}
        onCreateGroup={vi.fn()}
        onCreateContact={vi.fn()}
        onCreateContactInBook={vi.fn()}
        onRenameAddressBook={vi.fn()}
        onShareAddressBook={vi.fn()}
        onSetDefaultAddressBook={vi.fn()}
        onDeleteAddressBook={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'row_actions' })).toBeNull();
    fireEvent.contextMenu(screen.getByText('Shared Directory'));
    const menu = screen.queryByRole('menu');
    if (menu) expect(within(menu).getAllByRole('menuitem').length).toBeGreaterThan(0);
  });
});
