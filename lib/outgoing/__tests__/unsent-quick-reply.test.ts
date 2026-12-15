import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keepUnsentQuickReply, noticeExcerpt, saveUnsentQuickReply } from '../unsent-quick-reply';
import { registerQuickReplyBox, resetQuickReplyBoxes } from '@/lib/quick-reply-boxes';
import { useAuthStore } from '@/stores/auth-store';
import { toast } from '@/stores/toast-store';

const labels = { savedToDrafts: 'saved', copyInDrafts: 'copy in drafts', open: 'open', copy: 'copy', copied: 'copied', copyFailed: 'copy failed' };
const quota = { text: 'quota', mayHaveGone: false };
const noAnswer = { text: 'no answer', mayHaveGone: true };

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
    expect(await keepUnsentQuickReply({ key: 'k', text, reason: quota, save, labels })).toBe('none');
    expect(save).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('a box under the same message that holds other text keeps it, and the reply becomes a draft', async () => {
    const put = vi.fn();
    registerQuickReplyBox({ key: () => 'k', text: () => 'newer text', keep: put });
    const save = vi.fn().mockResolvedValue('d1');
    expect(await keepUnsentQuickReply({ key: 'k', text: 'older text', reason: quota, save, labels })).toBe('draft');
    expect(put).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledOnce();
  });

  it('nowhere to save (that login is gone): the notice offers the text to copy', async () => {
    const save = vi.fn().mockResolvedValue(null);
    expect(await keepUnsentQuickReply({ key: 'k', text: 'Count me in', reason: quota, save, labels })).toBe('copy');
    expect(toast.error).toHaveBeenCalledWith('quota', expect.objectContaining({ message: 'Count me in', action: expect.objectContaining({ label: 'copy' }) }));
  });
});

describe('the notice of a reply saved as a draft', () => {
  beforeEach(() => {
    useAuthStore.setState({ isAuthenticated: true } as never);
    vi.spyOn(toast, 'error').mockReturnValue('t' as never);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    useAuthStore.setState({ isAuthenticated: false } as never);
  });

  it('a send that surely did not go out: "Not sent. Saved to Drafts." with the reason', async () => {
    await saveUnsentQuickReply({ text: 'Count me in', reason: quota, save: async () => 'd1', openDraft: () => {}, labels });
    expect(toast.error).toHaveBeenCalledWith('saved', expect.objectContaining({ message: 'quota', action: expect.objectContaining({ label: 'open' }) }));
  });

  it('a send that got no answer may have gone out: the reason and "A copy is in Drafts.", never "Not sent"', async () => {
    await saveUnsentQuickReply({ text: 'Count me in', reason: noAnswer, save: async () => 'd1', openDraft: () => {}, labels });
    expect(toast.error).toHaveBeenCalledOnce();
    expect(toast.error).toHaveBeenCalledWith('no answer', expect.objectContaining({ message: 'copy in drafts', action: expect.objectContaining({ label: 'open' }) }));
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
