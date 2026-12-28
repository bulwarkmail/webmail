// What a plugin's keyboard shortcut or command palette entry is about: the
// open message, the text selected in it, the composer that has the focus and
// the app's view. Handed to `shortcuts[id].handler(context)` and to onAction
// for the command palette, so a plugin needn't follow onEmailOpen,
// onEmailClose and onComposerOpen just to know what the user means.
//
// The message, its account and the selection need email:read, as on the
// reader's surfaces; the composer id and the view need nothing (the
// composer's surfaces hand out the id without a permission).

import type { InstalledPlugin } from '../plugin-types';
import { frontMailView } from '@/stores/email/front-view';
import { useAuthStore } from '@/stores/auth-store';
import { resolveEmailBlobContext } from '@/stores/email/routing';
import { getPathPrefix } from '../browser-navigation';
import { pluginHasPermission } from './permissions';

export type AppView = 'mail' | 'calendar' | 'contacts' | 'files' | 'tasks' | 'settings' | 'plugin-page' | 'other';

export interface ShortcutContext {
  view: AppView;
  /** The open message (email:read). */
  emailId?: string;
  /** Its account, when it isn't the user's own (a team or shared mailbox; email:read). */
  accountId?: string;
  /** The text selected in the open message, as { text } (email:read). */
  selection?: { text: string };
  /** The composer the focus is in. */
  composerId?: string;
}

let readerSelection: { text: string; emailId: string | undefined } = { text: '', emailId: undefined };

/** The reader's selection changed (reader-selection-menu.tsx). */
export function noteReaderSelection(text: string, emailId: string | undefined): void {
  readerSelection = { text, emailId };
}

const SECTIONS: Record<string, AppView> = {
  mail: 'mail', calendar: 'calendar', contacts: 'contacts', files: 'files', tasks: 'tasks', settings: 'settings', plugins: 'plugin-page',
};

/** The app's section from the address: /<locale>/<section>/..., with any base path. */
export function currentView(pathname = typeof window === 'undefined' ? '/' : window.location.pathname): AppView {
  const prefix = getPathPrefix();
  const path = prefix && pathname.startsWith(prefix) ? pathname.slice(prefix.length) : pathname;
  const parts = path.split('/').filter(Boolean);
  // The first part is the locale when the app puts one in the address.
  const section = parts.find((part) => part in SECTIONS);
  if (section) return SECTIONS[section];
  return parts.length <= 1 ? 'mail' : 'other';
}

function focusedComposerId(): string | undefined {
  if (typeof document === 'undefined') return undefined;
  const root = (document.activeElement as Element | null)?.closest?.('[data-plugin-composer-id]');
  return root?.getAttribute('data-plugin-composer-id') || undefined;
}

/** Everything a shortcut or command could be about, before any permission is applied. */
export function currentAppContext(): ShortcutContext {
  const out: ShortcutContext = { view: currentView() };
  const email = frontMailView().getState().selectedEmail;
  if (email) {
    out.emailId = email.id;
    const owner = resolveEmailBlobContext(frontMailView().getState, email, useAuthStore.getState().client);
    const own = owner.client?.getAccountId?.();
    if (owner.accountId && owner.accountId !== own) out.accountId = owner.accountId;
    if (readerSelection.text && readerSelection.emailId === email.id) out.selection = { text: readerSelection.text };
  }
  const composerId = focusedComposerId();
  if (composerId) out.composerId = composerId;
  return out;
}

/** The context as `plugin` may see it: the message parts only with email:read. */
export function shortcutContextFor(plugin: InstalledPlugin, context: ShortcutContext = currentAppContext()): ShortcutContext {
  if (pluginHasPermission(plugin, 'email:read')) return context;
  const { emailId: _emailId, accountId: _accountId, selection: _selection, ...rest } = context;
  return rest;
}
