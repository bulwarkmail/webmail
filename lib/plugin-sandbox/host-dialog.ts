// Process-wide queue for plugin-requested host dialogs (confirm / alert /
// prompt). The sandboxed plugin posts a `ui.confirm`/`ui.prompt` API request;
// the host enqueues a dialog here and resolves the awaited Promise after the
// user acts. The `PluginDialogHost` component subscribes and renders one dialog
// at a time. Prompts collect one or more (optionally masked) text fields so a
// plugin never has to fall back to the sandbox-blocked `window.prompt`.

import type { AnchorRect, PopoverSide } from './dialog-anchor';
import { answerNoter, takeAnswer } from './confirm-memory';
import { generateUUID } from '../uuid';
import { createListeners } from '../listeners';

export type DialogKind = 'confirm' | 'alert' | 'prompt' | 'custom';

export interface PromptField {
  /** Key the field's value is returned under. */
  name: string;
  label: string;
  /** `password` masks the input; defaults to `text`. */
  type?: 'text' | 'password';
  placeholder?: string;
  /** Submit is blocked until every required field is non-empty. */
  required?: boolean;
}

/** A confirm or alert with a checkbox: which button, and the box's state. */
export interface DialogChoice {
  confirmed: boolean;
  checked: boolean;
}

/**
 * What a prompt's validator says about the values: null when they are fine,
 * else a message under the fields, or messages per field name.
 */
export type PromptVerdict = string | Record<string, string> | null;

export interface DialogRequest {
  id: string;
  /**
   * For `kind === 'custom'`: the plugin's frame fills the dialog, which is as
   * tall as the window lets it be (at most 640 px), instead of growing with
   * its content. For chats, whose input stays at the bottom.
   */
  fill?: boolean;
  pluginId: string;
  kind: DialogKind;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** When true, confirm button uses destructive styling. */
  danger?: boolean;
  /** Fields to collect, for `kind === 'prompt'`. */
  fields?: PromptField[];
  /**
   * Confirm and alert: a list shown under the message, one line each (the
   * recipients of a reply to all, the files that will go out).
   */
  items?: string[];
  /** Confirm and alert: a smaller second paragraph under the list. */
  detail?: string;
  /**
   * Confirm and alert: a checkbox above the buttons ("Always trust this
   * site"). The dialog then resolves to a DialogChoice.
   */
  checkbox?: { label: string; checked: boolean };
  /**
   * Confirm and alert: a link under the text. `open` opens it the way
   * ui.openExternalUrl does (through other plugins' link checks, in a new
   * tab); the dialog stays open.
   */
  link?: { label: string; url: string; open: () => void };
  /**
   * Prompt: asked with the values on submit before the dialog closes; what
   * it answers is shown in the dialog and the dialog stays open. The
   * plugin's own code runs it (runtime: ui.prompt `validate`).
   */
  validate?: (values: Record<string, string>) => Promise<PromptVerdict>;
  /**
   * For `kind === 'custom'`: the plugin's own slot name to render in place of
   * the confirm/prompt body, and the props to pass it. Unlike every other
   * slot mount, this one renders inside `PluginDialogHost`'s real
   * `position: fixed; inset: 0` container at the app root - not a small,
   * CSS-constrained row - so it's the only way a plugin can show a large,
   * fully custom, genuinely clickable UI (see PR discussion / the
   * webdav-storage plugin's folder browser for why this exists at all: a
   * prompt-loop UI works but nobody wants to type folder numbers).
   */
  slot?: string;
  extraProps?: Record<string, unknown>;
  /** Optional width override in px for the dialog box (custom kind only). */
  width?: number;
  /**
   * Custom kind only: draw the dialog as a popover next to this place (the
   * control whose activation led to it, the calling frame, or a spot the
   * plugin names inside that frame; see dialog-anchor.ts) instead of
   * centred. Measured by the host; a spot the plugin names is clamped to
   * its own frame, so it never points elsewhere on the page.
   */
  anchor?: AnchorRect;
  /**
   * Which side of `anchor` the popover stands at: `end` for `anchor: 'frame'`
   * (beside the calling frame, bottoms lined up), else below.
   */
  anchorSide?: PopoverSide;
  /**
   * Confirms of several plugins asked during one send, drawn as one dialog
   * with a section per plugin, each named (gatherConfirms). The dialog's own
   * title and buttons are the host's; one answer goes to all of them.
   */
  sections?: DialogSection[];
  /**
   * A question of the host's own whose yes lasts: the focus starts on Cancel,
   * Enter answers only from a button, and nothing counts until the question has
   * been in view for a moment (use-answer-guard.ts).
   */
  guarded?: boolean;
  /**
   * Called when the dialog closes: confirm/alert give a boolean (with a
   * checkbox: a DialogChoice), prompt a name→value map on submit, or `null`
   * when cancelled.
   */
  resolve: (result: unknown) => void;
}

