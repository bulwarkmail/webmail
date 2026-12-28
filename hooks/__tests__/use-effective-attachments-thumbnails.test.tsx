import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import { addBodyMediaToAttachments } from '@/lib/jmap/body-media-attachments';
import { useSettingsStore } from '@/stores/settings-store';
import { decodedAttachmentParts, useEffectiveAttachments } from '../use-effective-attachments';

const part = (blobId: string, name: string, type: string) => ({ partId: blobId, blobId, name, type, size: 100 });
const email = { id: 'e1', attachments: [part('b1', 'photo.png', 'image/png'), part('b2', 'logo.svg', 'image/svg+xml'), part('b3', 'icon.svg', 'Image/SVG+XML; charset=utf-8')] } as unknown as Email;

const NONE: never[] = [];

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

it('lists a photo sent between text, which the body shows too, and not a picture the HTML refers to', () => {
  useSettingsStore.setState({ attachmentImagePreviewsEnabled: false, hideInlineImageAttachments: true } as never);
  const text = (partId: string, type: string) => ({ partId, blobId: partId, type, size: 1 });
  const listed = (parts: object[], value: string) => {
    const message = addBodyMediaToAttachments({ id: 'e2', textBody: parts, htmlBody: [...parts], attachments: [], bodyValues: { t: { value } } } as unknown as Email);
    return renderHook(() => useEffectiveAttachments({
      email: message, decrypted: NONE, decryptedHtml: null, tnefHtml: null, tnefText: null, tnefAttachments: NONE, embeddedAttachments: NONE,
      plainView: false, blobClient: null, blobAccountId: undefined,
    })).result.current.listedAttachments.map((att) => att.name);
  };
  const photo = { ...part('p', 'IMG_0012.jpeg', 'image/jpeg'), disposition: 'inline' };
  expect(listed([text('t', 'text/plain'), photo], 'Hello')).toEqual(['IMG_0012.jpeg']);
  expect(listed([text('t', 'text/html'), { ...photo, cid: '<logo@x>' }], '<img src="cid:logo@x">')).toEqual([]);
});

it("takes the body's copy of a placed photo as its thumbnail instead of asking for it again", async () => {
  useSettingsStore.setState({ attachmentImagePreviewsEnabled: true, hideInlineImageAttachments: true } as never);
  const parts = [{ partId: 't', blobId: 't', type: 'text/plain', size: 1 }, part('p', 'IMG.jpeg', 'image/jpeg')];
  const message = addBodyMediaToAttachments({ id: 'e3', textBody: parts, htmlBody: [...parts], attachments: [part('f', 'file.png', 'image/png')], bodyValues: { t: { value: 'Hi' } } } as unknown as Email);
  const fetchBlob = vi.fn(async () => new Blob(['x'], { type: 'image/png' }));
  const cidUrls = { 'body-part-p': 'blob:from-body' };
  const args = {
    email: message, cidUrls, decrypted: NONE, decryptedHtml: null, tnefHtml: null, tnefText: null, tnefAttachments: NONE, embeddedAttachments: NONE,
    plainView: false, blobClient: { fetchBlob }, blobAccountId: undefined,
  } as unknown as Parameters<typeof useEffectiveAttachments>[0];
  const { result } = renderHook(() => useEffectiveAttachments(args));
  await waitFor(() => expect(result.current.thumbUrls).toEqual({ p: 'blob:from-body', f: 'blob:photo' }));
  expect(fetchBlob).toHaveBeenCalledTimes(1);
});
