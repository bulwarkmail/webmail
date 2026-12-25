'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from '@/components/icons';
import { SettingsSection, SettingItem, ToggleSwitch } from '@/components/settings/settings-section';
import { ConfigNote, RevertButton, SourceBadge } from '@/components/admin/config-items';
import { AdminLink } from '@/components/admin/admin-link';
import { apiFetch } from '@/lib/browser-navigation';
import type { OutgoingHost } from '@/lib/admin/outgoing-hosts-registry';
import type { ReachableHost } from '@/lib/admin/reachable-hosts';
import type { OrgPolicyDraft } from '../use-org-policy-draft';
import { useAdminNavText } from '@/components/admin/admin-nav-text';

interface OutgoingHostsState {
  noThirdPartyTraffic: boolean;
  source: 'env' | 'admin' | 'default';
  readOnly: boolean;
  envLocked: boolean;
  builtIn: OutgoingHost[];
  reachable: ReachableHost[];
  networkPlugins: { id: string; name: string }[];
  /** Running in the mode with the servers entered on their admin page; these manifest servers stay off. */
  partlyOffPlugins?: { id: string; name: string; hosts: string[] }[];
}

type Translate = (key: string, values?: Record<string, string | number>) => string;

/** Catalog keys (admin.org.third_party) of who connects. */
const SIDE_KEYS = { server: 'side_server', browser: 'side_browser', both: 'side_both' } as const satisfies Record<ReachableHost['side'], string>;

interface BuiltInText {
  /** Catalog keys (admin.org.third_party); `host` only where the host is written in words. */
  host?: string;
  usedBy: string;
  off: string;
  inMode: string;
  /** Variable names, paths and services the texts name. */
  values?: Record<string, string>;
}

/**
 * The texts of the built-in hosts by registry id. The registry keeps them in
 * English for the server and its checks; a test holds the English catalog to
 * the same words.
 */
export const BUILT_IN_TEXT: Record<string, BuiltInText> = {
  telemetry: {
    usedBy: 'builtin_telemetry_used_by', off: 'builtin_telemetry_off', inMode: 'builtin_telemetry_in_mode',
    values: { env: 'BULWARK_TELEMETRY=off', allowed: 'TelemetryAllowed', crash: 'CrashReportsAllowed' },
  },
  'version-check': {
    usedBy: 'builtin_version_check_used_by', off: 'builtin_version_check_off', inMode: 'builtin_version_check_in_mode',
    values: { env: 'BULWARK_UPDATE_CHECK=off', url: 'BULWARK_UPDATE_CHECK_URL=' },
  },
  license: {
    usedBy: 'builtin_license_used_by', off: 'builtin_license_off', inMode: 'builtin_license_in_mode',
    values: { env: 'BULWARK_LICENSE_SYNC=off' },
  },
  'push-relay': { usedBy: 'builtin_push_relay_used_by', off: 'builtin_push_relay_off', inMode: 'builtin_push_relay_in_mode' },
  'extension-directory': {
    usedBy: 'builtin_extension_directory_used_by', off: 'builtin_extension_directory_off', inMode: 'builtin_extension_directory_in_mode',
    values: { variable: 'EXTENSION_DIRECTORY_URL', key: 'extensionDirectoryUrl' },
  },
  connector: {
    usedBy: 'builtin_connector_used_by', off: 'builtin_connector_off', inMode: 'builtin_connector_in_mode',
    values: { env: 'CONNECTOR_ENABLED=false' },
  },
  favicons: {
    usedBy: 'builtin_favicons_used_by', off: 'builtin_sender_icons_off', inMode: 'builtin_favicons_in_mode',
    values: { path: '/api/favicon', variable: 'FAVICON_UPSTREAM_URL' },
  },
  bimi: {
    host: 'builtin_bimi_host', usedBy: 'builtin_bimi_used_by', off: 'builtin_sender_icons_off', inMode: 'builtin_bimi_in_mode',
    values: { path: '/api/bimi' },
  },
  'spellcheck-dictionaries': {
    usedBy: 'builtin_spellcheck_dictionaries_used_by', off: 'builtin_spellcheck_dictionaries_off', inMode: 'builtin_spellcheck_dictionaries_in_mode',
  },
  maps: { usedBy: 'builtin_maps_used_by', off: 'builtin_maps_off', inMode: 'builtin_maps_in_mode' },
  'maps-openstreetmap': {
    usedBy: 'builtin_maps_other_used_by', off: 'builtin_maps_other_off', inMode: 'builtin_maps_in_mode',
    values: { service: 'OpenStreetMap' },
  },
  'maps-cartes': {
    usedBy: 'builtin_maps_other_used_by', off: 'builtin_maps_other_off', inMode: 'builtin_maps_in_mode',
    values: { service: 'cartes.app' },
  },
  wkd: { host: 'builtin_wkd_host', usedBy: 'builtin_wkd_used_by', off: 'builtin_wkd_off', inMode: 'builtin_wkd_in_mode' },
  'dev-avatars': {
    usedBy: 'builtin_dev_avatars_used_by', off: 'builtin_dev_avatars_off', inMode: 'builtin_dev_avatars_in_mode',
    values: { env: 'DEV_MOCK_JMAP=true' },
  },
};

