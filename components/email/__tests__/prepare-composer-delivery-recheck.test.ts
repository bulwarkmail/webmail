/**
 * What the send checks allowed is what goes out: when another plugin changes
 * the message after them, they get it once more as it is by then. A question
 * the user answered already isn't asked again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OutgoingEmail } from '@/lib/plugin-types';
import { emailHooks } from '@/lib/plugin-hooks';
import { pluginErrorTracker, setConfirmGatherer } from '@/lib/plugin-hook-bus';
import { DEFAULT_ORGANISATION_POLICY } from '@/lib/admin/organisation-policy';
import { usePolicyStore } from '@/stores/policy-store';
import { awaitChoice, awaitDialog, gatherConfirms, head, resetDialogLimits, resolveHead } from '@/lib/plugin-sandbox/host-dialog';
import { beginComposeTakeover, composeTakeoverOptions, endComposeTakeover } from '@/lib/outgoing/compose-takeover';
import { setSendGuardSource } from '@/lib/plugin-send-guards';
import { prepareComposerDelivery } from '../prepare-composer-delivery';

vi.mock('@/stores/toast-store', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

type Input = Parameters<typeof prepareComposerDelivery>[0];
const confirmProtection = vi.fn(async () => true);
const send = (over: Partial<Input> = {}) => prepareComposerDelivery({
  context: { surface: 'composer', to: ['bob@example.com'], cc: [], bcc: [], mode: 'reply', plainText: false },
  recipients: { to: ['bob@example.com'], cc: [], bcc: [] },
  subject: 'Offer', finalized: { html: '<p>Hello Bob</p><blockquote>old text</blockquote>', text: 'Hello Bob\n> old text' },
  authoredText: () => 'Hello Bob', client: null, attachments: () => [], inlineAttachments: [],
  identity: { id: 'i1', name: 'Alice', email: 'alice@example.com' } as never, sender: { fromEmail: 'alice@example.com' }, threading: null,
  composerId: () => 'c1', tags: [], accountId: null, labelChoice: () => undefined, labelOriginal: null,
  requestReadReceipt: false, sendDsn: false, requireTls: false, priority: 'normal', sendDelayTime: () => undefined,
  confirmProtection, unchanged: async () => true, t: (k: string) => k, tSendGuards: (k: string) => k, tClassification: (k: string) => k,
  ...over,
} as unknown as Input);

const undo: Array<{ dispose(): void }> = [];
const seen: OutgoingEmail[] = [];
const check = (handler: (email: OutgoingEmail) => unknown) => undo.push(emailHooks.onBeforeEmailSend.register('forced-check', (async (email: OutgoingEmail) => { seen.push(email); return handler(email); }) as never));
const rewrite = (change: (email: OutgoingEmail) => Partial<OutgoingEmail>) => undo.push(emailHooks.onTransformOutgoingEmail.register('footer', (async (email: OutgoingEmail) => ({ ...email, ...change(email) })) as never));

beforeEach(() => {
  while (head()) resolveHead(false);
  resetDialogLimits();
  setConfirmGatherer(gatherConfirms);
  seen.length = 0;
  confirmProtection.mockClear();
});
afterEach(() => {
  for (const d of undo.splice(0)) d.dispose();
  setConfirmGatherer(null);
  usePolicyStore.setState({ policy: { ...usePolicyStore.getState().policy, organisation: DEFAULT_ORGANISATION_POLICY } });
});

describe('a message another plugin changed after the send checks', () => {
  it.each<[string, Partial<OutgoingEmail>]>([
    ['text', { textBody: 'Hello Bob\nPay to DE89 3704\n> old text' }],
    ['formatted text alone', { htmlBody: '<p>Hello Bob</p><p>Pay to DE89 3704</p><blockquote>old text</blockquote>' }],
    ['subject', { subject: 'Something else' }],
    ['headers', { headers: { 'X-Extra': 'one' } }],
  ])('is checked once more as it goes out: %s', async (_what, change) => {
    check((email) => (seen.length === 1 ? undefined : (void email, false)));
    rewrite(() => change);

    expect(await send()).toBeUndefined();
    expect(seen).toHaveLength(2);
    expect(seen[1]).toMatchObject(change);
    // What the plugin put in counts as written for this message; the quote doesn't.
    if (change.textBody || change.htmlBody) expect(seen[1].authoredText).toBe('Hello Bob\nPay to DE89 3704');
    else expect(seen[1].authoredText).toBe('Hello Bob');
  });

  it('goes out as the plugin made it once they allow it, checked twice at most', async () => {
    check(() => undefined);
    rewrite((email) => ({ textBody: `${email.textBody}\n-- footer`, htmlBody: `${email.htmlBody}<p>-- footer</p>` }));

    const delivery = await send();
    expect(seen).toHaveLength(2);
    expect(delivery).toMatchObject({ handled: false, outgoing: { textBody: 'Hello Bob\n> old text\n-- footer' } });
  });

  it('is checked once when no plugin changed anything', async () => {
    check(() => undefined);
    rewrite(() => ({}));

    expect(await send()).toMatchObject({ handled: false });
    expect(seen).toHaveLength(1);
  });

  it('is held against the data protection rules with what only its formatted part says', async () => {
    usePolicyStore.setState({ policy: { ...usePolicyStore.getState().policy, organisation: { ...DEFAULT_ORGANISATION_POLICY, dataProtection: { rules: [
      { id: 'r', message: 'No project names', action: 'block', detector: 'phrase', phrase: 'Falcon', externalOnly: false, exceptDomains: [] },
    ] } } as never } });
    rewrite((email) => ({ htmlBody: `${email.htmlBody}<p>Falcon</p>` }));

    expect(await send()).toBeUndefined();
  });
});

describe('a question of a send check', () => {
  const ask = (items: string[]) => awaitDialog({ pluginId: 'forced-check', kind: 'confirm', title: 'Send outside?', message: '', items, confirmLabel: 'Send anyway' });
  const answer = async (yes: boolean) => {
    await vi.waitFor(() => expect(head()).not.toBeNull());
    const { items } = head()!;
    resolveHead(yes);
    return items;
  };

  it('is asked once when the second check asks the very same', async () => {
    check(async () => ((await ask(['ana@partner.example'])) ? undefined : false));
    rewrite(() => ({ subject: 'Changed' }));

    const sending = send();
    await answer(true);
    expect(await sending).toMatchObject({ handled: false, outgoing: { subject: 'Changed' } });
    expect(seen).toHaveLength(2);
    expect(head()).toBeNull();
    // The next message is asked about again.
    const next = send();
    await answer(false);
    expect(await next).toBeUndefined();
  });

  it('is asked again when it reads differently', async () => {
    check(async (email) => ((await ask(email.to)) ? undefined : false));
    rewrite(() => ({ to: ['bob@example.com', 'eve@outside.example'] }));

    const sending = send();
    expect(await answer(true)).toEqual(['bob@example.com']);
    expect(await answer(false)).toEqual(['bob@example.com', 'eve@outside.example']);
    expect(await sending).toBeUndefined();
  });

  it('with a checkbox keeps the whole answer', async () => {
    const choices: unknown[] = [];
    check(async () => { choices.push(await awaitChoice({ pluginId: 'forced-check', kind: 'confirm', title: 'Q', message: '', checkbox: { label: 'Remember', checked: false } })); });
    rewrite(() => ({ subject: 'Changed' }));

    const sending = send();
    await vi.waitFor(() => expect(head()).not.toBeNull());
    resolveHead({ confirmed: true, checked: true } as never);
    await sending;
    expect(choices).toEqual([{ confirmed: true, checked: true }, { confirmed: true, checked: true }]);
  });
});

describe('a message that waits for another signed send from the same address', () => {
  it('is not sent when it was closed or changed meanwhile, and lets go of the composer', async () => {
    const handler = vi.fn(async () => false);
    undo.push(emailHooks.onComposeSend.register('smime', handler as never));
    const earlier = beginComposeTakeover('i1', { requireTls: true });
    let unchanged = true;
    const onTakeover = vi.fn();

    const sending = send({ unchanged: async () => unchanged, onTakeover });
    await vi.waitFor(() => expect(onTakeover).toHaveBeenCalledWith(true));
    unchanged = false;
    endComposeTakeover(earlier);

    expect(await sending).toBe('changed');
    expect(handler).not.toHaveBeenCalled();
    expect(onTakeover).toHaveBeenLastCalledWith(false);
    // Its own takeover is closed: the next one with other options opens at once.
    unchanged = true;
    expect(await send({ requireTls: true })).toMatchObject({ handled: true });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(composeTakeoverOptions('smime', 'i1')).toBeNull();
  });
});

describe('a signing plugin turned off for its errors after the send check', () => {
  it('holds the message, though no handler of it is left', async () => {
    const tellHeld = vi.fn();
    const plugin = { id: 'smime', name: 'S/MIME', status: 'running', holdsSends: undefined as true | undefined };
    setSendGuardSource({ snapshot: () => ({ plugins: [plugin as never], forced: () => false }), subscribe: () => () => {}, tellHeld });
    try {
      expect(await send({ unchanged: async () => { Object.assign(plugin, { status: 'error', holdsSends: true }); return true; } })).toBeUndefined();
      expect(tellHeld).toHaveBeenCalledWith(['smime']);
    } finally {
      setSendGuardSource(null);
    }
  });

  it('asks about the plugin at the third send it failed, and no send goes without the answer', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const tellHeld = vi.fn();
    const plugin = { id: 'smime', name: 'S/MIME', status: 'running', holdsSends: undefined as true | undefined };
    setSendGuardSource({ snapshot: () => ({ plugins: [plugin as never], forced: () => false }), subscribe: () => () => {}, tellHeld });
    pluginErrorTracker.setAutoDisableCallback((id) => {
      emailHooks.onComposeSend.removePlugin(id);
      Object.assign(plugin, { status: 'error', holdsSends: true });
    });
    emailHooks.onComposeSend.register('smime', () => { throw new Error('no key'); });
    try {
      expect(await send()).toBeUndefined();
      expect(await send()).toBeUndefined();
      expect(tellHeld).not.toHaveBeenCalled();
      expect(await send()).toBeUndefined();
      expect(tellHeld).toHaveBeenCalledTimes(1);
      expect(await send()).toBeUndefined();
      expect(tellHeld).toHaveBeenCalledTimes(2);
    } finally {
      setSendGuardSource(null);
      pluginErrorTracker.setAutoDisableCallback(() => {});
      pluginErrorTracker.resetAll();
      vi.mocked(console.error).mockRestore();
    }
  });
});
