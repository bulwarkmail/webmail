import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import type { EffectiveAttachment } from '@/hooks/use-effective-attachments';
import { emailHooks } from '@/lib/plugin-hooks';
import { useAttachmentActions } from '../use-attachment-actions';

// The reader stays mounted from message to message. "Download all" started
// on one message showed the next message's button as busy until the first
// zip was done.

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('@/stores/toast-store', () => ({ toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn() } }));

const email = (id: string) => ({ id, subject: id, receivedAt: '2026-12-01T10:00:00Z' }) as unknown as Email;
const attachment = { blobId: 'b1', name: 'a.pdf', type: 'application/pdf', size: 10 } as unknown as EffectiveAttachment;

describe('Download all', () => {
  it('shows busy on the message it was started on only', async () => {
    let release: () => void = () => {};
    const blobClient = { fetchBlob: vi.fn(() => new Promise<Blob>((resolve) => { release = () => resolve(new Blob(['x'])); })) };
    const { result, rerender } = renderHook(({ shown }) => useAttachmentActions({
      email: shown, attachments: [attachment], blobClient: blobClient as never, blobAccountId: 'acc', downloadsOff: false,
    } as never), { initialProps: { shown: email('first') } });

    act(() => { void result.current.downloadAll(); });
    await vi.waitFor(() => expect(blobClient.fetchBlob).toHaveBeenCalled());
    expect(result.current.downloadingAll).toBe(true);

    rerender({ shown: email('second') });
    expect(result.current.downloadingAll).toBe(false);

    rerender({ shown: email('first') });
    expect(result.current.downloadingAll).toBe(true);
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 20)); });
  });
});

describe('Download all on two messages at once', () => {
  it('keeps the first message busy until its own zip is done', async () => {
    const releases = new Map<string, () => void>();
    const blobClient = {
      fetchBlob: vi.fn((blobId: string) => new Promise<Blob>((resolve) => { releases.set(blobId, () => resolve(new Blob(['x']))); })),
    };
    const forMessage = (id: string) => ({ ...attachment, blobId: `blob-${id}` }) as EffectiveAttachment;
    const { result, rerender } = renderHook(({ shown }) => useAttachmentActions({
      email: shown, attachments: [forMessage(shown.id)], blobClient: blobClient as never, blobAccountId: 'acc', downloadsOff: false,
    } as never), { initialProps: { shown: email('first') } });

    act(() => { void result.current.downloadAll(); });
    await vi.waitFor(() => expect(releases.has('blob-first')).toBe(true));
    rerender({ shown: email('second') });
    act(() => { void result.current.downloadAll(); });
    await vi.waitFor(() => expect(releases.has('blob-second')).toBe(true));
    // Zipping takes as long as the machine lets it: wait for the flag, not for 20 ms.
    act(() => { releases.get('blob-second')!(); });
    await vi.waitFor(() => expect(result.current.downloadingAll).toBe(false));

    rerender({ shown: email('first') });
    expect(result.current.downloadingAll).toBe(true);
    act(() => { releases.get('blob-first')!(); });
    await vi.waitFor(() => expect(result.current.downloadingAll).toBe(false));
  });
});

describe('Opening an attachment', () => {
  it('tells plugins of a download only when the host downloaded it', async () => {
    const told = vi.fn();
    const off = emailHooks.onAttachmentDownload.register('test', told);
    const onDownloadAttachment = vi.fn(async () => false);
    const { result } = renderHook(() => useAttachmentActions({
      email: email('first'), attachments: [attachment], downloadsOff: false, onDownloadAttachment, showInApp: vi.fn(),
    } as never));

    await act(() => result.current.open(attachment));
    expect(onDownloadAttachment).toHaveBeenCalledTimes(1);
    expect(told).not.toHaveBeenCalled();

    onDownloadAttachment.mockResolvedValue(true);
    await act(() => result.current.open(attachment));
    await vi.waitFor(() => expect(told).toHaveBeenCalledTimes(1));
    off.dispose();
  });
});
