import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DocumentHost } from '../document-host';
import { flushComposers, resetComposeFlushRegistry } from '@/lib/compose-flush-registry';
import { claimDocument } from '@/lib/documents/across-windows';
import { documentKey, type OpenableDocument } from '@/lib/documents/types';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { documentHandle, registerDocumentHandle, requestCloseDocument, useOpenDocumentsStore } from '@/stores/open-documents-store';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, string>) => (values ? `${key}(${Object.values(values).join()})` : key),
  useLocale: () => 'en',
  useFormatter: () => ({ dateTime: () => '14:05' }),
}));

const EDITOR = 'https://office.example';
const CLOSE = JSON.stringify({ MessageId: 'UI_Close' });
const report: OpenableDocument = { kind: 'file', id: 'f1', login: 'login-b', owner: 'acc-b', name: 'report.docx' };
const store = () => useOpenDocumentsStore.getState();
const frameOf = (doc: OpenableDocument = report) => document.querySelector<HTMLIFrameElement>(`[data-document-frame='${documentKey(doc)}'] iframe`)!;
const sent = () => vi.mocked(fetch).mock.calls.map(([url, init]) => ({ url: String(url), headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) }));
let launch: Record<string, unknown>;
let submits: { target: string; fields: Record<string, string> }[];
let posted: { MessageId: string; Values: Record<string, unknown> }[];

/** The editor in its frame, as far as it talks to the page. */
function editorSays(message: unknown, { doc = report, origin = EDITOR, source = frameOf(doc).contentWindow as Window | null } = {}) {
  act(() => { window.dispatchEvent(new MessageEvent('message', { data: typeof message === 'string' ? message : JSON.stringify(message), origin, source })); });
}
const goInside = (doc = report) => act(async () => {
  frameOf(doc).focus();
  window.dispatchEvent(new Event('blur'));
  await new Promise((r) => setTimeout(r, 5));
});

async function open(doc: OpenableDocument = report, place: 'overlay' | 'pane' = 'overlay') {
  act(() => store().open(doc, { place }));
  await waitFor(() => expect(submits.some((s) => s.target === frameOf(doc).name)).toBe(true));
  const frame = frameOf(doc);
  vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(((data: string) => { posted.push(JSON.parse(data)); }) as never);
  fireEvent.load(frame);
  return frame;
}

