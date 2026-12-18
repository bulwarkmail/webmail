import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, renderHook, render, screen } from '@testing-library/react';
import type { Email } from '@/lib/jmap/types';
import type { TeamRef } from '@/lib/team-mailboxes/team';
import { resetTeamNames, useTeamNamesStore } from '@/lib/team-mailboxes/names';

// Assign to me, Assign to…, Unassign, Mark done, Reopen: each only where it
// applies and where the folder lets the user change messages; a toast with
// Undo after each, an error toast when the change fails.

const ref: TeamRef = { key: 'login|g', loginId: 'login', accountId: 'g', groupAddress: 'tm-team@example.org' };
const client = { getAccountId: () => 'me', getUsername: () => 'tm-alice@example.org', supportsBulwarkMetadata: () => false };
let inTeam = true;
let teamClient: object = client;
vi.mock('../use-team', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../use-team')>()),
  useTeamOf: () => (inTeam ? { ref, client: teamClient } : null),
}));

const result = (kind: string, extra: Record<string, unknown> = {}) => ({ kind, changed: true, keywords: {}, patch: {}, undo: vi.fn(async () => {}), timeline: Promise.resolve('n'), ...extra });
const store = vi.hoisted(() => ({
  assignToMe: vi.fn(), assign: vi.fn(), unassign: vi.fn(), markDone: vi.fn(), reopen: vi.fn(), setAssignees: vi.fn(), unassignPerson: vi.fn(),
}));
vi.mock('@/stores/team-mailbox-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/stores/team-mailbox-store')>()),
  ...store,
}));
const toasts = vi.hoisted(() => ({ success: vi.fn(() => 't1'), error: vi.fn() }));
vi.mock('@/stores/toast-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/stores/toast-store')>()),
  toast: { ...toasts, info: vi.fn(), dismiss: vi.fn(), update: vi.fn() },
}));

const { useTeamActions, TeamAssignDialogHost, TeamAssigneeLine, resetAssignRequest } = await import('../team-actions');
const { EmailHoverActions } = await import('@/components/email/email-hover-actions');
const { useEmailStore } = await import('@/stores/email-store');

const email = (keywords: Record<string, boolean> = {}) => ({
  id: 'e1', threadId: 't1', messageId: undefined, subject: 'Offer', keywords, mailboxIds: { inbox: true }, sourceClientAccountId: 'login', sourceAccountId: 'g',
});
const keys = (entries: Array<{ kind: string; key?: string }>) => entries.map((e) => e.key);

afterEach(() => {
  inTeam = true;
  teamClient = client;
  resetAssignRequest();
  resetTeamNames();
  Object.values(store).forEach((f) => f.mockReset());
  toasts.success.mockClear();
  toasts.error.mockClear();
  useEmailStore.setState({ mailboxes: [] });
});

