import { NextResponse } from 'next/server';

/**
 * The API is for script. Every page of the webmail calls it with fetch() (or
 * XMLHttpRequest for uploads); none posts an HTML form to it or loads it into
 * a frame. A form on the webmail's own origin passes the same-origin check,
 * and `request.json()` reads the text/plain body it can send, so state-changing
 * requests are also told apart by how they were made:
 *
 * - one that is a navigation (a submitted form, a frame) is refused;
 * - a POST from a browser whose body has a type only forms need is refused
 *   where the route reads JSON. A form has no other method.
 *
 * Requests that say nothing about a browser (the mobile app, the office
 * editor, curl) carry neither Sec-Fetch headers nor an Origin and pass.
 */

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** The three encodings an HTML form can send. */
const FORM_TYPES = new Set(['application/x-www-form-urlencoded', 'multipart/form-data', 'text/plain']);

/** Routes that take a body of a form's type, and which: file uploads, an OAuth token endpoint, the mock mail server. */
const FORM_BODY_ROUTES: ReadonlyArray<[RegExp, ReadonlySet<string>]> = [
  [/^\/api\/(?:admin\/(?:branding|plugins|themes)|setup\/branding|plugin-approval-status)$/, new Set(['multipart/form-data'])],
  [/^\/api\/auth\/pair\/token$/, new Set(['application/x-www-form-urlencoded'])],
  [/^\/api\/dev-jmap\//, FORM_TYPES],
];

/** Whether the browser made this request to show its answer: by following a link, submitting a form or loading a frame. */
function isNavigation(request: Request): boolean {
  if (request.headers.get('sec-fetch-mode') === 'navigate') return true;
  const dest = request.headers.get('sec-fetch-dest');
  return dest !== null && dest !== 'empty';
}

function fromBrowser(request: Request): boolean {
  return ['origin', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest'].some((name) => request.headers.has(name));
}

/**
 * The refusal of a request that is a navigation, or null. For the routes
 * proxy.ts doesn't run for, whose bodies are of any type.
 */
export function rejectNavigation(request: Request): NextResponse | null {
  if (!isNavigation(request)) return null;
  return NextResponse.json({ error: 'This address is for the app, not for forms' }, { status: 403, headers: { 'Cache-Control': 'no-store' } });
}

/**
 * The refusal of a state-changing API request a page's script didn't make,
 * or null when it may go on. `routePath` is the decoded path without the base
 * path. For proxy.ts.
 */
export function rejectFormPost(request: Request, routePath: string): NextResponse | null {
  if (SAFE_METHODS.has(request.method.toUpperCase())) return null;
  const navigation = rejectNavigation(request);
  if (navigation) return navigation;
  if (request.method.toUpperCase() !== 'POST') return null;
  const type = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() ?? '';
  if (!FORM_TYPES.has(type) || !fromBrowser(request)) return null;
  if (FORM_BODY_ROUTES.some(([route, types]) => route.test(routePath) && types.has(type))) return null;
  return NextResponse.json({ error: 'Expected a JSON body' }, { status: 415 });
}
