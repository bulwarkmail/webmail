// @vitest-environment node
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { addressLimitKey, addressLimitSteps } from '@/lib/security/ip-ranges';

process.env.ADMIN_STATE_DIR = mkdtempSync(path.join(tmpdir(), 'address-limits-'));
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: { ensureLoaded: async () => {}, get: (key: string, fallback: unknown) => (key === 'bookingPagesEnabled' ? true : fallback), getPolicy: () => ({}) },
}));

describe('what a limit per client address counts by', () => {
  it('is the /64 of an IPv6 address, however it is written', () => {
    expect(addressLimitKey('2001:db8:1:2::1')).toBe('2001:db8:1:2::/64');
    expect(addressLimitKey('2001:DB8:1:2:ffff:abcd:1:2')).toBe('2001:db8:1:2::/64');
    expect(addressLimitKey('2001:0db8:0001:0003::1')).toBe('2001:db8:1:3::/64');
  });

  it('is an IPv4 address itself, also when it comes as IPv6', () => {
    expect(addressLimitKey('192.0.2.7')).toBe('192.0.2.7');
    expect(addressLimitKey('::ffff:192.0.2.7')).toBe('192.0.2.7');
    expect(addressLimitKey('::ffff:c000:207')).toBe('192.0.2.7');
  });

  it('is whatever a proxy sent when that is no address', () => {
    expect(addressLimitKey('unknown')).toBe('unknown');
    expect(addressLimitKey('2001:db8::1:x')).toBe('2001:db8::1:x');
  });

  it('gives the /64, /56 and /48 for IPv6, and a single key for IPv4 or non-addresses', () => {
    expect(addressLimitSteps('2001:0DB8:0001:0234::1')).toEqual([
      '2001:db8:1:234::/64',
      '2001:db8:1:200::/56',
      '2001:db8:1::/48',
    ]);
    expect(addressLimitSteps('[2001:db8:1:34::7]')).toEqual([
      '2001:db8:1:34::/64',
      '2001:db8:1:0::/56',
      '2001:db8:1::/48',
    ]);
    expect(addressLimitSteps('192.0.2.7')).toEqual(['192.0.2.7']);
    expect(addressLimitSteps('::ffff:c000:207')).toEqual(['192.0.2.7']);
    expect(addressLimitSteps('server:https://mail.example')).toEqual(['server:https://mail.example']);
  });
});

it('counts appointment requests of one IPv6 network together, and of another by themselves', async () => {
  const { schedulingRequest } = await import('@/lib/calendar/scheduling-request');
  const ask = async (address: string) => (await schedulingRequest(new NextRequest('https://webmail.example/api/booking-pages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': address },
    body: JSON.stringify({ owner: 'a'.repeat(64), key: 'b'.repeat(48), action: 'request' }),
  }), 'bookingPagesEnabled', 'booking-pages', async () => ({}))).status;
  const statuses = [];
  for (let i = 1; i <= 6; i++) statuses.push(await ask(`2001:db8:0:1::${i}`));
  expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
  expect(await ask('2001:db8:0:2::1')).toBe(200);
});
