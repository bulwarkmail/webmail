import { render, fireEvent } from '@testing-library/react';
import { createPortal } from 'react-dom';
import { describe, it, expect, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';

// With a mouse attached to a touch screen, a tap mounted the hover actions
// under the finger and pressed one (Archive) instead of opening the message.

vi.mock('@/hooks/use-email-drag', () => ({ useEmailDrag: () => ({ dragHandlers: {}, isDragging: false }) }));
vi.mock('@/stores/auth-store', () => {
  const state = { identities: [], username: null, client: null, activeAccountId: null };
  const hook = (selector?: (s: typeof state) => unknown) => (selector ? selector(state) : state);
  hook.getState = () => state;
  hook.subscribe = () => () => {};
  return { useAuthStore: hook };
});
// A menu the buttons open: in the page's body, while React still bubbles its events to the row.
vi.mock('../email-hover-actions', () => ({
  measureInitialHoverPlacement: () => null,
  EmailHoverActions: () => (
    <div data-hover-strip="">
      <button data-testid="hover-action-archive" />
      {createPortal(<button data-testid="menu-item" />, document.body)}
    </div>
  ),
}));

const { ThreadListItem } = await import('../thread-list-item');
const { groupEmailsByThread } = await import('@/lib/thread-utils');

const mail = (id: string) => ({
  id, threadId: 't', mailboxIds: { inbox: true }, keywords: { $seen: true }, size: 1,
  receivedAt: '2026-01-15T10:00:00Z', subject: `Subject ${id}`,
  from: [{ name: `Sender ${id}`, email: `${id}@example.com` }],
}) as unknown as Email;

describe.each([['a message', ['a']], ['a conversation', ['a', 'b']]])('hover actions of %s under a finger', (_, ids) => {
  const setup = () => {
    const [thread] = groupEmailsByThread(ids.map(mail));
    const { container } = render(<ThreadListItem thread={thread} isExpanded={false} onToggleExpand={() => {}} onEmailSelect={() => {}} />);
    const text = [...container.querySelectorAll('*')].find((el) => el.children.length === 0 && el.textContent?.includes('Subject'))!;
    return { text, button: () => container.querySelector('[data-testid="hover-action-archive"]') };
  };

  it('stay away on a tap', () => {
    const { text, button } = setup();
    fireEvent.pointerOver(text, { pointerType: 'touch' });
    expect(button()).toBeNull();
  });

  it('stay away when the tap focuses a control in the row', () => {
    const { text, button } = setup();
    const control = text.closest('[data-menu-row]')!.querySelector<HTMLElement>('button, [tabindex]')!;
    const matches = vi.spyOn(control, 'matches').mockReturnValue(false); // :focus-visible, which a tap doesn't set
    fireEvent.pointerOver(control, { pointerType: 'touch' });
    fireEvent.focus(control);
    expect(button()).toBeNull();
    matches.mockReturnValue(true);
    fireEvent.focus(control);
    expect(button()).not.toBeNull();
  });

  it('go when a finger taps a row the mouse was on before, and come back with the mouse', () => {
    const { text, button } = setup();
    fireEvent.pointerOver(text, { pointerType: 'mouse' });
    expect(button()).not.toBeNull();
    fireEvent.pointerOver(text, { pointerType: 'touch' });
    expect(button()).toBeNull();
    fireEvent.pointerOver(text, { pointerType: 'mouse' });
    expect(button()).not.toBeNull();
  });

  it('stay when the finger presses one of them, or an entry of a menu they opened', () => {
    const { text, button } = setup();
    fireEvent.pointerOver(text, { pointerType: 'mouse' });
    fireEvent.pointerOver(button()!, { pointerType: 'touch' });
    expect(button()).not.toBeNull();
    fireEvent.pointerOver(document.querySelector('[data-testid="menu-item"]')!, { pointerType: 'touch' });
    expect(button()).not.toBeNull();
  });
});
