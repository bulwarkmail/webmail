import { getRootDomain } from '@/lib/root-domain';
import { isPersonalMailboxDomain } from '@/lib/structured-mail/trust';

const DOMAIN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

/**
 * The domain a trusted senders entry like `@company.example` stands for, or
 * undefined when it isn't one. An ending such as co.uk is no one's domain.
 */
export function trustedSenderDomain(entry: string): string | undefined {
  const value = entry.trim().toLowerCase();
  const domain = value.slice(1);
  if (!value.startsWith('@') || !DOMAIN.test(domain)) return undefined;
  const below = `x.${domain}`;
  return getRootDomain(below) === below ? undefined : domain;
}

/** The part after the last @: "a@company.example@evil.example" is evil.example's. */
const domainOf = (address: string) => address.slice(address.lastIndexOf('@') + 1).toLowerCase();

/** Whether `entry` (`@company.example`) covers the address's domain: that one and those below it. */
export function trustsDomainOf(entry: string, address: string): boolean {
  const domain = domainOf(address);
  return entry === `@${domain}` || (entry.startsWith('@') && domain.endsWith(`.${entry.slice(1)}`));
}

/**
 * The domain the reader offers to trust for this sender. Not a mailbox
 * provider's: anyone can write from gmail.com.
 */
export function domainToTrust(address: string | undefined): string | undefined {
  const domain = address?.includes('@') && trustedSenderDomain(`@${domainOf(address)}`);
  return domain && !isPersonalMailboxDomain(domain) ? domain : undefined;
}
