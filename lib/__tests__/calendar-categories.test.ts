import { describe, it, expect, vi } from 'vitest';
import { loadAccountCategories } from '../calendar-categories';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

// #1820: the editor offered only the categories of the events in view, not
// those the account's other events have.

const clientWith = (getCalendarEventKeywords?: IJMAPClient['getCalendarEventKeywords']) =>
  ({ getCalendarEventKeywords }) as unknown as IJMAPClient;

describe('loadAccountCategories', () => {
  it('asks the server once per account', async () => {
    const list = vi.fn().mockResolvedValue(['Privat', 'Arbeit']);
    const client = clientWith(list);

    expect(await loadAccountCategories(client, 'a')).toEqual(['Privat', 'Arbeit']);
    expect(await loadAccountCategories(client, 'a')).toEqual(['Privat', 'Arbeit']);
    await loadAccountCategories(client, 'b');

    expect(list.mock.calls).toEqual([['a'], ['b']]);
  });

  it('gives nothing when the server fails, and asks again next time', async () => {
    const list = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue(['Privat']);
    const client = clientWith(list);

    expect(await loadAccountCategories(client, 'a')).toEqual([]);
    expect(await loadAccountCategories(client, 'a')).toEqual(['Privat']);
  });

  it('gives nothing for a client that cannot list them', async () => {
    expect(await loadAccountCategories(clientWith(), 'a')).toEqual([]);
  });
});
