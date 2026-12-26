import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const alice = { getAccountId: () => "account-a" };
  const bob = { getAccountId: () => "account-b" };
  return {
    alice,
    bob,
    apiFetch: vi.fn(),
    resyncWebPush: vi.fn(),
    authState: {
      client: alice as { getAccountId: () => string },
      username: "alice@example.com",
      isAuthenticated: true,
      isDemoMode: false,
      connectedAccountsRevision: 0,
      getAllConnectedClients: () => new Map([["alice", alice], ["bob", bob]]),
    },
  };
});

vi.mock("next/navigation", () => ({ usePathname: () => "/en" }));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/hooks/use-config", () => ({ useConfig: () => ({ appName: "Webmail" }) }));
vi.mock("@/hooks/use-device-policy", () => ({
  useDevicePolicy: () => ({ noNotificationPrompt: true }),
  useStrictestDevices: () => ({ noInstallPrompt: false }),
}));
vi.mock("@/lib/browser-navigation", () => ({ apiFetch: mocks.apiFetch }));
vi.mock("@/stores/auth-store", () => ({
  useAuthStore: Object.assign(
    (selector: (state: typeof mocks.authState) => unknown) => selector(mocks.authState),
    { getState: () => mocks.authState },
  ),
}));
vi.mock("@/lib/web-push", () => ({
  enableWebPush: vi.fn(),
  isWebPushSupported: () => true,
  isWebPushEnabled: async () => true,
  resyncWebPush: mocks.resyncWebPush,
  waitForWebPushResync: async () => undefined,
}));

import { PushNotificationPrompt } from "../push-notification-prompt";
import { useAccountStore } from "@/stores/account-store";
import { usePolicyStore } from "@/stores/policy-store";
import { useSettingsStore } from "@/stores/settings-store";

// Folders muted on this device, of both logins.
const MUTED = { accounts: [], mailboxes: { "account-a/folder-1": true, "account-b/folder-2": true } };

// Bob's settings on the server, stored before he chose anything about push.
function bobsSettings() {
  mocks.apiFetch.mockImplementation(async () => new Response(
    JSON.stringify({ settings: { pushNotifyInboxOnly: false, notificationMutes: { accounts: [], mailboxes: {} } } }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  ));
}

describe("the push filter of a device with several logins", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    Object.defineProperty(globalThis, "Notification", { configurable: true, value: { permission: "granted" } });
    mocks.resyncWebPush.mockReset().mockResolvedValue(false);
    mocks.authState.client = mocks.alice;
    mocks.authState.username = "alice@example.com";
    useAccountStore.setState({ accounts: [{ id: "alice", username: "alice@example.com" }, { id: "bob", username: "bob@example.com" }] as never });
    usePolicyStore.setState({ loaded: true, partial: false, source: "server" });
    useSettingsStore.getState().disableSync();
    useSettingsStore.setState({ pushNotifyInboxOnly: true, notificationMutes: MUTED });
    // The settings on screen are Alice's.
    localStorage.setItem("settings-sync-owner", "alice@example.com@mail-a.example.com");
    bobsSettings();
  });

  afterEach(() => {
    vi.useRealTimers();
    useAccountStore.setState({ accounts: [] });
  });

  it("keeps Inbox only and the muted folders in both logins' filters after a switch to the other login", async () => {
    const { rerender } = render(<PushNotificationPrompt />);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });

    // Switching to Bob makes him active and loads his settings.
    mocks.authState.client = mocks.bob;
    mocks.authState.username = "bob@example.com";
    await act(async () => {
      await useSettingsStore.getState().loadFromServer("bob@example.com", "https://mail-b.example.com");
    });
    rerender(<PushNotificationPrompt />);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });

    const written = mocks.resyncWebPush.mock.calls.map(([params]) => params);
    // Both logins, before and after the switch.
    expect(written.filter((p) => p.client === mocks.alice).length).toBeGreaterThanOrEqual(2);
    expect(written.filter((p) => p.client === mocks.bob).length).toBeGreaterThanOrEqual(2);
    for (const params of written) expect(params).toMatchObject({ inboxOnly: true, mutes: MUTED });
  });
});
