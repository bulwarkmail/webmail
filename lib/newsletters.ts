import { NEWSLETTER_HEADER_FILTER } from "@/lib/newsletter-message";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { Email, Mailbox } from "@/lib/jmap/types";
import type { FilterRule } from "@/lib/jmap/sieve-types";
import {
  OpaqueFiltersError,
  readAccountFilters,
  updateAccountFilters,
} from "@/lib/filters/account-filters";
import { extractListId, mailboxSievePath } from "@/lib/filters/quick-rules";
import { pointerToken } from "@/lib/jmap/patch-pointer";
import { parseUnsubscribeMailto, parseUnsubscribeUrls } from "@/lib/validation";

export const NEWSLETTER_RULE_ID = "bulwark-newsletters";
export const UNSUBSCRIBE_REQUESTED = "newsletter-unsubscribe-requested";

export function newsletterRule(
  folder: Mailbox,
  mailboxes: Mailbox[],
): FilterRule {
  return {
    id: NEWSLETTER_RULE_ID,
    name: "Route newsletters out of Inbox",
    enabled: true,
    matchType: "any",
    origin: "bulwark",
    stopProcessing: true,
    conditions: ["List-Id", "List-Unsubscribe"].map((headerName) => ({
      field: "header",
      headerName,
      comparator: "matches",
      value: "*",
    })),
    actions: [
      {
        type: "move",
        mailboxId: folder.id,
        value: mailboxSievePath(mailboxes, folder.id),
      },
    ],
  };
}

// One setup per client at a time, including React Strict Mode mounts.
const installing = new WeakMap<IJMAPClient, Promise<Mailbox>>();
export function ensureNewsletterRouting(client: IJMAPClient): Promise<Mailbox> {
  const existing = installing.get(client);
  if (existing) return existing;
  const pending = installRouting(client).finally(() =>
    installing.delete(client),
  );
  installing.set(client, pending);
  return pending;
}

async function installRouting(client: IJMAPClient): Promise<Mailbox> {
  if (!client.supportsSieve())
    throw new Error(
      "This account needs server-side mail filters to keep newsletters out of Inbox.",
    );
  const accountId = client.getAccountId();
  // Never install a rule in a delegated account or overwrite a hand-edited script.
  const sieveAccount = client
    .getSieveAccounts()
    .find((a) => a.id === accountId);
  if (!sieveAccount)
    throw new Error(
      "Server-side filters are unavailable for this mail account.",
    );
  const filters = await readAccountFilters(client, accountId);
  if (filters.parsed.isOpaque) throw new OpaqueFiltersError();
  const mailboxes = await client.getMailboxes(accountId);
  const savedRule = filters.parsed.rules.find(
    (r) => r.id === NEWSLETTER_RULE_ID,
  );
  const savedId = savedRule?.actions.find((a) => a.type === "move")?.mailboxId;
  let folder =
    mailboxes.find((m) => m.id === savedId && !m.role && !m.isShared) ??
    mailboxes.find(
      (m) => m.name === "Newsletters" && !m.parentId && !m.role && !m.isShared,
    );
  if (!folder) {
    folder = await client.createMailbox("Newsletters", undefined, accountId);
    mailboxes.push(folder);
  }
  const rule = newsletterRule(folder, mailboxes);
  await updateAccountFilters(client, accountId, (rules, current) => {
    const first = rules[0];
    if (
      first?.id === rule.id &&
      first.enabled &&
      first.stopProcessing &&
      first.matchType === rule.matchType &&
      !first.activeFrom &&
      !first.activeUntil &&
      !first.includeSpam &&
      first.conditions.length === rule.conditions.length &&
      first.conditions.every(
        (condition, i) =>
          condition.field === rule.conditions[i].field &&
          condition.headerName === rule.conditions[i].headerName &&
          condition.comparator === "matches" &&
          condition.value === "*",
      ) &&
      first.actions.length === 1 &&
      first.actions[0].type === "move" &&
      first.actions[0].mailboxId === folder.id &&
      first.actions[0].value === rule.actions[0].value &&
      current.script?.isActive
    )
      return null;
    return [rule, ...rules.filter((r) => r.id !== rule.id)];
  });
  // Remove only Inbox membership: preserve labels and any other filed copies.
  const inbox = mailboxes.find((m) => m.role === "inbox");
  if (inbox) {
    const rows = await client.queryEmailFields(
      {
        operator: "AND",
        conditions: [
          { inMailbox: inbox.id },
          NEWSLETTER_HEADER_FILTER,
          { notKeyword: "$junk" },
        ],
      },
      [],
      accountId,
      Number.MAX_SAFE_INTEGER,
    );
    for (let i = 0; i < rows.length; i += 100) {
      await client.batchUpdateKeywords(
        rows.slice(i, i + 100).map((r) => String(r.id)),
        {
          [`mailboxIds/${pointerToken(folder.id)}`]: true,
          [`mailboxIds/${pointerToken(inbox.id)}`]: null,
        },
        accountId,
      );
    }
  }
  return folder;
}

export interface Newsletter {
  id: string;
  name: string;
  address: string;
  issues: Email[];
  unread: number;
  unsubscribeRequested: boolean;
}

