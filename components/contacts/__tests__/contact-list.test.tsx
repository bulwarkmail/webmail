import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { ContactList } from '../contact-list';
import { useSettingsStore } from '@/stores/settings-store';
import { usePolicyStore } from '@/stores/policy-store';
import type { ContactCard } from '@/lib/jmap/types';

function makeContact(overrides: Partial<ContactCard> & { id: string }): ContactCard {
  return {
    addressBookIds: {},
    ...overrides,
  };
}

const alice = makeContact({
  id: '1',
  name: { components: [{ kind: 'given', value: 'Alice' }, { kind: 'surname', value: 'Smith' }], isOrdered: true },
  emails: { e0: { address: 'alice@example.com' } },
});

const bob = makeContact({
  id: '2',
  name: { components: [{ kind: 'given', value: 'Bob' }, { kind: 'surname', value: 'Jones' }], isOrdered: true },
  emails: { e0: { address: 'bob@example.com' } },
});

const defaultProps = {
  contacts: [alice, bob],
  selectedContactId: null,
  searchQuery: '',
  onSearchChange: vi.fn(),
  onSelectContact: vi.fn(),
  onCreateNew: vi.fn(),
  selectedContactIds: new Set<string>(),
  onToggleSelection: vi.fn(),
  onSelectRangeContacts: vi.fn(),
  onSelectAll: vi.fn(),
  onClearSelection: vi.fn(),
  onBulkDelete: vi.fn(),
  onBulkAddToGroup: vi.fn(),
  onBulkExport: vi.fn(),
  onEditContact: vi.fn(),
  onDeleteContact: vi.fn(),
  onAddContactToGroup: vi.fn(),
};

