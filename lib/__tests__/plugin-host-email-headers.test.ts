import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';
import type { IJMAPClient } from '../jmap/client-interface';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';

// api.email.getHeaders: a rule on new mail (auto-tag's List-Unsubscribe) can
// read a header without fetching the whole message.

vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

import { dispatchApiCall } from '../plugin-sandbox/host-api';

function plugin(perms: string[]): InstalledPlugin {
  return {
    id: 'auto-tag', name: 'Auto tag', version: '1.0.0', author: 'test', description: '',
    type: 'hook', permissions: perms, grantedPermissions: perms, entrypoint: 'index.js',
    enabled: true, status: 'running', settings: {},
  };
}

const TAGGER = plugin(['email:read']);
const call = (p: InstalledPlugin, ...args: unknown[]) => dispatchApiCall(p, 'email.getHeaders', args);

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
afterEach(() => { useAuthStore.setState({ client: null }); });

describe('api.email.getHeaders', () => {
  it('reads only the named headers, without the body', async () => {
    await expect(call(TAGGER, 'm1', ['List-Unsubscribe', 'X-Mailer'])).resolves.toEqual({ 'List-Unsubscribe': ['<mailto:u@example.com>'] });
    expect(client.getEmailHeaders).toHaveBeenCalledWith('m1', ['List-Unsubscribe', 'X-Mailer'], undefined);
    expect(client.getEmail).not.toHaveBeenCalled();
  });

  it('refuses names that are no header names, and too many', async () => {
    await expect(call(TAGGER, 'm1', ['List-Unsubscribe:asRaw'])).rejects.toThrow(/not a header name/);
    await expect(call(TAGGER, 'm1', Array.from({ length: 21 }, (_, i) => `X-${i}`))).rejects.toThrow(/1-20 header names/);
    await expect(call(TAGGER, 'm1', [])).rejects.toThrow(/1-20 header names/);
  });

  it('says when there is no such message', async () => {
    await expect(call(TAGGER, 'gone', ['Subject'])).rejects.toThrow(/no message/);
  });

  it('needs email:read', async () => {
    await expect(call(plugin([]), 'm1', ['Subject'])).rejects.toThrow(/lacks permission "email:read"/);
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
