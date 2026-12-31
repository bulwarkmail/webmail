import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';
import { useEmailStore } from '@/stores/email-store';
import { usePolicyStore } from '@/stores/policy-store';
import { DEFAULT_ORGANISATION_POLICY } from '@/lib/admin/organisation-policy';
import { labelHeaderProperties } from '@/lib/classification/labels';
import { setSendGuardSource } from '@/lib/plugin-send-guards';
import { setStoreBackend } from '@/lib/store/client/api';
import { InProcessStore } from '@/lib/store/__tests__/helpers/in-process-store';
import type { JMAPClient } from '@/lib/jmap/client';
import type { SendItem } from '@/lib/store/outbox/items';
import { startOfflineMode, stricterNow, wipeEverything } from '../offline-mode';
import { getOutboxHooks } from '../outbox-hooks';
import { flushQueue } from '../flush';
import { queueSend, readQueue } from '../queue';
import { writeEnabled } from '../state';

// A message that waited in the outbox goes out under the rules in force when
// it leaves: it is held when one came since that it never met.

// Whose the store is, isn't asked here (store-owner.test.ts).
vi.mock('@/lib/offline/state', async (original) => ({ ...(await original<object>()), storeIsOf: () => true }));

type Organisation = typeof DEFAULT_ORGANISATION_POLICY;
function setPolicy(organisation: Partial<Organisation> | Record<string, unknown>, restrictions: Record<string, unknown> = {}) {
  usePolicyStore.setState({
    loaded: true, source: 'server', subject: { email: 'alice@example.org', groups: [] }, subjectPending: false,
    policy: { ...usePolicyStore.getState().policy, restrictions: restrictions as never, organisation: { ...DEFAULT_ORGANISATION_POLICY, ...organisation } as never },
  });
}
const client = () => ({
  getServerUrl: () => 'https://mail.example.org', getUsername: () => 'alice@example.org', getAccountId: () => 'j1', isOfflineOnly: () => false,
  getClientKind: () => 'server' as const, getSessionSnapshot: () => ({ apiUrl: 'https://mail.example.org/jmap' }), getAuthHeader: () => 'Basic x', keywordSortInverted: () => null,
  sendEmail: vi.fn(async () => ({ scheduled: false, emailId: 'sent-1', emailSubmissionId: 'sub-1' })), pruneEmailSubmissions: vi.fn(async () => {}),
});

let stop: () => void = () => {};
let store: InProcessStore;
beforeEach(() => {
  localStorage.clear();
  store = new InProcessStore();
  setStoreBackend(store);
  useAccountStore.setState({ accounts: [{ id: 'acc', label: 'alice', serverUrl: 'https://mail.example.org', username: 'alice@example.org' } as never] });
  useAuthStore.setState({ isAuthenticated: true, activeAccountId: 'acc', client: null, identities: [{ id: 'i1', name: 'Alice', email: 'alice@example.org' }] as never });
  setSendGuardSource(null);
  writeEnabled(['acc']);
  setPolicy({});
});
afterEach(async () => {
  stop();
  stop = () => {};
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => true });
  await wipeEverything();
});

const TO_BOB = ['bob@example.org'];
/** The user presses Send without a connection. */
async function sendOffline(to: string[], text = 'Hello', options: Record<string, unknown> = {}) {
  stop = startOfflineMode();
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => false });
  const args = [to, 'Offer', text, undefined, undefined, 'i1', 'Alice <alice@example.org>', undefined, 'Alice', `<p>${text}</p>`, undefined, undefined, undefined, undefined, undefined, { outbox: true, ...options }];
  expect((await useEmailStore.getState().sendEmail(client() as never, ...(args as unknown as [string[], string, string]))).queued).toBe(true);
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => true });
}
/** The connection is back: what left, and what is still there. */
async function reconnect() {
  const c = client();
  await flushQueue('acc', c as unknown as JMAPClient, { notify: vi.fn(), allowed: () => true, stricterNow });
  return { sent: c.sendEmail.mock.calls.length, left: (await readQueue('acc')).outbox.map((e) => e.status) };
}
const SENT = { sent: 1, left: [] };
const HELD = { sent: 0, left: ['held'] };
const rule = (over: Record<string, unknown> = {}) => ({ dataProtection: { rules: [{ id: 'r', message: 'No', action: 'block', detector: 'phrase', phrase: 'Falcon', externalOnly: false, exceptDomains: [], ...over }] } });
const LABEL = { id: 'c', name: 'Confidential', color: '#000000', marking: 'C', description: '', sensitivity: '', subjectPrefix: '', extraHeaderValue: '' };

