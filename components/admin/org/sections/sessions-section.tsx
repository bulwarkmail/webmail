'use client';

import { useTranslations } from 'next-intl';
import { SettingItem, SettingsSection } from '@/components/settings/settings-section';
import { InheritNote } from '../org-page';
import type { OrgPolicyDraft } from '../use-org-policy-draft';
import { useAdminNavText } from '@/components/admin/admin-nav-text';

interface SessionField {
  key: 'idleMinutes' | 'maxHours' | 'warnSeconds';
  /** Catalog keys (admin.org.sessions) of the name, its description, the unit and an amount in it. */
  label: string;
  description: string;
  unit: string;
  amount: string;
  max: number;
  /** What 0 means, as a catalog key; without one, Off. */
  zero?: string;
}

const FIELDS: SessionField[] = [
  {
    key: 'idleMinutes',
    label: 'idle',
    description: 'idle_description',
    unit: 'unit_minutes',
    amount: 'amount_minutes',
    max: 7 * 24 * 60,
  },
  {
    key: 'maxHours',
    label: 'max',
    description: 'max_description',
    unit: 'unit_hours',
    amount: 'amount_hours',
    max: 24 * 365,
  },
  {
    key: 'warnSeconds',
    label: 'warn',
    description: 'warn_description',
    unit: 'unit_seconds',
    amount: 'amount_seconds',
    max: 600,
    zero: 'no_warning',
  },
];

/** Organisation > Security > Sessions: the idle timeout and the maximum session length. */
export function SessionsSection({ draft }: { draft: OrgPolicyDraft }) {
  const nav = useAdminNavText();
  const t = useTranslations('admin.org.sessions');
  const tAdminCommon = useTranslations('admin.common');
  const zero = (field: SessionField) => (field.zero ? t(field.zero) : tAdminCommon('off'));
  const describe = (value: number, field: SessionField) => (value > 0 ? t(field.amount, { count: value }) : zero(field));
  return (
    <SettingsSection id="sessions" title={nav.section('org-security', 'sessions')} description={t('description')}>
      {FIELDS.map((field) => {
        const { value, own, everyone } = draft.orgValue('session', field.key);
        const inputId = `org-session-${field.key}`;
        return (
          <SettingItem key={field.key} label={t(field.label)} description={t(field.description)}>
            <div className="flex flex-col items-start gap-1 sm:items-end">
              <div className="flex items-center gap-2">
                <input
                  id={inputId}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={field.max}
                  step={1}
                  aria-label={t('field_label', { label: t(field.label), unit: t(field.unit) })}
                  placeholder={zero(field)}
                  value={value > 0 ? value : ''}
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    const parsed = raw === '' ? 0 : Math.round(Number(raw));
                    if (!Number.isFinite(parsed)) return;
                    draft.setOrgValue('session', field.key, Math.min(field.max, Math.max(0, parsed)));
                  }}
                  className="h-9 w-28 rounded-md border border-input bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground hover:border-muted-foreground focus-visible:outline-hidden focus-visible:border-ring"
                />
                <span className="w-16 text-sm text-muted-foreground">{t(field.unit)}</span>
              </div>
              <InheritNote
                draft={draft}
                own={own}
                everyone={describe(everyone, field)}
                onReset={() => draft.clearOrgValue('session', field.key)}
              />
            </div>
          </SettingItem>
        );
      })}
    </SettingsSection>
  );
}
