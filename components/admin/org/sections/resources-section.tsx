'use client';

import { useState } from 'react';
import { SettingsSection } from '@/components/settings/settings-section';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import { Button } from '@/components/ui/button';
import { inputClass } from '@/components/admin/config-items';
import { generateUUID } from '@/lib/utils';
import { sanitizeResources, type CalendarResource } from '@/lib/admin/organisation-policy';
import { InheritNote } from '../org-page';
import type { OrgPolicyDraft } from '../use-org-policy-draft';

export function ResourcesSection({ draft }: { draft: OrgPolicyDraft }) {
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
      description="List existing invitation addresses in the event editor. This directory does not create mailboxes or reserve resources. Configure acceptance and conflict handling on the calendar server. Only list information suitable for everyone who can read the policy file.">
      <InheritNote draft={draft} own={own} everyone={String(everyone.length)} onReset={() => draft.clearOrgValue('resources', 'list')} />
      <p className="text-sm text-muted-foreground">A scoped list replaces the inherited directory. Changes take effect when you save the policy.</p>
      {list.length === 0 && <p className="text-sm">The resource finder is hidden while this list is empty.</p>}
      <ul className="divide-y">
        {list.map(r => <li key={r.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
          <span className="min-w-0 flex-1 break-words">{r.name} · {r.email}</span>
          <Button type="button" size="sm" variant="outline" aria-label={'Edit ' + r.name} onClick={() => { setSelected(r.id); setError(''); }}>Edit</Button>
          <Button type="button" size="sm" variant="outline" aria-label={'Remove ' + r.name} onClick={() => save(list.filter(item => item.id !== r.id))}>Remove</Button>
        </li>)}
      </ul>
      <form key={current?.id ?? 'new'} className="grid gap-3 text-sm sm:grid-cols-2" onSubmit={event => {
        event.preventDefault();
        const data = Object.fromEntries(new FormData(event.currentTarget));
        const entry = sanitizeResources([{ ...data, capacity: Number(data.capacity), id: current?.id ?? generateUUID() }])?.[0];
        if (!entry || list.some(r => r.id !== current?.id && r.email === entry.email)) {
          setError('Enter a name and a valid invitation address that is not already listed.');
          return;
        }
        save(current ? list.map(r => r.id === current.id ? entry : r) : [...list, entry]);
        event.currentTarget.reset();
      }}>
        <label>Name<input name="name" className={inputClass} defaultValue={current?.name} required maxLength={120} /></label>
        <label>Invitation address<input name="email" type="email" className={inputClass} defaultValue={current?.email} required maxLength={320} /></label>
        <label>Participant type<select name="kind" className={inputClass} defaultValue={current?.kind ?? 'location'}>
          <option value="location">Room or location</option><option value="resource">Equipment or other resource</option>
        </select></label>
        <label>Category<input name="category" className={inputClass} defaultValue={current?.category} maxLength={60} /></label>
        <label>Building, floor and location<input name="location" className={inputClass} defaultValue={current?.location} maxLength={200} /></label>
        <label>Capacity<input name="capacity" type="number" min="1" max="100000" className={inputClass} defaultValue={current?.capacity || ''} /></label>
        <label>Equipment<input name="equipment" className={inputClass} defaultValue={current?.equipment} maxLength={300} /></label>
        <label>Accessibility<input name="accessibility" className={inputClass} defaultValue={current?.accessibility} maxLength={300} /></label>
        {error && <p role="alert" className="text-destructive sm:col-span-2">{error}</p>}
        <Button type="submit" disabled={!current && list.length >= 500}>{current ? 'Update resource' : 'Add resource'}</Button>
        {current && <Button type="button" variant="outline" onClick={() => { setSelected(''); setError(''); }}>Cancel</Button>}
      </form>
    </SettingsSection>
  );
}
