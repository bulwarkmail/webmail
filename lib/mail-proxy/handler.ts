import { NextResponse } from 'next/server';
import { readJsonBodyCapped } from '@/lib/api/json-body';
import { logger } from '@/lib/logger';
import { callMailProxy, MailProxyUnavailable, type ProxyAnswer } from './client';
import {
  MAIL_PROXY_API,
  MAIL_SERVICES,
  type CheckedServer,
  type MailProxyError,
  type MailProxyOverview,
  type MailServer,
  type MailService,
  type ProblemParams,
  type SavedMailServer,
  type ServiceSettings,
  type Suggestion,
  type TestResult,
} from './types';

/**
 * The mail proxy's settings behind /api/setup/mail-proxy and
 * /api/admin/mail-proxy. Each route checks who asks before it calls in here.
 *
 * Only the fields named below go to the proxy. A mailbox login that comes
 * with a test is passed on and then forgotten: it is not stored, not logged
 * and in no answer.
 */

const MAX_TEXT = 1024;
/** As much as the proxy itself takes. */
export const MAX_MAIL_PROXY_BODY = 64 * 1024;

type Raw = Record<string, unknown>;
const isObject = (v: unknown): v is Raw => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === 'string' ? v.slice(0, MAX_TEXT) : '');

const count = (v: unknown): number => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : 0);

function service(raw: unknown): ServiceSettings | null {
  if (!isObject(raw)) return null;
  return {
    host: text(raw.host).trim(),
    port: typeof raw.port === 'number' && Number.isInteger(raw.port) ? raw.port : 0,
    security: raw.security === 'starttls' || raw.security === 'none' ? raw.security : 'tls',
    login: raw.login === 'name' ? 'name' : 'address',
    ...(typeof raw.path === 'string' && raw.path ? { path: text(raw.path) } : {}),
  };
}

/** The settings out of a request, or null when they are not a mail server at all. */
function serverOf(raw: unknown): MailServer | null {
  if (!isObject(raw)) return null;
  const imap = service(raw.imap);
  const smtp = service(raw.smtp);
  if (!imap || !smtp) return null;
  const domains = Array.isArray(raw.domains) ? raw.domains.slice(0, 200).map((d) => text(d).trim()).filter(Boolean) : [];
  return { domains, imap, smtp, sieve: service(raw.sieve), carddav: service(raw.carddav), caldav: service(raw.caldav) };
}

const list = (v: unknown): Raw[] => (Array.isArray(v) ? v.slice(0, 200).filter(isObject) : []);
const serviceName = (v: unknown) => MAIL_SERVICES.find((s) => s === v);

function params(raw: unknown): ProblemParams | undefined {
  if (!isObject(raw)) return undefined;
  const out: ProblemParams = {};
  for (const key of ['host', 'port', 'names', 'path', 'to']) {
    const value = raw[key];
    if (typeof value === 'string') out[key] = text(value);
    else if (typeof value === 'number') out[key] = value;
    else if (Array.isArray(value)) out[key] = value.slice(0, 20).map(text);
  }
  return out;
}
const problem = (raw: Raw) => ({ ...(raw.code ? { code: text(raw.code) } : {}), ...(isObject(raw.params) ? { params: params(raw.params) } : {}) });

/** The proxy's answers as the pages know them: a field that isn't named here stays on the server. */
function suggestion(raw: Raw): Suggestion | null {
  const server = serverOf(raw.server);
  return server && {
    found: raw.found === true,
    domain: typeof raw.domain === 'string' ? text(raw.domain) : null,
    server,
    software: typeof raw.software === 'string' ? text(raw.software) : null,
    notes: list(raw.notes).map((note) => ({ code: text(note.code), params: params(note.params) })),
  };
}

function testResults(raw: Raw): { ok: boolean; results: TestResult[] } {
  const results = list(raw.results).flatMap((r): TestResult[] => {
    const name = serviceName(r.service);
    if (!name) return [];
    const status = r.status === 'ok' || r.status === 'skipped' ? r.status : 'failed';
    return [{ service: name, status, ...problem(r), ...(typeof r.serverText === 'string' ? { serverText: r.serverText.slice(0, 200) } : {}) }];
  });
  return { ok: raw.ok === true, results };
}

function checkedServers(raw: Raw): { servers: CheckedServer[] } {
  return {
    servers: list(raw.servers).map((server) => ({
      id: text(server.id),
      services: list(server.services).flatMap((s) => {
        const name = serviceName(s.service);
        return name ? [{ service: name, reachable: s.reachable === true, ...problem(s) }] : [];
      }),
    })),
  };
}

function refuse(status: number, error: MailProxyError): NextResponse {
  return NextResponse.json({ error }, {
    status,
    headers: { 'Cache-Control': 'no-store', ...(error.retryAfter ? { 'Retry-After': String(error.retryAfter) } : {}) },
  });
}

