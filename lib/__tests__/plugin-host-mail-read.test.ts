import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';
import type { IJMAPClient } from '../jmap/client-interface';
import type { Email, Mailbox } from '../jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';

vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

import { dispatchApiCall } from '../plugin-sandbox/host-api';
import { MAX_PLUGIN_FETCH_BYTES } from '../plugin-sandbox/host-api-input';

function plugin(perms: string[]): InstalledPlugin {
  return {
    id: 'reader', name: 'Reader', version: '1.0.0', author: 'test', description: '',
    type: 'hook', permissions: perms, grantedPermissions: perms, entrypoint: 'index.js',
    enabled: true, status: 'running', settings: {},
  };
}

const READER = plugin(['email:read']);
const call = (p: InstalledPlugin, method: string, ...args: unknown[]) => dispatchApiCall(p, method, args);

function mail(id: string, over: Partial<Email> = {}): Email {
  return {
    id, threadId: `t-${id}`, mailboxIds: { inbox: true }, keywords: { $seen: true },
    from: [{ name: 'Bob', email: 'bob@example.com' }], to: [{ email: 'ann@example.com' }],
    subject: `Subject ${id}`, receivedAt: '2026-05-01T10:00:00Z', preview: 'preview', size: 1234,
    hasAttachment: false,
    ...over,
  } as Email;
}

const inbox = { id: 'inbox', name: 'Inbox', role: 'inbox', totalEmails: 12, unreadEmails: 3, sortOrder: 0 } as Mailbox;
const shared = {
  id: 'acc2:box', originalId: 'box', name: 'Team', role: undefined, parentId: undefined,
  totalEmails: 1, unreadEmails: 0, isShared: true, accountId: 'acc2', sortOrder: 1,
} as unknown as Mailbox;

let client: Record<string, ReturnType<typeof vi.fn>>;
const realGetClientForAccount = useAuthStore.getState().getClientForAccount;

beforeEach(() => {
  client = {
    getEmail: vi.fn(async (id: string) => (id === 'm1'
      ? mail('m1', { textBody: [{ partId: '1' }], bodyValues: { 1: { value: 'Full body text' } } } as unknown as Partial<Email>)
      : null)),
    getEmails: vi.fn(async () => ({ emails: [mail('a'), mail('b')], hasMore: false, total: 2 })),
    getMailboxes: vi.fn(async () => [inbox]),
    getAccountId: vi.fn(() => 'acc1'),
  };
  useAuthStore.setState({ client: client as unknown as IJMAPClient });
  useEmailStore.setState({ mailboxes: [inbox, shared], selectedEmail: null });
});

afterEach(() => {
  useAuthStore.setState({ client: null, activeAccountId: null, getClientForAccount: realGetClientForAccount });
  useEmailStore.setState({ mailboxes: [], selectedEmail: null, selectedMailbox: '', emails: [] });
});

