import { pointerTokenValue } from '@/lib/jmap/patch-pointer';
import { ACCOUNT_ID, matchesText, nextState, type MethodArgs, type MethodHandler, type MethodResult } from './protocol';
import { emails, mailboxes, recomputeMailboxCounts, type MockEmail } from './mail-data';

const scheduledSubmissions: Array<{ id: string; emailId: string; identityId: string; sendAt: string; undoStatus: 'pending' | 'final' | 'canceled' }> = [];
const emailCreationIds = new Map<string, string>();

let emailStateVersion = 1;
let mailboxStateVersion = 1;
let threadStateVersion = 1;
let submissionStateVersion = 1;

const emailState = () => `mock-email-${emailStateVersion}`;
const mailboxState = () => `mock-mailbox-${mailboxStateVersion}`;
const threadState = () => `mock-thread-${threadStateVersion}`;
const submissionState = () => `mock-submission-${submissionStateVersion}`;

export function getMailCollectionStates(): { Email: string; Mailbox: string; Thread: string } {
  return {
    Email: emailState(),
    Mailbox: mailboxState(),
    Thread: threadState(),
  };
}

const MAX_EMAIL_CHANGE_JOURNAL = 200;
interface EmailChangeEntry {
  fromState: string;
  toState: string;
  created: string[];
  updated: string[];
  destroyed: string[];
}
const emailChangeJournal: EmailChangeEntry[] = [];

function recordEmailMutation(created: string[], updated: string[], destroyed: string[]): { oldState: string; newState: string } {
  const oldState = emailState();
  if (created.length === 0 && updated.length === 0 && destroyed.length === 0) {
    return { oldState, newState: oldState };
  }
  emailStateVersion += 1;
  const newState = emailState();
  if (created.length > 0 || destroyed.length > 0) {
    threadStateVersion += 1;
  }
  mailboxStateVersion += 1;
  emailChangeJournal.push({
    fromState: oldState,
    toState: newState,
    created: [...created],
    updated: [...updated],
    destroyed: [...destroyed],
  });
  if (emailChangeJournal.length > MAX_EMAIL_CHANGE_JOURNAL) {
    emailChangeJournal.shift();
  }
  return { oldState, newState };
}

// ---------------------------------------------------------------------------
// Threads
// ---------------------------------------------------------------------------

function buildThreads() {
  const map = new Map<string, string[]>();
  for (const e of emails) {
    const ids = map.get(e.threadId) || [];
    ids.push(e.id);
    map.set(e.threadId, ids);
  }
  return Array.from(map.entries()).map(([id, emailIds]) => ({ id, emailIds }));
}

function handleMailboxGet(_args: MethodArgs, callId: string): MethodResult {
  recomputeMailboxCounts();
  return ['Mailbox/get', { accountId: ACCOUNT_ID, state: mailboxState(), list: mailboxes, notFound: [] }, callId];
}

