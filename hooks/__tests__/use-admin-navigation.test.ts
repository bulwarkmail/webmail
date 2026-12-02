import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { navigateAdmin, setAdminRouter } from '../use-admin-navigation';

// The panel's pages share one route and switch with pushState. The login and
// password pages are routes of their own, and a pushState to them left the
// panel on screen: "Change password" showed the overview (#1963).

describe('navigateAdmin', () => {
  const router = { push: vi.fn(), replace: vi.fn() };
  let pushState: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    router.push.mockClear();
    router.replace.mockClear();
    setAdminRouter(router);
    pushState = vi.spyOn(window.history, 'pushState');
  });

  afterEach(() => {
    setAdminRouter(null);
    pushState.mockRestore();
    window.history.replaceState(null, '', '/');
  });

  it('opens the password form through the router', () => {
    window.history.replaceState(null, '', '/admin/dashboard');
    navigateAdmin('/admin/change-password');
    expect(router.push).toHaveBeenCalledWith('/admin/change-password');
    expect(pushState).not.toHaveBeenCalled();
  });

  it('leaves the password form through the router', () => {
    window.history.replaceState(null, '', '/admin/change-password');
    navigateAdmin('/admin');
    expect(router.push).toHaveBeenCalledWith('/admin');
    expect(pushState).not.toHaveBeenCalled();
  });

  it('switches between the panel\'s pages without the router', () => {
    window.history.replaceState(null, '', '/admin/dashboard');
    navigateAdmin('/admin/plugins/jitsi-meet');
    expect(pushState).toHaveBeenCalledWith(null, '', '/admin/plugins/jitsi-meet');
    expect(router.push).not.toHaveBeenCalled();
  });
});
