import { isInaccessible } from '@testing-library/react';
import { computeAccessibleName } from 'dom-accessibility-api';

// getByRole('button', { name }) works out the role of every element on the
// page and the name of every button. On the whole Contacts page one lookup
// took up to 100 ms. These look only at elements that can be a button and
// work out names only for the ones whose text can hold the name, so they
// find the same buttons, as getByRole would, a lot faster.

type Name = string | RegExp;

const normalize = (text: string) => text.replace(/\s+/g, ' ').trim();

function isButton(el: Element): boolean {
  const role = el.getAttribute('role');
  return role === null ? el.tagName === 'BUTTON' : role.split(' ')[0] === 'button';
}

/** Whether a string `name` can be the element's accessible name, before working it out. */
function mayBeNamed(el: Element, name: Name): boolean {
  if (typeof name !== 'string') return true;
  return el.hasAttribute('aria-labelledby')
    || [el.getAttribute('aria-label'), el.getAttribute('title'), el.textContent].some((text) => text?.includes(name));
}

function matches(el: Element, name: Name): boolean {
  const accessible = normalize(computeAccessibleName(el));
  return typeof name === 'string' ? accessible === name : name.test(accessible);
}

/** Every button on screen in `root` named `name`, in page order, as queryAllByRole('button', { name }) finds them. */
export function queryButtons(name: Name, root: ParentNode = document.body): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('button, [role~="button"]')]
    .filter((el) => isButton(el) && mayBeNamed(el, name) && !isInaccessible(el) && matches(el, name));
}

/** The one button named `name`, as getByRole('button', { name }) finds it. */
export function button(name: Name, root?: ParentNode): HTMLElement {
  const found = queryButtons(name, root);
  if (found.length !== 1) throw new Error(`Expected one button named ${String(name)}, found ${found.length}`);
  return found[0];
}

/** The buttons named `name`, at least one, as getAllByRole('button', { name }) finds them. */
export function buttons(name: Name, root?: ParentNode): HTMLElement[] {
  const found = queryButtons(name, root);
  if (found.length === 0) throw new Error(`Expected a button named ${String(name)}, found none`);
  return found;
}

/** The button named `name`, or null, as queryByRole('button', { name }) finds it. */
export function queryButton(name: Name, root?: ParentNode): HTMLElement | null {
  const found = queryButtons(name, root);
  if (found.length > 1) throw new Error(`Expected at most one button named ${String(name)}, found ${found.length}`);
  return found[0] ?? null;
}
