// An unfolded conversation message is marked read after the mark-as-read
// delay. The reader marks a message once: when the user marks it unread
// again while it is open, it stays unread. A conversation message was
// marked read again straight away.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { Email } from '@/lib/jmap/types';

const { useMarkReadWhenShown } = await import('@/hooks/use-mark-read-when-shown');
const { useSettingsStore } = await import('@/stores/settings-store');

const message = (seen: boolean) => ({ id: 'e1', keywords: seen ? { $seen: true } : {} }) as unknown as Email;
const originalDelay = useSettingsStore.getState().markAsReadDelay;
beforeEach(() => useSettingsStore.setState({ markAsReadDelay: 0 }));
afterEach(() => useSettingsStore.setState({ markAsReadDelay: originalDelay }));

describe('marking a shown message read', () => {
  it('leaves a message the user marked unread again unread', () => {
    const onMarkAsRead = vi.fn();
    const { rerender } = renderHook(({ email }) => useMarkReadWhenShown(email, true, onMarkAsRead), { initialProps: { email: message(false) } });
    expect(onMarkAsRead).toHaveBeenCalledTimes(1);
    expect(onMarkAsRead).toHaveBeenCalledWith('e1', true, { automatic: true });
    rerender({ email: message(true) });
    // The user marks it unread while it is still shown.
    rerender({ email: message(false) });
    expect(onMarkAsRead).toHaveBeenCalledTimes(1);
  });

  it('marks nothing while the message is folded', () => {
    const onMarkAsRead = vi.fn();
    renderHook(() => useMarkReadWhenShown(message(false), false, onMarkAsRead));
    expect(onMarkAsRead).not.toHaveBeenCalled();
  });
});
