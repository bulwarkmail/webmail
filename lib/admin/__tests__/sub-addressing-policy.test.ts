// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { applyLitePolicy } from '@/lib/lite-config';
import { completePolicy } from '../config-manager';
import { simulatePolicy, simulationTarget } from '../policy-simulation';
import { DEFAULT_POLICY } from '../types';

afterEach(() => { vi.unstubAllEnvs(); });

it('enables sub-addressing by default in Lite and respects policy.json', () => {
  expect(applyLitePolicy({}).features.subAddressingEnabled).toBe(true);
  expect(applyLitePolicy({ features: { subAddressingEnabled: false } }).features.subAddressingEnabled).toBe(false);
});

it('uses the environment default until an administrator makes a choice', () => {
  vi.stubEnv('SUB_ADDRESSING_ENABLED', 'false');
  expect(completePolicy({}).features.subAddressingEnabled).toBe(false);
  expect(completePolicy(DEFAULT_POLICY).features.subAddressingEnabled).toBe(true);
});

it('shows a domain-specific change in the simulator', () => {
  const proposed = applyLitePolicy({ scopes: [{
    id: 'domain', label: 'Domain', match: { domains: ['example.org'] },
    policy: { features: { subAddressingEnabled: false } },
  }] });
  const result = simulatePolicy(DEFAULT_POLICY, proposed, simulationTarget('me@example.org', ''));
  expect(result.rows.find(row => row.path === 'features.subAddressingEnabled')).toMatchObject({
    current: { value: true }, proposed: { value: false, source: 'domain' },
  });
});
