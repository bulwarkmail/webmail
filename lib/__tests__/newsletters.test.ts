import { describe, it, expect, vi, beforeEach } from "vitest";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { Email, Mailbox } from "@/lib/jmap/types";
import { generateScript } from "@/lib/sieve/generator";
import { parseScript } from "@/lib/sieve/parser";
import {
  ensureNewsletterRouting,
  groupNewsletters,
  newsletterRule,
  newsletterUnsubscribe,
  loadNewsletterIssues,
  UNSUBSCRIBE_REQUESTED,
} from "@/lib/newsletters";

const filters = vi.hoisted(() => ({ read: vi.fn(), update: vi.fn() }));
vi.mock("@/lib/filters/account-filters", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/filters/account-filters")>()),
  readAccountFilters: filters.read,
  updateAccountFilters: filters.update,
}));

const inbox = { id: "in/box", name: "Inbox", role: "inbox" } as Mailbox;
const folder = { id: "news/letters", name: "Newsletters" } as Mailbox;
function client() {
  return {
    supportsSieve: vi.fn(() => true),
    getAccountId: () => "personal",
    getSieveAccounts: () => [{ id: "personal", isPrimary: true }],
    getMailboxes: vi.fn(async () => [inbox, folder]),
    createMailbox: vi.fn(async () => folder),
    queryEmailFields: vi.fn(async () => [{ id: "issue" }]),
    batchUpdateKeywords: vi.fn(async () => {}),
  } as unknown as IJMAPClient;
}
function issue(
  id: string,
  list: string,
  overrides: Partial<Email> = {},
): Email {
  return {
    id,
    threadId: id,
    receivedAt: "2026-12-01T09:00:00Z",
    mailboxIds: { [folder.id]: true },
    keywords: {},
    size: 0,
    hasAttachment: false,
    from: [{ name: "Weekly", email: "news@example.com" }],
    headers: {
      "List-Id": list,
      "List-Unsubscribe": "<mailto:leave@example.com?subject=unsubscribe>",
    },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  filters.read.mockResolvedValue({ parsed: { isOpaque: false, rules: [] } });
  filters.update.mockResolvedValue(null);
});

describe("newsletter routing", () => {
  it("generates round-trippable delivery rules for header presence with stop and fileinto", () => {
    const rule = newsletterRule(folder, [inbox, folder]);
    const script = generateScript([rule]);
    expect(script).toContain('header :matches "List-Id" "*"');
    expect(script).toContain('header :matches "List-Unsubscribe" "*"');
    expect(script).toContain("fileinto");
    expect(script).toContain("stop;");
    expect(parseScript(script).isOpaque).toBe(false);
    expect(parseScript(script).rules[0].id).toBe(rule.id);
  });

  it("coalesces setup and removes only Inbox membership using escaped pointers", async () => {
    const c = client();
    await Promise.all([ensureNewsletterRouting(c), ensureNewsletterRouting(c)]);
    expect(filters.update).toHaveBeenCalledTimes(1);
    expect(c.batchUpdateKeywords).toHaveBeenCalledWith(
      ["issue"],
      {
        "mailboxIds/news~1letters": true,
        "mailboxIds/in~1box": null,
      },
      "personal",
    );
    expect(c.createMailbox).not.toHaveBeenCalled();
    const modify = filters.update.mock.calls[0][2];
    const previous = { id: "previous", enabled: true };
    const rules = modify([previous], {});
    expect(rules[1]).toBe(previous);
    expect(modify(rules, { script: { isActive: true } })).toBeNull();
  });

  it("refuses unsupported or hand-edited filters before creating folders or moving mail", async () => {
    const c = client();
    filters.read.mockResolvedValue({ parsed: { isOpaque: true } });
    await expect(ensureNewsletterRouting(c)).rejects.toThrow("edited by hand");
    expect(c.createMailbox).not.toHaveBeenCalled();
    expect(c.batchUpdateKeywords).not.toHaveBeenCalled();
    vi.mocked(c.supportsSieve).mockReturnValue(false);
    await expect(ensureNewsletterRouting(c)).rejects.toThrow("server-side");
  });

  it("does not migrate mail when the filter save fails", async () => {
    const c = client();
    filters.update.mockRejectedValue(new Error("Save refused"));
    await expect(ensureNewsletterRouting(c)).rejects.toThrow("Save refused");
    expect(c.batchUpdateKeywords).not.toHaveBeenCalled();
  });

  it("loads the complete catalog and excludes spam, trash, drafts, and sent mail", async () => {
    const c = client();
    vi.mocked(c.getMailboxes).mockResolvedValue([
      inbox,
      folder,
      { id: "junk", role: "junk" } as Mailbox,
    ]);
    await loadNewsletterIssues(c);
    expect(c.queryEmailFields).toHaveBeenCalledWith(
      expect.objectContaining({
        operator: "AND",
        conditions: expect.arrayContaining([
          { operator: "NOT", conditions: [{ inMailbox: "junk" }] },
        ]),
      }),
      expect.arrayContaining(["header:List-Id"]),
      "personal",
      Number.MAX_SAFE_INTEGER,
    );
  });
});

