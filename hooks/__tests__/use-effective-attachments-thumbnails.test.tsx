import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import { useSettingsStore } from '@/stores/settings-store';
import { useEffectiveAttachments } from '../use-effective-attachments';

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
