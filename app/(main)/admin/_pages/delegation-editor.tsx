'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { DelegationReview } from '@/lib/admin/delegation';
import { AccessHours, useScheduleText } from './access-hours';
import { validWindow, type AccessWindow } from '@/lib/admin/access-window';
import { DelegationReviewPanel } from './delegation-review';
import { DelegationReport } from './delegation-report';
import { delegablePermissions, isDelegable, permissionName, roleTitle } from './delegated-permissions';
import { normalizeUrl } from '@/lib/admin/jmap-servers';
import { generateUUID } from '@/lib/uuid';
import { apiFetch } from '@/lib/browser-navigation';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useAskInPlace } from '@/components/ui/ask-in-place';
import { inputClass } from '@/components/admin/config-items';
import { DateTimeField } from '@/components/ui/date-time-field';
import { builtinRoles, delegatedRoleNames, type AccessPolicy, type Permission } from '@/lib/admin/permissions';

interface Access {
  enabled: boolean;
  version: string | null;
  policy: AccessPolicy;
  servers: string[];
  readOnly: boolean;
  inventory: boolean;
  reviews?: DelegationReview[];
}

const endpoint = '/api/admin/v1/delegation';
const presets = (Object.keys(delegatedRoleNames) as Array<keyof typeof delegatedRoleNames>).map(id => ({
  id, permissions: builtinRoles[id].filter(isDelegable),
}));