describe('team actions', () => {
  it('offers each action only where it applies', () => {
    const open = renderHook(() => useTeamActions(email())).result.current;
    expect(keys(open)).toEqual(['extra:team_assign_me', 'extra:team_assign_to', 'extra:team_done']);
    const mineDone = renderHook(() => useTeamActions(email({ '$assigned:me': true, $done: true }))).result.current;
    expect(keys(mineDone)).toEqual(['extra:team_assign_to', 'extra:team_unassign', 'extra:team_reopen']);
  });

  it('takes only the user off with Unassign me when others have it too, and everyone off with Unassign when the user hasn\'t', async () => {
    store.unassignPerson.mockResolvedValue(result('unassigned', { removed: { id: 'me', name: 'Alice', me: true } }));
    store.unassign.mockResolvedValue(result('unassigned'));
    const unassignEntry = (entries: unknown[]) => entries.find((e) => (e as { key?: string }).key === 'extra:team_unassign') as { label: string; run: () => void };
    const shared = unassignEntry(renderHook(() => useTeamActions(email({ '$assigned:me': true, '$assigned:cj': true }))).result.current);
    expect(shared.label).toBe('unassign_me');
    await act(async () => { shared.run(); });
    expect(store.unassignPerson).toHaveBeenCalledWith(ref.key, expect.objectContaining({ id: 'e1' }), 'me');
    expect(store.unassign).not.toHaveBeenCalled();
    const others = unassignEntry(renderHook(() => useTeamActions(email({ '$assigned:cj': true, '$assigned:ck': true }))).result.current);
    expect(others.label).toBe('unassign');
    await act(async () => { others.run(); });
    expect(store.unassign).toHaveBeenCalledWith(ref.key, expect.objectContaining({ id: 'e1' }));
  });

  it('sets the people ticked in Assign to…, and says the assignees changed when it cannot name them all', async () => {
    store.setAssignees.mockResolvedValue(result('assigned', {
      assignee: { id: 'cj', name: 'Josh', me: false },
      added: [{ id: 'cj', name: 'Josh', me: false }, { id: 'cx', name: '', me: false }],
    }));
    render(<TeamAssignDialogHost />);
    const entries = renderHook(() => useTeamActions(email({ '$assigned:ck': true }))).result.current;
    act(() => { (entries.find((e) => (e as { key?: string }).key === 'extra:team_assign_to') as { run: () => void }).run(); });
    await act(async () => { screen.getByRole('button', { name: 'save' }).click(); });
    expect(store.setAssignees).toHaveBeenCalledWith(ref.key, expect.objectContaining({ id: 'e1' }), ['ck'], {});
    expect(toasts.success).toHaveBeenCalledWith('assignees_changed', expect.anything());
  });

  it('offers nothing outside a team mailbox or where the folder doesn\'t let the user change messages', () => {
    inTeam = false;
    expect(renderHook(() => useTeamActions(email())).result.current).toEqual([]);
    inTeam = true;
    useEmailStore.setState({ mailboxes: [{ id: 'g:inbox', originalId: 'inbox', accountId: 'g', name: 'Inbox', myRights: { maySetKeywords: false } }] as never });
    expect(renderHook(() => useTeamActions(email())).result.current).toEqual([]);
  });

  it('offers nothing in a team mailbox shared read-only, even before its folders are known', () => {
    const readOnly = { ...client, getAccountInfo: () => ({ name: 'tm-team@example.org', isPersonal: false, isReadOnly: true }) };
    teamClient = readOnly;
    expect(renderHook(() => useTeamActions(email())).result.current).toEqual([]);
  });

  it('marks done with one click and toasts Undo, which puts it back', async () => {
    const done = result('done');
    store.markDone.mockResolvedValue(done);
    const entries = renderHook(() => useTeamActions(email())).result.current;
    await act(async () => { (entries.find((e) => (e as { key?: string }).key === 'extra:team_done') as { run: () => void }).run(); });
    expect(store.markDone).toHaveBeenCalledWith(ref.key, expect.objectContaining({ id: 'e1' }));
    expect(toasts.success).toHaveBeenCalledWith('marked_done', expect.objectContaining({ action: expect.objectContaining({ label: 'undo' }) }));
    const action = (toasts.success.mock.calls[0] as unknown as [string, { action: { onClick: () => void } }])[1].action;
    await act(async () => { action.onClick(); });
    expect(done.undo).toHaveBeenCalled();
  });

  it('says so when the change fails', async () => {
    store.assignToMe.mockRejectedValue(new Error('forbidden'));
    const entries = renderHook(() => useTeamActions(email())).result.current;
    await act(async () => { (entries[0] as { run: () => void }).run(); });
    expect(toasts.error).toHaveBeenCalledWith('change_failed');
  });

  it('shows who has the message under the subject, the user first, and takes one off with their x', async () => {
    store.unassignPerson.mockResolvedValue(result('unassigned', { removed: { id: 'cj', name: '', me: false } }));
    render(<TeamAssigneeLine email={email({ '$assigned:cj': true, '$assigned:me': true })} />);
    const chips = document.querySelectorAll('[data-team-assignee]');
    expect([...chips].map((c) => c.getAttribute('data-team-assignee'))).toEqual(['me', 'cj']);
    expect(chips[0].textContent).toContain('chip_me');
    expect(screen.getByRole('button', { name: 'unassign_me' })).toBeTruthy();
    await act(async () => { screen.getByRole('button', { name: 'remove_assignee' }).click(); });
    expect(store.unassignPerson).toHaveBeenCalledWith(ref.key, expect.objectContaining({ id: 'e1' }), 'cj');
  });

  it('opens the anchored Assign popover from the line, toggles immediately, and switches Done on and off', async () => {
    useTeamNamesStore.setState({
      lists: {
        [ref.key]: {
          me: { name: 'Alice Archer', email: 'tm-alice@example.org' },
          cj: { name: 'Josh Jones', email: 'josh@example.org' },
        },
      },
      directory: {},
    });
    store.markDone.mockResolvedValue(result('done'));
    store.reopen.mockResolvedValue(result('reopened'));
    store.assign.mockResolvedValueOnce(result('assigned', {
      keywords: { '$assigned:cj': true },
      assignee: { id: 'cj', name: 'Josh Jones', me: false },
    })).mockResolvedValueOnce(result('assigned', {
      keywords: { '$assigned:cj': true, '$assigned:me': true },
      assignee: { id: 'me', name: 'Alice Archer', me: true },
    }));
    store.unassignPerson.mockResolvedValue(result('unassigned', {
      keywords: { '$assigned:me': true },
      removed: { id: 'cj', name: 'Josh Jones', me: false },
    }));

    const { rerender } = render(<TeamAssigneeLine email={email()} />);
    const done = screen.getByTestId('team-line-done');
    expect(done).toHaveAttribute('aria-pressed', 'false');
    await act(async () => { done.click(); });
    expect(store.markDone).toHaveBeenCalled();
    rerender(<TeamAssigneeLine email={email({ $done: true })} />);
    expect(screen.getByTestId('team-line-done')).toHaveAttribute('aria-pressed', 'true');
    await act(async () => { screen.getByTestId('team-line-done').click(); });
    expect(store.reopen).toHaveBeenCalled();

    act(() => { screen.getByTestId('team-line-assign').click(); });
    expect(screen.getByTestId('team-assign-popover')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'dialog_title' })).toBeTruthy();

    // Rapid sequential toggles serialize so the second sees the first's updated keywords.
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: /Josh Jones/ }));
      fireEvent.click(screen.getByRole('option', { name: /tm-alice@example\.org/ }));
    });
    expect(store.assign).toHaveBeenNthCalledWith(
      1,
      ref.key,
      expect.objectContaining({ id: 'e1' }),
      'cj',
      { name: 'Josh Jones', email: 'josh@example.org' },
    );
    expect(store.assign).toHaveBeenNthCalledWith(
      2,
      ref.key,
      expect.objectContaining({ id: 'e1', keywords: { '$assigned:cj': true } }),
      'me',
      { name: 'tm-alice@example.org', email: 'tm-alice@example.org' },
    );

    // Clicking an assigned person unassigns them immediately.
    rerender(<TeamAssigneeLine email={email({ '$assigned:cj': true, '$assigned:me': true })} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: /Josh Jones/ }));
    });
    expect(store.unassignPerson).toHaveBeenCalledWith(ref.key, expect.objectContaining({ id: 'e1' }), 'cj');
  });

  it('shows the names and the Done mark without buttons where the user may only read', () => {
    teamClient = { ...client, getAccountInfo: () => ({ name: 'tm-team@example.org', isPersonal: false, isReadOnly: true }) };
    render(<TeamAssigneeLine email={email({ '$assigned:cj': true, $done: true })} />);
    expect(document.querySelectorAll('[data-team-assignee]')).toHaveLength(1);
    expect(screen.queryByTestId('team-line-assign')).toBeNull();
    expect(screen.queryByRole('button', { name: 'remove_assignee' })).toBeNull();
    expect(screen.getByTestId('team-line-done')).toBeDisabled();
  });

  it('shows nothing outside a team mailbox', () => {
    inTeam = false;
    const { container } = render(<TeamAssigneeLine email={email({ '$assigned:cj': true })} />);
    expect(container.innerHTML).toBe('');
  });

  it('opens the anchored Assign popover from the row hover button without bubbling clicks to the row', async () => {
    useTeamNamesStore.setState({
      lists: {
        [ref.key]: {
          cj: { name: 'Josh Jones', email: 'josh@example.org' },
        },
      },
      directory: {},
    });
    store.assign.mockResolvedValue(result('assigned', {
      keywords: { '$assigned:cj': true },
      assignee: { id: 'cj', name: 'Josh Jones', me: false },
    }));
    const onRowClick = vi.fn();
    render(
      <div onClick={onRowClick}>
        <EmailHoverActions email={email() as unknown as Email} />
      </div>,
    );
    const assignBtn = screen.getByTestId('hover-team-assign-to');
    const strip = assignBtn.closest('[data-hover-strip]') as HTMLElement;
    expect(strip.className.split(/\s+/)).toContain('hidden');

    fireEvent.click(assignBtn);
    expect(onRowClick).not.toHaveBeenCalled();
    expect(screen.getByTestId('team-assign-popover')).toBeInTheDocument();
    // Keeps the hover strip visible while the popover is open.
    expect(strip.className.split(/\s+/)).toContain('flex');
    expect(strip.className.split(/\s+/)).not.toContain('hidden');

    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: /Josh Jones/ }));
    });
    expect(onRowClick).not.toHaveBeenCalled();
    expect(store.assign).toHaveBeenCalledWith(
      ref.key,
      expect.objectContaining({ id: 'e1' }),
      'cj',
      { name: 'Josh Jones', email: 'josh@example.org' },
    );
  });
});
