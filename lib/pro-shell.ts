/**
 * Whether the Pro shell is on screen in this window: then a message, a document or a page
 * opens in one of its tabs. Module state rather than the setting, which is also on in a
 * window too narrow for the shell.
 */
let shells = 0;

export function noteProShell(): () => void {
  shells += 1;
  return () => { shells -= 1; };
}

export function isProShellUp(): boolean {
  return shells > 0;
}
