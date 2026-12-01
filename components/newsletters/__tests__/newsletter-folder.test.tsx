import React from "react";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  act,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { Email } from "@/lib/jmap/types";

const mocks = vi.hoisted(() => ({
  auth: { client: null as unknown, isAuthenticated: true, checkAuth: vi.fn() },
  open: vi.fn(),
  load: vi.fn(),
  setup: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  external: vi.fn(),
  t: (key: string) => key,
}));
vi.mock("next-intl", () => ({
  useTranslations: () => mocks.t,
  useFormatter: () => ({ dateTime: () => "Dec 1" }),
}));
vi.mock("@/components/email/email-list", () => ({
  EmailList: ({
    emails,
    onEmailSelect,
  }: {
    emails: Email[];
    onEmailSelect: (email: Email) => void;
  }) => (
    <div data-testid="native-mail-list">
      {emails.map((email) => (
        <button key={email.id} onClick={() => onEmailSelect(email)}>
          {email.subject}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("@/components/ui/confirm-dialog", () => ({
  ConfirmDialog: ({
    isOpen,
    onConfirm,
  }: {
    isOpen: boolean;
    onConfirm: () => void;
  }) =>
    isOpen ? <button onClick={onConfirm}>Confirm unsubscribe</button> : null,
}));
vi.mock("@/stores/toast-store", () => ({
  toast: { success: mocks.success, error: mocks.error },
}));
vi.mock("@/lib/plugin-hook-result", () => ({
  openExternalLink: mocks.external,
}));
vi.mock("@/lib/newsletters", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/newsletters")>()),
  loadNewsletterIssues: mocks.load,
  ensureNewsletterRouting: mocks.setup,
}));

import { NewsletterFolder } from "../newsletter-folder";
function NewsletterApp() {
  return (
    <NewsletterFolder
      client={mocks.auth.client as IJMAPClient}
      onOpenIssue={mocks.open}
    />
  );
}

const email: Email = {
  id: "issue",
  threadId: "thread",
  receivedAt: "2026-12-01T09:00:00Z",
  mailboxIds: { newsletters: true },
  keywords: {},
  size: 0,
  hasAttachment: false,
  from: [{ name: "Weekly", email: "news@example.com" }],
  to: [{ email: "subscriber@example.com" }],
  subject: "This week in design",
  headers: {
    "List-Id": "Weekly <weekly.example.com>",
    "List-Unsubscribe":
      "<mailto:leave@example.com?subject=unsubscribe&body=Remove%20me>",
  },
};
function makeClient() {
  return {
    getAccountId: () => "personal",
    getEmail: vi.fn(async () => email),
    markAsRead: vi.fn(async () => {}),
    getIdentities: vi.fn(async () => [
      { id: "wrong", email: "other@example.com" },
      { id: "subscriber", email: "subscriber@example.com", name: "Subscriber" },
    ]),
    sendEmail: vi.fn(async () => {}),
    batchUpdateKeywords: vi.fn(async () => {}),
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.client = makeClient();
  mocks.open.mockResolvedValue("opened");
  mocks.load.mockResolvedValue([email]);
  mocks.setup.mockResolvedValue({ id: "newsletters" });
});

describe("newsletter reading and subscriptions", () => {
  it("toggles the publication menu closed when its trigger is clicked again", async () => {
    render(<NewsletterApp />);
    await screen.findByText("This week in design");
    const trigger = screen.getByRole("button", { name: "choose_publication" });
    fireEvent.click(trigger);
    await screen.findByRole("menu");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    fireEvent.mouseDown(trigger);
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("dismisses the publication menu on an outside click but keeps inside clicks open", async () => {
    render(<NewsletterApp />);
    await screen.findByText("This week in design");
    const trigger = screen.getByRole("button", { name: "choose_publication" });
    fireEvent.click(trigger);
    const menu = await screen.findByRole("menu");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    fireEvent.mouseDown(menu);
    expect(screen.getByRole("menu")).toBe(menu);
    fireEvent.mouseDown(screen.getByRole("searchbox", { name: "search" }));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("opens issues through the parent mail reader without adding an app shell", async () => {
    render(<NewsletterApp />);
    fireEvent.click(await screen.findByText("This week in design"));
    await waitFor(() => expect(mocks.open).toHaveBeenCalledWith(email));
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(
      (mocks.auth.client as ReturnType<typeof makeClient>).getEmail,
    ).not.toHaveBeenCalled();
    expect(
      (mocks.auth.client as ReturnType<typeof makeClient>).markAsRead,
    ).not.toHaveBeenCalled();
  });

  it("shows subscriptions and sends native unsubscribe from the recipient identity after confirmation", async () => {
    const client = mocks.auth.client as ReturnType<typeof makeClient>;
    render(<NewsletterApp />);
    await screen.findByText("This week in design");
    fireEvent.click(screen.getByRole("tab", { name: /publications/ }));
    fireEvent.click(screen.getByRole("button", { name: "unsubscribe" }));
    fireEvent.click(await screen.findByText("Confirm unsubscribe"));
    await waitFor(() =>
      expect(client.sendEmail).toHaveBeenCalledWith(
        ["leave@example.com"],
        "unsubscribe",
        "Remove me",
        undefined,
        undefined,
        "subscriber",
        "subscriber@example.com",
        undefined,
        "Subscriber",
      ),
    );
    await waitFor(() =>
      expect(mocks.success).toHaveBeenCalledWith("requested"),
    );
    expect(client.batchUpdateKeywords).toHaveBeenCalledWith(
      ["issue"],
      { "keywords/newsletter-unsubscribe-requested": true },
      "personal",
    );
  });

  it("does not record an unsubscribe when submission fails", async () => {
    const client = mocks.auth.client as ReturnType<typeof makeClient>;
    client.sendEmail.mockRejectedValue(new Error("Rejected"));
    render(<NewsletterApp />);
    await screen.findByText("This week in design");
    fireEvent.click(screen.getByRole("tab", { name: /publications/ }));
    fireEvent.click(screen.getByRole("button", { name: "unsubscribe" }));
    fireEvent.click(await screen.findByText("Confirm unsubscribe"));
    await waitFor(() =>
      expect(mocks.error).toHaveBeenCalledWith("unsubscribe_error"),
    );
    expect(client.batchUpdateKeywords).not.toHaveBeenCalled();
    expect(mocks.success).not.toHaveBeenCalled();
  });

  it("opens website-only unsubscribe without recording a cancellation", async () => {
    const client = mocks.auth.client as ReturnType<typeof makeClient>;
    client.getEmail.mockResolvedValue({
      ...email,
      headers: { "List-Unsubscribe": "<https://publisher.example/leave>" },
    });
    render(<NewsletterApp />);
    await screen.findByText("This week in design");
    fireEvent.click(screen.getByRole("tab", { name: /publications/ }));
    fireEvent.click(screen.getByRole("button", { name: "unsubscribe" }));
    fireEvent.click(await screen.findByText("Confirm unsubscribe"));
    await waitFor(() =>
      expect(mocks.external).toHaveBeenCalledWith({
        href: "https://publisher.example/leave",
        target: "_blank",
      }),
    );
    expect(client.sendEmail).not.toHaveBeenCalled();
    expect(client.batchUpdateKeywords).not.toHaveBeenCalled();
    expect(mocks.success).not.toHaveBeenCalled();
  });

  it("discards a delayed catalog after switching the folder account", async () => {
    let resolve!: (value: Email[]) => void;
    const pending = new Promise<Email[]>((done) => {
      resolve = done;
    });
    const oldClient = mocks.auth.client;
    mocks.load.mockImplementation((client) =>
      client === oldClient ? pending : Promise.resolve([]),
    );
    const { rerender } = render(<NewsletterApp />);
    mocks.auth.client = makeClient();
    rerender(<NewsletterApp />);
    resolve([email]);
    await waitFor(() =>
      expect(screen.getByTestId("native-mail-list").textContent).toBe(""),
    );
    expect(screen.queryByText("This week in design")).toBeNull();
    expect(mocks.open).not.toHaveBeenCalled();
  });
});
