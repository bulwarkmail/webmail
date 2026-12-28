"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { contactHooks } from "@/lib/plugin-hooks";
import type { RecipientSuggestion } from "@/lib/plugin-types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { Recipient } from "@/lib/email-composer-utils";
import { useSharedSentRecipients } from "@/hooks/use-shared-sent-recipients";
import { useContactStore } from "@/stores/contact-store";
import { useEmailStore } from "@/stores/email-store";

export type RecipientField = 'to' | 'cc' | 'bcc';

// An autocomplete entry: a person, or a contact group (empty email) that
// inserts as a single chip and expands into its members on send.
export type SuggestionItem = { name: string; email: string; group?: { id: string; memberCount: number } };

/**
 * The suggestions under To, Cc and Bcc: the user's contacts (and, writing
 * from a shared mailbox, the people it has written to), what plugins add,
 * and on request the server's Sent folder. One list is open at a time, for
 * the field being typed in.
 */
export function useRecipientAutocomplete({ client, sendFromEmail, fields }: {
  /** The client of the login the message is written from. */
  client: IJMAPClient | null;
  /** The From address a send would use (see the composer's `sender`). */
  sendFromEmail: string | undefined;
  /** Each field: where a picked suggestion goes, and its input. */
  fields: Record<RecipientField, {
    setChips: React.Dispatch<React.SetStateAction<Recipient[]>>;
    setInput: (text: string) => void;
    inputRef: React.RefObject<HTMLInputElement | null>;
  }>;
}) {
  const getAutocomplete = useContactStore((s) => s.getAutocomplete);
  const getGroupRecipients = useContactStore((s) => s.getGroupRecipients);
  const searchRecipients = useContactStore((s) => s.searchRecipients);
  const loadRecentRecipients = useContactStore((s) => s.loadRecentRecipients);
  const mailboxes = useEmailStore((s) => s.mailboxes);
  const ownSentMailboxId = useMemo(() => {
    const sent = mailboxes?.find((m) => m.role === 'sent');
    return sent ? sent.originalId || sent.id : null;
  }, [mailboxes]);
  useEffect(() => {
    if (!client || !ownSentMailboxId || !loadRecentRecipients) return;
    void loadRecentRecipients(client, ownSentMailboxId);
  }, [client, ownSentMailboxId, loadRecentRecipients]);
  useSharedSentRecipients(client, mailboxes ?? [], ownSentMailboxId);
  // Whether a Sent mailbox is known so the on-demand server search is worth
  // offering (falls back to hiding the "search the server" row otherwise).
  const canSearchServer = useContactStore((s) => s.sentMailboxId != null);

  const [autocompleteResults, setAutocompleteResults] = useState<Array<SuggestionItem>>([]);
  const [activeAutoField, setActiveAutoField] = useState<RecipientField | null>(null);
  const [autoSelectedIndex, setAutoSelectedIndex] = useState(-1);
  // Current trimmed query behind the open dropdown, plus the in-flight flag for
  // the on-demand Sent-folder lookup ("search the server" row).
  const [autoQuery, setAutoQuery] = useState('');
  // The query the current results were fetched for; they lag the input by the
  // debounce, so a default pick only happens while the two still match.
  const [autoResultsQuery, setAutoResultsQuery] = useState('');
  const [isSearchingServer, setIsSearchingServer] = useState(false);
  const autocompleteTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  // Each edit owns a distinct lookup, including A -> B -> A. Dismissal and
  // unmount revoke that ownership even if a plugin is already awaiting I/O.
  const autocompleteRequestRef = useRef<{ query: string; field: RecipientField } | null>(null);
  const serverSearchRef = useRef<{ pending: boolean } | null>(null);
  const [resolvedSendAccount, setResolvedSendAccount] = useState<{
    client: IJMAPClient; fromEmail: string | undefined; accountId: string | undefined;
  } | null>(null);
  useEffect(() => {
    const resolve = client?.resolveSendAccountId;
    if (!client || !resolve) return;
    // Only the answer for the current client and From counts.
    let current = true;
    const settle = (accountId: string | undefined) => {
      if (!current) return;
      const shared = typeof accountId === 'string' && accountId !== client.getAccountId?.() ? accountId : undefined;
      setResolvedSendAccount({ client: client, fromEmail: sendFromEmail, accountId: shared });
    };
    // A failed lookup leaves the suggestions as for the own account.
    Promise.resolve()
      .then(() => resolve.call(client, sendFromEmail))
      .then(settle, () => settle(undefined));
    return () => { current = false; };
  }, [client, sendFromEmail]);
  const sendingAccountId = resolvedSendAccount?.client === client && resolvedSendAccount.fromEmail === sendFromEmail
    ? resolvedSendAccount.accountId
    : undefined;
  const serverSearchContextRef = useRef<object | null>(null);
  useLayoutEffect(() => {
    // A new context also distinguishes client A -> B -> A, and a From change,
    // which can move the search to another (shared) account's Sent folder.
    serverSearchContextRef.current = {};
    return () => { serverSearchContextRef.current = null; };
  }, [client, sendFromEmail, sendingAccountId]);

  const invalidateAutocomplete = useCallback(() => {
    autocompleteRequestRef.current = null;
    if (autocompleteTimeoutRef.current) clearTimeout(autocompleteTimeoutRef.current);
  }, []);
  const toDropdownRef = useRef<HTMLDivElement>(null);
  const ccDropdownRef = useRef<HTMLDivElement>(null);
  const bccDropdownRef = useRef<HTMLDivElement>(null);
  const dropdownRefs = useMemo(() => ({ to: toDropdownRef, cc: ccDropdownRef, bcc: bccDropdownRef }), []);

  const handleAutocomplete = useCallback((inputText: string, field: RecipientField) => {
    invalidateAutocomplete();
    const query = inputText.trim();
    if (query.length < 1) {
      setAutocompleteResults([]);
      setActiveAutoField(null);
      setAutoSelectedIndex(-1);
      setAutoQuery('');
      return;
    }
    const request = { query, field };
    autocompleteRequestRef.current = request;
    setAutoQuery(query);

    autocompleteTimeoutRef.current = setTimeout(async () => {
      const localResults = getAutocomplete(query, { sendingAccountId });
      // Let plugins contribute extra suggestions (Slack handles, GitHub, CRM, …).
      const initial: RecipientSuggestion[] = localResults.map(r => ({ name: r.name, email: r.email, group: r.group }));
      const merged = await contactHooks.onProvideRecipientSuggestions.transform(initial, { query });
      if (autocompleteRequestRef.current !== request) return;
      setAutocompleteResults(merged.map(s => ({ name: s.name, email: s.email, group: s.group })));
      setAutoResultsQuery(query);
      // Keep the dropdown open even without local hits when a server search is
      // available, so the "search the server" row stays reachable (OWA-style).
      setActiveAutoField(merged.length > 0 || canSearchServer ? field : null);
      setAutoSelectedIndex(-1);
    }, 200);
  }, [getAutocomplete, canSearchServer, invalidateAutocomplete, sendingAccountId]);

  // On-demand: search the Sent folder server-side for recipients matching the
  // current query and merge fresh hits into the open dropdown (deduped by email).
  const handleServerSearch = useCallback(async () => {
    const query = autoQuery.trim();
    const request = autocompleteRequestRef.current;
    const context = serverSearchContextRef.current;
    if (!client || !query || !request || request.query !== query ||
        isSearchingServer || serverSearchRef.current?.pending) return;
    const search = { pending: true };
    serverSearchRef.current = search;
    const isCurrent = () => autocompleteRequestRef.current === request &&
      serverSearchContextRef.current === context && serverSearchRef.current === search;
    setIsSearchingServer(true);
    try {
      const serverResults = await searchRecipients(client, query, sendingAccountId);
      if (!isCurrent()) return;
      setAutocompleteResults((prev) => {
        if (!isCurrent()) return prev;
        const seen = new Set(prev.map((r) => r.email.toLowerCase()));
        const merged = [...prev];
        for (const r of serverResults) {
          const key = r.email.toLowerCase();
          if (!seen.has(key)) {
            seen.add(key);
            merged.push(r);
          }
        }
        return merged;
      });
    } catch {
      // Best-effort: a failed lookup just leaves the local suggestions in place.
    } finally {
      // Input/client changes invalidate results, but keep the single-request
      // guard until this operation settles. An abandoned mount cannot clear
      // the pending state of a later operation.
      if (serverSearchRef.current === search) {
        search.pending = false;
        setIsSearchingServer(false);
      }
    }
  }, [autoQuery, client, isSearchingServer, searchRecipients, sendingAccountId]);

  const insertAutocomplete = (suggestion: SuggestionItem, field: RecipientField) => {
    invalidateAutocomplete();
    setAutoQuery('');
    const { setChips: setter, setInput: inputSetter, inputRef: ref } = fields[field];

    if (suggestion.group) {
      // Insert the group as a single chip carrying a snapshot of its members
      // (deduped, members without an address skipped). The chip is expanded
      // into the members when the message is sent or saved as a draft.
      const members = getGroupRecipients(suggestion.group.id);
      if (members.length > 0) {
        setter(prev => [...prev, { name: suggestion.name, email: '', group: { members } }]);
      }
    } else {
      setter(prev => [...prev, { name: suggestion.name && suggestion.name !== suggestion.email ? suggestion.name : undefined, email: suggestion.email ?? "" }]);
    }
    inputSetter('');
    setAutocompleteResults([]);
    setActiveAutoField(null);
    setAutoSelectedIndex(-1);

    ref.current?.focus();
  };

  const handleAutoBlur = useCallback((e: React.FocusEvent, field: RecipientField) => {
    const dropdownRef = dropdownRefs[field];
    const relatedTarget = e.relatedTarget as Node | null;
    if (relatedTarget && dropdownRef.current?.contains(relatedTarget)) {
      return;
    }
    if (autocompleteRequestRef.current?.field === field) invalidateAutocomplete();
    if (activeAutoField === field) {
      setActiveAutoField(null);
      setAutoSelectedIndex(-1);
    }
  }, [activeAutoField, dropdownRefs, invalidateAutocomplete]);

  // `current` is the row shown highlighted, which before any arrow key is
  // the default pick (defaultSuggestionIndex) rather than autoSelectedIndex.
  const handleAutoKeyDown = (e: React.KeyboardEvent, field: RecipientField, current = autoSelectedIndex) => {
    if (e.key === 'Escape') {
      invalidateAutocomplete();
      setAutocompleteResults([]);
      setActiveAutoField(null);
      setAutoSelectedIndex(-1);
      return;
    }
    if (!activeAutoField || autocompleteResults.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setAutoSelectedIndex(Math.min(current + 1, autocompleteResults.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setAutoSelectedIndex(Math.max(current - 1, current < 0 ? -1 : 0));
    } else if (e.key === 'Enter' && autoSelectedIndex >= 0) {
      e.preventDefault();
      insertAutocomplete(autocompleteResults[autoSelectedIndex], field);
    }
  };

  useEffect(() => {
    return () => {
      invalidateAutocomplete();
      serverSearchRef.current = null;
    };
  }, [invalidateAutocomplete]);

  return {
    results: autocompleteResults,
    activeField: activeAutoField,
    selectedIndex: autoSelectedIndex,
    /** The trimmed query behind the open list. */
    query: autoQuery,
    /** The query the results were fetched for; they lag the input by the debounce. */
    resultsQuery: autoResultsQuery,
    isSearchingServer,
    canSearchServer,
    /** Shared JMAP account for sendFromEmail, or undefined for the primary account. */
    sendingAccountId,
    dropdownRefs,
    onInput: handleAutocomplete,
    onServerSearch: handleServerSearch,
    onBlur: handleAutoBlur,
    onKeyDown: handleAutoKeyDown,
    insert: insertAutocomplete,
  };
}

export type RecipientAutocomplete = ReturnType<typeof useRecipientAutocomplete>;