function handleMailboxSet(args: MethodArgs, callId: string): MethodResult {
  const oldState = mailboxState();
  const created: Record<string, { id: string }> = {};
  const updated: Record<string, null> = {};
  const destroyed: string[] = [];
  const movedEmailIds: string[] = [];

  /** A folder's id, or that of one created in this call (`#<key>`). */
  const folderIdOf = (id: string) => (id.startsWith('#') ? created[id.slice(1)]?.id ?? id : id);

  const create = args.create as Record<string, Record<string, unknown>> | undefined;
  if (create) {
    for (const [key, data] of Object.entries(create)) {
      const newId = `mb-${Date.now()}-${key}`;
      mailboxes.push({
        id: newId,
        name: (data.name as string) || 'New Folder',
        role: null,
        ...(data.parentId ? { parentId: folderIdOf(data.parentId as string) } : {}),
        sortOrder: mailboxes.length + 1,
        totalEmails: 0,
        unreadEmails: 0,
      });
      created[key] = { id: newId };
    }
  }

  const update = args.update as Record<string, Record<string, unknown>> | undefined;
  if (update) {
    for (const [id, changes] of Object.entries(update)) {
      const mb = mailboxes.find((m) => m.id === id);
      if (mb) {
        if (changes.name !== undefined) mb.name = changes.name as string;
        if (changes.parentId !== undefined) mb.parentId = changes.parentId ? folderIdOf(changes.parentId as string) : null;
        if (changes.sortOrder !== undefined) mb.sortOrder = changes.sortOrder as number;
        updated[id] = null;
      }
    }
  }

  const destroy = args.destroy as string[] | undefined;
  if (destroy) {
    for (const id of destroy) {
      const idx = mailboxes.findIndex((m) => m.id === id);
      if (idx !== -1) {
        mailboxes.splice(idx, 1);
        // Move emails from deleted mailbox to trash
        const trash = mailboxes.find((m) => m.role === 'trash');
        for (const e of emails) {
          if (e.mailboxIds[id]) {
            delete e.mailboxIds[id];
            if (trash) e.mailboxIds[trash.id] = true;
            movedEmailIds.push(e.id);
          }
        }
        destroyed.push(id);
      }
    }
  }

  recomputeMailboxCounts();
  const changedMailboxes = Object.keys(created).length > 0 || Object.keys(updated).length > 0 || destroyed.length > 0;
  if (movedEmailIds.length > 0) {
    recordEmailMutation([], movedEmailIds, []);
  } else if (changedMailboxes) {
    mailboxStateVersion += 1;
  }
  return ['Mailbox/set', { accountId: ACCOUNT_ID, oldState, newState: mailboxState(), created, updated, destroyed, notCreated: null, notUpdated: null, notDestroyed: null }, callId];
}

