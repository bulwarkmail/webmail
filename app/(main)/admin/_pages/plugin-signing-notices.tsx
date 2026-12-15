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

/** What the stored signature files say, in words (SignatureRecord). */
function recordText(record: SignatureRecord): string {
  switch (record.kind) {
    case 'signed': return 'Signed as:';
    case 'none': return record.ed25519 === 'valid' ? 'Not signed with ML-DSA-65 yet.' : 'No signature this server can check.';
    case 'unreadable': return "Its signature file can't be read.";
    case 'unverifiable': return 'Signed with a key this server doesn\'t have, or altered. What it was signed as can\'t be checked.';
    case 'other-plugin': return `Its signature file belongs to another plugin (${record.names}).`;
  }
}

const listed = (values: string[]) => (values.length > 0 ? values.join(', ') : 'none');

/** Tier and permissions in words, for the rows and the questions. */
function useDescribe() {
  const t = useTranslations('plugins.permissions');
  const permission = (p: string) => {
    const key = `${permissionKey(p)}.title`;
    return t.has(key) ? `${t(key)} (${p})` : p;
  };
  return {
    tier: (shape: PluginShape) => (shape.tier === 'privileged' ? TIER_TEXT.privileged : TIER_TEXT.default),
    permissions: (shape: PluginShape) => (shape.permissions.length > 0 ? shape.permissions.map(permission).join('; ') : 'none'),
  };
}

/** One plugin shape in plain words, with the fields that changed marked. */
function Shape({ label, shape, changes, testId, byId = [] }: { label: string; shape: PluginShape; changes: ShapeField[]; testId: string; byId?: string[] }) {
  const describe = useDescribe();
  const changed = (field: ShapeField) => changes.includes(field);
  const part = (field: ShapeField, text: string) => (
    <span className={changed(field) ? 'font-semibold text-amber-700 dark:text-amber-400' : undefined} data-changed={changed(field) || undefined}>
      {text}{changed(field) ? ' (changed)' : ''}
    </span>
  );
  return (
    <p data-testid={testId} className="mt-1 break-words text-muted-foreground">
      <span className="text-foreground">{label}</span>{' '}
      {part('version', `Version ${shape.version}.`)}{' '}
      {part('tier', `${describe.tier(shape)}.`)}{' '}
      {part('permissions', `Permissions: ${describe.permissions(shape)}.`)}{' '}
      {byId.length > 0 && <>{`Also by its id: ${describe.permissions({ ...shape, permissions: byId })}.`}{' '}</>}
      {part('httpOrigins', `Web origins: ${listed(shape.httpOrigins)}.`)}{' '}
      {part('apiPostPaths', `API paths: ${listed(shape.apiPostPaths)}.`)}{' '}
      {part('frameOrigins', `Embeds: ${listed(shape.frameOrigins)}.`)}{' '}
      {part('credentials', `Credentials: ${listed(shape.credentials)}.`)}{' '}
      <span className="break-all">{part('code', `Code SHA-256: ${shape.bundleHash}`)}</span>
    </p>
  );
}

/** A refused plugin: what it is now, what its signature files say, and its own "Sign as installed". */
function RefusedRow({ plugin, signing, onSign }: { plugin: RefusedPlugin; signing: boolean; onSign: (plugins: RefusedPlugin[]) => void }) {
  const d = plugin.details;
  return (
    <li data-testid="plugin-signing-refused-row" className="text-sm">
      <p className="font-medium text-foreground">{plugin.name} <span className="font-normal text-muted-foreground">({plugin.id}): {plugin.reason}</span></p>
      {!d && <p className="mt-1 text-muted-foreground">Install it again.</p>}
      {d && (
        <>
          {d.signedAs
            ? <Shape label={recordText(d.record)} shape={d.signedAs} changes={[]} testId="plugin-signing-signed-as" />
            : <p data-testid="plugin-signing-signed-as" className="mt-1 text-muted-foreground">{recordText(d.record)}</p>}
          <Shape label="Now:" shape={d} changes={d.changes} testId="plugin-signing-now" byId={d.grantedById} />
          <Button className="mt-2" variant="outline" size="xs" disabled={signing} onClick={() => onSign([plugin])}>
            Sign as installed
          </Button>
        </>
      )}
    </li>
  );
}

