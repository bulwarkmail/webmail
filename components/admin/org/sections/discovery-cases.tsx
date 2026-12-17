'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { inputClass } from '@/components/admin/config-items';
import { DateField } from '@/components/ui/date-field';
import { apiFetch } from '@/lib/browser-navigation';
import type { DiscoveryCase } from '@/lib/admin/discovery-case';

interface Listing {
  enabled: boolean;
  identity: { issuer: string; account: string };
  readOnly: boolean;
  rows: Pick<DiscoveryCase, 'id' | 'title' | 'closed'>[];
  next: string | null;
}

type RecordView = { item: DiscoveryCase; version: string };
const endpoint = '/api/admin/v1/cases';
const operationNames: Record<string, string> = {
  create: 'Opened case', note: 'Added note', member: 'Added member', custodian: 'Added custodian',
  removeMember: 'Removed member', removeCustodian: 'Removed custodian', request: 'Drafted request',
  transfer: 'Transferred ownership', withdraw: 'Withdrew draft', close: 'Closed case',
};

export function DiscoveryCases() {
  const [listing, setListing] = useState<Listing>();
  const [current, setCurrent] = useState<RecordView>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [scope, setScope] = useState('user');
  const [confirmation, setConfirmation] = useState<{ action: string; value: string }>();
  const [revision, setRevision] = useState(0);
  const [after, setAfter] = useState('');
  useEffect(() => {
    let stale = false;
    apiFetch(endpoint + (after ? '?after=' + after : '')).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      if (!stale) { setListing(data); setError(''); }
    }).catch(cause => { if (!stale) setError(cause.message || 'Could not load cases.'); });
    return () => { stale = true; };
  }, [revision, after]);

  const reset = () => {
    setCurrent(undefined);
    setListing(undefined);
    setRevision(n => n + 1);
    setError('');
  };
  async function load(id?: string, change?: object) {
    setBusy(true);
    setError('');
    try {
      const response = await apiFetch(endpoint + (id ? '?id=' + id : ''), change ? {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...change, version: current?.version }),
      } : {});
      const data = await response.json();
      if (!response.ok) {
        if (response.status === 403 || response.status === 404) setCurrent(undefined);
        throw new Error(data.error);
      }
      if (data.item.owner !== listing?.identity.account && !data.item.members.includes(listing?.identity.account)) {
        reset();
        return;
      }
      setCurrent(data);
      setScope('user');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load case.');
    } finally { setBusy(false); }
  }
  const alert = error && <p role="alert">{error} <Button size="sm" type="button" onClick={reset}>Reload cases</Button></p>;
  if (!listing?.enabled) return alert || null;
  const item = current?.item;
  const owner = item?.owner === listing.identity.account;
  const editable = !listing.readOnly && !item?.closed;
  const pending = item?.requests.some(r => r.state === 'draft');
  const add = (action: 'member' | 'custodian' | 'note') => {
    const title = action === 'member' ? 'Member username' : action === 'custodian' ? 'Custodian address' : 'Case note';
    return <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
      event.preventDefault();
      void load(item?.id, { action, value: new FormData(event.currentTarget).get('value') });
    }}>
      <label className="min-w-0 flex-1">{title}<input required name="value" className={inputClass} maxLength={action === 'note' ? 1000 : 256} /></label>
      <Button type="submit" size="sm" variant="outline">Add {action}</Button>
    </form>;
  };
  return (
    <details className="rounded-md border border-border p-3 text-sm">
      <summary className="cursor-pointer font-semibold">Discovery cases</summary>
      <p className="my-3 font-medium">Preservation unavailable. These records do not place a legal hold, stop deletion or search mailboxes. Arrange preservation separately with the archive operator.</p>
      <p className="break-all">{listing.identity.account} · {listing.identity.issuer}</p>
      {alert}
      {busy && <p role="status">Loading case…</p>}
      <fieldset disabled={busy} className="mt-3 min-w-0 space-y-3">
        {!item ? <>
          {!listing.readOnly && <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
            event.preventDefault();
            void load(undefined, { action: 'create', title: new FormData(event.currentTarget).get('title') });
          }}>
            <label className="min-w-0 flex-1">Case title<input required maxLength={160} name="title" className={inputClass} /></label>
            <Button type="submit">Create case</Button>
          </form>}
          {!listing.rows.length && <p>No cases are visible to this account.</p>}
          <ul>{listing.rows.map(row => <li key={row.id}><button type="button" className="break-words py-2 text-start underline"
            onClick={() => load(row.id)}>{row.title} · {row.closed ? 'Closed' : 'Open'}</button></li>)}</ul>
          {after && <Button variant="outline" type="button" onClick={() => { setListing(undefined); setAfter(''); }}>First page</Button>}
          {listing.next && <Button variant="outline" type="button" onClick={() => { setListing(undefined); setAfter(listing.next!); }}>Next page</Button>}
        </> : <div key={current?.version} className="space-y-4 break-words">
          <Button type="button" variant="outline" onClick={reset}>Back to cases</Button>
          <h3 className="font-semibold">{item.title} · {item.closed ? 'Closed' : 'Open'}</h3>
          <p>Owner · {item.owner}</p>
          {(['member', 'custodian'] as const).map(kind => <section key={kind} className="space-y-2">
            <h4 className="font-medium">{kind === 'member' ? 'Members' : 'Custodians'}</h4>
            {kind === 'member' && <p>Members need a full administrator sign-in on this server. They can read this case and add notes.</p>}
            {(kind === 'member' ? item.members : item.custodians).map(value => <div key={value} className="flex flex-wrap justify-between gap-2">
              {value}
              {kind === 'member' && editable && owner && <Button type="button" size="sm" variant="outline"
                onClick={() => setConfirmation({ action: 'transfer', value })}>Transfer ownership</Button>}
              {!listing.readOnly && (editable || kind === 'member') && owner && <Button type="button" size="sm" variant="outline"
                onClick={() => setConfirmation({ action: kind === 'member' ? 'removeMember' : 'removeCustodian', value })}>Remove {kind}</Button>}
            </div>)}
            {editable && owner && add(kind)}
          </section>)}
          <h4 className="font-medium">Preservation requests</h4>
          {!item.requests.length && <p>No requests drafted.</p>}
          {item.requests.map(r => <div key={r.id}>
            <p>{r.state === 'draft' ? 'Draft only' : 'Withdrawn'} · {r.scope} {r.target} · {r.from || 'Any start'} – {r.through || 'Any end'}</p>
            {editable && owner && r.state === 'draft' && <Button type="button" variant="outline" size="sm"
              onClick={() => setConfirmation({ action: 'withdraw', value: r.id })}>Withdraw draft</Button>}
          </div>)}
          {editable && owner && <form className="grid gap-3 sm:grid-cols-2" onSubmit={event => {
            event.preventDefault();
            void load(item.id, { action: 'request', scope, ...Object.fromEntries(new FormData(event.currentTarget)) });
          }}>
            <label>Target type<select className={inputClass} value={scope} onChange={event => setScope(event.target.value)}>
              <option value="user">Custodian</option><option value="case">All case custodians</option>
              <option value="group">Group</option><option value="domain">Domain</option>
            </select></label>
            {scope === 'user' && <label>Custodian<select required name="value" className={inputClass}>
              {item.custodians.map(value => <option key={value}>{value}</option>)}
            </select></label>}
            {(scope === 'group' || scope === 'domain') && <label>Target<input name="value" maxLength={256} required className={inputClass} /></label>}
            <div>From<DateField aria-label="From" name="from" /></div>
            <div>Through<DateField aria-label="Through" name="through" /></div>
            {['user', 'case'].includes(scope) && !item.custodians.length
              ? <p>Add a custodian before drafting this request.</p> : <Button type="submit">Save request draft</Button>}
          </form>}
          <h4 className="font-medium">Case history</h4>
          {editable && add('note')}
          <ol className="max-h-64 divide-y overflow-y-auto" tabIndex={0}>{[...item.history].reverse().map((entry, i) => <li key={i} className="py-2">
            {new Date(entry.time).toLocaleString()} · {entry.actor} · {operationNames[entry.action]} · {entry.detail}
          </li>)}</ol>
          {editable && owner && (pending ? <p>Withdraw open drafts before closing this case.</p> :
            <Button variant="outline" type="button" onClick={() => setConfirmation({ action: 'close', value: item.title })}>Close case</Button>)}
        </div>}
      </fieldset>
      <ConfirmDialog isOpen={!!confirmation} title={confirmation?.action === 'close' ? 'Close case?' :
        confirmation?.action === 'transfer' ? 'Transfer ownership and leave this case?' :
        confirmation?.action === 'withdraw' ? 'Withdraw request draft?' : 'Remove from case?'}
        message={confirmation?.action === 'close' ? 'After closure you can only remove members. Continue?' :
          confirmation?.action === 'transfer' ? 'You will lose access. The new owner will be ' + confirmation.value :
          confirmation?.action === 'withdraw' ? 'Withdraw this draft for ' + (item?.requests.find(r => r.id === confirmation.value)?.target || 'all custodians') + '? External holds are unaffected.' :
          'Confirm this change to the case record. It does not change any server-side hold. ' + (confirmation?.value ?? '')}
        onClose={() => setConfirmation(undefined)} onConfirm={() => { if (confirmation) void load(item?.id, confirmation); }} />
    </details>
  );
}
