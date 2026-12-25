'use client';

// Organisation > Proofreading: whether checker plugins may check what users
// write, for everyone or a scope, per checker plugin, and the writing
// language. Requiring proofreading only holds while a checker plugin can't
// be turned off, so the page warns when none is forced on and offers to
// force one (that part is global: plugins can't be forced per scope).

import { useCallback, useEffect, useId, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { SettingItem, SettingsSection, Select } from '@/components/settings/settings-section';
import { Button } from '@/components/ui/button';
import { AlertTriangle, Trash2 } from '@/components/icons';
import { routing } from '@/i18n/routing';
import { cn } from '@/lib/cn';
import { apiFetch } from '@/lib/browser-navigation';
import type { SettingRestriction } from '@/lib/admin/types';
import {
  PLUGIN_STATES, PROOFREADING_STATES, checkersToForce, pluginProofreadingState, pluginRestrictionFor,
  proofreadingPolicyFor, proofreadingState, type PluginProofreadingState, type ProofreadingState,
} from '@/lib/admin/proofreading-policy';
import { PROOFREADING_KEY, pluginPolicyKey } from '@/lib/proofreading/gate';
import { languageName, writingLanguageOptions } from '@/lib/proofreading/languages';
import { InheritNote } from '../org-page';
import type { OrgPolicyDraft } from '../use-org-policy-draft';
import { useAdminNavText } from '@/components/admin/admin-nav-text';

const LANGUAGE_KEY = 'writingLanguage';
const INHERIT = 'inherit';

/** Catalog keys (admin.org.proofreading) of the states. */
const STATE_KEYS = {
  'off-locked': 'state_off_locked', off: 'state_off', on: 'state_on', 'on-locked': 'state_on_locked',
} as const satisfies Record<ProofreadingState, string>;
const PLUGIN_STATE_KEYS = {
  follow: 'plugin_follow', 'off-locked': 'plugin_off_locked', 'on-locked': 'state_on_locked',
} as const satisfies Record<PluginProofreadingState, string>;

interface CheckerPlugin {
  id: string;
  name: string;
  enabled: boolean;
  forceEnabled?: boolean;
  permissions?: string[];
}

/** A default at the selected scope: its own, or Everyone's. */
function presetAt(draft: OrgPolicyDraft, key: string): { value: unknown; own: boolean; everyone: unknown } {
  const everyone = draft.policy?.defaults?.[key];
  if (!draft.scope) return { value: everyone, own: true, everyone };
  const defaults = draft.scope.policy.defaults ?? {};
  return Object.prototype.hasOwnProperty.call(defaults, key)
    ? { value: defaults[key], own: true, everyone }
    : { value: everyone, own: false, everyone };
}

function setPreset(draft: OrgPolicyDraft, key: string, value: unknown | undefined) {
  if (!draft.scope) {
    draft.update((d) => {
      if (value === undefined) delete d.defaults[key];
      else d.defaults[key] = value as never;
    });
    return;
  }
  draft.updateScope(draft.scope.id, (s) => {
    const defaults = (s.policy.defaults ??= {});
    if (value === undefined) delete defaults[key];
    else defaults[key] = value;
    if (Object.keys(defaults).length === 0) delete s.policy.defaults;
  });
}

/** Same cap as the sanitiser. */
const MAX_NOTICE = 4000;

/**
 * The notice users see above the composer when proofreading is on, in the
 * admin's words per language (#1836). Languages without a text keep the
 * built-in notice, which names the checker plugins.
 */
function NoticeEditor({ draft }: { draft: OrgPolicyDraft }) {
  const id = useId();
  const t = useTranslations('admin.org.proofreading');
  const locale = useLocale();
  const { value, own, everyone } = draft.orgValue('proofreading', 'notice');
  const notice = value ?? {};
  const languages = Object.keys(notice);
  const [shown, setShown] = useState<string | null>(null);
  const current = shown && languages.includes(shown) ? shown : languages[0] ?? null;
  const unused = routing.locales.filter((code) => !languages.includes(code));
  const name = (code: string) => languageName(code, locale);
  const write = (next: Record<string, string>) => draft.setOrgValue('proofreading', 'notice', next);
  const remove = (code: string) => {
    const next = { ...notice };
    delete next[code];
    write(next);
    setShown(null);
  };
  const everyoneCount = Object.keys(everyone ?? {}).length;

  return (
    <div className="border-b border-border py-3" data-search-label={t('notice')}>
      <p className="text-sm font-medium text-foreground">{t('notice')}</p>
      <p className="mt-1 text-xs text-muted-foreground">
        {t('notice_description')}
      </p>
      <div className="mt-2 flex w-full flex-col items-start gap-2">
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('notice_languages')}>
          {languages.map((code) => (
            <button
              key={code}
              type="button"
              aria-pressed={code === current}
              onClick={() => setShown(code)}
              className={cn('h-8 rounded-md px-3 text-sm font-medium', code === current ? 'bg-primary text-primary-foreground' : 'bg-muted hover:bg-accent')}
            >
              {name(code)}
            </button>
          ))}
          {unused.length > 0 && (
            <select
              aria-label={t('notice_add')}
              data-testid="org-proofreading-notice-add"
              className="h-8 max-w-full rounded-md border border-input bg-background px-2 text-sm"
              value=""
              onChange={(e) => {
                if (!e.target.value) return;
                write({ ...notice, [e.target.value]: '' });
                setShown(e.target.value);
              }}
            >
              <option value="">{languages.length ? t('notice_add_option') : t('notice_write_option')}</option>
              {unused.map((code) => <option key={code} value={code}>{name(code)}</option>)}
            </select>
          )}
        </div>
        {current && (
          <div className="w-full">
            <label htmlFor={`${id}-text`} className="mb-1 block text-xs font-medium text-foreground">{t('notice_in', { language: name(current) })}</label>
            <textarea
              id={`${id}-text`}
              data-testid="org-proofreading-notice-text"
              rows={3}
              dir="auto"
              maxLength={MAX_NOTICE}
              className="block w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground hover:border-muted-foreground focus-visible:border-ring focus-visible:outline-hidden"
              value={notice[current] ?? ''}
              onChange={(e) => write({ ...notice, [current]: e.target.value.slice(0, MAX_NOTICE) })}
            />
            <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">
                {(notice[current] ?? '').trim() ? t('notice_plain') : t('notice_empty')}
              </p>
              <button type="button" onClick={() => remove(current)} className="inline-flex items-center gap-1 text-xs text-muted-foreground underline-offset-2 hover:underline">
                <Trash2 className="h-3 w-3" /> {t('notice_use_built_in', { language: name(current) })}
              </button>
            </div>
          </div>
        )}
        <InheritNote
          draft={draft}
          own={own}
          everyone={everyoneCount ? t('everyone_notice', { count: everyoneCount }) : t('everyone_built_in')}
          onReset={() => draft.clearOrgValue('proofreading', 'notice')}
        />
      </div>
    </div>
  );
}

