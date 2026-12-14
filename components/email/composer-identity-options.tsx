'use client';

import type { Identity } from '@/lib/jmap/types';
import { toUnicodeEmail } from '@/lib/idn';
import { generateSubAddress } from '@/lib/sub-addressing';

interface IdentityOptions {
  groups: { localAccountId: string; accountLabel: string; identities: Identity[] }[];
  identities: Identity[];
  listedInFrom: (identity: Identity) => boolean;
  subAddressTag: string;
  subAddressDelimiter: string;
}

export function ComposerIdentityOptions({
  groups, identities, listedInFrom, subAddressTag, subAddressDelimiter,
}: IdentityOptions) {
  function option(identity: Identity) {
    const displayEmail = toUnicodeEmail(subAddressTag
      ? generateSubAddress(identity.email, subAddressTag, subAddressDelimiter)
      : identity.email);
    return (
      <option key={identity.id} value={identity.id} dir="ltr">
        {identity.name ? `${identity.name} <${displayEmail}>` : displayEmail}
      </option>
    );
  }

  if (!groups.length) return identities.filter(listedInFrom).map(option);
  return groups.map(group => {
    const listed = group.identities.filter(listedInFrom);
    if (!listed.length) return null;
    return (
      <optgroup key={group.localAccountId} label={toUnicodeEmail(group.accountLabel)}>
        {listed.map(option)}
      </optgroup>
    );
  });
}
