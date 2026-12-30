// Two logins on servers of their own, each with its own account and a shared one, and every id
// repeats: accounts, folders and messages. The real client reads and writes them through `fetch`.
import { vi } from 'vitest';
import { JMAPClient } from '@/lib/jmap/client';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';

export type Login = 'me' | 'them';
export type Account = 'own' | 'team';
type Args = { accountId: Account; ids?: string[]; create?: Record<string, Record<string, unknown>>; destroy?: string[]; onDestroyRemoveEmails?: boolean; update?: Record<string, Record<string, unknown>>; filter?: Record<string, unknown>; [ref: `#${string}`]: { resultOf: string } };
type Call = [method: string, args: Args, tag: string];
interface Mail { folders: string[]; threadId: string; seen: boolean }
export interface Server {
  url: string;
  mail: Record<Account, Record<string, Mail>>;
  /** Each account's folders by id, with their role. */
  roles: Record<Account, Record<string, string | null>>;
  /** What else differs from a plain folder of the same name, by folder id. */
  changed: Record<Account, Record<string, Record<string, unknown>>>;
  /** Every method call it got, in order. */
  calls: Array<[string, Args]>;
  /** What it says instead of its answer: a method error, or the answer changed. */
  instead: (method: string, args: Args, nth: number) => string | ((answer: Record<string, unknown>) => Record<string, unknown>) | undefined;
  isDown: boolean;
  /** What it waits for before it answers these methods. */
  waits: (methods: string[]) => Promise<void> | undefined;
}

/** The folders every account starts with. `old` is below the Trash. */
const ROLES: Record<string, string | null> = { inbox: 'inbox', trash: 'trash', junk: 'junk', sent: 'sent', work: null, old: null };
export let servers: Record<Login, Server>;
export let clients: Record<Login, JMAPClient>;

const asSet = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, true]));

function answer(at: Server, method: string, args: Args, ids: string[] | undefined): Record<string, unknown> {
  const { accountId } = args;
  const mail = at.mail[accountId], roles = at.roles[accountId];
  const emailOf = (id: string) => ({
    id, blobId: `blob-${id}`, threadId: mail[id].threadId, mailboxIds: asSet(mail[id].folders), keywords: mail[id].seen ? { $seen: true } : {}, size: 1,
    receivedAt: '2026-12-01T10:00:00Z', from: [{ email: 'sam@example.org' }], to: [{ email: 'x@example.org' }], subject: `${at === servers.me ? 'me' : 'them'} ${accountId} ${id}`, hasAttachment: false,
  });
  switch (method) {
    case 'Mailbox/get': {
      const asked = ids ?? Object.keys(roles);
      const within = (id: string) => Object.values(mail).filter(({ folders }) => folders.includes(id));
      return { accountId, state: 's', notFound: asked.filter((id) => !(id in roles)), list: asked.filter((id) => id in roles).map((id) => ({
        id, name: id, role: roles[id], parentId: id === 'old' ? 'trash' : null, sortOrder: 0, isSubscribed: true,
        totalEmails: within(id).length, unreadEmails: within(id).filter(({ seen }) => !seen).length, totalThreads: within(id).length, unreadThreads: 0,
        ...at.changed[accountId][id],
      })) };
    }
    case 'Mailbox/query': return { accountId, queryState: 's', ids: Object.keys(roles), total: Object.keys(roles).length };
    case 'Mailbox/set': {
      const created: Record<string, { id: string }> = {}, notDestroyed: Record<string, unknown> = {};
      for (const [key, { role, ...rest }] of Object.entries(args.create ?? {})) {
        const id = `new-${rest.name}`;
        roles[id] = (role as string | undefined) ?? null;
        at.changed[accountId][id] = rest;
        created[key] = { id };
      }
      for (const [id, { role, ...rest }] of Object.entries(args.update ?? {})) {
        if (role !== undefined) roles[id] = role as string | null;
        at.changed[accountId][id] = { ...at.changed[accountId][id], ...rest };
      }
      const destroyed = (args.destroy ?? []).filter((id) => {
        const held = Object.keys(mail).filter((email) => mail[email].folders.includes(id));
        if (!(id in roles)) notDestroyed[id] = { type: 'notFound' };
        else if (held.length > 0 && !args.onDestroyRemoveEmails) notDestroyed[id] = { type: 'mailboxHasEmail' };
        else { held.forEach((email) => { delete mail[email]; }); delete roles[id]; return true; }
        return false;
      });
      return { accountId, newState: 't', created, updated: Object.fromEntries(Object.keys(args.update ?? {}).map((id) => [id, null])), destroyed, notDestroyed };
    }
    case 'Email/query': {
      const inMailbox = JSON.stringify(args.filter ?? {}).match(/"inMailbox":"([^"]+)"/)?.[1];
      const found = JSON.stringify(args.filter ?? {}).includes('hasKeyword') ? [] : Object.keys(mail).filter((id) => (!inMailbox || mail[id].folders.includes(inMailbox)) && !(mail[id].seen && JSON.stringify(args.filter ?? {}).includes('"notKeyword":"$seen"')));
      return { accountId, queryState: 's', ids: found, total: found.length, position: 0 };
    }
    case 'Email/get': return { accountId, state: 's', list: (ids ?? []).filter((id) => mail[id]).map(emailOf), notFound: (ids ?? []).filter((id) => !mail[id]) };
    case 'Thread/get': return { accountId, state: 's', notFound: [], list: [...new Set(ids)].map((id) => ({ id, emailIds: Object.keys(mail).filter((email) => mail[email].threadId === id) })) };
    case 'Email/set': {
      const destroyed = (args.destroy ?? []).filter((id) => mail[id]);
      const notDestroyed = Object.fromEntries((args.destroy ?? []).filter((id) => !mail[id]).map((id) => [id, { type: 'notFound' }]));
      destroyed.forEach((id) => { delete mail[id]; });
      const updated: Record<string, null> = {}, notUpdated: Record<string, unknown> = {};
      for (const [id, patch] of Object.entries(args.update ?? {})) {
        if (!mail[id]) { notUpdated[id] = { type: 'notFound' }; continue; }
        updated[id] = null;
        for (const [path, value] of Object.entries(patch)) {
          if (path === 'mailboxIds') mail[id].folders = Object.keys(value as object);
          else if (path.startsWith('mailboxIds/')) mail[id].folders = [...mail[id].folders.filter((folder) => folder !== path.slice(11)), ...(value ? [path.slice(11)] : [])];
          else if (path === 'keywords/$seen') mail[id].seen = !!value;
        }
      }
      return { accountId, newState: 't', destroyed, notDestroyed, updated, notUpdated };
    }
    default: return { accountId, state: 's', list: [], ids: [], notFound: [] };
  }
}