describe('api.email.get', () => {
  it('returns any message with its body, not only the open one', async () => {
    const view = await call(READER, 'email.get', 'm1') as { id: string; text: string; from: unknown };
    expect(view).toEqual(expect.objectContaining({
      id: 'm1', subject: 'Subject m1', text: 'Full body text', from: [{ name: 'Bob', email: 'bob@example.com' }],
    }));
    expect(client.getEmail).toHaveBeenCalledWith('m1');
    expect(await call(READER, 'email.get', 'gone')).toBeNull();
  });

  it('asks the owning account for a listed message of a shared folder', async () => {
    client.getEmail.mockImplementation(async (id: string, accountId?: string) => (
      id === 's1' && accountId === 'acc2' ? mail('s1', { subject: 'Shared' }) : null));
    useEmailStore.setState({ selectedMailbox: 'acc2:box', emails: [mail('s1', { mailboxIds: { 'acc2:box': true } })] });
    expect(await call(READER, 'email.get', 's1')).toEqual(expect.objectContaining({ id: 's1', subject: 'Shared' }));
    expect(client.getEmail).toHaveBeenCalledWith('s1', 'acc2');
  });

  it('reads no listed message of another connected login', async () => {
    // Rows can be put in the list by a plugin (onEmailsFetched), stamps included.
    const other = { getEmail: vi.fn(async () => mail('x1', { subject: 'Other login' })) };
    useAuthStore.setState({
      getClientForAccount: ((id: string) => (id === 'login2' ? other : undefined)) as never,
    });
    useEmailStore.setState({ emails: [mail('x1', { sourceClientAccountId: 'login2', sourceAccountId: 'acc9' })] });
    expect(await call(READER, 'email.get', 'x1')).toBeNull();
    expect(other.getEmail).not.toHaveBeenCalled();
    // Nor is the signed-in login asked for an id that belongs to another one.
    expect(client.getEmail).not.toHaveBeenCalled();
  });

  // Ids repeat across accounts: a unified view lists the own message and a
  // group's under the same id, and a bare id named whichever came first.
  it('reads the message of the account a plugin names, and says which account it is', async () => {
    client.getEmail.mockImplementation(async (id: string, accountId?: string) => (
      id === 'm1' ? mail('m1', { subject: accountId === 'grp' ? 'Group' : 'Own' }) : null));
    useAuthStore.setState({
      activeAccountId: 'login1',
      getClientForAccount: ((id: string) => (id === 'login1' ? client : undefined)) as never,
    });
    useEmailStore.setState({
      emails: [
        mail('m1', { sourceClientAccountId: 'login1', sourceAccountId: 'grp' }),
        mail('m1', { sourceClientAccountId: 'login1', sourceAccountId: 'acc1' }),
      ],
    });

    expect(await call(READER, 'email.get', 'm1', 'acc1')).toEqual(expect.objectContaining({ subject: 'Own', accountId: 'acc1' }));
    expect(await call(READER, 'email.get', 'm1', 'grp')).toEqual(expect.objectContaining({ subject: 'Group', accountId: 'grp' }));
    // Without one, as before: the first listed row.
    expect(await call(READER, 'email.get', 'm1')).toEqual(expect.objectContaining({ subject: 'Group', accountId: 'grp' }));
    // An account this login doesn't show is not asked.
    client.getEmail.mockClear();
    expect(await call(READER, 'email.get', 'm1', 'elsewhere')).toBeNull();
    expect(client.getEmail).not.toHaveBeenCalled();
    await expect(call(READER, 'email.get', 'm1', 7)).rejects.toThrow(/accountId must be a string/);
  });

  it('uses the open message when its body is loaded', async () => {
    useEmailStore.setState({ selectedEmail: mail('open', { bodyValues: { 1: { value: 'x' } }, textBody: [{ partId: '1' }] } as unknown as Partial<Email>) });
    expect(await call(READER, 'email.get', 'open')).toEqual(expect.objectContaining({ id: 'open', text: 'x' }));
    expect(client.getEmail).not.toHaveBeenCalled();
  });

  it('needs email:read and a string id', async () => {
    await expect(call(plugin([]), 'email.get', 'm1')).rejects.toThrow(/lacks permission "email:read"/);
    await expect(call(READER, 'email.get', { id: 'm1' })).rejects.toThrow(/emailId must be a string/);
    expect(client.getEmail).not.toHaveBeenCalled();
  });
});

describe('api.email.search', () => {
  it('runs a JMAP filter across all mail, newest first, as summaries', async () => {
    const list = await call(READER, 'email.search', { text: 'invoice', from: 'carol', after: '2026-10-01' }) as { id: string }[];
    expect(list.map((e) => e.id)).toEqual(['a', 'b']);
    expect(list[0]).not.toHaveProperty('text');
    expect(client.getEmails).toHaveBeenCalledWith(undefined, undefined, 20, 0, undefined, false, { text: 'invoice', from: 'carol', after: '2026-10-01T00:00:00.000Z' });
  });

  it('searches one folder, a shared one through its owner, with a subject and attachments', async () => {
    await call(READER, 'email.search', { subject: 'offer', hasAttachment: true, mailboxId: 'acc2:box', limit: 5 });
    expect(client.getEmails).toHaveBeenCalledWith('box', 'acc2', 5, 0, undefined, false, { subject: 'offer', hasAttachment: true });
  });

  // Paging with `position` takes a plugin past the first 50 results (the
  // assistant's batches of more than 50 messages).
  it('asks the server for the page after `position` results', async () => {
    await call(READER, 'email.search', { text: 'invoice', limit: 50, position: 50 });
    expect(client.getEmails).toHaveBeenCalledWith(undefined, undefined, 50, 50, undefined, false, { text: 'invoice' });
  });

  it('takes whole numbers from 0 to 1,000,000 only as the position', async () => {
    await expect(call(READER, 'email.search', { text: 'x', position: -1 })).rejects.toThrow(/position must be a whole number from 0 to 1000000/);
    await expect(call(READER, 'email.search', { text: 'x', position: 1.5 })).rejects.toThrow(/position must be a whole number/);
    await expect(call(READER, 'email.search', { text: 'x', position: '10' })).rejects.toThrow(/position must be a whole number/);
    expect(client.getEmails).not.toHaveBeenCalled();
  });

  it('wants a condition, a real date, at most 50 results, and email:read', async () => {
    await expect(call(READER, 'email.search', {})).rejects.toThrow(/at least one of/);
    await expect(call(READER, 'email.search', { text: '   ' })).rejects.toThrow(/at least one of/);
    await expect(call(READER, 'email.search', { text: 'x', before: 'yesterday' })).rejects.toThrow(/before must be a date/);
    await expect(call(READER, 'email.search', { text: 'x', limit: 51 })).rejects.toThrow(/limit must be a whole number from 1 to 50/);
    await expect(call(READER, 'email.search', { body: 'x' })).rejects.toThrow(/unknown property "body"/);
    await expect(call(plugin([]), 'email.search', { text: 'x' })).rejects.toThrow(/lacks permission "email:read"/);
    expect(client.getEmails).not.toHaveBeenCalled();
  });
});