/** One plugin's confirm inside a gathered dialog. */
export interface DialogSection {
  pluginId: string;
  title: string;
  message: string;
  items?: string[];
  detail?: string;
  danger?: boolean;
}

/** The host's own id for a gathered dialog (not a plugin's). */
export const GATHERED_DIALOG_ID = 'host:send-checks';

/**
 * The most a dialog shows of what a plugin hands it. Longer texts are cut,
 * not refused, so a plugin that passes a long list keeps working; without a
 * limit one call could keep the page busy for minutes.
 */
export const MAX_DIALOG_TITLE = 1000;
export const MAX_DIALOG_MESSAGE = 20_000;
/** A button's label, and a prompt field's name, label and placeholder. */
export const MAX_DIALOG_LABEL = 500;
export const MAX_PROMPT_FIELDS = 100;
/** Lines in a confirm's or alert's list. */
export const MAX_DIALOG_ITEMS = 100;
/** The width a custom dialog may ask for, in px. */
export const MIN_DIALOG_WIDTH = 280;
export const MAX_DIALOG_WIDTH = 1200;

function cutText(value: unknown, max: number): string {
  const text = typeof value === 'string' ? value : String(value ?? '');
  return text.length > max ? text.slice(0, max) : text;
}

/** The request with its texts, fields and width brought within the limits above. */
function withinLimits(req: Omit<DialogRequest, 'id'>): Omit<DialogRequest, 'id'> {
  const out: Omit<DialogRequest, 'id'> = {
    ...req,
    title: cutText(req.title, MAX_DIALOG_TITLE),
    message: cutText(req.message, MAX_DIALOG_MESSAGE),
  };
  if (req.confirmLabel !== undefined) out.confirmLabel = cutText(req.confirmLabel, MAX_DIALOG_LABEL);
  if (req.cancelLabel !== undefined) out.cancelLabel = cutText(req.cancelLabel, MAX_DIALOG_LABEL);
  if (req.items) out.items = req.items.slice(0, MAX_DIALOG_ITEMS).map((item) => cutText(item, MAX_DIALOG_LABEL));
  if (req.detail !== undefined) out.detail = cutText(req.detail, MAX_DIALOG_MESSAGE);
  if (req.checkbox) out.checkbox = { label: cutText(req.checkbox.label, MAX_DIALOG_LABEL), checked: req.checkbox.checked === true };
  if (req.link) out.link = { ...req.link, label: cutText(req.link.label, MAX_DIALOG_LABEL) };
  if (req.fields) {
    out.fields = req.fields.slice(0, MAX_PROMPT_FIELDS).map((field) => ({
      name: cutText(field.name, MAX_DIALOG_LABEL),
      label: cutText(field.label, MAX_DIALOG_LABEL),
      type: field.type === 'password' ? 'password' : 'text',
      placeholder: field.placeholder === undefined ? undefined : cutText(field.placeholder, MAX_DIALOG_LABEL),
      required: field.required === true,
    }));
  }
  if (req.width !== undefined) {
    out.width = Number.isFinite(req.width) ? Math.min(MAX_DIALOG_WIDTH, Math.max(MIN_DIALOG_WIDTH, req.width)) : undefined;
  }
  return out;
}

const queue: DialogRequest[] = [];
const listeners = createListeners();

/** How many dialogs one plugin may open per minute. */
export const MAX_DIALOGS_PER_MINUTE = 20;
const recentByPlugin = new Map<string, number[]>();

export class DialogLimitError extends Error {}

/**
 * Queue a dialog. A plugin gets one dialog at a time and a limited number
 * per minute: with neither limit, a plugin that opens dialogs in a loop
 * covers the whole app and the user can't reach Settings to turn it off.
 * What one dialog holds is cut to the limits above.
 */
