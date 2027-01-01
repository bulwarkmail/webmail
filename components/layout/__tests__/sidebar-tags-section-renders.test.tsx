import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Mailbox } from '@/lib/jmap/types';
import { useFilterStore } from '@/stores/filter-store';
import { usePolicyStore } from '@/stores/policy-store';

// Without tags to show, the folder list leaves the Tags section out instead
// of drawing its component on every folder switch to render nothing.

vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ startTour: vi.fn(), resetTourCompletion: vi.fn(), activeTour: null, endTour: vi.fn(), registerStep: vi.fn() }),
}));
vi.mock('@/contexts/drag-drop-context', () => ({
  useDragDropContext: () => ({ isDragging: false }),
}));
vi.mock('@/hooks/use-mailbox-drop', () => ({
  useMailboxDrop: () => ({ dropHandlers: {}, isValidDropTarget: false, isInvalidDropTarget: false }),
}));
vi.mock('@/hooks/use-tag-drop', () => ({
  useTagDrop: () => ({ dropHandlers: {}, isValidDropTarget: false }),
}));
vi.mock('../account-switcher', () => ({ AccountSwitcher: () => null }));
const section = vi.hoisted(() => ({ renders: 0 }));
vi.mock('../sidebar/tags-section', async (importActual) => {
  const actual = await importActual<typeof import('../sidebar/tags-section')>();
  return {
    SidebarTagsSection: (props: Parameters<typeof actual.SidebarTagsSection>[0]) => {
      section.renders++;
      return actual.SidebarTagsSection(props);
    },
  };
});

const { Sidebar } = await import('../sidebar');
const { KEYWORD_PALETTE_ROWS } = await import('@/stores/settings-keywords');
const { useAuthStore } = await import('@/stores/auth-store');
const { useEmailStore } = await import('@/stores/email-store');
const { useSettingsStore } = await import('@/stores/settings-store');

const box = (id: string, name: string, role: string | null) => ({
  id, name, role, parentId: null, totalEmails: 0, unreadEmails: 0, myRights: { mayAddItems: true },
}) as unknown as Mailbox;
const mailboxes = [box('inbox', 'Inbox', 'inbox'), box('sent', 'Sent', 'sent'), box('news', 'News', null)];

