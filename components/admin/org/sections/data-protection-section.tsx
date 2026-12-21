'use client';

import { useState } from 'react';
import { SettingsSection } from '@/components/settings/settings-section';
import { Button } from '@/components/ui/button';
import { inputClass } from '@/components/admin/config-items';
import { InheritNote } from '../org-page';
import type { OrgPolicyDraft } from '../use-org-policy-draft';
import { parseDomainList } from '@/lib/admin/organisation-policy';
import { detectors, evaluateProtection, parseRules, type Detector, type ProtectionRule } from '@/lib/org/data-protection';

/** What each action does, as the rule list and the Action field name it. */
const ACTION_NAMES: Record<ProtectionRule['action'], string> = { inform: 'Notify sender', confirm: 'Require confirmation', block: 'Block in Bulwark' };

const names = {
  any: 'Any message', phrase: 'Contains a phrase', iban: 'Possible IBAN',
  'payment-card': 'Possible payment card number', attachment: 'Attachment',
};
const field = inputClass + ' block w-full min-w-0';

export function DataProtectionSection({ draft }: { draft: OrgPolicyDraft }) {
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
  const labelOptions = <><option value="">Any classification</option>{labels.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</>;
  return (
    <SettingsSection id="data-protection" title="Data loss prevention"
      description="These checks run in the Bulwark composer, quick replies and plugin forwards. Other clients and plugins sending raw mail can bypass them. They read the subject, plain text and attachment names and sizes locally. They cannot inspect file contents or enforce delivery rules on the mail server. Users can read the rules.">
      <InheritNote draft={draft} own={own} everyone={String(everyone.length)} onReset={() => draft.clearOrgValue('dataProtection', 'rules')} />
      <p className="text-sm text-muted-foreground">A block takes precedence. The first matching block supplies the message. A scoped list replaces the entire inherited list.</p>
      <ol className="divide-y">
        {rules.map((rule, index) => (
          <li key={rule.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
            <div className="min-w-0 break-words">
              <strong>{names[rule.detector]}: {ACTION_NAMES[rule.action]}</strong>
              <p>{[rule.phrase, rule.extension, rule.minimumBytes && rule.minimumBytes + ' bytes or more',
                rule.externalOnly && 'External only', rule.label && (labels.find(l => l.id === rule.label)?.name ?? rule.label),
                rule.exceptDomains.length > 0 && 'Except ' + rule.exceptDomains.join(', ')].filter(Boolean).join(' / ')}</p>
              {rule.label && !labels.some(l => l.id === rule.label) && (
                <p role="alert" className="text-destructive">This classification is missing. Restore the label or replace the rule.</p>
              )}
              <p>{rule.message}</p>
            </div>
            <div className="flex gap-2">
              {index > 0 && <Button type="button" size="sm" variant="outline" onClick={() => {
                const next = [...rules];
                [next[index - 1], next[index]] = [next[index], next[index - 1]];
                setRules(next);
              }}>Move up</Button>}
              <Button type="button" size="sm" variant="outline" onClick={() => setRules(rules.filter(r => r.id !== rule.id))}>Remove</Button>
            </div>
          </li>
        ))}
      </ol>
      <details className="py-2 text-sm">
        <summary className="cursor-pointer">Add a rule</summary>
        <form className="mt-3 grid gap-3 sm:grid-cols-2" onSubmit={event => {
          event.preventDefault();
          const form = event.currentTarget;
          const fields = new FormData(form);
          const exceptions = parseDomainList(String(fields.get('exceptions') ?? ''));
          const parsed = parseRules([{
            id: crypto.randomUUID(), detector, action: fields.get('action'), message: fields.get('message'),
            phrase: fields.get('phrase'), label: fields.get('label') || undefined,
            externalOnly: fields.has('external'), exceptDomains: exceptions?.domains ?? [],
            extension: fields.get('extension') || undefined, minimumBytes: Number(fields.get('bytes')),
          }]);
          if (!parsed || exceptions?.rejected.length) {
            setError('Check the message, condition and exception domains.');
            return;
          }
          setError('');
          setRules([...rules, ...parsed]);
          form.reset();
          setDetector('payment-card');
        }}>
          <label>Condition<select className={field} value={detector} onChange={event => setDetector(event.target.value as Detector)}>
            {detectors.map(key => <option key={key} value={key}>{names[key]}</option>)}
          </select></label>
          <label>Action<select className={field} name="action">
            {(['inform', 'confirm', 'block'] as const).map(action => <option key={action} value={action}>{ACTION_NAMES[action]}</option>)}
          </select></label>
          {detector === 'phrase' && <label>Phrase (case insensitive)<input className={field} name="phrase" required maxLength={200} /></label>}
          {detector === 'attachment' && <>
            <label>Extension without dot (optional)<input className={field} name="extension" placeholder="xlsx" pattern="[A-Za-z0-9]{1,20}" /></label>
            <label>Minimum bytes<input type="number" min={0} defaultValue={0} name="bytes" className={field} /></label>
          </>}
          <label>Classification<select className={field} name="label">{labelOptions}</select></label>
          <label>Exclude exact recipient domains<input className={field} name="exceptions" placeholder="partner.example.org" /></label>
          <label className="sm:col-span-2"><input type="checkbox" name="external" defaultChecked /> Only for external recipients</label>
          <label className="sm:col-span-2">Explain what the sender should do<input className={field} name="message" required maxLength={500} /></label>
          {error && <p role="alert">{error}</p>}
          <Button type="submit" size="sm" disabled={rules.length >= 50}>Add to draft</Button>
        </form>
      </details>
      <details className="py-2 text-sm">
        <summary className="cursor-pointer">Test draft rules locally</summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label>Sample text<input className={field} value={sample} onChange={e => setSample(e.target.value)} /></label>
          <label>Recipient domain<input className={field} value={domain} onChange={e => setDomain(e.target.value)} /></label>
          <label>Sample file name<input className={field} value={file} onChange={e => setFile(e.target.value)} /></label>
          <label>File size in bytes<input type="number" min={0} className={field} value={size} onChange={e => setSize(Number(e.target.value))} /></label>
          <label>Classification<select className={field} value={label} onChange={e => setLabel(e.target.value)}>{labelOptions}</select></label>
          <label><input type="checkbox" checked={outside} onChange={e => setOutside(e.target.checked)} /> External recipient</label>
          <div role="status" className="sm:col-span-2">{matches.length ? matches.map(r => <p key={r.id}>{ACTION_NAMES[r.action]}: {r.message}</p>) : 'No matching rule'}</div>
        </div>
      </details>
    </SettingsSection>
  );
}
