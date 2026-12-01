import { describe, expect, it } from "vitest";
import type { Mailbox } from "@/lib/jmap/types";
import {
  isNewsletterMailbox,
  orderNewsletterMailbox,
} from "@/lib/newsletter-mailbox";

const folder = (id: string, fields: Partial<Mailbox> = {}) =>
  ({ id, name: id, ...fields }) as Mailbox;

describe("the Newsletters mail folder", () => {
  it("recognizes only the personal root folder, preserving nested and shared folders", () => {
    expect(isNewsletterMailbox(folder("news", { name: "Newsletters" }))).toBe(
      true,
    );
    expect(
      isNewsletterMailbox(
        folder("news", { name: "Newsletters", parentId: "work" }),
      ),
    ).toBe(false);
    expect(
      isNewsletterMailbox(
        folder("news", { name: "Newsletters", isShared: true }),
      ),
    ).toBe(false);
  });

  it("places Newsletters after Drafts while preserving the other folder order", () => {
    const folders = [
      folder("inbox", { role: "inbox" }),
      folder("drafts", { role: "drafts" }),
      folder("sent", { role: "sent" }),
      folder("news", { name: "Newsletters" }),
    ];
    expect(orderNewsletterMailbox(folders).map((item) => item.id)).toEqual([
      "inbox",
      "drafts",
      "news",
      "sent",
    ]);
  });
});