describe('the folder list\'s Tags section', () => {
  beforeEach(() => {
    usePolicyStore.setState({ loaded: true });
    section.renders = 0;
    useAuthStore.setState({ activeAccountId: 'login-a', client: { getAccountId: () => 'me', getCapabilities: () => ({}) } } as never);
    useSettingsStore.setState({ hideAccountSwitcher: true, interfaceLayout: 'default', folderCountModes: {} } as never);
  });

  it('is left out on every folder switch when there are no tags', () => {
    useSettingsStore.setState({ emailKeywords: [] } as never);
    const { rerender, container } = render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);
    rerender(<Sidebar mailboxes={mailboxes} selectedMailbox="sent" />);
    rerender(<Sidebar mailboxes={mailboxes} selectedMailbox="news" />);
    expect(container.querySelector('[data-tour="keyword-tags"]')).toBeNull();
    expect(section.renders).toBe(0);
  });

  it('a tag has a menu for when it shows, and the heading one while tags are hidden', () => {
    useSettingsStore.setState({ emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }] } as never);
    const { container } = render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);
    fireEvent.contextMenu(container.querySelector('[data-rail-key="tag:work"]')!, { clientX: 5, clientY: 5 });
    expect(screen.getByTestId('tag-visibility-show')).toBeChecked();
    fireEvent.click(screen.getByTestId('tag-visibility-hide'));
    expect(useSettingsStore.getState().emailKeywords[0].visibility).toBe('hide');
    fireEvent.contextMenu(container.querySelector('[data-section-name="tags"]')!, { clientX: 5, clientY: 5 });
    expect(screen.queryByTestId('tag-visibility-show')).toBeNull();
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['show_all_tags', 'settings']);
  });

  it('is drawn when there are tags', () => {
    useSettingsStore.setState({ emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }] } as never);
    const { container } = render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);
    expect(container.querySelector('[data-tour="keyword-tags"]')).not.toBeNull();
    expect(section.renders).toBeGreaterThan(0);
  });

  it('renames a tag inline from its menu, migrating messages and filter rules, and rejects duplicate names', async () => {
    const migrateKeyword = vi.fn().mockResolvedValue({ migrated: 2, refused: 0 });
    const renameKeywordInFilters = vi.fn().mockResolvedValue({ changed: 1, unhandled: 0 });
    useAuthStore.setState({
      activeAccountId: 'login-a',
      client: { getAccountId: () => 'me', getCapabilities: () => ({}), migrateKeyword },
    } as never);
    useFilterStore.setState({ renameKeywordInFilters } as never);
    useSettingsStore.setState({
      emailKeywords: [
        { id: 'work', label: 'Work', color: 'blue' },
        { id: 'personal', label: 'Personal', color: 'green' },
      ],
    } as never);

    const { container } = render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);
    fireEvent.contextMenu(container.querySelector('[data-rail-key="tag:work"]')!, { clientX: 5, clientY: 5 });
    fireEvent.click(screen.getByTestId('tag-rename'));

    const input = screen.getByRole('textbox') as HTMLInputElement;
    expect(input).toHaveValue('Work');

    // Duplicate sibling name stays in the field with an alert.
    fireEvent.change(input, { target: { value: 'Personal' } });
    expect(input).toHaveAccessibleDescription('name_exists');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(migrateKeyword).not.toHaveBeenCalled();

    // Valid rename migrates keyword on messages, updates filters, and sweeps once more.
    fireEvent.change(input, { target: { value: 'Projects' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(useSettingsStore.getState().emailKeywords[0]).toMatchObject({ id: 'projects', label: 'Projects' }));
    expect(migrateKeyword).toHaveBeenCalledWith('$label:work', '$label:projects');
    expect(renameKeywordInFilters).toHaveBeenCalledWith(expect.anything(), 'work', 'projects');
    expect(migrateKeyword).toHaveBeenCalledTimes(2);
  });

  it('updates loaded personal messages, the open message and cached threads after a tag rename, leaving shared and other-login mail alone', async () => {
    const migrateKeyword = vi.fn().mockResolvedValue({ migrated: 2, refused: 0 });
    const renameKeywordInFilters = vi.fn().mockResolvedValue({ changed: 0, unhandled: 0 });
    useAuthStore.setState({
      activeAccountId: 'login-a',
      client: { getAccountId: () => 'me', getCapabilities: () => ({}), migrateKeyword },
    } as never);
    useFilterStore.setState({ renameKeywordInFilters } as never);
    useSettingsStore.setState({
      emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }],
    } as never);

    const ownRow = { id: 'e1', threadId: 't1', sourceClientAccountId: 'login-a', sourceAccountId: 'me', keywords: { $seen: true, '$label:work': true } };
    const sharedRow = { id: 'e2', threadId: 't2', sourceClientAccountId: 'login-a', sourceAccountId: 'team', keywords: { '$label:work': true } };
    const otherLoginRow = { id: 'e3', threadId: 't3', sourceClientAccountId: 'login-b', sourceAccountId: 'me', keywords: { '$label:work': true } };
    const cachedMember = { id: 'e4', threadId: 't1', sourceClientAccountId: 'login-a', sourceAccountId: 'me', keywords: { '$label:work': true } };
    const before = useEmailStore.getState();
    useEmailStore.setState({
      mailboxes,
      selectedMailbox: 'inbox',
      emails: [ownRow, sharedRow, otherLoginRow] as never,
      selectedEmail: ownRow as never,
      threadEmailsCache: new Map([['t1', [cachedMember] as never]]),
    });

    try {
      const { container } = render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);
      fireEvent.contextMenu(container.querySelector('[data-rail-key="tag:work"]')!, { clientX: 5, clientY: 5 });
      fireEvent.click(screen.getByTestId('tag-rename'));
      const input = screen.getByRole('textbox') as HTMLInputElement;
      fireEvent.change(input, { target: { value: 'Projects' } });
      fireEvent.keyDown(input, { key: 'Enter' });

      await waitFor(() => expect(useSettingsStore.getState().emailKeywords[0]).toMatchObject({ id: 'projects', label: 'Projects' }));
      const state = useEmailStore.getState();
      expect(state.emails[0].keywords).toEqual({ $seen: true, '$label:projects': true });
      expect(state.selectedEmail?.keywords).toEqual({ $seen: true, '$label:projects': true });
      expect(state.threadEmailsCache.get('t1')?.[0].keywords).toEqual({ '$label:projects': true });
      // Shared and other-login messages were not migrated by client.migrateKeyword.
      expect(state.emails[1].keywords).toEqual({ '$label:work': true });
      expect(state.emails[2].keywords).toEqual({ '$label:work': true });
    } finally {
      useEmailStore.setState(before);
    }
  });

  it('disables rename on a tag that has nested child tags and changes color from the menu', () => {
    useSettingsStore.setState({
      emailKeywords: [
        { id: 'work', label: 'Work', color: 'blue' },
        { id: 'work/clients', label: 'Clients', color: 'teal' },
      ],
      nestedTags: true,
    } as never);

    const { container } = render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);
    fireEvent.contextMenu(container.querySelector('[data-rail-key="tag:work"]')!, { clientX: 5, clientY: 5 });
    expect(screen.getByTestId('tag-rename')).toBeDisabled();

    fireEvent.click(screen.getByTestId('tag-color'));
    fireEvent.click(screen.getByTestId('tag-color-red'));
    expect(useSettingsStore.getState().emailKeywords[0].color).toBe('red');
  });

  it('lets the keyboard move across and between rows of the color submenu with a visible focus ring', async () => {
    useSettingsStore.setState({
      emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }],
    } as never);

    const { container } = render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);
    fireEvent.contextMenu(container.querySelector('[data-rail-key="tag:work"]')!, { clientX: 5, clientY: 5 });
    const colorTrigger = screen.getByTestId('tag-color');
    colorTrigger.focus();
    fireEvent.keyDown(window, { key: 'ArrowRight' });

    const first = await screen.findByTestId(`tag-color-${KEYWORD_PALETTE_ROWS[0][0]}`);
    const second = screen.getByTestId(`tag-color-${KEYWORD_PALETTE_ROWS[0][1]}`);
    const nextRow = screen.getByTestId(`tag-color-${KEYWORD_PALETTE_ROWS[1][0]}`);
    await waitFor(() => expect(first).toHaveFocus());
    expect(first.className).not.toContain('focus-visible:outline-hidden');
    expect(first.className).toContain('focus-visible:outline-ring');

    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(second).toHaveFocus();
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    expect(nextRow).toHaveFocus();
  });
});
