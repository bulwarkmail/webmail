'use client';

import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/browser-navigation';
import type { PluginSigningStatus, RefusedPlugin } from '@/lib/admin/plugin-signature-backfill';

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

const SIGN_QUESTION = {
  title: 'Sign these plugins as installed?',
  message: 'Bulwark then vouches for the code and settings listed for each one, and browsers load them again. Do this only if you installed them yourself and nobody else could change the server\'s files since. Otherwise install them again.',
  confirmText: 'Sign as installed',
  cancelText: 'Cancel',
};

interface Props {
  status: PluginSigningStatus | null;
  reload: () => void;
  confirm: (question: typeof SIGN_QUESTION) => boolean | Promise<boolean>;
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

const listed = (values: string[]) => (values.length > 0 ? values.join(', ') : 'none');

/** What a refused plugin would be signed as, so the admin sees it before vouching for it. */
function RefusedRow({ plugin }: { plugin: RefusedPlugin }) {
  const d = plugin.details;
  return (
    <li data-testid="plugin-signing-refused-row" className="text-sm">
      <p className="font-medium text-foreground">{plugin.name} <span className="font-normal text-muted-foreground">({plugin.id}): {plugin.reason}</span></p>
      {d && (
        <p className="mt-1 break-all text-muted-foreground">
          Version {d.version}, tier {d.tier ?? 'default'}. Permissions: {listed(d.permissions)}. Web origins: {listed(d.httpOrigins)}.
          {' '}API paths: {listed(d.apiPostPaths)}. Embeds: {listed(d.frameOrigins)}. Credentials: {listed(d.credentials)}. Code SHA-256: {d.bundleHash}
        </p>
      )}
    </li>
  );
}

/** One line per thing the admin has to know about plugin signing, and the refused plugins with "Sign as installed". */
export function PluginSigningNotices({ status, reload, confirm, setMessage }: Props) {
  const [signing, setSigning] = useState(false);
  if (!status || status.state === 'none') return null;
  if (status.state === 'broken') return <Notice id="plugin-signing-broken-banner" text={`Plugin signing doesn't work: ${status.message}`} />;

  const signable = status.refused.filter((p) => p.details);
  async function signAsInstalled() {
    if (!(await confirm(SIGN_QUESTION))) return;
    setSigning(true);
    try {
      const res = await apiFetch('/api/admin/plugin-signing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plugins: signable.map((p) => ({ id: p.id, statement: p.details!.statement })) }),
      });
      const data = await res.json().catch(() => ({})) as { error?: string };
      setMessage(res.ok
        ? { type: 'success', text: 'Signed. Browsers load these plugins again when users next open or reload Bulwark.' }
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
          text="Plugins are signed with Ed25519 only, because the admin config is read-only and has no ML-DSA-65 key. That signature covers the code, not the tier or permissions: whoever can change the plugin registry can make a plugin privileged. Make a key file with node scripts/plugin-signing-pq-key.mjs <file>, set PLUGIN_SIGNING_PQ_KEY_FILE to it and restart."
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
          <Notice id="plugin-signing-refused-banner" text="Browsers refuse these plugins. Install them again, or sign them as installed if you know they are what you installed." />
          <ul className="mt-3 space-y-3 pl-6">
            {status.refused.map((plugin) => <RefusedRow key={plugin.id} plugin={plugin} />)}
          </ul>
          {signable.length > 0 && (
            <Button className="mt-3 ml-6" variant="outline" size="sm" disabled={signing} onClick={() => void signAsInstalled()}>
              Sign as installed
            </Button>
          )}
        </div>
      )}
    </>
  );
}
