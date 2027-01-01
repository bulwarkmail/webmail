import type { Email } from "@/lib/jmap/types";
import { emailHooks } from "@/lib/plugin-hooks";
import { emailToReadView } from "@/lib/plugin-projection";
import { afterPaint } from "@/lib/plugin-sandbox/frame-start-queue";
import { emailKeyFor } from "@/lib/thread-utils";
import { NO_SELECTION, isListed } from "@/stores/email/row-patches";
import { hasOldRows, withoutOldRows } from "@/stores/email/list-requests";
import type { EmailStore, ListRow, StoreGet, StoreSet } from "@/stores/email/types";

/** The row a key belongs to: the row it names, else the first row holding it. */
function findListRow(rows: ListRow[], key: string): number {
  const own = rows.findIndex((row) => row.key === key);
  return own !== -1 ? own : rows.findIndex((row) => row.members.includes(key));
}

/** The row of a message on its own: in an unfolded conversation the newest one shares its key with the conversation's row above it. */
function findMessageRow(rows: ListRow[], key: string): number {
  const own = rows.findLastIndex((row) => row.key === key);
  return own !== -1 ? own : findListRow(rows, key);
}

/** The list row beginOpenEmail put in the viewer, until its message arrives. */
let openingRow: Email | null = null;

/** The message plugins last heard onEmailOpen for, until they hear its close. */
let announcedEmailId: string | null = null;

/** selectEmail is writing: what it selects counts as open, body or not. */
let selectingEmail = false;

/**
 * Tell plugins the open message changed, whatever wrote it: a click, the
 * keyboard, or a move, archive or delete putting the next row in the reader
 * and the fetch of that message (#1975). A row shown while its message is on
 * its way is not open yet: plugins hear the open with the full message.
 */
export function announceOpenEmail(email: Email | null): void {
  if (announcedEmailId !== null && email?.id !== announcedEmailId) {
    const closing = announcedEmailId;
    announcedEmailId = null;
    if (pendingOpen) {
      // Closed before the plugins heard it open: they hear neither.
      pendingOpen.cancel();
      pendingOpen = null;
    } else if (emailHooks.onEmailClose.size > 0) {
      // Plain data only: handlers in a sandbox get a copy, and the raw store
      // object carries fields no plugin permission covers.
      emailHooks.onEmailClose.emitSync({ emailId: closing });
    }
  }
  if (!email || email.id === announcedEmailId || email === openingRow) return;
  if (!selectingEmail && !email.bodyValues) return;
  announcedEmailId = email.id;
  if (emailHooks.onEmailOpen.size === 0) return;
  // After the body has been drawn: the message's view goes to every plugin
  // with the hook (a copy each, made on this thread), which used to happen
  // in the click's own task, before the reader rendered.
  const open: PendingOpen = { emailId: email.id, email, cancel: () => {} };
  open.cancel = afterPaint(() => deliverOpen(open));
  pendingOpen = open;
}

interface PendingOpen { emailId: string; email: Email; cancel: () => void }
/** An onEmailOpen waiting for the body to be drawn. */
let pendingOpen: PendingOpen | null = null;

function deliverOpen(open: PendingOpen): void {
  if (pendingOpen !== open) return;
  pendingOpen = null;
  if (announcedEmailId === open.emailId && emailHooks.onEmailOpen.size > 0) emailHooks.onEmailOpen.emitSync(emailToReadView(open.email));
}

/** Deliver a waiting onEmailOpen now (tests; what the paint does). */
export function flushOpenAnnouncement(): void {
  if (!pendingOpen) return;
  pendingOpen.cancel();
  deliverOpen(pendingOpen);
}

/** Whether plugins are about to hear onEmailOpen for this message (loader.ts: a plugin starting now gets it from there). */
export function openAnnouncementPending(emailId: string): boolean {
  return pendingOpen?.emailId === emailId;
}

/**
 * The message the list marks and "next" steps from: the one on its way, else the open one.
 * Whatever put another message in the reader meanwhile (a folder, a delete) ends the first.
 */
export function pickedEmail({ opening, selectedEmail }: Pick<EmailStore, 'opening' | 'selectedEmail'>): Email | null {
  return opening && selectedEmail && emailKeyFor(selectedEmail) === opening.over ? opening.email : selectedEmail;
}

/** The row a range of ticks starts from with this message open: its own, if it has one. */
const rowKeyOf = (state: EmailStore, email: Email | null): string | null => (email && isListed(state, email) ? emailKeyFor(email) : null);

