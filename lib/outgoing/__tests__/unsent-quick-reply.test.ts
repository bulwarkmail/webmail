import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keepUnsentQuickReply, noticeExcerpt } from '../unsent-quick-reply';
import { registerQuickReplyBox, resetQuickReplyBoxes } from '@/lib/quick-reply-boxes';
import { useAuthStore } from '@/stores/auth-store';
import { toast } from '@/stores/toast-store';

const labels = { savedToDrafts: 'saved', open: 'open', copy: 'copy', copied: 'copied', copyFailed: 'copy failed' };

describe('a quick reply that did not go out', () => {
  beforeEach(() => {
    useAuthStore.setState({ isAuthenticated: true } as never);
    vi.spyOn(toast, 'error').mockReturnValue('t' as never);
  });
  afterEach(() => {
    resetQuickReplyBoxes();
    vi.restoreAllMocks();
    useAuthStore.setState({ isAuthenticated: false } as never);
  });

  it.each(['', '   ', ' \n\t '])('an empty or blank text (%j) never becomes a draft and shows nothing', async (text) => {
    const save = vi.fn().mockResolvedValue('d1');
    expect(await keepUnsentQuickReply({ key: 'k', text, reason: 'quota', save, labels })).toBe('none');
    expect(save).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('a box under the same message that holds other text keeps it, and the reply becomes a draft', async () => {
    const put = vi.fn();
    registerQuickReplyBox({ key: () => 'k', text: () => 'newer text', put });
    const save = vi.fn().mockResolvedValue('d1');
    expect(await keepUnsentQuickReply({ key: 'k', text: 'older text', reason: 'quota', save, labels })).toBe('draft');
    expect(put).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledOnce();
  });

  it('nowhere to save (that login is gone): the notice offers the text to copy', async () => {
    const save = vi.fn().mockResolvedValue(null);
    expect(await keepUnsentQuickReply({ key: 'k', text: 'Count me in', reason: 'quota', save, labels })).toBe('copy');
    expect(toast.error).toHaveBeenCalledWith('quota', expect.objectContaining({ message: 'Count me in', action: expect.objectContaining({ label: 'copy' }) }));
  });
});

describe('the start of a text for a notice', () => {
  it('cuts by characters, not code units, so no emoji is split', () => {
    const text = '😀'.repeat(250);
    const excerpt = noticeExcerpt(text);
    expect(Array.from(excerpt)).toHaveLength(201);
    expect(excerpt.endsWith('😀…')).toBe(true);
  });

  it('leaves a short text as it is', () => {
    expect(noticeExcerpt('Count me in')).toBe('Count me in');
  });
});
