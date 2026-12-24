import { fireEvent, render, screen } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Mailbox } from '@/lib/jmap/types';

// Without tags to show, the folder list leaves the Tags section out instead
// of drawing its component on every folder switch to render nothing.

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => 'en',
}));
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
const { useAuthStore } = await import('@/stores/auth-store');
const { useSettingsStore } = await import('@/stores/settings-store');

const box = (id: string, name: string, role: string | null) => ({
  id, name, role, parentId: null, totalEmails: 0, unreadEmails: 0, myRights: { mayAddItems: true },
}) as unknown as Mailbox;
const mailboxes = [box('inbox', 'Inbox', 'inbox'), box('sent', 'Sent', 'sent'), box('news', 'News', null)];

describe('the folder list\'s Tags section', () => {
  beforeEach(() => {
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
});
