/** @vitest-environment node */
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { POST as book } from '../../booking-pages/route';
import { POST } from '../route';
import { resetLocalStoreForTests } from '@/lib/shared-store/local';

const mocks = vi.hoisted(() => ({ credentials: vi.fn(), subject: vi.fn(), policy: vi.fn(), admin: {} as Record<string, boolean> }));
const envOf = { meetingPollsEnabled: 'MEETING_POLLS_ENABLED', bookingPagesEnabled: 'BOOKING_PAGES_ENABLED' } as Record<string, string>;
vi.mock('@/lib/stalwart/credentials', () => ({ getStalwartCredentials: mocks.credentials }));
vi.mock('@/lib/admin/server-device-policy', () => ({ strictDeviceSubject: mocks.subject }));
vi.mock('@/lib/admin/session', () => ({ getClientIP: () => '192.0.2.1' }));
vi.mock('@/lib/admin/config-manager', () => ({ configManager: { ensureLoaded: async () => {}, getPolicy: mocks.policy,
  get: (key: string) => mocks.admin[key] ?? process.env[envOf[key]] === 'true' } }));
const creds = { serverUrl:'https://mail.example.org', username:'jo@example.org', accountName:'jo@example.org', sessionName:'jo@example.org', authHeader:'Bearer t', trusted:true, slot:1 };
const send = (body:object, slot='1') => POST(new NextRequest('https://web.example.org/api/meeting-polls',{
  method:'POST', headers:{ 'X-JMAP-Cookie-Slot':slot }, body:JSON.stringify(body),
}));
let dir:string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(),'poll-api-'));
  vi.stubEnv('ADMIN_STATE_DIR',dir);
  vi.stubEnv('MEETING_POLLS_ENABLED','true');
  resetLocalStoreForTests();
  mocks.credentials.mockResolvedValue(creds);
  mocks.subject.mockResolvedValue({email:creds.accountName, groups:[]});
  mocks.policy.mockReturnValue({});
});
afterEach(() => {
  vi.unstubAllEnvs();
  mocks.admin = {};
  resetLocalStoreForTests();
  rmSync(dir,{recursive:true,force:true});
});

it('keeps booking pages separately gated and does not publish guest data',async () => {
  const request = (body:object) => book(new NextRequest('https://web.example.org/api/booking-pages',{
    method:'POST', headers:{ 'X-JMAP-Cookie-Slot':'1' }, body:JSON.stringify(body),
  }));
  vi.stubEnv('BOOKING_PAGES_ENABLED','false');
  expect((await request({action:'list'})).status).toBe(404);
  vi.stubEnv('BOOKING_PAGES_ENABLED','true');
  const start = Date.now()+86400000;
  const published = await request({action:'publish',title:'Review',zone:'UTC',minutes:30,starts:[start],
    location:'Office',buffer:5,notice:60,advance:5});
  expect(published.status).toBe(200);
  const {owner,pages:[{key}]} = await published.json();
  mocks.credentials.mockResolvedValue(null);
  const result = await request({owner,key,action:'request',start,email:'jo@example.org'});
  expect(result.status).toBe(200);
  const {id} = await result.json();
  expect(id).toMatch(/^[a-f0-9]{48}$/);
  expect(await (await request({owner,key,action:'view'})).json()).toEqual({
    title:'Review',zone:'UTC',minutes:30,location:'Office',starts:[],
  });
  expect((await request({owner,key,id,start,action:'approve'})).status).toBe(404);
});

it('requires a verified account on the requested slot with calendar access',async () => {
  const list = {action:'list'};
  expect((await send(list,'0')).status).toBe(403);
  mocks.subject.mockResolvedValueOnce(null);
  expect((await send(list)).status).toBe(503);
  mocks.policy.mockReturnValueOnce({features:{calendarEnabled:false}});
  expect((await send(list)).status).toBe(403);
  vi.stubEnv('MEETING_POLLS_ENABLED','false');
  expect((await send(list)).status).toBe(404);
});

it('follows the switch in the admin dashboard',async () => {
  vi.stubEnv('MEETING_POLLS_ENABLED','');
  expect((await send({action:'list'})).status).toBe(404);
  mocks.admin.meetingPollsEnabled = true;
  expect((await send({action:'list'})).status).toBe(200);
});

it('separates organizers by server and gives guests only their own ballot',async () => {
  const now = Date.now();
  const response = await send({action:'create',title:'Meeting',emails:['pat@example.org'],minutes:30,
    starts:[now+7200000,now+3600000],zone:'UTC',deadline:now+60000});
  expect(response.status).toBe(200);
  const {owner,polls:[poll]} = await response.json();
  mocks.credentials.mockResolvedValueOnce({...creds,serverUrl:'https://other.example.org'});
  expect((await (await send({action:'list'})).json()).polls).toEqual([]);
  const guest = {owner,id:poll.id,key:poll.guests[0].key};
  mocks.policy.mockReturnValue({features:{calendarEnabled:false}});
  expect((await send({...guest,action:'view'})).status).toBe(404);
  mocks.policy.mockReturnValue({features:{calendarEnabled:true}});
  expect((await send({...guest,action:'view'})).status).toBe(404);
  expect((await send({action:'list'})).status).toBe(200);
  mocks.credentials.mockResolvedValue(null);
  const ballot = await send({...guest,action:'view'});
  expect(ballot.headers.get('cache-control')).toBe('no-store');
  expect(await ballot.json()).toMatchObject({title:'Meeting',open:true,votes:[]});
  expect((await send({...guest,action:'list'})).status).toBe(409);
  expect((await send({...guest,action:'vote',votes:['prefer','yes']})).status).toBe(200);
  expect((await send({action:'list'})).status).toBe(403);
});
