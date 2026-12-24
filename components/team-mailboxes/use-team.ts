'use client';

/**
 * Hooks that tie a message on screen to its team mailbox and its notes.
 * Everything here is null / empty outside a team mailbox with the feature on,
 * so the UI shows nothing new there.
 */

import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { create } from 'zustand';
import type { Email } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';
import { usePolicyStore } from '@/stores/policy-store';
import { useEmailStore } from '@/stores/email-store';
import { resolveEmailBlobContext } from '@/stores/email/routing';
import { confirmGroups, useConfirmedGroups } from '@/lib/plugin-sandbox/account-kind';
import { anyTeamMailboxOn } from '@/lib/team-mailboxes/host-flag';
import { teamFor, type TeamRef } from '@/lib/team-mailboxes/team';
import { registerSelf } from '@/lib/team-mailboxes/names';
import { noteKeyFor, type NoteEntry } from '@/lib/team-mailboxes/note-format';
import {
  ensureTeamLoaded,
  registerMember,
  notesOf,
  pendingOf,
  useTeamMailboxStore,
  type PendingNote,
  type TeamState,
} from '@/stores/team-mailbox-store';
import { useEmailStoreApi } from '@/hooks/use-email-store-api';
import type { StoreGet } from '@/stores/email/types';

type Stamped = Pick<Email, 'sourceClientAccountId' | 'sourceAccountId'> | null | undefined;

export interface TeamContext {
  ref: TeamRef;
  client: IJMAPClient;
}

/**
 * The login and account a message is read through. Never throws: a badge or
 * a button must not take a list row or the reader down.
 */
function safeContext(get: StoreGet, email: NonNullable<Stamped>, authClient: IJMAPClient | null): { client: IJMAPClient | null; accountId?: string; clientAccountId?: string } | null {
  try {
    return resolveEmailBlobContext(get, email, authClient);
  } catch {
    return null;
  }
}

/** The team mailbox a message belongs to (login + account), or null. Starts loading its notes. */
export function useTeamOf(email: Stamped): TeamContext | null {
  const emailStore = useEmailStoreApi();
  const authClient = useAuthStore((s) => s.client);
  const rawPolicy = usePolicyStore((s) => s.rawPolicy);
  const groupsRevision = useConfirmedGroups((s) => s.revision);
  // The unstamped case reads the folder on screen.
  const selectedMailbox = useEmailStore((s) => s.selectedMailbox);
  const viewingAccountId = useEmailStore((s) => s.viewingAccountId);
  const source = email?.sourceClientAccountId ?? '';
  const owner = email?.sourceAccountId ?? '';
  const resolved = useMemo(() => {
    void selectedMailbox; void viewingAccountId;
    return email ? safeContext(emailStore.getState, email, authClient) : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by the stamps, not the object
  }, [source, owner, !!email, authClient, selectedMailbox, viewingAccountId]);
  const context = useMemo(() => {
    void groupsRevision;
    if (!resolved) return null;
    const ref = teamFor(resolved.client, resolved.clientAccountId, resolved.accountId, rawPolicy);
    return ref && resolved.client ? { ref, client: resolved.client } : null;
  }, [resolved, rawPolicy, groupsRevision]);
  useEffect(() => {
    if (!context) return;
    // The first visit puts the user on the team's names list (or, where the
    // server keeps none, writes a member entry), so the others can pick them
    // in Assign to… and @ before anyone assigned them anything.
    void ensureTeamLoaded(context.ref, context.client).then(() => registerMember(context.ref.key));
    void registerSelf(context.ref, context.client);
  }, [context]);
  // Ask the server which accounts are groups, outside render (the answer
  // re-renders through groupsRevision, and is kept for the next visit). Only
  // for an account that isn't the login's own: personal mail asks nothing.
  const stampedClient = resolved?.accountId && resolved.client && resolved.accountId !== resolved.client.getAccountId() ? resolved.client : null;
  const stampedLogin = stampedClient ? resolved?.clientAccountId ?? null : null;
  useEffect(() => {
    if (stampedClient) void confirmGroups(stampedClient, stampedLogin);
  }, [stampedClient, stampedLogin]);
  return context;
}