export function enqueueDialog(req: Omit<DialogRequest, 'id'>): { id: string } {
  // One dialog per plugin, except that a plugin's own large dialog (custom)
  // may ask one confirm/alert/prompt on top of itself ("Discard changes?").
  const open = queue.filter((d) => d.pluginId === req.pluginId);
  const overCustom = open.length === 1 && open[0].kind === 'custom' && req.kind !== 'custom';
  if (open.length > 0 && !overCustom) {
    throw new DialogLimitError('This plugin already has a dialog open');
  }
  const now = Date.now();
  const recent = (recentByPlugin.get(req.pluginId) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= MAX_DIALOGS_PER_MINUTE) {
    throw new DialogLimitError('This plugin opened too many dialogs; try again in a minute');
  }
  recent.push(now);
  recentByPlugin.set(req.pluginId, recent);
  const entry: DialogRequest = { ...withinLimits(req), id: generateUUID() };
  queue.push(entry);
  listeners.notify();
  return { id: entry.id };
}

export function head(): DialogRequest | null {
  return queue[0] ?? null;
}

/**
 * A confirm/alert/prompt a plugin opened on top of its own custom dialog,
 * when that custom dialog is the one showing. Drawn above it; the custom
 * dialog stays open (and its iframe keeps its state) underneath.
 */
export function overlay(): DialogRequest | null {
  const base = queue[0];
  if (!base || base.kind !== 'custom') return null;
  return queue.find((d, i) => i > 0 && d.pluginId === base.pluginId && d.kind !== 'custom') ?? null;
}

export function resolveHead(result: unknown): void {
  const entry = queue.shift();
  if (!entry) return;
  try { entry.resolve(result); } catch { /* ignore */ }
  listeners.notify();
}

/**
 * Resolve one specific dialog. A custom dialog's onResult uses this, so a
 * second call after it closed can't answer whatever dialog came next.
 */
export function resolveDialog(id: string, result: unknown): void {
  const idx = queue.findIndex((d) => d.id === id);
  if (idx < 0) return;
  const [entry] = queue.splice(idx, 1);
  try { entry.resolve(result); } catch { /* ignore */ }
  listeners.notify();
}

/** Forget rate-limit history (tests). */
export function resetDialogLimits(): void {
  recentByPlugin.clear();
}

/** The "cancelled" result for a given dialog kind (null for prompt/custom, else false). */
function cancelledResult(kind: DialogKind): unknown {
  return kind === 'prompt' || kind === 'custom' ? null : false;
}

/** Cancel every pending dialog for a plugin (called on unload). */
export function cancelForPlugin(pluginId: string): void {
  let changed = false;
  for (let i = queue.length - 1; i >= 0; i--) {
    if (queue[i].pluginId === pluginId) {
      const entry = queue[i];
      queue.splice(i, 1);
      try { entry.resolve(cancelledResult(entry.kind)); } catch { /* ignore */ }
      changed = true;
    }
  }
  if (changed) listeners.notify();
}

let accountClosings = 0;

/** How often a change of account closed dialogs: another number after a wait, and an answer from then may not be the user's. */
export function dialogsClosedByAccount(): number {
  return accountClosings;
}

/**
 * Close every plugin's dialogs, also the confirms held during a send, each
 * answered as if the user had closed it. For a change of account: a dialog
 * is about the account it was opened in, while what the plugin does with the
 * answer goes to the active one.
 */
export function cancelAllDialogs(): void {
  // The one on top first, as a user would.
  const open = queue.splice(0).reverse();
  const held = gathering?.held.splice(0) ?? [];
  if (open.length === 0 && held.length === 0) return;
  accountClosings++;
  for (const entry of open) {
    try { entry.resolve(cancelledResult(entry.kind)); } catch { /* ignore */ }
  }
  for (const h of held) h.resolve(false);
  listeners.notify();
}

/** Calls waiting on a prompt the host can't see, per plugin (see holdForUser). */
const userHolds = new Map<string, number>();

/**
 * The plugin is waiting on the user somewhere other than these dialogs, such as a
 * smart card's PIN prompt from the OS. It counts as an open dialog for the hook timer
 * until the returned function is called. Nothing is drawn for it.
 */
