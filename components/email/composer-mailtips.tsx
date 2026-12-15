'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useAuthStore } from '@/stores/auth-store';
import { useContactStore } from '@/stores/contact-store';
import { usePolicyStore } from '@/stores/policy-store';
import { contactAddresses, externalMailContextFor, type ExternalMailContext } from '@/lib/external-mail';
import { expandRecipients, type Recipient } from '@/lib/email-composer-utils';
import { recipientsForWarning } from '@/lib/outgoing/external-recipients';
import { correctedRecipientDomain } from '@/lib/outgoing/recipient-domain-typos';

interface Props {
  accountId?: string | null;
  senderEmail?: string;
  to: Recipient[];
  cc: Recipient[];
  bcc: Recipient[];
  missingLabel: boolean;
  /** Puts `fixed` in place of the recipient `address` (a misspelt provider domain). */
  onFixAddress?: (address: string, fixed: string) => void;
}

export function ComposerMailTips({ accountId, senderEmail, to, cc, bcc, missingLabel, onFixAddress }: Props) {
  const t = useTranslations();
  const policy = usePolicyStore(s => s.policy);
  const raw = usePolicyStore(s => s.rawPolicy);
  const identities = useAuthStore(s => s.identities);
  const active = useAuthStore(s => s.activeAccountId);
  const hasRecipients = !!(to.length || cc.length || bcc.length);
  const source = useMemo(() => ({ accountId, active, identities, policy, raw, hasRecipients }),
    [accountId, active, identities, policy, raw, hasRecipients]);
  const [resolved, setResolved] = useState<{ source: typeof source; account: ExternalMailContext }>();
  useEffect(() => {
    if (!source.hasRecipients) return;
    let stale = false;
    externalMailContextFor(source.accountId, 'recipientWarning').then(account => {
      if (!stale) setResolved({ source, account });
    }).catch(() => {
      // The independent send-time check still resolves the policy before submission.
      if (!stale) setResolved(undefined);
    });
    return () => { stale = true; };
  }, [source]);

  const account = resolved?.source === source ? resolved.account : undefined;
  const trust = account?.policy.recipientWarning && account.policy.trustContacts;
  const contacts = useContactStore(s => trust ? s.contacts : undefined);
  const books = useContactStore(s => trust ? s.addressBooks : undefined);
  const trustedBook = useContactStore(s => trust ? s.trustedSendersBookId : undefined);
  // Rebuild only when the loaded books change, never for each address typed.
  const known = useMemo(() => trust ? contactAddresses() : undefined,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [trust, contacts, books, trustedBook]);
  const warnings = useMemo(() => {
    if (!account?.policy.recipientWarning) return [];
    const addresses = (chips: Recipient[]) => expandRecipients(chips).map(r => r.email);
    return recipientsForWarning({
      surface: 'composer', to: addresses(to), cc: addresses(cc), bcc: addresses(bcc),
      sender: senderEmail ? { name: '', email: senderEmail, accountId } : undefined,
    }, account, known);
  }, [account, known, to, cc, bcc, senderEmail, accountId]);

  // gmial.com and the like: a hint with the fix, never a hold on sending.
  const typos = useMemo(() => {
    const found = new Map<string, string>();
    for (const chip of [...to, ...cc, ...bcc]) {
      const fixed = chip.group ? null : correctedRecipientDomain(chip.email);
      if (fixed) found.set(chip.email, fixed);
    }
    return [...found];
  }, [to, cc, bcc]);

  if (!warnings.length && !missingLabel && !typos.length) return null;
  return (
    <div role="status" aria-live="polite" aria-atomic="true" data-testid="composer-mailtips"
      className="space-y-1 py-1 text-sm text-muted-foreground [overflow-wrap:anywhere]">
      {warnings.length > 0 && (
        <p>
          <strong className="text-foreground">{t('external_mail.sender_label')}</strong>{' '}
          {t('external_mail.confirm_message', { count: warnings.length })}{' '}
          {Array.from(new Set(warnings.filter(r => r.field !== 'bcc').map(r => r.domain))).slice(0, 3)
            .map(domain => <bdi className="me-2" key={domain}>{domain}</bdi>)}
        </p>
      )}
      {typos.map(([address, fixed]) => (
        <p key={address}>
          {onFixAddress ? (
            <button type="button" className="text-primary underline underline-offset-2 [overflow-wrap:anywhere]" onClick={() => onFixAddress(address, fixed)}>
              {t('email_composer.domain_typo_hint', { address: fixed })}
            </button>
          ) : t('email_composer.domain_typo_hint', { address: fixed })}
        </p>
      ))}
      {missingLabel && <p>{t('classification.required_toast')}</p>}
    </div>
  );
}