/**
 * Catalog keys of the fixed words of a reachable line (lib/admin/reachable-hosts.ts).
 * The English words double as ids: the relay check below compares `kind`.
 */
export const REACHABLE_KEYS: Record<string, string> = {
  'JMAP server': 'kind_jmap',
  'JMAP server (internal)': 'kind_jmap_internal',
  'OAuth issuer': 'kind_oauth',
  'Push relay': 'kind_push_relay',
  'Extension directory': 'kind_extension_directory',
  'Company calendar': 'kind_company_calendar',
  'Sidebar app': 'kind_sidebar_app',
  'Document editor (WOPI)': 'kind_wopi',
  'Translation (LibreTranslate)': 'kind_libretranslate',
  'Sender icons': 'kind_sender_icons',
  'Error reporting': 'kind_error_reporting',
  'Tracing (OTLP)': 'kind_tracing',
  'Branding image': 'kind_branding',
  'Sidebar apps users add': 'kind_user_sidebar_apps',
  'Calendar subscriptions': 'kind_user_calendars',
  'any address your users enter': 'host_user_entered',
  'Features and settings > Push relays': 'set_in_push_relays',
  'NEXT_PUBLIC_PUSH_RELAY_URL (build)': 'set_in_relay_build',
  'NEXT_PUBLIC_PUSH_RELAY_URL (environment)': 'set_in_relay_environment',
  "The plugin's admin page": 'set_in_plugin_page',
  'Users, in Settings > Apps': 'set_in_user_apps',
  'Users, in Calendar': 'set_in_user_calendar',
  'Set in the environment only: browsers use the relay this build was made with. Rebuild, or add it under Features and settings > Push relays.': 'note_relay_build',
  'Users can sign in to any server, so the browser may connect to any https host.': 'note_any_server',
};

/** The variable the relay lines name. */
const RELAY_VARIABLE = 'NEXT_PUBLIC_PUSH_RELAY_URL';

/** A reachable line in the user's language; variable names and hosts stay as they are. */
export function reachableWords(t: Translate, h: ReachableHost): { kind: string; host: string; setIn: string; note?: string } {
  const word = (english: string) => {
    const key = REACHABLE_KEYS[english];
    return key ? t(key, { variable: RELAY_VARIABLE }) : english;
  };
  const { plugin, feed, app, scope } = h.names ?? {};
  let setIn = word(h.setIn);
  if (feed !== undefined) setIn = t('set_in_calendars', { name: feed });
  else if (app !== undefined) setIn = scope !== undefined ? t('set_in_scope_sidebar_apps', { scope, name: app }) : t('set_in_sidebar_apps', { name: app });
  return {
    kind: plugin !== undefined ? t('kind_plugin', { name: plugin }) : word(h.kind),
    host: word(h.host),
    setIn,
    ...(h.note ? { note: word(h.note) } : {}),
  };
}

/** A built-in host's text in the user's language. */
export function builtInWords(t: Translate, h: OutgoingHost, field: 'host' | 'usedBy' | 'off' | 'inMode'): string {
  const text = BUILT_IN_TEXT[h.id];
  const key = text?.[field];
  return key ? t(key, text.values) : h[field];
}

/**
 * Organisation > Security > Third-party traffic (#903). The switch is config,
 * not policy: it is saved through /api/admin/config like the Server page's
 * keys, applies to the whole server whatever scope the scope bar shows, and
 * is read-only when the environment or a read-only config sets it.
 */
