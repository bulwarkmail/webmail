import { beforeEach, expect, it, vi } from 'vitest';
import { useCalendarStore as store } from '../calendar-store';
import { getRegisteredAccountStore } from '@/lib/account-state-manager';
import { bumpStoreEpoch } from '@/lib/store-epoch';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Calendar } from '@/lib/jmap/types';

// The list looks into every calendar, and sign-in and the page each loaded it.

const answer = (...ids: string[]) => ({ calendars: ids.map((id) => ({ id, name: id }) as Calendar), failedAccountIds: [] });
let answers: Array<(list: ReturnType<typeof answer>) => void>;
const getAllCalendarsWithFailures = vi.fn();
const client = { getAllCalendarsWithFailures, getParticipantIdentities: vi.fn(async () => []) } as unknown as IJMAPClient;
const ids = () => store.getState().calendars.map((c) => c.id);

beforeEach(() => {
  bumpStoreEpoch();
  answers = [];
  getAllCalendarsWithFailures.mockReset().mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }));
  store.setState({ calendars: [], accountClients: null });
});

it('gives the calendar page the load of the sign-in', async () => {
  const both = [store.getState().fetchCalendars(client, { background: true, joinRunning: true }), store.getState().fetchCalendars(client, { joinRunning: true })];
  expect(getAllCalendarsWithFailures).toHaveBeenCalledTimes(1);
  answers[0](answer('home'));
  await Promise.all(both);
  expect(ids()).toEqual(['home']);
});

it('loads at once for a pushed change, whatever is still running', async () => {
  const both = [store.getState().fetchCalendars(client, { joinRunning: true }), store.getState().fetchCalendars(client)];
  expect(getAllCalendarsWithFailures).toHaveBeenCalledTimes(2);
  answers[1](answer('home', 'new'));
  answers[0](answer('home'));
  await Promise.all(both);
  expect(ids()).toEqual(['home', 'new']);
});

it('shares the load between sign-in and page, whichever comes first', async () => {
  const signedIn = { ...client, supportsCalendars: () => true } as unknown as IJMAPClient;
  getRegisteredAccountStore('calendar')!.initFeature!(signedIn, false);
  const page = store.getState().fetchCalendars(signedIn, { joinRunning: true });
  // The other way round too: the page was first.
  getRegisteredAccountStore('calendar')!.initFeature!(signedIn, false);
  expect(getAllCalendarsWithFailures).toHaveBeenCalledTimes(1);
  answers[0](answer('home'));
  await page;
});
