// @vitest-environment node
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { addressLimitKey } from '@/lib/security/ip-ranges';

process.env.ADMIN_STATE_DIR = mkdtempSync(path.join(tmpdir(), 'address-limits-'));
process.env.TELEMETRY_DATA_DIR = process.env.ADMIN_STATE_DIR;
// /api/errors takes reports while there is a metrics endpoint that counts them.
process.env.METRICS_TOKEN = 'test-metrics-token-0123456789abcdef';

describe('what a limit per client address counts by', () => {
  it('is the /64 of an IPv6 address, however it is written', () => {
    expect(addressLimitKey('2001:db8:1:2::1')).toBe('2001:db8:1:2::/64');
    expect(addressLimitKey('2001:DB8:1:2:ffff:abcd:1:2')).toBe('2001:db8:1:2::/64');
    expect(addressLimitKey('2001:0db8:0001:0003::1')).toBe('2001:db8:1:3::/64');
    expect(addressLimitKey('[2001:db8:1:2::1]')).toBe('2001:db8:1:2::/64');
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
});

describe('limits per client address outside the sign-in', () => {
  const post = (url: string, address: string) => new NextRequest(`https://webmail.example${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', 'x-forwarded-for': address },
    body: '{"id":"x","secret":"x"}',
  });

  it.each([
    ['/api/devices', () => import('@/app/api/devices/route')],
    ['/api/devices/wiped', () => import('@/app/api/devices/wiped/route')],
    ['/api/errors', () => import('@/app/api/errors/route')],
  ])('%s counts one IPv6 network together, and another by itself', async (url, load) => {
    const { resetLocalStoreForTests } = await import('@/lib/shared-store/local');
    resetLocalStoreForTests();
    const { POST } = await load();
    let last = 0;
    for (let i = 1; i <= 400 && last !== 429; i++) last = (await POST(post(url, `2001:db8:0:1::${i.toString(16)}`))).status;
    expect(last).toBe(429);
    expect((await POST(post(url, '2001:db8:0:2::1'))).status).not.toBe(429);
  }, 20_000);

  it('looks up sender logos for one IPv6 network as one caller', async () => {
    const { senderIconAccess } = await import('@/lib/sender-icon-access');
    const owners = async (address: string) => {
      const access = await senderIconAccess(new NextRequest('https://webmail.example/api/bimi?domain=a.example', { headers: { 'x-forwarded-for': address } }), 'bimi');
      return 'caller' in access ? access.caller.owners : null;
    };
    const first = await owners('2001:db8:0:1::1');
    expect(first).toHaveLength(1);
    expect(await owners('2001:db8:0:1::2')).toEqual(first);
    expect(await owners('2001:db8:0:2::1')).not.toEqual(first);
  });
});
