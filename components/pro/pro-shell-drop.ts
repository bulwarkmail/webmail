import type { ProPaneId, ProSplitSide } from "@/stores/pro-tab-store";
import { EMAIL_IDS_DRAG_MIME, EMAIL_SOURCES_DRAG_MIME } from "@/lib/email-drag-payload";

/** Custom MIME type used to carry the dragged Pro tab id between handlers. */
export const PRO_TAB_DRAG_MIME = "application/x-pro-tab-id";

/**
 * MIME type sidebar folder rows put on the drag (see MailboxTreeItem in
 * components/layout/sidebar.tsx). Dropping it on a tab strip or a pane opens
 * that folder in its own Pro tab. Payload: JSON `MailboxDragPayload`.
 */
export const MAILBOX_DRAG_MIME = "application/x-mailbox-id";

export interface MailboxDragPayload {
  mailboxId: string;
  /** Display name at drag time - used as the initial tab title. */
  name: string;
  /** Connected-account id the folder was dragged from; null = active account. */
  accountId: string | null;
}

/** Fraction of the body width on each side where a message or a folder makes a split. */
export const SPLIT_EDGE_FRACTION = 1 / 3;
/** How far past the middle a dragged tab goes before its half changes, so that it doesn't flicker there. */
export const MIDDLE_PLAY_PX = 8;

export type ShellDragKind = "tab" | "email" | "folder";

export type BodyDropTarget =
  | { type: "pane"; pane: ProPaneId; side: ProSplitSide }
  | { type: "create-split"; side: ProSplitSide }
  /** The one pane there is, as a tab in front: the whole of it is the target. */
  | { type: "here" }
  | null;

/** Classify a drag by its payload types. Tab drags win over folder/email drags. */
export function dragKindFromTypes(types: readonly string[]): ShellDragKind | null {
  if (types.includes(PRO_TAB_DRAG_MIME)) return "tab";
  if (types.includes(MAILBOX_DRAG_MIME)) return "folder";
  // An ID-only message drag still belongs to the shell, not a composer
  // field. Opening a tab separately requires the scoped message payload.
  if (types.includes(EMAIL_IDS_DRAG_MIME) || types.includes(EMAIL_SOURCES_DRAG_MIME)) return "email";
  return null;
}

/** Which pane renders on a given visual side. */
export function paneOnSide(side: ProSplitSide, splitSide: ProSplitSide): ProPaneId {
  return side === splitSide ? "split" : "main";
}

/**
 * Pure resolution of a body-level drag position to a drop outcome.
 *
 *  - Split active: each side of the divider targets the pane rendered there.
 *    A tab hovering its own pane resolves to null (moving a tab onto the
 *    pane it's already in is a no-op, so no drop affordance is shown).
 *  - No split: a tab lands on the half it is over, a message or a folder only
 *    on the outer thirds - dropping there creates a split on that side, half
 *    and half. In the middle third those open here, as a tab in front. `canCreateSplit` is false when the drag
 *    could never produce two non-empty panes (e.g. dragging the only tab),
 *    which resolves to null so the browser shows no-drop feedback instead
 *    of silently ignoring the gesture.
 */
export function resolveBodyDropTarget(args: {
  /** Horizontal position within the panes container, 0..1. */
  xFrac: number;
  isSplit: boolean;
  splitSide: ProSplitSide;
  /** Where the divider is, as the left side's share. */
  splitRatio?: number;
  kind: ShellDragKind;
  canCreateSplit: boolean;
  /** Over the list or the folders the drag came from: letting go there breaks it off. */
  overSource?: boolean;
  /** For tab drags: the pane the dragged tab currently lives in. */
  draggedTabPane?: ProPaneId | null;
  /** The half shown so far, and how far past the middle it holds (0..1). */
  shownSide?: ProSplitSide | null;
  play?: number;
}): BodyDropTarget {
  const x = Math.min(1, Math.max(0, args.xFrac));

  if (args.isSplit) {
    const side: ProSplitSide = x < (args.splitRatio ?? 0.5) ? "left" : "right";
    const pane = paneOnSide(side, args.splitSide);
    if (args.kind === "tab" && args.draggedTabPane === pane) return null;
    if (args.overSource) return null;
    return { type: "pane", pane, side };
  }

  let side: ProSplitSide | null = null;
  if (args.kind === "tab") {
    const play = args.play ?? 0;
    side = x < 0.5 + (args.shownSide === "left" ? play : args.shownSide === "right" ? -play : 0) ? "left" : "right";
  } else if (x <= SPLIT_EDGE_FRACTION) side = "left";
  else if (x >= 1 - SPLIT_EDGE_FRACTION) side = "right";
  if (!side) return args.overSource ? null : { type: "here" };
  if (!args.canCreateSplit) return null;
  return { type: "create-split", side };
}

/** Parse the mailbox drag payload; returns null for anything malformed. */
export function parseMailboxDragPayload(raw: string): MailboxDragPayload | null {
  try {
    const parsed = JSON.parse(raw) as Partial<MailboxDragPayload> | null;
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.mailboxId !== "string" || parsed.mailboxId.length === 0) return null;
    return {
      mailboxId: parsed.mailboxId,
      name: typeof parsed.name === "string" ? parsed.name : "",
      accountId: typeof parsed.accountId === "string" && parsed.accountId.length > 0
        ? parsed.accountId
        : null,
    };
  } catch {
    return null;
  }
}
