'use client';

import { useTranslations } from 'next-intl';
import { Tag } from '@/components/icons';
import { cn } from '@/lib/cn';
import type { Email, Identity } from '@/lib/jmap/types';
import { parseSubAddress } from '@/lib/sub-addressing';
import { isAuthenticationSpoofed } from '@/lib/email-headers';
import { useSettingsStore } from '@/stores/settings-store';

interface EmailIdentityBadgeProps {
  email: Email;
  identities: Identity[];
  className?: string;
}

export function EmailIdentityBadge({
  email,
  identities,
  className,
}: EmailIdentityBadgeProps) {
  const t = useTranslations('identities.badge');
  const subAddressDelimiter = useSettingsStore((state) => state.subAddressDelimiter);

  const fromAddress = email.from?.[0]?.email;
  if (!fromAddress) return null;

  // Parse the from address to check for sub-addressing
  const parsedFrom = parseSubAddress(fromAddress, subAddressDelimiter);

  // Find matching identity (email sent BY the user). When the message is
  // likely spoofed, the From address can't be trusted, so we ignore any
  // identity match — otherwise a forged From matching one of the user's own
  // addresses would render a misleading "via <identity>" badge that implies
  // legitimacy.
  const spoofed = isAuthenticationSpoofed(email.authenticationResults);
  const matchingIdentity = spoofed
    ? undefined
    : identities.find(
        (identity) => identity.email === fromAddress || identity.email === `${parsedFrom.baseUser}@${parsedFrom.domain}`
      );

  // Check if email was sent TO a sub-address (received email)
  let receivedToTag: string | null = null;
  if (!matchingIdentity) {
    // Check all TO addresses for sub-address tags matching user's identities
    for (const recipient of email.to || []) {
      const parsedTo = parseSubAddress(recipient.email, subAddressDelimiter);
      if (parsedTo.tag) {
        // Check if this base email matches any of the user's identities
        const matchingToIdentity = identities.find(
          (identity) => identity.email === `${parsedTo.baseUser}@${parsedTo.domain}`
        );
        if (matchingToIdentity) {
          receivedToTag = parsedTo.tag;
          break;
        }
      }
    }
  }

  // Determine which tag to display (sent or received)
  const displayTag = matchingIdentity ? parsedFrom.tag : receivedToTag;

  // Don't show badge if not from user's identity and not to user's sub-address
  if (!matchingIdentity && !receivedToTag) return null;

  // The sub-address tag only. A message of your own named its identity
  // ("via <identity>"), which read like a delegation warning; the sender's
  // address, shown right under the name, already says which of your addresses
  // sent it.
  if (!displayTag) return null;
  return (
    <div className={cn('inline-flex items-center gap-2', className)}>
      <div
        className={cn(
          'inline-flex items-center gap-1 px-2 py-0.5 rounded-md',
          'bg-primary/10 text-primary border border-primary/20',
          'text-xs font-semibold'
        )}
        title={t('sub_address_tag', { tag: displayTag })}
        aria-label={t('sub_address_tag', { tag: displayTag })}
      >
        <Tag className="w-3 h-3" />
        <span className="font-mono">{subAddressDelimiter}{displayTag}</span>
      </div>
    </div>
  );
}
