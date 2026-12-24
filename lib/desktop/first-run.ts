/**
 * The desktop app's first run, after the first sign-in: two short pages ask for light or dark
 * and for the layout (components/desktop/first-run-host.tsx). They are the webmail's and not
 * the app's own, since only the webmail knows after the sign-in whether the account has its
 * settings already, what the organisation decided, and what this version offers. The app only
 * says that it's new here (`firstRun` on the bridge); in a browser and in an older app there is
 * nothing to ask.
 *
 * What's still to ask is kept on this device from the moment it's known, so a reload or a
 * closed window goes on where it was.
 */

import { create } from 'zustand';
import { getDesktopBridge } from './bridge';

const KEY = 'bulwark.firstRun.v1';

export type FirstRunPage = 'theme' | 'layout';

export interface FirstRunRecord {
  /** Whose settings the answers go to. */
  account: string;
  /** The account had no settings yet: somebody new to Bulwark, not only to this device. */
  isNew: boolean;
  /** Answered or skipped. */
  done: FirstRunPage[];
}

/**
 * checking: whether there is something to ask isn't known yet. asking: the pages show.
 * over: nothing to ask, or all of it answered. Other greetings wait for "over".
 */
export type FirstRunPhase = 'checking' | 'asking' | 'over';

export function readFirstRunRecord(): FirstRunRecord | null {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<FirstRunRecord> | null;
    if (!raw || typeof raw.account !== 'string') return null;
    return { account: raw.account, isNew: raw.isNew === true, done: Array.isArray(raw.done) ? raw.done : [] };
  } catch {
    return null;
  }
}

export function writeFirstRunRecord(record: FirstRunRecord | null): void {
  try {
    if (record) localStorage.setItem(KEY, JSON.stringify(record));
    else localStorage.removeItem(KEY);
  } catch {
    // Storage off: the pages show in this window all the same, and don't come back after a reload.
  }
}

function startPhase(): FirstRunPhase {
  if (typeof window === 'undefined') return 'over';
  return getDesktopBridge()?.firstRun ? 'checking' : 'over';
}

export const useFirstRunStore = create<{ phase: FirstRunPhase }>(() => ({ phase: startPhase() }));

export function endFirstRun(): void {
  writeFirstRunRecord(null);
  getDesktopBridge()?.firstRun?.done();
  useFirstRunStore.setState({ phase: 'over' });
}

export interface FirstRunFacts {
  isNew: boolean;
  /** The organisation decides on light and dark. */
  themeLocked: boolean;
  /** The layouts there are to choose from, and whether Tabs can be chosen in this window. */
  layouts: number;
  tabs: boolean;
  layoutHidden: boolean;
}

/**
 * What there is to ask. Light or dark goes with the account, so only somebody new is asked.
 * So does the layout, but Tabs are on for each device by itself: a new device asks about them.
 */
export function firstRunPages({ isNew, themeLocked, layouts, tabs, layoutHidden }: FirstRunFacts): FirstRunPage[] {
  const pages: FirstRunPage[] = [];
  if (isNew && !themeLocked) pages.push('theme');
  if (!layoutHidden && layouts > 1 && (isNew || tabs)) pages.push('layout');
  return pages;
}