/** Whether any account in the current unified scope is an active team mailbox. */
export function useUnifiedHasTeam(enabled: boolean): boolean {
  const unifiedScope = useEmailStore((s) => s.unifiedScope);
  const rawPolicy = usePolicyStore((s) => s.rawPolicy);
  const groupsRevision = useConfirmedGroups((s) => s.revision);
  const sharedClients = useMemo(() => {
    if (!enabled) return [];
    const seen = new Map<IJMAPClient, string | undefined>();
    for (const account of unifiedScope) {
      if (account.isShared && account.jmapAccountId && account.jmapAccountId !== account.client.getAccountId()) {
        seen.set(account.client, account.clientAccountId);
      }
    }
    return [...seen];
  }, [enabled, unifiedScope]);
  useEffect(() => {
    for (const [client, loginId] of sharedClients) void confirmGroups(client, loginId);
  }, [sharedClients]);
  return useMemo(() => {
    void groupsRevision;
    if (!enabled) return false;
    return unifiedScope.some(
      (account) => account.isShared && !!teamFor(account.client, account.clientAccountId, account.jmapAccountId, rawPolicy),
    );
  }, [enabled, unifiedScope, rawPolicy, groupsRevision]);
}

/**
 * Whether a signed-in login has a team mailbox with the feature on. Any of
 * them counts, not only the active one: its settings order the hover
 * buttons of every row on screen, also of another login's folders browsed
 * from here and of the cross-account Unified Inbox. The settings place the
 * team buttons only where they can show (#2136).
 */
export function useAnyLoginHasTeam(): boolean {
  // Follow what the answer reads: the logins, the policy, the server's group answers.
  const client = useAuthStore((s) => s.client);
  useAuthStore((s) => s.activeAccountId);
  const logins = useAuthStore((s) => s.connectedAccountsRevision);
  // A login whose session ran out leaves the list without that revision.
  useAccountStore((s) => s.accounts);
  const rawPolicy = usePolicyStore((s) => s.rawPolicy);
  useConfirmedGroups((s) => s.revision);
  useEffect(() => {
    for (const each of [client, ...useAuthStore.getState().getAllConnectedClients().values()]) {
      if (each && !useConfirmedGroups.getState().groups.get(each)) void confirmGroups(each);
    }
  }, [client, logins]);
  if (anyTeamMailboxOn()) return true;
  for (const [loginId, each] of useAuthStore.getState().getAllConnectedClients()) {
    for (const accountId of useConfirmedGroups.getState().groups.get(each) ?? []) {
      if (teamFor(each, loginId, accountId, rawPolicy)) return true;
    }
  }
  return false;
}

export function useTeamState(key: string | null | undefined): TeamState | undefined {
  return useTeamMailboxStore((s) => (key ? s.teams[key] : undefined));
}

/** The keys and thread ids notes of these messages are filed under. */
export function conversationKeys(messages: ReadonlyArray<Pick<Email, 'id' | 'messageId' | 'threadId'>>, accountId: string): { keys: string[]; threadIds: string[] } {
  return {
    keys: [...new Set(messages.map((m) => noteKeyFor(m, accountId)))],
    threadIds: [...new Set(messages.map((m) => m.threadId).filter((t): t is string => !!t))],
  };
}

/** The notes and timeline entries of a conversation, and its notes still being sent, oldest first. */
export function useConversationNotes(team: TeamState | undefined, keys: readonly string[], threadIds: readonly string[]): { notes: NoteEntry[]; pending: PendingNote[] } {
  const keysKey = keys.join('\n');
  const threadsKey = threadIds.join('\n');
  return useMemo(() => {
    if (!team) return { notes: [], pending: [] };
    return { notes: notesOf(team, keys, threadIds), pending: pendingOf(team, keys) };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- version covers every change of the team
  }, [team?.version, team?.ref.key, keysKey, threadsKey]);
}

/**
 * The note field to open, asked for from outside the conversation (the row
 * menu's Note, a notification): the conversation opens it when it shows that
 * message of that team (`teamKey`): message ids repeat between accounts.
 */
interface NoteFieldRequest {
  teamKey: string | null;
  emailId: string | null;
  /** A note to scroll to (a mention notification). */
  noteId: string | null;
  at: number;
}
export const useNoteFieldRequest = create<NoteFieldRequest>()(() => ({ teamKey: null, emailId: null, noteId: null, at: 0 }));

export function requestNoteField(teamKey: string, emailId: string): void {
  useNoteFieldRequest.setState({ teamKey, emailId, noteId: null, at: Date.now() });
}

export function requestNoteFocus(teamKey: string, emailId: string, noteId: string): void {
  useNoteFieldRequest.setState({ teamKey, emailId, noteId, at: Date.now() });
}

function subscribeOnline(callback: () => void): () => void {
  window.addEventListener('online', callback);
  window.addEventListener('offline', callback);
  return () => {
    window.removeEventListener('online', callback);
    window.removeEventListener('offline', callback);
  };
}

/** Whether the browser says it is online. */
export function useOnline(): boolean {
  return useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
}