export function holdForUser(pluginId: string): () => void {
  userHolds.set(pluginId, (userHolds.get(pluginId) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (userHolds.get(pluginId) ?? 1) - 1;
    if (left > 0) userHolds.set(pluginId, left);
    else userHolds.delete(pluginId);
    listeners.notify();
  };
}

/** Whether the plugin has a dialog showing or waiting in the queue, or a hold. */
export function hasDialogFor(pluginId: string): boolean {
  return userHolds.has(pluginId) || queue.some((d) => d.pluginId === pluginId || d.sections?.some((x) => x.pluginId === pluginId))
    || !!gathering?.held.some((h) => h.req.pluginId === pluginId);
}

// ─── Confirms gathered during a send ──────────────────────────
//
// The plugins' send checks (onBeforeEmailSend) ran one after another, and
// each that asked showed its own dialog: with External Mail Warning and Send
// Checks on, one message got two confirmations. They now run together
// (plugin-hook-bus.ts interceptOutcomeTogether), and a plain confirm one of
// them asks is held here until every check still running is waiting on one;
// then they show as one dialog, a section per plugin, and one answer goes to
// all. Alone, a confirm shows as it always did. Alerts, prompts, a confirm
// with a checkbox or a link, and custom dialogs are not held.

interface Held {
  req: Omit<DialogRequest, 'id' | 'resolve'>;
  resolve: (result: boolean) => void;
}

let gathering: { pluginIds: Set<string>; held: Held[]; onHeld: () => void } | null = null;

export interface ConfirmGathering {
  /** Plugins waiting on a held confirm. */
  waiting(): number;
  /** Show what is held: one plugin's confirm as it is, several as one dialog. */
  flush(): void;
  /** Answer what is held with no (the send stopped already). */
  cancel(): void;
  /** Stop holding; what is still held is shown. */
  end(): void;
}

/**
 * Hold the plain confirms of `pluginIds` from now until end(). `onHeld` runs
 * after each one is held. A gathered dialog's title and button words are the
 * host's (plugin-dialog-host.tsx), unless the plugins' button words agree.
 */
export function gatherConfirms(pluginIds: readonly string[], onHeld: () => void): ConfirmGathering {
  const mine = { pluginIds: new Set(pluginIds), held: [] as Held[], onHeld };
  gathering = mine;
  const take = () => {
    const held = mine.held.splice(0);
    listeners.notify();
    return held;
  };
  const flush = () => {
    const held = take();
    if (held.length === 0) return;
    if (held.length === 1) {
      const [only] = held;
      try { enqueueDialog({ ...only.req, resolve: (r) => only.resolve(r === true) }); } catch { only.resolve(false); }
      return;
    }
    const sections: DialogSection[] = held.map(({ req }) => ({
      pluginId: req.pluginId, title: req.title, message: req.message,
      ...(req.items?.length ? { items: req.items } : {}),
      ...(req.detail ? { detail: req.detail } : {}),
      ...(req.danger ? { danger: true } : {}),
    }));
    // The plugins' own button words when they agree ("Send anyway"), else the host's.
    const labels = new Set(held.map(({ req }) => req.confirmLabel ?? ''));
    const label = labels.size === 1 && [...labels][0] ? [...labels][0] : undefined;
    try {
      enqueueDialog({
        pluginId: GATHERED_DIALOG_ID, kind: 'confirm', title: '', message: '', ...(label ? { confirmLabel: label } : {}),
        danger: held.some(({ req }) => req.danger), sections,
        resolve: (r) => { for (const h of held) h.resolve(r === true); },
      });
    } catch {
      for (const h of held) h.resolve(false);
    }
  };
  return {
    waiting: () => mine.held.length,
    flush,
    cancel: () => { for (const h of take()) h.resolve(false); },
    end: () => {
      if (gathering === mine) gathering = null;
      flush();
    },
  };
}

/**
 * Held instead of shown when it is a plain confirm a plugin of the running
 * gathering asks. A question of the host's own never is: its answer can last
 * (an address the plugin may forward to from then on), and the gathered
 * dialog's one button answers "send this message".
 */
function hold(req: Omit<DialogRequest, 'id' | 'resolve'>): Promise<boolean> | null {
  const g = gathering;
  if (!g || req.kind !== 'confirm' || !g.pluginIds.has(req.pluginId) || req.checkbox || req.link) return null;
  if (g.held.some((h) => h.req.pluginId === req.pluginId)) return null;
  return new Promise<boolean>((resolve) => {
    g.held.push({ req: withinLimits(req as Omit<DialogRequest, 'id'>), resolve });
    listeners.notify();
    g.onHeld();
  });
}

/**
 * Calls `cb` once the plugin has no dialog left in the queue (right away if it
 * has none). Returns a function that drops the callback.
 */
export function whenNoDialogFor(pluginId: string, cb: () => void): () => void {
  if (!hasDialogFor(pluginId)) {
    cb();
    return () => {};
  }
  const unsubscribe = subscribe(() => {
    if (hasDialogFor(pluginId)) return;
    unsubscribe();
    cb();
  });
  return unsubscribe;
}

export const subscribe = listeners.subscribe;

/**
 * Internal helper used by host-api to convert a confirm/alert `enqueueDialog`
 * call into a boolean Promise the plugin-side `await` can land on.
 */
export function awaitDialog(req: Omit<DialogRequest, 'id' | 'resolve'>): Promise<boolean> {
  if (req.kind !== 'confirm') return ask(req);
  if (takeAnswer(req)) return Promise.resolve(true);
  const note = answerNoter(req);
  const answer = hold(req) ?? ask(req);
  void answer.then((yes) => { if (yes) note(true); }, () => {});
  return answer;
}

/**
 * A question the host itself asks on behalf of a plugin: always a dialog of its
 * own, and `guarded`, as its yes can last.
 */
export function awaitHostQuestion(req: Omit<DialogRequest, 'id' | 'resolve'>): Promise<boolean> {
  return ask({ ...req, guarded: true });
}

function ask(req: Omit<DialogRequest, 'id' | 'resolve'>): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    enqueueDialog({ ...req, resolve: (r) => resolve(r === true) });
  });
}
// (enqueueDialog throws synchronously inside the executor, which rejects
// the promise, so the plugin's await sees the limit error.)

