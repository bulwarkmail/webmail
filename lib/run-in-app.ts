import { parkAppCommand, requestAppCommand, type AppCommand } from "@/lib/app-commands";
import { navigateInApp } from "@/lib/plugin-sandbox/page-navigation";
import { isProShellUp } from "@/lib/pro-shell";
import { useProTabStore, type ProAppTabKind } from "@/stores/pro-tab-store";

const PATHS = { mail: "/", calendar: "/calendar", tasks: "/tasks", contacts: "/contacts", files: "/files", settings: "/settings" } as const;

/** Runs a command of an app in its tab or on its page, or leaves it for the app to run once it has loaded. */
export function runInApp(kind: ProAppTabKind & keyof typeof PATHS, command: AppCommand): void {
  if (isProShellUp()) {
    useProTabStore.getState().openTab(kind);
    // After the tab came to the front: an app behind another doesn't take every command.
    setTimeout(() => { if (!requestAppCommand(command)) parkAppCommand(command); });
    return;
  }
  if (requestAppCommand(command)) return;
  parkAppCommand(command);
  navigateInApp(PATHS[kind]);
}
