import React, { StrictMode, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import { EmailComposer, type ComposerDraftData } from '@/components/email/email-composer';
import { UploadXHR, uploadClient } from '@/lib/__tests__/helpers/upload-xhr';
import { resetAnnouncerForTests } from '@/lib/announce';
import { resetComposerSessions } from '@/lib/plugin-composer-hooks';
import { useAuthStore } from '@/stores/auth-store';
import { useIdentityStore } from '@/stores/identity-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useToastStore } from '@/stores/toast-store';
import en from '@/locales/en/common.json';
import { usePolicyStore } from '@/stores/policy-store';
import { registerPreSendCheck, resetSendPipeline, type OutgoingContext } from '@/lib/outgoing/send-pipeline';
import { emailHooks } from '@/lib/plugin-hooks';

vi.unmock('next-intl');
// The rich editor draws nothing here; a test changes the body through the
// handler the composer gave it, as the editor does after its own edits.
const richEditor = vi.hoisted(() => ({ rich: false, onChange: null as null | ((html: string) => void) }));
vi.mock('@/components/email/rich-text-editor', () => ({
  RichTextEditor: ({ onChange }: { onChange: (html: string) => void }) => { richEditor.onChange = onChange; return null; },
}));
vi.mock('@/components/email/tag-picker', () => ({
  TagPicker: ({ onToggle }: { onToggle: (id: string) => void }) =>
    <button type="button" onClick={() => onToggle('red')}>Red tag</button>,
}));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/identity/sub-address-helper', () => ({ SubAddressHelper: () => null }));
vi.mock('@/components/templates/template-picker', () => ({ TemplatePicker: () => null }));
vi.mock('@/components/templates/template-form', () => ({ TemplateForm: () => null }));
vi.mock('@/components/files/file-preview-modal', () => ({ FilePreviewModal: () => null }));
vi.mock('@/hooks/use-pro-multi-account-identities', () => ({
  useProMultiAccountIdentities: () => ({ enabled: false, groups: [], allIdentities: [] }),
  stripCrossAccountIdentityPrefix: (id: string) => ({ localAccountId: null, rawId: id }),
}));

// The composer's plugin handle, as a plugin with compose:write reaches it.
const handles = vi.hoisted(() => [] as Array<{ setSubject?: (subject: string) => boolean }>);
vi.mock('@/lib/plugin-sandbox/composer-registry', async original => {
  const actual = await original<typeof import('@/lib/plugin-sandbox/composer-registry')>();
  return { ...actual, registerComposer: (...args: Parameters<typeof actual.registerComposer>) => {
    handles.push(args[0]);
    return actual.registerComposer(...args);
  } };
});

const resources = vi.hoisted(() => ({ files: new Map<string, File>(), progress: new Set<string>() }));
vi.mock('@/lib/plugin-storage', async original => ({
  ...await original<object>(),
  // Avoid IndexedDB File cloning; keep the composer's real staging lifecycle.
  fileStorage: {
    saveFile: async (id: string, file: File) => { resources.files.set(id, file); },
    holdFile: (id: string, file: File) => { resources.files.set(id, file); },
    getFile: async (id: string) => resources.files.get(id) ?? null,
    deleteFile: async (id: string) => { resources.files.delete(id); },
  },
}));
vi.mock('@/lib/upload-progress', async original => {
  const actual = await original<typeof import('@/lib/upload-progress')>();
  return { ...actual, onUploadProgress: (id: string, listener: (loaded: number, total: number) => void) => {
    resources.progress.add(id);
    const stop = actual.onUploadProgress(id, listener);
    return () => { stop(); resources.progress.delete(id); };
  } };
});

const original = {
  auth: useAuthStore.getState(), identity: useIdentityStore.getState(), settings: useSettingsStore.getState(), policy: usePolicyStore.getState(),
};
let client: ReturnType<typeof uploadClient>;
const file = (name: string) => new File(['synthetic attachment'], name, { type: 'text/plain' });
async function advance(ms = 0) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}
async function complete(index: number) {
  act(() => UploadXHR.instances[index].load());
  await advance();
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.useFakeTimers();
  usePolicyStore.setState({ loaded: true, fetching: false, partial: false });
  vi.spyOn(usePolicyStore.getState(), 'fetchPolicy').mockResolvedValue(undefined);
  resources.files.clear(); resources.progress.clear(); UploadXHR.instances = [];
  resetAnnouncerForTests(); resetComposerSessions();
  vi.stubGlobal('XMLHttpRequest', UploadXHR);
  client = uploadClient();
  Object.assign(client, { apiUrl: 'https://upload.invalid/api' });
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('NETWORK FORBIDDEN'); }));
  vi.spyOn(client, 'createDraft').mockResolvedValue('synthetic-saved');
  vi.spyOn(client, 'getEmail').mockResolvedValue({ id: 'synthetic-saved', attachments: [] } as never);
  vi.spyOn(client, 'sendEmail').mockRejectedValue(new Error('SUBMISSION FORBIDDEN'));
  vi.spyOn(client, 'sendRawEmail').mockRejectedValue(new Error('SUBMISSION FORBIDDEN'));
  vi.spyOn(client, 'submitEmail').mockRejectedValue(new Error('SUBMISSION FORBIDDEN'));
  waits.length = 0; delivery.pause = null;
  useAuthStore.setState({ client, activeAccountId: 'login', isAuthenticated: true, isLoading: false,
    getClientForAccount: id => id === 'login' ? client : undefined,
    getAllConnectedClients: () => new Map([['login', client]]),
  });
  useIdentityStore.setState({ identities: [{ id: 'me', name: 'Me', email: 'me@example.test', mayDelete: false }] });
  useSettingsStore.setState({ plainTextMode: true, sendDelaySeconds: 0, sendConfirmation: false,
    attachmentReminderEnabled: false, emptySubjectWarningEnabled: false, placeholderWarningEnabled: false });
  useToastStore.getState().clearToasts();
});
afterEach(async () => {
  cleanup();
  // Drain requests left by a failing assertion before restoring the transport.
  await act(async () => {
    for (const xhr of UploadXHR.instances) { xhr.abort(); await vi.advanceTimersByTimeAsync(0); }
  });
  client.disconnect(); resetAnnouncerForTests(); resetComposerSessions();
  useAuthStore.setState(original.auth); useIdentityStore.setState(original.identity);
  usePolicyStore.setState(original.policy);
  useSettingsStore.setState(original.settings); useToastStore.getState().clearToasts();
  expect(fetch).not.toHaveBeenCalled();
  expect(client.sendEmail).not.toHaveBeenCalled();
  expect(client.sendRawEmail).not.toHaveBeenCalled();
  expect(client.submitEmail).not.toHaveBeenCalled();
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.clearAllTimers(); vi.useRealTimers();
});