function respond(at: Server, methodCalls: Call[]): unknown[] {
  const responses: Array<[string, Record<string, unknown>, string]> = [];
  for (const [method, args, tag] of methodCalls) {
    at.calls.push([method, args]);
    const ref = args['#ids'];
    const source = ref && responses.find(([, , id]) => id === ref.resultOf)?.[1];
    const destroyed = args['#destroy'] && responses.find(([, , id]) => id === args['#destroy'].resultOf)?.[1].ids;
    if (destroyed) args.destroy = destroyed as string[];
    const ids = source ? (source.ids as string[] | undefined) ?? (source.list as Array<{ threadId: string }>).map((email) => email.threadId) : args.ids ?? undefined;
    const instead = at.instead(method, args, at.calls.filter(([name]) => name === method).length);
    if (typeof instead === 'string') responses.push(['error', { type: instead }, tag]);
    else { const said = answer(at, method, args, ids); responses.push([method, instead ? instead(said) : said, tag]); }
  }
  return responses;
}

/** Starts both servers without mail and signs both logins in; `me` is the active one. */
export function signInBoth(): void {
  const start = (url: string): Server => ({ url, mail: { own: {}, team: {} }, roles: { own: { ...ROLES }, team: { ...ROLES } }, changed: { own: {}, team: {} }, calls: [], instead: () => undefined, isDown: false, waits: () => undefined });
  servers = { me: start('https://one.example'), them: start('https://two.example') };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const at = Object.values(servers).find((server) => String(url).startsWith(server.url));
    if (!at) throw new Error(`Unexpected request: ${url}`);
    if (at.isDown) throw new TypeError('Failed to fetch');
    const { methodCalls } = JSON.parse(String(init.body)) as { methodCalls: Call[] };
    const waits = at.waits(methodCalls.map(([method]) => method));
    if (waits) await waits;
    return new Response(JSON.stringify({ sessionState: 's', methodResponses: respond(at, methodCalls) }), { status: 200 });
  }));
  const session = { own: { name: 'own', isPersonal: true, accountCapabilities: { 'urn:ietf:params:jmap:mail': {} } }, team: { name: 'team', isPersonal: false, accountCapabilities: { 'urn:ietf:params:jmap:mail': {} } } };
  const clientOf = (login: Login) => Object.assign(JMAPClient.withBearer(servers[login].url, 'x', `${login}@example.org`), { accountId: 'own', accounts: session, apiUrl: `${servers[login].url}/jmap` });
  clients = { me: clientOf('me'), them: clientOf('them') };
  useAuthStore.setState({
    client: clients.me, activeAccountId: 'me', isAuthenticated: true,
    getClientForAccount: ((login: Login) => clients[login]) as never, getAllConnectedClients: (() => new Map(Object.entries(clients))) as never,
  });
  useAccountStore.setState({ activeAccountId: 'me', accounts: (['me', 'them'] as const).map((id) => ({ id, email: `${id}@example.org`, label: id, serverUrl: servers[id].url, isConnected: true })) as never });
}

/** Puts a message on a server; the same id can be in every account. */
export function put(id: string, folders: string[], { login = 'me', account = 'own', threadId = `t-${id}`, seen = true }: { login?: Login; account?: Account; threadId?: string; seen?: boolean } = {}): void {
  servers[login].mail[account][id] = { folders, threadId, seen };
}

/** Where the message is on the server; undefined when it is gone. */
export const where = (id: string, login: Login = 'me', account: Account = 'own'): string[] | undefined => servers[login].mail[account][id]?.folders;

/** Everything on both servers, as "login account id": its folders. */
export function everything(): Record<string, string> {
  return Object.fromEntries(Object.entries(servers).flatMap(([login, { mail }]) => Object.entries(mail).flatMap(([account, messages]) => Object.entries(messages).map(([id, { folders }]) => [`${login} ${account} ${id}`, [...folders].sort().join('+')]))));
}

/** Every change a server was sent, as "login account method" and what it changes. */
export function writes(): string[] {
  return Object.entries(servers).flatMap(([login, { calls }]) => calls.filter(([method]) => method.endsWith('/set')).map(([method, { accountId, create, update, destroy, onDestroyRemoveEmails }]) => {
    const change = { ...(create ? { create: Object.values(create) } : {}), ...(update ? { update } : {}), ...(destroy ? { destroy } : {}), ...(onDestroyRemoveEmails ? { onDestroyRemoveEmails } : {}) };
    return `${login} ${accountId} ${method} ${JSON.stringify(change)}`;
  }));
}
