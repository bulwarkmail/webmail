import { useEffect } from 'react';
import { create } from 'zustand';

interface AdminUnsavedState {
  /** Sections of the admin panel that hold edits nobody has saved yet. */
  dirty: Record<string, true>;
  /** What to run once the admin chooses "Leave" in the prompt. */
  pendingLeave: (() => void) | null;
  /** What to run when the admin chooses to stay, for a caller that waits for the answer. */
  pendingStay: (() => void) | null;
  /** The one section the pending leave discards, or null for all of them. */
  pendingScope: string | null;
  setDirty: (id: string, dirty: boolean) => void;
  /**
   * Runs `action` now, or asks first when something is unsaved (#1255).
   * With `scope`, only that section's edits count, for leaving a nested
   * panel while the section around it stays mounted. A question that another
   * one takes the place of is answered with staying.
   */
  requestLeave: (action: () => void, scope?: string, stay?: () => void) => void;
  confirmLeave: () => void;
  cancelLeave: () => void;
}

export const useAdminUnsavedStore = create<AdminUnsavedState>()((set, get) => ({
  dirty: {},
  pendingLeave: null,
  pendingStay: null,
  pendingScope: null,
  setDirty: (id, dirty) => {
    const current = get().dirty;
    if (dirty === (id in current)) return;
    const next = { ...current };
    if (dirty) next[id] = true;
    else delete next[id];
    set({ dirty: next });
  },
  requestLeave: (action, scope, stay) => {
    const dirty = get().dirty;
    if (scope ? !(scope in dirty) : Object.keys(dirty).length === 0) {
      action();
      return;
    }
    const replaced = get().pendingStay;
    set({ pendingLeave: action, pendingStay: stay ?? null, pendingScope: scope ?? null });
    replaced?.();
  },
  confirmLeave: () => {
    const { pendingLeave: action, pendingScope: scope, dirty } = get();
    // Clear first: the action unmounts the dirty section, and a hard
    // navigation must not trip the beforeunload prompt a second time.
    let next: Record<string, true> = {};
    if (scope) {
      next = { ...dirty };
      delete next[scope];
    }
    set({ pendingLeave: null, pendingStay: null, pendingScope: null, dirty: next });
    action?.();
  },
  cancelLeave: () => {
    const stay = get().pendingStay;
    set({ pendingLeave: null, pendingStay: null, pendingScope: null });
    stay?.();
  },
}));

export const selectHasUnsaved = (s: AdminUnsavedState) => Object.keys(s.dirty).length > 0;

/** Reports a section's unsaved edits to the admin layout's leave prompt. */
export function useAdminUnsavedChanges(id: string, dirty: boolean) {
  const setDirty = useAdminUnsavedStore((s) => s.setDirty);
  useEffect(() => {
    setDirty(id, dirty);
  }, [id, dirty, setDirty]);
  useEffect(() => () => setDirty(id, false), [id, setDirty]);
}
