import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AVAILABILITY_TTL_MS,
  RATE_LIMIT_BACKOFF_MS,
  availabilityWindow,
  emptyMeansFree,
  lookUpAvailability,
  refusesAllLookups,
  setServerRefusesHiddenFreeBusy,
} from '../jmap/free-busy';
import type { IJMAPClient } from '../jmap/client-interface';
import type { PrincipalAvailability } from '../jmap/types';
import { getAvailabilities } from '../jmap/core/principals';
import type { JmapTransport } from '../jmap/core/transport';

const BUSY: PrincipalAvailability = { periods: [{ utcStart: '2026-09-01T10:30:00Z', utcEnd: '2026-09-01T11:30:00Z', busyStatus: 'confirmed' }] };
const EMPTY: PrincipalAvailability = { periods: [] };

// A client whose getPrincipalsAvailability answers every principal with
// `answer(id)`, as one batched request would.
function makeClient(answer: (id: string) => PrincipalAvailability = () => BUSY) {
  const getPrincipalsAvailability = vi.fn(async (ids: string[]) =>
    Object.fromEntries(ids.map((id) => [id, answer(id)])) as Record<string, PrincipalAvailability>);
  return { client: { getPrincipalsAvailability } as unknown as IJMAPClient, getPrincipalsAvailability };
}

const at = (time: string) => new Date(`2026-09-01T${time}`);

describe('availabilityWindow', () => {
  it('covers the local days the event touches', () => {
    const { start, end } = availabilityWindow(at('10:00:00'), at('11:00:00'));
    expect(start).toEqual(new Date(2026, 8, 1));
    expect(end).toEqual(new Date(2026, 8, 2));
  });

  it('ends at the midnight an event ends on, and spans several days', () => {
    expect(availabilityWindow(new Date(2026, 8, 1, 22), new Date(2026, 8, 2)).end).toEqual(new Date(2026, 8, 2));
    const { start, end } = availabilityWindow(new Date(2026, 8, 1, 22), new Date(2026, 8, 3, 1));
    expect(start).toEqual(new Date(2026, 8, 1));
    expect(end).toEqual(new Date(2026, 8, 4));
  });
});

