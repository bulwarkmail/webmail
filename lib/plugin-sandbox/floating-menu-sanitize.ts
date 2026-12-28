// Host side of the kit's Menu (ui-kit/menu.tsx): a plugin frame hands over
// the items of a menu, the host draws them in its own document
// (components/plugins/plugin-floating-menu.tsx). This checks a message before
// that happens: a bad id or shape is dropped, sizes are capped, every text is
// plain text of bounded length, an icon is an icon name and nothing else, and
// the trigger's box is clamped to the frame, so a plugin can't place a
// host-drawn menu anywhere on the page.

import type { FloatingDropdownRect, FloatingMenuCloseMsg, FloatingMenuItem, FloatingMenuOpenMsg } from './protocol';

export type FloatingMenuHostMsg = FloatingMenuOpenMsg | FloatingMenuCloseMsg;

export const MAX_MENU_ITEMS = 100;
const MAX_LABEL = 200;
const ID = /^[\w:.-]{1,100}$/;
const ICON = /^[A-Za-z0-9:_-]{1,64}$/;
const KINDS: ReadonlySet<FloatingMenuItem['kind']> = new Set(['item', 'check', 'radio', 'separator', 'header']);

function text(v: unknown, max = MAX_LABEL): string | undefined {
  if (typeof v !== 'string') return undefined;
  // One line of text: control characters (newlines, bidi overrides) go.
  // eslint-disable-next-line no-control-regex
  const clean = v.replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, ' ').trim();
  return clean ? clean.slice(0, max) : undefined;
}

function num(v: unknown, min: number, max: number): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  return Math.min(Math.max(v, min), Math.max(min, max));
}

/** A trigger's box, clamped to the frame. */
export function rectIn(r: unknown, frameW: number, frameH: number): FloatingDropdownRect | null {
  if (!r || typeof r !== 'object') return null;
  const o = r as Record<string, unknown>;
  const left = num(o.left, 0, frameW);
  const top = num(o.top, 0, frameH);
  if (left === null || top === null) return null;
  const bottom = num(o.bottom, top, frameH);
  const width = num(o.width, 0, frameW - left);
  if (bottom === null || width === null) return null;
  return { left, top, bottom, width, height: bottom - top };
}

function item(v: unknown): FloatingMenuItem | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const kind = KINDS.has(o.kind as FloatingMenuItem['kind']) ? o.kind as FloatingMenuItem['kind'] : 'item';
  const id = typeof o.id === 'string' && ID.test(o.id) ? o.id : null;
  if (!id) return null;
  if (kind === 'separator') return { id, kind };
  const label = text(o.label);
  if (!label) return null;
  const out: FloatingMenuItem = { id, kind, label };
  if (kind === 'header') return out;
  if (typeof o.icon === 'string' && ICON.test(o.icon)) out.icon = o.icon;
  const hint = text(o.hint);
  if (hint) out.hint = hint;
  const shortcut = text(o.shortcut, 40);
  if (shortcut) out.shortcut = shortcut;
  if (o.checked === true) out.checked = true;
  if (o.danger === true) out.danger = true;
  if (o.disabled === true) out.disabled = true;
  return out;
}

/**
 * The message as the host may draw it, or null. `frameW` and `frameH` are
 * the frame's size: the trigger's box is clamped into it.
 */
export function sanitizeFloatingMenuMsg(msg: FloatingMenuHostMsg, frameW: number, frameH: number): FloatingMenuHostMsg | null {
  const id = typeof msg?.id === 'string' && ID.test(msg.id) ? msg.id : null;
  if (!id) return null;
  if (msg.type === 'floating-menu-close') return { type: msg.type, id };
  if (msg.type !== 'floating-menu-open') return null;
  const rect = rectIn(msg.rect, frameW, frameH);
  if (!rect || !Array.isArray(msg.items)) return null;
  const items: FloatingMenuItem[] = [];
  const seen = new Set<string>();
  for (const raw of msg.items.slice(0, MAX_MENU_ITEMS)) {
    const clean = item(raw);
    if (!clean || seen.has(clean.id)) continue;
    seen.add(clean.id);
    items.push(clean);
  }
  // A menu with nothing to pick is not drawn.
  if (!items.some((i) => i.kind === 'item' || i.kind === 'check' || i.kind === 'radio')) return null;
  const label = text(msg.label);
  return {
    type: msg.type,
    id,
    rect,
    align: msg.align === 'end' ? 'end' : 'start',
    ...(label ? { label } : {}),
    items,
  };
}
