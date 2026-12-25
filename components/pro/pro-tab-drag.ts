import { dragKindFromTypes } from "./pro-shell-drop";

/** On the page while a tab, a message or a folder is dragged over it (app/globals.css): frames let the drag through to what is around them. */
const DRAGGING = "data-tab-drag";

/**
 * A dragged tab carries its address, for the browser's own tab bar. Nothing in the app takes
 * that: a text field would paste it, and dropped anywhere else the browser would leave the app
 * for it. The strips and the panes under them take the tab itself (app/[locale]/pro); in the
 * rest of the window, and in Bulwark's other windows, it can't be dropped.
 */
export function watchTabDrags(): () => void {
  const kindOf = (event: DragEvent) => dragKindFromTypes(Array.from(event.dataTransfer?.types ?? []));
  const over = () => document.documentElement.setAttribute(DRAGGING, "");
  const done = () => document.documentElement.removeAttribute(DRAGGING);
  const refuse = (event: DragEvent) => {
    const kind = kindOf(event);
    if (!kind) return;
    if (event.type === "drop") done();
    else over();
    if (kind !== "tab") return;
    const panes = document.querySelector("[data-tab-strips]")?.parentElement;
    if (event.target instanceof Node && panes?.contains(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer!.dropEffect = "none";
  };
  const left = (event: DragEvent) => { if (!event.relatedTarget) done(); };
  // On the way down: an editor under the pointer would take the text before anybody else is asked.
  window.addEventListener("dragover", refuse, true);
  window.addEventListener("drop", refuse, true);
  window.addEventListener("dragleave", left, true);
  window.addEventListener("dragend", done, true);
  return () => {
    done();
    window.removeEventListener("dragover", refuse, true);
    window.removeEventListener("drop", refuse, true);
    window.removeEventListener("dragleave", left, true);
    window.removeEventListener("dragend", done, true);
  };
}
