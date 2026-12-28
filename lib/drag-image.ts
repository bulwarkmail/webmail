/**
 * Shows `text` next to the pointer while it is dragged. The browser takes a
 * picture of an element out of sight, which goes in the next frame. `styles`
 * (CSS declarations) come after the common ones and win.
 */
export function setTextDragImage(dataTransfer: DataTransfer, text: string, styles = ''): void {
  const preview = document.createElement('div');
  preview.style.cssText = `
    position: fixed; top: -9999px; left: 0; z-index: 9999;
    padding: 8px 16px; border-radius: 8px;
    background-color: var(--color-primary, #3b82f6);
    color: var(--color-primary-foreground, #ffffff);
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
    font-size: 14px; font-weight: 500;
    white-space: nowrap; pointer-events: none;
    ${styles}
  `;
  preview.textContent = text;
  document.body.appendChild(preview);
  dataTransfer.setDragImage(preview, 0, 0);
  requestAnimationFrame(() => preview.remove());
}
