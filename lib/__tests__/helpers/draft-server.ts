// A small mail server for drafts: real clients save, send and remove through it,
// and a test looks at what is left.
import { vi } from 'vitest';
import { JMAPClient } from '@/lib/jmap/client';

export interface StoredMessage {
  id: string;
  blobId: string;
  threadId: string;
  subject: string;
  size: number;
  receivedAt: string;
  keywords: Record<string, boolean>;
  mailboxIds: Record<string, boolean>;
  [property: string]: unknown;
}

const MAILBOXES = [
  { id: 'inbox', name: 'Inbox', role: 'inbox' },
  { id: 'drafts', name: 'Drafts', role: 'drafts' },
  { id: 'sent', name: 'Sent', role: 'sent' },
];

type Args = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export class DraftServer {
  private readonly accounts = new Map<string, Map<string, StoredMessage>>();
  private count = 0;
  /** Ids of what this request created, by its `#name`. */
  private references = new Map<string, string>();
  /** `Method accountId ids` of every call, in order. */
  readonly calls: string[] = [];
  /** Reads of messages fail while this is set. */
  readsFail = false;
  /** Whether the answer to a create has the blob id, as it should. */
  namesBlobs = true;

  constructor(readonly name: string) {}

  mail(account: string): Map<string, StoredMessage> {
    let mail = this.accounts.get(account);
    if (!mail) this.accounts.set(account, mail = new Map());
    return mail;
  }

  put(account: string, id: string, subject: string, { draft = false, ...rest }: { draft?: boolean } & Partial<StoredMessage> = {}): StoredMessage {
    const n = ++this.count;
    const message: StoredMessage = {
      id, blobId: `${this.name}-blob-${n}`, threadId: `${this.name}-t-${n}`, subject, size: 100 + n, receivedAt: new Date(Date.UTC(2026, 11, 1, 10, 0, n)).toISOString(),
      keywords: draft ? { $draft: true, $seen: true } : { $seen: true }, mailboxIds: draft ? { drafts: true } : { inbox: true },
      from: [{ email: 'me@example.org' }], to: [{ email: 'bob@example.org' }],
      bodyValues: { 1: { value: `text of ${subject}` } }, textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [{ partId: '1', type: 'text/plain' }],
      ...rest,
    };
    this.mail(account).set(id, message);
    return message;
  }

  subjects(account: string, where: 'drafts' | 'sent' | 'inbox'): string[] {
    return [...this.mail(account).values()].filter((m) => m.mailboxIds[where]).map((m) => m.subject);
  }

  reads(): string[] {
    return this.calls.filter((call) => call.startsWith('Email/get'));
  }

  private nextId(account: string): string {
    const mail = this.mail(account);
    let n = mail.size + 1;
    while (mail.has(`e${n}`)) n++;
    return `e${n}`;
  }

  answer(method: string, args: Args): [string, unknown][] {
    const mail = this.mail(args.accountId as string);
    this.calls.push([method, args.accountId, ...((args.ids ?? args.destroy ?? []) as string[])].join(' '));
    switch (method) {
      case 'Mailbox/get': return [[method, { list: MAILBOXES }]];
      case 'Identity/get': return [[method, { list: [{ id: 'identity-1', email: 'me@example.org' }] }]];
      case 'Email/get':
        if (this.readsFail) return [['error', { type: 'serverFail' }]];
        return [[method, { list: ((args.ids ?? []) as string[]).flatMap((id) => mail.get(id) ?? []), notFound: [] }]];
      case 'Email/set': {
        const created: Args = {};
        for (const [key, message] of Object.entries((args.create ?? {}) as Args)) {
          const { id, blobId, threadId, size } = this.put(args.accountId, this.nextId(args.accountId), message.subject, { ...message });
          created[key] = { id, ...(this.namesBlobs ? { blobId } : {}), threadId, size };
          this.references.set(`#${key}`, id);
        }
        const destroyed = ((args.destroy ?? []) as string[]).filter((id) => mail.delete(id));
        return [[method, { created, destroyed }]];
      }
      case 'EmailSubmission/set': {
        const [submission] = Object.values((args.create ?? {}) as Args);
        if (!submission) return [[method, { destroyed: args.destroy }]];
        const emailId = this.references.get(submission.emailId as string) ?? submission.emailId as string;
        const sent = mail.get(emailId);
        if (sent && args.onSuccessUpdateEmail) Object.assign(sent, { mailboxIds: { sent: true }, keywords: { $seen: true } });
        return [[method, { created: { 1: { id: 'sub-1' } } }], ['Email/set', { updated: { [emailId]: null } }]];
      }
      default: return [[method, { list: [], ids: [] }]];
    }
  }

  async fetch(init: RequestInit | undefined): Promise<Response> {
    const { methodCalls } = JSON.parse(String(init?.body)) as { methodCalls: Array<[string, Args, string]> };
    const methodResponses = methodCalls.flatMap(([method, args, id]) => {
      const back = args['#ids'];
      return this.answer(method, back ? { ...args, ids: [] } : args).map(([name, answer]) => [name, answer, id]);
    });
    return new Response(JSON.stringify({ methodResponses }), { headers: { 'Content-Type': 'application/json' } });
  }
}

/** Real clients on these servers, by their host name; `account` is each login's own. */
export function clientsOn(logins: Record<string, { server: DraftServer; account: string }>): Record<string, JMAPClient> {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { hostname } = new URL(String(input instanceof Request ? input.url : input));
    const login = Object.values(logins).find(({ server }) => hostname === `${server.name}.example`);
    if (!login) throw new Error(`Unexpected request: ${hostname}`);
    return login.server.fetch(init);
  }));
  return Object.fromEntries(Object.entries(logins).map(([name, { server, account }]) => {
    const client = new JMAPClient(`https://${server.name}.example`, 'me@example.org', 'pass');
    Object.assign(client, { apiUrl: `https://${server.name}.example/api`, accountId: account });
    return [name, client];
  }));
}