export function DelegationEditor({ automatic }: { automatic: boolean }) {
  const t = useTranslations('admin.delegation');
  const schedule = useScheduleText();
  const [access, setAccess] = useState<Access>();
  const [error, setError] = useState('');
  const [pending, setPending] = useState<{ policy: AccessPolicy; message: string }>();
  const [saving, setSaving] = useState(false);
  const ask = useAskInPlace();
  // A question in the page leaves the rest usable: its answer applies to the policy as it is then.
  const latest = useRef(access);
  useEffect(() => { latest.current = access; }, [access]);
  const [expiry, setExpiry] = useState('');
  const [hours, setHours] = useState<AccessWindow>();
  const [roleId, setRoleId] = useState('auditor');
  const [editing, setEditing] = useState('');
  const [permissions, setPermissions] = useState<Permission[]>(['audit.view']);
  const [revision, setRevision] = useState(0);
  const loadFailed = t('load_failed');

  useEffect(() => {
    let stale = false;
    apiFetch(endpoint).then(async response => {
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (!stale) { setAccess(result); setError(''); }
    }).catch(() => { if (!stale) setError(loadFailed); });
    return () => { stale = true; };
  }, [revision, loadFailed]);

  /** Asks at `at` and saves what `change` makes of the policy. */
  async function removeAt(at: string, message: string, confirmText: string, change: (policy: AccessPolicy) => AccessPolicy) {
    const ok = await ask.confirm({ at, title: t('confirm_title'), message, messageOnly: true, confirmText, variant: 'destructive' });
    if (ok && latest.current) await save(change(latest.current.policy));
  }

  async function save(policy: AccessPolicy) {
    const access = latest.current;
    if (!access || saving) return;
    setSaving(true);
    setPending(undefined);
    try {
      const response = await apiFetch(endpoint, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ policy, version: access.version }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || t('save_failed'));
      setAccess({ ...access, version: result.version, policy: result.policy });
      setError('');
      setExpiry('');
      setHours(undefined);
      setRoleId('auditor');
      setEditing('');
      setPermissions(['audit.view']);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('save_failed'));
    } finally { setSaving(false); }
  }

  if (access && !access.enabled) return null;
  if (!access && error) return <div role="alert">{error} <Button type="button" onClick={() => setRevision(n => n + 1)}>{t('reload')}</Button></div>;
  if (!access) return null;
  const { policy } = access;
  const presetRoles = presets.map(preset => ({ ...preset, name: roleTitle(t, preset.id, preset.id) }));
  const roles = [...presetRoles, ...policy.roles];
  const trusted = new Set(access.servers.map(normalizeUrl));
  const stale = policy.assignments.filter(a => !trusted.has(normalizeUrl(a.issuer)));
  const staleIds = new Set(stale.map(a => a.id));
  const role = roles.find(r => r.id === roleId) ?? presetRoles[0];
  const customRole = policy.roles.find(r => r.id === editing);
  const uses = policy.assignments.filter(a => a.role === editing).length;
  const describe = (keys: readonly Permission[]) => keys.map(k => permissionName(t, k)).join(', ');
  return (
    <section className="space-y-3 py-4 text-sm" aria-label={t('title')}>
      <h3 className="font-semibold">{t('title')}</h3>
      {error && <div role="alert">{error} <Button type="button" onClick={() => setRevision(n => n + 1)}>{t('reload')}</Button></div>}
      <p className="text-muted-foreground">{t('intro')}</p>
      {!automatic && <p>{t('needs_automatic')}</p>}
      {!access.inventory && <p>{t('needs_inventory', { setting: 'ADMIN_SESSION_INVENTORY=true' })}</p>}
      <DelegationReport key={access.version} canExport />
      <DelegationReviewPanel key={'review-' + access.version} policy={policy} version={access.version}
        history={access.reviews ?? []} readOnly={access.readOnly || saving} refresh={() => setRevision(n => n + 1)} />
      <fieldset disabled={access.readOnly || saving} className="min-w-0 space-y-3">
        {stale.length > 0 && <div role="alert" className="space-y-2">
          <p>{t('stale_notice')}</p>
          {ask.place('stale', <Button type="button" variant="outline" onClick={() => void removeAt(
            'stale', t('stale_remove_question', { count: stale.length }), t('remove'),
            p => ({ ...p, assignments: p.assignments.filter(a => !staleIds.has(a.id)) }),
          )}>{t('stale_remove', { count: stale.length })}</Button>)}
        </div>}
        {policy.assignments.map(item => <div key={item.id}>{ask.place(item.id, (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
            <div className="min-w-0 break-all">
              {staleIds.has(item.id) && <span className="text-destructive">{t('stale_server')} · </span>}
              <strong>{item.principal}</strong> ({t('kind', { kind: item.kind })}) / {item.issuer}
              {item.window && <p>{schedule(item.window)}</p>}
              <div>{roles.find(r => r.id === item.role)?.name} {item.expires && new Date(item.expires * 1000).toLocaleString()}</div>
            </div>
            <Button type="button" size="sm" variant="outline" onClick={() => void removeAt(
              item.id, t('remove_question', { principal: item.principal, issuer: item.issuer }), t('remove'),
              p => ({ ...p, assignments: p.assignments.filter(a => a.id !== item.id) }),
            )}>{t('remove')}</Button>
          </div>
        ))}</div>)}
        {!access.servers.length && <p>{t('needs_server')}</p>}
        {access.servers.length > 0 && automatic && (
          <form key={access.version} className="grid gap-3 sm:grid-cols-2" onSubmit={event => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const issuer = String(data.get('issuer'));
            const principal = String(data.get('principal')).trim();
            const kind = data.get('kind') === 'idp' ? 'idp' as const : 'account' as const;
            const expires = data.get('expires') ? Math.floor(Date.parse(String(data.get('expires'))) / 1000) : undefined;
            if (!principal || (expires && expires <= Date.now() / 1000)) {
              setError(t('invalid_assignment'));
              return;
            }
            if (hours && !validWindow(hours)) return;
            const grant = { window: hours, id: generateUUID(), role: role.id, issuer, principal, kind, expires, scope: {} };
            setPending({ policy: { ...policy, assignments: [...policy.assignments, grant] },
              message: t('grant_question', { principal, issuer }) + ' ' + describe(role.permissions) + (hours ? ' / ' + schedule(hours) : '') });
          }}>
            <label>{t('issuer')}<select className={inputClass} name="issuer">{access.servers.map(server => <option key={server}>{server}</option>)}</select></label>
            <label>{t('assign_to')}<select name="kind" className={inputClass}><option value="account">{t('kind_account')}</option><option value="idp">{t('kind_idp')}</option></select></label>
            <label>{t('principal')}<input className={inputClass} name="principal" required maxLength={256} /></label>
            <div>{t('expires')}<DateTimeField aria-label={t('expires')} name="expires" value={expiry} onChange={setExpiry} /></div>
            <AccessHours expiry={expiry} value={hours} change={setHours} />
            <label>{t('role')}<select className={inputClass} value={role.id} onChange={event => setRoleId(event.target.value)}>{roles.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
            <div className="self-end"><Button type="submit" size="sm" disabled={!access.inventory && role.permissions.some(p => p.startsWith('sessions.'))}>{t('assign')}</Button></div>
            <p className="sm:col-span-2">{describe(role.permissions)}</p>
          </form>
        )}
        <details>
          <summary className="cursor-pointer">{t('custom_roles')}</summary>
          <label className="block pt-3">{t('custom_role')}
            <select className={inputClass} value={editing} onChange={event => {
              const chosen = policy.roles.find(r => r.id === event.target.value);
              setEditing(chosen?.id ?? '');
              setPermissions(chosen ? [...chosen.permissions] : ['audit.view']);
            }}>
              <option value="">{t('custom_new')}</option>
              {policy.roles.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </label>
          {customRole && <p className="pt-2 text-muted-foreground" role="status">
            {t('role_uses', { count: uses })} {uses > 0 && t('role_in_use')}
          </p>}
          <form className="grid gap-2 pt-3" onSubmit={event => {
            event.preventDefault();
            const name = String(new FormData(event.currentTarget).get('name')).trim();
            // The built-in roles' English names are taken too: the server checks against those.
            const taken = [...roles.filter(r => r.id !== editing).map(r => r.name), ...Object.values(delegatedRoleNames)];
            if (!name || taken.some(title => title.toLowerCase() === name.toLowerCase())) {
              setError(t('name_taken'));
              return;
            }
            if (customRole) {
              const changed = policy.roles.map(r => r.id === editing ? { ...r, name, permissions } : r);
              setPending({ policy: { ...policy, roles: changed },
                message: t('update_question', { role: customRole.name, count: uses }) + ' ' + t('update_permissions', { name, permissions: describe(permissions) }) });
              return;
            }
            const custom = { id: 'r-' + generateUUID(), name, permissions };
            setPending({ policy: { ...policy, roles: [...policy.roles, custom] }, message: t('create_question', { name }) + ' ' + describe(permissions) });
          }}>
            <label>{t('role_name')}<input key={editing} defaultValue={customRole?.name ?? ''} className={inputClass} required name="name" maxLength={100} /></label>
            <Button type="button" size="sm" variant="outline" onClick={() => setPermissions([...role.permissions])}>{t('copy_permissions', { role: role.name })}</Button>
            {delegablePermissions.map(key => (
              <label key={key} className="flex items-center gap-2">
                <input type="checkbox" checked={permissions.includes(key)} onChange={event => {
                  const view = (key.split('.')[0] + '.view') as Permission;
                  setPermissions(event.target.checked ? [...new Set<Permission>([...permissions, key, view])] :
                    permissions.filter(p => p !== key && !(key === view && p.split('.')[0] === key.split('.')[0])));
                }} />
                {permissionName(t, key)}
              </label>
            ))}
            <Button type="submit" size="sm" disabled={!permissions.length}>{customRole ? t('update_role') : t('create_role')}</Button>
            {customRole && ask.place('role:' + customRole.id, <Button type="button" size="sm" variant="outline" disabled={uses > 0}
              onClick={() => void removeAt(
                'role:' + customRole.id, t('delete_question', { role: customRole.name }), t('delete_role'),
                p => ({ ...p, roles: p.roles.filter(r => r.id !== customRole.id) }),
              )}>{t('delete_role')}</Button>)}
          </form>
        </details>
      </fieldset>
      {ask.fallback}
      {/* Lists the permissions given: read in a dialog before saving. */}
      <ConfirmDialog isOpen={!!pending} title={t('confirm_title')} message={pending?.message ?? ''}
        confirmText={t('confirm_save')} onClose={() => setPending(undefined)} onConfirm={() => { if (pending) void save(pending.policy); }} />
    </section>
  );
}
