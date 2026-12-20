'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { AlertTriangle } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/browser-navigation';
import { permissionKey } from '@/lib/plugin-sandbox/permission-text';
import type { PluginShape, PluginSigningStatus, RefusedPlugin, ShapeField, SignatureRecord } from '@/lib/admin/plugin-signature-backfill';

/** How plugins are signed here (/api/admin/plugin-signing); null while unknown. */
export function usePluginSigningStatus(): { status: PluginSigningStatus | null; reload: () => void } {
  const [status, setStatus] = useState<PluginSigningStatus | null>(null);
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    let cancelled = false;
    apiFetch('/api/admin/plugin-signing')
      .then((res) => (res.ok ? res.json() : null))
      .then((doc: PluginSigningStatus | null) => { if (!cancelled && doc && typeof doc.state === 'string') setStatus(doc); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [generation]);
  const reload = useCallback(() => setGeneration((g) => g + 1), []);
  return { status, reload };
}

/** The `t` of admin.signing, for the helpers below that are no components. */
type Translate = (key: string, values?: Record<string, string | number>) => string;

interface Question {
  title: string;
  message: string;
  confirmText: string;
  /** Left out: the dialog's own Cancel. */
  cancelText?: string;
  variant?: 'default' | 'destructive';
}

interface Props {
  status: PluginSigningStatus | null;
  reload: () => void;
  /** The page's confirm dialog (useConfirmDialog). */
  ask: (question: Question) => boolean | Promise<boolean>;
  setMessage: (message: { type: 'success' | 'error'; text: string } | null) => void;
}

function Notice({ id, text }: { id: string; text: string }) {
  return (
    <p role="status" data-testid={id} className="flex items-start gap-2 text-sm text-amber-700 dark:text-amber-400">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      {text}
    </p>
  );
}

/** A field of a plugin shape in words, for "changed since it was signed". */
function fieldName(field: ShapeField, t: Translate): string {
  switch (field) {
    case 'version': return t('field_version');
    case 'code': return t('field_code');
    case 'tier': return t('field_tier');
    case 'permissions': return t('field_permissions');
    case 'httpOrigins': return t('field_http_origins');
    case 'apiPostPaths': return t('field_api_post_paths');
    case 'frameOrigins': return t('field_frame_origins');
    case 'credentials': return t('field_credentials');
  }
}

/** What the stored signature files say, in words (SignatureRecord). */
function recordText(record: SignatureRecord, t: Translate): string {
  switch (record.kind) {
    case 'signed': return t('record_signed');
    case 'none': return record.ed25519 === 'valid' ? t('record_none_classic') : t('record_none');
    case 'unreadable': return t('record_unreadable');
    case 'unverifiable': return t('record_unverifiable');
    case 'other-plugin': return t('record_other_plugin', { names: record.names });
  }
}

/** Tier, permissions and lists in words, for the rows and the questions. */
function useDescribe() {
  const t = useTranslations('admin.signing');
  const tPermissions = useTranslations('plugins.permissions');
  const permission = (p: string) => {
    const key = `${permissionKey(p)}.title`;
    return tPermissions.has(key) ? t('permission_with_id', { title: tPermissions(key), id: p }) : p;
  };
  return {
    /** A whole sentence, with its full stop. */
    tier: (shape: PluginShape) => (shape.tier === 'privileged' ? t('tier_privileged') : t('tier_default')),
    permissions: (shape: PluginShape) => (shape.permissions.length > 0 ? shape.permissions.map(permission).join('; ') : t('none')),
    listed: (values: string[]) => (values.length > 0 ? values.join(', ') : t('none')),
  };
}

/** One plugin shape in plain words, with the fields that changed marked. */
function Shape({ label, shape, changes, testId, byId = [] }: { label: string; shape: PluginShape; changes: ShapeField[]; testId: string; byId?: string[] }) {
  const t = useTranslations('admin.signing');
  const describe = useDescribe();
  const changed = (field: ShapeField) => changes.includes(field);
  const part = (field: ShapeField, text: string) => (
    <span className={changed(field) ? 'font-semibold text-amber-700 dark:text-amber-400' : undefined} data-changed={changed(field) || undefined}>
      {changed(field) ? t('changed_part', { text }) : text}
    </span>
  );
  return (
    <p data-testid={testId} className="mt-1 break-words text-muted-foreground">
      <span className="text-foreground">{label}</span>{' '}
      {part('version', t('shape_version', { version: shape.version }))}{' '}
      {part('tier', describe.tier(shape))}{' '}
      {part('permissions', t('shape_permissions', { list: describe.permissions(shape) }))}{' '}
      {byId.length > 0 && <>{t('shape_by_id', { list: describe.permissions({ ...shape, permissions: byId }) })}{' '}</>}
      {part('httpOrigins', t('shape_web_origins', { list: describe.listed(shape.httpOrigins) }))}{' '}
      {part('apiPostPaths', t('shape_api_paths', { list: describe.listed(shape.apiPostPaths) }))}{' '}
      {part('frameOrigins', t('shape_embeds', { list: describe.listed(shape.frameOrigins) }))}{' '}
      {part('credentials', t('shape_credentials', { list: describe.listed(shape.credentials) }))}{' '}
      <span className="break-all">{part('code', t('shape_code', { hash: shape.bundleHash }))}</span>
    </p>
  );
}

/** A refused plugin: what it is now, what its signature files say, and its own "Sign as installed". */
function RefusedRow({ plugin, signing, onSign }: { plugin: RefusedPlugin; signing: boolean; onSign: (plugins: RefusedPlugin[]) => void }) {
  const t = useTranslations('admin.signing');
  const d = plugin.details;
  return (
    <li data-testid="plugin-signing-refused-row" className="text-sm">
      <p className="font-medium text-foreground">{plugin.name} <span className="font-normal text-muted-foreground">({plugin.id}): {plugin.reason}</span></p>
      {!d && <p className="mt-1 text-muted-foreground">{t('install_again')}</p>}
      {d && (
        <>
          {d.signedAs
            ? <Shape label={recordText(d.record, t)} shape={d.signedAs} changes={[]} testId="plugin-signing-signed-as" />
            : <p data-testid="plugin-signing-signed-as" className="mt-1 text-muted-foreground">{recordText(d.record, t)}</p>}
          <Shape label={t('now')} shape={d} changes={d.changes} testId="plugin-signing-now" byId={d.grantedById} />
          <Button className="mt-2" variant="outline" size="xs" disabled={signing} onClick={() => onSign([plugin])}>
            {t('sign_as_installed')}
          </Button>
        </>
      )}
    </li>
  );
}

/** One line per thing the admin has to know about plugin signing, and the refused plugins with "Sign as installed". */
export function PluginSigningNotices({ status, reload, ask, setMessage }: Props) {
  const t = useTranslations('admin.signing');
  const [signing, setSigning] = useState(false);
  const describe = useDescribe();
  if (!status || status.state === 'none') return null;
  if (status.state === 'broken') return <Notice id="plugin-signing-broken-banner" text={t('broken', { message: status.message })} />;

  // Signed together only what the server marks for it (RefusedPlugin.bulk): no signature files, the
  // default tier, nothing beyond the app, and no permission that reads, sends or changes user data.
  const bulk = status.refused.filter((p) => p.details?.bulk);
  /** Everything a signature would cover that reaches beyond the app, in words. */
  const inWords = (p: RefusedPlugin) => {
    const d = p.details!;
    return [
      t('plugin_tier', { name: p.name, tier: describe.tier(d) }),
      t('shape_permissions', { list: describe.permissions(d) }),
      ...((d.grantedById ?? []).length > 0 ? [t('shape_by_id', { list: describe.permissions({ ...d, permissions: d.grantedById }) })] : []),
      ...(d.frameOrigins.length > 0 ? [t('shape_embeds', { list: d.frameOrigins.join(', ') })] : []),
      ...(d.httpOrigins.length > 0 ? [t('shape_web_origins', { list: d.httpOrigins.join(', ') })] : []),
      ...(d.apiPostPaths.length > 0 ? [t('shape_api_paths', { list: d.apiPostPaths.join(', ') })] : []),
      ...(d.credentials.length > 0 ? [t('shape_credentials', { list: d.credentials.join(', ') })] : []),
    ].join(' ');
  };

  /** The question for one plugin that is not signed together with others: why it needs reading. */
  function oneQuestion(p: RefusedPlugin): Question {
    const d = p.details!;
    // Its ML-DSA-65 statement verifies and names what it is now: only the Ed25519 signature is missing or broken.
    if (d.record.kind === 'signed' && d.changes.length === 0) {
      return {
        title: t('sign_title', { name: p.name }),
        message: t('sign_ed25519_missing', { plugin: inWords(p) }),
        confirmText: t('sign_as_installed'),
      };
    }
    const why = d.changes.length > 0
      ? t('sign_changed', { name: p.name, fields: d.changes.map((f) => fieldName(f, t)).join(', ') })
      : t('sign_record_now', { record: recordText(d.record, t), plugin: inWords(p) });
    return d.bulk
      ? { title: t('sign_title', { name: p.name }), message: t('sign_bulk_one', { plugin: inWords(p) }), confirmText: t('sign_as_installed') }
      : {
          title: t('sign_now_title', { name: p.name }),
          message: t('sign_now_message', { why }),
          confirmText: t('sign_as_installed'),
          variant: 'destructive',
        };
  }

  async function sign(plugins: RefusedPlugin[]) {
    const question: Question = plugins.length === 1
      ? oneQuestion(plugins[0])
      : {
          title: t('sign_bulk_title', { count: plugins.length }),
          message: t('sign_bulk_message', { plugins: plugins.map(inWords).join(' ') }),
          confirmText: t('sign_as_installed'),
        };
    if (!(await ask(question))) return;
    setSigning(true);
    try {
      const res = await apiFetch('/api/admin/plugin-signing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plugins: plugins.map((p) => ({ id: p.id, statement: p.details!.statement })) }),
      });
      const data = await res.json().catch(() => ({})) as { error?: string };
      setMessage(res.ok
        ? { type: 'success', text: t('signed', { count: plugins.length }) }
        : { type: 'error', text: data.error ?? t('sign_failed') });
    } catch {
      setMessage({ type: 'error', text: t('sign_failed') });
    } finally {
      setSigning(false);
      reload();
    }
  }

  return (
    <>
      {status.state === 'ed25519-only' && (
        <Notice
          id="plugin-signing-classic-banner"
          text={t('classic', { command: 'node scripts/plugin-signing-pq-key.mjs <file>', variable: 'PLUGIN_SIGNING_PQ_KEY_FILE' })}
        />
      )}
      {status.state === 'hybrid' && status.sources.ed25519 === 'file' && status.sources.hybrid && status.sources.hybrid !== 'file' && (
        <Notice
          id="plugin-signing-key-place-banner"
          text={t('key_place', { place: status.sources.hybrid, file: 'PLUGIN_SIGNING_KEY_FILE', variable: 'PLUGIN_SIGNING_PQ_KEY_FILE' })}
        />
      )}
      {status.refused.length > 0 && (
        <div data-testid="plugin-signing-refused">
          <Notice id="plugin-signing-refused-banner" text={t('refused')} />
          <ul className="mt-3 space-y-4 pl-6">
            {status.refused.map((plugin) => <RefusedRow key={plugin.id} plugin={plugin} signing={signing} onSign={(p) => void sign(p)} />)}
          </ul>
          {bulk.length > 1 && (
            <Button className="mt-3 ml-6" variant="outline" size="sm" disabled={signing} onClick={() => void sign(bulk)}>
              {t('sign_bulk_button', { count: bulk.length })}
            </Button>
          )}
        </div>
      )}
    </>
  );
}
