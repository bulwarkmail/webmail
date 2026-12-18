import { describe, expect, it, vi } from 'vitest';
import { selectionRows, SelectionView } from '../selection-view';
import { render, screen, fireEvent } from '@testing-library/react';
import { Star, StarOff, Archive, Copy, Filter, Paperclip, Trash2 } from '@/components/icons';
import type { MessageActionEntry } from '../message-actions';

describe('lines of buttons', () => {
  // The selection view's buttons go in even lines: none left alone on the last one.

  describe('selectionRows', () => {
    it('puts everything on one line when it fits', () => {
      expect(selectionRows(4, 4)).toEqual([4]);
    });

    it('evens out the lines instead of leaving one button alone', () => {
      expect(selectionRows(7, 3)).toEqual([3, 2, 2]);
      expect(selectionRows(9, 4)).toEqual([3, 3, 3]);
      expect(selectionRows(5, 4)).toEqual([3, 2]);
    });

    it('with room for two, an odd count ends in one line across the width, not a column', () => {
      expect(selectionRows(9, 2)).toEqual([2, 2, 2, 2, 1]);
    });

    it('never leaves one button alone at the end of a ragged wrap, for any count and width', () => {
      for (let count = 2; count <= 12; count++) {
        for (let perLine = 1; perLine <= 6; perLine++) {
          const lines = selectionRows(count, perLine);
          expect(lines.reduce((a, b) => a + b, 0)).toBe(count);
          expect(Math.max(...lines)).toBeLessThanOrEqual(Math.max(1, perLine));
          // A line of one only in a column, or last under lines of two.
          const ones = lines.map((n, i) => (n === 1 ? i : -1)).filter((i) => i >= 0);
          if (ones.length && lines.some((n) => n > 1)) {
            expect(ones).toEqual([lines.length - 1]);
            expect(lines.slice(0, -1).every((n) => n === 2)).toBe(true);
          }
        }
      }
    });
  });
});

describe('focus', () => {
  // After an action the focus stays where it was in the selection view: Star turning into
  // Unstar is the same button.

  const entries = (starred: boolean): MessageActionEntry[] => [
    { kind: 'item', key: 'archive', icon: Archive, label: 'archive', run: vi.fn(), testId: 'ctx-archive' },
    starred
      ? { kind: 'item', key: 'star', icon: StarOff, label: 'unstar', run: vi.fn(), testId: 'ctx-unstar' }
      : { kind: 'item', key: 'star', icon: Star, label: 'star', run: vi.fn(), testId: 'ctx-star' },
  ];

  const props = {
    title: '2 selected',
    unread: 0,
    shortcutOf: () => undefined,
    onMove: vi.fn(),
    onMore: vi.fn(),
    onClear: vi.fn(),
    tags: { selectedIds: [], partialIds: [], scope: null, onToggle: vi.fn() },
  };

  describe('the selection view after an action', () => {
    it('keeps the focus on Star when it becomes Unstar', () => {
      const { rerender } = render(<SelectionView {...props} entries={entries(false)} />);
      const star = screen.getByTestId('pane-batch-star');
      star.focus();
      rerender(<SelectionView {...props} entries={entries(true)} />);
      expect(document.activeElement).toBe(screen.getByTestId('pane-batch-unstar'));
      expect(screen.getByTestId('pane-batch-unstar')).toBe(star);
    });
  });
});

describe('More actions', () => {
  // mail-p3-8: the selection's More actions opened Forward as attachments and
  // Rules, nothing else. Two entries or fewer are buttons of their own now.

  const top: MessageActionEntry[] = [
    { kind: 'item', key: 'archive', icon: Archive, label: 'archive', run: vi.fn(), testId: 'ctx-archive' },
    { kind: 'item', key: 'delete', icon: Trash2, label: 'delete', run: vi.fn(), testId: 'ctx-delete' },
  ];
  const forward = vi.fn();
  const two: MessageActionEntry[] = [
    { kind: 'item', key: 'forward_as_attachment', icon: Paperclip, label: 'forward_as_attachments', run: forward, testId: 'ctx-batch-forward-as-attachment' },
    { kind: 'separator' },
    { kind: 'submenu', key: 'rules', icon: Filter, label: 'rules', testId: 'ctx-rules' },
  ];
  const three: MessageActionEntry[] = [
    ...two,
    { kind: 'submenu', key: 'copy_to_account', icon: Copy, label: 'copy_to_account', testId: 'ctx-copy-to' },
  ];

  const props = {
    title: '2 selected',
    unread: 0,
    entries: top,
    shortcutOf: () => undefined,
    onMove: vi.fn(),
    onMore: vi.fn(),
    onClear: vi.fn(),
    tags: { selectedIds: [], partialIds: [], scope: null, onToggle: vi.fn() },
  };

  describe('More actions in the selection view', () => {
    it('shows two entries as buttons and no More', () => {
      const onOpenRules = vi.fn();
      render(<SelectionView {...props} more={two} onOpenRules={onOpenRules} />);
      expect(screen.queryByTestId('pane-batch-more')).toBeNull();
      fireEvent.click(screen.getByTestId('pane-batch-batch-forward-as-attachment'));
      expect(forward).toHaveBeenCalled();
      fireEvent.click(screen.getByTestId('pane-batch-rules'));
      expect(onOpenRules).toHaveBeenCalledWith(screen.getByTestId('pane-batch-rules'));
    });

    it('keeps More for three entries', () => {
      render(<SelectionView {...props} more={three} onOpenRules={vi.fn()} />);
      expect(screen.getByTestId('pane-batch-more')).toBeTruthy();
      expect(screen.queryByTestId('pane-batch-rules')).toBeNull();
    });

    it('keeps More when the host does not say what it holds', () => {
      render(<SelectionView {...props} />);
      expect(screen.getByTestId('pane-batch-more')).toBeTruthy();
    });
  });
});
