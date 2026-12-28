'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { SettingsSection } from '@/components/settings/settings-section';
import { Button } from '@/components/ui/button';
import { inputClass } from '@/components/admin/config-items';
import { InheritNote } from '../org-page';
import type { OrgPolicyDraft } from '../use-org-policy-draft';
import { parseDomainList } from '@/lib/admin/organisation-policy';
import { detectors, evaluateProtection, parseRules, type Detector, type ProtectionRule } from '@/lib/org/data-protection';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import { generateUUID } from '@/lib/uuid';

/** Catalog keys of what each action does, as the rule list and the Action field name it. */
const ACTION_KEYS = { inform: 'action_inform', confirm: 'action_confirm', block: 'action_block' } as const satisfies Record<ProtectionRule['action'], string>;

const DETECTOR_KEYS = {
  any: 'detector_any', phrase: 'detector_phrase', iban: 'detector_iban',
  'payment-card': 'detector_payment_card', attachment: 'detector_attachment',
} as const satisfies Record<Detector, string>;
const field = inputClass + ' block w-full min-w-0';

export function DataProtectionSection({ draft }: { draft: OrgPolicyDraft }) {
  const t = useTranslations('admin.org.data_protection');
  const nav = useAdminNavText();
  const actionName = (action: ProtectionRule['action']) => t(ACTION_KEYS[action]);
  const detectorName = (detector: Detector) => t(DETECTOR_KEYS[detector]);
  const { value: rules, own, everyone } = draft.orgValue('dataProtection', 'rules');
  const [detector, setDetector] = useState<Detector>('payment-card');
  const [error, setError] = useState('');
  const [sample, setSample] = useState('');
  const [outside, setOutside] = useState(true);
  const [label, setLabel] = useState('');
  const [domain, setDomain] = useState('example.org');
  const [file, setFile] = useState('');
  const [size, setSize] = useState(0);
  const labels = draft.orgValue('labels', 'list').value;
  const setRules = (next: ProtectionRule[]) => draft.setOrgValue('dataProtection', 'rules', next);
  const matches = evaluateProtection(rules, {
    text: sample, label, recipients: [{ domain: domain.trim().toLowerCase(), external: outside }],
    files: file ? [{ name: file, size }] : [],
  });
  const labelOptions = <><option value="">{t('any_classification')}</option>{labels.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</>;
  return (
    <SettingsSection id="data-protection" title={nav.section('org-security', 'data-protection')} description={t('description')}>
      <InheritNote draft={draft} own={own} everyone={String(everyone.length)} onReset={() => draft.clearOrgValue('dataProtection', 'rules')} />
      <p className="text-sm text-muted-foreground">{t('precedence')}</p>
      <ol className="divide-y">
        {rules.map((rule, index) => (
          <li key={rule.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
            <div className="min-w-0 break-words">
              <strong>{t('rule_title', { detector: detectorName(rule.detector), action: actionName(rule.action) })}</strong>
              <p>{[rule.phrase, rule.extension, rule.minimumBytes && t('min_bytes', { bytes: rule.minimumBytes }),
                rule.externalOnly && t('external_only'), rule.label && (labels.find(l => l.id === rule.label)?.name ?? rule.label),
                rule.exceptDomains.length > 0 && t('except_domains', { domains: rule.exceptDomains.join(', ') })].filter(Boolean).join(' / ')}</p>
              {rule.label && !labels.some(l => l.id === rule.label) && (
                <p role="alert" className="text-destructive">{t('missing_classification')}</p>
              )}
              <p>{rule.message}</p>
            </div>
            <div className="flex gap-2">
              {index > 0 && <Button type="button" size="sm" variant="outline" onClick={() => {
                const next = [...rules];
                [next[index - 1], next[index]] = [next[index], next[index - 1]];
                setRules(next);
              }}>{t('move_up')}</Button>}
              <Button type="button" size="sm" variant="outline" onClick={() => setRules(rules.filter(r => r.id !== rule.id))}>{t('remove')}</Button>
            </div>
          </li>
        ))}
      </ol>
      <details className="py-2 text-sm">
        <summary className="cursor-pointer">{t('add_rule')}</summary>
        <form className="mt-3 grid gap-3 sm:grid-cols-2" onSubmit={event => {
          event.preventDefault();
          const form = event.currentTarget;
          const fields = new FormData(form);
          const exceptions = parseDomainList(String(fields.get('exceptions') ?? ''));
          const parsed = parseRules([{
            id: generateUUID(), detector, action: fields.get('action'), message: fields.get('message'),
            phrase: fields.get('phrase'), label: fields.get('label') || undefined,
            externalOnly: fields.has('external'), exceptDomains: exceptions?.domains ?? [],
            extension: fields.get('extension') || undefined, minimumBytes: Number(fields.get('bytes')),
          }]);
          if (!parsed || exceptions?.rejected.length) {
            setError(t('invalid_rule'));
            return;
          }
          setError('');
          setRules([...rules, ...parsed]);
          form.reset();
          setDetector('payment-card');
        }}>
          <label>{t('condition')}<select className={field} value={detector} onChange={event => setDetector(event.target.value as Detector)}>
            {detectors.map(key => <option key={key} value={key}>{detectorName(key)}</option>)}
          </select></label>
          <label>{t('action')}<select className={field} name="action">
            {(['inform', 'confirm', 'block'] as const).map(action => <option key={action} value={action}>{actionName(action)}</option>)}
          </select></label>
          {detector === 'phrase' && <label>{t('phrase')}<input className={field} name="phrase" required maxLength={200} /></label>}
          {detector === 'attachment' && <>
            <label>{t('extension')}<input className={field} name="extension" placeholder="xlsx" pattern="[A-Za-z0-9]{1,20}" /></label>
            <label>{t('minimum_bytes')}<input type="number" min={0} defaultValue={0} name="bytes" className={field} /></label>
          </>}
          <label>{t('classification')}<select className={field} name="label">{labelOptions}</select></label>
          <label>{t('exclude_domains')}<input className={field} name="exceptions" placeholder="partner.example.org" /></label>
          <label className="sm:col-span-2"><input type="checkbox" name="external" defaultChecked /> {t('external_recipients_only')}</label>
          <label className="sm:col-span-2">{t('sender_message')}<input className={field} name="message" required maxLength={500} /></label>
          {error && <p role="alert">{error}</p>}
          <Button type="submit" size="sm" disabled={rules.length >= 50}>{t('add_to_draft')}</Button>
        </form>
      </details>
      <details className="py-2 text-sm">
        <summary className="cursor-pointer">{t('test_rules')}</summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label>{t('sample_text')}<input className={field} value={sample} onChange={e => setSample(e.target.value)} /></label>
          <label>{t('recipient_domain')}<input className={field} value={domain} onChange={e => setDomain(e.target.value)} /></label>
          <label>{t('sample_file')}<input className={field} value={file} onChange={e => setFile(e.target.value)} /></label>
          <label>{t('file_size')}<input type="number" min={0} className={field} value={size} onChange={e => setSize(Number(e.target.value))} /></label>
          <label>{t('classification')}<select className={field} value={label} onChange={e => setLabel(e.target.value)}>{labelOptions}</select></label>
          <label><input type="checkbox" checked={outside} onChange={e => setOutside(e.target.checked)} /> {t('external_recipient')}</label>
          <div role="status" className="sm:col-span-2">{matches.length ? matches.map(r => <p key={r.id}>{t('match', { action: actionName(r.action), message: r.message })}</p>) : t('no_match')}</div>
        </div>
      </details>
    </SettingsSection>
  );
}