describe('ContactList', () => {

  it('filters contacts by search query', () => {
    render(<ContactList {...defaultProps} searchQuery="alice" />);
    expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    expect(screen.queryByText('Bob Jones')).not.toBeInTheDocument();
  });

  it('finds a contact by department, job title or address', () => {
    const carol = makeContact({
      id: '4',
      name: { components: [{ kind: 'given', value: 'Carol' }], isOrdered: true },
      organizations: { o0: { name: 'ACME', units: [{ name: 'Purchasing' }] } },
      titles: { t0: { name: 'Buyer' } },
      addresses: { a0: { locality: 'Springfield' } },
    });
    for (const query of ['purchasing', 'buyer', 'springfield']) {
      const { unmount } = render(<ContactList {...defaultProps} contacts={[alice, carol]} searchQuery={query} />);
      expect(screen.getByText('Carol')).toBeInTheDocument();
      expect(screen.queryByText('Alice Smith')).not.toBeInTheDocument();
      unmount();
    }
  });

  it('shows empty state when no contacts match', () => {
    render(<ContactList {...defaultProps} contacts={[]} />);
    expect(screen.getByText('empty_state_title')).toBeInTheDocument();
  });

  it('shows placeholders instead of the empty state while contacts are loading', () => {
    render(<ContactList {...defaultProps} contacts={[]} isLoading />);
    expect(screen.queryByText('empty_state_title')).toBeNull();
    expect(screen.getByTestId('contact-list-skeleton')).toBeInTheDocument();
  });

  it('puts a banner at the top of the scrolling list, so its arrival moves nothing on screen', () => {
    const { rerender } = render(<ContactList {...defaultProps} contacts={[]} isLoading />);
    const scroller = screen.getByTestId('contact-list-skeleton').parentElement!;
    rerender(<ContactList {...defaultProps} banner={<button type="button">Possible duplicates (1)</button>} />);
    // The same scroll area as the loading rows, with the banner inside it, and
    // a list of its own, not the loading one moved down.
    expect(screen.getByRole('listbox').parentElement).toBe(scroller);
    expect(scroller.firstElementChild).toBe(screen.getByRole('button', { name: 'Possible duplicates (1)' }));
  });

  it('shows the contacts as soon as they are there, even while loading', () => {
    render(<ContactList {...defaultProps} isLoading />);
    expect(screen.queryByTestId('contact-list-skeleton')).toBeNull();
  });

  it('shows search empty state when search has no results', () => {
    render(<ContactList {...defaultProps} searchQuery="zzz" />);
    expect(screen.getByText('empty_search')).toBeInTheDocument();
  });

  it('has no action bar of its own while contacts are selected: the pane carries the actions', () => {
    render(<ContactList {...defaultProps} selectedContactIds={new Set(['1'])} />);
    expect(screen.queryByText('bulk.delete')).not.toBeInTheDocument();
    expect(screen.queryByText('bulk.export')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'bulk.clear' })).not.toBeInTheDocument();
    // One box per row and one over them: nothing else selects.
    expect(screen.getAllByRole('checkbox')).toHaveLength(3);
  });

  it.each([
    ['1.0', { kind: 'photo' as const, blobId: 'dbcX', mediaType: 'image/jpeg' }],
    ['0.16', { kind: 'photo' as const, uri: 'data:image/jpeg;base64,/9j/', mediaType: 'image/jpeg' }],
  ])('counts a Stalwart %s photo for the "has photo" filter', (_version, photo) => {
    const carla = makeContact({
      id: '5',
      name: { components: [{ kind: 'given', value: 'Carla' }, { kind: 'surname', value: 'Diaz' }], isOrdered: true },
      media: { photo },
    });
    render(<ContactList {...defaultProps} contacts={[alice, carla]} />);

    fireEvent.click(screen.getByLabelText('filters.toggle'));
    fireEvent.click(screen.getByText('filters.has_photo'));

    expect(screen.getByText('Carla Diaz')).toBeInTheDocument();
    expect(screen.queryByText('Alice Smith')).not.toBeInTheDocument();
  });

  describe('sort order (#963)', () => {
    const carol = makeContact({
      id: '4',
      name: { components: [{ kind: 'given', value: 'Carol' }, { kind: 'surname', value: 'Smith' }], isOrdered: true },
    });
    const family = [alice, bob, carol];
    const NAME = /^(Alice Smith|Bob Jones|Carol Smith)$/;
    const renderedNames = () => screen.getAllByText(NAME).map((el) => el.textContent);

    afterEach(() => {
      useSettingsStore.setState({ sortContactsByLastName: false, groupContactsByLetter: true });
    });

    it('sorts by display name by default', () => {
      render(<ContactList {...defaultProps} contacts={family} />);
      expect(renderedNames()).toEqual(['Alice Smith', 'Bob Jones', 'Carol Smith']);
      expect(screen.getByText('A')).toBeInTheDocument();
      expect(screen.getByText('B')).toBeInTheDocument();
      expect(screen.getByText('C')).toBeInTheDocument();
    });

    it('groups family members together when sorting by last name', () => {
      useSettingsStore.setState({ sortContactsByLastName: true });
      render(<ContactList {...defaultProps} contacts={family} />);
      expect(renderedNames()).toEqual(['Bob Jones', 'Alice Smith', 'Carol Smith']);
      // Letter headers follow the surname, not the given name.
      expect(screen.getByText('J')).toBeInTheDocument();
      expect(screen.getByText('S')).toBeInTheDocument();
      expect(screen.queryByText('A')).not.toBeInTheDocument();
    });

    it('still matches the search query against the display name', () => {
      useSettingsStore.setState({ sortContactsByLastName: true });
      render(<ContactList {...defaultProps} contacts={family} searchQuery="alice" />);
      expect(renderedNames()).toEqual(['Alice Smith']);
    });
  });


  it("writes to a contact from the right-click menu in the app's composer, not through mailto:", () => {
    const onComposeContact = vi.fn();
    const href = window.location.href;
    render(<ContactList {...defaultProps} onComposeContact={onComposeContact} />);
    fireEvent.contextMenu(screen.getByText('Alice Smith'));
    fireEvent.click(screen.getByText('context_menu.send_email'));
    expect(onComposeContact).toHaveBeenCalledWith(alice);
    expect(window.location.href).toBe(href);
  });

  it("moves a contact to another address book from its right-click menu", () => {
    const onMoveContacts = vi.fn();
    const { unmount } = render(<ContactList {...defaultProps} onMoveContacts={onMoveContacts} />);
    fireEvent.contextMenu(screen.getByText('Alice Smith'));
    fireEvent.click(screen.getByText('address_books.move_to'));
    expect(onMoveContacts).toHaveBeenCalledWith(['1']);
    unmount();
  });

  it("moves through the list with the arrow keys and opens the contact, like Mail and Files", () => {
    const onSelectContact = vi.fn();
    render(<ContactList {...defaultProps} onSelectContact={onSelectContact} />);
    const rows = screen.getAllByRole('option');
    expect(rows[0]).toHaveAttribute('tabindex', '0');
    expect(rows[1]).toHaveAttribute('tabindex', '-1');
    rows[0].focus();
    fireEvent.keyDown(rows[0], { key: 'ArrowDown' });
    expect(onSelectContact).toHaveBeenLastCalledWith('2');
    expect(document.activeElement).toBe(screen.getAllByRole('option')[1]);
  });

  it("doesn't delete with the keyboard what is in a read-only address book", () => {
    const onBulkDelete = vi.fn();
    const onDeleteContact = vi.fn();
    const props = { ...defaultProps, onBulkDelete, onDeleteContact, isContactReadOnly: (c: { id: string }) => c.id === '1' };
    const { container, rerender } = render(<ContactList {...props} />);
    const press = (id: string) => {
      const row = container.querySelector<HTMLElement>(`[data-contact-id="${id}"]`)!;
      act(() => row.focus());
      fireEvent.keyDown(row, { key: 'Delete' });
    };
    press('1');
    expect(onDeleteContact).not.toHaveBeenCalled();
    press('2');
    expect(onDeleteContact).toHaveBeenCalledTimes(1);
    rerender(<ContactList {...props} selectedContactIds={new Set(['1'])} />);
    press('1');
    expect(onBulkDelete).not.toHaveBeenCalled();
    rerender(<ContactList {...props} selectedContactIds={new Set(['1', '2'])} />);
    press('1');
    expect(onBulkDelete).toHaveBeenCalledTimes(1);
  });

  it("selects all with Ctrl+A, deletes with Delete, clears with Escape, and searches with /", () => {
    const onSelectAll = vi.fn();
    const onBulkDelete = vi.fn();
    const onClearSelection = vi.fn();
    const { rerender } = render(<ContactList {...defaultProps} onSelectAll={onSelectAll} onBulkDelete={onBulkDelete} onClearSelection={onClearSelection} />);
    const row = screen.getAllByRole('option')[0];
    fireEvent.keyDown(row, { key: 'a', code: 'KeyA', ctrlKey: true });
    expect(onSelectAll).toHaveBeenCalledWith(['1', '2']);

    rerender(<ContactList {...defaultProps} selectedContactIds={new Set(['1'])} onSelectAll={onSelectAll} onBulkDelete={onBulkDelete} onClearSelection={onClearSelection} />);
    fireEvent.keyDown(screen.getAllByRole('option')[0], { key: 'Delete' });
    expect(onBulkDelete).toHaveBeenCalled();
    fireEvent.keyDown(screen.getAllByRole('option')[0], { key: 'Escape' });
    expect(onClearSelection).toHaveBeenCalled();

    fireEvent.keyDown(document.body, { key: '/' });
    expect(document.activeElement).toBe(screen.getByPlaceholderText('search_placeholder'));
  });

  it('filters a Timestamp birthday by its UTC month west of UTC', () => {
    const originalTZ = process.env.TZ;
    process.env.TZ = 'America/Toronto';
    try {
      const carol = makeContact({
        id: '4',
        name: { components: [{ kind: 'given', value: 'Carol' }], isOrdered: true },
        anniversaries: { b1: { '@type': 'Anniversary', kind: 'birth', date: { '@type': 'Timestamp', utc: '1985-03-01T00:00:00Z' } } },
      } as Partial<ContactCard> & { id: string });
      render(<ContactList {...defaultProps} contacts={[alice, carol]} />);
      fireEvent.click(screen.getByLabelText('filters.toggle'));
      fireEvent.change(screen.getByLabelText('filters.birthday_month'), { target: { value: '3' } });
      expect(screen.getByText('Carol')).toBeInTheDocument();
      expect(screen.queryByText('Alice Smith')).not.toBeInTheDocument();
    } finally {
      if (originalTZ === undefined) delete process.env.TZ;
      else process.env.TZ = originalTZ;
    }
  });

  it("opens a contact's menu on long-press, with Select to start selecting", () => {
    vi.useFakeTimers();
    try {
      const onToggleSelection = vi.fn();
      render(<ContactList {...defaultProps} onToggleSelection={onToggleSelection} />);
      const row = screen.getAllByRole('option')[0];
      const touchStart = new Event('touchstart', { bubbles: true });
      Object.defineProperty(touchStart, 'touches', { value: [{ clientX: 5, clientY: 5 }] });
      act(() => { row.dispatchEvent(touchStart); });
      act(() => { vi.advanceTimersByTime(600); });
      fireEvent.click(screen.getByText('filters.select'));
      expect(onToggleSelection).toHaveBeenCalledWith('1');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('ContactList — the select-all box', () => {
  it('shows a partly selected list as mixed, not as an empty box', () => {
    render(<ContactList {...defaultProps} selectedContactIds={new Set(['1'])} />);
    const box = screen.getByRole('checkbox', { name: 'bulk.select_all' });
    expect(box).toHaveAttribute('aria-checked', 'mixed');
    expect(box.querySelector('.tabler-icon-minus')).not.toBeNull();
  });

  it('selects every contact in the list from an empty box, and clears a full one', () => {
    const onSelectAll = vi.fn();
    const onClearSelection = vi.fn();
    const onToggleSelection = vi.fn();
    const { rerender } = render(<ContactList {...defaultProps} onSelectAll={onSelectAll} onClearSelection={onClearSelection} onToggleSelection={onToggleSelection} />);
    const empty = screen.getByRole('checkbox', { name: 'bulk.select_all' });
    expect(empty).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(empty);
    expect(onSelectAll).toHaveBeenCalledWith(['1', '2']);
    expect(onToggleSelection).not.toHaveBeenCalled();

    rerender(<ContactList {...defaultProps} selectedContactIds={new Set(['1', '2'])} onSelectAll={onSelectAll} onClearSelection={onClearSelection} onToggleSelection={onToggleSelection} />);
    const full = screen.getByRole('checkbox', { name: 'bulk.clear' });
    expect(full).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(full);
    expect(onClearSelection).toHaveBeenCalled();
  });

  it("ticks a row from its own box without opening the contact", () => {
    const onToggleSelection = vi.fn();
    const onSelectContact = vi.fn();
    render(<ContactList {...defaultProps} onToggleSelection={onToggleSelection} onSelectContact={onSelectContact} />);
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'select_contact' })[1]);
    expect(onToggleSelection).toHaveBeenCalledWith('2');
    expect(onSelectContact).not.toHaveBeenCalled();
  });
});

