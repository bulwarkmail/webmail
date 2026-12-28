import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next-intl', async () => (await import('@/lib/__tests__/helpers/next-intl')).keysWithValues());

import { useToastStore } from '@/stores/toast-store';
import type { ContactsEditorGuard } from '../use-contacts-editor-guard';
import type { ContactsLinks } from '../use-contacts-links';
import type { ContactsShell } from '../use-contacts-shell';
import { useContactsCategories } from '../use-contacts-categories';

const translate = (key: string, values?: Record<string, unknown>) =>
  values ? `${key} ${Object.values(values).join(' ')}` : key;

function setup() {
  const shell = {
    activeCategory: 'all',
    addressBooks: [],
    clearSelection: vi.fn(),
    client: null,
    closeInlineApp: vi.fn(),
    contacts: [],
    createAddressBook: vi.fn(),
    importContacts: vi.fn(),
    isMobile: false,
    isNarrow: false,
    moveContactToAddressBook: vi.fn(),
    movingContactIds: null,
    removeAddressBook: vi.fn(),
    renameAddressBook: vi.fn(),
    renameKeyword: vi.fn(),
    setActiveCategory: vi.fn(),
    setCreatingAddressBook: vi.fn(),
    setDirectorySelection: vi.fn(),
    setMovingContactIds: vi.fn(),
    setNarrowSidebarOpen: vi.fn(),
    setOpenDirectoryKey: vi.fn(),
    setSearchQuery: vi.fn(),
    setSelectedGroupId: vi.fn(),
    setView: vi.fn(),
    showDirectory: false,
    shownName: { addressBook: () => 'Contacts' },
    supportsSync: false,
    t: translate,
    tImport: translate,
    updateContact: vi.fn(),
    updateLocalContact: vi.fn(),
    view: 'list',
    ask: { confirm: vi.fn(), fallback: null },
  };
  const links = { accountClients: [], multiAccountEnabled: false };
  const { result } = renderHook(() => useContactsCategories(
    shell as unknown as ContactsShell,
    { discard: vi.fn() } as unknown as ContactsEditorGuard,
    links as unknown as ContactsLinks,
  ));
  return { result, shell };
}

afterEach(() => {
  useToastStore.setState({ toasts: [], waiting: [] });
});

// #2566: after an import the dialog closes and a toast says how many contacts went in.
describe('handleImported toast', () => {
  it('says how many went in, and Show opens the book they are in', () => {
    const { result, shell } = setup();
    act(() => result.current.handleImported(2, 'b-work'));

    const shown = useToastStore.getState().toasts.at(-1)!;
    expect(shown.type).toBe('success');
    expect(shown.title).toBe('import.success 2');
    expect(shown.message).toBeUndefined();
    expect(shown.action?.label).toBe('import_show');
    act(() => shown.action!.onClick());
    expect(shell.setSearchQuery).toHaveBeenCalledWith('');
    expect(shell.setActiveCategory).toHaveBeenCalledWith({ addressBookId: 'b-work' });
  });

  it('shows all contacts when no book was chosen', () => {
    const { result, shell } = setup();
    act(() => result.current.handleImported(2));
    act(() => useToastStore.getState().toasts.at(-1)!.action!.onClick());
    expect(shell.setActiveCategory).toHaveBeenCalledWith('all');
  });

  it('shows no toast when nothing went in', () => {
    const { result } = setup();
    act(() => result.current.handleImported(0, 'b-work'));
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });
});