/** One line per thing the admin has to know about plugin signing, and the refused plugins with "Sign as installed". */
export function PluginSigningNotices({ status, reload, ask, setMessage }: Props) {
  const [signing, setSigning] = useState(false);
  const describe = useDescribe();
  if (!status || status.state === 'none') return null;
  if (status.state === 'broken') return <Notice id="plugin-signing-broken-banner" text={`Plugin signing doesn't work: ${status.message}`} />;

  // Signed together only what the server marks for it (RefusedPlugin.bulk): no signature files, the
  // default tier, nothing beyond the app, and no permission that reads, sends or changes user data.
  const bulk = status.refused.filter((p) => p.details?.bulk);
  /** Everything a signature would cover that reaches beyond the app, in words. */
  const inWords = (p: RefusedPlugin) => {
    const d = p.details!;
    const reach = [
      d.frameOrigins.length > 0 ? ` Embeds: ${d.frameOrigins.join(', ')}.` : '',
      d.httpOrigins.length > 0 ? ` Web origins: ${d.httpOrigins.join(', ')}.` : '',
      d.apiPostPaths.length > 0 ? ` API paths: ${d.apiPostPaths.join(', ')}.` : '',
      d.credentials.length > 0 ? ` Credentials: ${d.credentials.join(', ')}.` : '',
    ].join('');
    const byId = (d.grantedById ?? []).length > 0 ? ` Also by its id: ${describe.permissions({ ...d, permissions: d.grantedById })}.` : '';
    return `${p.name}: ${describe.tier(d)}. Permissions: ${describe.permissions(d)}.${byId}${reach}`;
  };

  /** The question for one plugin that is not signed together with others: why it needs reading. */
  function oneQuestion(p: RefusedPlugin): Question {
    const d = p.details!;
    // Its ML-DSA-65 statement verifies and names what it is now: only the Ed25519 signature is missing or broken.
    if (d.record.kind === 'signed' && d.changes.length === 0) {
      return {
        title: `Sign ${p.name} as installed?`,
        message: `Its Ed25519 signature is missing or broken; its ML-DSA-65 signature matches what it is now: ${inWords(p)}`,
        confirmText: 'Sign as installed',
        cancelText: 'Cancel',
      };
    }
    const why = d.changes.length > 0
      ? `${p.name} changed since it was signed: ${d.changes.map((f) => FIELD_NAMES[f]).join(', ')}.`
      : `${recordText(d.record)} It is now: ${inWords(p)}`;
    return d.bulk
      ? { title: `Sign ${p.name} as installed?`, message: `${inWords(p)} Bulwark then vouches for it, and browsers load it again. Do this only if you installed it yourself.`, confirmText: 'Sign as installed', cancelText: 'Cancel' }
      : {
          title: `Sign ${p.name} as it is now?`,
          message: `${why} If this isn't what you installed, someone else could change the server's files: install the plugin again instead.`,
          confirmText: 'Sign as installed',
          cancelText: 'Cancel',
          variant: 'destructive',
        };
  }

  async function sign(plugins: RefusedPlugin[]) {
    const question: Question = plugins.length === 1
      ? oneQuestion(plugins[0])
      : {
          title: `Sign ${plugins.length} plugins with no permission to read, send or change data?`,
          message: `${plugins.map(inWords).join(' ')} None of them has a permission that reads, sends or changes the user's data, or reaches beyond the app. Like every plugin, they still see which page is open (with message and contact ids and Files folder names) and the app's error messages. Bulwark then vouches for them, and browsers load them again. Do this only right after the upgrade to this version.`,
          confirmText: 'Sign as installed',
          cancelText: 'Cancel',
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
        ? { type: 'success', text: `Signed. Browsers load ${plugins.length === 1 ? 'the plugin' : 'the plugins'} again when users next open or reload Bulwark.` }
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
          {bulk.length > 1 && (
            <Button className="mt-3 ml-6" variant="outline" size="sm" disabled={signing} onClick={() => void sign(bulk)}>
              Sign {bulk.length} plugins with no permission to read, send or change data
            </Button>
          )}
        </div>
      )}
    </>
  );
}
