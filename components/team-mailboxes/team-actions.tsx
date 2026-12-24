'use client';

/**
 * Assign to me, Assign to…, Unassign, Mark done and Reopen for a message of
 * a team mailbox: one list of entries every surface shows (reader toolbar,
 * the ⋮ menu, the row's right-click / long-press menu, hover buttons), each
 * only where it applies, and only where the message's folder lets the user
 * change it. Every change ends in a toast with Undo, or in "Couldn't change
 * the message. Try again."
 */

import { useEffect, useMemo, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { create } from 'zustand';
import type { Email } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { Check, CheckCircle, RotateCcw, UserCheck, UserMinus, UserPlus, X } from '@/components/icons';
import { Avatar } from '@/components/ui/avatar';
import { useTeamPeople } from '@/hooks/use-team-people';
import { useQuietState } from '@/hooks/use-quiet-state';
import { useIsPhoneViewport } from '@/components/ui/anchored-popover';
import { shortName } from '@/lib/team-mailboxes/names';
import { cn } from '@/lib/cn';
import { toast } from '@/stores/toast-store';
import { toastWithUndo } from '@/lib/email-action-toast';
import { emailKeyFor } from '@/lib/thread-utils';
import { assignedTo, assigneesOf, isDone } from '@/lib/team-mailboxes/keywords';
import type { TeamRef } from '@/lib/team-mailboxes/team';
import type { Person } from '@/lib/team-mailboxes/names';
import {
  assign,
  assignToMe,
  markDone,
  reopen,
  setAssignees,
  unassign,
  unassignPerson,
  type AssignableEmail,
  type AssignmentResult,
} from '@/stores/team-mailbox-store';
import type { MessageActionEntry } from '@/components/email/message-actions';
import { AssignDialog, type AssignablePerson } from './assign-dialog';
import { AssignPopover, type PopoverAnchorRect } from './assign-popover';
import { useTeamOf, type TeamContext } from './use-team';
import { useEmailStoreApi } from '@/hooks/use-email-store-api';
import type { StoreGet } from '@/stores/email/types';

type ActionEmail = Pick<Email, 'id' | 'threadId' | 'messageId' | 'subject' | 'keywords' | 'mailboxIds' | 'sourceClientAccountId' | 'sourceAccountId'>;

export const TEAM_ACTION_KEYS = {
  assignMe: 'extra:team_assign_me',
  assignTo: 'extra:team_assign_to',
  unassign: 'extra:team_unassign',
  done: 'extra:team_done',
  reopen: 'extra:team_reopen',
} as const;

/** The one Assign to… dialog, opened from any surface. */
interface AssignRequest {
  context: TeamContext;
  email: ActionEmail;
}
const useAssignRequest = create<{ request: AssignRequest | null }>()(() => ({ request: null }));

/**
 * Whether the user may change the message's keywords: not in an account
 * shared read-only, and not where its folder says no.
 */
function maySetKeywords(get: StoreGet, email: ActionEmail, accountId: string, client: TeamContext['client']): boolean {
  if (client.getAccountInfo?.(accountId)?.isReadOnly === true) return false;
  const ids = Object.keys(email.mailboxIds ?? {}).filter((id) => email.mailboxIds[id]);
  const mailboxes = get().mailboxes;
  const folders = mailboxes.filter((m) => m.accountId === accountId && (ids.includes(m.originalId ?? m.id) || ids.includes(m.id)));
  return folders.length === 0 || folders.some((m) => m.myRights?.maySetKeywords !== false);
}

function asAssignable(email: ActionEmail): AssignableEmail {
  const messageId = email.messageId as unknown;
  return {
    id: email.id,
    messageId: Array.isArray(messageId) ? messageId : typeof messageId === 'string' ? [messageId] : null,
    threadId: email.threadId,
    subject: email.subject,
    keywords: email.keywords,
  };
}

function applyRow(get: StoreGet, context: TeamContext, email: ActionEmail, keywords: Record<string, boolean>): void {
  get().setEmailKeywordsLocal(email.id, keywords, emailKeyFor(email), {
    clientAccountId: context.ref.loginId, accountId: context.ref.accountId,
  });
}

/** Runs one change and tells the user; Undo puts the message back as it was. */
export async function run(
  get: StoreGet, context: TeamContext,
  email: ActionEmail,
  change: () => Promise<AssignmentResult>,
  texts: { done: (r: AssignmentResult) => string; failed: string; undo: string },
): Promise<AssignmentResult | null> {
  let result: AssignmentResult;
  try {
    result = await change();
  } catch {
    toast.error(texts.failed);
    return null;
  }
  if (!result.changed) return result;
  applyRow(get, context, email, result.keywords as Record<string, boolean>);
  const before = { ...(email.keywords ?? {}) };
  toastWithUndo(texts.done(result), {
    label: texts.undo,
    onClick: () => {
      void result.undo()
        .then(() => applyRow(get, context, email, before))
        .catch(() => toast.error(texts.failed));
    },
  });
  return result;
}

/**
 * After a note that @ mentions people: the message is assigned to them too
 * (the others keep it), with the usual toast and Undo. Nothing where the
 * user may not change the message or everyone mentioned has it already.
 */
export function assignMentioned(
  get: StoreGet, context: TeamContext,
  email: ActionEmail,
  ids: readonly string[],
  people: Readonly<Record<string, Person>>,
  texts: { done: (r: AssignmentResult) => string; failed: string; undo: string },
): Promise<void> {
  if (!maySetKeywords(get, email, context.ref.accountId, context.client)) return Promise.resolve();
  const current = assigneesOf(email.keywords);
  const missing = [...new Set(ids.map((id) => id.toLowerCase()))].filter((id) => !current.includes(id));
  if (missing.length === 0) return Promise.resolve();
  return run(get, context, email, () => setAssignees(context.ref.key, asAssignable(email), [...current, ...missing], people), texts).then(() => undefined);
}

export function useTexts() {
  const t = useTranslations('team_assign');
  const tTeam = useTranslations('team_mailboxes');
  return useMemo(() => ({
    t,
    failed: t('change_failed'),
    undo: tTeam('undo'),
    doneText: (r: AssignmentResult) => {
      if (r.kind === 'assigned' && (r.added?.length ?? 0) > 1) {
        const names = r.added!.map((p) => (p.me ? t('you') : p.name)).filter(Boolean);
        return names.length === r.added!.length ? t('assigned_to', { name: names.join(', ') }) : t('assignees_changed');
      }
      if (r.kind === 'assigned') return r.assignee?.me ? t('assigned_to_you') : r.assignee?.name ? t('assigned_to', { name: r.assignee.name }) : t('assigned_unknown');
      if (r.kind === 'unassigned' && r.removed && !r.removed.me && r.removed.name) return t('unassigned_person', { name: r.removed.name });
      if (r.kind === 'unassigned') return t('no_longer_assigned');
      if (r.kind === 'done') return t('marked_done');
      return t('reopened');
    },
  }), [t, tTeam]);
}

/**
 * The entries for this message; empty outside a team mailbox with the
 * feature on, and where the folder doesn't let the user change messages.
 */
export function useTeamActions(email: ActionEmail | null | undefined): MessageActionEntry[] {
  const emailStore = useEmailStoreApi();
  const context = useTeamOf(email ?? null);
  const texts = useTexts();
  return useMemo(() => {
    if (!context || !email || !maySetKeywords(emailStore.getState, email, context.ref.accountId, context.client)) return [];
    const selfId = context.client.getAccountId().toLowerCase();
    const keywords = email.keywords ?? {};
    const mine = assignedTo(keywords, selfId);
    const assigned = assigneesOf(keywords).length > 0;
    const done = isDone(keywords);
    const target = asAssignable(email);
    const go = (change: () => Promise<AssignmentResult>) => () => {
      void run(emailStore.getState, context, email, change, { done: texts.doneText, failed: texts.failed, undo: texts.undo });
    };
    const entries: MessageActionEntry[] = [];
    if (!mine) entries.push({ kind: 'item', key: TEAM_ACTION_KEYS.assignMe, icon: UserCheck, label: texts.t('assign_to_me'), run: go(() => assignToMe(context.ref.key, target)), testId: 'team-assign-me' });
    entries.push({ kind: 'item', key: TEAM_ACTION_KEYS.assignTo, icon: UserPlus, label: texts.t('assign_to'), run: () => useAssignRequest.setState({ request: { context, email } }), testId: 'team-assign-to' });
    // Several people can have it: Unassign me leaves the others on it.
    if (mine) entries.push({ kind: 'item', key: TEAM_ACTION_KEYS.unassign, icon: UserMinus, label: texts.t('unassign_me'), run: go(() => unassignPerson(context.ref.key, target, selfId)), testId: 'team-unassign' });
    else if (assigned) entries.push({ kind: 'item', key: TEAM_ACTION_KEYS.unassign, icon: UserMinus, label: texts.t('unassign'), run: go(() => unassign(context.ref.key, target)), testId: 'team-unassign' });
    if (!done) entries.push({ kind: 'item', key: TEAM_ACTION_KEYS.done, icon: CheckCircle, label: texts.t('mark_done'), run: go(() => markDone(context.ref.key, target)), testId: 'team-done' });
    else entries.push({ kind: 'item', key: TEAM_ACTION_KEYS.reopen, icon: RotateCcw, label: texts.t('reopen'), run: go(() => reopen(context.ref.key, target)), testId: 'team-reopen' });
    return entries;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- by the message's id and keywords
  }, [context, email?.id, JSON.stringify(email?.keywords ?? {}), texts]);
}

/** The Assign to… dialog for whichever surface asked; mounted once in the mail app. */
export function TeamAssignDialogHost() {
  const emailStore = useEmailStoreApi();
  const request = useAssignRequest((s) => s.request);
  const texts = useTexts();
  if (!request) return null;
  const { context, email } = request;
  const close = () => useAssignRequest.setState({ request: null });
  const onSave = (ids: string[], people: Record<string, { name: string; email: string }>) => {
    const named: Record<string, Person> = {};
    for (const [id, p] of Object.entries(people)) named[id] = { name: p.name, email: p.email };
    void run(emailStore.getState, context, email, () => setAssignees(context.ref.key, asAssignable(email), ids, named), { done: texts.doneText, failed: texts.failed, undo: texts.undo });
  };
  return <AssignDialog isOpen onClose={close} onSave={onSave} assigned={assigneesOf(email.keywords)} team={context.ref} client={context.client as IJMAPClient} />;
}

/** For tests. */
export function resetAssignRequest(): void {
  useAssignRequest.setState({ request: null });
}

export type { TeamRef };

/**
 * Anchored instant-toggle Assign popover state and serialized write queue,
 * shared by the subject's Assign pill (TeamAssigneeLine) and the row hover
 * strip's Assign to… button (EmailHoverActions). Falls back to the modal
 * AssignDialog on mobile or when no trigger rect is available.
 */
export function useTeamAssignPopover(email: ActionEmail | null | undefined) {
  const emailStore = useEmailStoreApi();
  const context = useTeamOf(email ?? null);
  const texts = useTexts();
  const isMobile = useIsPhoneViewport();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [popoverAnchor, setPopoverAnchor] = useQuietState<PopoverAnchorRect | null>(null);
  const emailIdRef = useRef<string | null>(email?.id ?? null);
  const latestKeywordsRef = useRef<Record<string, boolean>>({ ...(email?.keywords ?? {}) });
  const inFlightRef = useRef(0);
  const queueRef = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    const nextId = email?.id ?? null;
    if (emailIdRef.current !== nextId) {
      emailIdRef.current = nextId;
      setPopoverAnchor(null);
      inFlightRef.current = 0;
      queueRef.current = Promise.resolve();
      latestKeywordsRef.current = { ...(email?.keywords ?? {}) };
      return;
    }
    if (inFlightRef.current === 0) {
      latestKeywordsRef.current = { ...(email?.keywords ?? {}) };
    }
  }, [email?.id, email?.keywords, setPopoverAnchor]);

  const writable = !!context && !!email && maySetKeywords(emailStore.getState, email, context.ref.accountId, context.client);
  const ids = assigneesOf(email?.keywords ?? {});
  const isOpen = writable && popoverAnchor !== null;
  const enqueueChange = (build: (latest: AssignableEmail) => Promise<AssignmentResult>): Promise<AssignmentResult | null> => {
    if (!context || !email) return Promise.resolve(null);
    const messageId = email.id;
    inFlightRef.current += 1;
    const task = queueRef.current.then(async () => {
      if (emailIdRef.current !== messageId) return null;
      const latestEmail: ActionEmail = { ...email, keywords: latestKeywordsRef.current };
      const result = await run(
        emailStore.getState, context,
        latestEmail,
        () => build(asAssignable(latestEmail)),
        { done: texts.doneText, failed: texts.failed, undo: texts.undo },
      );
      if (result && emailIdRef.current === messageId) {
        latestKeywordsRef.current = { ...(result.keywords as Record<string, boolean>) };
      }
      return result;
    }).finally(() => {
      if (emailIdRef.current === messageId) {
        inFlightRef.current = Math.max(0, inFlightRef.current - 1);
      }
    });
    queueRef.current = task.catch(() => null);
    return task;
  };

  const toggleFrom = (element?: HTMLElement | null) => {
    if (!context || !email || !writable) return;
    if (isMobile) {
      useAssignRequest.setState({ request: { context, email } });
      return;
    }
    if (popoverAnchor) {
      setPopoverAnchor(null);
      return;
    }
    const targetEl = element ?? triggerRef.current;
    const rect = targetEl?.getBoundingClientRect();
    if (rect) {
      setPopoverAnchor({
        top: rect.top,
        bottom: rect.bottom,
        left: rect.left,
        right: rect.right,
        width: rect.width,
        height: rect.height,
      });
    } else {
      useAssignRequest.setState({ request: { context, email } });
    }
  };

  const close = () => setPopoverAnchor(null);

  const handleToggle = (person: AssignablePerson, shouldAssign: boolean) =>
    enqueueChange((latest) =>
      shouldAssign
        ? assign(context!.ref.key, latest, person.id, person.name || person.email ? { name: person.name, email: person.email } : undefined)
        : unassignPerson(context!.ref.key, latest, person.id),
    );

  const handleClear = () =>
    enqueueChange((latest) => unassign(context!.ref.key, latest));

  const popover = isOpen && context ? (
    <AssignPopover
      anchorRect={popoverAnchor}
      anchorRef={triggerRef}
      onClose={close}
      assigned={ids}
      onToggle={handleToggle}
      onClearAll={handleClear}
      team={context.ref}
      client={context.client as IJMAPClient}
    />
  ) : null;

  return { triggerRef, isOpen, toggleFrom, close, popover };
}

