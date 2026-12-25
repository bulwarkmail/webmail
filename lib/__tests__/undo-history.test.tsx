import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, renderHook } from '@testing-library/react';
import { toastWithUndo, undoKeywordAction, undoMoveAction } from '../email-action-toast';
import { resetUndoDeck } from '../undo-deck';
import { toastHooks } from '@/lib/plugin-hooks';
import { useEmailStore } from '@/stores/email-store';
import { type EmailRestoreBatch } from '@/stores/email/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { clearUndoHistory, MAX_UNDO_HISTORY, recordUndo, undoHistory, undoLatest } from '../undo-history';
import { useToastStore } from '@/stores/toast-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useUndoShortcut, isUndoKey } from '@/hooks/use-undo-shortcut';

const toastTitles = () => useToastStore.getState().toasts.map((t) => t.title);

beforeEach(() => {
  clearUndoHistory();
  useToastStore.setState({ toasts: [] });
  useSettingsStore.setState({ singleKeyShortcuts: true });
});

describe('undo history', () => {
  it('undoes the newest action first, then the one before it, bringing that one forward', () => {
    const first = vi.fn();
    const second = vi.fn();
    toastWithUndo('Email archived', { label: 'Undo', onClick: first });
    toastWithUndo('Email deleted', { label: 'Undo', onClick: second });
    expect(toastTitles()).toEqual(['Email deleted']);

    undoLatest();
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
    expect(toastTitles()).toEqual(['Email archived']);

    undoLatest();
    expect(first).toHaveBeenCalledTimes(1);
    expect(toastTitles()).toEqual([]);
    expect(undoLatest()).toBeNull();
  });

  it('does not undo twice when the toast\'s Undo is used after Ctrl+Z', () => {
    const run = vi.fn();
    toastWithUndo('Email archived', { label: 'Undo', onClick: run });
    const action = useToastStore.getState().toasts[0].action!;
    undoLatest();
    action.onClick();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('takes an action undone from its toast off the list', () => {
    const run = vi.fn();
    toastWithUndo('Email archived', { label: 'Undo', onClick: run });
    useToastStore.getState().toasts[0].action!.onClick();
    expect(run).toHaveBeenCalledTimes(1);
    expect(undoHistory()).toHaveLength(0);
  });

  it(`keeps the last ${MAX_UNDO_HISTORY} actions`, () => {
    for (let i = 0; i < MAX_UNDO_HISTORY + 3; i++) recordUndo(`action ${i}`, () => {});
    const labels = undoHistory().map((e) => e.label);
    expect(labels).toHaveLength(MAX_UNDO_HISTORY);
    expect(labels[0]).toBe('action 3');
    expect(labels.at(-1)).toBe(`action ${MAX_UNDO_HISTORY + 2}`);
  });

  it('tells screen readers how to undo', () => {
    toastWithUndo('Email archived', { label: 'Undo', onClick: () => {}, hint: 'Press Ctrl+Z to undo.' });
    expect(useToastStore.getState().toasts[0].srHint).toBe('Press Ctrl+Z to undo.');
  });
});

describe('undo keys', () => {
  const key = (init: KeyboardEventInit, target: EventTarget = document.body) => {
    const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    Object.defineProperty(e, 'target', { value: target });
    return e;
  };
  const extra: HTMLElement[] = [];
  afterEach(() => { for (const el of extra.splice(0)) el.remove(); });

  it('takes Ctrl+Z and Cmd+Z, and z only with single-key shortcuts on', () => {
    expect(isUndoKey(key({ code: 'KeyZ', key: 'z', ctrlKey: true }), false)).toBe(true);
    expect(isUndoKey(key({ code: 'KeyZ', key: 'z', metaKey: true }), false)).toBe(true);
    expect(isUndoKey(key({ code: 'KeyZ', key: 'z' }), true)).toBe(true);
    expect(isUndoKey(key({ code: 'KeyZ', key: 'z' }), false)).toBe(false);
    expect(isUndoKey(key({ code: 'KeyZ', key: 'Z', ctrlKey: true, shiftKey: true }), true)).toBe(false);
    expect(isUndoKey(key({ code: 'KeyY', key: 'y', ctrlKey: true }), true)).toBe(false);
  });

  it('leaves Ctrl+Z to a text field', () => {
    const run = vi.fn();
    recordUndo('Email archived', run);
    const input = document.createElement('input');
    document.body.appendChild(input);
    extra.push(input);
    renderHook(() => useUndoShortcut({ enabled: true, signedIn: true }));
    fireEvent.keyDown(input, { code: 'KeyZ', key: 'z', ctrlKey: true });
    expect(run).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { code: 'KeyZ', key: 'z', ctrlKey: true });
    expect(run).toHaveBeenCalled();
  });

  it('ignores the keys while a modal dialog is open', () => {
    const dialog = document.createElement('div');
    dialog.setAttribute('aria-modal', 'true');
    document.body.appendChild(dialog);
    extra.push(dialog);
    expect(isUndoKey(key({ code: 'KeyZ', key: 'z', ctrlKey: true }), true)).toBe(false);
  });

  it('undoes from the keyboard in Mail, and says so when there is nothing left', () => {
    const run = vi.fn();
    toastWithUndo('Email archived', { label: 'Undo', onClick: run });
    renderHook(() => useUndoShortcut({ enabled: true, signedIn: true }));
    fireEvent.keyDown(document.body, { code: 'KeyZ', key: 'z', ctrlKey: true });
    expect(run).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document.body, { code: 'KeyZ', key: 'z', ctrlKey: true });
    expect(toastTitles()).toContain('nothing_to_undo');
  });

  it('forgets the history when signed out', () => {
    recordUndo('Email archived', () => {});
    renderHook(() => useUndoShortcut({ enabled: true, signedIn: false }));
    expect(undoHistory()).toHaveLength(0);
  });
});