beforeEach(() => {
  resetComposeFlushRegistry();
  useOpenDocumentsStore.setState({ documents: [], question: null });
  launch = { url: `${EDITOR}/browser/cool.html?WOPISrc=x`, accessToken: 'secret-token', accessTokenTtl: Date.now() + 6 * 3600_000, readOnly: false };
  submits = [];
  posted = [];
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, headers: new Headers(), json: async () => launch })));
  vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(function (this: HTMLFormElement) {
    submits.push({ target: this.target, fields: Object.fromEntries([...this.querySelectorAll('input')].map((i) => [i.name, i.value])) });
  });
  useAccountStore.setState({ accounts: [{ id: 'login-a', cookieSlot: 0 }, { id: 'login-b', cookieSlot: 3 }] as never });
  useAuthStore.setState({ activeAccountId: 'login-a' });
  render(<DocumentHost />);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('opening a document', () => {
  it('goes through the login it belongs to, not the active one, and leaves no token in the page', async () => {
    await open();
    expect(sent()[0]).toMatchObject({ headers: { 'X-JMAP-Cookie-Slot': '3' }, body: { fileId: 'f1', accountId: 'acc-b' } });
    expect(submits[0].fields.access_token).toBe('secret-token');
    expect(document.documentElement.innerHTML).not.toContain('secret-token');
    expect(JSON.stringify(store().documents)).not.toContain('secret-token');
  });

  it('opens through no other login once its own is gone', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    act(() => store().open({ ...report, login: 'signed-out' }, { place: 'overlay' }));
    await waitFor(() => expect(store().documents).toEqual([]));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('gives each one a frame of its own', async () => {
    const other = { ...report, id: 'f2', name: 'sums.xlsx' };
    await open(report, 'pane');
    await open(other, 'pane');
    expect(frameOf().name).not.toBe(frameOf(other).name);
    expect(submits.map((s) => s.target)).toEqual([frameOf().name, frameOf(other).name]);
  });

  it('keeps the frame while it moves between panes, over the page and out of sight', async () => {
    const frame = await open(report, 'pane');
    const [left, right] = [document.createElement('div'), document.createElement('div')];
    for (const pane of [left, right]) {
      act(() => store().attach(documentKey(report), pane));
      expect(frameOf()).toBe(frame);
    }
    act(() => store().detach(right));
    expect(frame.closest('[data-document-frame]')).toHaveClass('hidden');
    act(() => store().open(report, { place: 'overlay' }));
    expect(frameOf()).toBe(frame);
    expect(frame.closest('[role="dialog"]')).not.toBeNull();
    expect(submits).toHaveLength(1);
  });
});

// Only its own frame is heard, and only while it still shows the editor.
describe('an editor that takes the focus while it loads', () => {
  afterEach(() => { document.body.querySelectorAll('body > input').forEach((el) => el.remove()); });

  it("can't while somebody types elsewhere, until they come over", async () => {
    const input = document.body.appendChild(document.createElement('input'));
    input.focus();
    const frame = await open(report, 'pane');
    expect(frame.inert).toBe(true);
    vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue(new DOMRect(700, 0, 700, 900));
    fireEvent.pointerMove(document.body, { clientX: 300, clientY: 50 });
    expect(frame.inert).toBe(true);
    fireEvent.pointerMove(document.body, { clientX: 800, clientY: 50 });
    expect(frame.inert).toBe(false);
    // The pointer rests there, and they go on typing.
    fireEvent.keyDown(input, { key: 'a' });
    expect(frame.inert).toBe(true);
    // Its window can still take it, inert or not.
    await goInside();
    expect(document.activeElement).toBe(input);
    expect(await documentHandle(documentKey(report))!.save(10)).toBe('saved');
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(frame.inert).toBe(false);
    fireEvent.keyDown(input, { key: 'b' });
    // With the keyboard: the tab's pane hands it over.
    act(() => documentHandle(documentKey(report))!.focus());
    expect(frame.inert).toBe(false);
    expect(document.activeElement).toBe(frame);
  });
});

describe('a message that asks to close the editor', () => {
  it.each([CLOSE, JSON.stringify({ MessageId: 'close' })])('closes it from its own frame: %s', async (message) => {
    await open();
    editorSays(message);
    await waitFor(() => expect(store().documents).toEqual([]));
  });

  it('does nothing from another window, another site or another document', async () => {
    const other = { ...report, id: 'f2' };
    await open();
    await open(other);
    editorSays(CLOSE, { source: window });
    editorSays(CLOSE, { source: window, origin: window.location.origin });
    editorSays(CLOSE, { source: null });
    editorSays(CLOSE, { origin: 'https://elsewhere.example' });
    editorSays('not json');
    editorSays('null');
    await act(async () => {});
    expect(store().documents).toHaveLength(2);
    editorSays(CLOSE, { doc: other });
    await waitFor(() => expect(store().documents.map((entry) => entry.doc.id)).toEqual(['f1']));
  });

  it('works for an editor served from a path on the webmail', async () => {
    launch.url = '/collabora/browser/cool.html';
    await open();
    editorSays(CLOSE, { origin: window.location.origin });
    await waitFor(() => expect(store().documents).toEqual([]));
  });
});

describe('closing with something unsaved', () => {
  const modified = async () => {
    await open();
    editorSays({ MessageId: 'App_LoadingStatus', Values: { Status: 'Frame_Ready' } });
    expect(posted.at(-1)?.MessageId).toBe('Host_PostmessageReady');
    editorSays({ MessageId: 'Doc_ModifiedStatus', Values: { Modified: true } });
  };

  it('waits for the editor to say that it has saved', async () => {
    await modified();
    let closed: boolean | undefined;
    void requestCloseDocument(documentKey(report)).then((ok) => { closed = ok; });
    await waitFor(() => expect(posted.at(-1)?.MessageId).toBe('Action_Save'));
    expect(store().documents).toHaveLength(1);
    editorSays({ MessageId: 'Action_Save_Resp', Values: { success: true } });
    await waitFor(() => expect(closed).toBe(true));
    expect(store().documents).toEqual([]);
  });

  it.each([['keep_open', 1], ['close_anyway', 0]] as const)('asks when it could not save: %s', async (answer, left) => {
    await modified();
    void requestCloseDocument(documentKey(report));
    await waitFor(() => expect(posted.at(-1)?.MessageId).toBe('Action_Save'));
    editorSays({ MessageId: 'Action_Save_Resp', Values: { success: false, errorMsg: 'storage' } });
    expect(await screen.findByText('unsaved_failed')).toBeInTheDocument();
    fireEvent.click(screen.getByText(answer));
    await waitFor(() => expect(store().question).toBeNull());
    expect(store().documents).toHaveLength(left);
  });

  it('asks in the header of the document it was closed in, and in a dialog when its tab closes', async () => {
    await modified();
    const failToSave = async () => {
      await waitFor(() => expect(posted.at(-1)?.MessageId).toBe('Action_Save'));
      editorSays({ MessageId: 'Action_Save_Resp', Values: { success: false, errorMsg: 'storage' } });
      expect(await screen.findByText('unsaved_failed')).toBeInTheDocument();
    };
    fireEvent.click(screen.getByRole('button', { name: 'office_close' }));
    await failToSave();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'keep_open' })).toHaveFocus();
    // Escape keeps this one document open, and doesn't close it again.
    fireEvent.keyDown(screen.getByRole('button', { name: 'keep_open' }), { key: 'Escape' });
    await waitFor(() => expect(store().question).toBeNull());
    expect(store().documents).toHaveLength(1);

    posted = [];
    void requestCloseDocument(documentKey(report));
    await failToSave();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    fireEvent.click(screen.getByText('close_anyway'));
    await waitFor(() => expect(store().documents).toEqual([]));
  });

  it('saves again what changed while it was saving', async () => {
    await open();
    await goInside();
    editorSays({ MessageId: 'Doc_ModifiedStatus', Values: { Modified: true } });
    let closed: boolean | null = null;
    void requestCloseDocument(documentKey(report)).then((ok) => { closed = ok; });
    const saves = () => posted.filter((m) => m.MessageId === 'Action_Save').length;
    await waitFor(() => expect(saves()).toBe(1));
    editorSays({ MessageId: 'Doc_ModifiedStatus', Values: { Modified: true } });
    editorSays({ MessageId: 'Action_Save_Resp', Values: { success: true } });
    await waitFor(() => expect(saves()).toBe(2));
    expect(closed).toBeNull();
    editorSays({ MessageId: 'Action_Save_Resp', Values: { success: true } });
    await waitFor(() => expect(closed).toBe(true));
  });

  it('takes no answer to an earlier save for one to the next', async () => {
    await open();
    await goInside();
    editorSays({ MessageId: 'Doc_ModifiedStatus', Values: { Modified: true } });
    const saves = () => posted.filter((m) => m.MessageId === 'Action_Save').length;
    const { save } = documentHandle(documentKey(report))!;
    expect(await save(20)).toBe('failed');
    const second = vi.fn();
    void save(5000).then(second);
    // The first one's answer, late: what was typed since is not in it.
    editorSays({ MessageId: 'Action_Save_Resp', Values: { success: true } });
    await waitFor(() => expect(saves()).toBe(2));
    expect(second).not.toHaveBeenCalled();
    editorSays({ MessageId: 'Action_Save_Resp', Values: { success: false, result: 'unmodified' } });
    await waitFor(() => expect(second).toHaveBeenCalledWith('saved'));
  });

  it('asks where the editor does not say, once somebody was in it', async () => {
    await open();
    await goInside();
    void requestCloseDocument(documentKey(report));
    expect(await screen.findByText('unsaved_unknown')).toBeInTheDocument();
    fireEvent.click(screen.getByText('keep_open'));
    await waitFor(() => expect(store().question).toBeNull());
    expect(store().documents).toHaveLength(1);
  });

  it('asks about one document after the other when several are closed at once', async () => {
    const docs = ['one', 'two'].map((id) => ({ ...report, id, name: `${id}.docx` }));
    const answers = docs.map((doc) => {
      store().open(doc, { place: 'pane' });
      registerDocumentHandle(documentKey(doc), { save: async () => 'failed', focus: () => {} });
      return requestCloseDocument(documentKey(doc));
    });
    for (const doc of docs) {
      await waitFor(() => expect(store().question?.name).toBe(doc.name));
      store().question!.answer(true);
    }
    expect(await Promise.all(answers)).toEqual([true, true]);
    expect([store().documents, store().question]).toEqual([[], null]);
  });

  it('lets go of the question about a document that is closed another way, so others can still close', async () => {
    const minutes: OpenableDocument = { ...report, id: 'f2', name: 'minutes.docx' };
    await open();
    await open(minutes);
    const stop = [report, minutes].map((doc) => registerDocumentHandle(documentKey(doc), { save: async () => 'failed', focus: () => {} }));
    let first!: Promise<boolean>;
    await act(async () => { first = requestCloseDocument(documentKey(report)); });
    expect(store().question?.key).toBe(documentKey(report));
    await act(async () => { store().close(documentKey(report)); });
    await expect(first).resolves.toBe(true);
    await act(async () => { void requestCloseDocument(documentKey(minutes)); });
    expect(store().question?.key).toBe(documentKey(minutes));
    await act(async () => { store().question!.answer(false); });
    stop.forEach((off) => off());
  });

  it('asks nothing for one nobody touched, or that is read-only', async () => {
    await open();
    expect(await requestCloseDocument(documentKey(report))).toBe(true);
    launch.readOnly = true;
    await open();
    await goInside();
    expect(await requestCloseDocument(documentKey(report))).toBe(true);
  });

  it('is saved before a sign-out, which hears the name of one that was not', async () => {
    await modified();
    const flushed = flushComposers(2000);
    await waitFor(() => expect(posted.at(-1)?.MessageId).toBe('Action_Save'));
    editorSays({ MessageId: 'Action_Save_Resp', Values: { success: true } });
    expect(await flushed).toEqual({ total: 1, settled: 1, failed: 0, timedOut: false });
    editorSays({ MessageId: 'Doc_ModifiedStatus', Values: { Modified: true } });
    const again = flushComposers(2000);
    editorSays({ MessageId: 'Action_Save_Resp', Values: { success: false } });
    expect(await again).toMatchObject({ failed: 1, documents: ['report.docx'] });
  });
});

