import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRef, useState } from 'react';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { TeamRef } from '@/lib/team-mailboxes/team';
import type { NoteEntry } from '@/lib/team-mailboxes/note-format';
import { resetTeamNames, useTeamNamesStore } from '@/lib/team-mailboxes/names';
import { resetTeamMailboxStore, useTeamMailboxStore, type TeamState } from '@/stores/team-mailbox-store';
import { AssignPopover, type PopoverAnchorRect } from '../assign-popover';
import { DIRECTORY_SEARCH_DELAY_MS, type AssignablePerson } from '../assign-dialog';

vi.mock('@/components/ui/avatar', () => ({ Avatar: () => <span data-testid="avatar" /> }));
vi.mock('@/lib/directory-scope', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/directory-scope')>();
  return { ...real, loadScopedPrincipalDirectory: vi.fn(async () => ({ principals: [], status: 'ok' })) };
});
const scope = await import('@/lib/directory-scope');

const ref: TeamRef = { key: 'login|g', loginId: 'login', accountId: 'g', groupAddress: 'tm-team@example.org' };
const client = {
  getUsername: () => 'tm-alice@example.org',
  getAccountId: () => 'ca',
  supportsPrincipals: () => true,
  supportsBulwarkMetadata: () => false,
} as unknown as IJMAPClient;

const assignedNote = (id: string, mention: string, at: number): NoteEntry => ({
  id, messageId: null, key: 'k', threadId: null, kind: 'assigned', author: { name: 'Mabel Moss', email: 'mabel@example.org' }, at, mentions: [mention],
});

function seed() {
  useTeamMailboxStore.setState({
    teams: {
      [ref.key]: {
        ref, status: 'ready', folderIds: ['notes'], canWrite: true, author: { name: 'Alice Archer', email: 'tm-alice@example.org' },
        windowStart: 0, notes: { n1: assignedNote('n1', 'cm', 1), n2: assignedNote('n2', 'cm', 2) }, pending: {}, conversations: {}, version: 1,
      } as TeamState,
    },
  });
  useTeamNamesStore.setState({
    lists: {
      [ref.key]: {
        cj: { name: 'Josh Jones', email: 'josh@example.org' },
        cm: { name: 'Mabel Moss', email: 'mabel@example.org' },
      },
    },
    directory: {},
  });
}

const DEFAULT_RECT: PopoverAnchorRect = {
  top: 100, bottom: 128, left: 220, right: 296, width: 76, height: 28,
};

function Harness({
  initialAssigned = [],
  onToggle,
  onClearAll,
  rectRef,
}: {
  initialAssigned?: string[];
  onToggle?: (person: AssignablePerson, assign: boolean) => void | Promise<unknown>;
  onClearAll?: () => void | Promise<unknown>;
  rectRef?: { current: PopoverAnchorRect };
}) {
  const [assigned, setAssigned] = useState<string[]>(initialAssigned);
  const [anchor, setAnchor] = useState<PopoverAnchorRect | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const openOrClose = () => {
    if (anchor) {
      setAnchor(null);
      return;
    }
    const r = rectRef?.current ?? DEFAULT_RECT;
    setAnchor({ ...r });
  };

  const handleToggle = async (person: AssignablePerson, shouldAssign: boolean) => {
    if (onToggle) {
      await onToggle(person, shouldAssign);
    }
    setAssigned((prev) =>
      shouldAssign ? (prev.includes(person.id) ? prev : [...prev, person.id]) : prev.filter((id) => id !== person.id),
    );
  };

  const handleClear = async () => {
    if (onClearAll) {
      await onClearAll();
    }
    setAssigned([]);
  };

  return (
    <div>
      <button
        ref={(el) => {
          triggerRef.current = el;
          if (el) {
            el.getBoundingClientRect = () => {
              const r = rectRef?.current ?? DEFAULT_RECT;
              return { ...r, x: r.left, y: r.top, toJSON: () => ({}) } as DOMRect;
            };
          }
        }}
        type="button"
        onClick={openOrClose}
      >
        Assign
      </button>
      {anchor && (
        <AssignPopover
          anchorRect={anchor}
          anchorRef={triggerRef}
          onClose={() => setAnchor(null)}
          assigned={assigned}
          onToggle={handleToggle}
          onClearAll={handleClear}
          team={ref}
          client={client}
        />
      )}
    </div>
  );
}

const options = () => within(screen.getByRole('listbox', { name: 'people' })).getAllByRole('option').map((o) => o.textContent);
const ticked = () => screen.getAllByRole('option').filter((o) => o.getAttribute('aria-selected') === 'true').map((o) => o.textContent);

beforeEach(() => {
  resetTeamMailboxStore();
  resetTeamNames();
  seed();
});

afterEach(() => {
  vi.useRealTimers();
  resetTeamMailboxStore();
  resetTeamNames();
});