/**
 * A confirm or alert with a checkbox: which button the user pressed and the
 * box's state then. Closed without a button (Escape, the plugin turned off):
 * not confirmed, the box as it was set up.
 */
export function awaitChoice(req: Omit<DialogRequest, 'id' | 'resolve'> & { checkbox: { label: string; checked: boolean } }): Promise<DialogChoice> {
  const given = req.kind === 'confirm' ? takeAnswer(req) : null;
  if (given) return Promise.resolve(given.answer as DialogChoice);
  const note = answerNoter(req);
  return new Promise<DialogChoice>((answered) => {
    const resolve = (choice: DialogChoice) => {
      if (choice.confirmed && req.kind === 'confirm') note(choice);
      answered(choice);
    };
    enqueueDialog({
      ...req,
      resolve: (r) => {
        if (r && typeof r === 'object' && 'confirmed' in r) {
          const choice = r as DialogChoice;
          resolve({ confirmed: choice.confirmed === true, checked: choice.checked === true });
        } else {
          resolve({ confirmed: r === true, checked: req.checkbox.checked === true });
        }
      },
    });
  });
}

/**
 * Prompt variant of `awaitDialog`: resolves to the collected name→value map on
 * submit, or `null` when the user cancels/dismisses.
 */
export function awaitPrompt(req: Omit<DialogRequest, 'id' | 'resolve'>): Promise<Record<string, string> | null> {
  return new Promise((resolve) => {
    enqueueDialog({ ...req, resolve: (r) => resolve(r && typeof r === 'object' ? (r as Record<string, string>) : null) });
  });
}

/**
 * Custom variant: renders the given plugin slot inside PluginDialogHost's
 * real full-screen container instead of a confirm/prompt form. Resolves to
 * whatever value the slot component passes to its `onResult` prop (an
 * ordinary callback, marshalled across the iframe boundary the same way
 * `composer-attachment-source`'s `onAttach` is), or `null` if the user
 * closes the dialog (X button / Escape) without calling it.
 */
export function awaitCustomDialog(req: Omit<DialogRequest, 'id' | 'resolve' | 'kind'>): Promise<unknown> {
  return new Promise((resolve) => {
    enqueueDialog({ ...req, kind: 'custom', resolve });
  });
}
