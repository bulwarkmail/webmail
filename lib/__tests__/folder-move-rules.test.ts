import { describe, expect, it } from 'vitest';
import type { Mailbox } from '@/lib/jmap/types';
import {
  buildFolderMoveMenu,
  canDropFolderOnTarget,
  canMoveMailbox,
  isTrashOrBelow,
  validateFolderMove,
} from '../folder-tree-dnd';

const rights = {
  mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true, maySetKeywords: true,
  mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true,
};

const box = (id: string, name: string, extra: Partial<Mailbox> = {}): Mailbox => ({
  id, name, sortOrder: 1, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
  myRights: rights, isSubscribed: true, isShared: false, ...extra,
});

const TREE: Mailbox[] = [
  box('inbox', 'Inbox', { role: 'inbox' }),
  box('sent', 'Sent', { role: 'sent' }),
  box('trash', 'Trash', { role: 'trash' }),
  box('trash-sub', 'Deleted project', { parentId: 'trash' }),
  box('trash-deep', 'Deep deleted', { parentId: 'trash-sub' }),
  box('work', 'Work'),
  box('work-sub', 'Clients', { parentId: 'work' }),
  box('work-leaf', 'Acme', { parentId: 'work-sub' }),
  box('personal', 'Personal'),
  box('personal-clients', 'Clients', { parentId: 'personal' }),
  box('no-child', 'Locked target', { myRights: { ...rights, mayCreateChild: false } }),
  box('no-rename', 'Locked source', { myRights: { ...rights, mayRename: false } }),
  box('team-a', 'Team', { isShared: true, accountId: 'acct-team' }),
  box('team-a-sub', 'Ops', { isShared: true, accountId: 'acct-team', parentId: 'team-a' }),
  box('team-b', 'Other team', { isShared: true, accountId: 'acct-other' }),
];

const byId = (id: string) => TREE.find((mb) => mb.id === id)!;

describe('folder move validation', () => {
  it('allows moving a custom folder under another custom folder or to top level', () => {
    expect(validateFolderMove(byId('work'), 'personal', TREE)).toEqual({ ok: true });
    expect(validateFolderMove(byId('work-leaf'), null, TREE)).toEqual({ ok: true });
    expect(validateFolderMove(byId('team-a-sub'), null, TREE)).toEqual({ ok: true });
  });

  it('refuses moving onto itself or below itself', () => {
    expect(validateFolderMove(byId('work'), 'work', TREE)).toEqual({ ok: false, reason: 'cycle' });
    expect(validateFolderMove(byId('work'), 'work-sub', TREE)).toEqual({ ok: false, reason: 'cycle' });
    expect(validateFolderMove(byId('work'), 'work-leaf', TREE)).toEqual({ ok: false, reason: 'cycle' });
  });

  it('refuses special folders and folders without rename right', () => {
    expect(canMoveMailbox(byId('inbox'))).toBe(false);
    expect(canMoveMailbox(byId('trash'))).toBe(false);
    expect(validateFolderMove(byId('inbox'), 'personal', TREE)).toEqual({ ok: false, reason: 'system' });
    expect(canMoveMailbox(byId('no-rename'))).toBe(false);
    expect(validateFolderMove(byId('no-rename'), 'personal', TREE)).toEqual({ ok: false, reason: 'no-right' });
    expect(validateFolderMove(byId('work'), 'no-child', TREE)).toEqual({ ok: false, reason: 'target-no-right' });
  });

  it('refuses moving between accounts', () => {
    expect(validateFolderMove(byId('work'), 'team-a', TREE)).toEqual({ ok: false, reason: 'cross-account' });
    expect(validateFolderMove(byId('team-a'), 'personal', TREE)).toEqual({ ok: false, reason: 'cross-account' });
    expect(validateFolderMove(byId('team-a'), 'team-b', TREE)).toEqual({ ok: false, reason: 'cross-account' });
  });

  it('accepts drops directly on Trash only through the deletion gesture', () => {
    expect(isTrashOrBelow('trash', TREE)).toBe(true);
    expect(isTrashOrBelow('trash-sub', TREE)).toBe(true);
    expect(isTrashOrBelow('trash-deep', TREE)).toBe(true);
    expect(isTrashOrBelow('work', TREE)).toBe(false);
    expect(validateFolderMove(byId('work'), 'trash', TREE)).toEqual({ ok: false, reason: 'trash' });
    expect(validateFolderMove(byId('work'), 'trash-sub', TREE)).toEqual({ ok: false, reason: 'trash' });
    expect(validateFolderMove(byId('work'), 'trash-deep', TREE)).toEqual({ ok: false, reason: 'trash' });
    expect(canDropFolderOnTarget(byId('work'), 'trash', TREE)).toBe(true);
    expect(canDropFolderOnTarget(byId('work'), 'trash-sub', TREE)).toBe(false);
  });

  it('refuses a duplicate sibling name at the target, while allowing drop so the reason can be shown', () => {
    expect(validateFolderMove(byId('work-sub'), 'personal', TREE)).toEqual({ ok: false, reason: 'name-taken' });
    expect(canDropFolderOnTarget(byId('work-sub'), 'personal', TREE)).toBe(true);
  });

  it('builds the Move to menu without Trash, descendants, or other accounts', () => {
    const model = buildFolderMoveMenu(byId('work'), TREE, 'en');
    const ids: string[] = [];
    const walk = (nodes: typeof model.nodes) => {
      for (const n of nodes) { ids.push(n.id); walk(n.children); }
    };
    walk(model.nodes);
    expect(ids).toContain('personal');
    expect(ids).toContain('inbox');
    expect(ids).not.toContain('work');
    expect(ids).not.toContain('work-sub');
    expect(ids).not.toContain('work-leaf');
    expect(ids).not.toContain('trash');
    expect(ids).not.toContain('trash-sub');
    expect(ids).not.toContain('trash-deep');
    expect(ids).not.toContain('team-a');
    expect(ids).not.toContain('no-child');
  });
});
