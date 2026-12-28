import { renderToString } from 'react-dom/server';

/** The markup the server sends for an element, in a container of its own. */
export function html(element: React.ReactElement): HTMLElement {
  const container = document.createElement('div');
  container.innerHTML = renderToString(element);
  return container;
}
