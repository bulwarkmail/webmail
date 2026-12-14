import { sanitizeSignatureHtml } from '@/lib/email-sanitization';
import { htmlToPlainText } from '@/lib/html-to-text';

type Signature = { htmlSignature?: string; textSignature?: string } | null | undefined;

// Other clients can leave an empty paragraph or a break after clearing
// a signature. As in the identity editor, an image alone still counts.
export function withSignatureContent<T extends Signature>(identity: T): T {
  const html = identity?.htmlSignature;
  if (!html) return identity;
  const clean = sanitizeSignatureHtml(html);
  if (clean && (/<img\b/i.test(clean) || htmlToPlainText(clean).trim())) return identity;
  return { ...identity, htmlSignature: '' };
}

export function hasSignature(identity: Signature) {
  return !!(identity?.textSignature?.trim() || withSignatureContent(identity)?.htmlSignature);
}