describe('api.email.list', () => {
  it('returns summaries of a folder page', async () => {
    const list = await call(READER, 'email.list', { mailboxId: 'inbox', limit: 2, position: 10 }) as { id: string }[];
    expect(list.map((e) => e.id)).toEqual(['a', 'b']);
    expect(list[0]).not.toHaveProperty('text');
    expect(client.getEmails).toHaveBeenCalledWith('inbox', undefined, 2, 10);
  });

  it('asks the owning account for a shared folder', async () => {
    await call(READER, 'email.list', { mailboxId: 'acc2:box' });
    expect(client.getEmails).toHaveBeenCalledWith('box', 'acc2', 50, 0);
  });

  it('names the account of each message', async () => {
    const own = await call(READER, 'email.list', { mailboxId: 'inbox' }) as { accountId?: string }[];
    const team = await call(READER, 'email.list', { mailboxId: 'acc2:box' }) as { accountId?: string }[];
    expect(own.map((e) => e.accountId)).toEqual(['acc1', 'acc1']);
    expect(team.map((e) => e.accountId)).toEqual(['acc2', 'acc2']);
  });

  it('caps the page at 100 and refuses unknown folders', async () => {
    await expect(call(READER, 'email.list', { limit: 101 })).rejects.toThrow(/limit must be a whole number from 1 to 100/);
    await expect(call(READER, 'email.list', { mailboxId: 'nope' })).rejects.toThrow(/no mailbox with id "nope"/);
    await expect(call(READER, 'email.list', { mailbox: 'inbox' })).rejects.toThrow(/unknown property "mailbox"/);
    await expect(call(plugin([]), 'email.list')).rejects.toThrow(/lacks permission "email:read"/);
    expect(client.getEmails).not.toHaveBeenCalled();
  });
});

describe('api.mailboxes.list', () => {
  it('returns plain folder views', async () => {
    expect(await call(READER, 'mailboxes.list')).toEqual([
      { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, totalEmails: 12, unreadEmails: 3 },
      { id: 'acc2:box', name: 'Team', role: null, parentId: null, totalEmails: 1, unreadEmails: 0 },
    ]);
    await expect(call(plugin(['email:write']), 'mailboxes.list')).rejects.toThrow(/lacks permission "email:read"/);
  });

  it('asks the server when the app has not loaded folders yet', async () => {
    useEmailStore.setState({ mailboxes: [] });
    expect(await call(READER, 'mailboxes.list')).toHaveLength(1);
    expect(client.getMailboxes).toHaveBeenCalled();
  });
});

