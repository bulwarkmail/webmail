import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WopiEditor } from '@/components/files/wopi-editor';

// The office editor may ask to be closed. Only its own frame is heard, and
// only while it still shows the editor.

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key, useLocale: () => 'en' }));

const CLOSE = JSON.stringify({ MessageId: 'UI_Close' });
const onClose = vi.fn();

async function open(url: string): Promise<Window> {
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true, status: 200, headers: new Headers(), json: async () => ({ url, accessToken: 't', accessTokenTtl: 0, readOnly: false }),
  })));
  render(<WopiEditor target={{ kind: 'file', id: 'f1', name: 'report.docx' }} onClose={onClose} />);
  // The form is on the page a moment before the effects that send it and listen for its frame have run.
  await waitFor(() => expect(HTMLFormElement.prototype.submit).toHaveBeenCalled());
  return document.querySelector('iframe')!.contentWindow!;
}

function post(source: Window | null, origin: string, data: unknown) {
  act(() => { window.dispatchEvent(new MessageEvent('message', { data, origin, source })); });
}

beforeEach(() => {
  onClose.mockReset();
  vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a message that asks to close the office editor', () => {
  it.each([CLOSE, JSON.stringify({ MessageId: 'close' })])('closes it from its own frame: %s', async (message) => {
    const frame = await open('https://office.example/browser/cool.html?WOPISrc=x');
    post(frame, 'https://office.example', message);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does nothing from another window, also one of the same origin', async () => {
    await open('https://office.example/browser/cool.html');
    post(window, 'https://office.example', CLOSE);
    post(window, window.location.origin, CLOSE);
    post(null, 'https://office.example', CLOSE);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('does nothing once the frame shows another site', async () => {
    const frame = await open('https://office.example/browser/cool.html');
    post(frame, 'https://elsewhere.example', CLOSE);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('works for an editor served from a path on the webmail, and not for the webmail itself', async () => {
    const frame = await open('/collabora/browser/cool.html');
    post(window, window.location.origin, CLOSE);
    expect(onClose).not.toHaveBeenCalled();
    post(frame, window.location.origin, CLOSE);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ignores what is no message of the editor', async () => {
    const frame = await open('https://office.example/browser/cool.html');
    for (const data of [{ MessageId: 'close' }, 'not json', 'null', '{"MessageId":"App_LoadingStatus"}']) post(frame, 'https://office.example', data);
    expect(onClose).not.toHaveBeenCalled();
  });
});
