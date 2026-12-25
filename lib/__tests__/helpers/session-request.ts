import type { NextRequest } from 'next/server';

const HEADERS: Record<string, string> = {
  host: 'webmail.example',
  origin: 'https://webmail.example',
  'content-type': 'application/json',
  'sec-fetch-site': 'same-origin',
  'sec-fetch-mode': 'cors',
  'sec-fetch-dest': 'empty',
};

/** The page's own sign-in request to POST /api/auth/session. */
export const sessionRequest = (body: Record<string, unknown>) => ({
  method: 'POST',
  json: async () => body,
  headers: { get: (key: string) => HEADERS[key.toLowerCase()] ?? null },
  nextUrl: { searchParams: new URLSearchParams(), origin: 'https://webmail.example' },
}) as unknown as NextRequest;
