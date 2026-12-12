/** @vitest-environment node */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { operatePoll, POLLS_COLLECTION, type MeetingPoll } from '../meeting-polls';
import { resetLocalStoreForTests } from '@/lib/shared-store/local';
import { getStore, setStoreForTests } from '@/lib/shared-store';
import { separateFakeStore } from '@/lib/admin/__tests__/shared-store-fake';

let dir: string;
const owner = 'a'.repeat(64);
const now = Date.now();
const input = { action: 'create', title: 'Council', zone: 'Europe/Berlin', minutes: 45,
  starts: [now + 7200000, now + 3600000], deadline: now + 600000, emails: ['a@example.org','b@example.org'] };
async function list() {
  return (await operatePoll(owner, {action:'list'}) as {polls: MeetingPoll[]}).polls;
}
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'meeting-polls-'));
  vi.stubEnv('ADMIN_STATE_DIR', dir);
  resetLocalStoreForTests();
});
afterEach(() => {
  setStoreForTests(null);
  resetLocalStoreForTests();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dir, {recursive:true, force:true});
});

it.each(['local','shared'])('keeps concurrent guest choices private and durable in %s storage', async mode => {
  if (mode === 'shared') setStoreForTests(separateFakeStore(dir));
  await operatePoll(owner, input);
  const [{id, guests}] = await list();
  const ballots = [['yes','prefer'],['no','yes']];
  await Promise.all(guests.map((g,i) => operatePoll(owner,{action:'vote', id, votes:ballots[i]}, g.key)));
  resetLocalStoreForTests();
  expect((await list())[0].guests.map(g => g.votes)).toEqual(ballots);
  const view = await operatePoll(owner, {action:'view',id}, guests[0].key);
  expect(view).toEqual({title:'Council', starts:[...input.starts].reverse(), zone:input.zone, minutes:45,
    deadline:input.deadline, votes:ballots[0], open:true});
  await expect(operatePoll('b'.repeat(64),{action:'close',id})).rejects.toMatchObject({status:404});
  await expect(operatePoll(owner,{action:'view',id},'wrong')).rejects.toMatchObject({status:404});
  await expect(operatePoll(owner,{action:'close',id},guests[0].key)).rejects.toMatchObject({status:409});
  await operatePoll(owner,{action:'close',id});
  await expect(operatePoll(owner,{action:'vote',id,votes:ballots[1]},guests[0].key)).rejects.toMatchObject({status:409});
  await operatePoll(owner,{action:'cancel',id});
  await expect(operatePoll(owner,{action:'view',id},guests[0].key)).rejects.toMatchObject({status:404});
  await operatePoll(owner,{action:'delete',id});
  expect(await list()).toEqual([]);
  expect(await getStore().collection('meeting-polls', POLLS_COLLECTION).get(owner)).toBeNull();
});

it('removes expired polls when the organizer returns and stops guest reads at the deadline', async () => {
  await operatePoll(owner,input);
  const [{id,guests}] = await list();
  const clock = vi.spyOn(Date,'now').mockReturnValue(input.deadline);
  await expect(operatePoll(owner,{action:'view',id},guests[0].key)).rejects.toMatchObject({status:409});
  clock.mockReturnValue(now+32*86400000);
  expect(await list()).toEqual([]);
  expect(await getStore().collection('meeting-polls', POLLS_COLLECTION).get(owner)).toBeNull();
});

it('rejects invalid proposals, malformed ballots and late votes', async () => {
  for (const change of [{starts:[now,now]}, {zone:'bad'}, {minutes:0}, {emails:['bad']}, {deadline:now}]) {
    await expect(operatePoll(owner,{...input,...change})).rejects.toMatchObject({status:400});
  }
  await operatePoll(owner,input);
  const [{id,guests}] = await list();
  await expect(operatePoll(owner,{action:'vote',id,votes:['yes']},guests[0].key)).rejects.toMatchObject({status:400});
  vi.spyOn(Date,'now').mockReturnValue(input.deadline);
  await expect(operatePoll(owner,{action:'vote',id,votes:['yes','no']},guests[0].key)).rejects.toMatchObject({status:409});
});
