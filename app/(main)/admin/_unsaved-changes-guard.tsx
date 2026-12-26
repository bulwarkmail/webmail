'use client';

import { useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { adminUrl } from '@/hooks/use-admin-navigation';
import { addSignOutGate } from '@/lib/sign-out-cleanup';
import { useAccountStore } from '@/stores/account-store';
import { useAdminUnsavedStore, selectHasUnsaved } from '@/stores/admin-unsaved-store';

// Marks the history entry the guard puts on top of a page with unsaved
// edits. It carries a copy of the page entry's own state, so Next's router
// treats it as that page.
const GUARD_KEY = '__adminUnsavedGuard';

function onGuardEntry(): boolean {
  const state = window.history.state as Record<string, unknown> | null;
  return !!state && state[GUARD_KEY] === true;
}

// Marks the page's own entry under the copy, so Back onto it is told apart
// from a later visit to the same page.
const GUARDED_KEY = '__adminUnsavedGuarded';

/** Puts the copy on top; returns the mark left on the page's entry under it. */
function pushGuardEntry(): string {
  const state = (window.history.state as Record<string, unknown> | null) ?? {};
  const mark = `${Date.now()}-${Math.random()}`;
  window.history.replaceState({ ...state, [GUARDED_KEY]: mark }, '', window.location.href);
  window.history.pushState({ ...state, [GUARDED_KEY]: mark, [GUARD_KEY]: true }, '', window.location.href);
  return mark;
}

function guardedMark(): unknown {
  const state = window.history.state as Record<string, unknown> | null;
  return state?.[GUARDED_KEY];
}

/**
 * Asks before the admin leaves a section with unsaved edits (#1255). Tab
 * buttons and sign out go through requestLeave themselves; links anywhere on
 * the page are caught here, so are browser Back and the phone's back
 * gesture, and closing or reloading the tab gets the browser's own prompt.
 *
 * `inTab`: in a tab of the Pro shell Back goes to another tab, which keeps
 * the edits, and only a link of the console's own leaves its page. The tab
 * stays when an account other than `owner`, the one it came with, signs out.
 */
export function UnsavedChangesGuard({ inTab = false, owner = null }: { inTab?: boolean; owner?: string | null }) {
  // The same dialog as for unsaved user settings.
  const tSettings = useTranslations('settings');
  const tAdminCommon = useTranslations('admin.common');
  const hasUnsaved = useAdminUnsavedStore(selectHasUnsaved);
  const pendingLeave = useAdminUnsavedStore((s) => s.pendingLeave);
  const requestLeave = useAdminUnsavedStore((s) => s.requestLeave);
  const confirmLeave = useAdminUnsavedStore((s) => s.confirmLeave);
  const cancelLeave = useAdminUnsavedStore((s) => s.cancelLeave);
  const isOpen = pendingLeave !== null;

  // Back and the back gesture are a same-document popstate (the pages switch
  // through pushState), which can't be cancelled. So while something is
  // unsaved a copy of the page's entry sits on top: Back only takes that
  // one off, the page stays, and the prompt asks. Keep editing puts the
  // copy back; Discard goes back past the page for real.
  // The mark on the page entry the copy was put on top of.
  const guard = useRef<string | null>(null);
  useEffect(() => {
    if (inTab || !hasUnsaved || onGuardEntry()) return;
    guard.current = pushGuardEntry();
  }, [inTab, hasUnsaved]);

  useEffect(() => {
    const onPopState = () => {
      // Landing on the page's own entry under the copy: Back took the copy off.
      if (onGuardEntry() || !guard.current || guardedMark() !== guard.current) return;
      if (!selectHasUnsaved(useAdminUnsavedStore.getState())) {
        // A copy left over from edits saved or discarded since: Back goes
        // on as asked.
        guard.current = null;
        window.history.back();
        return;
      }
      guard.current = pushGuardEntry();
      useAdminUnsavedStore.getState().requestLeave(() => {
        guard.current = null;
        window.history.go(-2);
      });
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    if (!hasUnsaved) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasUnsaved]);

  useEffect(() => {
    if (!hasUnsaved) return;
    // Capture phase on document runs before React's root listener, so a
    // Next <Link> never starts its client-side navigation.
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0) return;
      // Read the store, not the render: after "Leave" the click is replayed
      // before React has removed this listener.
      if (!selectHasUnsaved(useAdminUnsavedStore.getState())) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const anchor = (e.target as Element | null)?.closest?.('a[href]');
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if (anchor.target && anchor.target !== '_self') return;
      if (anchor.hasAttribute('download')) return;
      if (inTab && !anchor.closest('[data-admin-console]')) return;
      const url = new URL(anchor.href, window.location.href);
      const here = adminUrl();
      if (url.origin === here.origin && url.pathname === here.pathname && url.search === here.search) return;
      e.preventDefault();
      e.stopPropagation();
      requestLeave(() => {
        // Nothing is dirty any more, so the second click goes through.
        if (anchor.isConnected) anchor.click();
        else window.location.assign(anchor.href);
      });
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [inTab, hasUnsaved, requestLeave]);

  // Signing out of the webmail asks as well: the edits go with the page, or
  // with the session that login opened.
  useEffect(() => addSignOutGate((accountId) => new Promise((resolve) => {
    const tabStays = inTab && accountId !== 'all' && accountId !== owner
      && useAccountStore.getState().accounts.some((account) => account.id !== accountId && !account.awaitingSignIn);
    if (tabStays) resolve(true);
    else requestLeave(() => resolve(true), undefined, () => resolve(false));
  })), [inTab, owner, requestLeave]);

  return (
    <ConfirmDialog
      isOpen={isOpen}
      onClose={cancelLeave}
      onConfirm={confirmLeave}
      title={tSettings('discard_changes')}
      message={tSettings('unsaved_changes')}
      cancelText={tSettings('keep_editing')}
      confirmText={tAdminCommon('discard')}
      variant="destructive"
    />
  );
}
