/**
 * @vitest-environment node
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Ids repeat across logins, and the Pro shell keeps its tabs mounted while the active
// account changes. So what a store holds of one login must not be read under the next.
// Every zustand store is listed here with what an account change does to it. A new one:
//
// - SWITCHED: it holds things of the active login. Call registerAccountStore
//   (lib/account-state-manager.ts); clear() runs on every switch and sign-out,
//   forgetLogin() when a login goes.
// - NAMED: it names the login with everything it holds, and is read by that name.
// - APART: it holds nothing of an account, or what stands beside it handles the change.

const SWITCHED = [
  'components/email/move-to-dialog.tsx',
  'hooks/use-message-file-actions.ts',
  'lib/team-mailboxes/list-filter.ts',
  'stores/account-security-store.ts',
  'stores/calendar-store.ts',
  'stores/contact-store.ts',
  'stores/file-store.ts',
  'stores/filter-store.ts',
  'stores/managed-account-store.ts',
  'stores/phishing-report-store.ts',
  'stores/save-as-template-store.ts',
  'stores/shared-tags-store.ts',
  'stores/task-store.ts',
  'stores/team-mailbox-store.ts',
  'stores/vacation-store.ts',
];

const NAMED: Record<string, string> = {
  'components/calendar/calendar-return.ts': 'the login of the discarded form',
  'components/contacts/contacts-return.ts': 'the login of the discarded form',
  'components/team-mailboxes/team-actions.tsx': 'the team with its client',
  'components/team-mailboxes/use-team.ts': 'the team key, which has the login',
  'lib/calendar-reminders/state.ts': 'the account of the reminders; the dialog closes without it',
  'lib/offline/state.ts': 'every record is by login',
  'lib/org/account-subjects.ts': 'by login, worked out again for a new client',
  'lib/pending-notification-store.ts': 'the client the notifications are of',
  'lib/plugin-sandbox/account-kind.ts': 'by client',
  'lib/pwa-notify/tab-reply.ts': 'the login of the message to reply to',
  'lib/receipt-answers.ts': 'the login is in the key',
  'lib/team-mailboxes/names.ts': 'by team key and login',
  'stores/account-store.ts': 'the list of logins itself',
  'stores/account-templates-store.ts': 'by login',
  'stores/auth-store.ts': 'the active login itself',
  'stores/email/tab-store.ts': 'one mail store per tab, on the login its tab names',
  'stores/login-notification-filters.ts': 'by login; a removed login is dropped',
  'stores/mail-transfer-store.ts': 'the login that runs the job; its sign-out stops it',
  'stores/open-documents-store.ts': 'the login in each document; it closes without it',
  'stores/plugin-store.ts': 'settingsAccount, which follows the active login',
  'stores/policy-store.ts': 'the subject the policy is for',
  'stores/pro-mail-place-store.ts': 'the login of the place',
  'stores/pro-tab-store.ts': 'the login in each tab; its sign-out closes them',
  'stores/quick-rule-store.ts': 'the target, with its login and client',
  'stores/recovery-store.ts': 'the login is in the key',
};

const APART: Record<string, string> = {
  'components/admin/org/use-org-policy-draft.ts': 'the admin console',
  'components/layout/side-panel-toggle.tsx': 'layout',
  'lib/activity.ts': 'counts',
  'lib/desktop/edit-attachments.ts': 'what the desktop app reports for all logins; a sign-out ends its own',
  'lib/desktop/first-run.ts': 'first start',
  'lib/desktop/menu-bar-slot.ts': 'layout',
  'lib/desktop/window-row.ts': 'layout',
  'lib/first-start-notices.ts': 'notices of this device',
  'lib/print/invitation-print.ts': 'only while the invitation is on screen',
  'lib/tabs-theme-question.ts': 'a question about the theme',
  'stores/admin-unsaved-store.ts': 'the admin console',
  'stores/calendar-notification-store.ts': 'acknowledged alarms; a full sign-out clears them',
  'stores/email-store.ts': 'cleared by clearAllStores itself',
  'stores/external-recipient-confirm-store.ts': 'a question the send waits for',
  'stores/favicon-refresh-store.ts': 'sender domains and their icons, the same for every login',
  'stores/files-sync-store.ts': 'the folder sync, which lib/files-sync/lifecycle.ts moves between logins',
  'stores/global-search-store.ts': 'searches across logins on purpose',
  'stores/identity-store.ts': 'cleared by clearAllStores itself',
  'stores/locale-store.ts': 'the language',
  'stores/message-list-tabs-store.ts': 'tabs plugins register; the counts are of the folder on screen',
  'stores/notification-center-store.ts': 'messages of the app and plugins; a full sign-out clears them',
  'stores/print-store.ts': 'only while the browser prints',
  'stores/search-history-store.ts': 'one list for the global search; a full sign-out clears it',
  'stores/settings-metadata-sync.ts': 'stopped and started with the settings sync at a switch',
  'stores/settings-store.ts': 'moved between logins by its sync (stores/settings-sync.ts)',
  'stores/sidebar-app-frames-store.ts': 'apps of this browser; they end with the last sign-out',
  'stores/template-store.ts': 'the active login\'s templates, moved by the settings sync',
  'stores/theme-store.ts': 'the look',
  'stores/toast-store.ts': 'messages on screen',
  'stores/ui-store.ts': 'layout',
  'stores/update-store.ts': 'the app\'s version',
};

const ROOT = path.resolve(__dirname, '../..');
const FOLDERS = ['app', 'components', 'contexts', 'hooks', 'lib', 'stores'];

function storeFiles(): string[] {
  return FOLDERS.flatMap((folder) => readdirSync(path.join(ROOT, folder), { recursive: true, encoding: 'utf8' })
    .map((file) => path.join(folder, file).split(path.sep).join('/')))
    .filter((file) => /\.tsx?$/.test(file) && !file.includes('__tests__'))
    // A value import of create or createStore: types alone make no store.
    .filter((file) => /^import \{[^}]*(?<!type )\bcreate(?:Store|WithEqualityFn)?\b[^}]*\} from ['"]zustand(?:\/[a-z]+)?['"]/m.test(source(file)))
    .sort();
}

const source = (file: string) => readFileSync(path.join(ROOT, file), 'utf8');

describe('what an account change does to each store', () => {
  it('is decided for every store, once', () => {
    expect([...SWITCHED, ...Object.keys(NAMED), ...Object.keys(APART)].sort()).toEqual(storeFiles());
  });

  it.each(SWITCHED)('%s is registered', (file) => {
    expect(source(file)).toMatch(/^registerAccountStore\(/m);
  });
});
