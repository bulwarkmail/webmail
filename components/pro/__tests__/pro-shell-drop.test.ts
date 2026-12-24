import { describe, expect, it } from 'vitest';
import { EMAIL_IDS_DRAG_MIME, EMAIL_SOURCES_DRAG_MIME, parseEmailSourcesPayload } from '@/lib/email-drag-payload';
import {
  dragKindFromTypes,
  paneOnSide,
  parseMailboxDragPayload,
  resolveBodyDropTarget,
  PRO_TAB_DRAG_MIME,
  MAILBOX_DRAG_MIME,
  SPLIT_EDGE_FRACTION,
} from '@/components/pro/pro-shell-drop';

describe('dragKindFromTypes', () => {
  it('recognises tab, folder and email drags, tab winning when several are present', () => {
    expect(dragKindFromTypes([PRO_TAB_DRAG_MIME])).toBe('tab');
    expect(dragKindFromTypes([EMAIL_SOURCES_DRAG_MIME, 'text/plain'])).toBe('email');
    expect(dragKindFromTypes([MAILBOX_DRAG_MIME, 'text/plain'])).toBe('folder');
    expect(dragKindFromTypes([EMAIL_SOURCES_DRAG_MIME, PRO_TAB_DRAG_MIME])).toBe('tab');
    expect(dragKindFromTypes([MAILBOX_DRAG_MIME, PRO_TAB_DRAG_MIME])).toBe('tab');
    expect(dragKindFromTypes(['text/plain', 'Files'])).toBeNull();
    expect(dragKindFromTypes([EMAIL_IDS_DRAG_MIME])).toBe('email');
  });
});

describe('parseEmailSourcesPayload', () => {
  it('requires a message id, login and owning account for each source', () => {
    const source = { emailId: 'a', clientAccountId: 'login-a', accountId: 'shared' };
    expect(parseEmailSourcesPayload(JSON.stringify([source, 'a', 42, null, { ...source, accountId: '' }])))
      .toEqual([source]);
    expect(parseEmailSourcesPayload('{"not":"an array"}')).toEqual([]);
    expect(parseEmailSourcesPayload('not json')).toEqual([]);
  });
});

describe('parseMailboxDragPayload', () => {
  it('parses well-formed payloads', () => {
    expect(parseMailboxDragPayload('{"mailboxId":"mb1","name":"Inbox","accountId":null}'))
      .toEqual({ mailboxId: 'mb1', name: 'Inbox', accountId: null });
    expect(parseMailboxDragPayload('{"mailboxId":"mb1","name":"Inbox","accountId":"acc2"}'))
      .toEqual({ mailboxId: 'mb1', name: 'Inbox', accountId: 'acc2' });
  });

  it('repairs partial payloads and rejects malformed ones', () => {
    expect(parseMailboxDragPayload('{"mailboxId":"mb1"}'))
      .toEqual({ mailboxId: 'mb1', name: '', accountId: null });
    // Empty accountId means "active account", not an account named "".
    expect(parseMailboxDragPayload('{"mailboxId":"mb1","name":"X","accountId":""}'))
      .toEqual({ mailboxId: 'mb1', name: 'X', accountId: null });
    expect(parseMailboxDragPayload('{"name":"no id"}')).toBeNull();
    expect(parseMailboxDragPayload('{"mailboxId":""}')).toBeNull();
    expect(parseMailboxDragPayload('"just a string"')).toBeNull();
    expect(parseMailboxDragPayload('not json')).toBeNull();
    expect(parseMailboxDragPayload('null')).toBeNull();
  });
});

describe('paneOnSide', () => {
  it('maps a visual side to the pane rendered there', () => {
    expect(paneOnSide('left', 'right')).toBe('main');
    expect(paneOnSide('right', 'right')).toBe('split');
    expect(paneOnSide('left', 'left')).toBe('split');
    expect(paneOnSide('right', 'left')).toBe('main');
  });
});

