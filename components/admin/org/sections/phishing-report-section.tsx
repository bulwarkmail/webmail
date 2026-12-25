'use client';

import { useEffect, useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Info } from '@/components/icons';
import { SettingItem, SettingsSection } from '@/components/settings/settings-section';
import { isPhishingReportAddress, type PhishingReportFormat } from '@/lib/admin/organisation-policy';
import { cn } from '@/lib/cn';
import { InheritNote } from '../org-page';
import type { OrgPolicyDraft } from '../use-org-policy-draft';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import { docsLinkClass } from '@/components/admin/docs-link';
import { noteClass } from '@/components/admin/config-items';

const DOCS_URL = 'https://bulwarkmail.org/docs/guides/organisation/phishing-reports';

/** The report formats with the catalog keys (admin.org.phishing) of their name and description. */
const FORMATS = [
  { value: 'forward', label: 'format_forward', description: 'format_forward_description' },
  { value: 'arf', label: 'format_arf', description: 'format_arf_description' },
] as const satisfies ReadonlyArray<{ value: PhishingReportFormat; label: string; description: string }>;

/** What the descriptions name as it is written in a report. */
const FORMAT_TOKENS = { eml: '.eml', subject: 'Phishing: <subject>', rfc: 'RFC 5965, Feedback-Type: fraud' };

const inputClass =
  'h-9 w-full rounded-md border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground ' +
  'focus-visible:outline-hidden focus-visible:border-ring sm:w-72';

/**
 * Organisation > Security > Phishing reports (enterprise pack item 2):
 * where "Report phishing" sends a message and in which format
 * (policy.json `organisation.phishingReport`). Users see the action only
 * while an address is set.
 */
export function PhishingReportSection({ draft }: { draft: OrgPolicyDraft }) {
  const nav = useAdminNavText();
  const t = useTranslations('admin.org.phishing');
  const tOrg = useTranslations('admin.org');
  const formatName = (value: PhishingReportFormat) => {
    const known = FORMATS.find((f) => f.value === value);
    return known ? t(known.label) : value;
  };
  const address = draft.orgValue('phishingReport', 'address');
  const format = draft.orgValue('phishingReport', 'format');
  const id = useId();

  // Typed freely, stored only once it is an address (or empty, which turns
  // the action off): the policy never holds half an address.
  const [text, setText] = useState(address.value);
  useEffect(() => { setText(address.value); }, [address.value]);
  const trimmed = text.trim().toLowerCase();
  const invalid = trimmed !== '' && !isPhishingReportAddress(trimmed);
  const postmaster = /^postmaster@/i.test(trimmed);
  const onText = (value: string) => {
    setText(value);
    const next = value.trim().toLowerCase();
    if (next !== '' && !isPhishingReportAddress(next)) return;
    if (next !== address.value || !address.own) draft.setOrgValue('phishingReport', 'address', next);
  };

  return (
    <SettingsSection
      id="phishing"
      title={nav.section('org-security', 'phishing')}
      description={t('description')}
    >
      <SettingItem
        label={t('address')}
        description={t('address_description')}
      >
        <div className="flex flex-col items-start gap-1 sm:items-end">
          <input
            id={`${id}-address`}
            type="email"
            inputMode="email"
            autoComplete="off"
            spellCheck={false}
            placeholder="security@example.com"
            value={text}
            onChange={(e) => onText(e.target.value)}
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? `${id}-error` : undefined}
            data-testid="org-phishing-address"
            className={cn(inputClass, invalid ? 'border-red-500' : 'border-input')}
          />
          {invalid && (
            <p id={`${id}-error`} className="text-xs text-red-600 dark:text-red-400" role="alert">
              {t('address_invalid')}
            </p>
          )}
          {postmaster && (
            <p className="text-xs text-amber-700 dark:text-amber-400" data-testid="org-phishing-postmaster">
              {t('postmaster', { address: 'postmaster@' })}
            </p>
          )}
          <InheritNote
            draft={draft}
            own={address.own}
            everyone={address.everyone || tOrg('value_off')}
            onReset={() => draft.clearOrgValue('phishingReport', 'address')}
          />
        </div>
      </SettingItem>

      <SettingItem label={t('format')} description={t('format_description')}>
        <div className="flex w-full flex-col gap-2 sm:w-80" role="radiogroup" aria-label={t('format')}>
          {FORMATS.map((option) => (
            <label
              key={option.value}
              className={cn(
                'flex cursor-pointer items-start gap-2 rounded-md border p-2 text-sm',
                format.value === option.value ? 'border-primary bg-primary/5' : 'border-border',
              )}
            >
              <input
                type="radio"
                name={`${id}-format`}
                value={option.value}
                checked={format.value === option.value}
                onChange={() => draft.setOrgValue('phishingReport', 'format', option.value)}
                className="mt-0.5"
                data-testid={`org-phishing-format-${option.value}`}
              />
              <span className="min-w-0">
                <span className="block font-medium text-foreground">{t(option.label)}</span>
                <span className="block text-xs text-muted-foreground">{t(option.description, FORMAT_TOKENS)}</span>
              </span>
            </label>
          ))}
          <InheritNote
            draft={draft}
            own={format.own}
            everyone={formatName(format.everyone)}
            onReset={() => draft.clearOrgValue('phishingReport', 'format')}
          />
        </div>
      </SettingItem>

      <div className={`mt-3 flex items-start gap-2 ${noteClass}`}>
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <p>
          {t('note')}{' '}
          <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className={docsLinkClass}>
            {t('docs_link')}
          </a>
        </p>
      </div>
    </SettingsSection>
  );
}
