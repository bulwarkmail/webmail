import { createHash, randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { readJsonBody } from '@/lib/api/json-body';
import { adminConfigDocs } from '@/lib/admin/admin-store';
import { auditLog } from '@/lib/admin/audit';
import { configWriteErrorResponse } from '@/lib/admin/config-read-only-response';
import { createCase, updateCase, visibleCase, type DiscoveryCase } from '@/lib/admin/discovery-case';
import { assertWritable, isConfigReadOnly } from '@/lib/admin/paths';
import { getClientIP, requireAdminAuth } from '@/lib/admin/session';

const headers = { 'Cache-Control': 'no-store' };
const failure = (error: string, status: number) => NextResponse.json({ error }, { status, headers });
const absent = () => failure('Case not found', 404);
const conflict = () => failure('Case changed. Reload before continuing.', 409);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const capabilities = { preservation: false, mailboxSearch: false, contentExport: false };

async function handle(request: Request, write: boolean) {
  try {
    const auth = await requireAdminAuth(request);
    if ('error' in auth) return auth.error;
    if (process.env.ADMIN_DISCOVERY_CASES !== 'true') {
      return write ? absent() : NextResponse.json({ enabled: false }, { headers });
    }
    const identity = auth.payload.caseIdentity;
    if (!identity || auth.payload.slot === undefined || auth.payload.delegation) {
      return failure('Sign in again with a named mail server administrator account to use cases.', 403);
    }
    const { issuer, account } = identity;
    const prefix = 'case-' + createHash('sha256').update(issuer).digest('hex').slice(0, 32) + '-';
    const docs = adminConfigDocs();
    const ip = getClientIP(request);
    const params = new URL(request.url).searchParams;
    const id = params.get('id');
    const read = async (key: string) => {
      const current = await docs.get(key);
      if (!current) return null;
      const item: DiscoveryCase = JSON.parse(current.data.toString());
      if (!visibleCase(item, account, issuer)) return null;
      return { item, version: current.version };
    };
    if (!write && id === null) {
      const after = params.get('after');
      if (after !== null && !uuid.test(after)) return failure('Invalid cursor', 400);
      const rows = [];
      let next: string | null = null;
      for (const key of await docs.list(prefix)) {
        if (after && key <= prefix + after + '.json') continue;
        const row = await read(key);
        if (!row) continue;
        if (rows.length === 20) {
          next = rows[19].id;
          break;
        }
        const { id: caseId, title, closed } = row.item;
        rows.push({ id: caseId, title, closed });
      }
      await auditLog('case.list', { count: rows.length }, ip, undefined, { requirePersistence: true });
      return NextResponse.json({ enabled: true, capabilities, readOnly: isConfigReadOnly(), rows, next, identity }, { headers });
    }
    if (id !== null && !uuid.test(id)) return absent();
    const current = id === null ? null : await read(prefix + id + '.json');
    if (id !== null && !current) return absent();
    if (!write) {
      await auditLog('case.view', { caseId: id }, ip, undefined, { requirePersistence: true });
      return NextResponse.json({ ...current, capabilities }, { headers });
    }
    assertWritable('save case metadata');
    const input = await readJsonBody(request);
    if (!input || typeof input !== 'object' || Array.isArray(input)) return failure('Invalid case operation', 400);
    const fields = ['version', 'action', 'title', 'value', 'scope', 'from', 'through'];
    if (Object.keys(input).some(k => !fields.includes(k))) return failure('Unsupported case operation', 400);
    if (current && current.version !== input.version) return conflict();
    if (!current && input.action !== 'create') return failure('Specify a case', 400);
    const time = new Date().toISOString();
    const item = current ? updateCase(current.item, account, input, time, randomUUID())
      : createCase(randomUUID(), input.title, account, issuer, time);
    if (!item) return failure('Invalid case operation. Check ownership, case status, custodians and dates.', 400);
    await auditLog('case.change_requested', { caseId: item.id, operation: input.action }, ip, undefined, { requirePersistence: true });
    const written = await docs.put(prefix + item.id + '.json', JSON.stringify(item), { ifVersion: current?.version ?? null });
    if (!written.ok) return conflict();
    await auditLog('case.change', { caseId: item.id, operation: input.action }, ip);
    return NextResponse.json({ item, version: written.version, capabilities }, { headers, status: current ? 200 : 201 });
  } catch (error) {
    return configWriteErrorResponse(error) ?? failure('Case records unavailable', 500);
  }
}

export const GET = (request: Request) => handle(request, false);
export const POST = (request: Request) => handle(request, true);