// The bytes of an attachment or of a whole message, for an untrusted plugin
// (no { privileged: true } in these calls, which is the point).
describe('message bytes', () => {
  const ARCHIVER = plugin(['email:blob-read']);

  const invoice = { partId: '2', blobId: 'blob-pdf', name: 'invoice.pdf', type: 'application/pdf', size: 3 };
  const huge = { partId: '3', blobId: 'blob-big', name: 'big.iso', type: 'application/octet-stream', size: MAX_PLUGIN_FETCH_BYTES + 1 };

  const message = {
    id: 'm1', threadId: 't1', blobId: 'blob-raw', size: 4, mailboxIds: { inbox: true }, keywords: {},
    subject: 'Invoice', receivedAt: '2026-05-01T10:00:00Z', attachments: [invoice, huge],
  } as unknown as Email;

  let client: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(() => {
    client = {
      getEmail: vi.fn(async (id: string) => (id === 'm1' ? message : null)),
      fetchBlobArrayBuffer: vi.fn(async (blobId: string) => {
        if (blobId === 'blob-raw') return new TextEncoder().encode('From').buffer;
        return new Uint8Array([1, 2, 3]).buffer;
      }),
      getAccountId: vi.fn(() => 'acc1'),
    };
    useAuthStore.setState({ client: client as unknown as IJMAPClient });
    useEmailStore.setState({ selectedEmail: null, emails: [], selectedMailbox: '' });
  });

  describe('api.email.getAttachment', () => {
    it('returns the bytes of an attachment of that message, to an untrusted plugin', async () => {
      const result = await call(ARCHIVER, 'email.getAttachment', 'm1', 'blob-pdf') as {
        name: string; type: string; size: number; data: ArrayBuffer;
      };
      expect(result.name).toBe('invoice.pdf');
      expect(result.type).toBe('application/pdf');
      expect(result.size).toBe(3);
      expect(result.data).toBeInstanceOf(ArrayBuffer);
      expect([...new Uint8Array(result.data)]).toEqual([1, 2, 3]);
      expect(client.fetchBlobArrayBuffer).toHaveBeenCalledWith('blob-pdf', 'invoice.pdf', 'application/pdf');
    });

    it('refuses a blob that is not an attachment of that message', async () => {
      await expect(call(ARCHIVER, 'email.getAttachment', 'm1', 'blob-raw')).rejects.toThrow(/not an attachment of this message/);
      await expect(call(ARCHIVER, 'email.getAttachment', 'm1', 'someone-elses-blob')).rejects.toThrow(/not an attachment/);
      await expect(call(ARCHIVER, 'email.getAttachment', 'missing', 'blob-pdf')).rejects.toThrow(/no message with id "missing"/);
      expect(client.fetchBlobArrayBuffer).not.toHaveBeenCalled();
    });

    it('refuses attachments over 25 MB before downloading them', async () => {
      await expect(call(ARCHIVER, 'email.getAttachment', 'm1', 'blob-big')).rejects.toThrow(/larger than 26214400 bytes/);
      expect(client.fetchBlobArrayBuffer).not.toHaveBeenCalled();
    });

    it('needs email:blob-read, and string ids', async () => {
      await expect(call(plugin(['email:read']), 'email.getAttachment', 'm1', 'blob-pdf')).rejects.toThrow(/lacks permission "email:blob-read"/);
      await expect(call(ARCHIVER, 'email.getAttachment', 'm1', 7)).rejects.toThrow(/blobId must be a string/);
      expect(client.fetchBlobArrayBuffer).not.toHaveBeenCalled();
    });
  });

  describe('api.email.getRaw', () => {
    it('returns the message source from its own blob', async () => {
      const raw = await call(ARCHIVER, 'email.getRaw', 'm1') as ArrayBuffer;
      expect(new TextDecoder().decode(raw)).toBe('From');
      expect(client.fetchBlobArrayBuffer).toHaveBeenCalledWith('blob-raw', 'message.eml', 'message/rfc822');
    });

    it('refuses big messages, unknown ones and missing permission', async () => {
      client.getEmail.mockResolvedValueOnce({ ...message, size: MAX_PLUGIN_FETCH_BYTES + 1 });
      await expect(call(ARCHIVER, 'email.getRaw', 'm1')).rejects.toThrow(/larger than/);
      await expect(call(ARCHIVER, 'email.getRaw', 'missing')).rejects.toThrow(/no message/);
      await expect(call(plugin([]), 'email.getRaw', 'm1')).rejects.toThrow(/lacks permission "email:blob-read"/);
      expect(client.fetchBlobArrayBuffer).not.toHaveBeenCalled();
    });

    it('reads the source of the account a plugin names', async () => {
      // A group folder is open and its message has the same id as an own one.
      const group = { ...message, blobId: 'blob-group' } as Email;
      client.getEmail.mockImplementation(async (id: string, accountId?: string) => (
        id === 'm1' ? (accountId === 'grp' ? group : message) : null));
      useEmailStore.setState({
        mailboxes: [{ id: 'grp:inbox', originalId: 'inbox', name: 'Inbox', isShared: true, accountId: 'grp' } as never],
        selectedMailbox: 'grp:inbox',
        emails: [{ ...group, mailboxIds: { 'grp:inbox': true } } as Email],
        selectedEmail: { ...group, mailboxIds: { 'grp:inbox': true } } as Email,
      });

      await call(ARCHIVER, 'email.getRaw', 'm1', 'grp');
      expect(client.getEmail).toHaveBeenLastCalledWith('m1', 'grp');
      expect(client.fetchBlobArrayBuffer).toHaveBeenLastCalledWith('blob-group', 'message.eml', 'message/rfc822', 'grp');

      await call(ARCHIVER, 'email.getRaw', 'm1', 'acc1');
      expect(client.getEmail).toHaveBeenLastCalledWith('m1');
      expect(client.fetchBlobArrayBuffer).toHaveBeenLastCalledWith('blob-raw', 'message.eml', 'message/rfc822');
    });

    it('leaves arbitrary blob reads to the privileged tier', async () => {
      await expect(call(ARCHIVER, 'jmap.fetchBlob', 'blob-raw')).rejects.toThrow(/requires the privileged plugin tier/);
    });
  });
});

