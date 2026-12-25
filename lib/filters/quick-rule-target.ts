import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Email, Mailbox } from '@/lib/jmap/types';
import type { UnifiedAccountClient } from '@/lib/unified-mailbox';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';
import { resolveEmailActionContext } from '@/stores/email/routing';
import { useIdentityStore } from '@/stores/identity-store';
import { cachedIdentitiesForAccount, cachedRemoteIdentities } from '@/hooks/use-pro-multi-account-identities';
import { extractListId, headerValue, isSpamBypassedStatus, unfoldHeader } from './quick-rules';
import type { StoreGet } from '@/stores/email/types';
import { comparableAddress } from '@/lib/rfc5322-mailbox';

/** The account a rule made from a message goes into. */
export interface QuickRuleTarget {
  /** The login client that reaches the account. */
  client: IJMAPClient;
  /** AccountEntry id of that login, when known. */
  clientAccountId: string | null;
  /** Login + JMAP account: equal for messages of one account. */
  key: string;
  /** JMAP mail account the message belongs to. */
  accountId: string;
  sieveAccountId: string;
  /** A shared or group account: its rules are in its own script. */
  shared: boolean;
  supportsSieve: boolean;
  /** The account's own folders (store ids). */
  mailboxes: Mailbox[];
}

// JMAP account ids are opaque per server, so two logins can share one; the
// client object tells them apart.
const clientKeys = new WeakMap<object, number>();
let nextClientKey = 1;
function clientKey(client: IJMAPClient): number {
  let key = clientKeys.get(client);
  if (key === undefined) {
    key = nextClientKey++;
    clientKeys.set(client, key);
  }
  return key;
}

/**
 * Resolve the account of `email` the way the email actions do (source stamps
 * in aggregate views, else the viewed account), so a rule for a message of
 * account B is never written to account A's script.
 */
export function resolveQuickRuleTarget(get: StoreGet, email: Email): QuickRuleTarget | null {
  const auth = useAuthStore.getState();
  if (!auth.client) return null;
  let context: ReturnType<typeof resolveEmailActionContext>;
  try {
    context = resolveEmailActionContext(get, email, auth.client);
  } catch {
    return null; // a message of a login that is gone
  }
  const client = context.client;
  const ownAccountId = client.getAccountId();
  // A shared folder's store id is namespaced (`owner:id`), and so are the
  // mailboxIds of the messages in it. Its bare `originalId` can equal one of
  // the user's own folder ids (a group account has an Inbox too), so it must
  // not be compared.
  const sharedFolder = Object.keys(email.mailboxIds ?? {})
    .map(id => context.mailboxes.find(m => m.isShared && m.id === id))
    .find(Boolean);
  const accountId = context.accountId && context.accountId !== ownAccountId
    ? context.accountId
    : sharedFolder?.accountId ?? ownAccountId;
  const clientAccountId = email.sourceClientAccountId
    ?? get().viewingAccountId
    ?? auth.activeAccountId
    ?? null;
  // A shared or group account keeps its rules in its own script, which names
  // its folders by their server ids.
  if (accountId !== ownAccountId) {
    return {
      client,
      clientAccountId,
      key: `${clientKey(client)}|${accountId}`,
      accountId,
      sieveAccountId: accountId,
      shared: true,
      supportsSieve: accountSupportsSieve(client, accountId),
      mailboxes: serverMailboxes(context.mailboxes.filter(m => m.isShared && m.accountId === accountId)),
    };
  }
  return {
    client,
    clientAccountId,
    key: `${clientKey(client)}|${accountId}`,
    accountId,
    sieveAccountId: client.getSieveAccountId(),
    shared: false,
    supportsSieve: accountSupportsSieve(client, client.getSieveAccountId()),
    mailboxes: context.mailboxes.filter(m => !m.isShared),
  };
}

/**
 * The folders of a shared or group account under their server ids, as its
 * Sieve script names them: the store namespaces them (`owner:id`).
 */
function serverMailboxes(mailboxes: Mailbox[]): Mailbox[] {
  const serverId = (id: string) => mailboxes.find(m => m.id === id)?.originalId || id;
  return mailboxes.map(m => ({
    ...m,
    id: m.originalId || m.id,
    parentId: m.parentId ? serverId(m.parentId) : undefined,
    isShared: false,
  }));
}

/** Whether `client` may read and write the Sieve script of `accountId`. */
function accountSupportsSieve(client: IJMAPClient, accountId: string): boolean {
  if (typeof client.supportsSieve !== 'function' || !client.supportsSieve()) return false;
  if (accountId === client.getSieveAccountId()) return true;
  const accounts = typeof client.getSieveAccounts === 'function' ? client.getSieveAccounts() : null;
  return Array.isArray(accounts) && accounts.some(a => a.id === accountId);
}

/** A folder's rule target, and the folder under the id its rules use. */
export interface MailboxRuleTarget {
  target: QuickRuleTarget;
  mailbox: Mailbox;
}