describe("newsletter catalog and unsubscribe", () => {
  it("keeps separate lists from the same sender and groups List-Ids case-insensitively", () => {
    const groups = groupNewsletters([
      issue("a", "Weekly <weekly.example.com>"),
      issue("b", "Weekly <WEEKLY.example.com>", {
        keywords: { $seen: true, [UNSUBSCRIBE_REQUESTED]: true },
      }),
      issue("c", "Daily <daily.example.com>"),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({
      name: "Weekly",
      unread: 1,
      unsubscribeRequested: true,
    });
    expect(groups[0].issues).toHaveLength(2);
  });

  it("supports case-insensitive header names and sender fallback without classifying ordinary mail", () => {
    const groups = groupNewsletters([
      issue("a", "", {
        headers: { "list-unsubscribe": "<mailto:leave@example.com>" },
      }),
      issue("b", "", { headers: {} }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].issues).toHaveLength(1);
    expect(newsletterUnsubscribe(groups[0].issues[0])?.kind).toBe("mailto");
  });

  it("offers one-click only for trusted DKIM covering both unsubscribe headers", () => {
    const email = issue("a", "Weekly <weekly.example.com>", {
      authenticationResultsOnReceipt: true,
      authenticationResults: {
        dkim: { result: "pass", domain: "example.com", selector: "s1" },
      },
      headers: {
        "List-Unsubscribe": "<https://example.com/leave?token=abc>",
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        "DKIM-Signature":
          "v=1; d=example.com; s=s1; h=from:List-Unsubscribe:List-Unsubscribe-Post; b=signature",
      },
    });
    expect(newsletterUnsubscribe(email)?.kind).toBe("one-click");
    expect(
      newsletterUnsubscribe({
        ...email,
        headers: {
          ...email.headers,
          "dkim-signature": "d=example.com; s=s1; h=from",
        },
      })?.kind,
    ).toBe("website");
    expect(
      newsletterUnsubscribe({
        ...email,
        headers: {
          ...email.headers,
          "list-unsubscribe": "<https://another.example/leave>",
        },
      })?.kind,
    ).toBe("website");
    expect(
      newsletterUnsubscribe({ ...email, authenticationResultsOnReceipt: false })
        ?.kind,
    ).toBe("website");
    expect(
      newsletterUnsubscribe({ ...email, authenticationResults: undefined })
        ?.kind,
    ).toBe("website");
    expect(
      newsletterUnsubscribe({
        ...email,
        headers: {
          ...email.headers,
          "DKIM-Signature": "d=example.com; s=s1; h=from",
        },
      })?.kind,
    ).toBe("website");
  });

  it("prefers native mailto over an external website and rejects injected recipients", () => {
    expect(newsletterUnsubscribe(issue("a", "Weekly"))?.kind).toBe("mailto");
    expect(
      newsletterUnsubscribe(
        issue("a", "Weekly", {
          headers: {
            "List-Unsubscribe": "<mailto:leave@example.com,other@example.com>",
          },
        }),
      ),
    ).toBeNull();
  });
});
