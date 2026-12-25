/**
 * Where a message was before it went to Trash, so "Restore" can put it back there.
 * JMAP doesn't keep that, so this device notes it when Bulwark moves mail to Trash.
 * A message deleted elsewhere, or one whose folder is gone, goes back by what it is:
 * drafts to Drafts, sent messages to Sent, anything else to the Inbox of its own account.
 */

import { useAuthStore } from "@/stores/auth-store";
import type { Email, Mailbox } from "./jmap/types";
import { resolveMoveOwnerAccountId } from "./move-targets";
import { trashRestoreTarget } from "./trash-restore-target";
import type { StoreGet } from "@/stores/email/types";

export const TRASH_ORIGINS_KEY = "bulwark.trashOrigin.v2";
const KEY = TRASH_ORIGINS_KEY;
/** Older versions noted a folder by message id alone, which other accounts' messages share. */
const OLD_KEY = "bulwark.trashOrigin.v1";
const KEPT = 2000;

/** Message ids repeat between accounts and logins, so each entry names both. */
type Entry = [login: string, account: string, emailId: string, mailboxId: string];
type Source = Pick<Email, "sourceAccountId" | "sourceClientAccountId" | "mailboxIds">;
/** What says whether a message is a draft or one the user sent. */
type Nature = Partial<Pick<Email, "keywords" | "from" | "authenticationResults">>;

function read(): Entry[] {
  try {
    localStorage.removeItem(OLD_KEY);
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? "null");
    return Array.isArray(stored)
      ? stored.filter((e): e is Entry => Array.isArray(e) && e.length === 4 && e.every((part) => typeof part === "string"))
      : [];
  } catch {
    return [];
  }
}

function write(entries: Entry[]): void {
  try {
    if (entries.length === 0) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify(entries.slice(-KEPT)));
  } catch {
    // Storage full or off: Restore goes by what the message is.
  }
}

/** The login a message is read through: its own stamp, else the login whose folders are on screen. */
function loginOf(get: StoreGet | null, email: Source): string {
  return email.sourceClientAccountId
    ?? get?.().viewingAccountId
    ?? useAuthStore.getState().activeAccountId
    ?? "";
}

/** The JMAP account a message lives in ('' when no folder says). */
function accountOf(email: Source, mailboxes: Mailbox[], selectedMailboxId?: string | null): string {
  return resolveMoveOwnerAccountId(email, mailboxes, selectedMailboxId) ?? "";
}

/** A login that signed out: nothing of its messages stays noted. */
export function forgetTrashOrigins(login: string): void {
  const entries = read();
  const kept = entries.filter((entry) => entry[0] !== login);
  if (kept.length < entries.length) write(kept);
}

/**
 * Notes the folder each message is in, as it goes to Trash. `login`: the one
 * it is deleted through, for a view that isn't the message list.
 */
export function rememberTrashOrigins(
  get: StoreGet | null, emails: Array<Pick<Email, "id"> & Source>,
  mailboxes: Mailbox[],
  login?: string | null,
): void {
  const noted = new Map<string, Entry>();
  for (const email of emails) {
    const from = Object.keys(email.mailboxIds ?? {}).find((id) => {
      const mailbox = mailboxes.find((m) => m.id === id);
      return !mailbox || (mailbox.role !== "trash" && mailbox.role !== "junk");
    });
    if (!from) continue;
    const entry: Entry = [login ?? loginOf(get, email), accountOf(email, mailboxes), email.id, from];
    noted.set(messageKey(entry), entry);
  }
  if (noted.size === 0) return;
  // Newest last, so the oldest go first when the list is full.
  write([...read().filter((entry) => !noted.has(messageKey(entry))), ...noted.values()]);
}

function messageKey([login, account, emailId]: Entry): string {
  return JSON.stringify([login, account, emailId]);
}

/** The Inbox of the account a message lives in. */
function inboxFor(email: Pick<Email, "sourceAccountId" | "mailboxIds">, mailboxes: Mailbox[], selectedMailboxId?: string | null): Mailbox | undefined {
  const accountId = resolveMoveOwnerAccountId(email, mailboxes, selectedMailboxId);
  const shared = mailboxes.find((m) => m.isShared && m.role === "inbox" && m.accountId === accountId);
  return shared ?? mailboxes.find((m) => !m.isShared && m.role === "inbox");
}

/**
 * Where Restore puts a message: the folder it was in, if that still exists and takes
 * mail, else its account's Drafts, Sent or Inbox by what it is.
 */
export function restoreTarget(
  get: StoreGet | null, email: Pick<Email, "id"> & Source & Nature,
  mailboxes: Mailbox[],
  selectedMailboxId?: string | null,
): string | undefined {
  return (rememberedTrashOrigin(get, email, mailboxes, selectedMailboxId) ?? trashRestoreTarget(
    { keywords: {}, ...email }, mailboxes, useAuthStore.getState().identities, resolveMoveOwnerAccountId(email, mailboxes, selectedMailboxId),
  ))?.id;
}

/** The folder this device saw a message leave for Trash, if its account still has it and it takes mail. */
export function rememberedTrashOrigin(
  get: StoreGet | null, email: Pick<Email, "id"> & Source,
  mailboxes: Mailbox[],
  selectedMailboxId?: string | null,
): Mailbox | undefined {
  const login = loginOf(get, email);
  const account = accountOf(email, mailboxes, selectedMailboxId);
  const origin = read().find((entry) => entry[0] === login && entry[1] === account && entry[2] === email.id)?.[3];
  const mailbox = origin ? mailboxes.find((m) => m.id === origin && (!m.accountId || m.accountId === account)) : undefined;
  return mailbox && mailbox.role !== "trash" && mailbox.myRights?.mayAddItems !== false ? mailbox : undefined;
}

/** One place for several messages: where they all came from, or the Inbox when they differ. */
export function restoreTargetForAll(
  get: StoreGet | null, emails: Array<Pick<Email, "id"> & Source & Nature>,
  mailboxes: Mailbox[],
  selectedMailboxId?: string | null,
): string | undefined {
  if (emails.length === 0) return undefined;
  const targets = new Set(emails.map((email) => restoreTarget(get, email, mailboxes, selectedMailboxId)));
  if (targets.size === 1) return [...targets][0];
  return inboxFor(emails[0], mailboxes, selectedMailboxId)?.id;
}
