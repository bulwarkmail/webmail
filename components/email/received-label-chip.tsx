'use client';

import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { LabelIcon } from '@/components/icons';
import type { Email } from '@/lib/jmap/types';
import { DEFAULT_ORGANISATION_POLICY } from '@/lib/admin/organisation-policy';
import { receivedLabel } from '@/lib/classification/labels';
import { useAccountPolicy } from '@/hooks/use-account-policy';
import { handedInByOwnOrganisation } from '@/lib/sender-doubt';
import { useInternalMailDomains } from './external-sender-chip';
import { cn } from '@/lib/cn';
import { blackOrWhiteOn } from '@/lib/color-transform';

/**
 * The classification label a received message carries, when it is one of
 * the labels of the message's own account (SIO-Label marking, else the
 * admin's extra header). Anyone can write the header, so the organisation's
 * chip, in the label's colour, is for mail handed in by its own people on
 * this server; on any other mail a plain one says it is the sender's.
 * Information only: nothing is relaxed because of it. List rows don't show it
 * (they don't fetch the headers).
 */
export function ReceivedLabelChip({ email, className }: {
  email: Pick<Email, 'headers' | 'sourceClientAccountId' | 'from' | 'authenticationResults' | 'authenticationResultsIgnored' | 'handedInHere' | 'keywords'>;
  className?: string;
}) {
  const t = useTranslations('classification');
  const policy = useAccountPolicy(email.sourceClientAccountId);
  const labels = policy.organisation?.labels ?? DEFAULT_ORGANISATION_POLICY.labels;
  const label = useMemo(() => receivedLabel(email.headers, labels), [email.headers, labels]);
  const ownDomains = useInternalMailDomains(email.sourceClientAccountId, !!label);
  if (!label) return null;
  const own = handedInByOwnOrganisation(email, ownDomains);
  const name = own ? t('chip_label', { name: label.name }) : t('received_claim', { name: label.name });
  return (
    <span
      data-testid="received-label-chip"
      title={`${name}. ${t('received_hint')}`}
      aria-label={name}
      role="img"
      className={cn('inline-flex max-w-full shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-2xs font-medium leading-4', !own && 'border border-border text-muted-foreground', className)}
      style={own ? { backgroundColor: label.color, color: blackOrWhiteOn(label.color) } : undefined}
    >
      <LabelIcon className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span className="truncate" aria-hidden="true">{own ? label.name : name}</span>
    </span>
  );
}