const waits = vi.hoisted(() => [] as Array<{ reads: number; result?: string }>);
const delivery = vi.hoisted(() => ({ pause: null as Promise<void> | null }));
vi.mock('@/lib/email-composer-utils', async original => {
  const actual = await original<typeof import('@/lib/email-composer-utils')>();
  return { ...actual, waitForPendingUploads: (...args: Parameters<typeof actual.waitForPendingUploads>) => {
    const wait = { reads: 0 } as typeof waits[number];
    waits.push(wait);
    const pause = delivery.pause;
    delivery.pause = null;
    // Observe the real helper; optionally delay delivery of its result to
    // exercise teardown between helper completion and the Send continuation.
    return actual.waitForPendingUploads(() => { wait.reads++; return args[0](); }, args[1], args[2])
      .then(async result => { wait.result = result; if (pause) await pause; return result; });
  } };
});
type Props = React.ComponentProps<typeof EmailComposer>;
const data = (name: string): ComposerDraftData => ({
  to: 'recipient@example.test', cc: '', bcc: '', subject: `${name} subject`, body: `${name} text`,
  showCc: false, showBcc: false, selectedIdentityId: 'me', subAddressTag: '', mode: 'compose',
  draftId: null, plainTextMode: !richEditor.rich,
});
async function openComposer(strict: boolean) {
  const saved = vi.fn(); const closed = vi.fn(); const discarded = vi.fn(); const failed = vi.fn();
  const send = vi.fn<NonNullable<Props['onSend']>>(async () => false as const);
  const requestCloseRef = { current: null as null | (() => void) };
  let replace!: () => void; let hide!: () => void;
  function Host() {
    const [open, setOpen] = useState(true); const [session, setSession] = useState(0);
    const [initial, setInitial] = useState<ComposerDraftData>(data('A'));
    replace = () => { setInitial(data('B')); setSession(n => n + 1); setOpen(true); };
    hide = () => setOpen(false);
    return <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      {open && <EmailComposer key={session} initialData={initial} onSaveState={saved}
        onClose={() => { closed(); setOpen(false); }} onSend={send} onSendFailed={failed}
        onDiscardDraft={discarded} requestCloseRef={requestCloseRef} />}
    </NextIntlClientProvider>;
  }
  render(strict ? <StrictMode><Host /></StrictMode> : <Host />);
  await advance();
  fireEvent.change(screen.getByTestId('composer-subject'), { target: { value: 'A edited subject' } });
  await advance(1000); saved.mockClear();
  return {
    send, failed, saved, closed, discarded,
    add: async (...files: File[]) => {
      fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files } }); await advance();
    },
    sendNow: async () => { fireEvent.click(screen.getAllByTestId('composer-send')[0]); await advance(); },
    close: async () => { act(() => requestCloseRef.current?.()); await advance(); },
    replace: async () => { act(() => replace()); await advance(); },
    hide: async () => { act(() => hide()); await advance(); },
    discard: async () => {
      fireEvent.click(screen.getByTestId('composer-discard'));
      await advance();
    },
  };
}
async function cancelCloseWait() {
  fireEvent.click(within(screen.getByTestId('composer-save-upload-wait')).getByRole('button', { name: 'Cancel' }));
  await advance();
}
function expectB() {
  expect(screen.getByTestId('composer-subject')).toHaveValue('B subject');
  expect(screen.getByLabelText('Message')).toHaveValue('B text');
  expect(screen.getByText('B.txt')).toBeVisible();
  expect(screen.queryByText('A.txt')).toBeNull(); expect(screen.queryByText('C.txt')).toBeNull();
}

