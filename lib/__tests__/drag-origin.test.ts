import { beforeEach, describe, expect, it, vi } from 'vitest';
import { foreignDrag } from './helpers/drag-transfer';

/** Another window of this browser: the module anew, the same storage. */
async function openWindow() {
  vi.resetModules();
  return import('@/lib/drag-origin');
}

describe('where a drag began', () => {
  beforeEach(() => localStorage.clear());

  it('is known to every window of this browser while it lasts', async () => {
    const [first, second] = [await openWindow(), await openWindow()];
    const drag = foreignDrag({});
    first.markDrag(drag, 'alice');
    expect([first.dragOwner(drag), second.dragOwner(drag)]).toEqual(['alice', 'alice']);
    window.dispatchEvent(new Event('dragend'));
    expect([first.dragOwner(drag), second.dragOwner(drag)]).toEqual([null, null]);
    expect(localStorage.getItem('bulwark-drag')).toBeNull();
  });

  it('is no window of this browser for data another page or an earlier drag put there', async () => {
    const here = await openWindow();
    const earlier = foreignDrag({});
    here.markDrag(earlier, 'alice');
    here.markDrag(foreignDrag({}), 'alice');
    expect(here.dragOwner(earlier)).toBeNull();
    expect(here.dragOwner(foreignDrag({ 'application/x-bulwark-drag': 'made-up' }))).toBeNull();
  });
});
