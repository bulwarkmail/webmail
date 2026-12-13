import { describe, expect, it } from 'vitest';
import { DEFAULT_POLICY } from '../types';
import { sanitizeScopes, resolvePolicy } from '../policy-scopes';
import { simulatePolicy, simulationTarget } from '../policy-simulation';

const proposed = {
  ...DEFAULT_POLICY,
  scopes: sanitizeScopes([
    { id: 'ops', label: 'Operations', match: { groups: ['ops@example.org'] },
      policy: { organisation: { session: { idleMinutes: 10 } }, restrictions: { density: { locked: true, value: 'compact' } } } },
    { id: 'domain', label: 'Domain', match: { domains: ['example.org'] },
      policy: { organisation: { session: { idleMinutes: 60 } } } },
  ]),
};

describe('policy dry run', () => {
  it('does not attribute a built-in feature default to an administrator', () => {
    const changed = { ...DEFAULT_POLICY, features: { ...DEFAULT_POLICY.features, calendarEnabled: false } };
    const preview = simulatePolicy(DEFAULT_POLICY, changed, simulationTarget('', ''));
    const calendar = preview.rows.find(row => row.path === 'features.calendarEnabled');
    expect(calendar?.current.chain).toEqual([]);
    expect(calendar?.proposed.chain).toEqual([{ source: 'global', value: false }]);
  });

  it('uses the production resolver, reports conflicts and leaves saved settings unchanged', () => {
    const before = JSON.stringify(DEFAULT_POLICY);
    const target = simulationTarget('Jo@Example.org', 'ops@example.org, OPS@example.org');
    const result = simulatePolicy(DEFAULT_POLICY, proposed, target);
    expect(result.proposed).toEqual(resolvePolicy(proposed, target.subject));
    expect(result.proposed.matched).toEqual(['domain', 'ops']);
    const row = result.rows.find(r => r.path === 'organisation.session.idleMinutes');
    expect(row?.changed).toBe(true);
    expect(row?.proposed).toMatchObject({ value: 10, source: 'ops' });
    expect(row?.proposed.notes).toContainEqual({ kind: 'conflict', winner: 'ops', others: ['domain'] });
    expect(result.rows.find(r => r.path === 'restrictions.density')?.proposed.locked).toBe(true);
    expect(JSON.stringify(DEFAULT_POLICY)).toBe(before);
  });

  it('distinguishes a domain estimate from a user with explicit group membership', () => {
    const domain = simulatePolicy(proposed, proposed, simulationTarget('example.org', ''));
    expect(domain.current.matched).toEqual(['domain']);
    expect(domain.changedCount).toBe(0);
    expect(domain.dirty).toBe(false);
    expect(simulationTarget('bad address', 'bad;ops@example.org').invalid).toEqual(['bad address', 'bad']);
    expect(simulatePolicy(DEFAULT_POLICY, proposed, simulationTarget('other.org', '')).changedCount).toBe(0);
  });
});
