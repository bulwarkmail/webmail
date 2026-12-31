import type { JmapMethodCall, JmapResponse } from './protocol';

/** Where a message was read from: the server, the login's own account there, and the account it is in. */
export interface MailOrigin { server: string; own: string; account: string; n: number }

// An own symbol property: it goes along with a copy ({ ...email }), and is left out of JSON,
// of structured clones (the saved start list, the offline store, plugins, other windows) and of Object.keys.
const ORIGIN = Symbol("mail origin");
const known = new Map<string, MailOrigin>();
const byNumber: MailOrigin[] = [];

const servers = new Map<string, string>();
/** The server a URL names, whatever its spelling: its origin and the path it is mounted at. */
export function serverOf(url: string): string {
  let server = servers.get(url);
  if (server === undefined) {
    try {
      const { origin, pathname } = new URL(url);
      server = origin + pathname.replace(/\/+$/, '');
    } catch {
      server = url.replace(/\/+$/, '').toLowerCase();
    }
    servers.set(url, server);
  }
  return server;
}

export const originByNumber = (n: number): MailOrigin | undefined => byNumber[n];

/** The one object for this origin, so two can be compared by identity. */
export function mailOrigin(url: string, own: string, account: string): MailOrigin {
  const server = serverOf(url);
  const name = JSON.stringify([server, own, account]);
  let origin = known.get(name);
  if (!origin) {
    known.set(name, origin = { server, own, account, n: known.size });
    byNumber.push(origin);
  }
  return origin;
}

export const originOf = (email: object | null | undefined): MailOrigin | undefined => (email as { [ORIGIN]?: MailOrigin } | null | undefined)?.[ORIGIN];

/** Whether `other` was read where `message` was. A message that doesn't say is of the list it is in. */
export function mayShareOrigin(message: object, other: object): boolean {
  const origin = originOf(message);
  return !origin || originOf(other) === origin;
}

export function markOrigin<T extends object>(email: T, origin: MailOrigin): T {
  (email as { [ORIGIN]?: MailOrigin })[ORIGIN] = origin;
  return email;
}

/** The server and the login's own account on it, as they are when something is asked. */
export interface Asker { server: string; own: string }

export const askerOf = (client: { getServerUrl(): string; getAccountId(): string }): Asker => ({ server: client.getServerUrl(), own: client.getAccountId() });

/** Marks messages `asker` read from `accountId` (undefined: the login's own account). */
export function markReadFrom({ server, own }: Asker, accountId: string | undefined, emails: readonly unknown[]): void {
  const origin = mailOrigin(server, own, accountId ?? own);
  for (const email of emails) if (email && typeof email === 'object') markOrigin(email, origin);
}

/** Marks the messages of an answer with the account each call asked. Every list, search, message, conversation and push change comes through here. */
export function markAnswer(asker: Asker, asked: JmapMethodCall[], response: JmapResponse): JmapResponse {
  for (const [name, result, callId] of response?.methodResponses ?? []) {
    const list = (result as { list?: unknown } | null)?.list;
    if (name !== 'Email/get' || !Array.isArray(list)) continue;
    const call = asked.find(([, , id]) => id === callId);
    if (call) markReadFrom(asker, call[1].accountId as string | undefined, list);
  }
  return response;
}