// Host transitions mirror MailApp: message selection calls requestCloseRef;
// opening a separately keyed draft replaces the composer. No MailApp recovery
// decisions are modeled here: the outgoing snapshot is observed independently.
describe.each([false, true])('Send attachment wait, StrictMode=%s', strict => {
  it('completes a normal Send with confirmed attachments and no polling left', async () => {
    const c = await openComposer(strict); await c.add(file('A.txt')); await c.sendNow();
    expect(c.send).not.toHaveBeenCalled();
    await complete(0); await advance(150); await advance(10_000); await advance(50);
    expect(waits[0].result).toBe('completed'); expect(vi.getTimerCount()).toBe(0);
    expect(c.send).toHaveBeenCalledOnce();
    expect(c.send.mock.calls[0][0].attachments).toEqual([expect.objectContaining({ name: 'A.txt', blobId: 'blob-A.txt' })]);
  });

  it('uploads and sends a file the browser has no type for as what its extension says', async () => {
    const c = await openComposer(strict);
    await c.add(new File(['AC1032'], 'Plan.DWG'));
    expect(UploadXHR.instances[0].headers['Content-Type']).toBe('image/vnd.dwg');
    await complete(0);
    await c.sendNow();
    expect(c.send.mock.calls[0][0].attachments).toEqual([expect.objectContaining({ name: 'Plan.DWG', type: 'image/vnd.dwg' })]);
  });

  it('saves an upload completed between autosave and close', async () => {
    const c = await openComposer(strict);
    await c.add(file('A.txt'));
    await advance(2000);
    const saves = vi.mocked(client.createDraft).mock.calls;
    expect(saves).toHaveLength(1);
    expect(saves[0][8] ?? []).toEqual([]);
    await complete(0);
    await c.close();
    expect(c.closed).toHaveBeenCalledOnce();
    expect(saves).toHaveLength(2);
    expect(saves[1][7]).toBe('synthetic-saved');
    expect(saves[1][8]).toEqual([expect.objectContaining({ name: 'A.txt', blobId: 'blob-A.txt' })]);
  });

  it('checks and sends edits made while waiting for an upload', async () => {
    vi.spyOn(client, 'supportsSubmissionExtension').mockReturnValue(true);
    useSettingsStore.setState({ showAdvancedSettings: true });
    const c = await openComposer(strict);
    await c.add(file('A.txt'));
    await c.sendNow();
    expect(c.send).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId('composer-subject'), { target: { value: 'Latest subject' } });
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Latest body' } });
    for (const id of ['priority-high', 'read-receipt-toggle', 'dsn-toggle', 'require-tls-toggle']) {
      if (!screen.queryByTestId('composer-' + id)) fireEvent.click(screen.getByTestId('composer-options-menu'));
      fireEvent.click(screen.getByTestId('composer-' + id));
    }
    fireEvent.click(screen.getByTestId('composer-tags-menu'));
    fireEvent.click(screen.getByText('Red tag'));
    await complete(0);
    await advance(150);
    expect(c.send).toHaveBeenCalledOnce();
    const [message, state] = c.send.mock.calls[0];
    const latest = {
      subject: 'Latest subject', body: 'Latest body', draftId: 'synthetic-saved', priority: 'high',
      requestReadReceipt: true, requestDsn: true, requireTls: true,
    };
    expect(state).toMatchObject({ ...latest, tags: ['red'] });
    expect(message).toMatchObject({
      ...latest, keywords: ['$label:red'],
      attachments: [expect.objectContaining({ name: 'A.txt', blobId: 'blob-A.txt' })],
    });
  });

  it('checks the latest subject when policy loading delays the send', async () => {
    const c = await openComposer(strict);
    act(() => usePolicyStore.setState({ loaded: false, fetching: true }));
    await c.sendNow();
    expect(c.send).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId('composer-subject'), { target: { value: 'While loading' } });
    act(() => usePolicyStore.setState({ loaded: true, fetching: false }));
    await advance();
    expect(c.send).toHaveBeenCalledOnce();
    expect(c.send.mock.calls[0][0].subject).toBe('While loading');
  });

  it('waits for a file added while policy is loading', async () => {
    const c = await openComposer(strict);
    act(() => usePolicyStore.setState({ loaded: false, fetching: true }));
    await c.sendNow();
    await c.add(file('A.txt'));
    act(() => usePolicyStore.setState({ loaded: true, fetching: false }));
    await advance();
    expect(c.send).not.toHaveBeenCalled();
    await complete(0);
    await advance(150);
    expect(c.send).toHaveBeenCalledOnce();
    expect(c.send.mock.calls[0][0].attachments).toEqual([expect.objectContaining({ name: 'A.txt', blobId: 'blob-A.txt' })]);
  });

  it('does not send without a file whose upload failed while policy was loading', async () => {
    const c = await openComposer(strict);
    act(() => usePolicyStore.setState({ loaded: false, fetching: true }));
    await c.sendNow();
    await c.add(file('A.txt'));
    act(() => UploadXHR.instances[0].error()); await advance();
    act(() => usePolicyStore.setState({ loaded: true, fetching: false }));
    await advance(10_000);
    expect(c.send).not.toHaveBeenCalled();
    expect(c.closed).not.toHaveBeenCalled();
  });

  it('refuses every Send while a failed file stands on the message, and sends once it is taken off', async () => {
    const c = await openComposer(strict);
    await c.add(file('A.txt'));
    act(() => UploadXHR.instances[0].error()); await advance();
    for (const presses of [1, 2]) {
      await c.sendNow();
      await advance(10_000);
      expect(useToastStore.getState().toasts.filter(({ title }) => title === en.email_composer.validation.attachment_upload_failed).length, `press ${presses}`).toBeGreaterThan(0);
      expect(c.send).not.toHaveBeenCalled();
      useToastStore.getState().clearToasts();
    }
    fireEvent.click(screen.getByRole('button', { name: `${en.email_composer.recipient_remove} A.txt` })); await advance();
    await c.sendNow();
    expect(c.send).toHaveBeenCalledOnce();
  });

  it.each([
    ['answers with nothing in its place', undefined, { externalAttachment: true, html: '', text: '' }],
    ['leaves one alone the server is too small for', 1, undefined],
  ])('stops a waiting Send when a plugin %s, and sends on the next press', async (_name, limit, answer) => {
    const c = await openComposer(strict);
    if (limit) vi.spyOn(client, 'getMaxSizeUpload').mockReturnValue(limit);
    let close: () => void = () => {};
    const plugin = emailHooks.onBeforeBlobUpload.register('cloud', (id: unknown) => new Promise((resolve) => { close = () => resolve(answer ?? id); }));
    try {
      await c.add(file('A.txt'));
      await c.sendNow();
      act(() => close()); await advance(10_000);
      expect(screen.queryByText('A.txt')).toBeNull();
      expect(c.send).not.toHaveBeenCalled();
      expect(useToastStore.getState().toasts.map(({ title }) => title)).toContain(en.email_composer.send_changed_while_sending);
      await c.sendNow();
      expect(c.send).toHaveBeenCalledOnce();
    } finally {
      plugin.dispose();
    }
  });

  it.each(['discard', 'close', 'unmount'] as const)('sends nothing after %s while policy is loading', async how => {
    const c = await openComposer(strict);
    act(() => usePolicyStore.setState({ loaded: false, fetching: true }));
    await c.sendNow();
    if (how === 'discard') await c.discard(); else if (how === 'close') await c.close(); else await c.hide();
    act(() => usePolicyStore.setState({ loaded: true, fetching: false }));
    await advance(10_000);
    expect(c.send).not.toHaveBeenCalled();
    expect(c.failed).not.toHaveBeenCalled();
    if (how !== 'unmount') expect(c.closed).toHaveBeenCalledOnce();
  });

  it('sends on the next click after a close that failed cancelled the first', async () => {
    const c = await openComposer(strict);
    act(() => usePolicyStore.setState({ loaded: false, fetching: true }));
    await c.sendNow();
    vi.mocked(client.createDraft).mockRejectedValueOnce(new Error('offline'));
    await c.close();
    expect(c.closed).not.toHaveBeenCalled();
    act(() => usePolicyStore.setState({ loaded: true, fetching: false }));
    await advance();
    expect(c.send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await c.sendNow();
    expect(c.send).toHaveBeenCalledOnce();
  });

  it('establishes the no-Send timer baseline and preserves implicit recovery', async () => {
    const c = await openComposer(strict); await c.add(file('A.txt')); await c.hide();
    await complete(0); await advance(10_000);
    expect(waits).toHaveLength(0); expect(vi.getTimerCount()).toBe(0);
    expect(c.saved).toHaveBeenCalledOnce();
    expect(c.saved.mock.calls[0][0]).toMatchObject({ subject: 'A edited subject', body: 'A text', attachments: [] });
  });

  describe.each(['unmount', 'replacement'] as const)('%s during Send', path => {
    it.each(['success', 'failure'] as const)('settles cancellation and leaves background %s uploads owned by the upload pipeline', async terminal => {
      const upload = vi.spyOn(client, 'uploadBlob');
      const c = await openComposer(strict); await c.add(file('A.txt'), file('C.txt')); await c.sendNow();
      const sendWait = waits[0];
      if (path === 'unmount') await c.hide(); else await c.replace();
      expect(c.saved).toHaveBeenCalledOnce();
      expect(c.saved.mock.calls[0][0]).toMatchObject({ subject: 'A edited subject', body: 'A text', attachments: [], unsaved: true });
      expect((upload.mock.calls[0][1] as { signal: AbortSignal }).signal.aborted).toBe(false);
      await advance(150);
      expect(sendWait.result).toBe('cancelled');
      const reads = sendWait.reads;
      if (terminal === 'success') await complete(0);
      else { act(() => UploadXHR.instances[0].error()); await advance(); }
      expect(UploadXHR.instances[1].body?.name).toBe('C.txt'); await complete(1);
      expect(UploadXHR.instances[0].abort).not.toHaveBeenCalled();
      expect(resources.files.size).toBe(0); expect(resources.progress.size).toBe(0);
      if (path === 'replacement') {
        await c.add(file('B.txt')); await complete(2); expectB();
      }
      await advance(10_000);
      expect(vi.getTimerCount()).toBe(0); await advance(60_000);
      expect(sendWait.reads).toBe(reads); expect(vi.getTimerCount()).toBe(0);
      expect(c.send).not.toHaveBeenCalled(); expect(c.closed).not.toHaveBeenCalled();
      expect(c.failed).not.toHaveBeenCalled(); expect(c.discarded).not.toHaveBeenCalled();
      if (path === 'replacement') expectB();
    });
  });

  it.each(['success', 'failure', 'removal'] as const)('keeps a requestClose-cancelled Send cancelled when %s beats the next poll', async terminal => {
    const c = await openComposer(strict); await c.add(file('A.txt')); await c.sendNow(); await c.close();
    expect(screen.getByTestId('composer-save-upload-wait')).toBeVisible();
    if (terminal === 'success') await complete(0);
    else if (terminal === 'failure') { act(() => UploadXHR.instances[0].error()); await advance(); }
    else { fireEvent.click(screen.getByRole('button', { name: 'Cancel upload' })); await advance(); }
    await advance(150); await advance(10_000);
    expect(waits[0].result).toBe('cancelled'); expect(c.send).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0); expect(c.saved).not.toHaveBeenCalled();
    if (terminal === 'failure') {
      expect(c.closed).not.toHaveBeenCalled(); expect(client.createDraft).not.toHaveBeenCalled();
      expect(screen.getByTestId('composer-subject')).toHaveValue('A edited subject');
    } else {
      expect(c.closed).toHaveBeenCalledOnce(); expect(client.createDraft).toHaveBeenCalledOnce();
    }
  });

  it('does not revive an old Send when close is cancelled and a subsequent Send starts', async () => {
    const c = await openComposer(strict); await c.add(file('A.txt')); await c.sendNow(); await c.close();
    await cancelCloseWait();
    await complete(0); await advance(150);
    expect(waits[0].result).toBe('cancelled'); expect(waits[1].result).toBe('cancelled');
    expect(c.send).not.toHaveBeenCalled(); expect(c.closed).not.toHaveBeenCalled();
    await c.add(file('C.txt')); await c.sendNow(); await complete(1); await advance(150); await advance(10_000);
    expect(c.send).toHaveBeenCalledOnce(); expect(waits[2].result).toBe('completed');
    expect(c.send.mock.calls[0][0].attachments?.map(a => a.name)).toEqual(['A.txt', 'C.txt']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('guards the continuation if teardown follows helper completion', async () => {
    const gate = deferred(); delivery.pause = gate.promise;
    const c = await openComposer(strict); await c.add(file('A.txt')); await c.sendNow();
    await complete(0); await advance(150);
    expect(waits[0].result).toBe('completed'); expect(c.send).not.toHaveBeenCalled();
    await c.hide(); await act(async () => gate.resolve()); await advance(10_000);
    expect(c.send).not.toHaveBeenCalled(); expect(c.saved).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps explicit Discard cancellation and replacement isolation', async () => {
    const c = await openComposer(strict); await c.add(file('A.txt'), file('C.txt')); await c.sendNow(); await c.discard();
    await advance(150); await c.replace(); await c.add(file('B.txt')); await complete(1); await advance(10_000);
    expect(waits[0].result).toBe('cancelled'); expect(vi.getTimerCount()).toBe(0);
    expect(UploadXHR.instances.map(x => x.body?.name)).toEqual(['A.txt', 'B.txt']);
    expect(UploadXHR.instances[0].abort).toHaveBeenCalledOnce();
    expect(c.saved).not.toHaveBeenCalled(); expect(c.closed).toHaveBeenCalledOnce(); expect(c.send).not.toHaveBeenCalled(); expectB();
  });
});

// review-composer-3 finding 2: one Send checks and delivers one version of
// the message. An edit while a check or the draft save waits starts the
// checks again on the new message, instead of a mix of the two.
describe('one message per Send', () => {
  afterEach(() => resetSendPipeline());

  it('checks again and sends the edits made while a pre-send check waited', async () => {
    const held = deferred();
    const contexts: OutgoingContext[] = [];
    registerPreSendCheck('held', 10, async context => {
      contexts.push(context);
      if (contexts.length === 1) await held.promise;
      return true;
    });
    const c = await openComposer(false);
    await c.sendNow();
    expect(contexts).toHaveLength(1);
    fireEvent.change(screen.getByTestId('composer-subject'), { target: { value: 'Late subject' } });
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Late text' } });
    fireEvent.change(within(screen.getByTestId('composer-to')).getByRole('combobox'), { target: { value: 'late@external.test' } });
    await c.add(file('late.txt'));
    await complete(0);
    await act(async () => held.resolve());
    await advance(150);
    await advance(3000);
    expect(contexts).toHaveLength(2);
    expect(contexts[1].to).toEqual(['recipient@example.test', 'late@external.test']);
    expect(c.send).toHaveBeenCalledOnce();
    const [message, state] = c.send.mock.calls[0];
    expect(message).toMatchObject({
      subject: 'Late subject', body: 'Late text',
      attachments: [expect.objectContaining({ name: 'late.txt', blobId: 'blob-late.txt' })],
    });
    expect(message.to).toEqual(['recipient@example.test', 'late@external.test']);
    expect(state).toMatchObject({ subject: 'Late subject', body: 'Late text' });
  });

  it('checks again and sends to a group that appeared in Cc while Reply all waited', async () => {
    const lookup = deferred();
    const held = deferred();
    const team = 'team@example.test';
    Object.assign(client, {
      getSharedAccounts: () => [{ id: 'group', name: team }],
      getPrincipalTypes: async () => { await lookup.promise; return { group: 'group' }; },
    });
    useIdentityStore.setState({ identities: [...useIdentityStore.getState().identities, { id: 'team', name: 'Team', email: team, mayDelete: false }] });
    const contexts: OutgoingContext[] = [];
    registerPreSendCheck('held', 10, async context => {
      contexts.push(context);
      await held.promise;
      return true;
    });
    const send = vi.fn<NonNullable<Props['onSend']>>(async () => false as const);
    render(<NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <EmailComposer mode="replyAll" onSend={send} replyTo={{
        from: [{ email: 'bob@example.test' }], to: [{ email: 'me@example.test' }, { email: 'carol@example.test' }],
        cc: [{ email: team }], subject: 'Team',
      }} />
    </NextIntlClientProvider>);
    await advance();
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Count me in' } });
    fireEvent.click(screen.getAllByTestId('composer-send')[0]);
    await advance();
    expect(contexts).toHaveLength(1);
    await act(async () => lookup.resolve());
    await advance();
    await act(async () => held.resolve());
    await advance(3000);
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0].cc).toEqual([team]);
    expect(contexts[1].cc).toEqual([team]);
  });

  it('checks again and sends the signature that loaded while a pre-send check waited (#2130)', async () => {
    const held = deferred();
    const contexts: OutgoingContext[] = [];
    registerPreSendCheck('held', 10, async context => {
      contexts.push(context);
      if (contexts.length === 1) await held.promise;
      return true;
    });
    const c = await openComposer(false);
    await c.sendNow();
    expect(contexts).toHaveLength(1);
    act(() => useIdentityStore.setState({
      identities: [{ id: 'me', name: 'Me', email: 'me@example.test', mayDelete: false, textSignature: 'Late signature' }],
    }));
    await advance();
    await act(async () => held.resolve());
    await advance(150);
    await advance(3000);
    expect(c.send).toHaveBeenCalledOnce();
    expect(c.send.mock.calls[0][0].body).toContain('Late signature');
  });

  it('does not ask a pre-send check again when the edit left what it looked at as it was (#2130)', async () => {
    const held = deferred();
    const contexts: OutgoingContext[] = [];
    registerPreSendCheck('held', 10, async context => {
      contexts.push(context);
      if (contexts.length === 1) await held.promise;
      return true;
    });
    const c = await openComposer(false);
    await c.sendNow();
    expect(contexts).toHaveLength(1);
    fireEvent.input(screen.getByTestId('composer-subject'), { target: { value: 'Late subject' } });
    await act(async () => held.resolve());
    await advance(150);
    await advance(3000);
    expect(contexts).toHaveLength(1);
    expect(c.send).toHaveBeenCalledOnce();
    expect(c.send.mock.calls[0][0].subject).toBe('Late subject');
  });

  // review-composer-4 finding 1.
  it.each(['discard', 'close', 'unmount'] as const)('sends nothing after %s during the save before sending', async how => {
    const held = deferred();
    vi.mocked(client.createDraft).mockImplementationOnce(async () => { await held.promise; return 'draft-1'; });
    const c = await openComposer(false);
    await c.sendNow();
    expect(client.createDraft).toHaveBeenCalledOnce();
    if (how === 'discard') await c.discard(); else if (how === 'close') await c.close(); else await c.hide();
    await act(async () => held.resolve());
    await advance(150);
    await advance(10_000);
    expect(c.send).not.toHaveBeenCalled();
    expect(c.failed).not.toHaveBeenCalled();
  });

  // review-composer-4 finding 2. A plugin's write goes into the subject
  // field like typing and fires `input` there. jsdom lays nothing out, so
  // the field gets a rectangle to count as on screen.
  it('sends once when a pre-send check rewrites the subject itself', async () => {
    const rects = vi.spyOn(HTMLInputElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
    try {
      let runs = 0;
      const written: boolean[] = [];
      const inputs = vi.fn();
      registerPreSendCheck('rewrites', 10, async () => {
        runs += 1;
        const field = screen.getByTestId('composer-subject');
        field.addEventListener('input', inputs);
        const handle = handles.filter(candidate => candidate.setSubject).at(-1)!;
        written.push(handle.setSubject!(`Rewritten ${runs}`));
        field.removeEventListener('input', inputs);
        // review-composer-5 finding 3: the field tells of the change once
        // more when the focus moves on, after the plugin's write is over.
        field.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      });
      const c = await openComposer(false);
      await c.sendNow();
      await advance(3000);
      expect(written).toEqual([true]);
      expect(inputs).toHaveBeenCalledOnce();
      expect(runs).toBe(1);
      expect(c.send).toHaveBeenCalledOnce();
      expect(c.send.mock.calls[0][0].subject).toBe('A edited subject');
    } finally {
      rects.mockRestore();
    }
  });

  // review-composer-5 finding 1: an image goes into the rich text when its
  // upload ends. The editor puts it in by itself, with no event in the page.
  it('sends the body the editor changed by itself while Send waited', async () => {
    richEditor.rich = true;
    try {
      const held = deferred();
      vi.mocked(client.createDraft).mockImplementationOnce(async () => { await held.promise; return 'draft-1'; });
      const c = await openComposer(false);
      await c.sendNow();
      expect(client.createDraft).toHaveBeenCalledOnce();
      act(() => richEditor.onChange!('<p>A text</p><p>late picture</p>'));
      await act(async () => held.resolve());
      await advance(150);
      await advance(3000);
      expect(c.send).toHaveBeenCalledOnce();
      expect(c.send.mock.calls[0][0].htmlBody).toContain('late picture');
    } finally {
      richEditor.rich = false;
    }
  });

  // review-composer-5 finding 2: opened and sent again, the draft left
  // behind would reach the recipient a second time.
  it('removes the draft of a message a plugin sent while the composer was closed', async () => {
    const held = deferred();
    const takeOver = vi.spyOn(emailHooks.onComposeSend, 'takeOver')
      .mockImplementation(async () => { await held.promise; return 'handled'; });
    const removed = vi.spyOn(client, 'removeDraftVersion').mockResolvedValue(true);
    const c = await openComposer(false);
    await c.sendNow();
    await advance(1000);
    expect(takeOver).toHaveBeenCalledOnce();
    await c.close();
    removed.mockClear();
    await act(async () => held.resolve());
    await advance(3000);
    expect(c.send).not.toHaveBeenCalled();
    expect(removed.mock.calls.map(call => call[0])).toContain('synthetic-saved');
  });

  it('says why when the user keeps changing the message while Send waits', async () => {
    let runs = 0;
    registerPreSendCheck('typing', 10, async () => {
      runs += 1;
      // A recipient each time: what the check looks at, so it is asked each round.
      fireEvent.input(within(screen.getByTestId('composer-to')).getByRole('combobox'), { target: { value: `typed${runs}@example.test` } });
      return true;
    });
    const c = await openComposer(false);
    await c.sendNow();
    await advance(3000);
    expect(runs).toBe(5);
    expect(c.send).not.toHaveBeenCalled();
    expect(useToastStore.getState().toasts.map(toast => toast.title))
      .toContain('The message changed while it was being sent. Check it and send again.');
  });

  it('checks once when only the save before sending re-points the files', async () => {
    const check = vi.fn(async () => true);
    registerPreSendCheck('once', 10, check);
    vi.mocked(client.getEmail).mockResolvedValue({
      id: 'synthetic-saved', attachments: [{ blobId: 'part-A', name: 'A.txt', type: 'text/plain', size: 20 }],
    } as never);
    const c = await openComposer(false);
    await c.add(file('A.txt'));
    await complete(0);
    await c.sendNow();
    await advance(3000);
    expect(client.createDraft).toHaveBeenCalledOnce();
    expect(check).toHaveBeenCalledOnce();
    expect(c.send).toHaveBeenCalledOnce();
    expect(c.send.mock.calls[0][0].attachments).toEqual([expect.objectContaining({ name: 'A.txt', blobId: 'part-A' })]);
  });

  it('hands over the draft a save queued behind the send flush left', async () => {
    const held = deferred();
    vi.mocked(client.createDraft)
      .mockImplementationOnce(async () => { await held.promise; return 'draft-1'; })
      .mockResolvedValueOnce('draft-2');
    const c = await openComposer(false);
    await c.sendNow();
    expect(client.createDraft).toHaveBeenCalledOnce();
    // Typing fires `input`; `change` comes only when the field loses focus.
    fireEvent.input(screen.getByTestId('composer-subject'), { target: { value: 'Typed during the save' } });
    await advance(2500);
    await act(async () => held.resolve());
    await advance(150);
    await advance(3000);
    const saves = vi.mocked(client.createDraft).mock.calls;
    expect(saves).toHaveLength(2);
    expect(saves[1][1]).toBe('Typed during the save');
    expect(saves[1][7]).toBe('draft-1');
    expect(c.send).toHaveBeenCalledOnce();
    const [message, state] = c.send.mock.calls[0];
    expect(message).toMatchObject({ subject: 'Typed during the save', draftId: 'draft-2' });
    expect(state).toMatchObject({ subject: 'Typed during the save', draftId: 'draft-2' });
  });

  it('asks about the missing file when the only one is removed while the draft saves', async () => {
    useSettingsStore.setState({ attachmentReminderEnabled: true, attachmentReminderKeywords: ['attached'] });
    const held = deferred();
    vi.mocked(client.createDraft).mockImplementationOnce(async () => { await held.promise; return 'draft-1'; });
    const c = await openComposer(false);
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'The report is attached' } });
    await c.add(file('report.txt'));
    await complete(0);
    await c.sendNow();
    expect(client.createDraft).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Remove report.txt' }));
    await advance();
    await act(async () => held.resolve());
    await advance(150);
    await advance(3000);
    expect(c.send).not.toHaveBeenCalled();
    expect(screen.getByTestId('send-warnings')).toHaveTextContent('attached');
  });
});