function handleEmailQuery(args: MethodArgs, callId: string): MethodResult {
  const filter = args.filter as Record<string, unknown> | undefined;
  const limit = (args.limit as number) || 50;
  const position = (args.position as number) || 0;

  let filtered = [...emails];

  // Support both flat filters and operator/conditions compound filters
  const applyFilter = (f: Record<string, unknown>, list: MockEmail[]): MockEmail[] => {
    let result = list;
    if (f.operator && Array.isArray(f.conditions)) {
      const sub = (f.conditions as Record<string, unknown>[]).map(c => applyFilter(c, result));
      if (f.operator === 'AND') {
        result = sub.reduce((acc, s) => acc.filter(e => s.includes(e)));
      } else if (f.operator === 'OR') {
        const ids = new Set(sub.flat().map(e => e.id));
        result = result.filter(e => ids.has(e.id));
      } else if (f.operator === 'NOT') {
        const ids = new Set(sub.flat().map(e => e.id));
        result = result.filter(e => !ids.has(e.id));
      }
      return result;
    }
    if (f.inMailbox) {
      result = result.filter((e) => e.mailboxIds[f.inMailbox as string]);
    }
    if (f.text) {
      const q = f.text as string;
      result = result.filter((e) =>
        matchesText(q, [e.subject, e.preview, ...(e.from ?? []).flatMap((addr) => [addr.name, addr.email])]));
    }
    if (Array.isArray(f.header)) {
      const [name, value] = f.header as [string, string?];
      const field = ({ 'in-reply-to': 'inReplyTo', references: 'references' } as const)[name.toLowerCase()];
      result = field
        ? result.filter((e) => e[field]?.some((id) => value === undefined || id.includes(value)))
        : [];
    }
    if (f.hasKeyword) {
      const kw = f.hasKeyword as string;
      result = result.filter((e) => e.keywords[kw] === true);
    }
    if (f.notKeyword) {
      const kw = f.notKeyword as string;
      result = result.filter((e) => !e.keywords[kw]);
    }
    if (f.from) {
      const q = f.from as string;
      result = result.filter((e) => matchesText(q, (e.from ?? []).flatMap((addr) => [addr.name, addr.email])));
    }
    if (f.to) {
      const q = f.to as string;
      result = result.filter((e) => matchesText(q, (e.to ?? []).flatMap((addr) => [addr.name, addr.email])));
    }
    if (f.subject) {
      const q = f.subject as string;
      result = result.filter((e) => matchesText(q, [e.subject]));
    }
    if (f.hasAttachment === true) {
      result = result.filter((e) => e.hasAttachment);
    } else if (f.hasAttachment === false) {
      result = result.filter((e) => !e.hasAttachment);
    }
    if (f.after) {
      const after = new Date(f.after as string).getTime();
      result = result.filter((e) => new Date(e.receivedAt).getTime() >= after);
    }
    if (f.before) {
      const before = new Date(f.before as string).getTime();
      result = result.filter((e) => new Date(e.receivedAt).getTime() <= before);
    }
    return result;
  };

  if (filter) {
    filtered = applyFilter(filter, filtered);
  }

  // Sort newest first
  filtered.sort((a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime());

  const total = filtered.length;
  const ids = filtered.slice(position, position + limit).map((e) => e.id);

  return ['Email/query', { accountId: ACCOUNT_ID, queryState: nextState(), ids, total, position, canCalculateChanges: false }, callId];
}

function handleEmailGet(args: MethodArgs, callId: string): MethodResult {
  let ids = args.ids as string[] | undefined;
  const properties = args.properties as string[] | undefined;

  // Handle back-references (#ids)
  if (!ids && args['#ids']) {
    // Will be resolved by the caller
    ids = args['#ids'] as string[];
  }

  const list = ids
    ? emails.filter((e) => ids!.includes(e.id))
    : emails;

  // If specific properties requested, filter them
  let result: unknown[] = list;
  if (properties) {
    result = list.map((e) => {
      const filtered: Record<string, unknown> = { id: e.id };
      for (const prop of properties) {
        if (prop in e) {
          filtered[prop] = (e as unknown as Record<string, unknown>)[prop];
        }
      }
      return filtered;
    });
  }

  return ['Email/get', { accountId: ACCOUNT_ID, state: emailState(), list: result, notFound: [] }, callId];
}

function handleEmailSet(args: MethodArgs, callId: string): MethodResult {
  const updated: Record<string, null> = {};
  const created: Record<string, { id: string }> = {};
  const destroyed: string[] = [];
  const updatedIds: string[] = [];
  const createdIds: string[] = [];

  // --- Handle updates (move, keywords, etc.) ---
  const update = args.update as Record<string, Record<string, unknown>> | undefined;
  if (update) {
    for (const [id, changes] of Object.entries(update)) {
      const email = emails.find((e) => e.id === id);
      if (!email) continue;

      // Full mailboxIds replacement (move)
      if (changes.mailboxIds) {
        email.mailboxIds = changes.mailboxIds as Record<string, boolean>;
      }

      // Full keywords replacement (strip false values per JMAP spec: keywords is a set)
      if (changes.keywords !== undefined) {
        const raw = changes.keywords as Record<string, boolean>;
        const cleaned: Record<string, boolean> = {};
        for (const [k, v] of Object.entries(raw)) {
          if (v) cleaned[k] = true;
        }
        email.keywords = cleaned;
      }

      // Patch-style keyword updates: "keywords/$seen", "keywords/$flagged", etc.
      for (const [key, value] of Object.entries(changes)) {
        if (key.startsWith('keywords/')) {
          // The key is a JSON Pointer, so a nested tag arrives escaped
          // (`$label:work~1clients`) and has to be read back to its real name.
          const keyword = pointerTokenValue(key.slice('keywords/'.length));
          if (value) {
            email.keywords[keyword] = true;
          } else {
            delete email.keywords[keyword];
          }
        }
      }

      // Subject / other fields (for drafts)
      if (changes.subject !== undefined) email.subject = changes.subject as string;

      updated[id] = null;
      updatedIds.push(id);
    }
  }

  // --- Handle creates ---
  const create = args.create as Record<string, Record<string, unknown>> | undefined;
  if (create) {
    for (const [key, data] of Object.entries(create)) {
      const newId = `email-new-${Date.now()}-${key}`;
      // Extract preview text from bodyValues using textBody partId
      let previewText = '';
      const textBodyArr = data.textBody as { partId: string }[] | undefined;
      const bodyVals = data.bodyValues as Record<string, { value: string }> | undefined;
      if (Array.isArray(textBodyArr) && textBodyArr[0]?.partId && bodyVals) {
        previewText = bodyVals[textBodyArr[0].partId]?.value || '';
      } else if (typeof data.textBody === 'string') {
        previewText = data.textBody;
      }

      const newEmail: MockEmail = {
        id: newId,
        threadId: `thread-new-${Date.now()}-${key}`,
        mailboxIds: (data.mailboxIds as Record<string, boolean>) || { 'mb-drafts': true },
        keywords: (data.keywords as Record<string, boolean>) || {},
        size: 1000,
        receivedAt: new Date().toISOString(),
        from: (data.from as MockEmail['from']) || [{ name: 'Dev User', email: 'dev@localhost' }],
        to: (data.to as MockEmail['to']) || [],
        cc: (data.cc as MockEmail['cc']) || [],
        subject: typeof data.subject === 'string' ? data.subject : '',
        preview: (previewText || (data.subject as string) || '').slice(0, 120),
        hasAttachment: false,
        textBody: [],
        htmlBody: [],
        bodyValues: {},
      };
      emails.unshift(newEmail);
      emailCreationIds.set(key, newId);
      created[key] = { id: newId };
      createdIds.push(newId);
    }
  }

  // --- Handle destroys (permanent delete) ---
  const destroy = args.destroy as string[] | undefined;
  if (destroy) {
    for (const id of destroy) {
      const idx = emails.findIndex((e) => e.id === id);
      if (idx !== -1) {
        emails.splice(idx, 1);
        destroyed.push(id);
      }
    }
  }

  recomputeMailboxCounts();
  const { oldState, newState } = recordEmailMutation(createdIds, updatedIds, destroyed);
  return ['Email/set', { accountId: ACCOUNT_ID, oldState, newState, created, updated, destroyed, notCreated: null, notUpdated: null, notDestroyed: null }, callId];
}

function handleThreadGet(args: MethodArgs, callId: string): MethodResult {
  const ids = args.ids as string[] | undefined;
  const threads = buildThreads();
  const list = ids ? threads.filter((t) => ids.includes(t.id)) : threads;
  return ['Thread/get', { accountId: ACCOUNT_ID, state: threadState(), list, notFound: [] }, callId];
}

function handleEmailSubmissionSet(args: MethodArgs, callId: string): MethodResult {
  const oldState = submissionState();
  const created: Record<string, { id: string; sendAt?: string }> = {};
  const updated: Record<string, null> = {};
  const create = args.create as Record<string, { emailId?: string; identityId?: string; envelope?: { mailFrom?: { parameters?: { HOLDFOR?: string; HOLDUNTIL?: string } } } }> | undefined;
  if (create) {
    for (const [key, value] of Object.entries(create)) {
      const id = `submission-${Date.now()}-${key}`;
      const holdFor = value.envelope?.mailFrom?.parameters?.HOLDFOR;
      const holdUntil = value.envelope?.mailFrom?.parameters?.HOLDUNTIL;
      const holdForSeconds = holdFor ? Number(holdFor) : Number.NaN;
      const holdUntilTime = Number.isFinite(holdForSeconds) && holdForSeconds > 0
        ? Date.now() + holdForSeconds * 1000
        : holdUntil ? new Date(holdUntil).getTime() : Number.NaN;
      const delayedUntil = Number.isFinite(holdUntilTime) ? new Date(holdUntilTime).toISOString() : undefined;
      created[key] = { id, ...(delayedUntil ? { sendAt: delayedUntil } : {}) };
      if (delayedUntil && value.emailId && value.identityId) {
        const emailId = value.emailId.startsWith('#') ? emailCreationIds.get(value.emailId.slice(1)) || value.emailId : value.emailId;
        scheduledSubmissions.push({ id, emailId, identityId: value.identityId, sendAt: delayedUntil, undoStatus: 'pending' });
      }
    }
  }
  const update = args.update as Record<string, { undoStatus?: 'pending' | 'final' | 'canceled' }> | undefined;
  if (update) {
    for (const [id, patch] of Object.entries(update)) {
      const submission = scheduledSubmissions.find(s => s.id === id);
      if (submission && patch.undoStatus) {
        submission.undoStatus = patch.undoStatus;
        updated[id] = null;
      }
    }
  }
  // Like Stalwart, destroying removes only the record. Immediate sends are
  // never recorded here, so their ids come back notFound, as they would once
  // another client had pruned them.
  const destroyed: string[] = [];
  const notDestroyed: Record<string, { type: string }> = {};
  for (const id of (args.destroy as string[] | undefined) ?? []) {
    const index = scheduledSubmissions.findIndex(s => s.id === id);
    if (index === -1) {
      notDestroyed[id] = { type: 'notFound' };
    } else {
      scheduledSubmissions.splice(index, 1);
      destroyed.push(id);
    }
  }
  if (Object.keys(created).length > 0 || Object.keys(updated).length > 0 || destroyed.length > 0) {
    submissionStateVersion += 1;
  }
  return ['EmailSubmission/set', {
    accountId: ACCOUNT_ID,
    oldState,
    newState: submissionState(),
    created,
    updated,
    destroyed,
    notCreated: null,
    notUpdated: null,
    notDestroyed: Object.keys(notDestroyed).length > 0 ? notDestroyed : null,
  }, callId];
}

function handleEmailSubmissionQuery(args: MethodArgs, callId: string): MethodResult {
  const position = Number(args.position || 0);
  const limit = Number(args.limit || 50);
  const submissions = [...scheduledSubmissions].sort((a, b) => new Date(a.sendAt).getTime() - new Date(b.sendAt).getTime());
  return ['EmailSubmission/query', { accountId: ACCOUNT_ID, queryState: nextState(), ids: submissions.slice(position, position + limit).map(s => s.id), total: submissions.length, position, canCalculateChanges: false }, callId];
}

function handleEmailSubmissionGet(args: MethodArgs, callId: string): MethodResult {
  const ids = args.ids as string[] | undefined;
  const list = ids ? scheduledSubmissions.filter(s => ids.includes(s.id)) : scheduledSubmissions;
  return ['EmailSubmission/get', { accountId: ACCOUNT_ID, state: submissionState(), list, notFound: [] }, callId];
}

function handleEmailChanges(args: MethodArgs, callId: string): MethodResult {
  const sinceState = typeof args.sinceState === 'string' ? args.sinceState : undefined;
  const maxChanges = typeof args.maxChanges === 'number' && args.maxChanges > 0 ? args.maxChanges : Infinity;
  const current = emailState();
  if (!sinceState || sinceState === current) {
    return ['Email/changes', { accountId: ACCOUNT_ID, oldState: sinceState ?? current, newState: current, hasMoreChanges: false, created: [], updated: [], destroyed: [] }, callId];
  }
  const startIdx = emailChangeJournal.findIndex((entry) => entry.fromState === sinceState);
  if (startIdx === -1) {
    return ['Email/changes', { accountId: ACCOUNT_ID, oldState: sinceState, newState: current, hasMoreChanges: false, created: [], updated: [], destroyed: [] }, callId];
  }
  const createdSet = new Set<string>();
  const updatedSet = new Set<string>();
  const destroyedSet = new Set<string>();
  let reachedState = sinceState;
  let hasMoreChanges = false;
  for (let i = startIdx; i < emailChangeJournal.length; i++) {
    const entry = emailChangeJournal[i];
    const nextCount = createdSet.size + updatedSet.size + destroyedSet.size + entry.created.length + entry.updated.length + entry.destroyed.length;
    if (i > startIdx && nextCount > maxChanges) {
      hasMoreChanges = true;
      break;
    }
    for (const id of entry.created) {
      destroyedSet.delete(id);
      createdSet.add(id);
    }
    for (const id of entry.updated) {
      if (!createdSet.has(id) && !destroyedSet.has(id)) updatedSet.add(id);
    }
    for (const id of entry.destroyed) {
      updatedSet.delete(id);
      if (!createdSet.delete(id)) destroyedSet.add(id);
    }
    reachedState = entry.toState;
  }
  return ['Email/changes', {
    accountId: ACCOUNT_ID,
    oldState: sinceState,
    newState: reachedState,
    hasMoreChanges,
    created: [...createdSet],
    updated: [...updatedSet],
    destroyed: [...destroyedSet],
  }, callId];
}

export const mailMethods: Record<string, MethodHandler> = {
  'Mailbox/get': handleMailboxGet,
  'Mailbox/set': handleMailboxSet,
  'Email/query': handleEmailQuery,
  'Email/get': handleEmailGet,
  'Email/set': handleEmailSet,
  'Email/changes': handleEmailChanges,
  'Thread/get': handleThreadGet,
  'EmailSubmission/set': handleEmailSubmissionSet,
  'EmailSubmission/query': handleEmailSubmissionQuery,
  'EmailSubmission/get': handleEmailSubmissionGet,
};