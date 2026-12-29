import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const alice = { getAccountId: () => "account-a" };
  const bob = { getAccountId: () => "account-b" };
  const carol = { getAccountId: () => "account-c" };
  return {
    alice,
    bob,
    carol,
    apiFetch: vi.fn(),
    resyncWebPush: vi.fn(),
    authState: {
      client: alice as { getAccountId: () => string },
      activeAccountId: "alice",
      username: "alice@example.com",
      isAuthenticated: true,
      isDemoMode: false,
      connectedAccountsRevision: 0,
      getAllConnectedClients: () => new Map([["alice", alice], ["bob", bob], ["carol", carol]]),
    },
  };
});

vi.mock("next/navigation", () => ({ usePathname: () => "/en" }));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/hooks/use-config", () => ({ useConfig: () => ({ appName: "Webmail" }), getCachedConfig: () => null }));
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
import { setActiveClientLookup } from "@/stores/client-registry";
import { usePolicyStore } from "@/stores/policy-store";
import { useSettingsStore } from "@/stores/settings-store";

const NONE = { accounts: [], mailboxes: {} };
// Alice's own: Inbox only, and one of her folders muted.
const ALICE_MUTED = { accounts: [], mailboxes: { "account-a/folder-1": true } };

// Each login's own copy on the server: Alice's Inbox only with a muted
// folder, Bob's every folder with nothing muted. Carol has none here.
function serverCopies() {
  const copies: Record<string, unknown> = {
    "alice@example.com": { pushNotifyInboxOnly: true, notificationMutes: ALICE_MUTED },
    "bob@example.com": { pushNotifyInboxOnly: false, notificationMutes: NONE },
  };
  mocks.apiFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
    const user = (init?.headers as Record<string, string> | undefined)?.["x-settings-username"] ?? "";
    return new Response(JSON.stringify({ settings: copies[user] ?? null }), { status: 200, headers: { "Content-Type": "application/json" } });
  });
}

setActiveClientLookup(() => mocks.authState.client as never);

/** The login's settings load once it is active, and the sync goes on (resumeSettingsSync in stores/auth/identities.ts). */
async function loadSettings(username: string, serverUrl: string) {
  await useSettingsStore.getState().loadFromServer(username, serverUrl);
  useSettingsStore.getState().enableSync(username, serverUrl);
}

/** What the last renewal of each login sent. */
function lastSent() {
  const sent = new Map<unknown, Record<string, unknown>>();
  for (const [params] of mocks.resyncWebPush.mock.calls) sent.set(params.client, params);
  return sent;
}

describe("the push filter of a device with several logins", () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    localStorage.clear();
    Object.defineProperty(globalThis, "Notification", { configurable: true, value: { permission: "granted" } });
    mocks.resyncWebPush.mockReset().mockResolvedValue(false);
    mocks.authState.client = mocks.alice;
    mocks.authState.activeAccountId = "alice";
    mocks.authState.username = "alice@example.com";
    useAccountStore.setState({
      accounts: [
        { id: "alice", username: "alice@example.com", serverUrl: "https://mail-a.example.com" },
        { id: "bob", username: "bob@example.com", serverUrl: "https://mail-b.example.com" },
        { id: "carol", username: "carol@example.com", serverUrl: "https://mail-c.example.com" },
      ] as never,
      activeAccountId: "alice",
    });
    usePolicyStore.setState({ loaded: true, partial: false, source: "server", subjectPending: false });
    useSettingsStore.getState().disableSync();
    useSettingsStore.setState({ pushNotifyInboxOnly: false, notificationMutes: NONE });
    localStorage.removeItem("settings-sync-stamps");
    serverCopies();
    // Alice is signed in: her own settings are on screen.
    await loadSettings("alice@example.com", "https://mail-a.example.com");
  });

  afterEach(() => {
    vi.useRealTimers();
    useAccountStore.setState({ accounts: [] });
  });

  it("sends each login its own Inbox only and muted folders, before and after a switch", async () => {
    const { rerender } = render(<PushNotificationPrompt />);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });

    let sent = lastSent();
    expect(sent.get(mocks.alice)).toMatchObject({ inboxOnly: true, mutes: ALICE_MUTED, keepServerFilter: false });
    // Bob's and Carol's settings were not on screen here yet: their filters stay.
    expect(sent.get(mocks.bob)).toMatchObject({ keepServerFilter: true });
    expect(sent.get(mocks.carol)).toMatchObject({ keepServerFilter: true });

    // Switching to Bob makes him active and loads his own settings.
    mocks.resyncWebPush.mockClear();
    useSettingsStore.getState().disableSync();
    useAccountStore.setState({ activeAccountId: "bob" });
    mocks.authState.client = mocks.bob;
    mocks.authState.activeAccountId = "bob";
    mocks.authState.username = "bob@example.com";
    await act(async () => {
      await loadSettings("bob@example.com", "https://mail-b.example.com");
    });
    rerender(<PushNotificationPrompt />);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });

    sent = lastSent();
    // Alice keeps hers while Bob is active, and Bob gets his.
    expect(sent.get(mocks.alice)).toMatchObject({ inboxOnly: true, mutes: ALICE_MUTED, keepServerFilter: false });
    expect(sent.get(mocks.bob)).toMatchObject({ inboxOnly: false, mutes: NONE, keepServerFilter: false });
    expect(sent.get(mocks.carol)).toMatchObject({ keepServerFilter: true });
  });
});