// #2130: a plain-text draft says whether its end is the composer's signature,
// so a reopened forward of the user's own mail still gets one.
describe('the signature marker of a plain-text draft', () => {
  it('saves where the signature is', async () => {
    useIdentityStore.setState({ identities: [{ id: 'me', name: 'Me', email: 'me@example.test', mayDelete: false, textSignature: 'Sig' }] });
    await openComposer(false);
    await advance(3000);
    const saves = vi.mocked(client.createDraft).mock.calls;
    expect(saves.length).toBeGreaterThan(0);
    // The composer added it to the handed-in text: its own, at the end.
    expect(saves.at(-1)![13]).toMatchObject({ signatureAtEnd: true });
    expect(saves.at(-1)![2]).toBe('A text\n\n-- \nSig');
  });
});

// #2130: closed while one of the later waits ran, the delay question or the
// save just before the message goes: nothing goes, and nothing is said.
describe('a Send stopped during its later waits', () => {
  afterEach(() => resetSendPipeline());

  it('sends nothing and says nothing when the composer goes while the delay question is open', async () => {
    useSettingsStore.setState({ sendDelaySeconds: 10, explicitSettings: ['sendDelaySeconds'] } as never);
    vi.spyOn(client, 'hasDelayedSend').mockReturnValue(false);
    const c = await openComposer(false);
    await c.sendNow();
    await advance(150);
    expect(screen.getByText(en.email_composer.send_delay_unsupported_title)).toBeInTheDocument();
    await c.hide();
    await advance(3000);
    expect(c.send).not.toHaveBeenCalled();
    expect(useToastStore.getState().toasts.filter(toast => toast.type === 'error')).toEqual([]);
  });

  it('sends nothing when the composer goes during the save just before sending', async () => {
    const rects = vi.spyOn(HTMLInputElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
    const held = deferred();
    let checked = false;
    vi.mocked(client.createDraft).mockImplementation(async () => {
      if (checked) await held.promise;
      return 'draft-1';
    });
    // A plugin's send check changes the subject itself: no new round, but
    // the draft is saved once more before the message goes.
    const stop = emailHooks.onBeforeEmailSend.register('rewrites', () => {
      handles.filter(candidate => candidate.setSubject).at(-1)!.setSubject!('Rewritten');
      checked = true;
      return true;
    });
    try {
      const c = await openComposer(false);
      await c.sendNow();
      await advance(3000);
      expect(checked).toBe(true);
      expect(c.send).not.toHaveBeenCalled();
      await c.hide();
      await act(async () => held.resolve());
      await advance(3000);
      expect(c.send).not.toHaveBeenCalled();
    } finally {
      stop.dispose();
      rects.mockRestore();
    }
  });
});

// review-composer-3 finding 5: "Send anyway" answers the warnings shown for
// the message as it was, not those an edit brings up afterwards.
describe('Send anyway', () => {
  it('asks about problems an edit added after the answer', async () => {
    useSettingsStore.setState({
      emptySubjectWarningEnabled: true, placeholderWarningEnabled: true,
      attachmentReminderEnabled: true, attachmentReminderKeywords: ['attached'],
    });
    const c = await openComposer(false);
    fireEvent.change(screen.getByTestId('composer-subject'), { target: { value: '' } });
    await c.sendNow();
    expect(screen.getByTestId('send-warnings')).toBeVisible();
    act(() => usePolicyStore.setState({ loaded: false, fetching: true }));
    fireEvent.click(screen.getByTestId('send-warnings-send'));
    await advance();
    fireEvent.change(screen.getByTestId('composer-subject'), { target: { value: 'Now with a subject' } });
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Report attached for {{name}}' } });
    act(() => usePolicyStore.setState({ loaded: true, fetching: false }));
    await advance(3000);
    expect(c.send).not.toHaveBeenCalled();
    const list = screen.getByTestId('send-warnings-list');
    expect(list).toHaveTextContent('{{name}}');
    expect(list).toHaveTextContent('attached');
  });

  it('sends without asking again while the answered message stays as it was', async () => {
    useSettingsStore.setState({ emptySubjectWarningEnabled: true });
    const c = await openComposer(false);
    fireEvent.change(screen.getByTestId('composer-subject'), { target: { value: '' } });
    await c.sendNow();
    fireEvent.click(screen.getByTestId('send-warnings-send'));
    await advance(3000);
    expect(c.send).toHaveBeenCalledOnce();
    expect(c.send.mock.calls[0][0].subject).toBe('');
  });

  it('asks about an empty subject again after the text changed it back', async () => {
    useSettingsStore.setState({ emptySubjectWarningEnabled: true });
    const c = await openComposer(false);
    fireEvent.change(screen.getByTestId('composer-subject'), { target: { value: '' } });
    await c.sendNow();
    act(() => usePolicyStore.setState({ loaded: false, fetching: true }));
    fireEvent.click(screen.getByTestId('send-warnings-send'));
    await advance();
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: '' } });
    act(() => usePolicyStore.setState({ loaded: true, fetching: false }));
    await advance(3000);
    expect(c.send).not.toHaveBeenCalled();
    expect(screen.getByTestId('send-warnings')).toBeVisible();
  });
});

