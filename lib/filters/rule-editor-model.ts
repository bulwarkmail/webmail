import type { FilterAction } from '@/lib/jmap/sieve-types';

export interface FolderChoice {
  on: boolean;
  mailboxId?: string;
  value: string;
}

export interface Checklist {
  markRead: boolean;
  star: boolean;
  tag: { on: boolean; ids: string[] };
  copy: FolderChoice;
  move: FolderChoice;
  forward: { on: boolean; to: string; keepCopy: boolean };
  keep: boolean;
  reject: { on: boolean; message: string };
  discard: boolean;
  extra: FilterAction[];
}

export type ChecklistKey = 'markRead' | 'star' | 'tag' | 'copy' | 'move' | 'forward' | 'keep' | 'reject' | 'discard';

export type ChecklistProblem = 'none' | 'tag' | 'copy' | 'move' | 'forward' | 'reject' | 'conflict';

const ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function emptyChecklist(): Checklist {
  return {
    markRead: false,
    star: false,
    tag: { on: false, ids: [] },
    copy: { on: false, value: '' },
    move: { on: false, value: '' },
    forward: { on: false, to: '', keepCopy: true },
    keep: false,
    reject: { on: false, message: '' },
    discard: false,
    extra: [],
  };
}

export function forwardAddresses(text: string): string[] {
  return text.split(/[\s,;]+/).map((a) => a.trim()).filter(Boolean);
}

/**
 * A rule saved with the old "Stop processing" action opens with that action
 * folded into the checkbox, so it keeps working and can be saved again. What
 * came after the stop never ran, so it goes. A rule that did nothing before
 * it opens with no action and stays a plain stop (`stopOnly`). Keep in its
 * place would write fileinto "INBOX", which takes a message the spam filter
 * put in Junk back to the inbox; a stop leaves it in Junk.
 */
export function foldStopAction(actions: FilterAction[], stopProcessing: boolean): {
  actions: FilterAction[];
  stopProcessing: boolean;
  stopOnly: boolean;
} {
  const stopAt = actions.findIndex((a) => a.type === 'stop');
  if (stopAt === -1) return { actions, stopProcessing, stopOnly: false };
  const before = actions.slice(0, stopAt);
  return { actions: before, stopProcessing: true, stopOnly: before.length === 0 };
}

/** The actions to save: a stop-only rule still stopping, with nothing added, keeps its stop. */
export function unfoldStopAction(actions: FilterAction[], stopOnly: boolean): FilterAction[] {
  return stopOnly && actions.length === 0 ? [{ type: 'stop' }] : actions;
}

export function checklistFromActions(actions: FilterAction[]): Checklist {
  const state = emptyChecklist();
  let forwardSeen = false;
  const forwards: string[] = [];
  for (const action of actions) {
    switch (action.type) {
      case 'mark_read':
        state.markRead = true;
        break;
      case 'star':
        state.star = true;
        break;
      case 'add_label':
        if (action.value && !state.tag.ids.includes(action.value)) state.tag.ids.push(action.value);
        state.tag.on = true;
        break;
      case 'move':
      case 'copy': {
        const slot = state[action.type];
        if (slot.on) {
          state.extra.push(action);
        } else {
          state[action.type] = { on: true, value: action.value ?? '', ...(action.mailboxId ? { mailboxId: action.mailboxId } : {}) };
        }
        break;
      }
      case 'forward':
        if (forwardSeen && !!action.keepCopy !== state.forward.keepCopy) {
          state.extra.push(action);
          break;
        }
        if (!forwardSeen) state.forward.keepCopy = !!action.keepCopy;
        forwardSeen = true;
        if (action.value) forwards.push(action.value);
        state.forward.on = true;
        break;
      case 'keep':
        state.keep = true;
        break;
      case 'reject':
        if (state.reject.on) state.extra.push(action);
        else state.reject = { on: true, message: action.value ?? '' };
        break;
      case 'discard':
        state.discard = true;
        break;
      case 'stop':
        break;
    }
  }
  state.forward.to = forwards.join(', ');
  return state;
}

function folderAction(type: 'move' | 'copy', choice: FolderChoice): FilterAction {
  return { type, ...(choice.mailboxId ? { mailboxId: choice.mailboxId } : {}), value: choice.value };
}

function extraKept(state: Checklist, action: FilterAction): boolean {
  switch (action.type) {
    case 'move':
    case 'copy':
    case 'forward':
    case 'reject':
      return state[action.type].on;
    default:
      return true;
  }
}

