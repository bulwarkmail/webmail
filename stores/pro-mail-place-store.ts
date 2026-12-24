import { create } from 'zustand';
import type { NavSnapshot } from '@/hooks/use-browser-navigation';
import type { Email } from '@/lib/jmap/types';

/** Which folder and message the Mail tab shows, for the shell's history entries. */
export type MailPlace = Pick<NavSnapshot, 'mailboxId' | 'emailId' | 'login' | 'emailKey'>;

interface ProMailPlaceState {
  /** Null until the Mail tab has its folders, and while there is no Mail tab mounted. */
  place: MailPlace | null;
  setPlace: (place: MailPlace | null) => void;
}

/**
 * The Mail tab says here where it is. In the Pro shell the shell has the browser's history,
 * and Mail neither writes an entry nor listens for Back: hidden behind another tab it used
 * to do both.
 */
export const useProMailPlaceStore = create<ProMailPlaceState>()((set) => ({
  place: null,
  setPlace: (place) => set({ place }),
}));

/** The message open in the Mail tab. One whose row is only marked in the list is none, and no address names it. */
export function openInMailTab(place: MailPlace | null, mailboxId: string, selected: Email | null): Email | null {
  return place?.mailboxId === mailboxId && place.emailId === null ? null : selected;
}

type Restore = (state: NavSnapshot) => void | Promise<void>;
let restore: Restore | null = null;

/** The mounted Mail tab's own way back to a folder and message. */
export function registerProMailRestore(run: Restore): () => void {
  restore = run;
  return () => {
    if (restore === run) restore = null;
  };
}

export function restoreProMailPlace(state: NavSnapshot): void | Promise<void> {
  return restore?.(state);
}
