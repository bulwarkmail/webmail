import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PushPromptProvider, PushPromptSlot } from "../push-prompt-slot";
import { PushNotificationPrompt } from "../push-notification-prompt";
import { jmapSetError } from "@/lib/jmap/core/errors";
import { setNoThirdPartyTraffic } from "@/lib/third-party-mode";
import { EdgeDrawer } from "@/components/layout/edge-drawer";
import { useCornerInUse } from "@/hooks/use-corner-in-use";
import { useUIStore } from "@/stores/ui-store";

const mocks = vi.hoisted(() => ({
  pathname: "/en",
  appName: "Webmail",
  translate: vi.fn((key: string, _values?: Record<string, unknown>) => key),
  enabled: false,
  supported: true,
  enableWebPush: vi.fn(),
  hasStoredPushSubscription: vi.fn(),
  resyncWebPush: vi.fn(),
  authState: {
    client: { getAccountId: () => "account-1" } as {
      getAccountId: () => string;
    } | null,
    activeAccountId: "alice@mail.example.com",
    username: "alice@example.com",
    isAuthenticated: true,
    isDemoMode: false,
    connectedAccountsRevision: 0,
    // Login id -> client, as the auth store keeps it for the account switcher.
    connected: new Map<string, { getAccountId: () => string }>(),
    getAllConnectedClients: () => new Map(mocks.authState.connected),
  },
  accounts: [] as { id: string; username: string }[],
  noNotificationPrompt: false,
  settingsState: {
    emailNotificationsEnabled: true,
    pushRelayUrl: "",
    pushNotifyInboxOnly: false,
    notificationMutes: { accounts: [] as string[], mailboxes: {} as Record<string, boolean> },
  },
  policyState: {
    loaded: true,
    partial: false,
    source: "server" as "none" | "server" | "cache" | "fallback",
    policy: {
      pushRelayUrl: "https://notifications.relay.bulwarkmail.org",
      pushRelays: [] as { label: string; url: string }[],
      pushRelayUrlLocked: false,
    },
  },
}));

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.pathname,
}));

vi.mock("next-intl", () => ({
  useTranslations: () => mocks.translate,
}));

vi.mock("@/hooks/use-config", () => ({
  useConfig: () => ({ appName: mocks.appName }),
  getCachedConfig: () => null,
}));

vi.mock("@/stores/auth-store", () => ({
  useAuthStore: Object.assign(
    (selector: (state: typeof mocks.authState) => unknown) =>
      selector(mocks.authState),
    { getState: () => mocks.authState },
  ),
}));

vi.mock("@/stores/account-store", () => ({
  useAccountStore: { getState: () => ({ accounts: mocks.accounts }) },
}));

vi.mock("@/stores/settings-store", () => ({
  useSettingsStore: Object.assign(
    (selector: (state: typeof mocks.settingsState) => unknown) =>
      selector(mocks.settingsState),
    { getState: () => mocks.settingsState, subscribe: () => () => {} },
  ),
}));

vi.mock("@/stores/policy-store", () => ({
  usePolicyStore: (selector: (state: typeof mocks.policyState) => unknown) =>
    selector(mocks.policyState),
}));

vi.mock("@/hooks/use-device-policy", () => ({
  useDevicePolicy: () => ({ noNotificationPrompt: mocks.noNotificationPrompt }),
  useStrictestDevices: () => ({ noInstallPrompt: false }),
}));

vi.mock("@/lib/web-push", () => ({
  PUSH_REGISTRATION_CHANGE: "bulwark:push-registration-change",
  enableWebPush: mocks.enableWebPush,
  isWebPushSupported: () => mocks.supported,
  hasStoredPushSubscription: mocks.hasStoredPushSubscription,
  isLegacyPushDismissed: () => false,
  resyncWebPush: mocks.resyncWebPush,
}));

function setNotificationPermission(permission: NotificationPermission) {
  Object.defineProperty(window, "Notification", {
    configurable: true,
    value: { permission },
  });
  Object.defineProperty(globalThis, "Notification", {
    configurable: true,
    value: { permission },
  });
}

function Page() {
  return (
    <PushPromptProvider>
      <PushPromptSlot key={mocks.pathname} />
      <PushNotificationPrompt />
    </PushPromptProvider>
  );
}

async function flushRenewal() {
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
}