export function checklistToActions(state: Checklist): FilterAction[] {
  const actions: FilterAction[] = [];
  const extra = state.extra.filter((a) => extraKept(state, a));
  if (state.markRead) actions.push({ type: 'mark_read' });
  if (state.star) actions.push({ type: 'star' });
  if (state.tag.on) for (const id of state.tag.ids) actions.push({ type: 'add_label', value: id });
  if (state.copy.on) actions.push(folderAction('copy', state.copy));
  if (state.move.on) actions.push(folderAction('move', state.move));
  const forwardExtras = extra.filter((a) => a.type === 'forward');
  actions.push(...extra.filter((a) => a.type !== 'forward' && a.type !== 'reject'));
  if (state.forward.on) {
    for (const to of forwardAddresses(state.forward.to)) {
      actions.push({ type: 'forward', value: to, ...(state.forward.keepCopy ? { keepCopy: true } : {}) });
    }
  }
  actions.push(...forwardExtras);
  if (state.keep) actions.push({ type: 'keep' });
  if (state.reject.on) actions.push({ type: 'reject', value: state.reject.message });
  actions.push(...extra.filter((a) => a.type === 'reject'));
  if (state.discard) actions.push({ type: 'discard' });
  return actions;
}

/**
 * Put `actions` in the order the rule had them in `before`, so a rule opened
 * and saved again without edits keeps its script byte for byte. An action
 * takes the place of the same action in `before`, else of the first unused
 * one of its type; actions the rule did not have go last, in checklist order.
 */
export function keepActionOrder(actions: FilterAction[], before: FilterAction[]): FilterAction[] {
  const used = new Set<number>();
  const take = (index: number) => {
    if (index === -1) return Number.POSITIVE_INFINITY;
    used.add(index);
    return index;
  };
  const key = (a: FilterAction) => JSON.stringify([a.type, a.value ?? '', a.mailboxId ?? '', !!a.keepCopy]);
  const ranked = actions.map((action, position) => ({ action, position, rank: Number.POSITIVE_INFINITY }));
  for (const entry of ranked) {
    entry.rank = take(before.findIndex((b, i) => !used.has(i) && key(b) === key(entry.action)));
  }
  for (const entry of ranked) {
    if (entry.rank !== Number.POSITIVE_INFINITY) continue;
    entry.rank = take(before.findIndex((b, i) => !used.has(i) && b.type === entry.action.type));
  }
  return ranked
    .sort((a, b) => (a.rank === b.rank ? a.position - b.position : a.rank - b.rank))
    .map((entry) => entry.action);
}

const FILING: ChecklistKey[] = ['move', 'copy', 'keep'];

function isOn(state: Checklist, key: ChecklistKey): boolean {
  const value = state[key];
  return typeof value === 'boolean' ? value : value.on;
}

export function blockedActions(state: Checklist): Set<ChecklistKey> {
  const blocked = new Set<ChecklistKey>();
  const block = (key: ChecklistKey) => { if (!isOn(state, key)) blocked.add(key); };
  if (state.discard || state.reject.on) {
    FILING.forEach(block);
    block(state.discard ? 'reject' : 'discard');
  }
  if (FILING.some((key) => isOn(state, key))) {
    block('discard');
    block('reject');
  }
  return blocked;
}

/** `stopOnly`: the rule opened as a plain stop and still stops, so it needs no other action. */
export function checklistProblem(state: Checklist, stopOnly = false): ChecklistProblem | null {
  const removes = state.discard || state.reject.on;
  if ((removes && FILING.some((key) => isOn(state, key))) || (state.discard && state.reject.on)) return 'conflict';
  if (state.tag.on && state.tag.ids.length === 0) return 'tag';
  if (state.copy.on && !state.copy.mailboxId && !state.copy.value.trim()) return 'copy';
  if (state.move.on && !state.move.mailboxId && !state.move.value.trim()) return 'move';
  if (state.forward.on) {
    const addresses = forwardAddresses(state.forward.to);
    if (addresses.length === 0 || !addresses.every((a) => ADDRESS.test(a))) return 'forward';
  }
  if (state.reject.on && !state.reject.message.trim()) return 'reject';
  if (checklistToActions(state).length === 0 && !stopOnly) return 'none';
  return null;
}

export type SizeUnit = '' | 'K' | 'M';

export function parseSize(value: string): { amount: string; unit: SizeUnit } {
  const m = /^(\d+)([KMG]?)$/i.exec(value.trim());
  if (!m) return { amount: value.trim(), unit: 'K' };
  const unit = m[2].toUpperCase();
  if (unit === 'G') return { amount: String(Number(m[1]) * 1024), unit: 'M' };
  if (unit === 'K' || unit === 'M') return { amount: m[1], unit };
  const bytes = Number(m[1]);
  if (bytes > 0 && bytes % (1024 * 1024) === 0) return { amount: String(bytes / (1024 * 1024)), unit: 'M' };
  if (bytes > 0 && bytes % 1024 === 0) return { amount: String(bytes / 1024), unit: 'K' };
  return { amount: m[1], unit: '' };
}

export function formatSize(amount: string, unit: SizeUnit): string {
  const n = amount.trim();
  return /^\d+$/.test(n) ? `${n}${unit}` : '';
}

export function sizeInBytes(value: string): number | null {
  const m = /^(\d+)([KMG]?)$/i.exec(value.trim());
  if (!m) return null;
  const scale = { '': 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3 }[m[2].toUpperCase() as '' | 'K' | 'M' | 'G'];
  return Number(m[1]) * scale;
}