function sharedMailboxRuleTarget(
  client: IJMAPClient,
  clientAccountId: string | null,
  mailbox: Mailbox,
  accountMailboxes: Mailbox[],
): MailboxRuleTarget | null {
  const accountId = mailbox.accountId;
  if (!accountId) return null;
  const mailboxes = serverMailboxes(accountMailboxes.filter(m => m.isShared && m.accountId === accountId));
  const folder = mailboxes.find(m => m.id === (mailbox.originalId || mailbox.id));
  if (!folder) return null;
  return {
    target: {
      client,
      clientAccountId,
      key: `${clientKey(client)}|${accountId}`,
      accountId,
      sieveAccountId: accountId,
      shared: true,
      supportsSieve: accountSupportsSieve(client, accountId),
      mailboxes,
    },
    mailbox: folder,
  };
}

/**
 * The account a folder of the sidebar belongs to, for running rules on it.
 * Resolved like the other folder actions (the viewed account). A folder of a
 * shared or group account runs that account's rules, from its own script.
 */
export function resolveMailboxRuleTarget(get: StoreGet, mailbox: Mailbox): MailboxRuleTarget | null {
  const auth = useAuthStore.getState();
  if (!auth.client) return null;
  const context = resolveEmailActionContext(get, {}, auth.client);
  const client = context.client;
  const clientAccountId = get().viewingAccountId ?? auth.activeAccountId ?? null;
  if (mailbox.isShared) return sharedMailboxRuleTarget(client, clientAccountId, mailbox, context.mailboxes);
  const accountId = client.getAccountId();
  const mailboxes = context.mailboxes.filter(m => !m.isShared);
  const folder = mailboxes.find(m => m.id === mailbox.id);
  if (!folder) return null;
  return {
    target: {
      client,
      clientAccountId,
      key: `${clientKey(client)}|${accountId}`,
      accountId,
      sieveAccountId: client.getSieveAccountId(),
      shared: false,
      supportsSieve: accountSupportsSieve(client, client.getSieveAccountId()),
      mailboxes,
    },
    mailbox: folder,
  };
}

/** One account's folder of a unified row ("All Inboxes"), for running rules on it. */
export interface UnifiedRuleTarget extends MailboxRuleTarget {
  label: string;
}

/**
 * The folders with `role` that make up a unified row, one per account in its
 * scope that keeps rules (Sieve).
 */
export function resolveUnifiedRuleTargets(
  get: StoreGet, role: string,
  scope: UnifiedAccountClient[] = get().unifiedScope ?? [],
): UnifiedRuleTarget[] {
  const result: UnifiedRuleTarget[] = [];
  for (const entry of scope) {
    const own = !entry.isShared;
    const resolved = own
      ? (() => {
        const mailboxes = entry.mailboxes.filter(m => !m.isShared);
        const sieveAccountId = entry.client.getSieveAccountId();
        return {
          target: {
            client: entry.client,
            clientAccountId: entry.clientAccountId,
            key: `${clientKey(entry.client)}|${entry.jmapAccountId}`,
            accountId: entry.jmapAccountId,
            sieveAccountId,
            shared: false,
            supportsSieve: accountSupportsSieve(entry.client, sieveAccountId),
            mailboxes,
          },
          mailbox: mailboxes.find(m => m.role === role),
        };
      })()
      : (() => {
        const box = entry.mailboxes.find(m => m.role === role && m.isShared && m.accountId === entry.jmapAccountId);
        return box ? sharedMailboxRuleTarget(entry.client, entry.clientAccountId, box, entry.mailboxes) : null;
      })();
    if (!resolved?.mailbox || !resolved.target.supportsSieve) continue;
    if (result.some(r => r.target.key === resolved.target.key)) continue;
    result.push({ target: resolved.target, mailbox: resolved.mailbox, label: entry.accountLabel });
  }
  return result;
}

/**
 * The folder `email` is in, within the target account: the selected folder
 * when the message is in it, else the message's own folder (unified, tag and
 * search views have no real folder selected).
 */
export function sourceMailboxOf(get: StoreGet, email: Email, target: QuickRuleTarget): Mailbox | undefined {
  // A shared account's folders are listed under their server ids.
  const prefix = target.shared ? `${target.accountId}:` : '';
  const bare = (id: string) => (prefix && id.startsWith(prefix) ? id.slice(prefix.length) : id);
  const ids = Object.entries(email.mailboxIds ?? {}).filter(([, on]) => on).map(([id]) => bare(id));
  const selected = get().selectedMailbox;
  const find = (id: string) => target.mailboxes.find(m => m.id === id);
  if (selected && ids.includes(bare(selected))) {
    const mailbox = find(bare(selected));
    if (mailbox) return mailbox;
  }
  for (const id of ids) {
    const mailbox = find(id);
    if (mailbox) return mailbox;
  }
  return undefined;
}