describe("PushNotificationPrompt", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    mocks.pathname = "/en";
    mocks.appName = "Webmail";
    mocks.translate.mockClear();
    mocks.supported = true;
    mocks.enabled = false;
    mocks.noNotificationPrompt = false;
    mocks.authState.activeAccountId = "alice@mail.example.com";
    mocks.authState.client = { getAccountId: () => "account-1" };
    mocks.authState.connectedAccountsRevision = 0;
    mocks.authState.connected = new Map([["alice@mail.example.com", mocks.authState.client]]);
    mocks.accounts = [{ id: "alice@mail.example.com", username: "alice@example.com" }];
    mocks.authState.username = "alice@example.com";
    mocks.authState.isAuthenticated = true;
    mocks.authState.isDemoMode = false;
    mocks.settingsState.emailNotificationsEnabled = true;
    mocks.settingsState.pushRelayUrl = "";
    mocks.settingsState.pushNotifyInboxOnly = false;
    mocks.settingsState.notificationMutes = { accounts: [], mailboxes: {} };
    mocks.policyState.loaded = true;
    mocks.policyState.partial = false;
    mocks.policyState.source = "server";
    mocks.policyState.policy.pushRelayUrl =
      "https://notifications.relay.bulwarkmail.org";
    mocks.policyState.policy.pushRelays = [];
    mocks.policyState.policy.pushRelayUrlLocked = false;
    mocks.enableWebPush.mockReset().mockResolvedValue({ subscriptionId: "sub-1" });
    mocks.hasStoredPushSubscription.mockReset().mockImplementation(() => mocks.enabled);
    mocks.resyncWebPush.mockReset().mockResolvedValue(false);
    setNotificationPermission("default");
    useUIStore.setState({ composingCount: 0 });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    Reflect.deleteProperty(navigator, "serviceWorker");
  });

  it("draws the question with the first page, before any renewal", () => {
    render(<Page />);
    expect(screen.getByText("title").closest("[data-push-prompt-slot]")).toBeInTheDocument();
  });

  it("does not read the push registration again when only the folder URL changes", () => {
    const slot = <PushPromptSlot />;
    mocks.pathname = "/en/mail/folder/inbox";
    const { rerender } = render(<PushPromptProvider>{slot}</PushPromptProvider>);
    expect(screen.getByText("title")).toBeInTheDocument();
    mocks.hasStoredPushSubscription.mockClear();
    mocks.pathname = "/en/mail/folder/trash";
    rerender(<PushPromptProvider>{slot}</PushPromptProvider>);
    expect(mocks.hasStoredPushSubscription).not.toHaveBeenCalled();

    mocks.pathname = "/en/settings";
    rerender(<PushPromptProvider>{slot}</PushPromptProvider>);
    expect(screen.queryByText("title")).not.toBeInTheDocument();
  });

  it("keeps the question in place across page changes", async () => {
    const { rerender } = render(<Page />);
    await flushRenewal();
    expect(screen.getByText("title")).toBeInTheDocument();
    mocks.pathname = "/en/calendar";
    rerender(<Page />);
    expect(screen.getByText("title")).toBeInTheDocument();
  });

  it.each([
    ["mail notifications", (off: boolean) => { mocks.settingsState.emailNotificationsEnabled = !off; }],
    ["device policy", (off: boolean) => { mocks.noNotificationPrompt = off; }],
    ["permission", (off: boolean) => setNotificationPermission(off ? "denied" : "default")],
    ["push registration", (on: boolean) => { mocks.enabled = on; }],
  ] as const)("hides immediately and stays hidden after a change to %s in Tabs", (_, update) => {
    mocks.pathname = "/en/pro";
    const { rerender } = render(<Page />);
    expect(screen.getByText("title")).toBeInTheDocument();
    try {
      update(true);
      rerender(<Page />);
      expect(screen.queryByText("title")).not.toBeInTheDocument();
    } finally {
      update(false);
    }
    mocks.pathname = "/en/calendar";
    rerender(<Page />);
    expect(screen.queryByText("title")).not.toBeInTheDocument();
  });

  it("does not reinsert the question after losing the full policy", () => {
    const { rerender } = render(<Page />);
    expect(screen.getByText("title")).toBeInTheDocument();
    mocks.policyState.partial = true;
    rerender(<Page />);
    expect(screen.queryByText("title")).not.toBeInTheDocument();
    mocks.policyState.partial = false;
    rerender(<Page />);
    expect(screen.queryByText("title")).not.toBeInTheDocument();
  });

  it("hides when the only relay becomes unavailable", () => {
    render(<Page />);
    expect(screen.getByText("title")).toBeInTheDocument();
    try {
      act(() => setNoThirdPartyTraffic(true));
      expect(screen.queryByText("title")).not.toBeInTheDocument();
    } finally {
      act(() => setNoThirdPartyTraffic(false));
    }
  });

  it("removes the question when Settings enables push in another pane", () => {
    mocks.pathname = "/en/pro";
    render(<Page />);
    expect(screen.getByText("title")).toBeInTheDocument();
    mocks.enabled = true;
    act(() => window.dispatchEvent(new Event("bulwark:push-registration-change")));
    expect(screen.queryByText("title")).not.toBeInTheDocument();
  });

  it("respects a dismissal made in another browser tab", () => {
    render(<Page />);
    expect(screen.getByText("title")).toBeInTheDocument();
    const key = "bulwark.push.onboarding.dismissed.v2.alice@mail.example.com";
    localStorage.setItem(key, "1");
    act(() => window.dispatchEvent(new StorageEvent("storage", { key, newValue: "1" })));
    expect(screen.queryByText("title")).not.toBeInTheDocument();
  });

  it("closes when the browser blocks permission during enable", async () => {
    mocks.enableWebPush.mockImplementationOnce(async () => {
      setNotificationPermission("denied");
      throw new Error("blocked");
    });
    render(<Page />);
    fireEvent.click(screen.getByText("enable"));
    await flushRenewal();
    expect(screen.queryByText("title")).not.toBeInTheDocument();
  });

  it("does not apply a disconnected account's state to the next login in Tabs", () => {
    mocks.pathname = "/en/pro";
    const { rerender } = render(<Page />);
    fireEvent.click(screen.getByText("not_now"));
    mocks.authState.client = null;
    rerender(<Page />);
    expect(screen.queryByText("title")).not.toBeInTheDocument();
    mocks.authState.activeAccountId = "bob@mail.example.com";
    mocks.authState.activeAccountId = "bob@mail.example.com";
    mocks.authState.client = { getAccountId: () => "account-2" };
    rerender(<Page />);
    expect(screen.getByText("title")).toBeInTheDocument();
  });

  it("defers a missing client without suppressing a later login", () => {
    mocks.authState.client = null;
    const { rerender } = render(<Page />);
    expect(screen.queryByText("title")).not.toBeInTheDocument();
    mocks.authState.client = { getAccountId: () => "account-1" };
    rerender(<Page />);
    expect(screen.queryByText("title")).not.toBeInTheDocument();
    mocks.authState.activeAccountId = "bob@mail.example.com";
    mocks.authState.activeAccountId = "bob@mail.example.com";
    mocks.authState.client = { getAccountId: () => "account-2" };
    rerender(<Page />);
    expect(screen.getByText("title")).toBeInTheDocument();
  });

  it("does not dismiss a login on a partial policy during an account switch", () => {
    mocks.policyState.partial = true;
    const { rerender } = render(<Page />);
    expect(screen.queryByText("title")).not.toBeInTheDocument();
    mocks.authState.activeAccountId = "bob@mail.example.com";
    mocks.authState.activeAccountId = "bob@mail.example.com";
    mocks.authState.client = { getAccountId: () => "account-2" };
    mocks.policyState.partial = false;
    rerender(<Page />);
    mocks.authState.activeAccountId = "alice@mail.example.com";
    mocks.authState.client = { getAccountId: () => "account-1" };
    rerender(<Page />);
    expect(screen.getByText("title")).toBeInTheDocument();
  });

  it("reacts to a browser permission change without a route change", async () => {
    const status = new EventTarget();
    Object.defineProperty(navigator, "permissions", {
      configurable: true, value: { query: async () => status },
    });
    try {
      render(<Page />);
      await flushRenewal();
      expect(screen.getByText("title")).toBeInTheDocument();
      setNotificationPermission("denied");
      act(() => status.dispatchEvent(new Event("change")));
      expect(screen.queryByText("title")).not.toBeInTheDocument();
    } finally {
      Reflect.deleteProperty(navigator, "permissions");
    }
  });

  it("leaves a late policy until the next load", async () => {
    mocks.policyState.loaded = false;
    const { rerender } = render(<Page />);
    expect(screen.queryByText("title")).not.toBeInTheDocument();
    mocks.policyState.loaded = true;
    rerender(<Page />);
    await flushRenewal();
    expect(screen.queryByText("title")).not.toBeInTheDocument();
    mocks.pathname = "/en/calendar";
    rerender(<Page />);
    expect(screen.queryByText("title")).not.toBeInTheDocument();
  });

  it("names the notification region and puts the phone dismiss button first", () => {
    render(<Page />);
    const region = screen.getByRole("region", { name: "title" });
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("title");
    expect(region.querySelector("button")).toHaveAccessibleName("dismiss_aria");
  });

  it("offers onboarding when the current account has no push subscription", async () => {
    render(<Page />);
    await flushRenewal();

    expect(screen.getByText("title").closest("[data-push-prompt-slot]")).toBeInTheDocument();
    expect(mocks.hasStoredPushSubscription).toHaveBeenCalledWith("alice@mail.example.com", "account-1");
  });

  it("names the app in the title with the configured APP_NAME", async () => {
    mocks.appName = "Acme Mail";
    render(<Page />);
    await flushRenewal();

    expect(mocks.translate).toHaveBeenCalledWith("title", { appName: "Acme Mail" });
  });

  it("names the app Bulwark in the title on a stock install", async () => {
    render(<Page />);
    await flushRenewal();

    expect(mocks.translate).toHaveBeenCalledWith("title", { appName: "Bulwark" });
  });

  it("enables push through the existing web-push flow", async () => {
    render(<Page />);
    await flushRenewal();

    await act(async () => {
      fireEvent.click(screen.getByText("enable"));
      await Promise.resolve();
    });

    expect(mocks.enableWebPush).toHaveBeenCalledWith({
      client: mocks.authState.client,
      loginId: "alice@mail.example.com",
      relayBaseUrl: "https://notifications.relay.bulwarkmail.org",
      accountLabel: "alice@example.com",
      inboxOnly: false,
      mutes: { accounts: [], mailboxes: {} },
      keepServerFilter: false,
    });
    expect(screen.queryByText("title")).not.toBeInTheDocument();
  });

  it("registers with the relay the user picked from the admin list", async () => {
    mocks.policyState.policy.pushRelays = [
      { label: "Company", url: "https://push.company.example" },
    ];
    mocks.settingsState.pushRelayUrl = "https://push.company.example";

    render(<Page />);
    await flushRenewal();

    await act(async () => {
      fireEvent.click(screen.getByText("enable"));
      await Promise.resolve();
    });

    expect(mocks.enableWebPush).toHaveBeenCalledWith(
      expect.objectContaining({ relayBaseUrl: "https://push.company.example" }),
    );
  });

  it("falls back to the default relay when the user's pick is no longer offered", async () => {
    mocks.settingsState.pushRelayUrl = "https://push.removed.example";

    render(<Page />);
    await flushRenewal();

    await act(async () => {
      fireEvent.click(screen.getByText("enable"));
      await Promise.resolve();
    });

    expect(mocks.enableWebPush).toHaveBeenCalledWith(
      expect.objectContaining({
        relayBaseUrl: "https://notifications.relay.bulwarkmail.org",
      }),
    );
  });

  it.each([
    [
      "forbidden",
      { type: "forbidden", description: "No access to one of the accounts in the emailPush map." },
      "error_forbidden",
    ],
    [
      "overQuota",
      { type: "overQuota", description: "There are too many subscriptions, please delete some before adding a new one." },
      "error_over_quota",
    ],
  ])("explains a %s refusal instead of showing the raw server error", async (_type, setError, key) => {
    mocks.enableWebPush.mockRejectedValue(
      jmapSetError(`PushSubscription/set create failed: ${setError.description}`, setError),
    );
    render(<Page />);
    await flushRenewal();

    await act(async () => {
      fireEvent.click(screen.getByText("enable"));
      await Promise.resolve();
    });

    expect(screen.getByRole("alert")).toHaveTextContent(key);
    expect(screen.getByRole("alert")).not.toHaveTextContent("emailPush");
  });

  it("does not render when push is already enabled", async () => {
    mocks.enabled = true;
    render(<Page />);
    await flushRenewal();

    expect(screen.queryByText("title")).not.toBeInTheDocument();
  });

  it("leaves a saved opt-in to renewal even while the browser subscription is missing (#1321)", async () => {
    mocks.enabled = true;
    mocks.resyncWebPush.mockResolvedValue(false);
    render(<Page />);
    expect(screen.queryByText("title")).not.toBeInTheDocument();
    await flushRenewal();
    expect(mocks.resyncWebPush).toHaveBeenCalled();
    expect(screen.queryByText("title")).not.toBeInTheDocument();
  });

  it("re-registers every login when the service worker reports a replaced subscription", async () => {
    const serviceWorker = new EventTarget();
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: serviceWorker });
    const bob = { getAccountId: () => "account-2" };
    mocks.authState.connected.set("bob@mail.example.com", bob);
    render(<Page />);
    await flushRenewal();
    mocks.resyncWebPush.mockClear();

    await act(async () => {
      serviceWorker.dispatchEvent(
        new MessageEvent("message", { data: { kind: "pushsubscriptionchange" } }),
      );
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(mocks.resyncWebPush.mock.calls.map(([p]) => [p.client, p.force])).toEqual([
      [mocks.authState.client, true],
      [bob, true],
    ]);
  });

  it("renews push for every connected login, not only the active one", async () => {
    // Push for bob was enabled from the all-accounts panel; he never becomes
    // the active account, so only this background pass keeps his
    // registration from hitting the server's 7-day expiry.
    const bob = { getAccountId: () => "account-2" };
    mocks.authState.connected.set("bob@mail.example.com", bob);
    mocks.accounts.push({ id: "bob@mail.example.com", username: "bob@example.com" });

    render(<Page />);
    await flushRenewal();

    expect(mocks.resyncWebPush).toHaveBeenCalledTimes(2);
    expect(mocks.resyncWebPush.mock.calls[0][0]).toMatchObject({
      client: mocks.authState.client,
      accountLabel: "alice@example.com",
    });
    expect(mocks.resyncWebPush.mock.calls[1][0]).toMatchObject({
      client: bob,
      accountLabel: "bob@example.com",
      relayBaseUrl: "https://notifications.relay.bulwarkmail.org",
    });
    // Only the explicit Enable button may start the interactive flow.
    expect(mocks.enableWebPush).not.toHaveBeenCalled();
  });

  it("renews the other logins again when the tab returns to the foreground", async () => {
    const bob = { getAccountId: () => "account-2" };
    mocks.authState.connected.set("bob@mail.example.com", bob);
    render(<Page />);
    await flushRenewal();
    mocks.resyncWebPush.mockClear();

    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.resyncWebPush.mock.calls.map(([p]) => p.client)).toEqual([
      mocks.authState.client,
      bob,
    ]);
  });

  it("reaches logins that finish connecting after the first pass", async () => {
    const { rerender } = render(<Page />);
    await flushRenewal();
    expect(mocks.resyncWebPush).toHaveBeenCalledTimes(1);

    // The background restore connects bob and bumps the revision.
    const bob = { getAccountId: () => "account-2" };
    mocks.authState.connected.set("bob@mail.example.com", bob);
    mocks.authState.connectedAccountsRevision = 1;
    rerender(<Page />);
    await flushRenewal();

    expect(mocks.resyncWebPush.mock.calls.map(([p]) => p.client)).toContain(bob);
  });

  it("sends a changed mute to every login right away, past the daily limit", async () => {
    const bob = { getAccountId: () => "account-2" };
    mocks.authState.connected.set("bob@mail.example.com", bob);
    const { rerender } = render(<Page />);
    await flushRenewal();
    mocks.resyncWebPush.mockClear();

    // An equal object from a settings sync is no change.
    mocks.settingsState.notificationMutes = { accounts: [], mailboxes: {} };
    rerender(<Page />);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(mocks.resyncWebPush).not.toHaveBeenCalled();

    const muted = { accounts: ["account-2"], mailboxes: {} };
    mocks.settingsState.notificationMutes = muted;
    rerender(<Page />);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });

    expect(mocks.resyncWebPush).toHaveBeenCalledTimes(2);
    for (const [params] of mocks.resyncWebPush.mock.calls) {
      expect(params).toMatchObject({ mutes: muted, force: true });
    }
    expect(mocks.resyncWebPush.mock.calls.map(([p]) => p.client)).toContain(bob);
  });

  it("sends a changed Inbox only to every login right away, past the daily limit", async () => {
    const bob = { getAccountId: () => "account-2" };
    mocks.authState.connected.set("bob@mail.example.com", bob);
    const { rerender } = render(<Page />);
    await flushRenewal();
    mocks.resyncWebPush.mockClear();

    mocks.settingsState.pushNotifyInboxOnly = true;
    rerender(<Page />);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });

    const forced = mocks.resyncWebPush.mock.calls.map(([p]) => p).filter((p) => p.force);
    expect(forced.map((p) => p.client)).toEqual([mocks.authState.client, bob]);
    for (const params of forced) expect(params).toMatchObject({ inboxOnly: true });
  });

  it("sends a filter loaded before the full policy arrives, even after today's renewal", async () => {
    mocks.policyState.partial = true;
    const { rerender } = render(<Page />);
    mocks.settingsState.pushNotifyInboxOnly = true;
    rerender(<Page />);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(mocks.resyncWebPush).not.toHaveBeenCalled();

    mocks.policyState.partial = false;
    rerender(<Page />);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(mocks.resyncWebPush).toHaveBeenCalledWith(
      expect.objectContaining({ inboxOnly: true, force: true }),
    );
  });

  it("uses the current logins when the filter changes just before switching accounts", async () => {
    const { rerender } = render(<Page />);
    mocks.settingsState.notificationMutes = { accounts: ["account-2"], mailboxes: {} };
    rerender(<Page />);
    const bob = { getAccountId: () => "account-2" };
    mocks.authState.client = bob;
    mocks.authState.username = "bob@example.com";
    mocks.authState.connected = new Map([["bob@mail.example.com", bob]]);
    rerender(<Page />);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });

    const forced = mocks.resyncWebPush.mock.calls.map(([p]) => p).filter((p) => p.force);
    expect(forced.map((p) => p.client)).toEqual([bob]);
    expect(forced[0].mutes).toEqual(mocks.settingsState.notificationMutes);
  });

  it("does not touch push in demo mode", async () => {
    mocks.authState.isDemoMode = true;
    render(<Page />);
    await flushRenewal();

    expect(mocks.resyncWebPush).not.toHaveBeenCalled();
  });

  it("does not render when the admin turned the notification prompt off (#1902)", async () => {
    mocks.noNotificationPrompt = true;
    setNotificationPermission("default");
    render(<Page />);
    await flushRenewal();
    expect(screen.queryByText("title")).not.toBeInTheDocument();
    expect(mocks.hasStoredPushSubscription).not.toHaveBeenCalled();
    // Push already on for the account is still renewed in the background.
    expect(mocks.resyncWebPush).toHaveBeenCalled();
  });

  it("does not render when browser notifications are blocked", async () => {
    setNotificationPermission("denied");
    render(<Page />);
    await flushRenewal();

    expect(mocks.hasStoredPushSubscription).not.toHaveBeenCalled();
    expect(screen.queryByText("title")).not.toBeInTheDocument();
  });

  it("does not render on the settings route", async () => {
    mocks.pathname = "/en/settings";
    render(<Page />);
    await flushRenewal();

    expect(screen.queryByText("title")).not.toBeInTheDocument();
  });

  it("persists the per-account don't-remind choice", async () => {
    const { unmount } = render(<Page />);
    await flushRenewal();
    fireEvent.click(screen.getByText("dont_remind"));

    expect(
      localStorage.getItem("bulwark.push.onboarding.dismissed.v2.alice@mail.example.com"),
    ).toBe("1");

    unmount();
    mocks.hasStoredPushSubscription.mockClear();
    render(<Page />);
    await flushRenewal();
    expect(mocks.hasStoredPushSubscription).not.toHaveBeenCalled();
  });

  it("keeps the session dismissal of every account that was dismissed", async () => {
    const { rerender } = render(<Page />);
    await flushRenewal();
    fireEvent.click(screen.getByText("not_now"));

    mocks.authState.activeAccountId = "bob@mail.example.com";
    mocks.authState.client = { getAccountId: () => "account-2" };
    rerender(<Page />);
    await flushRenewal();
    expect(screen.getByText("title")).toBeInTheDocument();
    fireEvent.click(screen.getByText("not_now"));

    mocks.authState.activeAccountId = "alice@mail.example.com";
    mocks.authState.client = { getAccountId: () => "account-1" };
    rerender(<Page />);
    await flushRenewal();
    expect(screen.queryByText("title")).not.toBeInTheDocument();
  });

  it("stays in place when composing starts and ends", async () => {
    render(<Page />);
    await flushRenewal();
    expect(screen.getByText("title")).toBeInTheDocument();

    act(() => useUIStore.getState().beginComposing());
    expect(screen.getByText("title")).toBeInTheDocument();

    act(() => useUIStore.getState().endComposing());
    expect(screen.getByText("title")).toBeInTheDocument();
  });

  it("stays in place when a form or preview opens", async () => {
    const Form = () => { useCornerInUse(); return null; };
    const { rerender } = render(<Page />);
    await flushRenewal();
    expect(screen.getByText("title")).toBeInTheDocument();

    rerender(<><Page /><Form /></>);
    expect(screen.getByText("title")).toBeInTheDocument();
  });

  it("stays in place while a drawer opens and closes", async () => {
    const page = (open: boolean) => <><Page /><EdgeDrawer open={open} onClose={() => {}}><button type="button">Inbox</button></EdgeDrawer></>;
    const { rerender } = render(page(true));
    await flushRenewal();
    expect(screen.getByText("title")).toBeInTheDocument();

    rerender(page(false));
    expect(screen.getByText("title")).toBeInTheDocument();
  });

  it("waits for the full policy before re-syncing push on a cold start (#2128)", async () => {
    // Before the session cookie is restored, /api/admin/policy answers with
    // the public subset (partial: true, empty relay list). With no third-party
    // traffic on, resolveActiveRelayUrl returns "" until the full policy lands.
    setNoThirdPartyTraffic(true);
    try {
      mocks.policyState.loaded = true;
      mocks.policyState.partial = true;
      mocks.policyState.source = "server";
      mocks.policyState.policy = {
        pushRelayUrl: "",
        pushRelays: [],
        pushRelayUrlLocked: false,
      };

      const { rerender } = render(<Page />);
      await flushRenewal();

      expect(mocks.resyncWebPush).not.toHaveBeenCalled();
      expect(mocks.hasStoredPushSubscription).not.toHaveBeenCalled();

      // A mute change before the full policy arrives must not trigger a resync
      // with an empty relay URL either.
      mocks.settingsState.notificationMutes = { accounts: ["account-1"], mailboxes: {} };
      rerender(<Page />);
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(mocks.resyncWebPush).not.toHaveBeenCalled();

      // Once the full policy lands, background re-sync runs with the org's
      // relay, after the short pause the waiting mute change takes.
      mocks.policyState.partial = false;
      mocks.policyState.policy = {
        pushRelayUrl: "https://push.company.example",
        pushRelays: [{ label: "Company", url: "https://push.company.example" }],
        pushRelayUrlLocked: true,
      };
      rerender(<Page />);
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });

      expect(mocks.resyncWebPush).toHaveBeenCalledTimes(1);
      expect(mocks.resyncWebPush).toHaveBeenCalledWith(
        expect.objectContaining({
          relayBaseUrl: "https://push.company.example",
        }),
      );
    } finally {
      act(() => setNoThirdPartyTraffic(false));
    }
  });

  it("does not re-sync push against a fallback policy after a failed fetch (#2128)", async () => {
    mocks.policyState.loaded = true;
    mocks.policyState.partial = false;
    mocks.policyState.source = "fallback";
    mocks.policyState.policy = {
      pushRelayUrl: "",
      pushRelays: [],
      pushRelayUrlLocked: false,
    };

    const { rerender } = render(<Page />);
    await flushRenewal();

    expect(mocks.resyncWebPush).not.toHaveBeenCalled();
    expect(mocks.hasStoredPushSubscription).not.toHaveBeenCalled();

    mocks.policyState.source = "server";
    mocks.policyState.policy = {
      pushRelayUrl: "https://push.company.example",
      pushRelays: [{ label: "Company", url: "https://push.company.example" }],
      pushRelayUrlLocked: true,
    };
    rerender(<Page />);
    await flushRenewal();

    expect(mocks.resyncWebPush).toHaveBeenCalledTimes(1);
    expect(mocks.resyncWebPush).toHaveBeenCalledWith(
      expect.objectContaining({
        relayBaseUrl: "https://push.company.example",
      }),
    );
  });
});
