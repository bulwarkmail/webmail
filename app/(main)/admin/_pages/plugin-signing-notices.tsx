'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { AlertTriangle } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/browser-navigation';
import { permissionKey } from '@/lib/plugin-sandbox/permission-text';
import type { PluginShape, PluginSigningStatus, RefusedPlugin, ShapeField } from '@/lib/admin/plugin-signature-backfill';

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

const KEY_PLACE = { config: 'the data dir', store: 'the shared store' } as const;

interface Question {
  title: string;
  message: string;
  confirmText: string;
  cancelText: string;
  variant?: 'default' | 'destructive';
}

interface Props {
  status: PluginSigningStatus | null;
  reload: () => void;
  confirm: (question: Question) => boolean | Promise<boolean>;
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

const FIELD_NAMES: Record<ShapeField, string> = {
  version: 'version',
  code: 'code',
  tier: 'tier',
  permissions: 'permissions',
  httpOrigins: 'web origins',
  apiPostPaths: 'API paths',
  frameOrigins: 'embeds',
  credentials: 'credentials',
};

const TIER_TEXT = {
  privileged: 'Privileged: runs outside the strict sandbox, on its own origin, with its own storage and the browser\'s real cryptography',
  default: 'Default: runs in the strict sandbox',
};

const listed = (values: string[]) => (values.length > 0 ? values.join(', ') : 'none');

/** One plugin shape in plain words, with the fields that changed marked. */
function Shape({ label, shape, changes, testId }: { label: string; shape: PluginShape; changes: ShapeField[]; testId: string }) {
  const t = useTranslations('plugins.permissions');
  const changed = (field: ShapeField) => changes.includes(field);
  const part = (field: ShapeField, text: string) => (
    <span className={changed(field) ? 'font-semibold text-amber-700 dark:text-amber-400' : undefined} data-changed={changed(field) || undefined}>
      {text}{changed(field) ? ' (changed)' : ''}
    </span>
  );
  const permission = (p: string) => {
    const key = `${permissionKey(p)}.title`;
    return t.has(key) ? `${t(key)} (${p})` : p;
  };
  return (
    <p data-testid={testId} className="mt-1 break-words text-muted-foreground">
      <span className="text-foreground">{label}</span>{' '}
      {part('version', `Version ${shape.version}.`)}{' '}
      {part('tier', `${shape.tier === 'privileged' ? TIER_TEXT.privileged : TIER_TEXT.default}.`)}{' '}
      {part('permissions', `Permissions: ${shape.permissions.length > 0 ? shape.permissions.map(permission).join('; ') : 'none'}.`)}{' '}
      {part('httpOrigins', `Web origins: ${listed(shape.httpOrigins)}.`)}{' '}
      {part('apiPostPaths', `API paths: ${listed(shape.apiPostPaths)}.`)}{' '}
      {part('frameOrigins', `Embeds: ${listed(shape.frameOrigins)}.`)}{' '}
      {part('credentials', `Credentials: ${listed(shape.credentials)}.`)}{' '}
      <span className="break-all">{part('code', `Code SHA-256: ${shape.bundleHash}`)}</span>
    </p>
  );
}

/** A refused plugin: what it is now, what it was signed as, and its own "Sign as installed". */
function RefusedRow({ plugin, signing, onSign }: { plugin: RefusedPlugin; signing: boolean; onSign: (plugins: RefusedPlugin[]) => void }) {
  const d = plugin.details;
  return (
    <li data-testid="plugin-signing-refused-row" className="text-sm">
      <p className="font-medium text-foreground">{plugin.name} <span className="font-normal text-muted-foreground">({plugin.id}): {plugin.reason}</span></p>
      {d && (
        <>
          {d.signedAs
            ? <Shape label="Signed as:" shape={d.signedAs} changes={[]} testId="plugin-signing-signed-as" />
            : <p data-testid="plugin-signing-signed-as" className="mt-1 text-muted-foreground">{d.changes.includes('code') ? 'Signed before, for other code.' : 'Never signed with this server\'s keys.'}</p>}
          <Shape label="Now:" shape={d} changes={d.changes} testId="plugin-signing-now" />
          <Button className="mt-2" variant="outline" size="xs" disabled={signing} onClick={() => onSign([plugin])}>
            Sign as installed
          </Button>
        </>
      )}
    </li>
  );
}

/** One line per thing the admin has to know about plugin signing, and the refused plugins with "Sign as installed". */
export function PluginSigningNotices({ status, reload, confirm, setMessage }: Props) {
  const [signing, setSigning] = useState(false);
  if (!status || status.state === 'none') return null;
  if (status.state === 'broken') return <Notice id="plugin-signing-broken-banner" text={`Plugin signing doesn't work: ${status.message}`} />;

  // Signing all at once only for what didn't change since it was signed (or was never signed).
  const unchanged = status.refused.filter((p) => p.details && p.details.changes.length === 0);

  async function sign(plugins: RefusedPlugin[]) {
    const changed = plugins.filter((p) => (p.details?.changes.length ?? 0) > 0);
    const question: Question = changed.length > 0
      ? {
          title: `Sign ${changed[0].name} as it is now?`,
          message: `${changed[0].name} changed since it was signed: ${changed[0].details!.changes.map((f) => FIELD_NAMES[f]).join(', ')}. If you didn't make this change, someone else could change the server's files: install the plugin again instead.`,
          confirmText: 'Sign as installed',
          cancelText: 'Cancel',
          variant: 'destructive',
        }
      : {
          title: plugins.length === 1 ? `Sign ${plugins[0].name} as installed?` : `Sign ${plugins.length} plugins as installed?`,
          message: 'Bulwark then vouches for the code and settings listed, and browsers load them again. Do this only if you installed them yourself and nobody else could change the server\'s files since. Otherwise install them again.',
          confirmText: 'Sign as installed',
          cancelText: 'Cancel',
        };
    if (!(await confirm(question))) return;
    setSigning(true);
    try {
      const res = await apiFetch('/api/admin/plugin-signing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plugins: plugins.map((p) => ({ id: p.id, statement: p.details!.statement })) }),
      });
      const data = await res.json().catch(() => ({})) as { error?: string };
      setMessage(res.ok
        ? { type: 'success', text: 'Signed. Browsers load the plugin again when users next open or reload Bulwark.' }
        : { type: 'error', text: data.error ?? 'Could not sign the plugins' });
    } catch {
      setMessage({ type: 'error', text: 'Could not sign the plugins' });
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
          text="Plugins are signed with Ed25519 only, because the admin config is read-only and has no ML-DSA-65 key. That signature covers the code, not the tier, permissions or what the plugin may reach (origins, paths, credentials): whoever can change the plugin registry can widen them. Make a key file with node scripts/plugin-signing-pq-key.mjs <file>, set PLUGIN_SIGNING_PQ_KEY_FILE to it and restart."
        />
      )}
      {status.state === 'hybrid' && status.sources.ed25519 === 'file' && status.sources.hybrid && status.sources.hybrid !== 'file' && (
        <Notice
          id="plugin-signing-key-place-banner"
          text={`The ML-DSA-65 signing key was made in ${KEY_PLACE[status.sources.hybrid]}, while the Ed25519 key is the file PLUGIN_SIGNING_KEY_FILE names. Set PLUGIN_SIGNING_PQ_KEY_FILE to keep both outside.`}
        />
      )}
      {status.refused.length > 0 && (
        <div data-testid="plugin-signing-refused">
          <Notice id="plugin-signing-refused-banner" text="Browsers refuse these plugins. Install them again, or sign one as installed if you know it is what you installed." />
          <ul className="mt-3 space-y-4 pl-6">
            {status.refused.map((plugin) => <RefusedRow key={plugin.id} plugin={plugin} signing={signing} onSign={(p) => void sign(p)} />)}
          </ul>
          {unchanged.length > 1 && (
            <Button className="mt-3 ml-6" variant="outline" size="sm" disabled={signing} onClick={() => void sign(unchanged)}>
              Sign all {unchanged.length} unchanged as installed
            </Button>
          )}
        </div>
      )}
    </>
  );
}
