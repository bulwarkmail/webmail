import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { setActiveClientLookup, setClientLookup } from './client-registry';
import { onAccountRemoved, useAccountStore } from './account-store';
import { forgetNotificationFilter } from './notification-filter-store';
import { usePolicyStore } from './policy-store';
import { policySubjectForClient } from '@/lib/admin/policy-subject';
import { getDesktopPolicy, onDesktopPolicyChange } from '@/lib/desktop/policy';
import { planForRefusedAccounts } from '@/lib/desktop/refused-accounts';
import { clearDesktopCrashFiles, clearKeystoreGrants, noteDesktopCertificateAccount } from '@/lib/desktop/keystore-grants';
import { isAppLockOn } from '@/lib/app-lock/state';
import { onSlotRefused } from '@/lib/auth/slot-account';
import { onSignInGoneElsewhere } from '@/lib/auth/slot-sign-ins';
import { forgetOpenTabs, onSignedOutElsewhere } from '@/lib/sign-out-cleanup';
import { authHooks } from '@/lib/plugin-hooks';
import { cancelAllDialogs } from '@/lib/plugin-sandbox/host-dialog';
import { cancelConsents } from '@/lib/plugin-sandbox/consent';
import { cancelConnect } from '@/lib/plugin-sandbox/connect-dialog';
import { isPopoutWindow, mainWindowStorage } from '@/lib/popout/window-role';
import type { AuthState } from './auth/types';
import { clients } from './auth/connected-clients';
import { clearRefreshTimer } from './auth/refresh-schedule';
import { forgetCalendarSubscriptions, forgetLoginRows } from './auth/account-eviction';
import { leaveForRefusedServer, navigateToLogin, noteSignedInThisPage } from './auth/login-redirect';
import { signInActions } from './auth/sign-in';
import { demoActions } from './auth/demo-session';
import { tokenRefreshActions } from './auth/token-refresh';
import { signOutActions } from './auth/sign-out';
import { accountSwitchActions } from './auth/account-switch';
import { leaveLostSlot, leaveSignedOutElsewhere } from './auth/signed-out-elsewhere';
import { startUpActions } from './auth/start-up';
import { followLoginNews } from './auth/refused-password';
import { sharedSessionActions } from './auth/shared-session';
import { identityActions } from './auth/identities';

/*
 * The auth store: who is signed in, with which client, and the actions that
 * change that. The actions live in stores/auth/, one module per job.
 */

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      isAuthenticated: false,
      isLoading: false,
      error: null,
      signInRetryAt: null,
      isRateLimited: false,
      rateLimitUntil: null,
      serverUrl: null,
      username: null,
      client: null,
      identities: [],
      primaryIdentity: null,
      authMode: 'basic',
      rememberMe: false,
      accessToken: null,
      tokenExpiresAt: null,
      connectionLost: false,
      activeAccountId: null,
      isDemoMode: false,
      connectedAccountsRevision: 0,
      restoringAccounts: false,

      ...signInActions(set, get),
      ...demoActions(set, get),
      ...tokenRefreshActions(set, get),
      ...signOutActions(set, get),
      ...accountSwitchActions(set, get),
      ...startUpActions(set, get),
      ...sharedSessionActions(set, get),
      ...identityActions(set, get),

      clearError: () => set({ error: null }),

      getClientForAccount: (accountId: string) => {
        return clients.get(accountId);
      },

      getAllConnectedClients: () => {
        return new Map(clients);
      },
    }),
    {
      name: 'auth-storage',
      storage: createJSONStorage(mainWindowStorage),
      partialize: (state) => {
        // Don't persist unauthenticated state - prevents resurrecting stale sessions
        if (!state.isAuthenticated) return {};
        return {
          serverUrl: state.serverUrl,
          username: state.username,
          authMode: state.authMode,
          isAuthenticated: (state.authMode === 'oauth' || state.rememberMe)
            ? state.isAuthenticated
            : undefined,
          rememberMe: state.rememberMe,
          activeAccountId: state.activeAccountId,
        };
      },
    }
  )
);

// Expose getClientForAccount to the calendar/contact stores via a small
// shared registry - see [[stores/client-registry]] for rationale.
setClientLookup((accountId) => useAuthStore.getState().getClientForAccount(accountId));
setActiveClientLookup(() => useAuthStore.getState().client);

// Not every way out runs the login's clean-up (lib/login-leftovers.ts): a
// reload drops a login without "Remember me", and a session that ran out
// leaves a remembered one listed. Logins an impersonation sets aside aren't
// removed: they come back.
onAccountRemoved(forgetNotificationFilter);

// A page somebody is signed in to holds to the strict device rules when it can't
// get the organisation's policy; the sign-in page and the demo don't.
const underAPolicy = (state: AuthState) => state.isAuthenticated && !state.isDemoMode;
if (underAPolicy(useAuthStore.getState())) usePolicyStore.getState().setSignedIn(true);

// Before signing in, the server only hands out the public part of the admin
// policy; fetch the rest once a session exists.
useAuthStore.subscribe((state, prev) => {
  if (underAPolicy(state) !== underAPolicy(prev)) usePolicyStore.getState().setSignedIn(underAPolicy(state));
  if (state.isAuthenticated && !prev.isAuthenticated) void usePolicyStore.getState().refreshIfPartial();
  if (underAPolicy(state) && prev.activeAccountId && state.activeAccountId && state.activeAccountId !== prev.activeAccountId) {
    usePolicyStore.getState().keepCopyFor(state.activeAccountId);
  }
});