describe('AssignPopover', () => {
  it('opens anchored below the Assign button, focuses search, and toggles immediately without Save', async () => {
    const onToggle = vi.fn();
    render(<Harness onToggle={onToggle} />);
    const trigger = screen.getByRole('button', { name: 'Assign' });
    fireEvent.click(trigger);

    const popover = screen.getByTestId('team-assign-popover');
    expect(popover).toHaveAttribute('role', 'dialog');
    const search = within(popover).getByRole('combobox', { name: 'search_label' });
    expect(document.activeElement).toBe(search);
    expect(screen.queryByRole('button', { name: 'save' })).toBeNull();
    expect(options()).toEqual([
      'Alice Archer(you)tm-alice@example.org',
      'Mabel Mossmabel@example.org',
      'Josh Jonesjosh@example.org',
    ]);

    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: /Josh Jones/ }));
    });
    expect(onToggle).toHaveBeenCalledWith({ id: 'cj', name: 'Josh Jones', email: 'josh@example.org' }, true);
    expect(ticked()).toEqual(['Josh Jonesjosh@example.org']);
    // Stays open for multi-select and keeps stable row order (Josh does not jump up).
    expect(screen.getByTestId('team-assign-popover')).toBeInTheDocument();
    expect(options()).toEqual([
      'Alice Archer(you)tm-alice@example.org',
      'Mabel Mossmabel@example.org',
      'Josh Jonesjosh@example.org',
    ]);

    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: /Josh Jones/ }));
    });
    expect(onToggle).toHaveBeenCalledWith({ id: 'cj', name: 'Josh Jones', email: 'josh@example.org' }, false);
    expect(ticked()).toEqual([]);
  });

  it('keeps the popover fixed in place even when chips shift the Assign button right', async () => {
    const rectRef = { current: { ...DEFAULT_RECT } };
    const onToggle = vi.fn(async () => {
      // Simulate a newly added assignee chip pushing the Assign pill 90px right.
      rectRef.current = {
        ...rectRef.current,
        left: rectRef.current.left + 90,
        right: rectRef.current.right + 90,
      };
    });

    render(<Harness onToggle={onToggle} rectRef={rectRef} />);
    fireEvent.click(screen.getByRole('button', { name: 'Assign' }));

    const popover = screen.getByTestId('team-assign-popover');
    const initialTop = popover.style.top;
    const initialLeft = popover.style.left;
    const initialCaretLeft = screen.getByTestId('team-assign-caret').style.left;

    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: /Alice Archer/ }));
    });

    // The popover box must NOT move at all; only the caret slides to follow the pill.
    expect(popover.style.top).toBe(initialTop);
    expect(popover.style.left).toBe(initialLeft);
    expect(parseFloat(screen.getByTestId('team-assign-caret').style.left)).toBeGreaterThan(parseFloat(initialCaretLeft));
  });

  it('reverts optimistic tick when toggling fails', async () => {
    let settle!: () => void;
    const failToggle = vi.fn(
      () => new Promise<void>((resolve) => { settle = resolve; }),
    );
    const anchorRef = { current: document.createElement('button') };
    render(
      <AssignPopover
        anchorRect={DEFAULT_RECT}
        anchorRef={anchorRef}
        onClose={() => {}}
        assigned={[]}
        onToggle={failToggle}
        team={ref}
        client={client}
      />,
    );
    const option = screen.getByRole('option', { name: /Mabel Moss/ });
    fireEvent.click(option);
    // Optimistically selected right away before the promise settles.
    expect(option).toHaveAttribute('aria-selected', 'true');
    // Settles without `assigned` updating (simulating a rejected write): reverts cleanly.
    await act(async () => { settle(); });
    expect(option).toHaveAttribute('aria-selected', 'false');
  });

  it('navigates with arrows, toggles with Enter, clears all with Unassign, and closes on Escape', async () => {
    const onClearAll = vi.fn();
    render(<Harness onClearAll={onClearAll} />);
    const trigger = screen.getByRole('button', { name: 'Assign' });
    fireEvent.click(trigger);

    const search = screen.getByRole('combobox');
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    await act(async () => {
      fireEvent.keyDown(search, { key: 'Enter' });
    });
    expect(ticked()).toEqual(['Mabel Mossmabel@example.org']);

    // Footer shows Clear/Unassign once someone is assigned.
    const clearBtn = screen.getByTestId('team-assign-clear');
    await act(async () => {
      fireEvent.click(clearBtn);
    });
    expect(onClearAll).toHaveBeenCalledTimes(1);
    expect(ticked()).toEqual([]);

    // Escape closes and returns focus to trigger.
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(screen.queryByTestId('team-assign-popover')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('searches the directory after 3 characters and closes on outside click', async () => {
    vi.useFakeTimers();
    vi.mocked(scope.loadScopedPrincipalDirectory).mockResolvedValue({
      principals: [{ id: 'cx', type: 'individual', name: 'xavier', description: 'Xavier Xu', email: 'xavier@example.org' }],
      status: 'ok',
    });
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Assign' }));

    const search = screen.getByRole('combobox');
    fireEvent.change(search, { target: { value: 'xav' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(DIRECTORY_SEARCH_DELAY_MS + 50); });
    expect(options()).toEqual(['Xavier Xuxavier@example.org']);

    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId('team-assign-popover')).toBeNull();
  });
});
