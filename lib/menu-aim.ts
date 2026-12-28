/**
 * The safe area between a menu and its open submenu. The way from an entry to a line
 * far down in the submenu is a diagonal over other entries: while the pointer is on it,
 * those entries neither open nor close anything.
 */

export interface AimPoint { x: number; y: number }
export interface AimBox { left: number; top: number; right: number; bottom: number }

/** How far beside the triangle still counts, in pixels. */
export const AIM_SLACK = 3;
/** Without coming closer for this long, the pointer rests and the entry under it takes over. */
export const AIM_REST_MS = 300;
/** The way is judged from a place this far back at least: single steps are too coarse to have a direction. */
const TRAIL_STEP = 8;

/** How far `at` is from the panel's near edge, seen from `from`: negative past it. */
function gapTo(panel: AimBox, from: AimPoint, at: AimPoint): number {
  return panel.left + panel.right > 2 * from.x ? panel.left - at.x : at.x - panel.right;
}

const isInside = ({ x, y }: AimPoint, box: AimBox) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;

/** Whether `to` is closer to the panel than `from`, inside the triangle from `from` to the panel's two near corners. */
export function aimsAt(from: AimPoint, to: AimPoint, panel: AimBox, slack = AIM_SLACK): boolean {
  const start = gapTo(panel, from, from);
  const left = gapTo(panel, from, to);
  if (start <= 0 || left >= start) return false;
  const share = Math.min(1, (start - left) / start);
  const top = from.y + (panel.top - from.y) * share;
  const bottom = from.y + (panel.bottom - from.y) * share;
  return to.y >= top - slack && to.y <= bottom + slack;
}

/** Follows the pointer and says while it is on its way to a panel. `onEnd` runs when that is over: it got there, or it turned away or rests. */
export class MenuAim {
  active = false;
  // The last two places that are a step apart: one gives the direction at once, both a steady one.
  private older: AimPoint | null = null;
  private newer: AimPoint | null = null;
  private closest = Infinity;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly onEnd: (arrived: boolean) => void) {}

  /** The pointer is at `at`; `panel` is the open submenu, null without one. */
  move(at: AimPoint, panel: AimBox | null): void {
    const { older, newer } = this;
    if (!panel || isInside(at, panel)) this.end(true);
    else if (older && newer && (aimsAt(older, at, panel) || aimsAt(newer, at, panel))) {
      const gap = gapTo(panel, older, at);
      if (!this.active || gap < this.closest) {
        this.closest = gap;
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.end(false), AIM_REST_MS);
      }
      this.active = true;
    } else this.end(false);
    if (!newer) this.older = this.newer = at;
    else if (Math.hypot(at.x - newer.x, at.y - newer.y) >= TRAIL_STEP) {
      this.older = newer;
      this.newer = at;
    }
  }

  /** Forgets the way without anything taking over: a key or a click decided. */
  stop(): void {
    clearTimeout(this.timer);
    this.active = false;
    this.closest = Infinity;
    this.older = this.newer = null;
  }

  private end(arrived: boolean): void {
    if (!this.active) return;
    clearTimeout(this.timer);
    this.active = false;
    this.closest = Infinity;
    this.onEnd(arrived);
  }
}