// Domain and group scopes follow the active account. setPolicySubject skips
// the work when the account's address and groups stayed the same.
let policySubjectRequest = 0;
useAuthStore.subscribe((state, prev) => {
  if (
    state.client === prev.client
    && state.activeAccountId === prev.activeAccountId
    && state.isAuthenticated === prev.isAuthenticated
    && state.connectedAccountsRevision === prev.connectedAccountsRevision
  ) return;
  const request = ++policySubjectRequest;
  if (!state.isAuthenticated || !state.client) {
    usePolicyStore.getState().setPolicySubject(null);
    return;
  }
  usePolicyStore.getState().setSubjectPending(true);
  void policySubjectForClient(state.client).then(async (subject) => {
    if (request !== policySubjectRequest) return;
    // The server sends only the scopes of the domains signed in when the
    // policy was fetched; an account of another domain may have its own.
    if (subject && !usePolicyStore.getState().coversAddress(subject.email)) {
      await usePolicyStore.getState().fetchPolicy();
      if (request !== policySubjectRequest) return;
    }
    usePolicyStore.getState().setPolicySubject(subject);
  }).catch(() => {
    if (request === policySubjectRequest) usePolicyStore.getState().setPolicySubject(null);
  });
});

// What's refused now, as of this page's start too: a reload to the login page mustn't
// forget that an account is waiting, or it wouldn't come back when it's allowed again.
let refusedAccounts = new Set<string>();

/**
 * The device's OS policy took a server off its list, or put one back. A refused account
 * stops: no client, no push, no renewals, and with no client its store has nothing to
 * sync through. It isn't signed out: cookies, outbox and mail stay. The active one moves
 * to the next allowed account, or to the login page.
 */
export function applyDesktopServerPolicy(): void {
  const auth = useAuthStore.getState();
  const accounts = useAccountStore.getState().accounts;
  const plan = planForRefusedAccounts(accounts, auth.activeAccountId, getDesktopPolicy());
  for (const id of plan.stop) {
    clearRefreshTimer(id);
    const client = clients.get(id);
    if (client) {
      forgetCalendarSubscriptions(client);
      try { client.disconnect(); } catch { /* noop */ }
      clients.delete(id);
    }
    useAccountStore.getState().updateAccount(id, { isConnected: false });
    // Its rows and its folder on screen go, as when it is removed: with no
    // client, nothing done to them could reach its server.
    if (id !== auth.activeAccountId) forgetLoginRows(useAuthStore.setState, id, auth.client);
  }
  const returned = [...refusedAccounts].filter((id) => !plan.refused.includes(id));
  refusedAccounts = new Set(plan.refused);

  if (plan.activeRefused) {
    if (plan.next) void auth.switchAccount(plan.next);
    else {
      useAuthStore.setState({ client: null, isAuthenticated: false });
      leaveForRefusedServer();
    }
    return;
  }
  // Allowed again. With nobody signed in the start-up path restores it from its cookies;
  // otherwise it shows in the switcher again and connects when switched to.
  if (returned.length > 0 && !auth.client) window.location.replace('/');
}

if (typeof window !== 'undefined') {
  refusedAccounts = new Set(planForRefusedAccounts(useAccountStore.getState().accounts, null, getDesktopPolicy()).refused);
  onDesktopPolicyChange(applyDesktopServerPolicy);
}

// See canEnterLoginInPlace. A page that starts behind the app lock has shown nothing yet,
// whatever the stored state says, and a page load here would ask for the PIN again.
if (!isAppLockOn() && useAuthStore.getState().isAuthenticated) noteSignedInThisPage();
useAuthStore.subscribe((state) => {
  if (state.isAuthenticated) noteSignedInThisPage();
});

if (typeof window !== 'undefined') followLoginNews(useAuthStore.setState, useAuthStore.getState);

// Another tab signed everyone out: this one's cookies and account list are
// gone too, so leave for the login page instead of showing stale mail.
if (typeof window !== 'undefined') {
  onSignedOutElsewhere(() => {
    // A pop-out saves its typing first (components/popout/popout-shell.tsx).
    if (isPopoutWindow()) return;
    forgetOpenTabs();
    if (useAuthStore.getState().isAuthenticated) navigateToLogin();
  });
  // One account only, seen as it happens or by an answer of this app's server.
  onSignInGoneElsewhere((accountId) => { void leaveSignedOutElsewhere(useAuthStore.setState, useAuthStore.getState, accountId); });
  onSlotRefused((slot) => { void leaveLostSlot(useAuthStore.setState, useAuthStore.getState, slot); });
}

// Plugins hear when a session becomes usable (after start-up or a sign-in)
// and when another account becomes active, whichever path got there.
useAuthStore.subscribe((state, prev) => {
  const ready = state.isAuthenticated && !!state.client && !!state.activeAccountId;
  const wasReady = prev.isAuthenticated && !!prev.client && !!prev.activeAccountId;
  if (ready && !wasReady) void authHooks.onAuthReady.emit({ accountId: state.activeAccountId });
  if (state.activeAccountId !== prev.activeAccountId) noteDesktopCertificateAccount(state.activeAccountId);
  // Whenever the account in use goes, not only at a sign-out: an expired or refused session
  // ends with no account, and the next person at this computer has to be asked.
  if (prev.activeAccountId && state.activeAccountId !== prev.activeAccountId) {
    clearKeystoreGrants();
    // What plugins asked was about that account; an answer now would act on another one.
    cancelAllDialogs();
    cancelConsents();
    cancelConnect();
  }
  if (state.activeAccountId && prev.activeAccountId && state.activeAccountId !== prev.activeAccountId) {
    clearDesktopCrashFiles();
    void authHooks.onAccountSwitch.emit({ accountId: state.activeAccountId, previousAccountId: prev.activeAccountId });
  }
});