export function createSelectionSlice(set: StoreSet, get: StoreGet): Pick<EmailStore, 'selectEmail' | 'beginOpenEmail' | 'holdForOpenEmail' | 'finishOpenEmail' | 'abandonOpenEmail' | 'toggleEmailSelection' | 'setListRows' | 'selectRangeEmails' | 'extendSelection' | 'selectAllEmails' | 'clearSelection'> {
  return {
    // Plugins hear onEmailOpen / onEmailClose from announceOpenEmail, which
    // follows selectedEmail (the subscription at the end of this file).
    selectEmail: (email) => {
      selectingEmail = true;
      try {
        const state = get();
        const rows = email ? withoutOldRows(state) : {};
        set({ ...rows, selectedEmail: email, opening: null, lastSelectedEmailKey: email ? rowKeyOf({ ...state, ...rows }, email) : state.lastSelectedEmailKey });
      } finally {
        selectingEmail = false;
      }
    },

    beginOpenEmail: (row) => {
      openingRow = row;
      set({ selectedEmail: row, opening: null, lastSelectedEmailKey: rowKeyOf(get(), row), isLoadingEmail: true });
    },

    holdForOpenEmail: (row) => {
      const shown = get().selectedEmail;
      openingRow = null;
      set({ opening: shown ? { email: row, over: emailKeyFor(shown) } : null, lastSelectedEmailKey: rowKeyOf(get(), row), isLoadingEmail: true });
    },

    finishOpenEmail: (email) => {
      openingRow = null;
      const state = get();
      const rows = withoutOldRows(state);
      set({ ...rows, selectedEmail: email, opening: null, lastSelectedEmailKey: rowKeyOf({ ...state, ...rows }, email), isLoadingEmail: false });
    },

    abandonOpenEmail: (previous) => {
      openingRow = null;
      // beginOpenEmail announced the close of `previous`; it is open again.
      set({ selectedEmail: previous, opening: null, isLoadingEmail: false, ...(previous ? { lastSelectedEmailKey: rowKeyOf(get(), previous) } : {}) });
    },

    toggleEmailSelection: (email) => {
      const { selectedEmailKeys } = get();
      if (hasOldRows(get()) || !isListed(get(), email)) return;
      const key = emailKeyFor(email);
      const newSelection = new Set(selectedEmailKeys);
      if (newSelection.has(key)) {
        newSelection.delete(key);
      } else {
        newSelection.add(key);
      }
      set({ selectedEmailKeys: newSelection, lastSelectedEmailKey: key });
    },

    setListRows: (rows, emails) => set({ listRows: rows, listRowsEmails: rows ? emails : null }),

    selectRangeEmails: (target, messageRow = false) => {
      if (hasOldRows(get())) return;
      const { emails, lastSelectedEmailKey, selectedEmail, selectedEmailKeys, listRows } = get();
      const anchorKey = lastSelectedEmailKey ?? rowKeyOf(get(), selectedEmail) ?? (emails[0] && emailKeyFor(emails[0]));
      if (!anchorKey) return;
      const targetKeyForRows = emailKeyFor(target);
      if (listRows && listRows.length > 0) {
        const find = messageRow ? findMessageRow : findListRow;
        const anchorRow = find(listRows, anchorKey);
        const targetRow = find(listRows, targetKeyForRows);
        if (anchorRow !== -1 && targetRow !== -1) {
          const newSelection = new Set(selectedEmailKeys);
          for (let i = Math.min(anchorRow, targetRow); i <= Math.max(anchorRow, targetRow); i++) {
            for (const key of listRows[i].members) newSelection.add(key);
          }
          set({ selectedEmailKeys: newSelection, selectionFocus: { anchor: anchorKey, focus: targetKeyForRows } });
          return;
        }
      }
      const anchorIndex = emails.findIndex(e => emailKeyFor(e) === anchorKey);
      const targetKey = emailKeyFor(target);
      const targetIndex = emails.findIndex(e => emailKeyFor(e) === targetKey);
      if (anchorIndex === -1 || targetIndex === -1) return;
      const start = Math.min(anchorIndex, targetIndex);
      const end = Math.max(anchorIndex, targetIndex);
      const newSelection = new Set(selectedEmailKeys);
      for (let i = start; i <= end; i++) {
        newSelection.add(emailKeyFor(emails[i]));
      }
      set({ selectedEmailKeys: newSelection, selectionFocus: { anchor: anchorKey, focus: targetKey } });
    },

    extendSelection: (direction) => {
      if (hasOldRows(get())) return;
      const { emails, listRows, lastSelectedEmailKey, selectedEmail, selectedEmailKeys, selectionFocus } = get();
      // Walk the rows on screen, as shift-click does; without them, the emails.
      const rows: ListRow[] = listRows && listRows.length > 0
        ? listRows
        : emails.map((e) => ({ key: emailKeyFor(e), members: [emailKeyFor(e)] }));
      if (rows.length === 0) return;
      const membersOf = (from: number, to: number) => {
        const keys: string[] = [];
        for (let i = Math.min(from, to); i <= Math.max(from, to); i++) keys.push(...rows[i].members);
        return keys;
      };

      const anchorKey = lastSelectedEmailKey ?? rowKeyOf(get(), selectedEmail);
      const anchor = anchorKey ? findListRow(rows, anchorKey) : -1;
      if (!anchorKey || anchor === -1) {
        // Nothing to extend from: start with the row at the end the key points from.
        const start = rows[direction > 0 ? 0 : rows.length - 1];
        set({
          selectedEmailKeys: new Set([...selectedEmailKeys, ...start.members]),
          lastSelectedEmailKey: start.key,
          selectionFocus: { anchor: start.key, focus: start.key },
        });
        return;
      }

      // Continue the range this anchor already has, or begin one at the anchor.
      const previous = selectionFocus && selectionFocus.anchor === anchorKey && selectedEmailKeys.size > 0
        ? findListRow(rows, selectionFocus.focus)
        : -1;
      const focus = previous === -1 ? anchor : previous;
      const nextFocus = Math.max(0, Math.min(rows.length - 1, focus + direction));

      const newSelection = new Set(selectedEmailKeys);
      if (previous !== -1) {
        for (const key of membersOf(anchor, previous)) newSelection.delete(key);
      }
      for (const key of membersOf(anchor, nextFocus)) newSelection.add(key);
      set({ selectedEmailKeys: newSelection, selectionFocus: { anchor: anchorKey, focus: rows[nextFocus].key } });
    },

    selectAllEmails: () => {
      if (hasOldRows(get())) return;
      const { emails } = get();
      set({ selectedEmailKeys: new Set(emails.map(emailKeyFor)) });
    },

    clearSelection: () => {
      set(NO_SELECTION(get()));
    },
  };
}
