'use client';

import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { apiFetch } from '@/lib/browser-navigation';
import { reachFromBrowser, type BrowserReach } from '@/lib/setup/browser-reach';
import { code, Notice, type SetupT } from '../_wizard-ui';
import { CopyLine } from '../_copy-line';

/** Failures of the way there: another address may work for Bulwark's own server. */
const NO_WAY_THERE = new Set(['dns', 'refused', 'refused_local', 'timeout']);
const UNREACHABLE = ['dns', 'refused', 'refused_local', 'timeout', 'tls', 'port', 'redirect'] as const;

/** What the two looks at a JMAP server found: from Bulwark's own server, then from this browser. */
export interface Probe {
  url: string;
  host: string;
  finding:
    | 'ok' | 'invalid_url' | 'not_jmap' | 'login_in_front' | 'too_old' | 'unreachable' | 'server_only_browser' | 'failed'
    | Exclude<BrowserReach, 'ok'>
    | 'browser_unreachable';
  /** Why Bulwark's own server can't reach it. */
  reason?: string;
  /** The host in JMAP_INTERNAL_SERVER_URL, when Bulwark's own server uses that address instead. */
  internal?: string;
}

/** Findings that are certain: the wizard can't go on with this address. */
const BLOCKING = new Set<Probe['finding']>(['invalid_url', 'unreachable', 'server_only_browser', 'failed']);

export const isBlocking = (probe: Probe) => BLOCKING.has(probe.finding);
/** Findings the admin may go on with, after saying so. */
export const needsConfirmation = (probe: Probe) => probe.finding !== 'ok' && !isBlocking(probe);

export async function probeServer(url: string): Promise<Probe> {
  let host = url;
  try {
    host = new URL(url.trim()).host;
  } catch {
    // The server says what is wrong with it.
  }
  let data: { status?: string; reason?: string; internal?: string } = {};
  const found = (finding: Probe['finding'], reason?: string): Probe => ({ url, host, finding, reason, internal: data.internal });
  try {
    const res = await apiFetch('/api/setup/test-jmap', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });
    data = await res.json();
    if (!res.ok) return found('failed');
  } catch {
    return found('failed');
  }
  switch (data.status) {
    case 'invalid_url': return found('invalid_url');
    case 'too_old': return found('too_old');
    case 'login_in_front': return found('login_in_front');
    case 'reachable_no_jmap': return found('not_jmap');
    case 'jmap_detected': {
      const reach = await reachFromBrowser(url);
      return found(reach === 'unreachable' ? 'browser_unreachable' : reach);
    }
    default: {
      // The name may only work outside Bulwark's own network (or container).
      if (data.internal) return found('unreachable', data.reason);
      const browser = NO_WAY_THERE.has(data.reason ?? '') ? await reachFromBrowser(url) : null;
      return found(browser === 'ok' ? 'server_only_browser' : 'unreachable', data.reason);
    }
  }
}

/** Why the connection test failed and what to fix, from the probe's reason. */
function unreachableText(probe: Probe, t: SetupT): string {
  const reason = UNREACHABLE.find((r) => r === probe.reason);
  return reason ? t(`server.unreachable_${reason}`, { host: probe.internal ?? probe.host }) : t('server.probe_unreachable');
}

export function ProbeResult({ probe, confirmed, onConfirm }: { probe: Probe; confirmed: boolean; onConfirm: (confirmed: boolean) => void }) {
  const t = useTranslations('setup');
  const { host, finding } = probe;
  const confirm = (
    <label className="mt-3 flex cursor-pointer items-center gap-2 text-foreground">
      <input type="checkbox" checked={confirmed} onChange={(e) => onConfirm(e.target.checked)} className="h-4 w-4 shrink-0" />
      <span>{finding === 'not_jmap' ? t('server.not_jmap_confirm') : t('server.continue_anyway')}</span>
    </label>
  );
  const warning = (title: ReactNode, children?: ReactNode) => (
    <Notice tone="warning" title={title}>
      {children}
      {confirm}
    </Notice>
  );
  // These come from Bulwark's own server, which didn't use the typed address.
  if (probe.internal && (finding === 'unreachable' || finding === 'not_jmap' || finding === 'login_in_front')) {
    const title = t.rich('server.internal_wrong', { variable: 'JMAP_INTERNAL_SERVER_URL', host: probe.internal, code });
    return finding === 'unreachable' ? <Notice tone="error" title={title}>{unreachableText(probe, t)}</Notice> : warning(title);
  }
  switch (finding) {
    case 'ok':
      return <Notice tone="success" title={t('server.probe_ok')} />;
    case 'invalid_url':
      return <Notice tone="error" title={t('server.probe_invalid')} />;
    case 'unreachable':
      return <Notice tone="error" title={unreachableText(probe, t)} />;
    case 'failed':
      return <Notice tone="error" title={t('server.probe_failed')} />;
    case 'server_only_browser':
      return (
        <Notice tone="error" title={t('server.server_unreachable_title', { host })}>
          {t.rich('server.server_unreachable_body', { variable: 'JMAP_INTERNAL_SERVER_URL', example: 'http://stalwart:8080', code })}
        </Notice>
      );
    case 'not_jmap':
      return warning(t('server.probe_not_jmap'), <p>{t('server.not_jmap_hint')} {t('server.not_jmap_imap', { other: t('server.kind_other') })}</p>);
    case 'login_in_front':
      return warning(t('server.login_front_title', { host }), <p>{t.rich('server.login_front_body', { first: '/.well-known/jmap', second: '/jmap', code })}</p>);
    case 'too_old':
      return warning(t('server.too_old_title'), <p>{t('server.too_old_body')}</p>);
    case 'mixed_content':
      return warning(t('server.browser_blocks', { host }), <p>{t('server.mixed_body')}</p>);
    case 'plain_http':
      return warning(t('server.browser_blocks', { host }), <p>{t('server.plain_http_body')}</p>);
    case 'cors':
      return warning(t('server.browser_blocks', { host }), (
        <div className="space-y-2">
          <p>{t('server.cors_body')}</p>
          <CopyLine text="stalwart-cli update Http --field usePermissiveCors=true" />
          <p>{t.rich('server.cors_other', { origin: window.location.origin, code })}</p>
        </div>
      ));
    case 'browser_unreachable':
      return warning(t('server.browser_unreachable_title', { host }), (
        <p>
          {t('server.browser_unreachable_body')}{' '}
          <a href={`${probe.url.replace(/\/+$/, '')}/.well-known/jmap`} target="_blank" rel="noopener noreferrer" className="underline hover:text-foreground">
            {t('server.open_address')}
          </a>
        </p>
      ));
  }
}