export function ThirdPartySection({ draft }: { draft: OrgPolicyDraft }) {
  const nav = useAdminNavText();
  const t = useTranslations('admin.org.third_party');
  const tOrg = useTranslations('admin.org');
  const [state, setState] = useState<OutgoingHostsState | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const { setMessage } = draft;

  const load = useCallback(async () => {
    try {
      const res = await apiFetch('/api/admin/outgoing-hosts');
      if (!res.ok) throw new Error();
      setState(await res.json());
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function save(on: boolean) {
    setSaving(true);
    try {
      const res = await apiFetch('/api/admin/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ noThirdPartyTraffic: on }),
      });
      if (res.ok) {
        setMessage({
          type: 'success',
          text: on ? t('saved_on') : t('saved_off'),
        });
      } else {
        const data = await res.json().catch(() => ({}));
        setMessage({ type: 'error', text: data.error || t('save_failed') });
      }
    } catch {
      setMessage({ type: 'error', text: t('save_failed') });
    } finally {
      await load();
      setSaving(false);
    }
  }

  async function revert() {
    setSaving(true);
    try {
      const res = await apiFetch('/api/admin/config', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: 'noThirdPartyTraffic' }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setMessage({ type: 'error', text: data.error || t('revert_failed') });
      }
    } catch {
      setMessage({ type: 'error', text: t('revert_failed') });
    } finally {
      await load();
      setSaving(false);
    }
  }

  const on = !!state?.noThirdPartyTraffic;
  const locked = !!state && (state.readOnly || state.envLocked);
  const relays = state?.reachable.filter((h) => h.kind === 'Push relay') ?? [];

  return (
    <SettingsSection id="third-party" title={nav.section('org-security', 'third-party')} description={t('description')}>
      <p className="text-sm text-muted-foreground" data-testid="third-party-scope-note">
        {t('scope_note')}
      </p>

      {!state && !failed && (
        <div className="flex items-center py-3 text-sm text-muted-foreground">
          <Loader2 className="me-2 h-4 w-4 animate-spin" /> {tOrg('loading')}
        </div>
      )}
      {failed && <p className="text-sm text-destructive">{t('load_failed')}</p>}

      {state && (
        <>
          <SettingItem
            label={t('switch')}
            description={t('switch_description')}
          >
            <div className="flex items-center gap-1.5" data-testid="third-party-switch">
              <SourceBadge source={state.source} label={state.source === 'env' ? 'NO_THIRD_PARTY_TRAFFIC' : 'config.json'} />
              <ToggleSwitch checked={on} disabled={saving || locked} onChange={(checked) => void save(checked)} />
              {state.source === 'admin' && !locked && <RevertButton onClick={() => void revert()} />}
            </div>
          </SettingItem>

          {state.envLocked && (
            <ConfigNote>{t('env_locked', { variable: 'NO_THIRD_PARTY_TRAFFIC' })}</ConfigNote>
          )}
          {state.readOnly && !state.envLocked && (
            <ConfigNote>{t('read_only', { key: 'noThirdPartyTraffic', file: 'config.json', variable: 'NO_THIRD_PARTY_TRAFFIC' })}</ConfigNote>
          )}
          {on && relays.length === 0 && (
            <ConfigNote>
              {t.rich('relay_needed', {
                link: (chunks) => <AdminLink href="/admin/policy" className="underline underline-offset-2">{chunks}</AdminLink>,
              })}
            </ConfigNote>
          )}
          {on && state.networkPlugins.length > 0 && (
            <ConfigNote>
              {t('network_plugins', { names: state.networkPlugins.map((p) => p.name).join(', ') })}
            </ConfigNote>
          )}
          {on && (state.partlyOffPlugins?.length ?? 0) > 0 && (
            <ConfigNote>
              {t('partly_off_plugins', {
                list: state.partlyOffPlugins!.map((p) => t('partly_off_plugin', { name: p.name, hosts: p.hosts.join(', ') })).join('; '),
              })}
            </ConfigNote>
          )}

          <div data-testid="third-party-reachable">
            <h4 className="text-sm font-medium text-foreground">{on ? t('reachable_on') : t('reachable_off')}</h4>
            <p className="mt-1 text-xs text-muted-foreground">{t('reachable_hint')}</p>
            {state.reachable.length === 0 ? (
              <p className="mt-2 text-sm text-muted-foreground">{t('reachable_none')}</p>
            ) : (
              <ul className="mt-2 divide-y divide-border rounded-md border border-border">
                {state.reachable.map((h) => {
                  const words = reachableWords(t, h);
                  return (
                    <li key={`${h.kind}|${h.host}|${h.setIn}`} className="flex flex-col gap-0.5 px-3 py-2 text-sm sm:flex-row sm:flex-wrap sm:items-baseline sm:gap-x-3">
                      <span className="font-medium text-foreground sm:w-44 sm:shrink-0">{words.kind}</span>
                      <span className={h.origin ? 'min-w-0 break-all font-mono text-xs text-foreground' : 'min-w-0 text-xs italic text-foreground'}>{words.host}</span>
                      <span className="text-xs text-muted-foreground sm:ms-auto sm:text-end">{words.setIn} · {t(SIDE_KEYS[h.side])}</span>
                      {words.note && <span className="text-xs text-amber-700 dark:text-amber-400 sm:basis-full">{words.note}</span>}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <details data-testid="third-party-builtin">
            <summary className="cursor-pointer text-sm font-medium text-foreground">
              {t(on ? 'builtin_summary_off' : 'builtin_summary', { count: state.builtIn.length })}
            </summary>
            <ul className="mt-2 divide-y divide-border rounded-md border border-border">
              {state.builtIn.map((h) => (
                <li key={h.id} className="space-y-0.5 px-3 py-2 text-sm">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="break-all font-mono text-xs text-foreground">{builtInWords(t, h, 'host')}</span>
                    <span className="text-xs text-muted-foreground">{t(SIDE_KEYS[h.side])}</span>
                  </div>
                  <p className="text-xs text-muted-foreground">{builtInWords(t, h, 'usedBy')}</p>
                  <p className="text-xs text-muted-foreground">{on ? builtInWords(t, h, 'inMode') : t('builtin_without_switch', { text: builtInWords(t, h, 'off') })}</p>
                </li>
              ))}
            </ul>
          </details>
        </>
      )}
    </SettingsSection>
  );
}
