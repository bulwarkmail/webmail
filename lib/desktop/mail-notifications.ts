/**
 * New mail as native notifications, with the same rules as the app's other ways of
 * saying so. Mail notifications off or the app's Do not disturb: nothing. Mail that
 * arrives together is told about once. Sender and subject stay off the notification
 * when the app is locked, or when the organisation says so for that login
 * (pushWithoutContent, the rule the push preview route follows).
 *
 * Main decides what the OS allows: pause, quiet hours, Do Not Disturb. It answers
 * whether the page should play the sound the user picked, because this is the one
 * place that sound is played from in the desktop app.
 */

import { displayText } from '@/lib/bidi';
import { getDesktopBridge } from '@/lib/desktop/bridge';
import type { DesktopOsNotification } from '@/lib/desktop/types';
import { isAppLocked } from '@/lib/desktop/app-lock-state';
import { startNewMailWatch, type NewMail, type NewMailWatch } from '@/lib/desktop/new-mail';
import { startMentionNotifications, type MentionLabels } from '@/lib/desktop/mention-notifications';
import { setStoreCreatedListener } from '@/lib/desktop/system-events';
import { devicesForAccount } from '@/lib/device-policy';
import { playNotificationSound } from '@/lib/notification-sound';
import { isPopoutWindow } from '@/lib/popout/window-role';
import { loginFingerprint } from '@/lib/pwa-notify/login-fingerprint';
import { shownSenderName } from '@/lib/sender-name';
import { useAccountStore, type AccountEntry } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { usePolicyStore } from '@/stores/policy-store';
import { useSettingsStore } from '@/stores/settings-store';
import { listVerificationCode } from '@/lib/verification-code';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

export const MAIL_BATCH_MS = 3000;

export interface MailNotificationLabels {
  newMail: string;
  newMailCount: (count: number) => string;
  noSubject: string;
  archive: string | null;
  markRead: string;
  delete: string;
  reply: string;
  replyPlaceholder: string;
  /** The button that copies the code from a sign-in mail. */
  copyCode: (code: string) => string;
  /** A mention of the user in a team note; without these, mentions aren't told. */
  mention?: MentionLabels;
}

/** What a toast's button hands back, possibly after the app restarted. */
export interface MailNotificationContext {
  emailId?: string;
  threadId?: string;
  accountId?: string;
  slot?: number;
  login?: string;
  /** Not mail: an attachment saved in another program (components/desktop/edited-files-host.tsx). */
  editedFile?: boolean;
  /** Not mail: a draft thrown away in a composer window, for Undo (lib/popout/discarded-undo.ts). */
  discardedDraft?: string;
  /** A mention: the team note in the message's conversation to open at. */
  note?: string;
}

/** True where this module plays the new-mail sound, so useNewMailAlerts doesn't as well. */
export function desktopPlaysMailSound(): boolean {
  return !!getDesktopBridge()?.os && !isPopoutWindow();
}

interface Sender {
  entryId: string | null;
  slot?: number;
  login?: string;
  label: string | null;
}

type NamedAccount = Pick<AccountEntry, 'id' | 'label' | 'email' | 'username'>;

/**
 * What a notification calls an account: its name, or its address where another signed-in
 * account has the same name, as work and private accounts often do. The tray names its
 * list's account by address.
 */
export function accountName(entry: NamedAccount, accounts: readonly NamedAccount[]): string | null {
  const address = entry.email || entry.username || null;
  const addressShared = !!address
    && accounts.some((other) => other.id !== entry.id && (other.email || other.username)?.toLocaleLowerCase() === address.toLocaleLowerCase());
  const fallback = addressShared ? entry.id : address;
  const name = entry.label?.trim();
  if (!name) return fallback;
  const key = name.toLocaleLowerCase();
  const shared = accounts.some((other) => other.id !== entry.id && other.label?.trim().toLocaleLowerCase() === key);
  return shared && fallback ? fallback : name;
}

async function senderInfo(client: IJMAPClient, loginId?: string | null): Promise<Sender> {
  const auth = useAuthStore.getState();
  const accounts = useAccountStore.getState().accounts;
  const entry = (loginId ? accounts.find((account) => account.id === loginId) : undefined)
    ?? accounts.find((account) => auth.getClientForAccount(account.id) === client)
    ?? (auth.client === client ? accounts.find((account) => account.id === auth.activeAccountId) : undefined);
  if (!entry) return { entryId: null, label: null };
  return {
    entryId: entry.id,
    slot: entry.cookieSlot,
    login: await loginFingerprint(entry.serverUrl, entry.username),
    label: accounts.length > 1 ? accountName(entry, accounts) : null,
  };
}

