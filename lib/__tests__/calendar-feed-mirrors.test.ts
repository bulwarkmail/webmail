import { describe, expect, it, vi } from 'vitest';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import {
  FEED_MIRRORS_METADATA_KEY,
  mergeFeedMirrorIds,
  parseFeedMirrorIds,
  publishFeedMirrorIds,
} from '../calendar-feed-mirrors';

describe('calendar feed mirror metadata', () => {
  it('parses ids from object or array shapes and ignores invalid values', () => {
    expect(parseFeedMirrorIds({ ids: ['cal-2', ' cal-1 ', '', 42, 'cal-2'] })).toEqual(['cal-1', 'cal-2']);
    expect(parseFeedMirrorIds(['b', 'a'])).toEqual(['a', 'b']);
    expect(parseFeedMirrorIds(null)).toEqual([]);
  });

  it('merges owned ids and drops removed ones', () => {
    expect(mergeFeedMirrorIds(['a', 'b'], ['b', 'c'], ['a'])).toEqual(['b', 'c']);
  });

  it('skips publishing when private metadata is unsupported', async () => {
    const updateBulwarkMetadata = vi.fn();
    const client = {
      advertisesPrivateBulwarkMetadata: () => false,
      getBulwarkMetadata: vi.fn(),
      updateBulwarkMetadata,
    } as unknown as IJMAPClient;
    await publishFeedMirrorIds(client, 'acc-1', ['cal-1']);
    expect(updateBulwarkMetadata).not.toHaveBeenCalled();
  });

  it('patches private metadata only when the merged list changes', async () => {
    const getBulwarkMetadata = vi.fn()
      .mockResolvedValueOnce({ [FEED_MIRRORS_METADATA_KEY]: { ids: ['cal-1'] } })
      .mockResolvedValueOnce({ [FEED_MIRRORS_METADATA_KEY]: { ids: ['cal-1', 'cal-2'] } });
    const updateBulwarkMetadata = vi.fn().mockResolvedValue({ newState: 's2' });
    const client = {
      advertisesPrivateBulwarkMetadata: () => true,
      getBulwarkMetadata,
      updateBulwarkMetadata,
    } as unknown as IJMAPClient;

    await publishFeedMirrorIds(client, 'acc-1', ['cal-2']);
    expect(updateBulwarkMetadata).toHaveBeenCalledWith(
      'acc-1',
      [{ key: FEED_MIRRORS_METADATA_KEY, value: { ids: ['cal-1', 'cal-2'] } }],
      { private: true },
    );

    await publishFeedMirrorIds(client, 'acc-1', ['cal-1', 'cal-2']);
    expect(updateBulwarkMetadata).toHaveBeenCalledTimes(1);
  });
});