export function ProofreadingSection({ draft }: { draft: OrgPolicyDraft }) {
  const nav = useAdminNavText();
  const t = useTranslations('admin.org.proofreading');
  const tOrg = useTranslations('admin.org');
  const locale = useLocale();
  const [plugins, setPlugins] = useState<CheckerPlugin[] | null>(null);
  const [forcing, setForcing] = useState<string | null>(null);
  const [forceError, setForceError] = useState<string | null>(null);

  const loadPlugins = useCallback(async () => {
    try {
      const res = await apiFetch('/api/admin/plugins');
      const list = res.ok ? ((await res.json()) as CheckerPlugin[]) : [];
      setPlugins(list.filter((p) => p.permissions?.includes('compose:check')));
    } catch {
      setPlugins([]);
    }
  }, []);
  useEffect(() => { void loadPlugins(); }, [loadPlugins]);

  const main = draft.restriction(PROOFREADING_KEY);
  const mainPreset = presetAt(draft, PROOFREADING_KEY);
  const mainState = proofreadingState(main.value, mainPreset.value);
  const everyoneState = proofreadingState(main.everyone, mainPreset.everyone);
  const mainOwn = main.own || mainPreset.own;

  const writeMain = (state: ProofreadingState | typeof INHERIT) => {
    if (state === INHERIT) {
      draft.setRestriction(PROOFREADING_KEY, undefined);
      setPreset(draft, PROOFREADING_KEY, undefined);
      return;
    }
    const { restriction, preset } = proofreadingPolicyFor(state);
    // In a scope, "no lock" must undo a lock Everyone has: an empty restriction.
    draft.setRestriction(PROOFREADING_KEY, restriction ?? (draft.scope ? {} : undefined));
    setPreset(draft, PROOFREADING_KEY, preset);
  };

  const pluginStates: Record<string, PluginProofreadingState> = {};
  for (const p of plugins ?? []) pluginStates[p.id] = pluginProofreadingState(draft.restriction(pluginPolicyKey(p.id)).value);
  const toForce = plugins ? checkersToForce(mainState, pluginStates, plugins) : [];

  const force = async (id: string) => {
    setForcing(id);
    setForceError(null);
    try {
      const res = await apiFetch('/api/admin/plugins', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, enabled: true, forceEnabled: true }),
      });
      if (!res.ok) setForceError(t('force_failed'));
      await loadPlugins();
    } catch {
      setForceError(t('force_failed'));
    } finally {
      setForcing(null);
    }
  };

  const language = draft.restriction(LANGUAGE_KEY);
  const languagePreset = presetAt(draft, LANGUAGE_KEY);
  const languageValue = (language.value?.locked ? language.value.value : languagePreset.value) as string | undefined;
  const languageLocked = language.value?.locked === true;
  const everyoneLanguage = (language.everyone?.locked ? language.everyone.value : languagePreset.everyone) as string | undefined;
  const languageOptions = [{ value: '', label: t('users_choose') }, { value: 'auto', label: t('detect') }, ...writingLanguageOptions(locale)];
  const describeEveryoneLanguage = () => {
    const name = languageOptions.find((o) => o.value === (everyoneLanguage ?? ''))?.label ?? languageName(everyoneLanguage!, locale);
    return language.everyone?.locked
      ? new Intl.ListFormat(locale, { type: 'unit' }).format([name, tOrg('restriction_locked')])
      : name;
  };
  const writeLanguage = (value: string, locked: boolean) => {
    if (!value) {
      draft.setRestriction(LANGUAGE_KEY, draft.scope ? {} : undefined);
      // In a scope the empty value is kept: without it Everyone's applies again.
      setPreset(draft, LANGUAGE_KEY, draft.scope ? '' : undefined);
      return;
    }
    draft.setRestriction(LANGUAGE_KEY, locked ? { locked: true, value } as SettingRestriction : (draft.scope ? {} : undefined));
    setPreset(draft, LANGUAGE_KEY, value);
  };

  const stateLabel = (s: ProofreadingState) => t(STATE_KEYS[s]);

  return (
    <SettingsSection
      id="proofreading"
      title={nav.section('org-proofreading', 'proofreading')}
      description={t('description')}
    >
      <SettingItem label={t('proofreading')} description={t('proofreading_description')}>
        <div className="flex flex-col items-start gap-1 sm:items-end">
          <Select
            value={draft.scope && !mainOwn ? INHERIT : mainState}
            onChange={(v) => writeMain(v as ProofreadingState | typeof INHERIT)}
            options={[
              ...(draft.scope ? [{ value: INHERIT, label: t('same_as_everyone_state', { state: stateLabel(everyoneState) }) }] : []),
              ...PROOFREADING_STATES.map((value) => ({ value, label: stateLabel(value) })),
            ]}
          />
          <InheritNote draft={draft} own={mainOwn} everyone={stateLabel(everyoneState)} onReset={() => writeMain(INHERIT)} />
        </div>
      </SettingItem>

      {plugins && plugins.length === 0 && (
        <p className="text-xs text-muted-foreground">
          {t('no_plugin')}
        </p>
      )}

      {plugins?.map((p) => {
        const r = draft.restriction(pluginPolicyKey(p.id));
        const state = pluginProofreadingState(r.value);
        return (
          <SettingItem key={p.id} nested label={p.name} description={p.enabled ? undefined : t('plugin_off')}>
            <div className="flex flex-col items-start gap-1 sm:items-end">
              <Select
                value={draft.scope && !r.own ? INHERIT : state}
                onChange={(v) => draft.setRestriction(
                  pluginPolicyKey(p.id),
                  v === INHERIT ? undefined : pluginRestrictionFor(v as PluginProofreadingState) ?? (draft.scope ? {} : undefined),
                )}
                options={[
                  ...(draft.scope ? [{ value: INHERIT, label: t('same_as_everyone') }] : []),
                  ...PLUGIN_STATES.map((value) => ({ value, label: t(PLUGIN_STATE_KEYS[value]) })),
                ]}
                ariaLabel={t('plugin_aria', { name: p.name })}
              />
            </div>
          </SettingItem>
        );
      })}

      {toForce.length > 0 && (
        <div role="status" data-testid="proofreading-force-warning" className="flex flex-col gap-2 rounded-md border border-warning/50 bg-warning/10 p-3 text-sm">
          <p className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              {t('force_warning')}
            </span>
          </p>
          <div className="flex flex-wrap gap-2">
            {toForce.map((id) => {
              const p = plugins!.find((x) => x.id === id)!;
              return (
                <Button key={id} variant="outline" size="xs" disabled={forcing !== null} onClick={() => void force(id)}>
                  {t('force', { name: p.name })}
                </Button>
              );
            })}
          </div>
          {forceError && <p className="text-xs text-destructive">{forceError}</p>}
        </div>
      )}

      <NoticeEditor draft={draft} />

      <SettingItem label={t('writing_language')} description={t('writing_language_description')}>
        <div className="flex flex-col items-start gap-1 sm:items-end">
          <div className="flex flex-wrap items-center gap-3">
            <Select
              value={languageValue ?? ''}
              onChange={(v) => writeLanguage(v, languageLocked)}
              options={languageOptions}
              ariaLabel={t('writing_language')}
            />
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
              <input
                type="checkbox"
                className="rounded border-input"
                checked={languageLocked}
                disabled={!languageValue}
                onChange={(e) => writeLanguage(languageValue ?? '', e.target.checked)}
              />
              {tOrg('lock')}
            </label>
          </div>
          <InheritNote
            draft={draft}
            own={language.own || languagePreset.own}
            everyone={describeEveryoneLanguage()}
            onReset={() => {
              draft.setRestriction(LANGUAGE_KEY, undefined);
              setPreset(draft, LANGUAGE_KEY, undefined);
            }}
          />
        </div>
      </SettingItem>

      <p className="text-xs text-muted-foreground">
        {t('setup_note', { variable: 'PLUGIN_PROXY_PRIVATE_ORIGINS' })}
      </p>
    </SettingsSection>
  );
}
