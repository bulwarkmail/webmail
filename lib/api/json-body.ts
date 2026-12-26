import { readBodyCapped } from '@/lib/security/capped-body';

/**
 * The request's JSON body, or undefined when there is none or it isn't
 * valid JSON. Routes decide what a body that doesn't parse gets: most read
 * it as no fields at all, the rest answer 400 (never a 500).
 *
 * Typed `any` like `Request.json()`: each route checks the fields it takes.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function readJsonBody(request: Request): Promise<any> {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}

/** Like {@link readJsonBody}, but a body over `maxBytes` is not read to its end and gives undefined too. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function readJsonBodyCapped(request: Request, maxBytes: number): Promise<any> {
  try {
    const body = await readBodyCapped(request, maxBytes);
    return body ? JSON.parse(new TextDecoder().decode(body)) : undefined;
  } catch {
    return undefined;
  }
}
