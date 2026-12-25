import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import { useSettingsStore } from '@/stores/settings-store';
import { EmailHoverActions } from '../email-hover-actions';

vi.mock('@/components/plugins/plugin-actions', () => ({
  PluginActions: () => null,
  usePluginActions: () => [],
  primaryFirst: <T,>(actions: T[]) => actions,
  useMessageActionTarget: () => ({ accountKind: 'personal', keywords: [] }),
  useRowActionTarget: (target: unknown) => target,
}));

describe('labels and colours', () => {
  // R10: one word per action. The row's quick actions say what the row's menu
  // says ("Report spam", "Mark as unread"), not "Mark as Spam" or "Mark Read /
  // Unread", and they are named for screen readers.

  const email = { id: 'e1', keywords: { $seen: true, $flagged: true }, mailboxIds: { inbox: true } } as unknown as Email;

  beforeEach(() => {
    useSettingsStore.setState({ hoverActions: ['markRead', 'star', 'spam', 'delete'], interfaceLayout: 'default', hoverActionsMode: 'inline' } as never);
  });

  describe('row quick actions', () => {
    it('use the menu words for the row as it is', () => {
      render(<EmailHoverActions email={email} onMarkAsRead={vi.fn()} onToggleStar={vi.fn()} onMarkAsSpam={vi.fn()} onDelete={vi.fn()} />);
      expect(screen.getByRole('button', { name: 'mark_unread' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'unstar' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'mark_as_spam' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'delete' })).toBeTruthy();
    });
  });

  describe('row quick action colours', () => {
    it('take the theme colours, Delete the destructive one', () => {
      render(<EmailHoverActions email={email} onMarkAsRead={vi.fn()} onToggleStar={vi.fn()} onMarkAsSpam={vi.fn()} onDelete={vi.fn()} />);
      expect(screen.getByRole('button', { name: 'delete' }).className).toContain('hover:text-destructive');
      for (const name of ['mark_unread', 'unstar', 'mark_as_spam']) {
        expect(screen.getByRole('button', { name }).className).not.toMatch(/(blue|green|purple|orange|amber)-\d00/);
      }
    });
  });
});

describe('placement and visibility', () => {
  // Gmail keeps a row's actions on its first line when attachment chips make the
  // row taller; ours sat centred between the subject and the chips.

  const email = { id: 'e1', keywords: { $seen: true }, mailboxIds: { inbox: true } } as unknown as Email;

  function toolbar(pinToFirstLine?: boolean) {
    render(<EmailHoverActions email={email} onDelete={vi.fn()} pinToFirstLine={pinToFirstLine} />);
    return screen.getByTestId('hover-action-delete').closest('.absolute') as HTMLElement;
  }

  beforeEach(() => {
    useSettingsStore.setState({ hoverActions: ['delete'], interfaceLayout: 'mountain-view', hoverActionsMode: 'inline' } as never);
  });

  describe('row quick action placement', () => {
    it('stays on the first line of a Mountain View row', () => {
      const el = toolbar(true);
      // As tall as the row's line at every density (28 to 48px), inside the
      // row's outline (#2018).
      expect(el.style.height).toBe('calc(var(--list-item-height, 40px) - 2 * var(--focus-ring-width, 2px))');
      expect(el.style.bottom).toBe('');
      // The round buttons fill that line instead of a fixed 36px.
      const button = screen.getByTestId('hover-action-delete');
      expect(button.className.split(/\s+/)).toEqual(expect.arrayContaining(['h-full', 'max-h-10', 'aspect-square']));
      expect(button.className.split(/\s+/)).not.toContain('p-2');
    });

    it('spans the whole row otherwise', () => {
      const el = toolbar();
      // Down to the row's outline, not over it (mail-p3-14).
      expect(el.style.bottom).toBe('var(--focus-ring-width, 2px)');
      expect(el.style.top).toBe('var(--focus-ring-width, 2px)');
      expect(el.getAttribute('style')).toMatch(/inset-inline-end: var\(--focus-ring-width, 2px\)/);
      expect(el.style.height).toBe('');
    });
  });

  // Clicking a row focuses the row, so group-focus-within kept the actions on
  // the open message after the pointer left it. Only keyboard focus on a control
  // inside the row may show them.
  describe('row quick action visibility', () => {
    it.each(['inline', 'floating'])('shows the %s actions on hover and keyboard focus only', (mode) => {
      useSettingsStore.setState({ hoverActionsMode: mode } as never);
      const classes = toolbar().className.split(/\s+/);
      expect(classes).toEqual(expect.arrayContaining(['hidden', 'group-hover:flex', 'group-has-[:focus-visible]:flex']));
      expect(classes).not.toContain('group-focus-within:flex');
    });
  });
});