describe('mail that waited offline', () => {
  it('goes out when the rules are the ones it was finished under', async () => {
    const rules = {
      disclaimer: { html: '<p>Confidential notice</p>', text: '' }, signature: { html: '<p>ACME</p>', text: '', fields: [] },
      externalMail: { ...DEFAULT_ORGANISATION_POLICY.externalMail, recipientWarning: true }, ...rule({ phrase: 'Hello', action: 'confirm' }),
    };
    setPolicy(rules, { signature: { locked: true } });
    await sendOffline(['ana@partner.example']);
    expect(await reconnect()).toEqual(SENT);
  });

  it('goes out when the rules got looser', async () => {
    setPolicy({ disclaimer: { html: '<p>Notice</p>', text: '' }, ...rule() });
    await sendOffline(TO_BOB);
    setPolicy({});
    expect(await reconnect()).toEqual(SENT);
  });

  it.each<[string, Record<string, unknown>, Record<string, unknown>?]>([
    ['a disclaimer was added', { disclaimer: { html: '<p>Notice</p>', text: '' } }],
    ['the organisation signature was locked', { signature: { html: '<p>ACME</p>', text: '', fields: [] } }, { signature: { locked: true } }],
    ['a rule now stops its text', rule({ phrase: 'hello' })],
    ['a rule now asks about its text', rule({ phrase: 'hello', action: 'confirm' })],
  ])('is held when %s', async (_what, organisation, restrictions) => {
    await sendOffline(TO_BOB);
    setPolicy(organisation, restrictions);
    expect(await reconnect()).toEqual(HELD);
  });

  it('is held when the disclaimer reads differently now', async () => {
    setPolicy({ disclaimer: { html: '<p>Notice</p>', text: '' } });
    await sendOffline(TO_BOB);
    setPolicy({ disclaimer: { html: '<p>New notice</p>', text: '' } });
    expect(await reconnect()).toEqual(HELD);
  });

  it.each<[string, Record<string, unknown>, Record<string, unknown>?]>([
    ['a new rule about other text', rule()],
    ['a new rule that only informs', rule({ phrase: 'hello', action: 'inform' })],
    ['a signature users may change', { signature: { html: '<p>ACME</p>', text: '', fields: [] } }],
  ])('is not held for %s', async (_what, organisation, restrictions) => {
    await sendOffline(TO_BOB);
    setPolicy(organisation, restrictions);
    expect(await reconnect()).toEqual(SENT);
  });

  it('is held by the new question about outside recipients only when it has one', async () => {
    const warn = { externalMail: { ...DEFAULT_ORGANISATION_POLICY.externalMail, recipientWarning: true } };
    await sendOffline(TO_BOB);
    setPolicy(warn);
    expect(await reconnect()).toEqual(SENT);

    stop();
    setPolicy({});
    await sendOffline(['ana@partner.example']);
    setPolicy(warn);
    expect(await reconnect()).toEqual(HELD);
  });

  it('is held when its label is gone or needs encryption by now', async () => {
    const labels = (list: unknown[]) => ({ labels: { list, defaultId: '', required: false, extraHeader: '' } });
    setPolicy(labels([LABEL]));
    await sendOffline(TO_BOB, 'Hello', { labelHeaders: labelHeaderProperties(LABEL as never, '') });
    const [entry] = (await readQueue('acc')).outbox;
    expect(stricterNow(entry)).toBe(false);
    setPolicy(labels([{ ...LABEL, requireEncryption: true }]));
    expect(stricterNow(entry)).toBe(true);
    setPolicy(labels([{ ...LABEL, id: 'other', name: 'Internal', marking: 'I' }]));
    expect(await reconnect()).toEqual(HELD);
  });

  it('queued by an older version is held once a rule it says nothing about is on', async () => {
    const old = { labelRequired: false, hasLabel: false, guards: [] };
    const item: SendItem = { kind: 'email', args: [TO_BOB, 'Offer', 'Hello'] };
    await queueSend('acc', { subject: 'Offer', to: TO_BOB }, item, old);
    const [entry] = (await readQueue('acc')).outbox;
    expect(stricterNow(entry)).toBe(false);
    setPolicy({ disclaimer: { html: '<p>Notice</p>', text: '' } });
    expect(stricterNow(entry)).toBe(true);
  });

  it('signed or encrypted is held for any new rule, since it can not be read', async () => {
    await queueSend('acc', { subject: 'S', to: TO_BOB }, { kind: 'raw', blobId: 'b', identityId: 'i1' }, { labelRequired: false, hasLabel: false, guards: [], rules: {} });
    const [entry] = (await readQueue('acc')).outbox;
    expect(stricterNow(entry)).toBe(false);
    setPolicy(rule());
    expect(stricterNow(entry)).toBe(true);
  });

  it('signed or encrypted with a label is held once a label is gone or needs encryption', async () => {
    const labels = (list: unknown[]) => ({ labels: { list, defaultId: '', required: false, extraHeader: '' } });
    setPolicy(labels([LABEL]));
    stop = startOfflineMode();
    const raw = new Blob(['From: Alice <alice@example.org>\r\nTo: bob@example.org\r\nSIO-Label: marking="C"\r\n\r\nx']);
    await getOutboxHooks()!.queueRaw(client() as never, raw, { identityId: 'i1' });
    const [entry] = (await readQueue('acc')).outbox;
    setPolicy(labels([LABEL, { ...LABEL, id: 'other', marking: 'I' }]));
    expect(stricterNow(entry)).toBe(false);
    setPolicy(labels([{ ...LABEL, requireEncryption: true }]));
    expect(stricterNow(entry)).toBe(true);
  });

  it('asks for the label rules of the address it is sent from', async () => {
    const required = { labels: { list: [LABEL], defaultId: '', required: true, extraHeader: '' } };
    const scoped = () => usePolicyStore.setState({
      subject: { email: 'alice@example.org', groups: ['team@example.org'] },
      rawPolicy: { scopes: [{ id: 's', label: 'Team', match: { groups: ['team@example.org'] }, policy: {} }] } as never,
      resolveFor: (() => ({ ...usePolicyStore.getState().policy, organisation: { ...DEFAULT_ORGANISATION_POLICY, ...required } })) as never,
    });
    const item: SendItem = { kind: 'email', args: [TO_BOB, 'Offer', 'Hello', undefined, undefined, 'i2', 'team@example.org'] };
    await queueSend('acc', { subject: 'Offer', to: TO_BOB }, item, { labelRequired: false, hasLabel: false, guards: [] });
    const [entry] = (await readQueue('acc')).outbox;
    scoped();
    expect(stricterNow(entry)).toBe(true);
  });
});
