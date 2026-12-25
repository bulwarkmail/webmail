import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import { useSettingsStore } from '@/stores/settings-store';
import { decodedAttachmentParts, useEffectiveAttachments } from '../use-effective-attachments';

const part = (blobId: string, name: string, type: string) => ({ partId: blobId, blobId, name, type, size: 100 });
const email = { id: 'e1', attachments: [part('b1', 'photo.png', 'image/png'), part('b2', 'logo.svg', 'image/svg+xml'), part('b3', 'icon.svg', 'Image/SVG+XML; charset=utf-8')] } as unknown as Email;

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:photo');
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => vi.restoreAllMocks());

it('fetches a thumbnail for a photo, and leaves an SVG its file icon', async () => {
  useSettingsStore.setState({ attachmentImagePreviewsEnabled: true } as never);
  const fetchBlob = vi.fn(async (_id: string) => new Blob(['x'], { type: 'image/png' }));
  const args = {
    email, decrypted: [], decryptedHtml: null, tnefHtml: null, tnefText: null, tnefAttachments: [], embeddedAttachments: [], plainView: false,
    blobClient: { fetchBlob }, blobAccountId: undefined,
  } as unknown as Parameters<typeof useEffectiveAttachments>[0];
  const { result } = renderHook(() => useEffectiveAttachments(args));
  await waitFor(() => expect(Object.values(result.current.thumbUrls)).toEqual(['blob:photo']));
  expect(fetchBlob.mock.calls.map(([id]) => id)).toEqual(['b1']);
  expect(result.current.listedAttachments).toHaveLength(3);
});

it("lists an attached message's files that carry a Content-ID, not its inline pictures", () => {
  const decoded = (filename: string, mimeType: string, disposition: string | null, contentId: string) =>
    ({ filename, mimeType, disposition, contentId, content: new Uint8Array([1, 2, 3]) });
  const parts = decodedAttachmentParts([], [
    decoded('logo.png', 'image/png', 'inline', '<logo>'),
    decoded('sloppy.png', 'image/png', null, '<sloppy>'),
    decoded('logo.png', 'image/png', 'attachment', '<logo>'),
    decoded('invoice.pdf', 'application/pdf', 'attachment', '<f_m1abc>'),
  ] as unknown as Parameters<typeof decodedAttachmentParts>[1]);
  expect(parts.map((entry) => entry.name)).toEqual(['invoice.pdf']);
});
