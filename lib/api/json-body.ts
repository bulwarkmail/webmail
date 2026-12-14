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
