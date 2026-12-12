/** Case records contain administrative metadata only. Preservation requests
 * cannot be activated by updating this document. */
export interface PreservationRequest {
  id: string;
  scope: 'user' | 'group' | 'domain' | 'case';
  target: string;
  from: string;
  through: string;
  state: 'draft' | 'withdrawn';
}

export interface DiscoveryCase {
  id: string;
  title: string;
  issuer: string;
  owner: string;
  members: string[];
  custodians: string[];
  requests: PreservationRequest[];
  closed: boolean;
  history: Array<{ time: string; actor: string; action: string; detail: string }>;
}

const valid = (value: unknown, limit: number): value is string =>
  typeof value === 'string' && value.length <= limit && !!value.trim() && !/[\r\n]/.test(value);
const date = (value: unknown): value is string => value === '' ||
  (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value);

export function createCase(id: string, title: unknown, actor: string, issuer: string, time: string): DiscoveryCase | null {
  if (!valid(title, 160)) return null;
  return { id, title: title.trim(), owner: actor, issuer, members: [], custodians: [], requests: [], closed: false,
    history: [{ time, actor, action: 'create', detail: title.trim() }] };
}

export function visibleCase(c: DiscoveryCase, actor: string, issuer: string) {
  return c.issuer === issuer && (c.owner === actor || c.members.includes(actor));
}

/** Mutate a private copy only after the caller has checked the case boundary. */
export function updateCase(c: DiscoveryCase, actor: string, change: Record<string, unknown>, time: string, requestId: string): DiscoveryCase | null {
  const removing = change.action === 'removeMember';
  if ((c.closed && !removing) || c.history.length >= (removing ? 1100 : 1000) || (actor !== c.owner && !c.members.includes(actor))) return null;
  const { action, value } = change;
  if (action !== 'note' && actor !== c.owner) return null;
  // Reserve space to withdraw every outstanding request and close the record.
  const pending = c.requests.filter(r => r.state === 'draft').length;
  if (!removing && action !== 'withdraw' && action !== 'close' &&
      c.history.length + pending + c.members.length + (action === 'request' || action === 'member' ? 3 : 2) > 1000) return null;
  const next = structuredClone(c);
  let detail = '';
  switch (action) {
    case 'member':
    case 'custodian': {
      if (!valid(value, 256)) return null;
      detail = value.trim();
      const list = action === 'member' ? next.members : next.custodians;
      if (list.includes(detail) || list.length >= 100 || (action === 'member' && detail === c.owner)) return null;
      list.push(detail);
      break;
    }
    case 'removeMember':
    case 'removeCustodian': {
      if (!valid(value, 256)) return null;
      const list = action === 'removeMember' ? next.members : next.custodians;
      if (!list.includes(value)) return null;
      if (action === 'removeCustodian' && c.requests.some(r => r.state === 'draft' &&
          (r.scope === 'case' || (r.scope === 'user' && r.target === value)))) return null;
      list.splice(list.indexOf(value), 1);
      detail = value;
      break;
    }
    case 'transfer':
      if (!valid(value, 256) || !next.members.includes(value)) return null;
      next.members = next.members.filter(name => name !== value);
      next.owner = value;
      detail = value;
      break;
    case 'note':
      if (!valid(value, 1000)) return null;
      detail = value.trim();
      break;
    case 'request': {
      const { scope, from, through } = change;
      if ((scope !== 'case' && scope !== 'domain' && scope !== 'group' && scope !== 'user') ||
          !date(from) || !date(through) || (from && through && through < from) || c.requests.length >= 100) return null;
      const target = scope === 'case' ? '' : valid(value, 256) ? value.trim() : '';
      if (scope === 'case' ? !c.custodians.length : !target) return null;
      if (scope === 'user' && !c.custodians.includes(target)) return null;
      next.requests.push({ id: requestId, scope, target, from, through, state: 'draft' });
      detail = requestId;
      break;
    }
    case 'withdraw': {
      const request = next.requests.find(r => r.id === value && r.state === 'draft');
      if (!request) return null;
      request.state = 'withdrawn';
      detail = request.id;
      break;
    }
    case 'close':
      if (c.requests.some(r => r.state === 'draft')) return null;
      next.closed = true;
      break;
    default: return null;
  }
  next.history.push({ actor, time, action, detail });
  return next;
}
