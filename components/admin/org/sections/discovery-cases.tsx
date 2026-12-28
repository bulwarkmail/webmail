'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { useAskInPlace, type AskInPlaceOptions } from '@/components/ui/ask-in-place';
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
const OPERATION_KEYS: Record<string, string> = {
  create: 'op_create', note: 'op_note', member: 'op_member', custodian: 'op_custodian',
  removeMember: 'op_remove_member', removeCustodian: 'op_remove_custodian', request: 'op_request',
  transfer: 'op_transfer', withdraw: 'op_withdraw', close: 'op_close',
};
/** A preservation request's target type, as stored (user, case, group, domain). */
const SCOPE_KEYS: Record<string, string> = { user: 'scope_user', case: 'scope_case', group: 'scope_group', domain: 'scope_domain' };

export function DiscoveryCases() {
  const t = useTranslations('admin.org.discovery');
  const [listing, setListing] = useState<Listing>();
  const [current, setCurrent] = useState<RecordView>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [scope, setScope] = useState('user');
  const ask = useAskInPlace();
  // A question in the page leaves the rest usable: its answer applies to the case as it is then.
  const latest = useRef(current);
  useEffect(() => { latest.current = current; }, [current]);
  const [revision, setRevision] = useState(0);
  const [after, setAfter] = useState('');
  const loadCasesFailed = t('load_cases_failed');
  useEffect(() => {
    let stale = false;
    apiFetch(endpoint + (after ? '?after=' + after : '')).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      if (!stale) { setListing(data); setError(''); }
    }).catch(cause => { if (!stale) setError(cause.message || loadCasesFailed); });
    return () => { stale = true; };
  }, [revision, after, loadCasesFailed]);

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
        body: JSON.stringify({ ...change, version: latest.current?.version }),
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
      setError(cause instanceof Error ? cause.message : t('load_case_failed'));
    } finally { setBusy(false); }
  }
  const alert = error && <p role="alert">{error} <Button size="sm" type="button" onClick={reset}>{t('reload')}</Button></p>;
  if (!listing?.enabled) return alert || null;
  const item = current?.item;
  const owner = item?.owner === listing.identity.account;
  const editable = !listing.readOnly && !item?.closed;
  const pending = item?.requests.some(r => r.state === 'draft');
  const placeOf = (action: string, value = '') => [item?.id, action, value].join(':');
  async function change(at: string, action: string, value: string, question: Omit<AskInPlaceOptions, 'at'>) {
    if (await ask.confirm({ at, variant: 'destructive', ...question })) await load(item?.id, { action, value });
  }
  const add = (action: 'member' | 'custodian' | 'note') => {
    const title = action === 'member' ? t('member_field') : action === 'custodian' ? t('custodian_field') : t('note_field');
    return <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
      event.preventDefault();
      void load(item?.id, { action, value: new FormData(event.currentTarget).get('value') });
    }}>
      <label className="min-w-0 flex-1">{title}<input required name="value" className={inputClass} maxLength={action === 'note' ? 1000 : 256} /></label>
      <Button type="submit" size="sm" variant="outline">{action === 'member' ? t('add_member') : action === 'custodian' ? t('add_custodian') : t('add_note')}</Button>
    </form>;
  };
  return (
    <details className="rounded-md border border-border p-3 text-sm">
      <summary className="cursor-pointer font-semibold">{t('title')}</summary>
      <p className="my-3 font-medium">{t('preservation')}</p>
      <p className="break-all">{listing.identity.account} · {listing.identity.issuer}</p>
      {alert}
      {busy && <p role="status">{t('loading')}</p>}
      <fieldset disabled={busy} className="mt-3 min-w-0 space-y-3">
        {!item ? <>
          {!listing.readOnly && <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
            event.preventDefault();
            void load(undefined, { action: 'create', title: new FormData(event.currentTarget).get('title') });
          }}>
            <label className="min-w-0 flex-1">{t('case_title')}<input required maxLength={160} name="title" className={inputClass} /></label>
            <Button type="submit">{t('create')}</Button>
          </form>}
          {!listing.rows.length && <p>{t('no_cases')}</p>}
          <ul>{listing.rows.map(row => <li key={row.id}><button type="button" className="break-words py-2 text-start underline"
            onClick={() => load(row.id)}>{row.title} · {row.closed ? t('closed') : t('open')}</button></li>)}</ul>
          {after && <Button variant="outline" type="button" onClick={() => { setListing(undefined); setAfter(''); }}>{t('first_page')}</Button>}
          {listing.next && <Button variant="outline" type="button" onClick={() => { setListing(undefined); setAfter(listing.next!); }}>{t('next_page')}</Button>}
        </> : <div key={current?.version} className="space-y-4 break-words">
          <Button type="button" variant="outline" onClick={reset}>{t('back')}</Button>
          <h3 className="font-semibold">{item.title} · {item.closed ? t('closed') : t('open')}</h3>
          <p>{t('owner')} · {item.owner}</p>
          {(['member', 'custodian'] as const).map(kind => <section key={kind} className="space-y-2">
            <h4 className="font-medium">{kind === 'member' ? t('members') : t('custodians')}</h4>
            {kind === 'member' && <p>{t('members_note')}</p>}
            {(kind === 'member' ? item.members : item.custodians).map(value => <div key={value}>{ask.place(placeOf(kind, value), <div className="flex flex-wrap justify-between gap-2">
              {value}
              {kind === 'member' && editable && owner && <Button type="button" size="sm" variant="outline"
                onClick={() => void change(placeOf(kind, value), 'transfer', value, {
                  title: t('transfer_title'), message: t('transfer_message', { owner: value }), confirmText: t('transfer'),
                })}>{t('transfer')}</Button>}
              {!listing.readOnly && (editable || kind === 'member') && owner && <Button type="button" size="sm" variant="outline"
                onClick={() => void change(placeOf(kind, value), kind === 'member' ? 'removeMember' : 'removeCustodian', value, {
                  title: t('remove_title'), message: t('remove_message', { value }),
                  confirmText: kind === 'member' ? t('remove_member') : t('remove_custodian'),
                })}>{kind === 'member' ? t('remove_member') : t('remove_custodian')}</Button>}
            </div>)}</div>)}
            {editable && owner && add(kind)}
          </section>)}
          <h4 className="font-medium">{t('requests')}</h4>
          {!item.requests.length && <p>{t('no_requests')}</p>}
          {item.requests.map(r => <div key={r.id}>{ask.place(placeOf('request', r.id), <>
            <p>{r.state === 'draft' ? t('draft_only') : t('withdrawn')} · {SCOPE_KEYS[r.scope] ? t(SCOPE_KEYS[r.scope]) : r.scope} {r.target} · {r.from || t('any_start')} - {r.through || t('any_end')}</p>
            {editable && owner && r.state === 'draft' && <Button type="button" variant="outline" size="sm"
              onClick={() => void change(placeOf('request', r.id), 'withdraw', r.id, {
                title: t('withdraw_title'), message: r.target ? t('withdraw_message', { target: r.target }) : t('withdraw_message_all'),
                messageOnly: true, confirmText: t('withdraw_draft'),
              })}>{t('withdraw_draft')}</Button>}
          </>)}</div>)}
          {editable && owner && <form className="grid gap-3 sm:grid-cols-2" onSubmit={event => {
            event.preventDefault();
            void load(item.id, { action: 'request', scope, ...Object.fromEntries(new FormData(event.currentTarget)) });
          }}>
            <label>{t('target_type')}<select className={inputClass} value={scope} onChange={event => setScope(event.target.value)}>
              <option value="user">{t('custodian')}</option><option value="case">{t('all_custodians')}</option>
              <option value="group">{t('group')}</option><option value="domain">{t('domain')}</option>
            </select></label>
            {scope === 'user' && <label>{t('custodian')}<select required name="value" className={inputClass}>
              {item.custodians.map(value => <option key={value}>{value}</option>)}
            </select></label>}
            {(scope === 'group' || scope === 'domain') && <label>{t('target')}<input name="value" maxLength={256} required className={inputClass} /></label>}
            <div>{t('from')}<DateField aria-label={t('from')} name="from" /></div>
            <div>{t('through')}<DateField aria-label={t('through')} name="through" /></div>
            {['user', 'case'].includes(scope) && !item.custodians.length
              ? <p>{t('custodian_first')}</p> : <Button type="submit">{t('save_request')}</Button>}
          </form>}
          <h4 className="font-medium">{t('history')}</h4>
          {editable && add('note')}
          <ol className="max-h-64 divide-y overflow-y-auto" tabIndex={0}>{[...item.history].reverse().map((entry, i) => <li key={i} className="py-2">
            {new Date(entry.time).toLocaleString()} · {entry.actor} · {OPERATION_KEYS[entry.action] ? t(OPERATION_KEYS[entry.action]) : null} · {entry.detail}
          </li>)}</ol>
          {editable && owner && (pending ? <p>{t('withdraw_first')}</p> :
            ask.place(placeOf('close'), <Button variant="outline" type="button" onClick={() => void change(placeOf('close'), 'close', item.title, {
              title: t('close_title'), message: t('close_message'), confirmText: t('close'),
            })}>{t('close')}</Button>))}
        </div>}
      </fieldset>
      {ask.fallback}
    </details>
  );
}
