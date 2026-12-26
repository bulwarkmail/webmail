import { scrubRoutePath } from '@/lib/route-groups';
import { scrubText } from '@/lib/error-reporting/scrub';

/**
 * What a span may carry before it leaves this server: no user names, mail
 * addresses, tokens, query strings or paths that name folders, messages or
 * files. Next's own spans and ours go through it.
 *
 * - absolute URLs keep their origin only (a Stalwart download URL ends in
 *   the attachment's file name)
 * - request paths become their route group (`/mail/…`)
 * - query, fragment, user agent and client address attributes are dropped
 * - any other text with an address or a credential is scrubbed
 *
 * https://bulwarkmail.org/docs/deployment/monitoring#tracing
 */

type AttributeValue = string | number | boolean | Array<string | number | boolean | null | undefined> | undefined;
export type Attributes = Record<string, AttributeValue>;

const DROP = /^(?:url\.query|url\.fragment|http\.user_agent|user_agent\.|enduser\.|client\.address|client\.port|http\.client_ip|net\.peer\.ip|net\.sock\.peer\.addr|network\.peer\.address|http\.request\.header\.|http\.response\.header\.|db\.statement)/;
const PATH_KEYS = new Set(['http.target', 'url.path', 'next.page.path']);
const URL_IN_TEXT = /\b(https?):\/\/([^/\s?#"'<>]+)[^\s"'<>]*/gi;
const METHOD_AND_PATH = /\b(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)\s+(\/[^\s]*)/g;

/**
 * The routes under app/ that take a parameter, as Next names them. Only these
 * are kept whole: a typed address may have brackets too.
 * lib/tracing/__tests__/tracing.test.ts checks the list against app/.
 */
export const ROUTE_PATTERNS: readonly string[] = [
  '/[...rest]',
  '/[locale]',
  '/[locale]/[...rest]',
  '/[locale]/apps/[[...segments]]',
  '/[locale]/auth/callback',
  '/[locale]/calendar/[[...segments]]',
  '/[locale]/contacts/[[...segments]]',
  '/[locale]/files/[[...segments]]',
  '/[locale]/login',
  '/[locale]/mail/[[...segments]]',
  '/[locale]/plugins/oauth/callback',
  '/[locale]/popout/compose',
  '/[locale]/popout/document',
  '/[locale]/popout/message/[id]',
  '/[locale]/popout/spare',
  '/[locale]/pro',
  '/[locale]/settings/[[...segments]]',
  '/[locale]/tasks',
  '/admin/[[...segments]]',
  '/api/admin/branding/[filename]',
  '/api/admin/extensions/[kind]/[id]/rollback',
  '/api/admin/marketplace/[slug]',
  '/api/admin/plugins/[id]/bundle',
  '/api/admin/plugins/[id]/bundle/signature',
  '/api/admin/plugins/[id]/config',
  '/api/admin/themes/[id]/css',
  '/api/admin/themes/[id]/skin',
  '/api/dev-jmap/[...path]',
  '/api/pwa-icon/[size]',
  '/api/pwa-screenshot/[variant]',
  '/api/remote-content/[token]',
  '/api/wopi/files/[fileId]',
  '/api/wopi/files/[fileId]/contents',
  '/connector/[target]',
];
const PATTERNS = new Set(ROUTE_PATTERNS);

/** A path from the request: keep route patterns (`/api/admin/themes/[id]/css`), reduce anything else to its group. */
function safePath(path: string): string {
  const bare = path.split(/[?#]/, 1)[0];
  // The file's own path has the route group and the file's name as well.
  const route = bare.replace(/^\/\(main\)(?=\/)/, '').replace(/\/(?:page|route)$/, '');
  return PATTERNS.has(route) ? bare : scrubRoutePath(bare);
}

/** A span name: URLs reduced to their origin, request paths to their group. */
export function scrubSpanName(name: string): string {
  return name
    .replace(URL_IN_TEXT, (_match, scheme: string, host: string) => `${scheme.toLowerCase()}://${host}`)
    .replace(METHOD_AND_PATH, (_match, method: string, path: string) => `${method} ${safePath(path)}`);
}

function scrubString(key: string, value: string): string {
  if (PATH_KEYS.has(key)) return safePath(value);
  if (/@|bearer |basic |eyJ|:\/\//i.test(value)) {
    return value.replace(URL_IN_TEXT, (_m, scheme: string, host: string) => `${scheme.toLowerCase()}://${host}`)
      .split(/\s+/).map((word) => (/@|eyJ/.test(word) ? scrubText(word) : word)).join(' ')
      .replace(/\b(Bearer|Basic)\s+\S+/gi, '$1 [token]');
  }
  return value;
}

/** Scrub span attributes in place (the processor runs it before export). */
export function scrubAttributes(attributes: Attributes): void {
  for (const key of Object.keys(attributes)) {
    if (DROP.test(key)) {
      delete attributes[key];
      continue;
    }
    const value = attributes[key];
    if (typeof value === 'string') attributes[key] = scrubString(key, value);
    else if (Array.isArray(value)) attributes[key] = value.map((v) => (typeof v === 'string' ? scrubString(key, v) : v));
  }
}