const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/** The proxy's answer for the browser, with what `known` takes from it; its errors keep their code and fields, not their texts. */
function pass({ status, body, retryAfter }: ProxyAnswer, known: (body: Raw) => unknown): NextResponse {
  if (status < 400) {
    const shown = known(isObject(body) ? body : {});
    return shown ? answer(shown, status === 204 ? 200 : status) : unavailable(new MailProxyUnavailable('no_answer'));
  }
  const error = isObject(body) && isObject(body.error) ? body.error : {};
  const fields = Array.isArray(error.fields)
    ? error.fields.filter(isObject).map((f) => ({ field: text(f.field), code: text(f.code) }))
    : undefined;
  const source = isObject(error.source) ? error.source : error;
  return refuse(status, {
    code: text(error.code) || 'failed',
    ...(fields?.length ? { fields } : {}),
    ...(typeof source.path === 'string' ? { path: text(source.path) } : {}),
    ...(retryAfter ? { retryAfter } : {}),
  });
}

function unavailable(error: unknown): NextResponse {
  if (error instanceof MailProxyUnavailable) return refuse(503, { code: 'unavailable' });
  logger.error('Mail proxy call failed', { error: error instanceof Error ? error.message : 'Unknown error' });
  return refuse(500, { code: 'failed' });
}

/** Whether the proxy answers, and the mail servers it has. */
export async function mailProxyOverview(): Promise<MailProxyOverview> {
  try {
    const state = await callMailProxy('GET', '/state');
    if (isObject(state.body) && typeof state.body.api === 'number' && state.body.api > MAIL_PROXY_API) throw new MailProxyUnavailable('too_new');
    const list = state.status === 200 ? await callMailProxy('GET', '/servers') : state;
    if (state.status !== 200 || list.status !== 200 || !isObject(state.body) || !isObject(list.body)) {
      throw new MailProxyUnavailable('no_answer');
    }
    const source = isObject(state.body.servers) ? state.body.servers : {};
    const servers = (Array.isArray(list.body.servers) ? list.body.servers : []).flatMap((raw): SavedMailServer[] => {
      const server = serverOf(raw);
      return server && isObject(raw) && typeof raw.id === 'string' ? [{ ...server, id: raw.id, accounts: count(raw.accounts) }] : [];
    });
    return {
      connected: true,
      configured: state.body.configured === true,
      editable: source.editable === true,
      path: typeof source.path === 'string' ? source.path : null,
      problem: typeof source.problem === 'string',
      servers,
    };
  } catch (error) {
    if (!(error instanceof MailProxyUnavailable)) throw error;
    return { connected: false, reason: error.reason, installer: !!process.env.BULWARK_UPDATER_DIR?.trim() };
  }
}

export async function mailProxyOverviewResponse(): Promise<NextResponse> {
  try {
    return answer(await mailProxyOverview());
  } catch (error) {
    return unavailable(error);
  }
}

/** A change to the saved servers, for the audit log. */
export interface MailProxyChange {
  action: 'save' | 'remove';
  id: string;
  /** Where the mail goes from now on; absent for a removed server. */
  imap?: string;
}

/**
 * One action of the settings pages: `{ action: 'suggest', query }`,
 * `{ action: 'test', server, username, password, service }`,
 * `{ action: 'preview', server, id }` (how many a change would sign out),
 * `{ action: 'save', server, id? }`, `{ action: 'remove', id }` or
 * `{ action: 'check' }`. `changed` hears of what was saved or removed.
 */
export async function mailProxyAction(request: Request, changed?: (change: MailProxyChange) => Promise<void>): Promise<NextResponse> {
  const body = await readJsonBodyCapped(request, MAX_MAIL_PROXY_BODY);
  const bad = () => refuse(400, { code: 'bad_request' });
  if (!isObject(body)) return bad();
  const id = typeof body.id === 'string' && /^[A-Za-z0-9_.-]{1,200}$/.test(body.id) ? body.id : null;
  try {
    switch (body.action) {
      case 'suggest':
        return pass(await callMailProxy('POST', '/suggest', { body: { query: text(body.query).trim() }, kind: 'suggest' }), suggestion);
      case 'test': {
        const server = serverOf(body.server);
        const wanted = MAIL_SERVICES.find((s): s is MailService => s === body.service);
        if (!server || !wanted) return bad();
        return pass(await callMailProxy('POST', '/test', {
          body: { server, username: text(body.username).trim(), password: text(body.password), services: [wanted] },
          kind: 'test',
        }), testResults);
      }
      case 'check':
        return pass(await callMailProxy('POST', '/check', { body: {}, kind: 'check' }), checkedServers);
      case 'preview': {
        const server = serverOf(body.server);
        if (!server || !id) return bad();
        return pass(await callMailProxy('POST', `/servers/${encodeURIComponent(id)}/preview`, { body: server }), (raw) => ({ signedOut: count(raw.signedOut) }));
      }
      case 'save': {
        const server = serverOf(body.server);
        if (!server || (body.id !== undefined && !id)) return bad();
        const result = await callMailProxy(id ? 'PUT' : 'POST', id ? `/servers/${encodeURIComponent(id)}` : '/servers', { body: server });
        if (result.status < 400) {
          const saved = isObject(result.body) ? text(result.body.id) : id;
          await changed?.({ action: 'save', id: saved || id || '', imap: server.imap.host });
        }
        return pass(result, (raw) => ({ id: text(raw.id), signedOut: count(raw.signedOut) }));
      }
      case 'remove': {
        if (!id) return bad();
        const result = await callMailProxy('DELETE', `/servers/${encodeURIComponent(id)}`);
        if (result.status < 400) await changed?.({ action: 'remove', id });
        return pass(result, () => ({ ok: true }));
      }
      default:
        return bad();
    }
  } catch (error) {
    return unavailable(error);
  }
}