/** The addresses of the login a rule goes into. */
export interface RuleAccountAddresses {
  /** Every address it sends as: its identities and its sign-in address. */
  own: Set<string>;
  /** Its sign-in address, which every message to the account reaches. */
  main: Set<string>;
}

/**
 * The addresses of the login `target` belongs to, and only that one: mail
 * from another account the user is signed in to (a colleague's, a second
 * mailbox of their own) is mail from someone else here, and a rule in this
 * account's script can file it (mail-p3-9). Unknown login: every address the
 * user has, as before.
 */
export function getRuleAccountAddresses(target: Pick<QuickRuleTarget, 'clientAccountId'> | null): RuleAccountAddresses {
  const own = new Set<string>();
  const main = new Set<string>();
  const add = (set: Set<string>, value: string | null | undefined) => {
    const address = comparableAddress(value);
    if (address.includes('@')) set.add(address);
  };
  const auth = useAuthStore.getState();
  const login = target?.clientAccountId ?? auth.activeAccountId ?? null;
  const entry = login ? useAccountStore.getState().accounts?.find(a => a.id === login) : undefined;
  if (!entry) return { own: getOwnAddresses(), main };
  for (const value of [entry.email, entry.username]) {
    add(own, value);
    add(main, value);
  }
  if (login === auth.activeAccountId) {
    for (const identity of auth.identities ?? []) add(own, identity.email);
    for (const identity of useIdentityStore.getState().identities ?? []) add(own, identity.email);
  } else {
    for (const identity of cachedIdentitiesForAccount(entry.id) ?? []) add(own, identity.email);
  }
  return { own, main };
}

/**
 * Every address the user sends as, across the connected accounts: rules are
 * never offered against one of them.
 */
export function getOwnAddresses(): Set<string> {
  const addresses = new Set<string>();
  const add = (value: string | null | undefined) => {
    const address = comparableAddress(value);
    if (address.includes('@')) addresses.add(address);
  };
  for (const identity of useAuthStore.getState().identities ?? []) add(identity.email);
  for (const identity of useIdentityStore.getState().identities ?? []) add(identity.email);
  for (const identity of cachedRemoteIdentities()) add(identity.email);
  for (const account of useAccountStore.getState().accounts ?? []) {
    add(account.email);
    add(account.username);
  }
  return addresses;
}

const listIdCache = new Map<string, string | null>();
const spamBypassCache = new Map<string, boolean>();

/** The List-Id of `email` if it is known without a request. */
export function knownListId(target: QuickRuleTarget, email: Email): string | null | undefined {
  const header = headerValue(email.headers, 'List-Id');
  if (header !== undefined) return extractListId(header);
  // A fetched message carries every header it has; no List-Id means none.
  if (email.headers && Object.keys(email.headers).length > 0) return null;
  return listIdCache.get(`${target.key}|${email.id}`);
}

/**
 * Whether `email` carries an `X-Spam-Status` override (`reason=card-exists`
 * or `reason=trusted-reply`), if known without a request (#2076).
 */
export function knownSpamBypass(target: QuickRuleTarget, email: Email): boolean | undefined {
  const header = headerValue(email.headers, 'X-Spam-Status');
  if (header !== undefined) return isSpamBypassedStatus(header);
  if (email.headers && Object.keys(email.headers).length > 0) return false;
  return spamBypassCache.get(`${target.key}|${email.id}`);
}

/**
 * Fetch the List-Id and X-Spam-Status of messages that do not carry their
 * headers (list rows). Only those headers are asked for, and only when the
 * Rules menu opens (or a quick move preset runs), so the list itself is not
 * slowed down (#2076).
 */
export async function loadListIds(target: QuickRuleTarget, emails: Email[]): Promise<void> {
  const missing = emails
    .filter(e => knownListId(target, e) === undefined || knownSpamBypass(target, e) === undefined)
    .map(e => e.id);
  if (missing.length === 0) return;
  // Stalwart parses List-Id as a structured header and answers the text form
  // with null, so the raw form is asked for too; the id itself is plain ASCII.
  // Of several X-Spam-Status only the topmost is the server's own; without
  // `:all` JMAP answers with the lowest, which a relay may have written.
  const records = await target.client.getEmailFields(
    missing,
    ['header:List-Id:asText', 'header:List-Id', 'header:X-Spam-Status:all'],
    target.accountId,
  );
  const byId = new Map(records.map(r => [String(r.id), r]));
  for (const id of missing) {
    const r = byId.get(id);
    const listId = r ? extractListId(r['header:List-Id:asText'] ?? unfoldHeader(r['header:List-Id'])) : null;
    const spamBypass = r
      ? isSpamBypassedStatus((r['header:X-Spam-Status:all'] as unknown[] | undefined)?.[0])
      : false;
    listIdCache.set(`${target.key}|${id}`, listId);
    spamBypassCache.set(`${target.key}|${id}`, spamBypass);
  }
}