// api.email.getHeaders: a rule on new mail (auto-tag's List-Unsubscribe) can
// read a header without fetching the whole message.
describe('message headers', () => {
  const headers = (p: InstalledPlugin, ...args: unknown[]) => dispatchApiCall(p, 'email.getHeaders', args);

  let client: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(() => {
    client = {
      getEmailHeaders: vi.fn(async (id: string, names: string[]) => (id === 'm1'
        ? Object.fromEntries(names.filter((n) => n === 'List-Unsubscribe').map((n) => [n, ['<mailto:u@example.com>']]))
        : null)),
      getEmail: vi.fn(),
      getAccountId: vi.fn(() => 'acc1'),
    };
    useAuthStore.setState({ client: client as unknown as IJMAPClient });
    useEmailStore.setState({ selectedEmail: null, emails: [], selectedMailbox: '' });
  });

  describe('api.email.getHeaders', () => {
    it('reads only the named headers, without the body', async () => {
      await expect(headers(READER, 'm1', ['List-Unsubscribe', 'X-Mailer'])).resolves.toEqual({ 'List-Unsubscribe': ['<mailto:u@example.com>'] });
      expect(client.getEmailHeaders).toHaveBeenCalledWith('m1', ['List-Unsubscribe', 'X-Mailer'], undefined);
      expect(client.getEmail).not.toHaveBeenCalled();
    });

    it('refuses names that are no header names, and too many', async () => {
      await expect(headers(READER, 'm1', ['List-Unsubscribe:asRaw'])).rejects.toThrow(/not a header name/);
      await expect(headers(READER, 'm1', Array.from({ length: 21 }, (_, i) => `X-${i}`))).rejects.toThrow(/1-20 header names/);
      await expect(headers(READER, 'm1', [])).rejects.toThrow(/1-20 header names/);
    });

    it('says when there is no such message', async () => {
      await expect(headers(READER, 'gone', ['Subject'])).rejects.toThrow(/no message/);
    });

    it('needs email:read', async () => {
      await expect(headers(plugin([]), 'm1', ['Subject'])).rejects.toThrow(/lacks permission "email:read"/);
    });
  });

  describe('the client\'s getEmailHeaders', () => {
    it('asks Email/get for the header properties only and maps them back to the names', async () => {
      const { MailListSteps } = await import('../jmap/mail-lists');
      const request = vi.fn(async (calls: unknown[][]) => ({
        methodResponses: [['Email/get', { accountId: 'a', list: [{ id: 'm1', 'header:List-Unsubscribe:asRaw:all': [' <mailto:u@example.com>,\r\n <https://example.com/u>'], 'header:X-Mailer:asText:all': [] }] }, '0']],
        sessionState: 's',
        calls,
      }));
      const steps = new MailListSteps({ transport: { request }, accountId: 'a' } as never);
      const headers = await steps.getEmailHeaders('m1', ['List-Unsubscribe', 'X-Mailer']);
      // Raw values come unfolded and trimmed.
      expect(headers).toEqual({ 'List-Unsubscribe': ['<mailto:u@example.com>, <https://example.com/u>'] });
      const args = (request.mock.calls[0][0] as unknown[][])[0][1] as { properties: string[] };
      // asText is only for unstructured fields: the server refuses it for List-Unsubscribe.
      expect(args.properties).toEqual(['id', 'header:List-Unsubscribe:asRaw:all', 'header:X-Mailer:asText:all']);
    });
  });
});
