/** @vitest-environment node */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { operateBooking } from '../booking-pages';
import { resetLocalStoreForTests } from '@/lib/shared-store/local';
import { setStoreForTests } from '@/lib/shared-store';
import { separateFakeStore } from '@/lib/admin/__tests__/shared-store-fake';

let dir:string;
const owner = 'a'.repeat(64);
const now = Date.now();
const start = now + 86400000;
const later = start + 3600000;
const input = { action:'publish', title:'Office hours', location:'Room 4', minutes:30, buffer:5, notice:60,
  advance:7, zone:'UTC', starts:[start,start+35*60000,later,start+10*86400000] };
const call = (action:string, fields = {}, key?:string) => operateBooking(owner,{action,...fields},key,'v1');
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(),'booking-'));
  vi.stubEnv('ADMIN_STATE_DIR',dir);
  resetLocalStoreForTests();
});
afterEach(() => {
  setStoreForTests(null);
  resetLocalStoreForTests();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dir,{recursive:true,force:true});
});

it.each(['local','shared'])('serializes competing requests across pages and resets unavailable windows in %s',async mode => {
  if (mode === 'shared') setStoreForTests(separateFakeStore(dir));
  await call('publish',input);
  const result = await call('publish',input);
  if (!result.pages) throw new Error();
  const keys = result.pages.map(p=>p.key);
  const race = await Promise.allSettled(keys.map(key=>call('request',{start,email:'jo@example.org'},key)));
  expect(race.filter(row => row.status === 'fulfilled')).toHaveLength(1);
  expect(race.find(row => row.status === 'rejected')).toMatchObject({reason:{status:409}});
  const win = race.findIndex(row=>row.status === 'fulfilled');
  const key = keys[win];
  const winner = race[win];
  if (winner.status !== 'fulfilled' || !('id' in winner.value)) throw new Error();
  const id = winner.value.id;
  resetLocalStoreForTests();
  expect(await call('view',{},keys[1-win])).toEqual({title:input.title,zone:'UTC',location:'Room 4',minutes:30,starts:[later]});
  await expect(call('view',{id},keys[1-win])).rejects.toMatchObject({status:410});
  await call('move',{start:later,id},key);
  await expect(call('approve',{page:key,id,start})).rejects.toMatchObject({status:409});
  await call('approve',{page:key,id,start:later});
  expect(await call('view',{id},key)).toMatchObject({status:'approved',start:later});
  await expect(call('withdraw',{id},key)).rejects.toMatchObject({status:409});
  await call('remove',{page:key,id,start:later});
  await call('pause',{page:key});
  await expect(call('view',{},key)).rejects.toMatchObject({status:404});
  await call('delete',{page:key});
  await expect(call('view',{},key)).rejects.toMatchObject({status:404});
});

it('suspends unattended pages until the organizer checks in',async () => {
  const future = now + 40 * 86400000;
  const published = await call('publish',{...input,starts:[future],advance:90});
  if (!published.pages) throw new Error();
  const key = published.pages[0].key;
  vi.spyOn(Date,'now').mockReturnValue(now+31*86400000);
  await expect(call('view',{},key)).rejects.toMatchObject({status:404});
  await expect(call('request',{start:future,email:'guest@example.org'},key)).rejects.toMatchObject({status:409});
  await call('list');
  expect(await call('view',{},key)).toMatchObject({starts:[future]});
});

it('rejects invalid windows and does not let a guest manage a page',async () => {
  await expect(call('publish',{...input,starts:[now]})).rejects.toMatchObject({status:400});
  const result = await call('publish',input);
  if (!result.pages) throw new Error();
  const key = result.pages[0].key;
  await expect(call('pause',{page:key},key)).rejects.toMatchObject({status:404});
  await expect(call('request',{start,email:'bad'},key)).rejects.toMatchObject({status:400});
  await expect(operateBooking(owner,{action:'view'},key,'v2')).rejects.toMatchObject({status:404});
  const receipt = await call('request',{start,email:'jo@example.org'},key);
  await call('withdraw',receipt,key);
  expect(await call('view',{},key)).toMatchObject({starts:input.starts.slice(0,3)});
});

it('answers a request for an address that has one open like any other',async () => {
  const published = await call('publish',{...input,starts:[start,later,later+3600000]});
  if (!published.pages) throw new Error();
  const key = published.pages[0].key;
  const first = await call('request',{start,email:'jo@example.org'},key);
  const again = await call('request',{start:later,email:'Jo@example.org'},key);
  const other = await call('request',{start:later+3600000,email:'sam@example.org'},key);
  for (const answer of [first,again,other]) expect(answer).toEqual({id:expect.stringMatching(/^[a-f0-9]{48}$/)});
  const { pages } = await call('list');
  expect(pages?.[0].requests.map(r => r.email)).toEqual(['jo@example.org','Jo@example.org','sam@example.org']);
});

it('takes no more than twenty requests nobody has answered, and others once the organizer has',async () => {
  const starts = Array.from({length:30},(_,i) => start + i*40*60000);
  const published = await call('publish',{...input,starts});
  if (!published.pages) throw new Error();
  const key = published.pages[0].key;
  const receipts = [];
  for (let i = 0; i < 20; i++) receipts.push(await call('request',{start:starts[i],email:`p${i}@example.org`},key));
  await expect(call('request',{start:starts[20],email:'late@example.org'},key)).rejects.toMatchObject({status:429});
  expect((await call('view',{},key) as {starts:number[]}).starts).toHaveLength(10);
  await call('move',{...receipts[0],start:starts[21]},key);
  await call('approve',{page:key,...receipts[1],start:starts[1]});
  await expect(call('request',{start:starts[20],email:'late@example.org'},key)).resolves.toMatchObject({id:expect.any(String)});
});