/** Sender and subject stay off everything outside the app. Not knowing yet counts as yes. */
export function contentHiddenFor(accountEntryId: string | null | undefined): boolean {
  if (isAppLocked()) return true;
  // Unknown counts as on, as on the server's route.
  if (!accountEntryId || !usePolicyStore.getState().loaded) return true;
  try {
    return devicesForAccount(accountEntryId).pushWithoutContent;
  } catch {
    return true;
  }
}

function senderName(mail: NewMail): string {
  const first = mail.email.from?.[0];
  return shownSenderName(first?.name, first?.email) || first?.email || '';
}

export async function buildMailNotification(batch: readonly NewMail[], labels: MailNotificationLabels): Promise<DesktopOsNotification> {
  const newest = batch.reduce((a, b) => (new Date(b.email.receivedAt ?? 0).getTime() > new Date(a.email.receivedAt ?? 0).getTime() ? b : a));
  const sender = await senderInfo(newest.client, newest.loginId);
  const hidden = contentHiddenFor(sender.entryId);
  const context: MailNotificationContext = { accountId: newest.accountId, slot: sender.slot, login: sender.login };
  const scope = sender.entryId ? `${sender.entryId}|${newest.accountId}` : newest.accountId;
  const base = {
    id: `mail:${scope}/${newest.email.id}`,
    group: `mail:${scope}`,
    sound: true,
    attention: true,
  };
  const suffix = sender.label && !hidden ? ` (${sender.label})` : '';
  if (batch.length > 1) {
    return {
      ...base,
      title: `${labels.newMailCount(batch.length)}${suffix}`,
      body: hidden ? '' : `${senderName(newest)}: ${displayText(newest.email.subject) || labels.noSubject}`,
      // Nothing for one message to act on: a click opens the Inbox.
      context: JSON.stringify(context),
    };
  }
  const full: MailNotificationContext = { ...context, emailId: newest.email.id, threadId: newest.email.threadId };
  if (hidden) {
    return { ...base, title: labels.newMail, body: '', context: JSON.stringify(full) };
  }
  // Main copies it without opening the window: toastCopyText in the desktop app's os-rules.ts.
  const code = useSettingsStore.getState().showVerificationCodes ? listVerificationCode(newest.email) : null;
  return {
    ...base,
    title: `${senderName(newest) || labels.newMail}${suffix}`,
    body: displayText(newest.email.subject) || displayText(newest.email.preview) || labels.noSubject,
    context: JSON.stringify(full),
    actions: [
      ...(code ? [{ id: `copy:${code}`, label: labels.copyCode(code) }] : []),
      ...(labels.archive ? [{ id: 'archive', label: labels.archive }] : []),
      { id: 'mark-read', label: labels.markRead },
      { id: 'delete', label: labels.delete },
    ],
    reply: { label: labels.reply, placeholder: labels.replyPlaceholder },
  };
}

export interface MailNotifications extends NewMailWatch {
  setLabels(labels: MailNotificationLabels): void;
}

export function startMailNotifications(initial: MailNotificationLabels): MailNotifications {
  let labels = initial;
  let batch: NewMail[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = () => {
    timer = null;
    const current = batch;
    batch = [];
    if (current.length === 0) return;
    const settings = useSettingsStore.getState();
    if (!settings.emailNotificationsEnabled || settings.doNotDisturb) return;
    // One notification per account: each says whose mail it is.
    // Account ids are the server's: two logins on two servers can share one.
    const groups: NewMail[][] = [];
    for (const mail of current) {
      const group = groups.find(([first]) => (first.loginId ?? first.client) === (mail.loginId ?? mail.client) && first.accountId === mail.accountId);
      if (group) group.push(mail);
      else groups.push([mail]);
    }
    void (async () => {
      let playSound = false;
      for (const mail of groups) {
        const notification = await buildMailNotification(mail, labels);
        const result = await getDesktopBridge()?.os?.notify({ ...notification, sound: settings.emailNotificationSound });
        playSound ||= !!result?.playSound;
      }
      // The sound once, however many accounts got mail.
      if (playSound) playNotificationSound(settings.notificationSoundChoice);
    })().catch((error) => {
      console.error('Failed to show a notification:', error);
    });
  };

  const watch = startNewMailWatch((mail) => {
    batch.push(...mail);
    timer ??= setTimeout(flush, MAIL_BATCH_MS);
  });
  // Team notes are never new mail (new-mail.ts); a note that mentions the user is told on its own.
  const stopMentions = startMentionNotifications(() => labels.mention ?? null);

  const handle: MailNotifications = {
    ...watch,
    setLabels(next) {
      labels = next;
    },
    stop() {
      watch.stop();
      stopMentions();
      if (timer) clearTimeout(timer);
      timer = null;
      setStoreCreatedListener(null);
    },
  };
  setStoreCreatedListener((client, accountId, ids) => watch.noteCreated(client, accountId, ids));
  return handle;
}
