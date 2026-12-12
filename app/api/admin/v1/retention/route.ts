import { NextResponse } from 'next/server';
import { readJsonBody } from '@/lib/api/json-body';
import { adminConfigDocs } from '@/lib/admin/admin-store';
import { auditLog } from '@/lib/admin/audit';
import { configWriteErrorResponse } from '@/lib/admin/config-read-only-response';
import { assertWritable, isConfigReadOnly } from '@/lib/admin/paths';
import { parseRetentionRules, previewRetention, validSample, type RetentionSample } from '@/lib/admin/retention-preview';
import { getClientIP, requireAdminAuth } from '@/lib/admin/session';

const file = 'retention-preview.json';
const headers = { 'Cache-Control': 'no-store' };
const failure = (error: string, status = 400) => NextResponse.json({ error }, { status, headers });

async function handle(request: Request, method: 'read' | 'save' | 'preview') {
  try {
    const auth = await requireAdminAuth(request);
    if ('error' in auth) return auth.error;
    if (process.env.ADMIN_RETENTION_PREVIEW !== 'true') {
      return method === 'read' ? NextResponse.json({ enabled: false }, { headers }) : failure('Retention preview disabled', 404);
    }
    const docs = adminConfigDocs();
    if (method === 'read') {
      const current = await docs.get(file);
      const rules = current ? parseRetentionRules(JSON.parse(current.data.toString())) : [];
      if (!rules) return failure('Invalid saved retention draft', 500);
      return NextResponse.json({ enabled: true, enforcement: false, readOnly: isConfigReadOnly(),
        version: current?.version ?? null, rules }, { headers });
    }
    const input = await readJsonBody(request);
    const rules = parseRetentionRules(input?.rules);
    if (!rules || Object.keys(input).some(k => k !== 'rules' && k !== (method === 'save' ? 'version' : 'samples'))) {
      return failure('Invalid preview rules. Execution is unavailable.');
    }
    if (method === 'save') {
      assertWritable('save retention preview');
      if (input.version !== null && typeof input.version !== 'string') return failure('Missing draft version');
      await auditLog('retention.draft_requested', { count: rules.length }, getClientIP(request), undefined, { requirePersistence: true });
      const written = await docs.put(file, JSON.stringify(rules), { ifVersion: input.version });
      if (!written.ok) return failure('Draft changed. Reload before saving.', 409);
      await auditLog('retention.draft', { count: rules.length }, getClientIP(request));
      return NextResponse.json({ version: written.version, rules, enforcement: false }, { headers });
    }
    if (!rules.length || !Array.isArray(input.samples) || !input.samples.length || input.samples.length > 500 ||
        !input.samples.every(validSample)) return failure('Supply rules and between 1 and 500 metadata samples.');
    const results = (input.samples as RetentionSample[]).map(sample => previewRetention(rules, sample));
    const counts: Record<string, number> = {};
    for (const { outcome } of results) counts[outcome] = (counts[outcome] ?? 0) + 1;
    await auditLog('retention.preview', { count: results.length, counts }, getClientIP(request), undefined, { requirePersistence: true });
    return NextResponse.json({ enforcement: false, counts, results }, { headers });
  } catch (error) {
    return configWriteErrorResponse(error) ?? failure('Retention preview unavailable', 500);
  }
}

export const GET = (request: Request) => handle(request, 'read');
export const PUT = (request: Request) => handle(request, 'save');
export const POST = (request: Request) => handle(request, 'preview');