const labels = { undo: 'Undo', done: 'Moved back', failed: "Couldn't undo" };
const client = {} as IJMAPClient;
const toasts = () => useToastStore.getState().toasts;
const front = () => toasts()[0];
const undoMove = () => useEmailStore.getState().undoMove as unknown as ReturnType<typeof vi.fn>;
let seq = 0;
const point = (id: string) => ({ id, mailboxIds: { inbox: true }, seen: true });
const mail = (subject?: string): EmailRestoreBatch[] => {
  const id = `e${++seq}`;
  return [{ client, points: [point(id)], messages: { [id]: { key: id, subject } } }];
};
const act = (title: string, subject?: string) => toastWithUndo(title, undoMoveAction(useEmailStore.getState, client, mail(subject), labels));
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('the undo deck', () => {
  beforeEach(() => {
    clearUndoHistory();
    resetUndoDeck();
    useToastStore.setState({ toasts: [] });
    useEmailStore.setState({ undoMove: vi.fn().mockResolvedValue(undefined) as never, patchEmailKeywords: vi.fn().mockResolvedValue(undefined) as never });
  });

  it('stacks a run of actions into one card, the newest in front, the rest behind it', () => {
    for (let i = 1; i <= 12; i++) act(`Archived ${i}`);

    expect(toasts()).toHaveLength(1);
    expect(front().title).toBe('Archived 12');
    expect(front().action?.label).toBe('Undo');
    expect(front().behind?.map((c) => c.title)).toEqual(['Archived 11', 'Archived 10', 'Archived 9', 'Archived 8', 'Archived 7', 'Archived 6', 'Archived 5', 'Archived 4', 'Archived 3']);
    expect(undoHistory()).toHaveLength(10);
  });

  it('tells plugins about every action that lands on the deck, not just the first', async () => {
    const shown = vi.fn();
    const hook = toastHooks.onToastShow.register('watcher', shown);
    try {
      act('Archived', 'Lunch');
      act('Deleted', 'Invoice');
      await settle();
      expect(shown.mock.calls.map(([t]) => [t.title, t.message])).toEqual([['Archived', 'Lunch'], ['Deleted', 'Invoice']]);
      expect(shown.mock.calls[1][0].id).toBe(front().id);
    } finally {
      hook.dispose();
    }
  });

  it('brings the action before forward when Undo is used, and keeps the card up', async () => {
    act('Archived');
    act('Deleted');

    front().action!.onClick();
    await settle();

    expect(undoMove()).toHaveBeenCalledTimes(1);
    expect(toasts().map((t) => t.title)).toEqual(['Archived']);
    expect(front().behind ?? []).toHaveLength(0);
  });

  it('keeps the card open on Undo while there is an action behind it, and lets it close on the last', () => {
    act('Archived');
    act('Deleted');

    expect(front().action?.keepOpen).toBe(true);
    front().action!.onClick();
    expect(front().action?.keepOpen).toBeFalsy();
  });

  it('walks the deck back the same way with Ctrl+Z', async () => {
    act('Archived');
    act('Moved to Receipts');
    act('Deleted');

    undoLatest();
    await settle();
    expect(toasts().map((t) => t.title)).toEqual(['Moved to Receipts']);
    expect(front().behind).toHaveLength(1);

    undoLatest();
    await settle();
    expect(toasts().map((t) => t.title)).toEqual(['Archived']);
  });

  it('undoes a card from inside the deck and leaves the others where they are', async () => {
    act('Archived 1');
    act('Archived 2');
    act('Archived 3');

    front().behind![0].action.onClick();
    await settle();

    expect(undoMove()).toHaveBeenCalledTimes(1);
    expect(front().title).toBe('Archived 3');
    expect(front().behind?.map((c) => c.title)).toEqual(['Archived 1']);
    expect(undoHistory().map((e) => e.label)).toEqual(['Archived 1', 'Archived 3']);
    expect(toasts()).toHaveLength(1);
  });

  it('names the message each card is about', () => {
    act('Archived', 'Lunch tomorrow?');
    act('Deleted', 'Lunch tomorrow?');

    expect(front().message).toBe('Lunch tomorrow?');
    expect(front().behind?.[0].message).toBe('Lunch tomorrow?');
  });

  it('names a conversation by its subject when its replies carry Re: and Fwd:', () => {
    const subjects: Record<string, string> = { m1: 'Sprint priorities', m2: 'Re: Sprint priorities', m3: 'RE: Fwd: Sprint priorities' };
    const thread: EmailRestoreBatch[] = [{ client, points: ['m1', 'm2', 'm3'].map(point), messages: Object.fromEntries(Object.entries(subjects).map(([id, subject]) => [id, { key: id, subject }])) }];
    toastWithUndo('Archived', undoMoveAction(useEmailStore.getState, client, thread, labels));

    expect(front().message).toBe('Sprint priorities');
  });

  it('names no message when the action took several different ones', () => {
    const two: EmailRestoreBatch[] = [{ client, points: ['m1', 'm2'].map(point), messages: { m1: { key: 'm1', subject: 'Lunch' }, m2: { key: 'm2', subject: 'Invoice' } } }];
    toastWithUndo('2 conversations archived', undoMoveAction(useEmailStore.getState, client, two, labels));

    expect(front().message).toBeUndefined();
  });

  it('names each card by its own message when two accounts use the same message id', () => {
    const fromA: EmailRestoreBatch[] = [{ client, accountId: 'a', points: [point('k1')], messages: { k1: { key: 'me/a:k1', subject: 'Lunch' } } }];
    const fromB: EmailRestoreBatch[] = [{ client, accountId: 'b', points: [point('k1')], messages: { k1: { key: 'me/b:k1', subject: 'Invoice' } } }];
    toastWithUndo('Archived', undoMoveAction(useEmailStore.getState, client, fromA, labels));
    toastWithUndo('Archived', undoMoveAction(useEmailStore.getState, client, fromB, labels));

    expect(front().message).toBe('Invoice');
    expect(front().behind?.[0].message).toBe('Lunch');
  });

  it('keeps the card of another account\'s message that happens to have the same id', async () => {
    const fromA: EmailRestoreBatch[] = [{ client, accountId: 'a', points: [point('k1')], messages: { k1: { key: 'me/a:k1' } } }];
    const fromB: EmailRestoreBatch[] = [{ client, accountId: 'b', points: [point('k1')], messages: { k1: { key: 'me/b:k1' } } }];
    toastWithUndo('Archived A', undoMoveAction(useEmailStore.getState, client, fromA, labels));
    toastWithUndo('Archived B', undoMoveAction(useEmailStore.getState, client, fromB, labels));

    front().behind![0].action.onClick();
    await settle();

    expect(undoHistory().map((e) => e.label)).toEqual(['Archived B']);
  });

  it('drops a later card for the same message once an earlier one is undone, so it cannot bring the undone action back', async () => {
    const same: EmailRestoreBatch[] = [{ client, points: [point('x1')], messages: { x1: { key: 'x1' } } }];
    toastWithUndo('Archived', undoMoveAction(useEmailStore.getState, client, same, labels));
    toastWithUndo('Moved to Trash', undoMoveAction(useEmailStore.getState, client, same, labels));
    act('Archived other');

    front().behind!.find((c) => c.title === 'Archived')!.action.onClick();
    await settle();

    expect(undoMove()).toHaveBeenCalledTimes(1);
    expect(undoHistory().map((e) => e.label)).toEqual(['Archived other']);
    expect(front().title).toBe('Archived other');
    expect(front().behind ?? []).toHaveLength(0);
  });

  it('keeps the Undo of an archive after undoing an earlier star on the same message', async () => {
    const starred = [{ id: 'x2', key: 'x2', changes: { $flagged: false } }];
    toastWithUndo('Starred', undoKeywordAction(useEmailStore.getState, client, starred, labels));
    toastWithUndo('Archived', undoMoveAction(useEmailStore.getState, client, [{ client, points: [point('x2')], messages: { x2: { key: 'x2' } } }], labels));

    front().behind![0].action.onClick();
    await settle();

    expect(undoHistory().map((e) => e.label)).toEqual(['Archived']);
    expect(front().title).toBe('Archived');
  });

  it('drops a later change of the same flag once an earlier one is undone', async () => {
    toastWithUndo('Starred', undoKeywordAction(useEmailStore.getState, client, [{ id: 'x3', key: 'x3', changes: { $flagged: false } }], labels));
    toastWithUndo('Unstarred', undoKeywordAction(useEmailStore.getState, client, [{ id: 'x3', key: 'x3', changes: { $flagged: true } }], labels));

    front().behind![0].action.onClick();
    await settle();

    expect(undoHistory()).toHaveLength(0);
  });

  it('drops a later plugin batch once an earlier card is undone, since what it touched is unknown', async () => {
    act('Archived 1');
    const plugin = vi.fn();
    recordUndo('Plugin p: tagged messages', plugin);
    act('Archived 2');

    front().behind!.find((c) => c.title === 'Archived 1')!.action.onClick();
    await settle();

    expect(undoHistory().map((e) => e.label)).toEqual(['Archived 2']);
    expect(undoLatest()?.label).toBe('Archived 2');
    expect(undoLatest()).toBeNull();
    expect(plugin).not.toHaveBeenCalled();
  });

  it('drops the later cards once an earlier action that touched unknown messages is undone', async () => {
    const team = vi.fn();
    toastWithUndo('Deleted', { label: 'Undo', onClick: team });
    act('Archived');

    front().behind![0].action.onClick();
    await settle();

    expect(team).toHaveBeenCalledTimes(1);
    expect(undoHistory()).toHaveLength(0);
    expect(toasts()).toHaveLength(0);
  });

  it('starts a new card instead of joining a deck that is already on its way out', () => {
    act('Archived 1');
    const leaving = front().id;
    front().onLeave?.();
    act('Archived 2');

    expect(toasts().map((t) => t.title)).toEqual(['Archived 2']);
    expect(front().id).not.toBe(leaving);
  });

  it('takes a card away when its action falls out of the undo history', () => {
    act('Archived');
    for (let i = 0; i < 10; i++) recordUndo('Starred', () => {});
    expect(toasts()).toHaveLength(0);

    act('Archived again');
    clearUndoHistory();
    expect(toasts()).toHaveLength(0);
  });

  it('starts the countdown again for each card that comes to the front', () => {
    act('Archived');
    const first = front().revision;
    act('Deleted');
    const second = front().revision;
    front().action!.onClick();

    expect(second).not.toBe(first);
    expect(front().revision).not.toBe(second);
  });

  it('says the last one was put back once the deck is empty', async () => {
    act('Archived');

    undoLatest();
    await settle();

    expect(toasts().map((t) => t.title)).toEqual(['Moved back']);
  });

  it('starts a new deck after the last one went, while Ctrl+Z still reaches the older actions', async () => {
    act('Archived 1');
    act('Archived 2');
    useToastStore.getState().removeToast(front().id);

    act('Archived 3');
    expect(front().behind ?? []).toHaveLength(0);

    undoLatest();
    await settle();
    undoLatest();
    await settle();

    expect(undoMove()).toHaveBeenCalledTimes(2);
    expect(toasts().map((t) => t.title)).toEqual(['Moved back']);
  });
});