/**
 * Under the subject of a team mail: who has it, each with an x that takes
 * them off, "Assign" for Assign to… and the Done switch. Where the user may
 * only read, the names and the Done mark without the buttons. Nothing
 * outside a team mailbox.
 */
export function TeamAssigneeLine({ email, className }: { email: ActionEmail | null | undefined; className?: string }) {
  const emailStore = useEmailStoreApi();
  const context = useTeamOf(email ?? null);
  const texts = useTexts();
  const people = useTeamPeople(context?.ref ?? null, context?.client ?? null);
  const assignPopover = useTeamAssignPopover(email);
  const ids = assigneesOf(email?.keywords ?? {});
  const unknownKey = ids.filter((id) => !people.byId(id)?.name && !people.byId(id)?.email).join(' ');
  const { lookUp } = people;
  // Assignees nobody named yet: ask the server once (batched, rate limited).
  useEffect(() => {
    if (unknownKey) lookUp(unknownKey.split(' '));
  }, [unknownKey, lookUp]);
  if (!context || !email) return null;
  const { t } = texts;
  const writable = maySetKeywords(emailStore.getState, email, context.ref.accountId, context.client);
  const done = isDone(email.keywords);
  if (!writable && ids.length === 0 && !done) return null;
  const selfId = context.client.getAccountId().toLowerCase();
  const target = asAssignable(email);
  const go = (change: () => Promise<AssignmentResult>) => {
    void run(emailStore.getState, context, email, change, { done: texts.doneText, failed: texts.failed, undo: texts.undo });
  };
  // The user first, then in the order the keywords came.
  const ordered = [...ids].sort((a, b) => Number(b === selfId) - Number(a === selfId));
  return (
    <div className={cn('flex flex-wrap items-center gap-1.5', className)} data-team-assignee-line="">
      <span className="sr-only">{ids.length > 0 ? t('assignees_label') : null}</span>
      {ordered.map((id) => {
        const person = people.byId(id);
        const full = id === selfId ? t('you') : person?.name || person?.email || t('assigned_unknown');
        const short = id === selfId ? t('chip_me') : person && (person.name || person.email) ? shortName(person) : t('chip_assigned');
        const removeLabel = id === selfId ? t('unassign_me') : t('remove_assignee', { name: full });
        return (
          <span
            key={id}
            className="inline-flex max-w-[12rem] items-center gap-1.5 rounded-full border border-border bg-muted/60 py-0.5 ps-0.5 pe-1 text-xs text-foreground"
            title={full}
            data-team-assignee={id}
          >
            <span aria-hidden="true" className="shrink-0"><Avatar name={person?.name || person?.email || id} email={person?.email ?? ''} size="sm" className="h-5 w-5 text-[0.55rem]" disableFavicon /></span>
            <span className="truncate">{short}</span>
            {writable && (
              <button
                type="button"
                className="grid h-5 w-5 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
                aria-label={removeLabel}
                title={removeLabel}
                onClick={() => go(() => unassignPerson(context.ref.key, target, id))}
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </span>
        );
      })}
      {writable && (
        <button
          ref={assignPopover.triggerRef}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={assignPopover.isOpen}
          className={cn(
            'inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-xs transition-colors',
            assignPopover.isOpen
              ? 'border-ring bg-muted text-foreground'
              : 'border-dashed border-border text-muted-foreground hover:border-solid hover:text-foreground',
          )}
          onClick={(e) => assignPopover.toggleFrom(e.currentTarget)}
          data-testid="team-line-assign"
        >
          <UserPlus className="h-3.5 w-3.5" />
          {t('add_assignee')}
        </button>
      )}
      {assignPopover.popover}
      {(writable || done) && (
        <button
          type="button"
          aria-pressed={done}
          disabled={!writable}
          title={done ? t('reopen') : t('mark_done')}
          className={cn(
            'inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-xs disabled:cursor-default',
            done
              ? 'border-success/40 bg-success/10 text-green-700 dark:text-green-400'
              : 'border-border text-muted-foreground hover:text-foreground',
          )}
          onClick={() => go(() => (done ? reopen(context.ref.key, target) : markDone(context.ref.key, target)))}
          data-testid="team-line-done"
        >
          <Check className="h-3.5 w-3.5" />
          {t('done')}
        </button>
      )}
    </div>
  );
}
