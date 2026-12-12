import { expect, it, vi } from 'vitest';
import { checkProtection } from '../data-protection';
import type { ProtectionRule } from '@/lib/org/data-protection';

const { rules, subject, context } = vi.hoisted(() => ({
  rules: [] as ProtectionRule[],
  subject: vi.fn(),
  context: vi.fn(async () => ({})),
}));
vi.mock('@/lib/org/account-subjects', () => ({ subjectForAccount: subject }));
vi.mock('@/lib/org/signature-state', () => ({
  policyForSender: () => ({ organisation: { dataProtection: { rules } } }),
}));
vi.mock('@/stores/policy-store', () => ({ usePolicyStore: { getState: () => ({}) } }));
vi.mock('@/lib/external-mail', () => ({
  externalMailContextFor: context, contextInternalDomains: () => [],
  addressDomain: (address: string) => address.split('@')[1], domainMatches: () => false,
}));

it('uses the sending login and asks only about new matches after a transform', async () => {
  const rule: ProtectionRule = {
    id: 'one', action: 'confirm', detector: 'any', message: 'Confirm external send',
    externalOnly: true, exceptDomains: [],
  };
  rules.push(rule, { ...rule, id: 'two', detector: 'phrase', phrase: 'invoice', message: 'Check invoice' });
  const message = {
    accountId: 'sending-login', senderEmail: 'jo@work.test', recipients: ['lee@outside.test'],
    text: 'Notes', subject: 'Meeting', files: [],
  };
  const feedback = { block: vi.fn(), inform: vi.fn(), confirm: vi.fn(async () => true) };
  const seen = new Set<string>();
  expect(await checkProtection(message, feedback, seen)).toBe(true);
  expect(subject).toHaveBeenCalledWith(message.accountId);
  expect(context).toHaveBeenCalledWith(message.accountId);
  expect(await checkProtection({ ...message, text: 'Notes and footer' }, feedback, seen)).toBe(true);
  expect(feedback.confirm).toHaveBeenCalledTimes(1);
  expect(await checkProtection({ ...message, text: 'Invoice' }, feedback, seen)).toBe(true);
  expect(feedback.confirm).toHaveBeenLastCalledWith('Check invoice');
  rules[0] = { ...rule, action: 'block' };
  expect(await checkProtection(message, feedback, seen)).toBe(false);
  expect(feedback.block).toHaveBeenCalledOnce();
});
