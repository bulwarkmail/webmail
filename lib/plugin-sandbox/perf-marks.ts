// User Timing marks of the plugin start ("bulwark:plugins:..."), so a probe
// or the browser's performance panel can see where the time between sign-in
// and the first plugin frame goes. A mark costs a few microseconds.

export function markPluginStart(step: string): void {
  try {
    performance.mark(`bulwark:plugins:${step}`);
  } catch {
    // No User Timing here.
  }
}
