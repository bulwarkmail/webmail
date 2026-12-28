import { expect, it } from 'vitest';
import { evaluateProtection, parseRules, type ProtectionInput, type ProtectionRule } from '../data-protection';
import { sanitizeOrganisationPolicy } from '@/lib/admin/organisation-policy';
import { DEFAULT_POLICY } from '@/lib/admin/types';
import { resolvePolicy, sanitizeScopes } from '@/lib/admin/policy-scopes';

const base: ProtectionRule = {
  id: 'one', action: 'block', message: 'Remove the account number.', externalOnly: true,
  detector: 'payment-card', exceptDomains: ['partner.example.org'],
};
const sample: ProtectionInput = { files: [], text: '', recipients: [{ domain: 'other.example', external: true }] };

it.each([
  ['payment-card', 'Card 4111 1111 1111 1111', true],
  ['payment-card', 'Card 4111 1111 1111 1112', false],
  ['payment-card', 'Order 12 4111 1111 1111 1111 99', true],
  ['payment-card', 'DE89 3704 0044 0532 0130 00', false],
  ['payment-card', 'DE89 3704 0044 0532 0130 00 4111 1111 1111 1111', true],
  ['payment-card', 'Invoice 41 11 11 11 11 11 11 11', false],
  ['payment-card', '3056 930902 5904', true],
  ['payment-card', '4000 0000 0000 0000 006', true],
  ['payment-card', '3782 822463 10005', true],
  ['payment-card', 'Order 1234 4111 1111 1111 1111', true],
  ['payment-card', '0000000000000000', false],
  ['iban', 'Account DE89 3704 0044 0532 0130 00 for review', true],
  ['iban', 'DE89370400440532013001', false],
  ['iban', 'Invoice RE24 10012345 IBAN DE89 3704 0044 0532 0130 00', true],
  ['payment-card', 'Invoice RE24 10012345 IBAN DE89 3704 0044 0532 0130 00', false],
  ['iban', 'GB82WEST12345698765432', true],
] as const)('checks %s in %s', (detector, text, expected) => {
  const result = evaluateProtection([{ ...base, detector }], { ...sample, text });
  expect(result.length).toBe(expected ? 1 : 0);
  expect(JSON.stringify(result)).not.toContain(text);
});

it('blocks a malformed file policy while preserving explicitly empty lists', () => {
  const section = (rules: unknown) => sanitizeOrganisationPolicy({ dataProtection: { rules } }).dataProtection.rules;
  expect(section([])).toEqual([]);
  expect(evaluateProtection(section([base, base]), sample)).toMatchObject([{ action: 'block', detector: 'any' }]);
});

it('applies exceptions per recipient without exempting unrelated addresses', () => {
  const rules = [{ ...base, detector: 'any' as const }];
  const exempt = [{ domain: 'partner.example.org', external: true }, { domain: 'internal.test', external: false }];
  expect(evaluateProtection(rules, { ...sample, recipients: exempt })).toEqual([]);
  expect(evaluateProtection(rules, { ...sample, recipients: [...exempt, ...sample.recipients] })).toEqual(rules);
});

it('uses literal matching, classification and attachment thresholds and keeps priority order', () => {
  const rules = parseRules([
    { ...base, detector: 'phrase', phrase: 'A.+B', label: 'internal' },
    { ...base, id: 'two', detector: 'attachment', extension: 'csv', minimumBytes: 120 },
  ])!;
  const input = { ...sample, text: 'a.+b', label: 'internal', files: [{ name: 'data.CSV', size: 120 }] };
  expect(evaluateProtection(rules, input)).toEqual(rules);
  expect(evaluateProtection(rules, { ...input, text: 'AxxB', files: [{ name: 'data.csv', size: 119 }] })).toEqual([]);
  expect(evaluateProtection(rules, { ...input, label: undefined })).toEqual([rules[1]]);
  expect(parseRules([base, base])).toBeUndefined();
  expect(parseRules([{ ...base, action: 'unknown' }])).toBeUndefined();
});

it('inherits the same rules as the production policy resolver', () => {
  const scopes = sanitizeScopes([{ id: 'ops', label: 'Ops', match: { domains: ['ops.test'] },
    policy: { organisation: { dataProtection: { rules: [base] } } } }]);
  const policy = { ...DEFAULT_POLICY, scopes };
  expect(resolvePolicy(policy, { email: 'jo@ops.test', groups: [] }).policy.organisation?.dataProtection.rules).toEqual([base]);
  expect(resolvePolicy(policy, { email: 'jo@outside.test', groups: [] }).policy.organisation?.dataProtection.rules).toEqual([]);
});
