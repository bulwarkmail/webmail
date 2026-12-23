// With External Mail Warning and Send Checks on, one message got two
// confirmations: the send checks ran one after another and each showed its
// own dialog. They now run together and their confirms are one dialog with a
// section per plugin; one answer goes to both.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HookBus, setConfirmGatherer } from '../plugin-hook-bus';
import { awaitDialog, awaitHostQuestion, gatherConfirms, GATHERED_DIALOG_ID, head, resetDialogLimits, resolveHead } from '../plugin-sandbox/host-dialog';

type Check = (email: { to: string[] }) => Promise<boolean | undefined>;

const confirm = (pluginId: string, title: string, items: string[] = []) => awaitDialog({ pluginId, kind: 'confirm', title, message: '', items, confirmLabel: 'Send anyway', danger: true });

const externalWarning: Check = async () => ((await confirm('external-mail-warning', 'Send outside your organisation?', ['ana@partner.example'])) ? undefined : false);
const sendChecks: Check = async () => ((await confirm('send-checks', 'An IBAN is in the text')) ? undefined : false);

async function nextDialog() {
  for (let i = 0; i < 50 && !head(); i++) await new Promise((r) => setTimeout(r, 0));
  return head();
}

let bus: HookBus<Check>;
beforeEach(() => {
  while (head()) resolveHead(false);
  resetDialogLimits();
  setConfirmGatherer(gatherConfirms);
  bus = new HookBus<Check>(1000, { failClosed: true });
});
afterEach(() => setConfirmGatherer(null));

describe('confirms of several send checks', () => {
  it('show as one dialog with a section per plugin, and one Send sends', async () => {
    bus.register('external-mail-warning', externalWarning);
    bus.register('send-checks', sendChecks);
    const outcome = bus.interceptOutcomeTogether({ to: ['ana@partner.example'] });
    const dialog = await nextDialog();
    expect(dialog?.pluginId).toBe(GATHERED_DIALOG_ID);
    expect(dialog?.sections?.map((s) => [s.pluginId, s.title])).toEqual([
      ['external-mail-warning', 'Send outside your organisation?'],
      ['send-checks', 'An IBAN is in the text'],
    ]);
    expect(dialog?.sections?.[0].items).toEqual(['ana@partner.example']);
    expect(dialog?.confirmLabel).toBe('Send anyway');
    resolveHead(true);
    await expect(outcome).resolves.toBe('allowed');
    expect(head()).toBeNull();
  });

  it('stop the send for both with one Go back', async () => {
    bus.register('external-mail-warning', externalWarning);
    bus.register('send-checks', sendChecks);
    const outcome = bus.interceptOutcomeTogether({ to: [] });
    await nextDialog();
    resolveHead(false);
    await expect(outcome).resolves.toBe('vetoed');
    expect(head()).toBeNull();
  });

  it('show one plugin\'s confirm as it is when only it asks', async () => {
    bus.register('external-mail-warning', externalWarning);
    bus.register('send-checks', async () => undefined);
    const outcome = bus.interceptOutcomeTogether({ to: [] });
    const dialog = await nextDialog();
    expect(dialog?.pluginId).toBe('external-mail-warning');
    expect(dialog?.sections).toBeUndefined();
    resolveHead(true);
    await expect(outcome).resolves.toBe('allowed');
  });

  // Its answer lasts: from then on the plugin may forward to that address.
  it("leave the host's own question about a plugin in a dialog of its own", async () => {
    bus.register('fwd', async () => (await awaitHostQuestion({ pluginId: 'fwd', kind: 'confirm', title: 'Let fwd forward mail to x@partner.example?', message: '' })) ? undefined : false);
    bus.register('send-checks', sendChecks);
    const outcome = bus.interceptOutcomeTogether({ to: [] });

    const first = await nextDialog();
    expect([first?.pluginId, first?.title, first?.sections]).toEqual(['fwd', 'Let fwd forward mail to x@partner.example?', undefined]);
    resolveHead(true);
    const second = await nextDialog();
    expect([second?.pluginId, second?.title]).toEqual(['send-checks', 'An IBAN is in the text']);
    resolveHead(true);
    await expect(outcome).resolves.toBe('allowed');
  });

  it('ask nothing more once a check has stopped the send', async () => {
    bus.register('send-checks', async () => false);
    bus.register('external-mail-warning', externalWarning);
    const outcome = await bus.interceptOutcomeTogether({ to: [] });
    expect(outcome).toBe('vetoed');
    expect(head()).toBeNull();
  });
});
