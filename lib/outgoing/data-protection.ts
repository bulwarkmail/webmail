import { addressDomain, contextInternalDomains, domainMatches, externalMailContextFor } from '@/lib/external-mail';
import { subjectForAccount } from '@/lib/org/account-subjects';
import { evaluateProtection, type ProtectionInput, type ProtectionRule } from '@/lib/org/data-protection';
import { policyForSender } from '@/lib/org/signature-state';
import { usePolicyStore } from '@/stores/policy-store';

export function protectionRules(accountId?: string | null, email?: string): ProtectionRule[] {
  const view = usePolicyStore.getState();
  const policy = policyForSender(view, email, subjectForAccount(accountId));
  return policy.organisation?.dataProtection?.rules ?? [];
}

interface Message {
  accountId?: string | null;
  senderEmail?: string;
  label?: string;
  recipients: readonly string[];
  subject: string;
  text: string;
  files: ProtectionInput['files'];
}

interface Feedback {
  block: (message: string) => void;
  inform: (message: string) => void;
  confirm: (message: string) => Promise<boolean>;
}

export async function checkProtection(message: Message, feedback: Feedback, acknowledged = new Set<string>()): Promise<boolean> {
  const rules = protectionRules(message.accountId, message.senderEmail);
  if (!rules.length) return true;
  const internal = contextInternalDomains(await externalMailContextFor(message.accountId));
  const own = addressDomain(message.senderEmail);
  if (own) internal.push(own);
  const hits = evaluateProtection(rules, {
    label: message.label, text: message.subject + '\n' + message.text, files: message.files,
    recipients: message.recipients.map(address => {
      const domain = addressDomain(address);
      return { domain, external: !domain || !domainMatches(domain, internal) };
    }),
  });
  const blocked = hits.find(rule => rule.action === 'block');
  if (blocked) {
    feedback.block(blocked.message);
    return false;
  }
  // One set per send attempt. Always re-evaluate blocks, including after a plugin transform.
  const fresh = hits.filter(rule => !acknowledged.has(JSON.stringify(rule)));
  const questions = fresh.filter(rule => rule.action === 'confirm');
  if (questions.length && !await feedback.confirm(questions.map(rule => rule.message).join('\n'))) return false;
  const notes = fresh.filter(rule => rule.action === 'inform');
  if (notes.length) feedback.inform(notes.map(rule => rule.message).join('\n'));
  for (const rule of fresh) acknowledged.add(JSON.stringify(rule));
  return true;
}
