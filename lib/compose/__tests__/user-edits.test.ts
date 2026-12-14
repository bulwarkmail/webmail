import { afterEach, describe, expect, it, vi } from 'vitest';
import { watchUserEdits } from '../user-edits';

// #2130: what the user does counts as an edit for the composer whose fields
// or menus they use, not for every composer that is sending (two Pro tabs).

function composer(name: string) {
  const root = document.createElement('div');
  root.dataset.name = name;
  root.innerHTML = '<input class="to" /><button class="attach">Attach</button>';
  document.body.append(root);
  return root;
}
function popup(role: 'menu' | 'listbox', id?: string) {
  const el = document.createElement('div');
  el.setAttribute('role', role);
  if (id) el.id = id;
  el.innerHTML = '<div class="item">Pick</div>';
  document.body.append(el);
  return el.querySelector<HTMLElement>('.item')!;
}

afterEach(() => { document.body.innerHTML = ''; });

describe('watchUserEdits', () => {
  it('counts typing in its own fields and not in another composer', () => {
    const sending = composer('sending');
    const other = composer('other');
    const onEdit = vi.fn();
    const stop = watchUserEdits(sending, onEdit);
    other.querySelector('input')!.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onEdit).not.toHaveBeenCalled();
    sending.querySelector('input')!.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onEdit).toHaveBeenCalledTimes(1);
    stop();
  });

  it("counts a pick in another composer's suggestion list only for that composer", () => {
    const sending = composer('sending');
    const other = composer('other');
    // Both tabs' To fields name their list the same way; only the one typing names it now.
    other.querySelector('input')!.setAttribute('aria-controls', 'autocomplete-to');
    const item = popup('listbox', 'autocomplete-to');
    const forSending = vi.fn();
    const forOther = vi.fn();
    const stopSending = watchUserEdits(sending, forSending);
    const stopOther = watchUserEdits(other, forOther);
    item.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(forSending).not.toHaveBeenCalled();
    expect(forOther).toHaveBeenCalledTimes(1);
    stopSending();
    stopOther();
  });

  it('counts a pick in a menu the composer opened, and not in one another composer opened', () => {
    const sending = composer('sending');
    const other = composer('other');
    const onEdit = vi.fn();
    const stop = watchUserEdits(sending, onEdit);
    const item = popup('menu');

    other.querySelector('.attach')!.setAttribute('data-menu-opener', '');
    item.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onEdit).not.toHaveBeenCalled();

    other.querySelector('.attach')!.removeAttribute('data-menu-opener');
    sending.querySelector('.attach')!.setAttribute('data-menu-opener', '');
    item.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onEdit).toHaveBeenCalledTimes(1);
    stop();
  });

  it('still counts a popup that names no opener', () => {
    const sending = composer('sending');
    const onEdit = vi.fn();
    const stop = watchUserEdits(sending, onEdit);
    popup('listbox').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(onEdit).toHaveBeenCalledTimes(1);
    stop();
  });
});
