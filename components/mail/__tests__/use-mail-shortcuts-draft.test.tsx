import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import { laterHandlers, mailShortcutOptions } from './helpers/mail-shortcut-options';

// The reader shows Edit in place of Reply, Reply all and Forward when the open
// message is a draft. r, Shift+R, a and f replied to or forwarded the draft
// (#2080).

type Handlers = Record<string, (() => void) | undefined>;
const shortcuts = vi.hoisted(() => ({ handlers: null as Handlers | null }));
vi.mock('@/hooks/use-keyboard-shortcuts', () => ({
  // The page calls it twice; the mail keys are the call that is enabled.
  useKeyboardShortcuts: (options: { enabled?: boolean; handlers: Handlers }) => {
    if (options.enabled) shortcuts.handlers = options.handlers;
  },
}));

const { useMailShortcuts } = await import('../use-mail-shortcuts');

const message = { id: 'm1', keywords: { $seen: true } } as unknown as Email;
const draft = { id: 'd1', keywords: { $seen: true, $draft: true } } as unknown as Email;

function setup(selectedEmail: Email) {
  const handleForward = vi.fn().mockResolvedValue(undefined);
  const { result } = renderHook(() => useMailShortcuts(mailShortcutOptions(selectedEmail, { later: laterHandlers({ handleForward }) })));
  const reply = vi.fn();
  const replyAll = vi.fn();
  const editDraft = vi.fn();
  result.current.replyHandlersRef.current = { reply, replyAll, editDraft };
  return { handlers: shortcuts.handlers!, reply, replyAll, editDraft, handleForward };
}

describe('mail shortcuts on an open draft', () => {
  beforeEach(() => { shortcuts.handlers = null; });

  it('r opens the draft in the composer, as Edit does', () => {
    const { handlers, reply, editDraft } = setup(draft);
    handlers.onReply?.();
    expect(editDraft).toHaveBeenCalledTimes(1);
    expect(reply).not.toHaveBeenCalled();
  });

  it('Shift+R, a and f do nothing, as their buttons are hidden', () => {
    const { handlers, replyAll, editDraft, handleForward } = setup(draft);
    handlers.onReplyAll?.();
    handlers.onForward?.();
    expect(replyAll).not.toHaveBeenCalled();
    expect(handleForward).not.toHaveBeenCalled();
    expect(editDraft).not.toHaveBeenCalled();
  });

  it('still replies to and forwards a message that is not a draft', () => {
    const { handlers, reply, replyAll, editDraft, handleForward } = setup(message);
    handlers.onReply?.();
    handlers.onReplyAll?.();
    handlers.onForward?.();
    expect(reply).toHaveBeenCalledTimes(1);
    expect(replyAll).toHaveBeenCalledTimes(1);
    expect(handleForward).toHaveBeenCalledTimes(1);
    expect(editDraft).not.toHaveBeenCalled();
  });
});
