'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { SettingsSection } from '@/components/settings/settings-section';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import { Button } from '@/components/ui/button';
import { inputClass } from '@/components/admin/config-items';
import { generateUUID } from '@/lib/uuid';
import { sanitizeResources, type CalendarResource } from '@/lib/admin/organisation-policy';
import { InheritNote } from '../org-page';
import type { OrgPolicyDraft } from '../use-org-policy-draft';

export function ResourcesSection({ draft }: { draft: OrgPolicyDraft }) {
  const t = useTranslations('admin.org.resources');
  const tCommon = useTranslations('common');
  const nav = useAdminNavText();
  const { value: list, own, everyone } = draft.orgValue('resources', 'list');
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const current = list.find(r => r.id === selected);
  const save = (resources: CalendarResource[]) => {
    draft.setOrgValue('resources', 'list', resources);
    setSelected('');
    setError('');
  };
  return (
    <SettingsSection id="resources" title={nav.section('org-calendars', 'resources')}
      description={t('description')}>
      <InheritNote draft={draft} own={own} everyone={String(everyone.length)} onReset={() => draft.clearOrgValue('resources', 'list')} />
      <p className="text-sm text-muted-foreground">{t('scope_note')}</p>
      {list.length === 0 && <p className="text-sm">{t('empty')}</p>}
      <ul className="divide-y">
        {list.map(r => <li key={r.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
          <span className="min-w-0 flex-1 break-words">{r.name} · {r.email}</span>
          <Button type="button" size="sm" variant="outline" aria-label={t('edit_named', { name: r.name })} onClick={() => { setSelected(r.id); setError(''); }}>{tCommon('edit')}</Button>
          <Button type="button" size="sm" variant="outline" aria-label={t('remove_named', { name: r.name })} onClick={() => save(list.filter(item => item.id !== r.id))}>{t('remove')}</Button>
        </li>)}
      </ul>
      <form key={current?.id ?? 'new'} className="grid gap-3 text-sm sm:grid-cols-2" onSubmit={event => {
        event.preventDefault();
        const data = Object.fromEntries(new FormData(event.currentTarget));
        const entry = sanitizeResources([{ ...data, capacity: Number(data.capacity), id: current?.id ?? generateUUID() }])?.[0];
        if (!entry || list.some(r => r.id !== current?.id && r.email === entry.email)) {
          setError(t('invalid'));
          return;
        }
        save(current ? list.map(r => r.id === current.id ? entry : r) : [...list, entry]);
        event.currentTarget.reset();
      }}>
        <label>{t('name')}<input name="name" className={inputClass} defaultValue={current?.name} required maxLength={120} /></label>
        <label>{t('email')}<input name="email" type="email" className={inputClass} defaultValue={current?.email} required maxLength={320} /></label>
        <label>{t('kind')}<select name="kind" className={inputClass} defaultValue={current?.kind ?? 'location'}>
          <option value="location">{t('kind_location')}</option><option value="resource">{t('kind_resource')}</option>
        </select></label>
        <label>{t('category')}<input name="category" className={inputClass} defaultValue={current?.category} maxLength={60} /></label>
        <label>{t('location')}<input name="location" className={inputClass} defaultValue={current?.location} maxLength={200} /></label>
        <label>{t('capacity')}<input name="capacity" type="number" min="1" max="100000" className={inputClass} defaultValue={current?.capacity || ''} /></label>
        <label>{t('equipment')}<input name="equipment" className={inputClass} defaultValue={current?.equipment} maxLength={300} /></label>
        <label>{t('accessibility')}<input name="accessibility" className={inputClass} defaultValue={current?.accessibility} maxLength={300} /></label>
        {error && <p role="alert" className="text-destructive sm:col-span-2">{error}</p>}
        <Button type="submit" disabled={!current && list.length >= 500}>{current ? t('update') : t('add')}</Button>
        {current && <Button type="button" variant="outline" onClick={() => { setSelected(''); setError(''); }}>{tCommon('cancel')}</Button>}
      </form>
    </SettingsSection>
  );
}
