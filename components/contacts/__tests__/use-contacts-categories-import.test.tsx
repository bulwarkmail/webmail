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

// #2566: the toast after an import only said how many contacts went in.
describe('handleImported toast', () => {
  it('keeps the usual success toast when nothing failed', () => {
    const { result, shell } = setup();
    act(() => result.current.handleImported({ imported: 2, failed: 0 }, 'b-work'));

    const shown = useToastStore.getState().toasts.at(-1)!;
    expect(shown.type).toBe('success');
    expect(shown.title).toBe('import.success 2');
    expect(shown.message).toBeUndefined();
    expect(shown.action?.label).toBe('import_show');
    act(() => shown.action!.onClick());
    expect(shell.setSearchQuery).toHaveBeenCalledWith('');
    expect(shell.setActiveCategory).toHaveBeenCalledWith({ addressBookId: 'b-work' });
  });

  it('warns how many failed and says importing again adds them', () => {
    const { result } = setup();
    act(() => result.current.handleImported({ imported: 253, failed: 47 }, 'b-work'));

    const shown = useToastStore.getState().toasts.at(-1)!;
    expect(shown.type).toBe('warning');
    expect(shown.title).toBe('import.partial 253 47');
    expect(shown.message).toBe('import.retry_failed');
    expect(shown.action?.label).toBe('import_show');
  });

  it('reports every contact as failed when none arrived, with nothing to show', () => {
    const { result } = setup();
    act(() => result.current.handleImported({ imported: 0, failed: 3 }, 'b-work'));

    const shown = useToastStore.getState().toasts.at(-1)!;
    expect(shown.type).toBe('error');
    expect(shown.title).toBe('import.partial 0 3');
    expect(shown.message).toBe('import.retry_failed');
    expect(shown.action).toBeUndefined();
  });

  it('shows no toast when there was nothing to import', () => {
    const { result } = setup();
    act(() => result.current.handleImported({ imported: 0, failed: 0 }, 'b-work'));
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });
});
