/**
 * Misspellings of the domains of large mail providers, as people type them.
 * A recipient at one of these gets a quiet "Did you mean ...?" in the
 * composer; the send itself is never held up. A short fixed list on purpose:
 * a guess at a domain someone really uses is worse than no hint.
 */
const TYPOS = new Map<string, string>();

/**
 * Domains that take mail in their own right, near the ones corrected below.
 * No entry below may be one of these (outlook.co has Microsoft's MX).
 */
export const REAL_PROVIDER_DOMAINS: readonly string[] = [
  'gmail.com', 'googlemail.com', 'hotmail.com', 'hotmail.co.uk', 'hotmail.de', 'hotmail.fr',
  'outlook.com', 'outlook.co', 'outlook.de', 'outlook.fr', 'live.com', 'live.de', 'live.co.uk', 'msn.com',
  'yahoo.com', 'yahoo.co.uk', 'yahoo.co.jp', 'yahoo.de', 'ymail.com', 'icloud.com', 'me.com', 'mac.com',
  'aol.com', 'aol.de', 'gmx.de', 'gmx.net', 'gmx.com', 'gmx.at', 'gmx.ch', 'web.de', 't-online.de',
  'mail.com', 'mail.de', 'proton.me', 'protonmail.com', 'posteo.de', 'mailbox.org', 'freenet.de',
];

export const PROVIDERS: Record<string, string[]> = {
  'gmail.com': ['gmial.com', 'gmai.com', 'gmal.com', 'gamil.com', 'gmaill.com', 'gnail.com', 'gmali.com', 'gmail.co', 'gmail.cm', 'gmail.con', 'gmail.om'],
  'googlemail.com': ['googlemail.co', 'googlemail.con', 'googlemial.com'],
  'hotmail.com': ['hotmial.com', 'hotmal.com', 'hotmai.com', 'homail.com', 'hotmali.com', 'hotmail.co', 'hotmail.con', 'hotmail.cm'],
  'outlook.com': ['outlok.com', 'outllok.com', 'otlook.com', 'outloo.com', 'outlook.con', 'outlook.cm'],
  'yahoo.com': ['yaho.com', 'yahooo.com', 'yhoo.com', 'yahoo.co', 'yahoo.con', 'yahoo.cm'],
  'icloud.com': ['iclod.com', 'icoud.com', 'icluod.com', 'icloud.co', 'icloud.con', 'icloud.cm'],
  'aol.com': ['aol.co', 'aol.con'],
  'gmx.de': ['gmx.ed', 'gxm.de'],
  'web.de': ['web.ed', 'wbe.de'],
  't-online.de': ['tonline.de', 't-onlien.de', 't-onine.de'],
};

for (const [domain, typos] of Object.entries(PROVIDERS)) {
  for (const typo of typos) TYPOS.set(typo, domain);
}

/** `address` with its domain corrected when that is a known misspelling, else null. */
export function correctedRecipientDomain(address: string): string | null {
  const at = address.lastIndexOf('@');
  if (at <= 0) return null;
  const fixed = TYPOS.get(address.slice(at + 1).trim().toLowerCase());
  return fixed ? `${address.slice(0, at)}@${fixed}` : null;
}
