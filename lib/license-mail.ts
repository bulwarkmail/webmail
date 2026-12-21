import type { Attachment as PostalMimeAttachment } from 'postal-mime';
import { stripBidiControls } from '@/lib/bidi';
import { getAttachmentContentBytes } from '@/lib/decoded-attachment';
import { getSenderVerification } from '@/lib/email-headers';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Email } from '@/lib/jmap/types';
import { MAX_LICENSE_TEXT_LENGTH, type InstalledLicenseView } from '@/lib/license/types';
import { PHISHING_KEYWORD } from '@/lib/phishing-report';

const BULWARK_LICENSE_DOMAIN = 'bulwarkmail.org';
const DOMAIN_LABELS = /^[a-z0-9.-]+$/;
const LICENSE_FORMAT = /^BWL[0-9]{1,3}$/;
const KID = /^[A-Za-z0-9_-]{1,32}$/;
const B64URL = /^[A-Za-z0-9_-]+$/;
const LICENSE_ID = /^lic_[A-Za-z0-9]{8,40}$/;
const PLAN = /^[a-z0-9-]{1,40}$/;

/** Minimal attachment shape accepted by the reader and conversation views. */
export interface LicenseAttachmentCandidate {
  name?: string | null;
  type?: string;
  size: number;
  blobId?: string;
  decryptedAttachment?: PostalMimeAttachment;
  tnefData?: Uint8Array;
  decoded?: {
    decryptedAttachment?: PostalMimeAttachment;
    tnefData?: Uint8Array;
  };
}

/**
 * Unverified preview of an attached licence file, used only for display and
 * comparing against the currently installed licence. The server always
 * verifies the cryptographic signature before installing.
 */
export interface LicensePreview {
  format: string;
  id: string | null;
  customer: string | null;
  plan: string | null;
  seats: number | null;
  hosts: string[];
  issuedAt: string | null;
  validUntil: string | null;
}

export type LicenseRelation = 'none' | 'same' | 'older' | 'different';

/**
 * Whether `email` is a non-draft, non-scheduled, non-phishing message from a
 * single `bulwarkmail.org` address without a failed/unverified sender check.
 */
export function isBulwarkLicenseSender(email: Email | null | undefined): boolean {
  if (!email) return false;
  if (email.keywords?.$draft === true) return false;
  if (email.isScheduled === true) return false;
  if (email.keywords?.[PHISHING_KEYWORD] === true) return false;

  const senders = email.from;
  if (!senders || senders.length !== 1) return false;

  const fromEmail = senders[0]?.email?.trim() ?? '';
  const at = fromEmail.lastIndexOf('@');
  if (at <= 0 || at === fromEmail.length - 1) return false;

  const domain = fromEmail.slice(at + 1).toLowerCase().replace(/\.$/, '');
  if (!DOMAIN_LABELS.test(domain)) return false;
  if (domain !== BULWARK_LICENSE_DOMAIN && !domain.endsWith(`.${BULWARK_LICENSE_DOMAIN}`)) {
    return false;
  }

  // Block spoofed or unverified From headers when Authentication-Results exist;
  // servers that omit Authentication-Results return null here and remain allowed.
  return getSenderVerification(email.authenticationResults, fromEmail) === null;
}

function hasReadableSource(attachment: LicenseAttachmentCandidate): boolean {
  return Boolean(
    attachment.blobId
    || attachment.decryptedAttachment
    || attachment.tnefData
    || attachment.decoded?.decryptedAttachment
    || attachment.decoded?.tnefData,
  );
}

/**
 * Returns the first readable `.lic` attachment within the licence size limit
 * on a valid Bulwark licence email, or null.
 */
export function findBulwarkLicenseAttachment<T extends LicenseAttachmentCandidate>(
  email: Email | null | undefined,
  attachments: readonly T[],
): T | null {
  if (!isBulwarkLicenseSender(email)) return null;
  for (const attachment of attachments) {
    const name = attachment.name?.trim().toLowerCase() ?? '';
    if (name.length <= 4 || !name.endsWith('.lic')) continue;
    if (attachment.size <= 0 || attachment.size > MAX_LICENSE_TEXT_LENGTH) continue;
    if (!hasReadableSource(attachment)) continue;
    return attachment;
  }
  return null;
}

/**
 * Reads the UTF-8 text of a licence attachment from decoded bytes, TNEF data,
 * or JMAP blob storage, enforcing `MAX_LICENSE_TEXT_LENGTH`.
 */
