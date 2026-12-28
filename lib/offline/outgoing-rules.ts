/**
 * The organisation's rules a finished message went through, noted when it
 * goes into the outbox and compared with the ones in force when it would
 * leave. The composer applied them at Send; a message that waited has to be
 * finished again when a rule came since that it never met.
 *
 * Only what got stricter counts: a disclaimer or a locked signature that is
 * new or reads differently, a label that is required, gone or now needs
 * encryption, the question about outside recipients, and a data protection
 * rule that stops or asks. An entry queued before a rule was noted here
 * counts as not having met it.
 */

import { hash64 } from '@/lib/error-reporting/fingerprint';
import { labelHeaderProperties } from '@/lib/classification/labels';
import { addressDomain, contactAddresses, contextInternalDomains, domainMatches, loadedExternalMailContext } from '@/lib/external-mail';
import { htmlToReadableText } from '@/lib/html-to-readable-text';
import { isSignatureEnforced, signatureRestriction } from '@/lib/org-signature';
import { evaluateProtection, type ProtectionRule } from '@/lib/org/data-protection';
import { policyForSender } from '@/lib/org/signature-state';
import { subjectForAccount } from '@/lib/org/account-subjects';
import { recipientsForWarning } from '@/lib/outgoing/external-recipients';
import type { EmailSendItem, NotedRules, SendItem } from '@/lib/store/outbox/items';
import { usePolicyStore } from '@/stores/policy-store';

/** The arguments of a composer or quick reply send this looks at (EmailSendItem.args). */
interface SentMessage {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  html: string;
  sender?: string;
  files: Array<{ name: string; size: number }>;
  labelHeaders?: Record<string, string>;
}

function messageOf(item: EmailSendItem): SentMessage {
  const [to, subject, text, cc, bcc, , fromEmail, , , html, files] = item.args as [
    string[]?, string?, string?, string[]?, string[]?, unknown?, string?, unknown?, unknown?, string?, SentMessage['files']?,
  ];
  const options = item.args[15] as { labelHeaders?: Record<string, string> } | undefined;
  return {
    to: to ?? [], cc: cc ?? [], bcc: bcc ?? [], subject: subject ?? '', text: text ?? '', html: html ?? '',
    sender: fromEmail?.match(/<([^<>]+)>\s*$/)?.[1] ?? fromEmail ?? undefined,
    files: Array.isArray(files) ? files : [], labelHeaders: options?.labelHeaders,
  };
}

function policyFor(account: string, sender: string | undefined) {
  return policyForSender(usePolicyStore.getState(), sender, subjectForAccount(account));
}

const stops = (rule: ProtectionRule) => rule.action !== 'inform';
const textHash = (part: { html?: string; text?: string } | undefined): string | undefined =>
  (part && (part.html?.trim() || part.text?.trim()) ? hash64(`${part.html ?? ''}\n${part.text ?? ''}`) : undefined);

/** The From address of the message, which a group's own rules go by. */
export function senderOf(item: SendItem): string | undefined {
  return item.kind === 'email' ? messageOf(item).sender : item.sender;
}

/** The rules in force now for mail of `account` from `item`'s sender. */
export function rulesInForce(account: string, item: SendItem): NotedRules {
  const policy = policyFor(account, senderOf(item));
  const organisation = policy.organisation;
  const signature = isSignatureEnforced(signatureRestriction(policy.restrictions?.signature)) ? textHash(organisation?.signature) : undefined;
  const disclaimer = textHash(organisation?.disclaimer);
  const labels = item.kind === 'raw' && item.labelled ? organisation?.labels : undefined;
  return {
    ...(labels ? { labels: labels.list.map((label) => hash64(JSON.stringify([labelHeaderProperties(label, labels.extraHeader), label.requireEncryption === true]))) } : {}),
    ...(disclaimer ? { disclaimer } : {}),
    ...(signature ? { signature } : {}),
    recipientWarning: organisation?.externalMail?.recipientWarning === true,
    protection: (organisation?.dataProtection?.rules ?? []).filter(stops).map((rule) => hash64(JSON.stringify(rule))),
  };
}

/** Whether a rule came since `noted` that this finished message would have met. */
export function rulesGotStricter(account: string, item: SendItem, noted: NotedRules | undefined): boolean {
  const now = rulesInForce(account, item);
  if (now.disclaimer && now.disclaimer !== noted?.disclaimer) return true;
  if (now.signature && now.signature !== noted?.signature) return true;

  const known = new Set(noted?.protection ?? []);
  const organisation = policyFor(account, senderOf(item)).organisation;
  const fresh = (organisation?.dataProtection?.rules ?? []).filter((rule) => stops(rule) && !known.has(hash64(JSON.stringify(rule))));
  const asksNow = now.recipientWarning === true && noted?.recipientWarning !== true;
  // A signed or encrypted message can't be read here: any new rule may be about it,
  // and so may a label that is gone, reads differently or now needs encryption.
  if (item.kind === 'raw') {
    const current = now.labels;
    const relabelled = !!current?.length && !!noted?.labels?.some((label) => !current.includes(label));
    return relabelled || fresh.length > 0 || asksNow;
  }

  const message = messageOf(item);
  const recipients = [...message.to, ...message.cc, ...message.bcc];
  if (asksNow) {
    const context = loadedExternalMailContext(account);
    const trusted = context.policy.trustContacts ? contactAddresses() : undefined;
    if (recipientsForWarning({ ...message, surface: 'composer', sender: { name: '', email: message.sender ?? '' } }, context, trusted).length > 0) return true;
  }
  if (fresh.length > 0) {
    const internal = contextInternalDomains(loadedExternalMailContext(account));
    const own = addressDomain(message.sender);
    if (own) internal.push(own);
    // The entry keeps its label's headers, not the id: a rule for one label counts for any.
    const labelled = Object.keys(message.labelHeaders ?? {}).length > 0;
    const rules = fresh.filter((rule) => !rule.label || labelled).map(({ label: _label, ...rule }) => { void _label; return rule as ProtectionRule; });
    const hits = evaluateProtection(rules, {
      text: [message.subject, message.text, htmlToReadableText(message.html)].join('\n'),
      files: message.files,
      recipients: recipients.map((address) => {
        const domain = addressDomain(address);
        return { domain, external: !domain || !domainMatches(domain, internal) };
      }),
    });
    if (hits.length > 0) return true;
  }

  // The label it carries, as the organisation writes it today.
  const labels = organisation?.labels;
  if (message.labelHeaders && Object.keys(message.labelHeaders).length > 0 && labels && labels.list.length > 0) {
    const same = labels.list.find((label) => {
      const headers = labelHeaderProperties(label, labels.extraHeader);
      const names = Object.keys(headers);
      return names.length === Object.keys(message.labelHeaders!).length && names.every((name) => headers[name] === message.labelHeaders![name]);
    });
    if (!same || same.requireEncryption) return true;
  }
  return false;
}