// review-composer-3 finding 6: a file put in the place of another with the
// same name, type and size is a change the draft has to save.
describe('replaced attachment', () => {
  it('saves a replacement with the same name, type and size on close', async () => {
    const c = await openComposer(false);
    await c.add(file('same.txt'));
    await complete(0);
    await advance(2000);
    const saves = vi.mocked(client.createDraft).mock.calls;
    expect(saves).toHaveLength(1);
    expect(saves[0][8]).toEqual([expect.objectContaining({ name: 'same.txt', blobId: 'blob-same.txt' })]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove same.txt' }));
    await advance();
    await c.add(new File(['different contents!!'], 'same.txt', { type: 'text/plain' }));
    act(() => UploadXHR.instances[1].load(201, JSON.stringify({ blobId: 'blob-replacement', size: 20, type: 'text/plain' })));
    await advance();
    await c.close();
    expect(c.closed).toHaveBeenCalledOnce();
    expect(saves).toHaveLength(2);
    expect(saves[1][8]).toEqual([expect.objectContaining({ name: 'same.txt', blobId: 'blob-replacement' })]);
  });

  it('does not save again when only the saved parts were re-pointed', async () => {
    vi.mocked(client.getEmail).mockResolvedValue({
      id: 'synthetic-saved', attachments: [{ blobId: 'part-same', name: 'same.txt', type: 'text/plain', size: 20 }],
    } as never);
    const c = await openComposer(false);
    await c.add(file('same.txt'));
    await complete(0);
    await advance(2000);
    await advance(20_000);
    await c.close();
    expect(c.closed).toHaveBeenCalledOnce();
    expect(client.createDraft).toHaveBeenCalledOnce();
  });
});