describe('lookUpAvailability', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 8, 1, 9));
  });

  afterEach(() => {
    setServerRefusesHiddenFreeBusy(undefined);
    vi.useRealTimers();
  });

  it('asks for every principal in one call over the whole day', async () => {
    const { client, getPrincipalsAvailability } = makeClient((id) => (id === 'anna' ? BUSY : EMPTY));

    const answers = await lookUpAvailability(client, ['anna', 'bob', 'anna'], at('10:00:00'), at('11:00:00'));

    expect(answers).toEqual({ anna: BUSY, bob: EMPTY });
    expect(getPrincipalsAvailability).toHaveBeenCalledTimes(1);
    const days = availabilityWindow(at('10:00:00'), at('11:00:00'));
    expect(getPrincipalsAvailability).toHaveBeenCalledWith(['anna', 'bob'], days.start, days.end);
  });

  it('answers another time on the same day from the cache until it is stale', async () => {
    const { client, getPrincipalsAvailability } = makeClient();

    await lookUpAvailability(client, ['anna'], at('10:00:00'), at('11:00:00'));
    expect(await lookUpAvailability(client, ['anna'], at('14:00:00'), at('15:00:00'))).toEqual({ anna: BUSY });
    expect(getPrincipalsAvailability).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.now() + AVAILABILITY_TTL_MS);
    await lookUpAvailability(client, ['anna'], at('14:00:00'), at('15:00:00'));
    expect(getPrincipalsAvailability).toHaveBeenCalledTimes(2);
  });

  it('asks only for the principals it has no answer for', async () => {
    const { client, getPrincipalsAvailability } = makeClient();

    await lookUpAvailability(client, ['anna'], at('10:00:00'), at('11:00:00'));
    await lookUpAvailability(client, ['anna', 'bob'], at('10:00:00'), at('11:00:00'));

    expect(getPrincipalsAvailability).toHaveBeenCalledTimes(2);
    expect(getPrincipalsAvailability.mock.calls[1][0]).toEqual(['bob']);
  });

  it('shares a lookup that is already on its way', async () => {
    const { client, getPrincipalsAvailability } = makeClient();

    const [first, second] = await Promise.all([
      lookUpAvailability(client, ['anna', 'bob'], at('10:00:00'), at('11:00:00')),
      lookUpAvailability(client, ['bob'], at('10:30:00'), at('11:00:00')),
    ]);

    expect(getPrincipalsAvailability).toHaveBeenCalledTimes(1);
    expect(first.bob).toEqual(BUSY);
    expect(second.bob).toEqual(BUSY);
  });

  it('stops asking for a minute after Stalwart 1.0 answers rateLimit', async () => {
    let limited = true;
    const { client, getPrincipalsAvailability } = makeClient(() => (limited ? { error: 'rateLimit' } : BUSY));

    expect(await lookUpAvailability(client, ['anna'], at('10:00:00'), at('11:00:00'))).toEqual({ anna: { error: 'rateLimit' } });
    limited = false;

    vi.setSystemTime(Date.now() + RATE_LIMIT_BACKOFF_MS - 1);
    expect(await lookUpAvailability(client, ['anna', 'bob'], at('10:00:00'), at('11:00:00'))).toEqual({
      anna: { error: 'rateLimit' },
      bob: { error: 'rateLimit' },
    });
    expect(getPrincipalsAvailability).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.now() + 1);
    expect(await lookUpAvailability(client, ['anna'], at('10:00:00'), at('11:00:00'))).toEqual({ anna: BUSY });
    expect(getPrincipalsAvailability).toHaveBeenCalledTimes(2);
  });

  it('keeps no refusals: forbidden and a failed request are asked again next time', async () => {
    const { client, getPrincipalsAvailability } = makeClient(() => ({ error: 'forbidden' }));

    expect(await lookUpAvailability(client, ['anna'], at('10:00:00'), at('11:00:00'))).toEqual({ anna: { error: 'forbidden' } });
    getPrincipalsAvailability.mockRejectedValueOnce(new Error('Request failed: 500 - Internal Server Error'));
    expect(await lookUpAvailability(client, ['anna'], at('10:00:00'), at('11:00:00'))).toEqual({ anna: { error: 'serverUnavailable' } });
    await lookUpAvailability(client, ['anna'], at('10:00:00'), at('11:00:00'));

    expect(getPrincipalsAvailability).toHaveBeenCalledTimes(3);
  });

  it('does not treat an empty answer as free once anyone is refused, even with STALWART_VERSION >= 1.3.2 (#2218)', async () => {
    const { client } = makeClient((id) => (id === 'carol' ? { error: 'forbidden' } : EMPTY));

    await lookUpAvailability(client, ['anna'], at('10:00:00'), at('11:00:00'));
    expect(emptyMeansFree(client)).toBe(false);
    await lookUpAvailability(client, ['carol'], at('10:00:00'), at('11:00:00'));
    expect(emptyMeansFree(client)).toBe(false);

    setServerRefusesHiddenFreeBusy(true);
    expect(emptyMeansFree(client)).toBe(false);
    expect(emptyMeansFree(makeClient().client)).toBe(true);
  });

  it('takes an empty answer for free when the configured version refuses hidden free/busy and nobody was refused (#2218)', () => {
    const { client } = makeClient();
    setServerRefusesHiddenFreeBusy(true);
    expect(emptyMeansFree(client)).toBe(true);
    setServerRefusesHiddenFreeBusy(undefined);
    expect(emptyMeansFree(client)).toBe(false);
  });

  it('asks for the user\'s own free/busy to tell one refused person from a server that refuses everyone (#2218)', async () => {
    const window = [at('10:00:00'), at('11:00:00')] as const;
    const one = makeClient((id) => (id === 'carol' ? { error: 'forbidden' } : EMPTY));
    const oneAnswers = await lookUpAvailability(one.client, ['carol'], ...window);
    expect(await refusesAllLookups(one.client, oneAnswers, 'me', ...window)).toBe(false);

    const all = makeClient(() => ({ error: 'forbidden' }));
    const allAnswers = await lookUpAvailability(all.client, ['carol'], ...window);
    expect(await refusesAllLookups(all.client, allAnswers, 'me', ...window)).toBe(true);
  });

  it('treats a refused organiser lookup as unavailable even when another attendee answered (#2218)', async () => {
    const window = [at('10:00:00'), at('11:00:00')] as const;
    const { client } = makeClient((id) => (id === 'me' ? { error: 'forbidden' } : BUSY));
    const answers = await lookUpAvailability(client, ['me', 'bob'], ...window);
    expect(await refusesAllLookups(client, answers, 'me', ...window)).toBe(true);
  });

  it('rejects a Principal/getAvailability response missing or null list instead of treating it as empty (#2218)', async () => {
    const transport = {
      limits: () => ({ maxObjectsInGet: 500, maxObjectsInSet: 500, maxCallsInRequest: 16, maxSizeUpload: 50_000_000, maxConcurrentRequests: 4 }),
      request: async () => ({
        methodResponses: [
          ['Principal/getAvailability', { accountId: 'me' }, '0'],
          ['Principal/getAvailability', { accountId: 'me', list: null }, '1'],
          ['Principal/getAvailability', { accountId: 'me', list: [] }, '2'],
        ],
      }),
    } as unknown as JmapTransport;
    const res = await getAvailabilities(transport, 'me', ['missing', 'nulled', 'ok'], at('10:00:00'), at('11:00:00'));
    expect(res).toEqual({
      missing: { error: 'serverFail' },
      nulled: { error: 'serverFail' },
      ok: { periods: [] },
    });
  });

  it('keeps caches apart per client', async () => {
    const one = makeClient();
    const two = makeClient();

    await lookUpAvailability(one.client, ['anna'], at('10:00:00'), at('11:00:00'));
    await lookUpAvailability(two.client, ['anna'], at('10:00:00'), at('11:00:00'));

    expect(one.getPrincipalsAvailability).toHaveBeenCalledTimes(1);
    expect(two.getPrincipalsAvailability).toHaveBeenCalledTimes(1);
  });
});
