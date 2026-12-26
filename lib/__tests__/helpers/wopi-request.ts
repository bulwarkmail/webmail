import type { NextRequest } from 'next/server';

export const ORIGIN = 'https://webmail.example.com';

/** A request to a WOPI route as the browser or the office server sends it. */
export function request(url: string, init: { body?: unknown; bytes?: ArrayBuffer; headers?: Record<string, string> } = {}) {
  return {
    nextUrl: new URL(url, ORIGIN),
    headers: new Headers(init.headers),
    json: async () => init.body,
    arrayBuffer: async () => init.bytes ?? new ArrayBuffer(0),
  } as unknown as NextRequest;
}

export const params = (id: string) => ({ params: Promise.resolve({ fileId: id }) });

/** The document id and token the editor calls back with, from a launch's answer. */
export function editorCall(data: { url: string; accessToken: string }) {
  const wopiSrc = new URL(new URL(data.url).searchParams.get('WOPISrc')!);
  const documentId = decodeURIComponent(wopiSrc.pathname.split('/').pop()!);
  return { documentId, wopiSrc, token: `access_token=${encodeURIComponent(data.accessToken)}` };
}
