/** What a key or a menu line does to the layout, answered by the part on screen that has it. */
export type LayoutCommand = 'quick-filter' | 'reading-pane' | 'side-panel';

const EVENT = 'bulwark:layout-command';

/** True when a part answered. */
export function runLayoutCommand(command: LayoutCommand): boolean {
  return !window.dispatchEvent(new CustomEvent(EVENT, { detail: command, cancelable: true }));
}

/** `run` answers `command`; returns how to stop. */
export function onLayoutCommand(command: LayoutCommand, run: () => void): () => void {
  const listener = (event: Event) => {
    if (event.defaultPrevented || (event as CustomEvent<LayoutCommand>).detail !== command) return;
    event.preventDefault();
    run();
  };
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
