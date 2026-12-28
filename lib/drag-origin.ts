import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { isRecord } from '@/lib/is-record';
import { readStoredJson, writeStoredJson } from '@/lib/stored-record';
import { writeText } from '@/lib/browser-storage';
import { generateUUID } from '@/lib/uuid';

/**
 * Where a drag began. What is dragged goes by its id, and ids repeat across accounts; any
 * page can put data of any type on a drag. So a drag of this app carries a number, and the
 * windows of this browser find under it what the ids belong to. A drop that finds nothing
 * is not from here.
 */

const DRAG_ID_MIME = 'application/x-bulwark-drag';
/** In localStorage, for the other windows, and only while the drag lasts. */
export const DRAG_KEY = 'bulwark-drag';

interface Drag {
  id: string;
  owner: string;
}

/** Of this window, for a browser that keeps no storage. */
let own: Drag | null = null;

const stored = (): Drag | null => {
  const drag = readStoredJson<unknown>(DRAG_KEY);
  return isRecord(drag) && typeof drag.id === 'string' && typeof drag.owner === 'string' ? { id: drag.id, owner: drag.owner } : null;
};

/** On dragstart. `owner`: what the dragged ids belong to, as the drop compares it. */
export function markDrag(transfer: DataTransfer, owner: string): void {
  const drag = { id: generateUUID(), owner };
  own = drag;
  writeStoredJson(DRAG_KEY, drag);
  transfer.setData(DRAG_ID_MIME, drag.id);
  window.addEventListener('dragend', () => {
    if (own === drag) own = null;
    if (stored()?.id === drag.id) writeText(DRAG_KEY, null);
  }, { capture: true, once: true });
}

/** On drop: what the dragged ids belong to; null for a drag that began in no window of this browser. */
export function dragOwner(transfer: DataTransfer): string | null {
  const id = transfer.getData(DRAG_ID_MIME);
  if (!id) return null;
  return [own, stored()].find((drag) => drag?.id === id)?.owner ?? null;
}

/** The login that ids without one belong to in this window. */
export function activeLogin(): string {
  return useAuthStore.getState().activeAccountId ?? useAccountStore.getState().activeAccountId ?? '';
}

/**
 * Whether what this window lists under a dragged id is what was dragged. An id in a list
 * of several logins names its login; any other is of the login that was active where it was dragged.
 */
export function isDraggedItem(transfer: DataTransfer, item: { localAccountId?: string } | undefined): boolean {
  const owner = dragOwner(transfer);
  return owner !== null && !!item && (!!item.localAccountId || owner === activeLogin());
}