export async function readLicenseAttachmentText(
  attachment: LicenseAttachmentCandidate,
  blobClient: IJMAPClient | null | undefined,
  blobAccountId: string | undefined,
  signal?: AbortSignal,
): Promise<string> {
  let text: string;
  const decrypted = attachment.decryptedAttachment ?? attachment.decoded?.decryptedAttachment;
  const tnefData = attachment.tnefData ?? attachment.decoded?.tnefData;

  if (decrypted) {
    const bytes = getAttachmentContentBytes(decrypted);
    if (!bytes || bytes.byteLength === 0 || bytes.byteLength > MAX_LICENSE_TEXT_LENGTH) {
      throw new Error('Licence attachment could not be read.');
    }
    text = new TextDecoder('utf-8').decode(bytes);
  } else if (tnefData) {
    if (tnefData.byteLength === 0 || tnefData.byteLength > MAX_LICENSE_TEXT_LENGTH) {
      throw new Error('Licence attachment could not be read.');
    }
    text = new TextDecoder('utf-8').decode(tnefData);
  } else if (attachment.blobId && blobClient) {
    const blob = await blobClient.fetchBlob(
      attachment.blobId,
      attachment.name || 'license.lic',
      attachment.type || 'text/plain',
      blobAccountId,
      signal ? { signal } : undefined,
    );
    if (blob.size === 0 || blob.size > MAX_LICENSE_TEXT_LENGTH) {
      throw new Error('Licence attachment is empty or too large.');
    }
    text = await blob.text();
  } else {
    throw new Error('No readable licence attachment source.');
  }

  if (!text.trim() || text.length > MAX_LICENSE_TEXT_LENGTH) {
    throw new Error('Licence attachment is empty or too large.');
  }
  return text;
}

function extractLicenseText(input: string): string {
  return input
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .join('');
}

function decodeBase64urlUtf8(input: string): string | null {
  if (!B64URL.test(input)) return null;
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLength = (4 - (padded.length % 4)) % 4;
  try {
    const binary = atob(padded + '='.repeat(padLength));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value));
}

/**
 * Parses basic metadata out of a `BWL*.<kid>.<payload>.<sig>` licence file for
 * display and comparison only. Never trusted for authenticity.
 */
export function parseLicensePreview(input: string): LicensePreview | null {
  if (typeof input !== 'string' || input.length > MAX_LICENSE_TEXT_LENGTH) return null;
  const text = extractLicenseText(input);
  if (!text) return null;

  const parts = text.split('.');
  if (parts.length !== 4) return null;

  const [prefix, kid, payloadPart, signaturePart] = parts;
  if (!LICENSE_FORMAT.test(prefix) || !kid || !payloadPart || !signaturePart) return null;

  if (prefix !== 'BWL1' && prefix !== 'BWL2') {
    return {
      format: prefix,
      id: null,
      customer: null,
      plan: null,
      seats: null,
      hosts: [],
      issuedAt: null,
      validUntil: null,
    };
  }

  if (!KID.test(kid) || !B64URL.test(payloadPart) || !B64URL.test(signaturePart)) return null;

  const jsonText = decodeBase64urlUtf8(payloadPart);
  if (!jsonText) return null;

  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const r = raw as Record<string, unknown>;
  if (r.v !== 1) return null;
  if (typeof r.id !== 'string' || !LICENSE_ID.test(r.id)) return null;
  if (typeof r.customer !== 'string' || !r.customer.trim() || r.customer.length > 200) return null;
  const customer = stripBidiControls(r.customer.trim());
  if (!customer) return null;
  if (typeof r.plan !== 'string' || !PLAN.test(r.plan)) return null;
  if (r.seats !== null && (typeof r.seats !== 'number' || !Number.isInteger(r.seats) || r.seats < 1 || r.seats > 10_000_000)) {
    return null;
  }
  if (!Array.isArray(r.hosts) || r.hosts.length > 50 || !r.hosts.every((h) => typeof h === 'string')) {
    return null;
  }
  if (!isIsoDate(r.issuedAt) || !isIsoDate(r.validUntil)) return null;

  return {
    format: prefix,
    id: r.id,
    customer,
    plan: r.plan,
    seats: r.seats,
    hosts: r.hosts as string[],
    issuedAt: r.issuedAt,
    validUntil: r.validUntil,
  };
}

/** Compares an attached licence preview against the currently installed licence. */
export function compareWithInstalledLicense(
  installed: Pick<InstalledLicenseView, 'id' | 'issuedAt'> | null | undefined,
  preview: LicensePreview | null | undefined,
): LicenseRelation {
  if (!installed) return 'none';
  if (!preview || !preview.id || installed.id !== preview.id) return 'different';

  const installedIssued = Date.parse(installed.issuedAt);
  const previewIssued = preview.issuedAt ? Date.parse(preview.issuedAt) : Number.NaN;
  if (Number.isNaN(installedIssued) || Number.isNaN(previewIssued)) return 'same';
  if (previewIssued < installedIssued) return 'older';
  if (previewIssued === installedIssued) return 'same';
  return 'different';
}
