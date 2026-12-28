'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { AlertTriangle } from '@/components/icons';
import { useSecondClickGuard } from '@/components/ui/ask-in-place';
import type { LicenseQuestion, LicenseSummary } from '@/lib/license/types';

/**
 * Whose licence is about to be installed, next to the installed one. The names
 * are whatever the buyer typed, so the text also says that it is another one.
 */
export function LicenseQuestionView({ question, codeUsed, actions, className }: {
  question: LicenseQuestion;
  /** The activation code is spent, whatever the answer. */
  codeUsed?: boolean;
  actions: ReactNode;
  className?: string;
}) {
  const t = useTranslations('admin.license');
  const ref = useRef<HTMLDivElement>(null);
  // The second half of a double click must not answer it.
  useSecondClickGuard(ref, question);
  useEffect(() => { ref.current?.focus(); }, [question]);

  const facts = (license: LicenseSummary, title: string) => (
    <dl className="min-w-0 space-y-1">
      <p className="text-xs font-semibold text-foreground">{title}</p>
      {([
        [t('customer'), license.customer],
        [t('plan'), license.plan.charAt(0).toUpperCase() + license.plan.slice(1)],
        [t('licence_id'), license.id],
        [t('licensed_for'), license.hosts.length ? license.hosts.join(', ') : t('any_address')],
        [t('valid_until'), new Date(license.validUntil).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })],
      ] as const).map(([label, value]) => (
        <div key={label}>
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="text-sm text-foreground wrap-anywhere" dir="auto">{value}</dd>
        </div>
      ))}
    </dl>
  );

  return (
    <div ref={ref} tabIndex={-1} role="group" data-inline-question="" data-testid="license-question" className={className}>
      <p className="text-sm font-medium text-foreground">
        {question.replaces ? t('question_replace') : t('question_first')}
      </p>
      <p className="text-xs text-muted-foreground">{t('question_holder')}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        {facts(question.license, t('new_licence'))}
        {question.current && facts(question.current, t('installed_now'))}
      </div>
      {!question.hostCovered && (
        <p className="flex items-start gap-1.5 text-xs text-foreground">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          {t('host_not_covered')}
        </p>
      )}
      {codeUsed && <p className="text-xs text-muted-foreground">{t('question_code_used')}</p>}
      <div className="flex flex-wrap gap-2">{actions}</div>
    </div>
  );
}
