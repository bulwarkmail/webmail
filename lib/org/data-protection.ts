import { isRecord } from '@/lib/is-record';

/** Local checks on composed text and attachment metadata. Never return matching text. */
export const detectors = ['any', 'payment-card', 'iban', 'phrase', 'attachment'] as const;
export type Detector = typeof detectors[number];
export interface ProtectionRule {
  id: string;
  message: string;
  action: 'block' | 'confirm' | 'inform';
  detector: Detector;
  phrase?: string;
  extension?: string;
  minimumBytes?: number;
  label?: string;
  externalOnly: boolean;
  exceptDomains: string[];
}

/** Reject invalid submitted lists before the general policy sanitizer can discard them. */
export function validProtectionLists(policy: unknown): boolean {
  const valid = (item: unknown) => {
    if (!isRecord(item) || !isRecord(item.organisation) || !('dataProtection' in item.organisation)) return true;
    const config = item.organisation.dataProtection;
    return isRecord(config) && parseRules(config.rules) !== undefined;
  };
  return valid(policy) && (!isRecord(policy) || !Array.isArray(policy.scopes) ||
    policy.scopes.every(scope => !isRecord(scope) || valid(scope.policy)));
}

export function parseRules(raw: unknown): ProtectionRule[] | undefined {
  if (!Array.isArray(raw) || raw.length > 50) return;
  const ids = new Set<string>();
  const rules: ProtectionRule[] = [];
  for (const candidate of raw) {
    if (!candidate || typeof candidate !== 'object') return;
    const { id, message, action, detector, phrase, extension, minimumBytes, label, externalOnly, exceptDomains } = candidate;
    if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(id) || ids.has(id) ||
        typeof message !== 'string' || !message.trim() || message.length > 500 ||
        !['block', 'confirm', 'inform'].includes(action) || !detectors.includes(detector) ||
        typeof externalOnly !== 'boolean' || !Array.isArray(exceptDomains) || exceptDomains.length > 100 ||
        exceptDomains.some(d => typeof d !== 'string' || !/^[a-z0-9.-]{1,253}$/i.test(d)) ||
        (label !== undefined && (typeof label !== 'string' || label.length > 128)) ||
        (detector === 'phrase' && (typeof phrase !== 'string' || !phrase.trim() || phrase.length > 200)) ||
        (detector === 'attachment' && ((extension !== undefined && (typeof extension !== 'string' || !/^[a-z0-9]{1,20}$/i.test(extension))) ||
          (minimumBytes !== undefined && (!Number.isSafeInteger(minimumBytes) || minimumBytes < 0))))) return;
    ids.add(id);
    rules.push({
      id, message: message.trim(), action, detector, externalOnly,
      exceptDomains: exceptDomains.map((d: string) => d.toLowerCase()),
      ...(label && { label }),
      ...(detector === 'phrase' && { phrase: phrase.trim() }),
      ...(detector === 'attachment' && extension && { extension: extension.toLowerCase() }),
      ...(detector === 'attachment' && minimumBytes && { minimumBytes }),
    });
  }
  return rules;
}

function hasPaymentCard(text: string) {
  // Look ahead at group boundaries so an adjacent order number cannot
  // consume the card. Do not concatenate arbitrary invoice columns.
  const cards = /(?<![A-Za-z0-9])(?=(\d{13,19}|\d{4}[ -]\d{6}[ -]\d{4,5}|\d{4}(?:[ -]\d{4}){3}(?:[ -]\d{3})?)(?!\d))/g;
  const ibans = ibanRanges(text);
  let iban: IteratorResult<[number, number]> | undefined;
  for (const match of text.matchAll(cards)) {
    const digits = match[1].replace(/\D/g, '');
    if (/^(.)\1+$/.test(digits)) continue;
    // A formatted IBAN may also contain four numeric groups of four.
    iban ??= ibans.next();
    while (!iban.done && iban.value[1] <= match.index) iban = ibans.next();
    if (!iban.done && iban.value[0] <= match.index && match.index + match[1].length <= iban.value[1]) continue;
    let sum = 0;
    for (let j = 0; j < digits.length; j++) {
      const n = Number(digits[j]) * ((digits.length - j) % 2 === 0 ? 2 : 1);
      sum += n > 9 ? n - 9 : n;
    }
    if (sum % 10 === 0) return true;
  }
  return false;
}

function* ibanRanges(text: string): Generator<[number, number]> {
  // Look ahead, so a similar code in front (an invoice number) cannot consume the IBAN.
  let found = 0;
  for (const match of text.matchAll(/\b(?=([A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}))/gi)) {
    if (match.index < found) continue;
    // A following word can be part of the match. Check each group boundary.
    let candidate = '';
    let end = match.index - 1;
    for (const part of match[1].toUpperCase().split(' ')) {
      candidate += part;
      end += part.length + 1;
      if (candidate.length < 15) continue;
      let remainder = 0;
      for (const ch of candidate.slice(4) + candidate.slice(0, 4)) {
        const n = Number.parseInt(ch, 36);
        remainder = (remainder * (n >= 10 ? 100 : 10) + n) % 97;
      }
      if (remainder === 1) {
        found = end;
        yield [match.index, end];
        break;
      }
    }
  }
}

export interface ProtectionInput {
  text: string;
  label?: string;
  recipients: Array<{ domain: string; external: boolean }>;
  files: ReadonlyArray<{ name: string; size: number }>;
}

/** Ordered rule matches. A permissive action never overrides a block. */
export function evaluateProtection(rules: ProtectionRule[], input: ProtectionInput): ProtectionRule[] {
  let card: boolean | undefined;
  let iban: boolean | undefined;
  let folded: string | undefined;
  return rules.filter(rule => {
    if (rule.label && rule.label !== input.label) return false;
    if (!input.recipients.some(r => (!rule.externalOnly || r.external) && !rule.exceptDomains.includes(r.domain))) return false;
    switch (rule.detector) {
      case 'any': return true;
      case 'payment-card': return card ??= hasPaymentCard(input.text);
      case 'iban': return iban ??= !ibanRanges(input.text).next().done;
      case 'phrase': return !!rule.phrase && (folded ??= input.text.toLowerCase()).includes(rule.phrase.toLowerCase());
      case 'attachment': return input.files.some(file => file.size >= (rule.minimumBytes ?? 0) &&
        (!rule.extension || file.name.toLowerCase().endsWith('.' + rule.extension)));
    }
  });
}