describe('resolveBodyDropTarget - no split', () => {
  const base = { isSplit: false, splitSide: 'right' as const, canCreateSplit: true };

  it('edge zones create a split on that side', () => {
    expect(resolveBodyDropTarget({ ...base, xFrac: 0.05, kind: 'tab' }))
      .toEqual({ type: 'create-split', side: 'left' });
    expect(resolveBodyDropTarget({ ...base, xFrac: 0.95, kind: 'email' }))
      .toEqual({ type: 'create-split', side: 'right' });
    // Exactly on the threshold still counts as the edge.
    expect(resolveBodyDropTarget({ ...base, xFrac: SPLIT_EDGE_FRACTION, kind: 'folder' }))
      .toEqual({ type: 'create-split', side: 'left' });
  });

  it('a message let go over the list it came from goes nowhere, and to a side as ever', () => {
    const over = { ...base, kind: 'email' as const, overSource: true };
    expect(resolveBodyDropTarget({ ...over, xFrac: 0.5 })).toBeNull();
    expect(resolveBodyDropTarget({ ...over, xFrac: 0.1 })).toEqual({ type: 'create-split', side: 'left' });
    expect(resolveBodyDropTarget({ ...over, isSplit: true, xFrac: 0.2 })).toBeNull();
  });

  it('the middle third opens a message or a folder here', () => {
    expect(resolveBodyDropTarget({ ...base, xFrac: 0.3, kind: 'email' })).toEqual({ type: 'create-split', side: 'left' });
    expect(resolveBodyDropTarget({ ...base, xFrac: 0.35, kind: 'email' })).toEqual({ type: 'here' });
    expect(resolveBodyDropTarget({ ...base, xFrac: 0.65, kind: 'folder' })).toEqual({ type: 'here' });
    expect(resolveBodyDropTarget({ ...base, xFrac: 0.7, kind: 'email' })).toEqual({ type: 'create-split', side: 'right' });
  });

  it('a tab lands on the half it is over, and holds it a little past the middle', () => {
    const side = (xFrac: number, shownSide: 'left' | 'right' | null = null) => {
      const target = resolveBodyDropTarget({ ...base, xFrac, kind: 'tab', shownSide, play: 0.01 });
      return target?.type === 'create-split' ? target.side : null;
    };
    expect([side(0.02), side(0.4), side(0.499)]).toEqual(['left', 'left', 'left']);
    expect([side(0.5), side(0.6), side(0.98)]).toEqual(['right', 'right', 'right']);
    expect([side(0.505, 'left'), side(0.515, 'left')]).toEqual(['left', 'right']);
    expect([side(0.495, 'right'), side(0.485, 'right')]).toEqual(['right', 'left']);
  });

  it('refuses to create an impossible split (dragging the only tab)', () => {
    expect(resolveBodyDropTarget({ ...base, xFrac: 0.05, kind: 'tab', canCreateSplit: false }))
      .toBeNull();
  });

  it('clamps out-of-range positions', () => {
    expect(resolveBodyDropTarget({ ...base, xFrac: -0.3, kind: 'email' }))
      .toEqual({ type: 'create-split', side: 'left' });
    expect(resolveBodyDropTarget({ ...base, xFrac: 1.4, kind: 'email' }))
      .toEqual({ type: 'create-split', side: 'right' });
  });
});

describe('resolveBodyDropTarget - split active', () => {
  const base = { isSplit: true, canCreateSplit: true };

  it('each half targets the pane rendered there (split on the right)', () => {
    expect(resolveBodyDropTarget({ ...base, splitSide: 'right', xFrac: 0.25, kind: 'email' }))
      .toEqual({ type: 'pane', pane: 'main', side: 'left' });
    expect(resolveBodyDropTarget({ ...base, splitSide: 'right', xFrac: 0.75, kind: 'email' }))
      .toEqual({ type: 'pane', pane: 'split', side: 'right' });
  });

  it('side mapping follows the persisted splitSide (split on the left)', () => {
    expect(resolveBodyDropTarget({ ...base, splitSide: 'left', xFrac: 0.25, kind: 'email' }))
      .toEqual({ type: 'pane', pane: 'split', side: 'left' });
    expect(resolveBodyDropTarget({ ...base, splitSide: 'left', xFrac: 0.75, kind: 'email' }))
      .toEqual({ type: 'pane', pane: 'main', side: 'right' });
  });

  it('a tab hovering its own pane is not a target (no-op move)', () => {
    expect(resolveBodyDropTarget({
      ...base, splitSide: 'right', xFrac: 0.25, kind: 'tab', draggedTabPane: 'main',
    })).toBeNull();
    expect(resolveBodyDropTarget({
      ...base, splitSide: 'right', xFrac: 0.75, kind: 'tab', draggedTabPane: 'main',
    })).toEqual({ type: 'pane', pane: 'split', side: 'right' });
  });

  it('folders behave like emails: droppable on either pane, and on edges when no split', () => {
    expect(resolveBodyDropTarget({ ...base, splitSide: 'right', xFrac: 0.25, kind: 'folder' }))
      .toEqual({ type: 'pane', pane: 'main', side: 'left' });
    expect(resolveBodyDropTarget({
      isSplit: false, splitSide: 'right', canCreateSplit: true, xFrac: 0.05, kind: 'folder',
    })).toEqual({ type: 'create-split', side: 'left' });
  });
});
