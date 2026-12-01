import type { Email } from "@/lib/jmap/types";

export const NEWSLETTER_HEADER_FILTER = {
  operator: "OR",
  conditions: [{ header: ["List-Id"] }, { header: ["List-Unsubscribe"] }],
};

export const EXCLUDE_NEWSLETTERS_FILTER = {
  operator: "NOT",
  conditions: [NEWSLETTER_HEADER_FILTER],
};

export function isNewsletterEmail(email: Email | null | undefined): boolean {
  return !!email && Object.entries(email.headers ?? {}).some(([name, value]) =>
    ["list-id", "list-unsubscribe"].includes(name.toLowerCase()) &&
    (Array.isArray(value)
      ? value.some(header => !!header.trim())
      : typeof value === "string" && !!value.trim()),
  );
}

/** Broadcast mail without an explicit reply address should offer reading and forwarding, not a reply prompt. */
export function canReplyToEmail(email: Email | null | undefined): boolean {
  return !isNewsletterEmail(email) ||
    !!email?.replyTo?.some(address => !!address.email?.trim());
}
