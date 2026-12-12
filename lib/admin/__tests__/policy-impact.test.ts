import { expect, it, vi } from 'vitest';
import { DEFAULT_POLICY } from '../types';
import { sanitizeScopes } from '../policy-scopes';
import { estimateImpact, MAX_SAMPLE_LENGTH } from '../policy-impact';

const draft = { ...DEFAULT_POLICY, scopes: sanitizeScopes([
  { id: 'domain', label: 'Domain', match: { domains: ['example.org'] },
    policy: { features: { calendarEnabled: false } } },
  { id: 'ops', label: 'Operations', match: { groups: ['ops@example.org'] },
    policy: { features: { calendarEnabled: true } } },
]) };
const simulate = (sample: string) => estimateImpact(DEFAULT_POLICY, draft, sample, new AbortController().signal, vi.fn());

it('counts effective changes after group overrides across multiple domains in either direction', async () => {
  const sample = 'Pat@example.org,ops@example.org\nJo@example.org\nmar@example.net';
  expect(await simulate(sample)).toEqual({ affected: 1, total: 3 });
  expect(await estimateImpact(draft, DEFAULT_POLICY, sample, new AbortController().signal, vi.fn()))
    .toEqual({ affected: 1, total: 3 });
});

it('rejects duplicate accounts and invalid groups without reporting a partial estimate', async () => {
  expect(await simulate('Pat@example.org\nPAT@example.org ops@example.org')).toEqual({error:'duplicate',line:2});
  expect(await simulate('jo@example.org\n\njay@example.org invalid')).toEqual({error:'invalid',line:3});
  expect(await simulate('example.org')).toEqual({error:'invalid',line:1});
  expect(await simulate('  ')).toEqual({error:'empty'});
});

it('bounds large samples by line count and encoded size', async () => {
  const lines = Array.from({length:5000}, (_, i) => 'person' + i + '@example.org').join('\n');
  expect(await simulate(lines)).toEqual({affected:5000,total:5000});
  expect(await simulate(lines + '\nextra@example.org')).toEqual({error:'limit'});
  expect(await simulate('\u00fc'.repeat(MAX_SAMPLE_LENGTH / 2 + 1))).toEqual({error:'limit'});
});

it('stops work when cancelled', async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(estimateImpact(DEFAULT_POLICY, draft, 'pat@example.org', controller.signal, vi.fn()))
    .rejects.toMatchObject({name:'AbortError'});
});