it.each([
  ['with its login', []],
  ['when its login has to sign in again', [{ id: 'login-b', cookieSlot: 3, awaitingSignIn: true }]],
])('goes %s, also over the page, and with it a question about it', async (_when, left) => {
  await open();
  await goInside();
  void requestCloseDocument(documentKey(report));
  expect(await screen.findByText('unsaved_unknown')).toBeInTheDocument();
  act(() => useAccountStore.setState({ accounts: [{ id: 'login-a', cookieSlot: 0 }, ...left] as never }));
  await waitFor(() => expect(document.querySelector('iframe')).toBeNull());
  expect(screen.queryByText('unsaved_unknown')).toBeNull();
});

describe('when the access of the editor ends', () => {
  it('says so before, and opens it again only when asked, with a new token', async () => {
    launch.accessTokenTtl = Date.now() + 60_000;
    const frame = await open();
    expect(await screen.findByText('access_ends(14:05)')).toBeInTheDocument();
    expect(frameOf()).toBe(frame);
    expect(fetch).toHaveBeenCalledTimes(1);
    launch = { ...launch, accessToken: 'second-token', accessTokenTtl: Date.now() + 6 * 3600_000 };
    fireEvent.click(screen.getByText('save_reopen'));
    await waitFor(() => expect(submits).toHaveLength(2));
    expect(submits[1].fields.access_token).toBe('second-token');
    expect(frameOf()).not.toBe(frame);
    await waitFor(() => expect(screen.queryByText('access_ends(14:05)')).toBeNull());
  });

  it('asks before it opens one again whose editor does not say whether it saved', async () => {
    launch.accessTokenTtl = Date.now() + 60_000;
    const frame = await open();
    await goInside();
    fireEvent.click(await screen.findByText('save_reopen'));
    expect(await screen.findByText('unsaved_unknown')).toBeInTheDocument();
    expect(frameOf()).toBe(frame);
    fireEvent.click(screen.getByText('keep_open'));
    await waitFor(() => expect(screen.queryByText('unsaved_unknown')).toBeNull());
    expect(frameOf()).toBe(frame);
    fireEvent.click(screen.getByText('save_reopen'));
    fireEvent.click(await screen.findByText('close_anyway'));
    await waitFor(() => expect(submits).toHaveLength(2));
  });
});

describe('the same document in another window', () => {
  it('is not opened a second time on a plain http address either, which has no locks', async () => {
    const other = claimDocument(documentKey(report));
    expect(await other.claimed).toBe(true);
    act(() => store().open(report, { place: 'overlay' }));
    expect(await screen.findByText('elsewhere_title(report.docx)', undefined, { timeout: 4000 })).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
    other.release();
    fireEvent.click(screen.getByText('try_again'));
    await waitFor(() => expect(fetch).toHaveBeenCalled());
  });

  it('is not opened a second time', async () => {
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: { request: (_name: string, { signal }: { signal: AbortSignal }) => new Promise((_, reject) => { signal.addEventListener('abort', () => reject(new Error('held'))); }) },
    });
    act(() => store().open(report, { place: 'overlay' }));
    expect(await screen.findByText('elsewhere_title(report.docx)', undefined, { timeout: 4000 })).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
    Reflect.deleteProperty(navigator, 'locks');
  });
});