describe('ContactList sort order and the admin policy', () => {
  // #2231: the sort chips write the same setting as Settings > Contacts, so the
  // admin's lock or hide on it holds here too.

  const initialPolicy = usePolicyStore.getState();

  afterEach(() => {
    usePolicyStore.setState(initialPolicy, true);
    useSettingsStore.setState({ sortContactsByLastName: false });
  });

  const restrict = (rule: { hidden?: boolean; locked?: boolean }) =>
    usePolicyStore.setState((state) => ({
      policy: { ...state.policy, restrictions: { ...state.policy.restrictions, sortContactsByLastName: rule } },
    }));

  function openFilters() {
    render(<ContactList {...defaultProps} />);
    fireEvent.click(screen.getByLabelText('filters.toggle'));
  }

  it('changes the order from the chips', () => {
    openFilters();
    fireEvent.click(screen.getByText('filters.sort_last_name'));
    expect(useSettingsStore.getState().sortContactsByLastName).toBe(true);
  });

  it('disables the chips when the admin locks the order', () => {
    restrict({ locked: true });
    openFilters();
    const chip = screen.getByText('filters.sort_last_name').closest('button')!;
    expect(chip).toBeDisabled();
    expect(screen.getByText('filters.sort_first_name').closest('button')).toBeDisabled();
    fireEvent.click(chip);
    expect(useSettingsStore.getState().sortContactsByLastName).toBe(false);
  });

  it('leaves the chips out when the admin hides the order', () => {
    restrict({ hidden: true });
    openFilters();
    expect(screen.queryByText('filters.sort_by')).toBeNull();
    expect(screen.queryByText('filters.sort_last_name')).toBeNull();
  });
});

describe('ContactList — narrow desktop toolbar (#2535)', () => {
  it('shows a create button next to the categories drawer button on narrow desktops', () => {
    const onCreateNew = vi.fn();
    render(<ContactList {...defaultProps} onMenuClick={vi.fn()} onCreateNew={onCreateNew} />);
    const btn = screen.getByRole('button', { name: 'create_new' });
    fireEvent.click(btn);
    expect(onCreateNew).toHaveBeenCalledTimes(1);
  });
});
