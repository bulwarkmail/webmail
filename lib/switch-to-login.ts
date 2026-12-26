import { useAuthStore } from "@/stores/auth-store";
import { debug } from "@/lib/debug";

/**
 * Runs `then` with `login` active: at once when it is (or none is named), else after
 * switching to it. `unreachable` when it can't be switched to, such as a login signed out
 * meanwhile.
 */
export function withLogin(login: string | null, then: () => void, unreachable: () => void): void {
  const isActive = () => !login || useAuthStore.getState().activeAccountId === login;
  if (isActive()) {
    then();
    return;
  }
  void useAuthStore.getState().switchAccount(login!)
    .catch((error: unknown) => { debug.error("Failed to switch back to the account:", error); })
    .then(() => { if (isActive()) then(); else unreachable(); });
}