function headerValues(email: Email, name: string): string[] {
  return Object.entries(email.headers ?? {}).flatMap(([key, value]) =>
    key.toLowerCase() === name.toLowerCase()
      ? Array.isArray(value)
        ? value
        : typeof value === "string"
          ? [value]
          : []
      : [],
  );
}

function firstHeader(email: Email, name: string): string {
  return headerValues(email, name)[0] ?? "";
}

export function groupNewsletters(emails: Email[]): Newsletter[] {
  const groups = new Map<string, Newsletter>();
  for (const email of [...emails].sort((a, b) =>
    b.receivedAt.localeCompare(a.receivedAt),
  )) {
    const listId = extractListId(firstHeader(email, "List-Id"))?.toLowerCase();
    const address = email.from?.[0]?.email?.toLowerCase() ?? "";
    // List-Id distinguishes separate publications sent from the same address.
    const id = listId ? `list:${listId}` : `sender:${address}`;
    if (!listId && (!address || !firstHeader(email, "List-Unsubscribe")))
      continue;
    let group = groups.get(id);
    if (!group) {
      const label = firstHeader(email, "List-Id")
        .replace(/<[^<>]+>\s*$/, "")
        .trim();
      group = {
        id,
        name: label || email.from?.[0]?.name || listId || address,
        address,
        issues: [],
        unread: 0,
        unsubscribeRequested: false,
      };
      groups.set(id, group);
    }
    group.issues.push(email);
    if (!email.keywords.$seen) group.unread++;
    if (email.keywords[UNSUBSCRIBE_REQUESTED])
      group.unsubscribeRequested = true;
  }
  return [...groups.values()];
}

export async function loadNewsletterIssues(
  client: IJMAPClient,
): Promise<Email[]> {
  const accountId = client.getAccountId();
  const folders = await client.getMailboxes(accountId);
  const excluded = folders
    .filter((m) => ["junk", "trash", "sent", "drafts"].includes(m.role ?? ""))
    .map((m) => ({ inMailbox: m.id }));
  const records = await client.queryEmailFields(
    {
      operator: "AND",
      conditions: [
        NEWSLETTER_HEADER_FILTER,
        { notKeyword: "$junk" },
        ...(excluded.length ? [{ operator: "NOT", conditions: excluded }] : []),
      ],
    },
    [
      "size",
      "hasAttachment",
      "threadId",
      "mailboxIds",
      "keywords",
      "receivedAt",
      "from",
      "to",
      "cc",
      "subject",
      "preview",
      "header:List-Id",
      "header:List-Unsubscribe",
    ],
    accountId,
    Number.MAX_SAFE_INTEGER,
  );
  return records.map((record): Email => ({
    ...(record as Partial<Email>),
    id: String(record.id),
    threadId: String(record.threadId),
    receivedAt: String(record.receivedAt),
    mailboxIds: record.mailboxIds as Email["mailboxIds"],
    keywords: record.keywords as Email["keywords"],
    size: typeof record.size === "number" ? record.size : 0,
    hasAttachment: record.hasAttachment === true,
    headers: {
      "List-Id":
        typeof record["header:List-Id"] === "string"
          ? record["header:List-Id"]
          : "",
      "List-Unsubscribe":
        typeof record["header:List-Unsubscribe"] === "string"
          ? record["header:List-Unsubscribe"]
          : "",
    },
  }));
}

export function newsletterUnsubscribe(
  email: Email,
): { kind: "mailto" | "one-click" | "website"; url: string } | null {
  const urls = parseUnsubscribeUrls(firstHeader(email, "List-Unsubscribe"));
  if (urls.mailto && parseUnsubscribeMailto(urls.mailto))
    return { kind: "mailto", url: urls.mailto };
  const dkim = email.authenticationResults?.dkim;
  const signatures = headerValues(email, "DKIM-Signature");
  const signatureTags = signatures.map((signature) => {
    const tags: Record<string, string> = Object.fromEntries(
      signature.split(";").map((tag) =>
        tag
          .trim()
          .split(/=([\s\S]*)/)
          .slice(0, 2),
      ),
    );
    return tags;
  });
  const signed = [dkim, ...(dkim?.all ?? [])].some((result) => {
    if (result?.result !== "pass" || !result.domain || !result.selector)
      return false;
    const matching = signatureTags.filter(
      (tags) =>
        tags.d?.toLowerCase() === result.domain?.toLowerCase() &&
        tags.s === result.selector,
    );
    // Authentication-Results identifies a domain/selector, not the individual
    // signature. Ambiguous signatures must all cover both headers; otherwise
    // a forged second signature could borrow a passing first one's verdict.
    return (
      matching.length > 0 &&
      matching.every((tags) => {
        const covered = (tags.h ?? "")
          .toLowerCase()
          .split(":")
          .map((h) => h.trim());
        return (
          covered.includes("list-unsubscribe") &&
          covered.includes("list-unsubscribe-post")
        );
      })
    );
  });
  if (
    urls.http?.startsWith("https:") &&
    email.authenticationResultsOnReceipt &&
    signed &&
    headerValues(email, "List-Unsubscribe").length === 1 &&
    headerValues(email, "List-Unsubscribe-Post").length === 1 &&
    firstHeader(email, "List-Unsubscribe-Post").trim().toLowerCase() ===
      "list-unsubscribe=one-click"
  ) {
    return { kind: "one-click", url: urls.http };
  }
  return urls.http ? { kind: "website", url: urls.http } : null;
}
