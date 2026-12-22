import { afterEach, describe, expect, it, vi } from 'vitest';
import { runPluginSendCheck, runPluginSendCheckWithSubject } from '@/lib/outgoing/plugin-send-check';
import { emailHooks } from '@/lib/plugin-hooks';
import { pluginErrorTracker, setConfirmGatherer } from '@/lib/plugin-hook-bus';
import { gatherConfirms } from '@/lib/plugin-sandbox/host-dialog';
import { hookArgsFor, hookResultFor } from '@/lib/plugin-sandbox/hook-payload';
import type { InstalledPlugin, OutgoingEmail } from '@/lib/plugin-types';

vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));

// A send check that asked the user to confirm a subject prefix could only
// change the draft (api.composer.setSubject) after the composer had taken
// the subject to send, so the user had to press Send again (#2107).

const email: OutgoingEmail = { to: ['x@example.org'], cc: [], bcc: [], subject: 'Offer', htmlBody: '', textBody: 't', identityId: 'i', attachments: [] };

function plugin(permissions: string[]): InstalledPlugin {
  return {
    id: 'prefix', name: 'Prefix', version: '1.0.0', author: 'test', description: '', type: 'hook',
    permissions, grantedPermissions: permissions, entrypoint: 'index.js', enabled: true, status: 'running', settings: {},
  };
}

afterEach(() => {
  emailHooks.onBeforeEmailSend.clear();
  pluginErrorTracker.resetAll();
  setConfirmGatherer(null);
  vi.restoreAllMocks();
});

describe('a composer send check that replaces the subject', () => {
  it('is offered it, and the checks after it and the send get the new subject', async () => {
    const later = vi.fn(() => undefined);
    emailHooks.onBeforeEmailSend.register('prefix', () => ({ subject: '[EXTERNAL] Offer' }));
    emailHooks.onBeforeEmailSend.register('other', later);
    const result = await runPluginSendCheckWithSubject(() => email);
    expect(result).toEqual({ outcome: 'allowed', subject: '[EXTERNAL] Offer' });
    expect(later).toHaveBeenCalledWith(expect.objectContaining({ subject: '[EXTERNAL] Offer', canReplaceSubject: true }));
  });

  it('stops the send on a veto after it', async () => {
    emailHooks.onBeforeEmailSend.register('prefix', () => ({ subject: '[EXTERNAL] Offer' }));
    emailHooks.onBeforeEmailSend.register('other', () => false);
    expect((await runPluginSendCheckWithSubject(() => email)).outcome).toBe('vetoed');
  });

  it('stops the send when two checks run together both replace it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    setConfirmGatherer(gatherConfirms);
    emailHooks.onBeforeEmailSend.register('a', async () => ({ subject: '[A] Offer' }));
    emailHooks.onBeforeEmailSend.register('b', async () => ({ subject: '[B] Offer' }));
    expect((await runPluginSendCheckWithSubject(() => email)).outcome).toBe('failed');
  });

  // Run together (one dialog for several confirms), the other checks had
  // already been asked about the old subject when the new one came in.
  it('asks the checks run together again about the new subject', async () => {
    setConfirmGatherer(gatherConfirms);
    const seen: string[] = [];
    emailHooks.onBeforeEmailSend.register('prefix', async (message: OutgoingEmail) => (message.subject.startsWith('[EXTERNAL] ') ? undefined : { subject: `[EXTERNAL] ${message.subject}` }));
    emailHooks.onBeforeEmailSend.register('policy', async (message: OutgoingEmail) => { seen.push(message.subject); return !message.subject.startsWith('['); });
    expect((await runPluginSendCheckWithSubject(() => email)).outcome).toBe('vetoed');
    expect(seen).toEqual(['Offer', '[EXTERNAL] Offer']);
  });

  it('sends the new subject once the checks run together allowed it too', async () => {
    setConfirmGatherer(gatherConfirms);
    const seen: string[] = [];
    emailHooks.onBeforeEmailSend.register('prefix', async () => ({ subject: '[EXTERNAL] Offer' }));
    emailHooks.onBeforeEmailSend.register('policy', async (message: OutgoingEmail) => { seen.push(message.subject); return undefined; });
    expect(await runPluginSendCheckWithSubject(() => email)).toEqual({ outcome: 'allowed', subject: '[EXTERNAL] Offer' });
    expect(seen).toEqual(['Offer', '[EXTERNAL] Offer']);
  });

  it('is not offered where the send keeps its subject (quick reply, plugin forward)', async () => {
    const check = vi.fn(() => undefined);
    emailHooks.onBeforeEmailSend.register('prefix', check);
    expect(await runPluginSendCheck(() => email)).toBe('allowed');
    expect(check.mock.calls[0]).not.toHaveProperty('0.canReplaceSubject');
  });
});

describe('onBeforeEmailSend: the subject a plugin may hand back', () => {
  const offered = [{ ...email, canReplaceSubject: true }];

  it('is offered only to a plugin with compose:write', () => {
    expect(hookArgsFor(plugin(['email:send', 'compose:write']), 'onBeforeEmailSend', offered)[0]).toHaveProperty('canReplaceSubject', true);
    expect(hookArgsFor(plugin(['email:send']), 'onBeforeEmailSend', offered)[0]).not.toHaveProperty('canReplaceSubject');
  });

  it('is cleaned as api.composer.setSubject cleans one', () => {
    expect(hookResultFor(plugin(['email:send', 'compose:write']), 'onBeforeEmailSend', offered, { subject: ' [EXTERNAL]\r\nOffer‮ ' }))
      .toEqual({ subject: '[EXTERNAL] Offer' });
    for (const answer of [undefined, true, false]) {
      expect(hookResultFor(plugin(['email:send']), 'onBeforeEmailSend', [email], answer)).toBe(answer);
    }
  });

  it('is left out where it was not offered or without compose:write', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const writer = plugin(['email:send', 'compose:write']);
    expect(hookResultFor(writer, 'onBeforeEmailSend', [email], { subject: 'x' })).toBeUndefined();
    expect(hookResultFor(plugin(['email:send']), 'onBeforeEmailSend', offered, { subject: 'x' })).toBeUndefined();
    expect(console.warn).toHaveBeenCalledTimes(2);
  });

  it('stops the send when it is not a subject', () => {
    const writer = plugin(['email:send', 'compose:write']);
    expect(() => hookResultFor(writer, 'onBeforeEmailSend', offered, { subject: 42 })).toThrow();
    expect(() => hookResultFor(writer, 'onBeforeEmailSend', offered, { subject: 'x'.repeat(999) })).toThrow(/at most 998/);
  });
});
