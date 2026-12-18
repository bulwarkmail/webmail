// Opening a message handed its view to every plugin with onEmailOpen, to
// each reader slot's frame and to each shouldShow: the reader built the view
// (with the whole source, the text and a language guess) while it rendered,
// the store built it again for the hook, and each frame got its own copy,
// about 160 kB per plugin per open, made on the page's thread. Now one view
// per message, its costly fields worked out when first posted, posted as one
// JSON string all frames share.
import { afterEach, describe, it, expect, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import type { InstalledPlugin } from '../plugin-types';

const sources = vi.hoisted(() => ({ made: 0 }));
vi.mock('@/lib/email-source', () => ({
  generateEmailSource: (email: { id: string }) => {
    sources.made++;
    return `Message-ID: <${email.id}>\r\n\r\nbody`;
  },
}));
vi.mock('../plugin-sandbox/host-api', () => ({ dispatchApiCall: vi.fn(async () => 'ok') }));

import { emailToReadView, readViewWith } from '../plugin-projection';
import { createBackgroundInstance } from '../plugin-sandbox/host-bridge';
import { sharedJson } from '../plugin-sandbox/plain-data';

const message = (id: string) => ({
  id, threadId: `t-${id}`, mailboxIds: { inbox: true }, keywords: { $seen: true }, subject: `Subject ${id}`,
  from: [{ name: 'Bob', email: 'bob@example.org' }], to: [], receivedAt: '2026-10-01T00:00:00Z',
  preview: 'p', size: 1, hasAttachment: false, headers: [{ name: 'X-Test', value: '1' }],
  textBody: [{ partId: '1', type: 'text/plain' }],
  bodyValues: { 1: { value: `Hello from ${id}, this is the body of the message.`, isTruncated: false } },
} as unknown as Email);

const plugin = (id: string): InstalledPlugin => ({
  id, name: id, version: '1.0.0', author: '', description: '', type: 'hook',
  permissions: ['email:read'], entrypoint: 'index.js', enabled: true, status: 'running', settings: {},
});

const instances: Array<{ destroy(): void }> = [];
afterEach(() => {
  for (const i of instances.splice(0)) i.destroy();
  sources.made = 0;
});

function booted(id: string) {
  const inst = createBackgroundInstance({ plugin: plugin(id), code: '', locale: 'en', tier: 'untrusted' });
  instances.push(inst);
  window.dispatchEvent(new MessageEvent('message', { data: { type: 'init-done', hooks: ['onEmailOpen'], slots: [], shortcuts: [] }, origin: 'null', source: inst.iframe.contentWindow }));
  const posted: Array<Record<string, unknown>> = [];
  vi.spyOn(inst.iframe.contentWindow!, 'postMessage').mockImplementation(((msg: Record<string, unknown>) => { posted.push(msg); }) as never);
  return { inst, posted };
}

describe('the view of an open message', () => {
  it('is made once per message and works out its source only when it is posted', () => {
    const email = message('a');
    const view = emailToReadView(email);
    expect(emailToReadView(email)).toBe(view);
    expect(sources.made).toBe(0);
    // What the reader adds keeps the costly fields unworked.
    const withExtra = readViewWith(view, { blobsReadable: false });
    expect(sources.made).toBe(0);
    expect(JSON.parse(JSON.stringify(withExtra))).toMatchObject({ id: 'a', blobsReadable: false, source: 'Message-ID: <a>\r\n\r\nbody', text: expect.stringContaining('Hello from a') });
    expect(sources.made).toBe(1);
  });

  it('goes to every plugin as one shared JSON copy with the same data', async () => {
    const email = message('b');
    const view = emailToReadView(email);
    const one = booted('one');
    const two = booted('two');
    void one.inst.invokeHook('onEmailOpen', [view]).catch(() => {});
    void two.inst.invokeHook('onEmailOpen', [view]).catch(() => {});
    void one.inst.evaluateShouldShow('email-banner', { email: view }).catch(() => {});

    const hooks = [...one.posted, ...two.posted].filter((m) => m.type === 'hook-invoke');
    expect(hooks).toHaveLength(2);
    for (const msg of hooks) {
      expect(msg.args).toEqual([]);
      expect(typeof msg.argsJson).toBe('string');
    }
    // The very same string, made once.
    expect(hooks[0].argsJson).toBe(hooks[1].argsJson);
    expect(sources.made).toBe(1);
    // What the frame parses is what a copy of the view was.
    expect(JSON.parse(hooks[0].argsJson as string)).toEqual([JSON.parse(JSON.stringify(view))]);
    const ask = one.posted.find((m) => m.type === 'slot-should-show')!;
    expect(JSON.parse(ask.contextJson as string)).toEqual({ deviceType: 'desktop', email: JSON.parse(JSON.stringify(view)) });
  });

  it('shares the view inside the records around it (onReaderNotices: [notices, { email }])', () => {
    const view = emailToReadView(message('c'));
    const text = sharedJson([[], { email: view, deviceType: 'phone', skipped: undefined }]);
    expect(text).not.toBeNull();
    expect(JSON.parse(text!)).toEqual([[], { email: JSON.parse(JSON.stringify(view)), deviceType: 'phone' }]);
    expect(sharedJson([[], { email: view, when: new Date(0) }])).toBeNull();
  });

  it('leaves other values as they were', () => {
    expect(sharedJson([{ id: 'x' }])).toBeNull();
    expect(sharedJson({ when: new Date(0) })).toBeNull();
    expect(sharedJson(['a', 1])).toBeNull();
  });
});
