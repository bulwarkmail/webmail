'use client';

import { useEffect, useState } from 'react';
import type { DelegationReview } from '@/lib/admin/delegation';
import { AccessHours } from './access-hours';
import { describeWindow, validWindow, type AccessWindow } from '@/lib/admin/access-window';
import { DelegationReviewPanel } from './delegation-review';
import { DelegationReport } from './delegation-report';
import { labels } from './delegated-permissions';
import { normalizeUrl } from '@/lib/admin/jmap-servers';
import { generateUUID } from '@/lib/uuid';
import { apiFetch } from '@/lib/browser-navigation';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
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
  id, name: delegatedRoleNames[id], permissions: builtinRoles[id].filter(p => Object.hasOwn(labels, p)),
}));

export function DelegationEditor({ automatic }: { automatic: boolean }) {
  const [access, setAccess] = useState<Access>();
  const [error, setError] = useState('');
  const [pending, setPending] = useState<{ policy: AccessPolicy; message: string }>();
  const [saving, setSaving] = useState(false);
  const [expiry, setExpiry] = useState('');
  const [hours, setHours] = useState<AccessWindow>();
  const [roleId, setRoleId] = useState('auditor');
  const [editing, setEditing] = useState('');
  const [permissions, setPermissions] = useState<Permission[]>(['audit.view']);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let stale = false;
    apiFetch(endpoint).then(async response => {
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (!stale) { setAccess(result); setError(''); }
    }).catch(() => { if (!stale) setError('Could not load delegated access.'); });
    return () => { stale = true; };
  }, [revision]);

  async function save() {
    if (!pending || !access || saving) return;
    setSaving(true);
    setPending(undefined);
    try {
      const response = await apiFetch(endpoint, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ policy: pending.policy, version: access.version }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not save delegated access.');
      setAccess({ ...access, version: result.version, policy: result.policy });
      setError('');
      setExpiry('');
      setHours(undefined);
      setRoleId('auditor');
      setEditing('');
      setPermissions(['audit.view']);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save delegated access.');
    } finally { setSaving(false); }
  }

  if (access && !access.enabled) return null;
  if (!access && error) return <div role="alert">{error} <Button type="button" onClick={() => setRevision(n => n + 1)}>Reload</Button></div>;
  if (!access) return null;
  const { policy } = access;
  const roles = [...presets, ...policy.roles];
  const trusted = new Set(access.servers.map(normalizeUrl));
  const stale = policy.assignments.filter(a => !trusted.has(normalizeUrl(a.issuer)));
  const staleIds = new Set(stale.map(a => a.id));
  const role = roles.find(r => r.id === roleId) ?? presets[0];
  const customRole = policy.roles.find(r => r.id === editing);
  const uses = policy.assignments.filter(a => a.role === editing).length;
  const describe = (keys: readonly Permission[]) => keys.map(k => labels[k]).join(', ');
  return (
    <section className="space-y-3 py-4 text-sm" aria-label="Delegated administration">
      <h3 className="font-semibold">Delegated administration</h3>
      {error && <div role="alert">{error} <Button type="button" onClick={() => setRevision(n => n + 1)}>Reload</Button></div>}
      <p className="text-muted-foreground">These roles cover this entire Bulwark installation. The server identifies who signs in. Existing full administrator rights take precedence. Changes save separately and end all delegated sessions.</p>
      {!automatic && <p>Enable automatic administrator sign-in to use these assignments.</p>}
      {!access.inventory && <p>Session permissions require ADMIN_SESSION_INVENTORY=true on every replica.</p>}
      <DelegationReport key={access.version} canExport />
      <DelegationReviewPanel key={'review-' + access.version} policy={policy} version={access.version}
        history={access.reviews ?? []} readOnly={access.readOnly || saving} refresh={() => setRevision(n => n + 1)} />
      <fieldset disabled={access.readOnly || saving} className="min-w-0 space-y-3">
        {stale.length > 0 && <div role="alert" className="space-y-2">
          <p>Some sign-in servers no longer allow administration. Restore those servers or remove the marked assignments before saving changes.</p>
          <Button type="button" variant="outline" onClick={() => setPending({
            policy: { ...policy, assignments: policy.assignments.filter(a => !staleIds.has(a.id)) },
            message: 'Remove all ' + stale.length + ' assignments from unavailable sign-in servers?',
          })}>Remove marked assignments ({stale.length})</Button>
        </div>}
        {policy.assignments.map(item => (
          <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
            <div className="min-w-0 break-all">
              {staleIds.has(item.id) && <span className="text-destructive">Server unavailable · </span>}
              <strong>{item.principal}</strong> ({item.kind === 'idp' ? 'Provider group' : 'Account'}) / {item.issuer}
              {item.window && <p>{describeWindow(item.window)}</p>}
              <div>{roles.find(r => r.id === item.role)?.name} {item.expires && new Date(item.expires * 1000).toLocaleString()}</div>
            </div>
            <Button type="button" size="sm" variant="outline" onClick={() => setPending({
              policy: { ...policy, assignments: policy.assignments.filter(a => a.id !== item.id) },
              message: 'Remove this assignment for ' + item.principal + ' on ' + item.issuer + '?',
            })}>Remove</Button>
          </div>
        ))}
        {!access.servers.length && <p>Configure a trusted mail server to assign a role.</p>}
        {access.servers.length > 0 && automatic && (
          <form key={access.version} className="grid gap-3 sm:grid-cols-2" onSubmit={event => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const issuer = String(data.get('issuer'));
            const principal = String(data.get('principal')).trim();
            const kind = data.get('kind') === 'idp' ? 'idp' as const : 'account' as const;
            const expires = data.get('expires') ? Math.floor(Date.parse(String(data.get('expires'))) / 1000) : undefined;
            if (!principal || (expires && expires <= Date.now() / 1000)) {
              setError('Enter an account or group and leave expiry empty or choose a future date.');
              return;
            }
            if (hours && !validWindow(hours)) return;
            const grant = { window: hours, id: generateUUID(), role: role.id, issuer, principal, kind, expires, scope: {} };
            setPending({ policy: { ...policy, assignments: [...policy.assignments, grant] },
              message: 'Grant ' + principal + ' on ' + issuer + ' access across this installation? ' + describe(role.permissions) + (hours ? ' / ' + describeWindow(hours) : '') });
          }}>
            <label>Sign-in server<select className={inputClass} name="issuer">{access.servers.map(server => <option key={server}>{server}</option>)}</select></label>
            <label>Assign to<select name="kind" className={inputClass}><option value="account">Mail account</option><option value="idp">Identity provider group</option></select></label>
            <label>Account or group<input className={inputClass} name="principal" required maxLength={256} /></label>
            <div>Expires (local time, optional)<DateTimeField aria-label="Expires (local time, optional)" name="expires" value={expiry} onChange={setExpiry} /></div>
            <AccessHours expiry={expiry} value={hours} change={setHours} />
            <label>Role<select className={inputClass} value={role.id} onChange={event => setRoleId(event.target.value)}>{roles.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
            <div className="self-end"><Button type="submit" size="sm" disabled={!access.inventory && role.permissions.some(p => p.startsWith('sessions.'))}>Assign role</Button></div>
            <p className="sm:col-span-2">{describe(role.permissions)}</p>
          </form>
        )}
        <details>
          <summary className="cursor-pointer">Manage custom roles</summary>
          <label className="block pt-3">Custom role
            <select className={inputClass} value={editing} onChange={event => {
              const chosen = policy.roles.find(r => r.id === event.target.value);
              setEditing(chosen?.id ?? '');
              setPermissions(chosen ? [...chosen.permissions] : ['audit.view']);
            }}>
              <option value="">Create a custom role</option>
              {policy.roles.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </label>
          {customRole && <p className="pt-2 text-muted-foreground" role="status">
            Assignments using this role: {uses}. {uses > 0 && 'Remove those assignments before deleting the role.'}
          </p>}
          <form className="grid gap-2 pt-3" onSubmit={event => {
            event.preventDefault();
            const name = String(new FormData(event.currentTarget).get('name')).trim();
            if (!name || roles.some(r => r.id !== editing && r.name.toLowerCase() === name.toLowerCase())) {
              setError('Choose a unique role name.');
              return;
            }
            if (customRole) {
              const changed = policy.roles.map(r => r.id === editing ? { ...r, name, permissions } : r);
              setPending({ policy: { ...policy, roles: changed },
                message: 'Update ' + customRole.name + ' for ' + uses + ' assignment(s)? New permissions for ' + name + ': ' + describe(permissions) });
              return;
            }
            const custom = { id: 'r-' + generateUUID(), name, permissions };
            setPending({ policy: { ...policy, roles: [...policy.roles, custom] }, message: 'Create ' + name + '? ' + describe(permissions) });
          }}>
            <label>Role name<input key={editing} defaultValue={customRole?.name ?? ''} className={inputClass} required name="name" maxLength={100} /></label>
            <Button type="button" size="sm" variant="outline" onClick={() => setPermissions([...role.permissions])}>Copy permissions from {role.name}</Button>
            {(Object.keys(labels) as Permission[]).map(key => (
              <label key={key} className="flex items-center gap-2">
                <input type="checkbox" checked={permissions.includes(key)} onChange={event => {
                  const view = (key.split('.')[0] + '.view') as Permission;
                  setPermissions(event.target.checked ? [...new Set<Permission>([...permissions, key, view])] :
                    permissions.filter(p => p !== key && !(key === view && p.split('.')[0] === key.split('.')[0])));
                }} />
                {labels[key]}
              </label>
            ))}
            <Button type="submit" size="sm" disabled={!permissions.length}>{customRole ? 'Update role' : 'Create role'}</Button>
            {customRole && <Button type="button" size="sm" variant="outline" disabled={uses > 0}
              onClick={() => setPending({
                policy: { ...policy, roles: policy.roles.filter(r => r.id !== editing) },
                message: 'Delete the custom role ' + customRole.name + '?',
              })}>Delete role</Button>}
          </form>
        </details>
      </fieldset>
      <ConfirmDialog isOpen={!!pending} title="Change delegated access?" message={pending?.message ?? ''}
        confirmText="Save access" onClose={() => setPending(undefined)} onConfirm={save} />
    </section>
  );
}
