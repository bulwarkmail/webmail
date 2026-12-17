import { isInaccessible } from '@testing-library/react';
import { computeAccessibleName } from 'dom-accessibility-api';

// A folder tab with its reader has a few hundred buttons, and getByRole works
// out the accessible name of each one: a lookup took about 80 ms. These find
// the same elements and work out names only for the ones that can match.

const normalize = (text: string) => text.replace(/\s+/g, ' ').trim();

function isButton(el: Element): boolean {
  const role = el.getAttribute('role');
  return role === null ? el.tagName === 'BUTTON' : role.split(' ')[0] === 'button';
}

/** The message list's rows (a div with role="button" and a tabindex) on screen whose name matches, in page order. */
export function listRows(name: RegExp): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('div[role="button"][tabindex]')]
    .filter((el) => !isInaccessible(el) && name.test(normalize(computeAccessibleName(el))));
}

/** Whether `name` can be the element's accessible name: it is in its label, title or text, or another element labels it. */
function mayBeNamed(el: Element, name: string): boolean {
  return el.hasAttribute('aria-labelledby')
    || [el.getAttribute('aria-label'), el.getAttribute('title'), el.textContent].some((text) => text?.includes(name));
}

/** The one button on screen named `name`, as getByRole('button', { name }) finds it. */
export function buttonNamed(name: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('button, [role~="button"]')]
    .filter((el) => isButton(el) && mayBeNamed(el, name) && !isInaccessible(el) && normalize(computeAccessibleName(el)) === name);
  if (found.length !== 1) throw new Error(`Expected one button named "${name}", found ${found.length}`);
  return found[0];
}
