/**
 * A plugin's request goes out from a frame of the page whose policy names
 * the plugin's own servers, so the browser stops a redirect that leaves them
 * before it is sent. That browsers do so for every hop was checked in
 * Chromium, Firefox and WebKit; jsdom has no fetch in its frames, so the
 * frame's is put in place here.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchDeclared, requestFrameDocument } from '../plugin-sandbox/declared-fetch';

const frameFetch = vi.fn();
const contentWindow = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow')!;

function withFrameFetch(): void {
  vi.spyOn(HTMLIFrameElement.prototype, 'contentWindow', 'get').mockImplementation(function (this: HTMLIFrameElement) {
    const real = contentWindow.get!.call(this) as Window;
    return { fetch: frameFetch, document: real?.document } as unknown as Window;
  });
}

const at = (url: string) => Object.defineProperty(new Response('ok'), 'url', { value: url });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  frameFetch.mockReset();
});

describe('a request to a server a plugin declared', () => {
  it('is made by a frame that may connect to the declared servers only', async () => {
    withFrameFetch();
    const pageFetch = vi.fn();
    vi.stubGlobal('fetch', pageFetch);
    const origins = ['https://seccdn.libravatar.org', 'https://*.cdn.example'];
    // A redirect within the declared servers is followed, as Libravatar needs.
    frameFetch.mockResolvedValue(at('https://seccdn.libravatar.org/gravatarproxy/x'));

    const res = await fetchDeclared(origins, new URL('https://seccdn.libravatar.org/avatar/x'), { method: 'HEAD' });
    expect(res.status).toBe(200);
    expect(frameFetch).toHaveBeenCalledWith('https://seccdn.libravatar.org/avatar/x', { method: 'HEAD', redirect: 'follow' });
    expect(pageFetch).not.toHaveBeenCalled();

    await fetchDeclared([...origins].reverse(), new URL('https://seccdn.libravatar.org/avatar/y'), {});
    const frames = document.querySelectorAll<HTMLIFrameElement>('iframe[data-plugin-requests]');
    expect([...frames].filter((f) => f.srcdoc.includes('libravatar'))).toHaveLength(1);
    expect(frames[0].srcdoc).toContain("default-src 'none'; connect-src https://seccdn.libravatar.org https://*.cdn.example\"");
  });

  it('fails plainly when the answer came from elsewhere all the same', async () => {
    withFrameFetch();
    frameFetch.mockResolvedValue(at('https://deep.sub.cdn.example/x'));

    await expect(fetchDeclared(['https://*.cdn.example'], new URL('https://a.cdn.example/x'), {})).rejects.toThrow(/redirected to https:\/\/deep\.sub\.cdn\.example/);
  });

  it('follows no redirect at all without such a frame', async () => {
    const pageFetch = vi.fn(async () => at('https://api.example.com/x'));
    vi.stubGlobal('fetch', pageFetch);

    await fetchDeclared(['https://api.example.com'], new URL('https://api.example.com/x'), {});
    expect(pageFetch).toHaveBeenCalledWith('https://api.example.com/x', { redirect: 'error' });
  });

  it('puts nothing but plain origins into the frame', () => {
    expect(requestFrameDocument(['https://a.example"><script>', 'https://a.example; script-src *', '*'])).toContain("connect-src 'none'\"");
  });
});
