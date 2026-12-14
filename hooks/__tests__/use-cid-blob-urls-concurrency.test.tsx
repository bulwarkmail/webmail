import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Attachment } from '@/lib/jmap/types';
import { useCidBlobUrls } from '../use-cid-blob-urls';

// Eight inline images against Stalwart's default of four parallel requests:
// all at once, half of them were refused and stayed blank. (#2071)
describe('inline images of one message', () => {
  it('download at most half the server\'s parallel requests at a time, and all arrive', async () => {
    let inFlight = 0;
    let most = 0;
    const fetchBlob = vi.fn(async () => {
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise(r => setTimeout(r, 5));
      inFlight--;
      return new Blob(['png'], { type: 'image/png' });
    });
    const client = { fetchBlob, getMaxConcurrentRequests: () => 4 } as unknown as IJMAPClient;
    const attachments = Array.from({ length: 8 }, (_, i) => ({
      partId: String(i), blobId: `b${i}`, name: `badge${i}.png`, type: 'image/png', size: 3, cid: `img${i}@x`, disposition: 'inline',
    })) as Attachment[];
    const { result } = renderHook(() => useCidBlobUrls(client, 'acc', 'm1', attachments));
    await waitFor(() => expect(Object.keys(result.current.urls)).toHaveLength(8));
    expect(fetchBlob).toHaveBeenCalledTimes(8);
    expect(most).toBe(2);
  });
});
