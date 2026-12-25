import type { CrossView, Email } from "@/lib/jmap/types";
import { emailKeyFor } from "@/lib/thread-utils";

/**
 * The two cross views whose filter is the very keyword the read/star actions
 * flip: 'unread' (notKeyword $seen) and 'starred' (hasKeyword $flagged). In
 * those views a just-read / just-unstarred mail no longer matches the query, so
 * a naive push refresh drops it. We keep such rows (see retainedInViewIds).
 * The 'all' view has no keyword filter and needs no retention.
 */
export function retainingCrossView(state: { isUnifiedView: boolean; crossView: CrossView | null }): 'unread' | 'starred' | null {
  if (!state.isUnifiedView) return null;
  return state.crossView === 'unread' || state.crossView === 'starred' ? state.crossView : null;
}

/**
 * Immutably add/remove a row's key (emailKeyFor) from the retain set. Returns the same set instance
 * when nothing changes (op 'none', or a no-op add/remove) to avoid needless
 * re-renders.
 */
export function updateRetainedForView(current: Set<string>, op: 'add' | 'remove' | 'none', key: string): Set<string> {
  if (op === 'none') return current;
  if (op === 'add') {
    if (current.has(key)) return current;
    return new Set(current).add(key);
  }
  if (!current.has(key)) return current;
  const next = new Set(current);
  next.delete(key);
  return next;
}

/**
 * Re-insert rows the user just read/unstarred in an unread/starred cross view
 * that fell out of the fresh keyword-filtered page, keeping them at their prior
 * position so the row updates its status + counter instead of vanishing from
 * under the cursor. Rows genuinely gone (deleted/moved, hence absent from
 * `previous`) are NOT resurrected - only those still present locally are kept.
 * Returns the original `merged` untouched when nothing needs retaining.
 */
export function mergeRetainedRows(previous: Email[], merged: Email[], retainedKeys: Set<string>): Email[] {
  if (retainedKeys.size === 0) return merged;
  const mergedByKey = new Map(merged.map(e => [emailKeyFor(e), e] as const));
  const toRetain = previous.filter(e => retainedKeys.has(emailKeyFor(e)) && !mergedByKey.has(emailKeyFor(e)));
  if (toRetain.length === 0) return merged;

  const previousKeys = new Set(previous.map(emailKeyFor));
  const out: Email[] = [];
  const emitted = new Set<string>();
  // Genuinely new arrivals (not previously loaded) keep their fresh top slot.
  for (const e of merged) {
    const key = emailKeyFor(e);
    if (!previousKeys.has(key)) { out.push(e); emitted.add(key); }
  }
  // Then previous order: fresh copy if the row still matches, retained local
  // copy otherwise. Rows absent from both `merged` and the retain set are the
  // truly-removed ones and get dropped here.
  for (const e of previous) {
    const key = emailKeyFor(e);
    if (emitted.has(key)) continue;
    const fresh = mergedByKey.get(key);
    if (fresh) { out.push(fresh); emitted.add(key); }
    else if (retainedKeys.has(key)) { out.push(e); emitted.add(key); }
  }
  // Any deeper-page rows merged in but not covered above, in merged order.
  for (const e of merged) {
    const key = emailKeyFor(e);
    if (!emitted.has(key)) { out.push(e); emitted.add(key); }
  }
  return out;
}
